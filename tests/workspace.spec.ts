import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as XLSX from "xlsx";
import sharp from "sharp";
import { Document, Packer, Paragraph } from "docx";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { deepSeekTier, measureUsage } from "@/lib/ai-usage";
import { modelService, newModelResult } from "@/lib/model-service";
import { finishAiUsage, queryAiUsage, startAiUsage } from "@/lib/db";

const tutorial = "https://docs.example.invalid/javase/tutorial/java/nutsandbolts/for.html";
const body = (page: Page) => page.getByRole("textbox", { name: "笔记正文" });
const reply = (page: Page) => page.getByRole("article", { name: "AI 回复" }).last();
const result = (page: Page) => reply(page).locator(".chat-rich");
const insert = (page: Page) => reply(page).getByRole("button", { name: "插入笔记", exact: true });
const heading = (page: Page, name: string) => body(page).getByRole("heading", { name });

const library = (page: Page) => page.getByRole("complementary", { name: "笔记列表" });
const saved = (page: Page) => page.getByText("已保存", { exact: true });
const writingMode = (page: Page) => page.getByRole("group", { name: "AI 写入模式" });

// 每个用例独立启用它需要的已保存模型。
test.afterEach(async ({ request }) => {
  const settings = await (await request.get("/api/settings/models")).json();
  for (const model of settings.models) await request.delete("/api/settings/models/" + model.id);
});

async function createNote(page: Page, title: string) {
  await page.getByRole("complementary", { name: "笔记列表" }).getByRole("button", { name: "新建笔记", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "笔记标题" })).toHaveValue("");
  await expect(body(page)).toBeFocused();
  await page.getByRole("textbox", { name: "笔记标题" }).fill(title);
}

async function openAssistant(page: Page) {
  const settings = await (await page.request.get(new URL("/api/settings/models", page.url()).href)).json();
  if (!settings.active) await enableFixture(page);
  await page.getByRole("button", { name: "AI 助手", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "AI 助手" })).toBeVisible();
}

const fixturePort = Number(process.env.MNOTES_TEST_PORT || 31650);

async function enableFixture(page: Page, options: { path?: string; mode?: "stream" | "response"; billing?: object } = {}) {
  const url = new URL("/api/settings/models", page.url()).href;
  const saved = await page.request.post(url, { data: {
    name: "已保存的测试模型", baseUrl: "http://127.0.0.1:" + fixturePort + (options.path ?? "/v1"),
    apiKey: "mnotes-test-key", model: "mnotes-test-model", timeoutSeconds: 5,
    responseMode: options.mode ?? (Number(new URL(page.url()).port) === fixturePort + 2 ? "response" : "stream"),
    billing: options.billing,
  } });
  expect(saved.ok()).toBe(true);
  const settings = await saved.json();
  const enabled = await page.request.put(url, { data: { active: settings.models.at(-1).id } });
  expect(enabled.ok()).toBe(true);
}

async function pickOption(page: Page, combobox: Locator, label: string) {
  await combobox.click();
  await page
    .getByRole("listbox")
    .locator(".gx-select-option")
    .filter({ has: page.locator(".gx-select-option-text > span", { hasText: new RegExp("^" + label + "$") }) })
    .click();
}

async function send(page: Page, text: string) {
  await page.getByRole("textbox", { name: "提示词" }).fill(text);
  await page.getByRole("button", { name: "发送", exact: true }).click();
}

test("手写中文、列表及 Java 代码，刷新后恢复并可搜正文", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "手写 Java 笔记");
  await body(page).click();
  await page.keyboard.insertText("链表回顾");
  await page.getByRole("button", { name: "二级标题", exact: true }).click();
  await body(page).press("End");
  await body(page).press("Enter");
  await page.getByRole("button", { name: "无序列表" }).click();
  await page.keyboard.insertText("保存下一个节点");
  await body(page).press("End");
  await body(page).press("Enter");
  await body(page).press("Enter");
  await page.getByRole("button", { name: "代码块" }).click();
  await expect(page.locator("select:visible")).toHaveCount(0);
  await pickOption(page, page.getByRole("combobox", { name: "代码语言" }), "Java");
  await page.keyboard.insertText("ListNode next = curr.next;");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("curr.next = prev;");
  await expect(body(page).locator("pre code.language-java")).toContainText("curr.next = prev;");
  await expect(page.getByText("已保存", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("textbox", { name: "笔记标题" })).toHaveValue("手写 Java 笔记");
  await expect(heading(page, "链表回顾")).toBeVisible();
  await expect(body(page).locator("ul li")).toHaveText("保存下一个节点");
  await expect(body(page).locator("pre code.language-java")).toHaveText("ListNode next = curr.next;\ncurr.next = prev;");
  await page.getByLabel("搜索笔记").fill("下一个节点");
  await expect(page.getByRole("button", { name: /手写 Java 笔记/ })).toBeVisible();
  await page.getByRole("button", { name: "收起笔记列表" }).click();
  await expect(page.getByLabel("搜索笔记")).toBeHidden();
  await page.getByRole("button", { name: "展开笔记列表" }).click();
  await expect(page.getByLabel("搜索笔记")).toBeVisible();
});

test("连续切换笔记以最后一次为准，保留正文高亮并遵循减少动态效果", async ({ page, request }) => {
  async function addNote(title: string, text: string, asHeading = false) {
    const note = await (await request.post("/api/notes", { data: {} })).json();
    const content = { type: "doc", content: [{
      type: asHeading ? "heading" : "paragraph",
      ...(asHeading && { attrs: { level: 2 } }),
      content: [{ type: "text", text, marks: [{ type: "highlight" }] }],
    }] };
    const updated = await request.put(`/api/notes/${note.id}`, { data: { title, version: note.version, content } });
    expect(updated.ok()).toBe(true);
    return note.id as string;
  }

  const slowNote = await addNote("并发测试 B", "B 的正文");
  await addNote("并发测试 C", "C 的正文", true);
  const firstNote = await addNote("并发测试 A", "A 的高亮正文");
  await page.addInitScript(() => {
    localStorage.setItem("mnotes:toc-open", "true");
    localStorage.setItem("mnotes:toc-width", "292");
  });
  await page.goto("/");
  const row = (name: string) => library(page).locator(".note-row-main", { hasText: name });
  const title = page.getByRole("textbox", { name: "笔记标题" });
  await row("并发测试 A").click();
  await expect(title).toHaveValue("并发测试 A");
  await expect(body(page).locator("mark")).toHaveText("A 的高亮正文");
  const toc = page.getByRole("complementary", { name: "笔记目录" });
  await expect(toc).toHaveCSS("flex-basis", "292px");
  const boldX = () => page.getByRole("button", { name: "加粗", exact: true }).evaluate(el => Math.round(el.getBoundingClientRect().x));
  const beforeSwitchX = await boldX();

  let release: () => void = () => {};
  const wait = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/notes/${slowNote}`, async route => {
    if (route.request().method() === "GET") await wait;
    await route.continue();
  });
  try {
    await row("并发测试 B").click();
    await expect(row("并发测试 B")).toHaveAttribute("aria-busy", "true");
    await expect(title).toHaveValue("并发测试 A");
    await expect(body(page)).toHaveText("A 的高亮正文");
    await row("并发测试 C").click();
    await expect(title).toHaveValue("并发测试 C");
    await expect(body(page)).toHaveText("C 的正文");
    await expect(toc).toHaveCSS("flex-basis", "292px");
    await expect(page.getByRole("combobox", { name: "段落与标题层级" })).toContainText("H2");
    expect(await boldX()).toBe(beforeSwitchX);
    const late = page.waitForResponse(`**/api/notes/${slowNote}`);
    release();
    await (await late).finished();
    await expect(row("并发测试 C")).toHaveAttribute("aria-current", "true");
    await expect(title).toHaveValue("并发测试 C");
    await expect(body(page)).toHaveText("C 的正文");
  } finally { release(); }

  await page.emulateMedia({ reducedMotion: "reduce" });
  await row("并发测试 A").click();
  await expect(page.locator(".paper")).toHaveCSS("animation-name", "none");
  await expect(body(page).locator("mark")).toHaveText("A 的高亮正文");
  const stored = await (await request.get(`/api/notes/${firstNote}`)).json();
  expect(stored.content.content[0].content[0].marks[0].type).toBe("highlight");
});

test("流式回答期间可写笔记，编辑结果后在光标处分块插入并一次撤销", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "流式插入");
  await openAssistant(page);
  await send(page, "流式验收");
  await expect(result(page)).toContainText("链表反转", { timeout: 5000 });
  await expect(insert(page)).toHaveCount(0);
  await body(page).click();
  await page.keyboard.insertText("前段后段");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect.poll(() => page.evaluate(() => document.getSelection()?.focusOffset)).toBe(2);
  await expect(insert(page)).toBeEnabled();
  const fence = "\x60".repeat(3);
  await reply(page).getByRole("button", { name: "编辑回复" }).click();
  await reply(page).getByRole("textbox", { name: "编辑回复正文" }).fill(
    "## 修改后的中文标题\n\n1. 保存后继\n   - 嵌套列表\n\n" + fence + "java\nprev = curr;\n" + fence,
  );
  await reply(page).getByRole("button", { name: "保存编辑" }).click();
  await expect(heading(page, "修改后的中文标题")).toHaveCount(0);
  await insert(page).click();
  await expect(heading(page, "修改后的中文标题")).toBeVisible();
  await expect(body(page).locator("ol li ul li")).toHaveText("嵌套列表");
  await expect(body(page).locator("pre code.language-java")).toHaveText("prev = curr;");
  await expect(body(page).locator(":scope > p").first()).toHaveText("前段");
  await expect(body(page).locator(":scope > p").last()).toHaveText("后段");
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(body(page)).toHaveText("前段后段");
});

test("一次发送读取公开 Java 教程，保留来源与代码，再用正文选区追问", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "公开教程");
  await enableFixture(page, { path: "/v1/responses", mode: "response" });
  await openAssistant(page);
  await expect(page.getByRole("textbox", { name: "网页链接" })).toHaveCount(0);
  await send(page, "公开教程验收：请读取 " + tutorial + "，并用它概括迭代反转。");
  await expect(page.getByLabel("网址读取状态")).toContainText("已读取", { timeout: 18_000 });
  await expect(result(page)).toContainText(/教程中的迭代法/, { timeout: 18_000 });
  await expect(insert(page)).toBeEnabled();
  await insert(page).click();
  await expect(body(page).locator("a[href='" + tutorial + "']")).toHaveText(/The for Statement/i);
  await expect(body(page).locator("pre code.language-java")).toContainText("prev = curr;");
  const code = body(page).locator("pre code");
  await code.scrollIntoViewIfNeeded();
  const selection = await code.evaluate(el => {
    const start = el.textContent!.indexOf("prev = curr");
    const range = document.createRange();
    const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let offset = 0;
    let started = false;
    for (let node = text.nextNode(); node; node = text.nextNode()) {
      const end = offset + node.textContent!.length;
      if (!started && start < end) {
        range.setStart(node, start - offset);
        started = true;
      }
      if (started && start + "prev = curr".length <= end) {
        range.setEnd(node, start + "prev = curr".length - offset);
        break;
      }
      offset = end;
    }
    const rect = range.getBoundingClientRect();
    return { left: rect.left, right: rect.right, middle: rect.top + rect.height / 2 };
  });
  await page.mouse.move(selection.left + 1, selection.middle);
  await page.mouse.down();
  await page.mouse.move(selection.right - 1, selection.middle, { steps: 8 });
  await page.mouse.up();
  await page.getByRole("button", { name: "问 AI", exact: true }).click();
  await page.getByRole("button", { name: "自由提问", exact: true }).click();
  await expect(page.locator(".quote-card blockquote")).toHaveText("prev = curr");
  await send(page, "选区追问：prev = curr 会修改节点吗？");
  await expect(result(page)).toContainText(/重新绑定 prev 引用/);
  await insert(page).click();
  await expect(body(page)).toContainText("重新绑定 prev 引用");
  await expect(body(page).locator("pre code").first()).toContainText("prev = curr");
  await expect(body(page).locator("pre + p").first()).toHaveText(/重新绑定 prev 引用/);
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(body(page).locator("pre code.language-java")).toContainText("prev = curr;");
  await expect(body(page)).not.toContainText("重新绑定 prev 引用");
  await expect(page.getByText("已保存", { exact: true })).toBeVisible();
  await page.reload();
  await openAssistant(page);
  await expect(result(page)).toContainText(/重新绑定 prev 引用/);
  await expect(page.getByRole("article", { name: "AI 回复" })).toHaveCount(2);
});

test("网址无法读取、超时、取消或切换时禁止自动写入", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "另一篇笔记");
  await expect(page.getByText("已保存", { exact: true })).toBeVisible();
  await createNote(page, "失败与切换");
  await openAssistant(page);
  const alert = page.getByRole("complementary", { name: "AI 助手" }).getByRole("alert");
  await writingMode(page).getByRole("button", { name: "自动写入" }).click();
  await send(page, "尝试读取本机网址 http://127.0.0.1");
  await expect(page.getByLabel("网址读取状态")).toContainText("网址读取失败或服务未确认读取");
  await expect(insert(page)).toBeEnabled();
  await expect(body(page)).toHaveText("");
  await expect(page.getByRole("textbox", { name: "网页原文" })).toHaveCount(0);
  await send(page, "输出不完整");
  await expect(alert).toContainText("未完整返回正文");
  await expect(body(page)).toHaveText("");
  await send(page, "超时重试");
  await expect(alert).toContainText("超时", { timeout: 6500 });
  await expect(page.getByRole("article", { name: "AI 回复" }).getByRole("button", { name: "插入笔记" })).toHaveCount(1);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(body(page)).toContainText("链表反转");
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await send(page, "延迟回答后取消");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByRole("article", { name: "AI 回复" }).getByRole("button", { name: "插入笔记" })).toHaveCount(1);
  await expect(page.getByText(/取消，可以重新发送/)).toBeVisible();

  await send(page, "延迟回答后切换");
  await expect(page.getByText("正在生成…", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /另一篇笔记/ }).click();
  await expect(page.getByRole("textbox", { name: "笔记标题" })).toHaveValue("另一篇笔记");
  await expect(result(page)).toHaveCount(0);
  await expect(insert(page)).toHaveCount(0);
  // The originating conversation continues to receive the reply.
  await page.waitForTimeout(4600);
  await expect(result(page)).toHaveCount(0);
  await page.getByRole("button", { name: /失败与切换/ }).click();
  await expect(page.getByRole("article", { name: "AI 回复" }).getByRole("button", { name: "插入笔记" })).toHaveCount(2);
  await expect(result(page)).toContainText("这是一条延迟回复");
  await expect(page.getByRole("textbox", { name: "提示词" })).toHaveValue("");
  await expect(body(page)).not.toContainText("这是一条延迟回复");
});

test("慢速回复跨页继续，回到笔记后只写入一次并保留未发草稿", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "跨页验收笔记");
  await openAssistant(page);
  const prompt = page.getByRole("textbox", { name: "提示词" });
  const fileInput = page.locator('input[type="file"][multiple]');
  await prompt.fill("留在原笔记的草稿");
  await fileInput.setInputFiles({ name: "待发送.md", mimeType: "text/markdown", buffer: Buffer.from("# draft") });
  await expect(page.getByText("待发送.md", { exact: true })).toBeVisible();

  const nav = library(page).getByRole("navigation", { name: "页面" });
  await nav.getByRole("button", { name: "看板" }).click();
  await expect(page).toHaveURL(/dashboard/);
  await nav.getByRole("button", { name: "笔记", exact: true }).click();
  await expect(prompt).toHaveValue("留在原笔记的草稿");
  await expect(page.getByText("待发送.md", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /移除.*待发送.md/ }).click();

  let calls = 0;
  page.on("request", request => { if (request.url().endsWith("/api/ai/assist")) calls++; });
  await send(page, "跨页验收：完成前返回");
  await expect(result(page)).toContainText("链表反转");
  await nav.getByRole("button", { name: "看板" }).click();
  await expect(page).toHaveURL(/dashboard/);
  await nav.getByRole("button", { name: "笔记", exact: true }).click();
  await expect(page.getByRole("button", { name: "取消", exact: true })).toBeVisible();
  await expect(insert(page)).toBeEnabled();

  await writingMode(page).getByRole("button", { name: "自动写入" }).click();
  await send(page, "跨页验收：完成后返回");
  await expect(result(page)).toContainText("链表反转");
  // Wait for the stream's network completion even while the editor is detached.
  const finished = page.waitForEvent("requestfinished", {
    predicate: request => request.url().endsWith("/api/ai/assist") &&
      (request.postData() ?? "").includes("完成后返回"),
  });
  await nav.getByRole("button", { name: "看板" }).click();
  await expect(page).toHaveURL(/dashboard/);
  await finished;
  await nav.getByRole("button", { name: "笔记", exact: true }).click();
  await expect(body(page).getByRole("heading", { name: "链表反转" })).toHaveCount(1);
  await expect(page.getByRole("article", { name: "你的消息" })).toHaveCount(2);
  expect(calls).toBe(2);
});

test("Responses 混发原始 Markdown、Word 和图片，格式错误和超限有提示", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "原生附件笔记");
  await enableFixture(page, { path: "/v1/responses", mode: "response" });
  await openAssistant(page);
  const files = page.locator('input[type="file"][multiple]');
  const docx = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph("DOC-UQ482")] }] }));
  const md = { name: "记录.md", mimeType: "text/markdown", buffer: Buffer.from("# MD-XR571") };
  await files.setInputFiles([
    md, { name: "备忘.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: docx },
    { name: "点.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aP8AAAAASUVORK5CYII=", "base64") },
  ]);
  for (const name of ["记录.md", "备忘.docx", "点.png"]) await expect(page.getByText(name, { exact: true })).toBeVisible();
  await send(page, "原生文档验收");
  await expect(result(page)).toContainText("MD-XR571 DOC-UQ482");
  await expect(page.getByRole("list", { name: "已发送附件" }).getByRole("listitem")).toHaveCount(3);
  await files.setInputFiles({ name: "超限.md", mimeType: "text/markdown", buffer: Buffer.alloc(5 * 1024 * 1024 + 1) });
  await expect(page.getByText(/单个 5 MiB/)).toBeVisible();
  await files.setInputFiles({ name: "不支持.exe", mimeType: "application/octet-stream", buffer: Buffer.from("fixture") });
  await expect(page.getByText(/不支持.exe.*不支持此文件类型/)).toBeVisible();
  await enableFixture(page);
  await files.setInputFiles({ name: "损坏.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: Buffer.from("invalid") });
  await send(page, "普通接口附件");
  await expect(page.getByRole("alert").filter({ hasText: "损坏.docx" })).toContainText("Office 文件格式无效");
  await expect(page.getByRole("button", { name: /移除.*损坏.docx/ })).toBeEnabled();
});

test("键入 Markdown 后显示代码、链接与公式，调色可撤销、重做和恢复", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "Markdown 键入验收");
  const paper = body(page);
  await paper.pressSequentially("Color text");
  await paper.press("Enter");
  await paper.pressSequentially("`literal`");
  await expect(paper.locator("p code")).toHaveText("literal");
  await paper.press("Enter");
  await paper.pressSequentially("[Example](https://example.com)");
  await expect(paper.getByRole("link", { name: "Example" })).toHaveAttribute("href", "https://example.com");
  await paper.press("Enter");
  await paper.pressSequentially("\\(x^2\\)");
  await expect(paper.locator('[data-type="inline-math"] .katex')).toHaveCount(1);
  await paper.press("End");
  await paper.press("Enter");
  await paper.pressSequentially("$$");
  await paper.press("Enter");
  await paper.pressSequentially("E=mc^2");
  await paper.press("Enter");
  await paper.pressSequentially("$$");
  await paper.press("Enter");
  await expect(paper.locator('[data-type="block-math"] .katex')).toHaveCount(1);
  await expect(paper.locator('[data-type="block-math"]')).toHaveAttribute("data-latex", "E=mc^2");
  await paper.pressSequentially("```java");
  await paper.press("Enter");
  await paper.pressSequentially('public class Sample { String text = "hello"; }');
  await expect(paper.locator("pre code.language-java .hljs-keyword").first()).toHaveText("public");

  const first = paper.locator("p").first();
  await first.click();
  await paper.press("Home");
  for (let i = 0; i < "Color text".length; i++) await paper.press("Shift+ArrowRight");
  await page.getByRole("button", { name: "文字颜色", exact: true }).click();
  const textColor = page.getByRole("dialog", { name: "文字颜色选色" });
  await textColor.getByRole("button", { name: "蓝色" }).click();
  await expect(first.locator("[data-text-color]")).toHaveAttribute("data-text-color", "#1d4ed8");
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(first.locator("[data-text-color]")).toHaveCount(0);
  await page.getByRole("button", { name: "重做", exact: true }).click();
  await expect(first.locator("[data-text-color]")).toHaveAttribute("data-text-color", "#1d4ed8");
  await first.click();
  await paper.press("Home");
  for (let i = 0; i < "Color text".length; i++) await paper.press("Shift+ArrowRight");
  await page.getByRole("button", { name: "背景高亮", exact: true }).click();
  const highlight = page.getByRole("dialog", { name: "背景高亮选色" });
  await highlight.getByRole("textbox", { name: "自定义背景高亮" }).fill("#fef3c7");
  await highlight.getByRole("button", { name: "应用", exact: true }).click();
  await expect(first.locator("mark")).toHaveAttribute("data-color", "#fef3c7");
  await expect(saved(page)).toBeVisible();

  await page.reload();
  await expect(paper.locator('pre code.language-java .hljs-keyword').first()).toHaveText("public");
  await expect(first.locator("mark")).toHaveAttribute("data-color", "#fef3c7");
  await expect(first.locator("[data-text-color]")).toHaveAttribute("data-text-color", "#1d4ed8");
  await paper.locator('[data-type="inline-math"] .katex-html').click({ timeout: 8000 });
  const source = page.getByRole("textbox", { name: "LaTeX 源码" });
  await expect(source).toHaveValue("x^2");
  await source.fill("x^3");
  await page.getByRole("group", { name: "编辑公式" }).getByRole("button", { name: "应用" }).click();
  await expect(paper.locator('[data-type="inline-math"]')).toHaveAttribute("data-latex", "x^3");
});

test("公式菜单在桌面和窄屏可用，网页复制的公式也能粘贴渲染", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "公式入口验收");
  const paper = body(page);
  const toolbar = page.getByRole("toolbar", { name: "正文格式" });
  const formula = toolbar.getByRole("combobox", { name: "插入公式" });
  await paper.pressSequentially("A = ");
  await expect(formula).toBeVisible();
  await formula.click();
  await page.getByRole("option", { name: "行内公式", exact: true }).click();
  const inlineDialog = page.getByRole("group", { name: "插入行内公式", exact: true });
  await expect(inlineDialog.getByRole("button", { name: "插入" })).toBeDisabled();
  await inlineDialog.getByRole("textbox", { name: "LaTeX 源码" }).fill("a^2");
  await inlineDialog.getByRole("button", { name: "插入" }).click();
  await expect(paper.locator('p [data-type="inline-math"][data-latex="a^2"] .katex')).toBeVisible();
  await expect(paper.locator("p").first()).toContainText("A =");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(formula).toBeHidden();
  await toolbar.getByRole("button", { name: "插入", exact: true }).click();
  await formula.click();
  await page.getByRole("option", { name: "公式块", exact: true }).click();
  const blockDialog = page.getByRole("group", { name: "插入公式块", exact: true });
  await blockDialog.getByRole("textbox", { name: "LaTeX 源码" }).fill("\\frac{1}{2}");
  await blockDialog.getByRole("button", { name: "插入" }).click();
  await expect(paper.locator('[data-type="block-math"] .katex')).toBeVisible();

  await paper.press("Control+End");
  await paper.evaluate(el => {
    const clipboard = new DataTransfer();
    clipboard.setData("text/plain", "\\(z^3\\)");
    clipboard.setData("text/html", "<code>\\(z^3\\)</code>");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
  });
  await expect(paper.locator('[data-type="inline-math"][data-latex="z^3"] .katex')).toBeVisible();
  await paper.evaluate(el => {
    const clipboard = new DataTransfer();
    const text = "$$\nE=mc^2\n$$";
    clipboard.setData("text/plain", text);
    clipboard.setData("text/html", "<pre><code>" + text + "</code></pre>");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
  });
  await expect(paper.locator('[data-type="block-math"][data-latex="E=mc^2"] .katex')).toBeVisible();
  await expect(saved(page)).toBeVisible();
  await page.reload();
  await expect(paper.locator('[data-type="inline-math"]')).toHaveCount(2);
  await expect(paper.locator('[data-type="block-math"]')).toHaveCount(2);
});

test("Markdown 链接与工具栏都显示链接文字，已有的裸网址链接可重命名", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "链接文字验收");
  const paper = body(page);
  await paper.pressSequentially("[键入链接]\\(https://example.com/typed)");
  await expect(paper.getByRole("link", { name: "键入链接", exact: true })).toHaveAttribute("href", "https://example.com/typed");
  await paper.press("End");
  await paper.press("Enter");
  await paper.evaluate(el => {
    const data = new DataTransfer();
    const text = "[复制链接]\\(https://example.com/pasted)";
    data.setData("text/plain", text);
    data.setData("text/html", "<code>" + text + "</code>");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(paper.getByRole("link", { name: "复制链接", exact: true })).toHaveAttribute("href", "https://example.com/pasted");
  await paper.press("End");
  await paper.press("Enter");

  const openLink = () => page.getByRole("button", { name: "链接", exact: true }).click();
  const dialog = page.getByRole("group", { name: "插入链接", exact: true });
  await openLink();
  await dialog.getByRole("textbox", { name: "链接文字" }).fill("工具栏标签");
  await dialog.getByRole("textbox", { name: "链接地址" }).fill("https://example.com/manual");
  await dialog.getByRole("button", { name: "确认" }).click();
  const manual = paper.getByRole("link", { name: "工具栏标签", exact: true });
  await expect(manual).toHaveAttribute("href", "https://example.com/manual");

  await paper.press("End");
  await paper.press("Enter");
  await openLink();
  await dialog.getByRole("textbox", { name: "链接地址" }).fill("https://example.com/existing");
  await dialog.getByRole("button", { name: "确认" }).click();
  const bare = paper.getByRole("link", { name: "https://example.com/existing", exact: true });
  await bare.click();
  await openLink();
  await expect(dialog.getByRole("textbox", { name: "链接文字" })).toHaveValue("https://example.com/existing");
  await dialog.getByRole("textbox", { name: "链接文字" }).fill("重命名链接");
  await dialog.getByRole("button", { name: "确认" }).click();
  await expect(paper.getByRole("link", { name: "重命名链接", exact: true })).toHaveAttribute("href", "https://example.com/existing");
  await expect(bare).toHaveCount(0);
});

test("hh 示例中的网址转义可在键入和粘贴时转换，已有源码可选中转换", async ({ page, request }) => {
  await page.goto("/");
  await createNote(page, "hh 链接转义验收");
  const editor = body(page);
  const escaped = "[hh]\\(https\\://www\\.ss.com)";
  await editor.pressSequentially(escaped);
  await expect(editor.getByRole("link", { name: "hh", exact: true })).toHaveAttribute("href", "https://www.ss.com");
  await expect(editor).toHaveText("hh");

  await editor.press("End");
  await editor.press("Enter");
  await editor.evaluate((el, source) => {
    const clipboard = new DataTransfer();
    clipboard.setData("text/plain", source);
    clipboard.setData("text/html", "<code>" + source + "</code>");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
  }, escaped.replace("[hh]", "[复制的 hh]"));
  await expect(editor.getByRole("link", { name: "复制的 hh", exact: true })).toHaveAttribute("href", "https://www.ss.com");
  await expect(saved(page)).toBeVisible();

  const fixture = await (await request.post("/api/notes", { data: {} })).json();
  const update = await request.put("/api/notes/" + fixture.id, { data: {
    title: "旧的 hh 源码", version: fixture.version,
    content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "[hh](https://www.ss.com)" }] }] },
  } });
  expect(update.ok()).toBe(true);
  await page.reload();
  await library(page).getByRole("button", { name: /旧的 hh 源码/ }).click();
  await expect(editor).toHaveText("[hh](https://www.ss.com)");
  await editor.click();
  await editor.press("Control+a");
  await page.getByRole("button", { name: "链接", exact: true }).click();
  const dialog = page.getByRole("group", { name: "插入链接", exact: true });
  await expect(dialog.getByRole("textbox", { name: "链接文字" })).toHaveValue("hh");
  await expect(dialog.getByRole("textbox", { name: "链接地址" })).toHaveValue("https://www.ss.com");
  await dialog.getByRole("button", { name: "确认" }).click();
  await expect(editor.getByRole("link", { name: "hh", exact: true })).toHaveAttribute("href", "https://www.ss.com/");
  await expect(editor).toHaveText("hh");
});

test("从网页复制的 Markdown 链接可点击，内嵌图片能保存重开并单独打包导出", async ({ page, request }) => {
  await page.goto("/");
  await createNote(page, "链接和内嵌图片验收");
  const paper = body(page);
  await paper.evaluate(el => {
    const data = new DataTransfer();
    const text = "[链接文字](https://example.com)";
    data.setData("text/plain", text);
    data.setData("text/html", "<code>" + text + "</code>");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(paper.getByRole("link", { name: "链接文字" })).toHaveAttribute("href", "https://example.com");
  await expect(saved(page)).toBeVisible();

  const bytes = await sharp({ create: { width: 1000, height: 1000, channels: 3, background: "#e0edff" } })
    .png({ compressionLevel: 0 }).toBuffer();
  expect(bytes.length).toBeGreaterThan(2 * 1024 * 1024);
  const src = "data:image/png;base64," + bytes.toString("base64");
  const saving = page.waitForResponse(response => response.request().method() === "PUT" && /\/api\/notes\/[^/]+$/.test(response.url()));
  await paper.evaluate((el, src) => {
    const data = new DataTransfer();
    data.setData("text/html", '<img src="' + src + '" alt="图片验收">');
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, src);
  const response = await saving;
  expect(response.status()).toBe(200);
  const { id, version } = await response.json();
  await expect(saved(page)).toBeVisible();
  await page.reload();
  await expect(paper.getByRole("img", { name: "图片验收" })).toBeVisible();
  await expect.poll(() => paper.getByRole("img", { name: "图片验收" }).evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1000);
  await expect(paper.getByRole("link", { name: "链接文字" })).toHaveAttribute("href", "https://example.com");

  await page.getByRole("button", { name: "导出笔记" }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("menuitem", { name: /导出为 Markdown/ }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("链接和内嵌图片验收.zip");
  const files = unzipSync(readFileSync((await download.path())!));
  const markdown = strFromU8(files["链接和内嵌图片验收.md"]);
  expect(Buffer.byteLength(markdown)).toBeLessThan(1024);
  expect(markdown).not.toContain("data:image");
  expect(markdown).toContain("[链接文字](https://example.com)");
  const imagePath = /!\[图片验收\]\((images\/image-[0-9a-f]+\.png)\)/.exec(markdown)?.[1];
  expect(imagePath).toBeDefined();
  expect(Buffer.from(files[imagePath!]).equals(bytes)).toBe(true);

  const tooLarge = await request.put("/api/notes/" + id, {
    data: {
      title: "不覆盖现有笔记",
      version,
      content: { type: "doc", content: [{ type: "image", attrs: { src: "data:image/png;base64," +
        Buffer.alloc(12 * 1024 * 1024 + 1).toString("base64") } }] },
    },
  });
  expect(tooLarge.status()).toBe(413);
  expect((await tooLarge.json()).error).toContain("内嵌图片合计超过 12 MiB");
  const stored = await (await request.get("/api/notes/" + id)).json();
  expect(stored.version).toBe(version);
  expect(stored.title).toBe("链接和内嵌图片验收");
});

test("Markdown 粘贴、保存、源码编辑、导出和再导入保留代码、公式、链接及可表示格式", async ({ page, request }) => {
  const text = [
    "## 导航与格式", "", "**重要**、*提醒*、H~2~O、x^2^、`inline` 与 \\(x^2\\)。",
    "", "[访问示例](https://example.com/roundtrip?q=2)", "", "> 引用段落", "", "- [x] 完成", "- [ ] 待办",
    "", "| 名称 | 数量 |", "| --- | --- |", "| 样例 | 2 |", "",
    "$$", "\\frac{a}{b}=c", "$$", "", "```java", "public int add(int x, int y) { return x + y; }", "```",
    "", "脚注参见[^memo]。", "", "[^memo]: 可回读的脚注定义。", "",
    "![样图](https://example.com/example.png)",
  ].join("\n");
  await page.route("https://example.com/example.png", route => route.abort());
  await page.goto("/");
  await createNote(page, "往返验收");
  const paper = body(page);
  await paper.evaluate((el, markdown) => {
    const store = new DataTransfer();
    store.setData("text/plain", markdown);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: store, bubbles: true, cancelable: true }));
  }, text);
  const assertContent = async () => {
    await expect(paper.locator("pre code.language-java .hljs-keyword").first()).toHaveText("public");
    await expect(paper.locator('[data-type="inline-math"]')).toHaveAttribute("data-latex", "x^2");
    await expect(paper.locator('[data-type="block-math"]')).toHaveAttribute("data-latex", "\\frac{a}{b}=c");
    await expect(paper.getByRole("link", { name: "访问示例" })).toHaveAttribute("href", "https://example.com/roundtrip?q=2");
    await expect(paper.locator("table").getByText("样例")).toBeVisible();
    await expect(paper.locator('ul[data-type="taskList"] li[data-checked="true"]')).toContainText("完成");
    await expect(paper.locator("sub")).toHaveText("2");
    await expect(paper.locator('[data-footnote-definition="memo"]')).toContainText("可回读的脚注定义");
    await expect(paper.locator('img[alt="样图"]')).toHaveAttribute("src", "https://example.com/example.png");
  };
  await assertContent();
  await page.getByRole("button", { name: "Markdown 源码", exact: true }).click();
  const source = page.getByRole("textbox", { name: "Markdown 源码" });
  await expect(source).toHaveValue(/```java/);
  await source.fill((await source.inputValue()).replace("引用段落", "已编辑的引用"));
  await page.getByRole("group", { name: "Markdown 源码" }).getByRole("button", { name: "应用" }).click();
  await expect(paper.locator("blockquote")).toContainText("已编辑的引用");
  await expect(saved(page)).toBeVisible();
  await page.reload();
  await assertContent();
  const original = (await (await request.get("/api/notes")).json()).find((note: { title: string }) => note.title === "往返验收");
  const response = await request.get("/api/notes/" + original.id + "/export?format=md");
  expect(response.ok()).toBe(true);
  const markdown = await response.body();
  expect(markdown.toString("utf8")).toContain("\\frac{a}{b}=c");
  const imported = await request.post("/api/notes/import", {
    multipart: { files: { name: "往返再导入.md", mimeType: "text/markdown", buffer: markdown } },
  });
  expect(imported.ok()).toBe(true);
  await page.reload();
  await library(page).getByRole("button", { name: /往返再导入/ }).click();
  await assertContent();
});

test("Chat Completions 接收 Markdown、Word、Excel 和 PowerPoint 的提取文字及范围", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "文档解析验收");
  await openAssistant(page);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["编号"], ["00791"]]), "校验表");
  // PowerPoint uses relationship order, which can differ from the XML file numbering.
  const pptx = zipSync({
    "ppt/presentation.xml": strToU8('<p:presentation xmlns:p="urn:p" xmlns:r="urn:r"><p:sldIdLst><p:sldId r:id="s2"/><p:sldId r:id="s1"/></p:sldIdLst></p:presentation>'),
    "ppt/_rels/presentation.xml.rels": strToU8('<Relationships><Relationship Id="s1" Type="urn:r/slide" Target="slides/slide1.xml"/><Relationship Id="s2" Type="urn:r/slide" Target="slides/slide2.xml"/></Relationships>'),
    "ppt/slides/slide1.xml": strToU8('<sld xmlns:a="urn:a"><a:p><a:r><a:t>PPT-F6J3</a:t></a:r></a:p></sld>'),
    "ppt/slides/slide2.xml": strToU8('<sld xmlns:a="urn:a"><a:p><a:r><a:t>第一张</a:t></a:r></a:p></sld>'),
  });
  const docx = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph("DOC-X2P9")] }] }));
  await page.locator('input[type="file"][multiple]').setInputFiles([
    { name: "记录.md", mimeType: "text/markdown", buffer: Buffer.from("# MD-R4G7\n" + "示例".repeat(3100)) },
    { name: "备忘.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: docx },
    { name: "校验.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) },
    { name: "演示.pptx", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", buffer: Buffer.from(pptx) },
  ]);
  await expect(page.getByText("演示.pptx", { exact: true })).toBeVisible();
  await send(page, "文档文本发送验收");
  await expect(result(page)).toContainText("MD-R4G7 DOC-X2P9 00791 PPT-F6J3");
  await expect(result(page)).toContainText("「记录.md」仅包含提取内容的前 6000 字符");
  await expect(page.getByRole("list", { name: "已发送附件" }).getByRole("listitem")).toHaveCount(4);
});

test("同一网关模型按适用费率计入调用记录和看板", async ({ page }) => {
  await page.goto("/");
  await enableFixture(page, { billing: { gateway: {
    source: "https://example.com/rates", currency: "USD", tier: "standard",
    effectiveFrom: "2026-01-01T00:00:00Z", model: "devin/gpt-6-2-sol", input: 3, output: 7,
  } } });
  const started = Date.now();
  const run = async (prompt: string) => {
    const response = await page.request.post("/api/ai/assist", { data: { prompt } });
    expect(await response.text()).toContain('"type":"done"');
  };
  await run("费用验收网关");
  await enableFixture(page);
  await run("费用验收官方");
  await run("费用验收无法匹配");
  const data = await (await page.request.get(`/api/stats/ai?from=${started - 1}&until=${Date.now() + 1000}`)).json();
  expect(data.calls.map(({ amount, price }: { amount: number | null; price?: { kind: string } }) =>
    [amount, price?.kind])).toEqual([[null, undefined], [0.00024, "official"], [0.0002, "gateway"]]);
  expect(data.summary.costs).toEqual([
    { currency: "USD", amount: 0.0002, kind: "gateway" },
    { currency: "USD", amount: 0.00024, kind: "official" },
  ]);
  expect(data.summary.missing.amount).toBe(1);
  await library(page).getByRole("button", { name: "看板" }).click();
  await expect(page.getByText("官方费率估算", { exact: true })).toBeVisible();
  await expect(page.getByText("网关费率", { exact: true })).toBeVisible();
});

test("四家模型实际 ID、历史费率和按厂商汇总可复核", () => {
  const at = Date.parse("2026-11-29T08:00:00Z");
  const fixtures = [
    { endpoint: "https://api.openai.com/v1/responses", model: "gpt-6.1-sol", actual: "gpt-6.1-sol", canonical: "gpt-6.1-sol", amount: .0262,
      usage: { input_tokens: 10000, output_tokens: 1000, total_tokens: 11000, input_tokens_details: { cached_tokens: 2000 } } },
    { endpoint: "https://api.anthropic.com/v1/messages", model: "claude-sonnet-4-6", actual: "claude-sonnet-4-6", canonical: "claude-sonnet-4-6", amount: .04425,
      usage: { input_tokens: 8000, output_tokens: 1000, cache_read_input_tokens: 2000, cache_creation_input_tokens: 1000, cache_creation: { ephemeral_1h_input_tokens: 400 } } },
    { endpoint: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-4-carbon", actual: "gemini-4-carbon", canonical: "gemini-4-carbon", amount: .0241,
      usage: { promptTokenCount: 8000, candidatesTokenCount: 700, thoughtsTokenCount: 300, cachedContentTokenCount: 1000, totalTokenCount: 9000 } },
    { endpoint: "https://api.deepseek.com/v1", model: "deepseek-flash", actual: "DeepSeek-V4.1-Flash-1017", canonical: "deepseek-flash", amount: .001806,
      usage: { prompt_tokens: 10000, completion_tokens: 1000, total_tokens: 11000, prompt_cache_miss_tokens: 8000, prompt_cache_hit_tokens: 2000 } },
  ];
  const dir = mkdtempSync(join(tmpdir(), "mnotes-pricing-test-"));
  const path = join(dir, "pricing.sqlite");
  const env = process.env.MNOTES_DB_PATH;
  const store = globalThis as typeof globalThis & { mnotesDb?: { $client: { close: () => void } } };
  const previous = store.mnotesDb;
  process.env.MNOTES_DB_PATH = path;
  store.mnotesDb = undefined;
  try {
    for (const fixture of fixtures) {
      const config = { baseURL: fixture.endpoint, apiKey: "", model: fixture.model, mode: "response" as const, timeoutMs: 5000 };
      const service = modelService(config);
      const result = Object.assign(newModelResult(), { model: fixture.actual, completed: true, usage: fixture.usage });
      const measured = measureUsage(config, service, result, at, service.provider === "DeepSeek");
      expect(measured.price).toMatchObject({ model: fixture.canonical, currency: "USD", kind: "official" });
      expect(measured.amount).toBeCloseTo(fixture.amount, 10);
      finishAiUsage(startAiUsage(service.provider, config.model, at), { status: "success", ...measured });
      const filtered = queryAiUsage({ from: at, until: at + 1, provider: service.provider });
      expect(filtered.calls[0].amount).toBeCloseTo(fixture.amount, 10);
      expect(filtered.summary!.costs[0].amount).toBeCloseTo(fixture.amount, 10);
    }
    const all = queryAiUsage({ from: at, until: at + 1 });
    expect(all.summary!.costs[0].amount).toBeCloseTo(.096356, 10);
    const service = modelService({ baseURL: "https://gateway.example.invalid/v1", apiKey: "", model: "gemini-4-carbon", mode: "response", timeoutMs: 5000 });
    const result = Object.assign(newModelResult(), {
      model: "devin/gemini-4-carbon", completed: true,
      usage: { prompt_tokens: 8000, completion_tokens: 1000, total_tokens: 9000, prompt_tokens_details: { cached_tokens: 1000 } },
    });
    expect(measureUsage({ model: "gemini-4-carbon" }, service, result, at, false).amount).toBeCloseTo(.0241, 10);
    expect(measureUsage({ model: "gemini-4-carbon" }, service, result, Date.parse("2026-12-01T00:00:00Z"), false).amount).toBeCloseTo(.0482, 10);
    result.model = "unverified/gemini-4-carbon";
    expect(measureUsage({ model: "gemini-4-carbon" }, service, result, at, false).amount).toBeNull();
  } finally {
    (globalThis as { mnotesDb?: { $client: { close: () => void } } }).mnotesDb?.$client.close();
    store.mnotesDb = previous;
    if (env === undefined) delete process.env.MNOTES_DB_PATH;
    else process.env.MNOTES_DB_PATH = env;
    for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(path + suffix, { force: true });
    rmdirSync(dir);
  }
});

test("金额显示两位小数，跨同币种费率先汇总再四舍五入", async ({ page }) => {
  const calls = [
    { id: "fee-gateway", amount: .0044, currency: "USD", kind: "gateway" },
    { id: "fee-official", amount: .0044, currency: "USD", kind: "official" },
    { id: "fee-zero", amount: 0, currency: "CNY", kind: "gateway" },
  ].map(row => ({
    ...row, at: Date.now(), status: "success", input: 1, output: 1, total: 2, provider: "fixture", model: "fixture", requestedModel: "fixture",
    price: { currency: row.currency, kind: row.kind, model: "fixture", source: "https://example.com/rate",
      effectiveFrom: "2026-11-26T00:00:00Z", tier: "standard", input: 1, output: 1 },
  }));
  await page.route("**/api/stats/ai?*", route => route.fulfill({ json: {
    calls, pagination: { page: 1, pageSize: 30, totalCalls: 3, totalPages: 1 },
    providers: ["fixture"], models: ["fixture"], selectedProvider: "", selectedModel: "",
    summary: {
      calls: 3, input: 3, output: 3, total: 6, missing: { input: 0, output: 0, total: 0, amount: 0 },
      costs: calls.map(({ currency, kind, amount }) => ({ currency, kind, amount })),
    },
    buckets: [],
  } }));
  await page.goto("/dashboard");
  const card = page.locator(".ai-stat").filter({ hasText: "预估费用" });
  await expect(card).toContainText("0.01 USD");
  await expect(card).toContainText("0.00 CNY");
  await expect(page.locator(".ai-call-list").getByText("0.00 USD", { exact: true })).toHaveCount(2);
  await expect(page.locator(".ai-call-list").getByText("0.00 CNY", { exact: true })).toHaveCount(1);
});

test("正文右键保留原选区并可从调色板修改文字颜色", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "右键选区");
  await body(page).fill("第一段需要改色的文字");
  await body(page).press("End");
  for (let i = 0; i < 2; i++) await body(page).press("Shift+ArrowLeft");
  const point = await page.evaluate(() => {
    const rect = getSelection()!.getRangeAt(0).getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(point.x, point.y, { button: "right" });
  await page.getByRole("menu").getByRole("button", { name: "文字颜色" }).click();
  await page.getByRole("dialog", { name: "文字颜色选色" }).getByRole("button", { name: "红色" }).click();
  await expect(body(page).locator("[data-text-color]")).toHaveText("文字");
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("每篇笔记完整分页保存对话，旧会话重试不覆盖编辑，回收站恢复历史", async ({ request }) => {
  const note = await (await request.post("/api/notes", { data: {} })).json();
  const url = "/api/notes/" + note.id;
  const turn = (i: number) => ({ id: "turn-" + i, prompt: "问题" + i, answer: "回答" + i, sources: [] });
  for (let i = 1; i <= 52; i++) expect((await request.put(url + "/chat", { data: turn(i) })).ok()).toBeTruthy();
  await request.put(url + "/chat", { data: { ...turn(1), answer: "修改后的回答" } });
  await request.put(url + "/chat?legacy", { data: turn(1) });
  const newest = await (await request.get(url + "/chat")).json();
  expect(newest.history).toHaveLength(50);
  expect(newest.history.at(-1)).toMatchObject(turn(52));
  await request.delete(url);
  expect((await request.get(url + "/chat")).status()).toBe(404);
  const trash = await (await request.get("/api/notes/trash")).json();
  const deletedAt = trash.find((item: { id: string }) => item.id === note.id).deletedAt;
  await request.post("/api/notes/trash", { data: { id: note.id, deletedAt, action: "restore" } });
  const older = await (await request.get(url + "/chat?before=" + newest.before)).json();
  expect(older.history).toEqual([{ ...turn(1), answer: "修改后的回答" }, turn(2)]);
  expect(older.before).toBeNull();
});

test("回收站恢复原文件夹和正文，原文件夹删除后恢复到未分类", async ({ page, request }) => {
  const folder = await (await request.post("/api/folders", { data: { name: "回收站验收文件夹" } })).json();
  const note = await (await request.post("/api/notes", { data: { folderId: folder.id } })).json();
  const content = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "回收站正文线索" }] }] };
  const url = "/api/notes/" + note.id;
  expect((await request.put(url, { data: { title: "回收站验收笔记", version: note.version, content } })).ok()).toBeTruthy();
  const originalCount = (await (await request.get("/api/stats")).json()).totals.notes;
  expect((await request.delete(url)).status()).toBe(204);
  expect(await (await request.get("/api/notes?q=回收站正文线索")).json()).toEqual([]);
  expect((await (await request.get("/api/stats")).json()).totals.notes).toBe(originalCount - 1);
  await page.goto("/");
  const openTrash = () => library(page).getByRole("button", { name: "回收站", exact: true }).click();
  await openTrash();
  const trash = page.getByRole("main", { name: "回收站" });
  const row = trash.getByRole("listitem").filter({ hasText: "回收站验收笔记" });
  await expect(row.locator("time")).toBeVisible();
  await row.getByRole("button", { name: "恢复" }).click();
  await expect(row).toHaveCount(0);
  expect(await (await request.get(url)).json()).toMatchObject({ id: note.id, folderId: folder.id, content });

  await request.delete(url);
  await request.delete("/api/folders/" + folder.id);
  await library(page).getByRole("button", { name: "笔记", exact: true }).click();
  await openTrash();
  await row.getByRole("button", { name: "恢复" }).click();
  await expect(row).toHaveCount(0);
  expect(await (await request.get(url)).json()).toMatchObject({ id: note.id, folderId: null, content });

  await request.delete(url);
  await library(page).getByRole("button", { name: "笔记", exact: true }).click();
  await openTrash();
  await row.getByRole("button", { name: "永久删除" }).click();
  let confirm = page.getByRole("group", { name: "永久删除笔记" });
  await confirm.getByRole("button", { name: "取消" }).click();
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "永久删除" }).click();
  confirm = page.getByRole("group", { name: "永久删除笔记" });
  await confirm.getByRole("button", { name: "永久删除" }).click();
  await expect(row).toHaveCount(0);
  expect((await request.get(url)).status()).toBe(404);
});

test("旧浏览器标签页的版本无法覆盖新保存", async ({ page, context, request }) => {
  await page.goto("/");
  await createNote(page, "版本验收");
  await expect(page.getByText("已保存", { exact: true })).toBeVisible();
  const stale = await context.newPage();
  await stale.goto("/");
  await stale.getByRole("button", { name: /版本验收/ }).click();
  const title = "另一标签页先写入";
  await page.getByRole("textbox", { name: "笔记标题" }).fill(title);
  await expect(page.getByText("已保存", { exact: true })).toBeVisible();
  await stale.getByRole("textbox", { name: "笔记标题" }).fill("旧页面的编辑");
  await expect(stale.getByText(/版本冲突/)).toBeVisible();
  const notes = await (await request.get("/api/notes?q=" + encodeURIComponent(title))).json();
  expect(notes[0].title).toBe(title);
});

test("普通 Chat Completions 响应一次展示并能插入", async ({ page, baseURL }) => {
  const target = new URL(baseURL!);
  target.port = String(Number(target.port) + 1);
  await page.goto(target.href);
  await createNote(page, "普通响应");
  await openAssistant(page);
  await send(page, "解释指针");
  await expect(result(page)).toContainText("普通响应");
  await insert(page).click();
  await expect(heading(page, "链表反转")).toBeVisible();
});

test("自动写入只追加一次，沿用发送时的模式并保留同时编辑的正文", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "同时编辑和自动写入");
  await body(page).fill("原有正文");
  await openAssistant(page);
  const mode = writingMode(page);
  const manual = mode.getByRole("button", { name: "手动插入" });
  const auto = mode.getByRole("button", { name: "自动写入" });
  await expect(manual).toHaveAttribute("aria-pressed", "true");
  await expect(mode).toHaveAccessibleDescription(/AI 先在对话中回复/);
  await auto.click();
  await expect(auto).toHaveAttribute("aria-pressed", "true");
  await expect(mode).toHaveAccessibleDescription(/追加到当前笔记末尾/);
  await send(page, "流式验收");
  await expect(result(page)).toContainText("链表反转");
  await expect(body(page)).toHaveText("原有正文");
  await manual.click();
  await body(page).press("End");
  await page.keyboard.insertText("和同时编辑的内容");
  await expect(heading(page, "链表反转")).toHaveCount(1);
  await expect(body(page).locator(":scope > p").first()).toHaveText("原有正文和同时编辑的内容");
  await expect(saved(page)).toBeVisible();
  const id = await page.evaluate(() => sessionStorage.getItem("mnotes:active"));
  expect(JSON.stringify(await (await page.request.get("/api/notes/" + id)).json())).toContain("和同时编辑的内容");
  await expect(insert(page)).toHaveCount(0);
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(body(page)).toHaveText("原有正文和同时编辑的内容");
  await send(page, "这次手动");
  await expect(insert(page)).toBeEnabled();
  await expect(heading(page, "链表反转")).toHaveCount(0);
  await auto.click();
  await page.reload();
  await openAssistant(page);
  await expect(auto).toHaveAttribute("aria-pressed", "true");
  await expect(mode).toHaveAccessibleDescription(/追加到当前笔记末尾/);
});

test("润色与翻译遵循选区确认流程，修改原选区后可复制结果", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "选区处理另一篇");
  await expect(saved(page)).toBeVisible();
  await createNote(page, "选区处理");
  await openAssistant(page);
  await writingMode(page).getByRole("button", { name: "自动写入" }).click();
  await body(page).fill("保留内容 原始文字");
  await body(page).press("End");
  for (let i = 0; i < 4; i++) await body(page).press("Shift+ArrowLeft");
  await page.getByRole("button", { name: "问 AI", exact: true }).click();
  await page.getByRole("button", { name: "润色", exact: true }).click();
  const replace = () => reply(page).getByRole("button", { name: "替换选中内容" });
  await expect(replace()).toBeEnabled();
  await expect(body(page)).toHaveText("保留内容 原始文字");
  await replace().click();
  await expect(body(page)).toHaveText("保留内容 润色后的内容");
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(body(page)).toHaveText("保留内容 原始文字");

  await body(page).press("End");
  for (let i = 0; i < 4; i++) await body(page).press("Shift+ArrowLeft");
  await page.getByRole("button", { name: "问 AI", exact: true }).click();
  await page.getByRole("button", { name: "翻译", exact: true }).click();
  for (const language of ["中文", "英语", "日语", "韩语"]) {
    await expect(page.getByRole("button", { name: language, exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: "英语", exact: true }).click();
  await page.keyboard.insertText("已经修改");
  await expect(result(page)).toHaveText("The translated sentence");
  await expect(replace()).toBeDisabled();
  await expect(reply(page).getByRole("button", { name: "复制", exact: true })).toBeEnabled();
  await expect(body(page)).toHaveText("保留内容 已经修改");

  await body(page).press("End");
  for (let i = 0; i < 4; i++) await body(page).press("Shift+ArrowLeft");
  await page.getByRole("button", { name: "问 AI", exact: true }).click();
  await page.getByRole("button", { name: "翻译", exact: true }).click();
  await page.getByRole("button", { name: "英语", exact: true }).click();
  await page.getByRole("button", { name: "取消", exact: true }).waitFor();
  await library(page).getByRole("button", { name: /选区处理另一篇/ }).click();
  await expect(body(page)).toHaveText("");
  await library(page).getByRole("button", { name: /^选区处理\s/ }).click();
  await expect(page.getByRole("article", { name: "AI 回复" })).toHaveCount(3);
  await expect(replace()).toBeDisabled();
  await expect(reply(page).getByRole("button", { name: "复制", exact: true })).toBeEnabled();
  await expect(body(page)).toHaveText("保留内容 已经修改");
});

test("问 AI 长选区菜单可点击，翻译完整发送 5,000 和 10,000 字符并拒绝 10,001", async ({ page, request }, testInfo) => {
  await page.goto("/");
  await createNote(page, "长选区验收");
  await enableFixture(page);
  const trigger = page.getByRole("button", { name: "问 AI", exact: true });
  const editor = body(page);
  function source(count: number) {
    const prefix = `翻译边界${count}·`;
    return prefix + "译".repeat(count - prefix.length - 2) + "𠮷末";
  }

  async function selectAll(text: string, bottom: boolean) {
    await editor.fill(text);
    await editor.press("Control+a");
    await page.locator(".editor-scroll").evaluate((node, end) => {
      node.scrollTop = end ? node.scrollHeight : 0;
    }, bottom);
    await expect(trigger).toBeVisible();
    await trigger.click();
    const actions = page.getByRole("group", { name: "问 AI 快捷操作" });
    await expect(actions.getByRole("button")).toHaveCount(3);
    const [box, footer] = await Promise.all([actions.boundingBox(), page.locator(".editor-footer").boundingBox()]);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    if (footer) expect(box!.y + box!.height).toBeLessThanOrEqual(footer.y);
    await actions.getByRole("button", { name: "翻译", exact: true }).click();
    const languages = page.getByRole("group", { name: "目标语言" });
    await expect(languages.getByRole("button")).toHaveText(["中文", "英语", "日语", "韩语"]);
    await expect.poll(() => page.evaluate(() => Array.from(window.getSelection()?.toString() ?? "").length))
      .toBe(Array.from(text).length);
    return languages;
  }

  for (const count of [5000, 10000]) {
    const languages = await selectAll(source(count), count === 10000);
    if (count === 10000) await page.screenshot({ path: testInfo.outputPath("selection-desktop.png"), animations: "disabled" });
    await languages.getByRole("button", { name: "英语", exact: true }).click();
    await expect(result(page)).toHaveText(`完整收到 ${count} 字符，文末 𠮷末`);
    await expect(reply(page).getByRole("button", { name: "替换选中内容" })).toBeEnabled();
    await expect(reply(page).getByRole("button", { name: "复制", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "关闭 AI 助手" }).click();
  }

  await page.setViewportSize({ width: 390, height: 844 });
  const languages = await selectAll(source(10001), true);
  await page.screenshot({ path: testInfo.outputPath("selection-narrow.png"), animations: "disabled" });
  await page.setViewportSize({ width: 390, height: 330 });
  await expect.poll(() => languages.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
  const korean = languages.getByRole("button", { name: "韩语", exact: true });
  await korean.scrollIntoViewIfNeeded();
  expect(await korean.evaluate(node => {
    const { x, y, width, height } = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  })).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("selection-short-scroll.png"), animations: "disabled" });
  const [visible, width] = await languages.evaluate(node => {
    const bounds = node.getBoundingClientRect();
    return [bounds.x >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight, bounds.width];
  });
  expect(visible).toBe(true);
  expect(width).toBeLessThan(390);
  const submitted: string[] = [];
  page.on("request", req => {
    if (new URL(req.url()).pathname === "/api/ai/assist") submitted.push(req.url());
  });
  const english = languages.getByRole("button", { name: "英语", exact: true });
  await english.click();
  const message = "最多可翻译 10,000 字符，请缩小选区";
  await expect(languages.getByRole("alert")).toHaveText(message);
  await expect(editor).toHaveText(source(10001));
  expect(submitted).toEqual([]);

  const rejected = await request.post("/api/ai/assist", {
    data: { prompt: "翻译成英语", action: "translate", language: "英语", quote: source(10001) },
  });
  expect(rejected.status()).toBe(400);
  expect(await rejected.json()).toEqual({ error: message });
});

test("粘贴图片及 PDF 上传随模型请求发送，附件可移除且发送后仍显示", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "附件笔记");
  await openAssistant(page);
  const input = page.getByRole("textbox", { name: "提示词" });
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  await input.evaluate((node, data) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob(data), value => value.charCodeAt(0))], "截图.png", { type: "image/png" }));
    node.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, png);
  const pending = page.getByLabel("待发送附件");
  await expect(pending.getByRole("img", { name: "截图.png" })).toBeVisible();
  const choose = () => page.waitForEvent("filechooser");
  const chooser = choose();
  await page.getByRole("button", { name: "添加附件" }).click();
  await (await chooser).setFiles([
    { name: "资料.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 fixture") },
    { name: "移除.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 remove") },
  ]);
  await pending.getByRole("button", { name: "移除附件 移除.pdf" }).click();
  await send(page, "附件验收");
  await expect(result(page)).toContainText("已收到图片与 PDF 的二进制数据");
  await expect(page.getByLabel("已发送附件")).toContainText("截图.png");
  await expect(page.getByLabel("已发送附件")).toContainText("资料.pdf");
  await expect(page.getByLabel("已发送附件")).not.toContainText("移除.pdf");
  await expect(pending).toHaveCount(0);
});

test("用量统一记录普通、流式、缓存和未知，并在看板按日期与模型筛选", async ({ page }) => {
  await page.goto("/");
  const billing = { gateway: {
    source: "https://example.com/pricing", currency: "CNY", tier: "standard",
    effectiveFrom: "2026-01-01T00:00:00.000Z", input: 2, cacheRead: .5, output: 3,
  } };
  const now = Date.now();
  await enableFixture(page, { mode: "response", billing });
  async function ask(prompt: string) {
    const response = await page.request.post("/api/ai/assist", { data: { prompt } });
    expect(await response.text()).toContain('"type":"done"');
  }
  await ask("一次性响应");
  await enableFixture(page, { mode: "stream", billing });
  await ask("流式响应");
  await ask("缓存命中");
  await ask("缺少用量");
  const records = await (await page.request.get(`/api/stats/ai?from=${now}&until=${Date.now() + 1}`)).json();
  expect(records.calls).toHaveLength(4);
  expect(records.calls.map((call: { total: number | null }) => call.total)).toEqual([null, 40, 40, 40]);
  expect(records.calls[0].amount).toBeNull();
  expect(records.calls[1].amount).toBeCloseTo(.000085, 9);
  expect(records.calls[2].amount).toBeCloseTo(.0001, 9);
  expect(records.calls[3].amount).toBeCloseTo(.0001, 9);
  expect(records.calls[1].price).toMatchObject({ ...billing.gateway, model: "mnotes-test-model" });
  await enableFixture(page, { billing: { gateway: { ...billing.gateway, input: 5 } } });
  const stored = await (await page.request.get(`/api/stats/ai?from=${now}&until=${Date.now() + 1}`)).json();
  expect(stored.calls[1].price.input).toBe(2);
  await page.goto("/dashboard");
  const usage = page.getByRole("region", { name: "AI 用量与费用" });
  await pickOption(page, usage.getByRole("combobox", { name: "服务商" }), "127.0.0.1:" + fixturePort);
  await pickOption(page, usage.getByRole("combobox", { name: "模型", exact: true }), "mnotes-test-model");
  await expect(usage.getByText("预估费用", { exact: true })).toBeVisible();
  await expect(usage.getByText("费用未知", { exact: true }).first()).toBeVisible();
  await expect(usage.getByRole("img", { name: /已知 Token 趋势/ })).toBeVisible();
  const custom = usage.getByRole("button", { name: "自定义", exact: true });
  const nextQuery = () => page.waitForResponse(reply => new URL(reply.url()).pathname === "/api/stats/ai");
  const today = await page.evaluate(() => {
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, "0")).join("-");
    const until = new Date(date);
    until.setDate(until.getDate() + 1);
    return { day, from: String(+date), until: String(+until) };
  });
  const filter = usage.getByRole("button", { name: "日期范围" });
  async function enterCustom() {
    const [reply] = await Promise.all([nextQuery(), custom.click()]);
    const params = new URL(reply.url()).searchParams;
    expect(Object.fromEntries(params)).toEqual({ from: today.from, until: today.until, pageSize: "30", page: "1" });
    await expect(filter).toContainText(`${today.day} 至 ${today.day}`);
    expect(await filter.locator(".gx-select-value").evaluate(label => label.scrollWidth <= label.clientWidth)).toBe(true);
    await expect(usage.locator('[data-metric="tokens"] .chart-column:only-child .chart-dot')).toHaveCSS("opacity", "1");
    await expect(usage.getByRole("combobox", { name: "服务商" })).toHaveText("全部服务商");
    await expect(usage.getByRole("combobox", { name: "模型", exact: true })).toHaveText("全部模型");
    await expect(usage.locator(".ai-pagination-status")).toContainText("第 1 /");
  }
  await enterCustom();
  await filter.click();
  const calendar = page.getByRole("dialog", { name: "日期范围" });
  const day = calendar.locator('button[data-day][tabindex="0"]');
  await expect(day).toBeFocused();
  await page.keyboard.press("Shift+PageUp");
  await expect(day).toBeFocused();
  const chosen = await day.getAttribute("data-day");
  const requests: string[] = [];
  page.on("request", req => {
    if (new URL(req.url()).pathname === "/api/stats/ai") requests.push(req.url());
  });
  await page.keyboard.press("Enter");
  await expect(calendar.getByRole("button", { name: "确认", exact: true })).toBeDisabled();
  await page.keyboard.press("Enter");
  await expect(calendar.getByRole("button", { name: "确认", exact: true })).toBeEnabled();
  expect(requests).toHaveLength(0);
  await calendar.getByRole("button", { name: "确认", exact: true }).click();
  await expect(filter).toBeFocused();
  await expect(filter).toContainText(`${chosen} 至 ${chosen}`);
  await expect(usage.getByText("此日期范围没有 AI 调用。")).toBeVisible();
  expect(requests).toHaveLength(1);
  await filter.click();
  await calendar.getByRole("button", { name: "清除", exact: true }).click();
  expect(requests).toHaveLength(1);
  await calendar.getByRole("button", { name: "确认", exact: true }).click();
  await expect(filter).toContainText("选择日期范围");
  await expect(usage.getByText("请选择有效的起止日期。")).toBeVisible();
  await Promise.all([nextQuery(), usage.getByRole("button", { name: "近 30 天", exact: true }).click()]);
  await enterCustom();
});

test("DeepSeek Flash 官方时段费率与缓存拆分", () => {
  const config = { baseURL: "https://api.deepseek.com", model: "deepseek-flash", apiKey: "", mode: "stream" as const, timeoutMs: 5000 };
  const service = modelService(config);
  const result = newModelResult();
  result.completed = true;
  result.model = config.model;
  result.usage = { prompt_tokens: 1000, prompt_cache_miss_tokens: 200, prompt_cache_hit_tokens: 800, completion_tokens: 400, total_tokens: 1400 };
  const peak = measureUsage(config, service, result, Date.parse("2026-11-26T01:00:00Z"), false);
  const offPeak = measureUsage(config, service, result, Date.parse("2026-11-26T04:00:00Z"), false);
  expect(peak.price).toMatchObject({ tier: "peak", input: .30, cacheRead: .006, output: 1.20 });
  expect(offPeak.price).toMatchObject({ tier: "off-peak", input: .15, cacheRead: .003, output: .60 });
  expect(peak.amount).toBeCloseTo(.0005448, 10);
  expect(offPeak.amount).toBeCloseTo(.0002724, 10);
  expect(deepSeekTier(Date.parse("2026-10-01T01:00:00Z"))).toBe("off-peak");
  expect(deepSeekTier(Date.parse("2026-11-29T01:00:00Z"))).toBe("off-peak");
  delete result.usage.prompt_cache_hit_tokens;
  expect(measureUsage(config, service, result, Date.parse("2026-11-26T01:00:00Z"), false).amount).toBeNull();
});

test("从任意一轮选取文字，在最新笔记光标处插入并撤销", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "对话摘录");
  await openAssistant(page);
  const prompt = page.getByRole("textbox", { name: "提示词" });
  await prompt.fill("第一次提问");
  await prompt.press("Shift+Enter");
  await expect(prompt).toHaveValue("第一次提问\n");
  await prompt.press("Enter");
  await expect(insert(page)).toBeEnabled();
  await send(page, "第二次提问");
  await expect(page.getByRole("article", { name: "AI 回复" }).getByRole("button", { name: "插入笔记" })).toHaveCount(2);
  await body(page).click();
  await page.keyboard.insertText("甲乙");
  await page.keyboard.press("ArrowLeft");
  const excerpt = page.getByRole("article", { name: "AI 回复" }).first().locator(".chat-rich").getByText("反转指向", { exact: true });
  await excerpt.scrollIntoViewIfNeeded();
  await excerpt.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  await page.getByRole("button", { name: "插入选中文字" }).click();
  await expect(body(page)).toContainText("反转指向");
  await expect(body(page)).not.toContainText("保存后继");
  await expect(body(page).locator(":scope > p").first()).toHaveText("甲");
  await expect(body(page).locator(":scope > p").last()).toHaveText("乙");
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(body(page)).toHaveText("甲乙");
  const icon = await page.request.get("/favicon.ico");
  expect(icon.ok()).toBe(true);
  await expect(page.locator('head link[rel="icon"]')).toHaveAttribute("href", /\/favicon\.ico/);
});

test("玻璃质感链接弹窗校验地址并支持插入与移除链接", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "玻璃弹窗验收");
  await body(page).click();
  await page.getByRole("button", { name: "链接", exact: true }).click();
  const modal = page.getByRole("group", { name: "插入链接" });
  await expect(modal).toBeVisible();
  const backdropBlur = await page.locator(".gx-glass-modal").evaluate(el => getComputedStyle(el).backdropFilter);
  expect(backdropBlur).toContain("blur");
  await modal.getByRole("textbox", { name: "链接地址" }).fill("ftp://invalid.example");
  await modal.getByRole("button", { name: "确认", exact: true }).click();
  await expect(modal.getByRole("alert")).toContainText("HTTP");
  await modal.getByRole("textbox", { name: "链接地址" }).fill("https://example.org/docs");
  await modal.getByRole("button", { name: "确认", exact: true }).click();
  await expect(modal).toHaveCount(0);
  await expect(body(page).locator("a[href=\"https://example.org/docs\"]")).toBeVisible();
  await body(page).locator("a[href=\"https://example.org/docs\"]").click();
  await page.getByRole("button", { name: "链接", exact: true }).click();
  await page.getByRole("group", { name: "插入链接" }).getByRole("button", { name: "移除链接" }).click();
  await expect(body(page).locator("a[href=\"https://example.org/docs\"]")).toHaveCount(0);
});

test("文件夹归类笔记，可移动、重命名和删除，删除笔记需要确认", async ({ page, request }) => {
  await page.goto("/");
  await createNote(page, "归类验收乙");
  await expect(saved(page)).toBeVisible();
  await library(page).getByRole("button", { name: "新建文件夹" }).click();
  const dialog = page.getByRole("group", { name: "新建文件夹" });
  await dialog.getByRole("textbox", { name: "文件夹名称" }).fill("算法题库");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(library(page).getByText("这里还没有笔记")).toBeVisible();

  await createNote(page, "归类验收甲");
  await expect(saved(page)).toBeVisible();
  const folder = page.getByRole("combobox", { name: "所属文件夹" });
  await expect(folder).toHaveText("算法题库");
  await expect(library(page).getByRole("button", { name: /^算法题库/ })).toContainText("1");
  await expect(library(page).getByRole("button", { name: /归类验收乙/ })).toHaveCount(0);

  await library(page).getByRole("button", { name: "新建文件夹" }).click();
  await dialog.getByRole("textbox", { name: "文件夹名称" }).fill("算法题库");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("同名");
  await dialog.getByRole("button", { name: "取消" }).click();

  await pickOption(page, folder, "未分类");
  await expect(library(page).getByText("这里还没有笔记")).toBeVisible();
  await library(page).getByRole("button", { name: /^未分类/ }).click();
  await expect(library(page).getByRole("button", { name: /归类验收甲/ })).toBeVisible();
  await pickOption(page, folder, "算法题库");
  await body(page).click();
  await page.keyboard.insertText("移动后继续编辑");
  await expect(saved(page)).toBeVisible();

  const row = library(page).locator(".folder-row", { hasText: "算法题库" });
  await row.hover();
  await row.getByRole("button", { name: "重命名文件夹" }).click();
  const rename = page.getByRole("group", { name: "重命名文件夹" });
  await rename.getByRole("textbox", { name: "文件夹名称" }).fill("刷题记录");
  await rename.getByRole("button", { name: "保存", exact: true }).click();
  await expect(folder).toHaveText("刷题记录");
  await library(page).getByRole("button", { name: /^全部笔记/ }).click();
  await expect(library(page).getByRole("button", { name: /归类验收甲/ })).toContainText("刷题记录");

  const renamed = library(page).locator(".folder-row", { hasText: "刷题记录" });
  await renamed.hover();
  await renamed.getByRole("button", { name: "删除文件夹" }).click();
  const removeFolder = page.getByRole("group", { name: "删除文件夹" });
  await expect(removeFolder).toContainText("1 篇笔记会保留");
  await removeFolder.getByRole("button", { name: "删除", exact: true }).click();
  await expect(renamed).toHaveCount(0);
  await expect(folder).toHaveCount(0);
  await expect(library(page).getByRole("button", { name: /归类验收甲/ })).toBeVisible();

  const note = library(page).locator(".note-row", { hasText: "归类验收甲" });
  await note.hover();
  await note.getByRole("button", { name: "删除笔记" }).click();
  const removeNote = page.getByRole("group", { name: "删除笔记" });
  await expect(removeNote).toContainText("归类验收甲");
  await removeNote.getByRole("button", { name: "取消" }).click();
  await expect(note).toHaveCount(1);
  await page.getByRole("button", { name: "删除当前笔记" }).click();
  await removeNote.getByRole("button", { name: "删除", exact: true }).click();
  await expect(note).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "笔记标题" })).not.toHaveValue("归类验收甲");
  expect(await (await request.get("/api/notes?q=" + encodeURIComponent("归类验收甲"))).json()).toEqual([]);
  await page.reload();
  await expect(library(page).getByRole("button", { name: /归类验收乙/ })).toBeVisible();
  await expect(note).toHaveCount(0);
});

test("拖动侧边栏边缘调整宽度，刷新后保持，双击恢复默认", async ({ page }) => {
  await page.goto("/");
  const width = async () => (await library(page).boundingBox())!.width;
  const handle = page.getByRole("separator", { name: "调整侧边栏宽度" });
  await expect.poll(width).toBe(264);
  const box = (await handle.boundingBox())!;
  const x = box.x + box.width / 2;
  await page.mouse.move(x, 300);
  await page.mouse.down();
  await page.mouse.move(x + 96, 300, { steps: 8 });
  await page.mouse.up();
  await expect.poll(width).toBe(360);
  await page.reload();
  await expect.poll(width).toBe(360);
  await handle.press("ArrowLeft");
  await expect.poll(width).toBe(344);
  await handle.dblclick();
  await expect.poll(width).toBe(264);
});

test("中小屏保留正文宽度，并可从抽屉打开目录、笔记列表和看板", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "响应式编排验收");
  await body(page).fill("目录测试章节");
  await page.getByRole("button", { name: "一级标题", exact: true }).click();
  await expect(saved(page)).toBeVisible();
  await library(page).locator(".note-row-main", { hasText: "响应式编排验收" }).click();
  await openAssistant(page);

  for (const width of [1600, 1440, 1280, 1024, 820, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const minWidth = width === 1024 || width === 1280 ? 500 : width > 780 ? 385 : width - 50;
    await expect.poll(() => body(page).evaluate(el => el.getBoundingClientRect().width)).toBeGreaterThan(minWidth);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    if (width >= 960) {
      await expect.poll(() => page.evaluate(() => {
        const bottom = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().bottom;
        return [bottom(".editor-header") - bottom(".assistant-header"), bottom(".format-bar") - bottom(".assistant-writing")];
      })).toEqual([0, 0]);
    }
    if (width === 1024) {
      const assistant = page.getByRole("complementary", { name: "AI 助手" });
      await expect(assistant).toHaveCSS("position", "relative");
      await expect(library(page)).toHaveClass(/library-collapsed/);
      const formats = page.getByRole("toolbar", { name: "正文格式" });
      for (const name of ["插入", "更多格式"]) {
        const toggle = formats.getByRole("button", { name, exact: true });
        await toggle.click();
        const panel = formats.locator("#" + await toggle.getAttribute("aria-controls"));
        await expect(panel).toHaveCSS("transition-property", /grid-template-rows/);
        await expect.poll(() => panel.evaluate(el => {
          const row = el.getBoundingClientRect();
          const editor = el.closest(".editor-pane")!.getBoundingClientRect();
          const mode = document.querySelector(".assistant-writing")!.getBoundingClientRect();
          return [row.left - editor.left, row.right - editor.right, row.top - mode.bottom];
        })).toEqual([0, 0, 0]);
      }
      await formats.getByRole("button", { name: "更多格式" }).press("Enter");
      await expect(formats.getByRole("button", { name: "斜体", exact: true })).toBeHidden();
      await body(page).click();
      await expect(body(page)).toBeFocused();
      await expect(assistant).toBeVisible();
    }
  }

  const assistant = page.getByRole("complementary", { name: "AI 助手" });
  const closeAssistant = assistant.getByRole("button", { name: "关闭 AI 助手" });
  await expect(closeAssistant).toBeInViewport();
  await expect(closeAssistant).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(assistant).toBeHidden();
  await page.getByRole("button", { name: "目录", exact: true }).click();
  const toc = page.getByRole("complementary", { name: "笔记目录" });
  await toc.getByRole("button", { name: "目录测试章节" }).click();
  await expect(toc).toBeHidden();
  const formats = page.getByRole("toolbar", { name: "正文格式" });
  await expect(formats.getByRole("button", { name: "无序列表", exact: true })).toBeInViewport();
  await expect.poll(() => formats.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  await formats.getByRole("button", { name: "插入", exact: true }).click();
  await expect(formats.getByRole("button", { name: "插入表格" })).toBeInViewport();
  await formats.getByRole("button", { name: "链接", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "链接地址" })).toBeVisible();
  await page.getByRole("button", { name: "关闭弹窗" }).click();
  await page.getByRole("button", { name: "更多", exact: true }).click();
  await page.getByRole("button", { name: "导出笔记" }).click();
  await expect(page.getByRole("menuitem", { name: /导出为 Markdown/ })).toBeInViewport();
  await page.keyboard.press("Escape");

  const openLibrary = page.getByRole("button", { name: "笔记列表", exact: true });
  await openLibrary.click();
  await expect(library(page).getByRole("button", { name: "导入笔记" })).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(openLibrary).toBeFocused();
  await openLibrary.click();
  await library(page).getByRole("button", { name: "看板" }).click();
  await expect(page.getByRole("main", { name: "看板" })).toBeVisible();
  await expect(library(page)).toBeHidden();
  const activity = page.getByRole("region", { name: "笔记活动" });
  await expect(activity.getByRole("group", { name: "统计范围" })).toBeVisible();
  const chartDetails = activity.locator('summary[aria-label="新增笔记明细数据"]');
  await chartDetails.focus();
  await page.keyboard.press("Enter");
  await expect(activity.getByRole("region", { name: "新增笔记数据表" }).getByRole("row")).toHaveCount(8);
});

test("编辑器底部显示字数和修改时间", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "字数验收");
  const info = page.getByLabel("笔记信息");
  await expect(info).toContainText("0 字");
  await body(page).click();
  await page.keyboard.insertText("链表反转 linked list 2 步");
  await expect(info).toContainText("8 字");
  await expect(info).toContainText(/修改于 \d{4}年\d{1,2}月\d{1,2}日 \d{2}:\d{2}/);
});

test("看板展示新增笔记、编辑次数排行和文件夹分布，可从排行打开笔记", async ({ page, request }) => {
  await page.goto("/");
  await createNote(page, "看板验收");
  await body(page).click();
  await page.keyboard.insertText("第一次编辑");
  await pickOption(page, page.getByRole("combobox", { name: "段落与标题层级" }), "H1 一级标题");
  await expect(saved(page)).toBeVisible();
  const stats = await (await request.get("/api/stats?days=7")).json();
  expect(stats.daily).toHaveLength(7);
  expect(stats.daily.at(-1).created).toBeGreaterThan(0);
  expect(stats.daily.at(-1).edits).toBeGreaterThan(0);
  expect(stats.totals.words).toBeGreaterThan(0);

  await page.getByRole("button", { name: "看板", exact: true }).click();
  const board = page.getByRole("main", { name: "看板" });
  await expect(board.getByRole("img", { name: /新增笔记，共 [1-9]\d* 篇/ })).toBeVisible();
  await expect(board.getByRole("img", { name: /编辑次数，共 [1-9]\d* 次/ })).toBeVisible();
  await expect(board.getByRole("heading", { name: "文件夹分布" })).toBeVisible();
  const noteCharts = board.getByRole("region", { name: "笔记活动" });
  await expect(noteCharts.locator(".chart-column")).toHaveCount(14);
  await board.getByRole("group", { name: "统计范围" }).getByRole("button", { name: "近 30 天" }).click();
  await expect(noteCharts.locator(".chart-column")).toHaveCount(60);

  await library(page).getByRole("button", { name: "笔记", exact: true }).click();
  await expect(heading(page, "第一次编辑")).toBeVisible();
  await library(page).getByRole("button", { name: "看板", exact: true }).click();
  await expect(board).toBeVisible();
  const top = board.locator(".rank-row").first();
  const title = await top.locator(".rank-title").innerText();
  await top.click();
  await expect(page.getByRole("textbox", { name: "笔记标题" })).toHaveValue(title);
});

test("设置页添加模型、测试连通性并切换助手使用的模型", async ({ page, baseURL, request }) => {
  const fixture = new URL(baseURL!);
  fixture.port = String(Number(fixture.port) - 1);
  await page.goto("/");
  await library(page).getByRole("button", { name: "设置", exact: true }).click();
  const settings = page.getByRole("main", { name: "设置" });
  const env = settings.getByRole("article", { name: "环境变量配置" });
  await expect(env).toHaveCount(0);
  const unconfigured = await request.post("/api/ai/assist", { data: { prompt: "旧环境变量测试" } });
  expect(unconfigured.status()).toBe(503);

  await settings.getByRole("button", { name: "添加模型" }).click();
  const form = page.getByRole("group", { name: "添加模型" });
  await form.getByRole("button", { name: "保存", exact: true }).click();
  await expect(form.getByRole("alert")).toContainText("名称");
  await form.getByLabel("名称").fill("一次性测试模型");
  await form.getByLabel("模型 ID").fill("mnotes-test-model");
  await form.getByLabel("接口地址").fill(fixture.origin + "/v1/");
  await form.getByLabel("API Key").fill("wrong-key");
  await pickOption(page, form.getByLabel("响应方式"), "一次性");
  await form.getByRole("button", { name: "测试连接" }).click();
  await expect(form.getByRole("status")).toContainText("鉴权失败");
  await form.getByLabel("API Key").fill("mnotes-test-key");
  await form.getByRole("button", { name: "测试连接" }).click();
  await expect(form.getByRole("status")).toContainText("连接成功");
  await form.getByRole("button", { name: "保存", exact: true }).click();
  await expect(form).toHaveCount(0);

  const card = settings.getByRole("article", { name: "一次性测试模型" });
  await expect(card).toContainText("····-key");
  await expect(card).toContainText(fixture.origin + "/v1");
  expect(await (await request.get("/api/settings/models")).text()).not.toContain("mnotes-test-key");
  expect((await request.post("/api/ai/assist", { data: { prompt: "模型已保存但尚未启用" } })).status()).toBe(503);
  await card.getByRole("button", { name: "设为当前" }).click();
  await expect(card).toContainText("使用中");
  await expect(env).toHaveCount(0);

  await card.getByRole("button", { name: "编辑模型" }).click();
  const edit = page.getByRole("group", { name: "编辑模型" });
  await edit.getByLabel("名称").fill("改名后的模型");
  await edit.getByRole("button", { name: "保存", exact: true }).click();
  const renamed = settings.getByRole("article", { name: "改名后的模型" });
  await renamed.getByRole("button", { name: "测试连接" }).click();
  await expect(renamed.getByRole("status")).toContainText("连接成功");

  await library(page).getByRole("button", { name: "笔记", exact: true }).click();
  await createNote(page, "模型切换");
  await openAssistant(page);
  await send(page, "解释指针");
  await expect(result(page)).toContainText("普通响应");

  await library(page).getByRole("button", { name: "设置", exact: true }).click();
  await renamed.getByRole("button", { name: "删除模型" }).click();
  await page.getByRole("group", { name: "删除模型" }).getByRole("button", { name: "删除", exact: true }).click();
  await expect(renamed).toHaveCount(0);
  await expect(settings.getByText(/AI 尚未配置/)).toBeVisible();
});

test("设置表单可用键盘切换 Gemini 档位，嵌套日期浮层可独立关闭", async ({ page }) => {
  await page.goto("/settings");
  await page.getByRole("button", { name: "添加模型", exact: true }).click();
  const form = page.getByRole("group", { name: "添加模型" });
  await form.getByLabel("接口地址").fill("https://generativelanguage.googleapis.com/v1beta");
  const tier = form.getByRole("combobox", { name: "Gemini API 计费档位" });
  await tier.press("ArrowDown");
  await tier.press("ArrowDown");
  await tier.press("Enter");
  await expect(tier).toHaveText("免费");

  await form.getByLabel("接口地址").fill("https://gateway.example.com/v1");
  await form.getByRole("checkbox", { name: "使用网关公布的费率" }).check();
  const effective = form.getByRole("button", { name: "生效时间" });
  await effective.click();
  const calendar = page.getByRole("dialog", { name: "生效时间" });
  await expect(calendar).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(calendar).toBeHidden();
  await expect(form).toBeVisible();
  await expect(effective).toBeFocused();
  await effective.click();
  await calendar.getByLabel("时间（24 小时制）").fill("09:30");
  await calendar.getByRole("button", { name: "确认", exact: true }).click();
  await expect(effective).toContainText("09:30");
});

test("个人资料保存昵称、简介和头像，并显示在侧边栏", async ({ page }) => {
  const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  await page.goto("/");
  const chip = library(page).getByRole("button", { name: "个人资料" });
  await expect(chip).toContainText("未设置昵称");
  await chip.click();
  const profile = page.getByRole("region", { name: "个人资料" });
  await profile.getByLabel("昵称").fill("黄同学");
  await profile.getByLabel("身份").fill("Java 学习者");
  await profile.getByLabel("邮箱").fill("not-an-email");
  await profile.getByLabel("简介").fill("正在复习链表和循环。");
  await profile.getByLabel("选择头像图片").setInputFiles({ name: "avatar.png", mimeType: "image/png", buffer: Buffer.from(pixel, "base64") });
  await expect(profile.locator(".gx-avatar img")).toBeVisible();
  await profile.getByRole("button", { name: "保存资料" }).click();
  await expect(profile.getByRole("alert")).toContainText("邮箱");
  await expect(chip).toContainText("未设置昵称");
  await profile.getByLabel("邮箱").fill("huang@example.com");
  await profile.getByRole("button", { name: "保存资料" }).click();
  await expect(profile.getByRole("status")).toHaveText("个人资料已保存");
  await expect(chip).toContainText("黄同学");
  await expect(chip).toContainText("Java 学习者");
  await expect(chip.locator("img")).toBeVisible();
  await page.reload();
  await expect(chip).toContainText("黄同学");
  await chip.click();
  await expect(profile.getByLabel("简介")).toHaveValue("正在复习链表和循环。");
  await expect(profile.getByLabel("邮箱")).toHaveValue("huang@example.com");
});

test("拖动笔记放入目标文件夹或移回未分类", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "拖拽归档笔记");
  await expect(saved(page)).toBeVisible();

  await library(page).getByRole("button", { name: "新建文件夹" }).click();
  const dialog = page.getByRole("group", { name: "新建文件夹" });
  await dialog.getByRole("textbox", { name: "文件夹名称" }).fill("拖拽目标库");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await library(page).getByRole("button", { name: /^全部笔记/ }).click();

  const noteBtn = library(page).locator(".note-row-main", { hasText: "拖拽归档笔记" });
  const targetFolder = library(page).locator(".folder-row", { hasText: "拖拽目标库" });
  await noteBtn.dragTo(targetFolder);

  await expect(targetFolder).toContainText("1");
  await expect(page.getByRole("combobox", { name: "所属文件夹" })).toHaveText("拖拽目标库");

  const unfiledRow = library(page).locator(".folder-row", { hasText: "未分类" });
  await noteBtn.dragTo(unfiledRow);
  await expect(targetFolder).toContainText("0");
  await expect(page.getByRole("combobox", { name: "所属文件夹" })).toHaveText("未分类");
});

test("AI 助手栏左缘支持拖动调整宽度、刷新保持并双击恢复默认", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "助手宽度验收");
  await openAssistant(page);
  const assistant = page.getByRole("complementary", { name: "AI 助手" });
  const width = async () => Math.round((await assistant.boundingBox())!.width);
  const handle = page.getByRole("separator", { name: "调整 AI 助手宽度" });
  await expect.poll(width).toBe(384);

  const box = (await handle.boundingBox())!;
  const x = box.x + box.width / 2;
  await page.mouse.move(x, 320);
  await page.mouse.down();
  await page.mouse.move(x - 96, 320, { steps: 8 });
  await page.mouse.up();
  await expect.poll(width).toBe(480);

  await page.reload();
  await openAssistant(page);
  await expect.poll(width).toBe(480);

  await handle.press("ArrowRight");
  await expect.poll(width).toBe(464);
  await handle.dblclick();
  await expect.poll(width).toBe(384);
});

test("支持批量导入 Markdown、PDF、Word 与 Excel，Excel 自动填充到表格", async ({ page }) => {
  // 1. Markdown buffer
  const mdBuffer = Buffer.from("# 批量导入概览\n\n## 第一节\n\n这里是 Markdown 导入段落。\n", "utf-8");

  // 2. Minimal valid PDF buffer
  const pdfStream = "BT /F1 18 Tf 72 720 Td (Imported PDF Study Note 2026) Tj ET";
  const pdfText = [
    "%PDF-1.4",
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj",
    `4 0 obj << /Length ${pdfStream.length} >> stream\n${pdfStream}\nendstream endobj`,
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
    "xref\n0 6\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n0000000241 00000 n \n0000000353 00000 n ",
    "trailer << /Size 6 /Root 1 0 R >>\nstartxref\n423\n%%EOF",
  ].join("\n");
  const pdfBuffer = Buffer.from(pdfText, "utf-8");

  // 3. Minimal valid DOCX buffer via jszip
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const JSZip = require("jszip");
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Word章节标题</w:t></w:r></w:p><w:p><w:r><w:t>Word导入正文验证。</w:t></w:r></w:p></w:body></w:document>`,
  );
  const docxBuffer: Buffer = await zip.generateAsync({ type: "nodebuffer" });

  // 4. Real Excel (.xlsx) workbook buffer
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ["课程模块", "掌握程度", "复习次数"],
    ["单链表反转", "熟练", "5"],
    ["二分查找", "待强化", "2"],
  ]);
  XLSX.utils.book_append_sheet(wb, ws, "复习进度表");
  const xlsxBuffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;

  await page.goto("/");
  await library(page).getByRole("button", { name: "新建文件夹" }).click();
  const folderModal = page.getByRole("group", { name: "新建文件夹" });
  await folderModal.getByRole("textbox", { name: "文件夹名称" }).fill("导入资料库");
  await folderModal.getByRole("button", { name: "保存", exact: true }).click();

  await library(page).getByRole("button", { name: "导入笔记" }).click();
  const importModal = page.getByRole("group", { name: "导入笔记" });
  await expect(importModal).toBeVisible();
  await expect(importModal.getByLabel("导入到文件夹")).toHaveText("导入资料库");

  await importModal.getByLabel("选择导入文件").setInputFiles([
    { name: "算法讲义.md", mimeType: "text/markdown", buffer: mdBuffer },
    { name: "英文讲义.pdf", mimeType: "application/pdf", buffer: pdfBuffer },
    { name: "课堂纪要.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: docxBuffer },
    { name: "成绩统计表.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: xlsxBuffer },
  ]);

  await expect(importModal.getByRole("button", { name: "批量导入 (4 个文件)" })).toBeVisible();
  await importModal.getByRole("button", { name: "批量导入 (4 个文件)" }).click();
  await expect(importModal).toHaveCount(0);

  await expect(library(page).locator(".folder-row", { hasText: "导入资料库" })).toContainText("4");

  await library(page).getByRole("button", { name: /成绩统计表/ }).click();
  await expect(body(page).locator("table th")).toHaveText(["课程模块", "掌握程度", "复习次数"]);
  await expect(body(page).locator("table td")).toContainText(["单链表反转", "熟练", "5", "二分查找", "待强化", "2"]);

  await library(page).getByRole("button", { name: /课堂纪要/ }).click();
  await expect(body(page)).toContainText("Word导入正文验证");

  await library(page).getByRole("button", { name: /英文讲义/ }).click();
  await expect(body(page)).toContainText("Imported PDF Study Note 2026");
});

test("点击笔记弹出专属目录侧边栏，点击目录标题跳转到正文对应位置", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "长文目录验收");
  const toc = page.getByRole("complementary", { name: "笔记目录" });
  await expect(toc).toBeHidden();

  await body(page).click();
  await page.keyboard.insertText("第一章 链表结构");
  await page.getByRole("button", { name: "一级标题", exact: true }).click();
  for (let i = 0; i < 18; i++) {
    await body(page).press("End");
    await body(page).press("Enter");
    await page.keyboard.insertText(`这是第一章的第 ${i + 1} 段详细推导内容，用于撑开滚动区域。`);
  }
  await body(page).press("End");
  await body(page).press("Enter");
  await page.keyboard.insertText("第二章 指针迭代法");
  await page.getByRole("button", { name: "二级标题", exact: true }).click();
  for (let i = 0; i < 14; i++) {
    await body(page).press("End");
    await body(page).press("Enter");
    await page.keyboard.insertText(`这是第二章的第 ${i + 1} 段详细练习记录。`);
  }
  await expect(saved(page)).toBeVisible();

  await page.locator(".editor-scroll").evaluate(el => { el.scrollTop = 0; });
  await library(page).locator(".note-row-main", { hasText: "长文目录验收" }).click();
  await expect(toc).toBeVisible();
  await expect(toc.getByRole("button", { name: "第一章 链表结构" })).toBeVisible();
  const secondChapter = toc.getByRole("button", { name: "第二章 指针迭代法" });
  await expect(secondChapter).toBeVisible();

  // 验证目录侧边栏位于笔记编辑器左侧，且支持拖拽调节宽度与持久化折叠展开状态
  const tocBox = (await toc.boundingBox())!;
  const editorBox = (await page.getByRole("region", { name: "笔记编辑器" }).boundingBox())!;
  expect(tocBox.x + tocBox.width).toBeLessThanOrEqual(editorBox.x + 2);

  await secondChapter.click();
  await expect.poll(() => page.locator(".editor-scroll").evaluate(el => el.scrollTop)).toBeGreaterThan(180);

  const tocHandle = page.getByRole("separator", { name: "调整目录宽度" });
  const hBox = (await tocHandle.boundingBox())!;
  await page.mouse.move(hBox.x + hBox.width / 2, 260);
  await page.mouse.down();
  await page.mouse.move(hBox.x + hBox.width / 2 + 54, 260, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await toc.boundingBox())!.width)).toBe(290);

  await page.reload();
  await expect(toc).toBeVisible();
  await expect.poll(async () => Math.round((await toc.boundingBox())!.width)).toBe(290);

  await toc.getByRole("button", { name: "收起目录" }).click();
  await expect(toc).toBeHidden();
  await page.reload();
  await expect(toc).toBeHidden();
});

test("全站路由切换支持 ViewTransition 平滑过渡、浏览器前进后退与无障碍减少动画", async ({ page }) => {
  await page.goto("/");
  const sidebar = library(page);
  const sidebarVtName = await sidebar.evaluate(el => getComputedStyle(el).viewTransitionName);
  expect(sidebarVtName).toBe("none");

  await sidebar.getByRole("button", { name: "看板", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("main", { name: "看板" })).toBeVisible();

  await sidebar.getByRole("button", { name: "设置", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole("main", { name: "设置" })).toBeVisible();

  await page.getByRole("main", { name: "设置" }).getByRole("button", { name: "个人资料" }).click();
  await expect(page).toHaveURL(/\/settings\?tab=profile$/);
  await expect(page.getByRole("region", { name: "个人资料" })).toBeVisible();

  // 浏览器后退 / 前进
  await page.goBack();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole("region", { name: "模型配置" })).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("main", { name: "看板" })).toBeVisible();

  await page.goForward();
  await expect(page).toHaveURL(/\/settings$/);

  // 验证 prefers-reduced-motion 无障碍规则已写入样式表
  await page.emulateMedia({ reducedMotion: "reduce" });
  const hasReducedRule = await page.evaluate(() => {
    for (const sheet of Array.from(document.styleSheets)) {
      for (const rule of Array.from(sheet.cssRules)) {
        if (rule instanceof CSSMediaRule && rule.conditionText.includes("prefers-reduced-motion")) {
          return rule.cssText.includes("view-transition");
        }
      }
    }
    return false;
  });
  expect(hasReducedRule).toBe(true);
});

test("深浅色主题按钮支持跟随系统、动画切换、持久化与首屏防闪烁", async ({ browser }) => {
  const context = await browser.newContext({ colorScheme: "dark", viewport: { width: 1440, height: 920 } });
  const page = await context.newPage();
  await page.goto("/");

  // 首次访问默认跟随系统深色主题，无闪烁直接写入 html[data-theme="dark"]
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const sw = page.getByRole("switch", { name: "深色模式" });
  await expect(sw).toBeChecked();
  const darkBg = await page.locator("body").evaluate(el => getComputedStyle(el).backgroundColor);
  expect(darkBg).not.toBe("rgb(244, 245, 247)");

  // 点击太阳/月亮动画开关切换为浅色并持久化保存
  await page.locator(".bn-toggle").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(sw).not.toBeChecked();

  // 刷新后仍保持用户上次选择的浅色模式（覆盖系统深色偏好）
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(sw).not.toBeChecked();

  // 再次切换回深色并刷新核验
  await page.locator(".bn-toggle").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await context.close();
});

test("编辑器自定义行列网格新建表格，支持插删行列与删除整表并持久化", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "自定义表格验收");
  await body(page).click();

  await page.getByRole("button", { name: "插入表格", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "插入表格设置" });
  await expect(picker).toBeVisible();

  // 通过可视化网格选择 2 行 4 列表格插入
  await picker.getByRole("button", { name: "插入 2 行 4 列表格" }).click();
  await expect(picker).toHaveCount(0);
  await expect(body(page).locator("table tr")).toHaveCount(2);
  await expect(body(page).locator("table tr").first().locator("th, td")).toHaveCount(4);

  // 点击首个单元格，测试上下插行、左右插列、删行、删列
  await body(page).locator("table th").first().click();
  const tableBar = page.getByRole("toolbar", { name: "表格操作" });
  await expect(tableBar).toBeVisible();

  await tableBar.getByRole("button", { name: "下方插行" }).click();
  await expect(body(page).locator("table tr")).toHaveCount(3);

  await body(page).locator("table tr").nth(1).locator("td").first().click();
  await page.keyboard.insertText("核心数据格");
  await tableBar.getByRole("button", { name: "上方插行" }).click();
  await expect(body(page).locator("table tr")).toHaveCount(4);

  await tableBar.getByRole("button", { name: "左侧插列" }).click();
  await expect(body(page).locator("table tr").first().locator("th, td")).toHaveCount(5);

  await tableBar.getByRole("button", { name: "右侧插列" }).click();
  await expect(body(page).locator("table tr").first().locator("th, td")).toHaveCount(6);

  // 切换到末行末列的空白单元格，验证删除指定行与指定列不会误删「核心数据格」
  await body(page).locator("table tr").last().locator("td").last().click();
  await tableBar.getByRole("button", { name: "删除当前列" }).click();
  await expect(body(page).locator("table tr").first().locator("th, td")).toHaveCount(5);

  await body(page).locator("table tr").last().locator("td").last().click();
  await tableBar.getByRole("button", { name: "删除当前行" }).click();
  await expect(body(page).locator("table tr")).toHaveCount(3);
  await expect(saved(page)).toBeVisible();

  // 刷新后表格结构与内容完整保留
  await page.reload();
  await expect(body(page).locator("table tr")).toHaveCount(3);
  await expect(body(page).locator("table tr").first().locator("th, td")).toHaveCount(5);
  await expect(body(page).locator("table")).toContainText("核心数据格");

  // 删除整个表格
  await body(page).locator("table td").first().click();
  await page.getByRole("toolbar", { name: "表格操作" }).getByRole("button", { name: "删除表格" }).click();
  await expect(body(page).locator("table")).toHaveCount(0);
});

test("AI 模型设置支持动态拉取、搜索选择、地址或密钥变更清理过期列表及手动输入回退", async ({ page, baseURL }) => {
  const fixture = new URL(baseURL!);
  fixture.port = String(Number(fixture.port) - 1);

  await page.goto("/settings");
  const settings = page.getByRole("main", { name: "设置" });
  await settings.getByRole("button", { name: "添加模型" }).click();
  const modal = page.getByRole("group", { name: "添加模型" });

  await modal.getByLabel("名称").fill("动态拉取模型");
  await modal.getByLabel("接口地址").fill(fixture.origin + "/v1");

  // 1. 错误密钥时提示鉴权失败，且保留手动输入能力
  await modal.getByLabel("API Key").fill("bad-secret");
  await modal.getByRole("button", { name: "获取模型列表" }).click();
  await expect(modal.locator(".model-catalog-error")).toContainText("鉴权失败");
  await expect(modal.locator("input[aria-label='模型 ID']")).toBeVisible();

  // 2. 正确密钥拉取列表，展示可搜索下拉框
  await modal.getByLabel("API Key").fill("mnotes-test-key");
  await modal.getByRole("button", { name: "获取模型列表" }).click();
  await expect(modal.locator(".model-catalog-hint")).toContainText("已获取 3 个可用模型");

  const modelCombo = modal.getByRole("combobox", { name: "模型 ID" });
  await expect(modelCombo).toBeVisible();
  await modelCombo.click();
  const searchBox = page.getByRole("searchbox", { name: "搜索模型 ID…" });
  await searchBox.fill("mnotes-test");
  await page.getByRole("listbox").getByRole("option", { name: /mnotes-test-model/ }).click();
  await expect(modelCombo).toContainText("mnotes-test-model");

  // 3. 修改接口地址后，立即清除旧接口的模型下拉列表，避免串用过期列表
  await modal.getByLabel("接口地址").fill(fixture.origin + "/empty-v1");
  await expect(modal.getByRole("combobox", { name: "模型 ID" })).toHaveCount(0);
  await expect(modal.locator("input[aria-label='模型 ID']")).toBeVisible();

  // 4. 空模型列表处理 + 手动输入回退保存并用该模型实际问答
  await modal.getByRole("button", { name: "获取模型列表" }).click();
  await expect(modal.locator(".model-catalog-hint")).toContainText("空的模型列表");
  await modal.getByLabel("接口地址").fill(fixture.origin + "/v1");
  await modal.locator("input[aria-label='模型 ID']").fill("mnotes-test-model");
  await modal.getByRole("button", { name: "保存", exact: true }).click();
  await expect(modal).toHaveCount(0);

  const card = settings.getByRole("article", { name: "动态拉取模型" });
  await card.getByRole("button", { name: "设为当前" }).click();
  await expect(card).toContainText("使用中");
});

test("支持完整 H1 至 H6 标题选择与 Markdown 快捷输入，并支持导出为 docx、pdf、md", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "全层级导出:测试*笔记?");
  const headingSelect = page.getByRole("combobox", { name: "段落与标题层级" });

  // 通过下拉框创建 H3，通过 Markdown 快捷语法创建 H1..H6（覆盖 #### 至 ######）
  await body(page).click();
  await page.keyboard.insertText("一级总纲");
  await pickOption(page, headingSelect, "H1 一级标题");
  await body(page).press("End");
  await body(page).press("Enter");

  await page.keyboard.insertText("二级模块");
  await pickOption(page, headingSelect, "H2 二级标题");
  await body(page).press("End");
  await body(page).press("Enter");

  await page.keyboard.insertText("三级专题");
  await pickOption(page, headingSelect, "H3 三级标题");
  await body(page).press("End");
  await body(page).press("Enter");

  await page.keyboard.type("#### ");
  await page.keyboard.insertText("四级小节");
  await body(page).press("Enter");

  await page.keyboard.type("##### ");
  await page.keyboard.insertText("五级要点");
  await body(page).press("Enter");

  await page.keyboard.type("###### ");
  await page.keyboard.insertText("六级细节");
  await body(page).press("Enter");

  await expect(headingSelect).toHaveText("正文");
  await page.keyboard.insertText("这是包含中文、代码与表格的正文段落。");

  // 验证 H1..H6 均已渲染并进入左侧目录侧边栏
  for (const lv of [1, 2, 3, 4, 5, 6]) {
    await expect(body(page).locator(`h${lv}`)).toHaveCount(1);
  }
  await page.getByRole("region", { name: "笔记编辑器" }).getByRole("button", { name: "目录" }).click();
  const toc = page.getByRole("complementary", { name: "笔记目录" });
  await expect(toc.locator(".toc-item")).toHaveCount(6);
  await expect(toc).toContainText("六级细节");
  await expect(saved(page)).toBeVisible();

  // 刷新后 H1..H6 层级不丢失
  await page.reload();
  for (const lv of [1, 2, 3, 4, 5, 6]) {
    await expect(body(page).locator(`h${lv}`)).toHaveCount(1);
  }

  // 导出为 Markdown (.md)，验证非法文件名字符已过滤且保留 # 至 ######
  await page.getByRole("button", { name: "导出笔记" }).click();
  const [mdDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("menuitem", { name: /导出为 Markdown/ }).click(),
  ]);
  expect(mdDownload.suggestedFilename()).toBe("全层级导出_测试_笔记_.md");
  const mdStream = await mdDownload.createReadStream();
  const mdChunks: Buffer[] = [];
  for await (const chunk of mdStream) mdChunks.push(Buffer.from(chunk));
  const mdText = Buffer.concat(mdChunks).toString("utf-8");
  expect(mdText).toContain("# 一级总纲");
  expect(mdText).toContain("#### 四级小节");
  expect(mdText).toContain("###### 六级细节");

  // 导出为 Word (.docx)，用 mammoth 反向解析验证标题与正文可编辑保留
  await page.getByRole("button", { name: "导出笔记" }).click();
  const [docxDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("menuitem", { name: /导出为 Word/ }).click(),
  ]);
  expect(docxDownload.suggestedFilename()).toBe("全层级导出_测试_笔记_.docx");
  const docxStream = await docxDownload.createReadStream();
  const docxChunks: Buffer[] = [];
  for await (const chunk of docxStream) docxChunks.push(Buffer.from(chunk));
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mammoth = require("mammoth");
  const docxParsed = await mammoth.extractRawText({ buffer: Buffer.concat(docxChunks) });
  expect(docxParsed.value).toContain("一级总纲");
  expect(docxParsed.value).toContain("六级细节");
  expect(docxParsed.value).toContain("这是包含中文、代码与表格的正文段落。");

  // 导出为 PDF (.pdf)，用 unpdf 解析验证 PDF 有效且中文无乱码
  await page.getByRole("button", { name: "导出笔记" }).click();
  const [pdfDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("menuitem", { name: /导出为 PDF/ }).click(),
  ]);
  expect(pdfDownload.suggestedFilename()).toBe("全层级导出_测试_笔记_.pdf");
  const pdfStream = await pdfDownload.createReadStream();
  const pdfChunks: Buffer[] = [];
  for await (const chunk of pdfStream) pdfChunks.push(Buffer.from(chunk));
  const pdfBuf = Buffer.concat(pdfChunks);
  expect(pdfBuf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { extractText } = require("unpdf");
  const pdfParsed = await extractText(new Uint8Array(pdfBuf), { mergePages: true });
  expect(pdfParsed.text).toContain("一级总纲");
  expect(pdfParsed.text).toContain("六级细节");

  // 确认导出操作未篡改原始笔记内容
  await expect(page.getByRole("textbox", { name: "笔记标题" })).toHaveValue("全层级导出:测试*笔记?");
});
test("问 AI 浮动跟随选中文本区域出现，且超长选区文本不会撑破输入框边界", async ({ page }) => {
  await page.goto("/");
  await createNote(page, "超长选区与跟随浮窗验收");
  await body(page).click();

  const longParagraph =
    "一条语句，也必须使用 {}，语句换行并正确缩进。使用现有工具链保持编码一致，未经用户明确要求不执行 Git 提交、推送或破坏性命令；" +
    "当选中这段超长规范说明点击问 AI 时，引用卡片应当自动折行截断并严格限制在输入框宽度之内，绝不能把关闭按钮或发送按钮顶出右侧边界。".repeat(3);

  await page.keyboard.insertText("上方占位段落");
  await body(page).press("Enter");
  await body(page).press("Enter");
  await page.keyboard.insertText(longParagraph);

  const targetP = body(page).locator("p", { hasText: "一条语句" });
  const pBox = (await targetP.boundingBox())!;

  // 拖选整段超长文字
  await page.mouse.move(pBox.x + 6, pBox.y + 8);
  await page.mouse.down();
  await page.mouse.move(pBox.x + pBox.width - 12, pBox.y + pBox.height - 6, { steps: 8 });
  await page.mouse.up();

  // 1. 确认顶部工具栏内不存在「问 AI」，而浮动「问 AI」紧跟在选区下方出现
  await expect(page.locator(".format-bar").getByRole("button", { name: "问 AI" })).toHaveCount(0);
  const askBtn = page.getByRole("button", { name: "问 AI", exact: true });
  await expect(askBtn).toBeVisible();
  const askBox = (await askBtn.boundingBox())!;
  expect(askBox.y).toBeGreaterThanOrEqual(pBox.y + pBox.height - 4);
  expect(askBox.y).toBeLessThanOrEqual(pBox.y + pBox.height + 28);

  // 2. 点击浮动「问 AI」，验证浮动按钮收起且超长引用卡片严格不超出 AI 助手面板边界
  await askBtn.click();
  await page.getByRole("button", { name: "自由提问", exact: true }).click();
  await expect(askBtn).toHaveCount(0);

  const assistant = page.getByRole("complementary", { name: "AI 助手" });
  await expect(assistant).toBeVisible();
  const quoteCard = assistant.locator(".quote-card");
  await expect(quoteCard).toBeVisible();
  await expect.poll(async () => Math.round((await assistant.boundingBox())!.width)).toBe(384);

  const assistantBox = (await assistant.boundingBox())!;
  const composerBox = (await assistant.locator(".composer").boundingBox())!;
  const quoteBox = (await quoteCard.boundingBox())!;
  const clearBtnBox = (await quoteCard.getByRole("button", { name: "移除选区" }).boundingBox())!;
  const sendBtnBox = (await assistant.getByRole("button", { name: "发送" }).boundingBox())!;

  expect(composerBox.x + composerBox.width).toBeLessThanOrEqual(assistantBox.x + assistantBox.width);
  expect(quoteBox.x + quoteBox.width).toBeLessThanOrEqual(composerBox.x + composerBox.width);
  expect(clearBtnBox.x + clearBtnBox.width).toBeLessThanOrEqual(composerBox.x + composerBox.width);
  expect(sendBtnBox.x + sendBtnBox.width).toBeLessThanOrEqual(composerBox.x + composerBox.width);

  const hasHorizontalOverflow = await assistant.locator(".assistant-inner").evaluate(
    el => el.scrollWidth > el.clientWidth,
  );
  expect(hasHorizontalOverflow).toBe(false);
});
test("第二轮改进：浅蓝纯白主题、胶囊选中态、360ms 页面与笔记独立过渡", async ({ page, request }) => {
  async function seedNote(title: string, text: string) {
    const created = await (await request.post("/api/notes", { data: {} })).json();
    const updated = await request.put(`/api/notes/${created.id}`, {
      data: {
        title,
        version: created.version,
        content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] },
      },
    });
    expect(updated.ok()).toBe(true);
    return created.id as string;
  }

  await seedNote("过渡测试笔记乙", "乙的独立正文内容");
  await seedNote("过渡测试笔记甲", "甲的独立正文内容");

  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

  // 6. 浅蓝与纯白主题检查（移除墨青色）
  const themeTokens = await page.evaluate(() => {
    const rootStyle = getComputedStyle(document.documentElement);
    const bodyBg = getComputedStyle(document.body).backgroundColor;
    const navRow = document.querySelector(".nav-row[data-active='true']")!;
    const navStyle = getComputedStyle(navRow);
    return {
      bg: rootStyle.getPropertyValue("--bg").trim().toLowerCase(),
      surface: rootStyle.getPropertyValue("--surface").trim().toLowerCase(),
      primary: rootStyle.getPropertyValue("--primary-bg").trim().toLowerCase(),
      duration: rootStyle.getPropertyValue("--content-duration").trim(),
      bodyBg,
      navBg: navStyle.backgroundColor,
      navColor: navStyle.color,
      navRadius: navStyle.borderRadius,
    };
  });
  expect(["#fff", "#ffffff"]).toContain(themeTokens.bg);
  expect(["#fff", "#ffffff"]).toContain(themeTokens.surface);
  expect(themeTokens.primary).toBe("#2563eb");
  expect(themeTokens.bodyBg).toBe("rgb(255, 255, 255)");
  expect(themeTokens.navBg).toBe("rgb(224, 237, 255)");
  expect(themeTokens.navColor).toBe("rgb(23, 70, 162)");
  expect(parseFloat(themeTokens.navRadius)).toBeGreaterThanOrEqual(999);
  const durationMs = themeTokens.duration.endsWith("ms") ? parseFloat(themeTokens.duration) : parseFloat(themeTokens.duration) * 1000;
  expect(durationMs).toBeGreaterThanOrEqual(300);
  expect(durationMs).toBeLessThanOrEqual(400);

  // 1a. 同一笔记页内从笔记甲切换到笔记乙：标题与正文首帧同步就绪，且触发 360ms 正文过渡与旧正文淡出层
  const rowA = library(page).locator(".note-row-main", { hasText: "过渡测试笔记甲" });
  const rowB = library(page).locator(".note-row-main", { hasText: "过渡测试笔记乙" });
  await rowA.click();
  await expect(page.getByRole("textbox", { name: "笔记标题" })).toHaveValue("过渡测试笔记甲");
  await expect(body(page)).toHaveText("甲的独立正文内容");

  await rowB.click();
  await expect(page.getByRole("textbox", { name: "笔记标题" })).toHaveValue("过渡测试笔记乙");
  const noteSwitchState = await page.evaluate(() => {
    const paper = document.querySelector<HTMLElement>(".paper")!;
    const ghost = document.querySelector<HTMLElement>(".paper-ghost");
    const titleInput = document.querySelector<HTMLInputElement>("input.note-title")!;
    const bodyEl = document.querySelector<HTMLElement>(".paper .note-body")!;
    const paperStyle = getComputedStyle(paper);
    return {
      titleValue: titleInput.value,
      bodyText: bodyEl.textContent,
      animName: paperStyle.animationName,
      animDuration: paperStyle.animationDuration,
      hasGhost: Boolean(ghost),
      ghostText: ghost?.textContent ?? "",
    };
  });
  expect(noteSwitchState.titleValue).toBe("过渡测试笔记乙");
  expect(noteSwitchState.bodyText).toBe("乙的独立正文内容");
  expect(noteSwitchState.animName).toBe("mnotes-note-in");
  expect(parseFloat(noteSwitchState.animDuration) * 1000).toBeGreaterThanOrEqual(300);
  expect(noteSwitchState.hasGhost).toBe(true);
  expect(noteSwitchState.ghostText).toContain("甲的独立正文内容");
  await expect(page.locator(".paper-ghost")).toHaveCount(0);

  // 1b. 点击「看板」：侧栏位置不变，导航选中态立即更新，主内容平滑切换
  const sidebarBefore = await library(page).boundingBox();
  const dashboardNav = library(page).getByRole("button", { name: "看板", exact: true });
  await dashboardNav.click();
  await expect(dashboardNav).toHaveAttribute("aria-current", "page");
  await expect(dashboardNav).toHaveAttribute("data-active", "true");
  await expect(page.getByRole("main", { name: "看板" })).toBeVisible();
  await expect(page.locator('.chart-card[data-metric="requests"]')).toBeVisible();
  await expect(page.locator('.chart-card[data-metric="created"]')).toBeVisible();
  const sidebarAfter = await library(page).boundingBox();
  expect(sidebarAfter?.x).toBe(sidebarBefore?.x);
  expect(sidebarAfter?.width).toBe(sidebarBefore?.width);

  // 4. 丰富看板指标配色：4 个指标各用易于区分的颜色，同一指标在图表、图例色标与明细提示中同色
  const metricColors = await page.evaluate(() => {
    const metrics = ["created", "edits", "requests", "tokens"] as const;
    return metrics.map(metric => {
      const card = document.querySelector<HTMLElement>(`.chart-card[data-metric="${metric}"]`)!;
      const keyBg = getComputedStyle(card.querySelector(".chart-key")!).backgroundColor;
      const tipValueColor = getComputedStyle(card.querySelector(".chart-tip b")!).color;
      const tipDotBg = getComputedStyle(card.querySelector(".chart-tip-dot")!).backgroundColor;
      return { metric, keyBg, tipValueColor, tipDotBg };
    });
  });
  const uniqueColors = new Set(metricColors.map(item => item.keyBg));
  expect(uniqueColors.size).toBe(4);
  for (const item of metricColors) {
    expect(item.tipValueColor).toBe(item.keyBg);
    expect(item.tipDotBg).toBe(item.keyBg);
  }
});

test("第二轮改进：AI 用量限速连续切换无闪烁、只应用最后一次请求并支持服务端分页", async ({ page }) => {
  await page.goto("/");
  const billing = {
    gateway: {
      source: "https://example.com/pricing",
      currency: "USD",
      tier: "standard",
      effectiveFrom: "2026-01-01T00:00:00.000Z",
      input: 1,
      cacheRead: 0.25,
      output: 2,
    },
  };
  await enableFixture(page, { mode: "response", billing });

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const from7 = new Date(today);
  from7.setDate(from7.getDate() - 6);
  const until7 = new Date(today);
  until7.setDate(until7.getDate() + 1);
  const providerHost = "127.0.0.1:" + fixturePort;
  const before = await (
    await page.request.get(`/api/stats/ai?from=${+from7}&until=${+until7}&provider=${encodeURIComponent(providerHost)}`)
  ).json();
  const baseCount = before.pagination.totalCalls as number;

  // 补足到严格超过两页（72 条），验证最后第 3 页显示剩余 12 条
  const targetTotal = Math.max(72, Math.ceil((baseCount + 35) / 30) * 30 + 5);
  const toCreate = targetTotal - baseCount;
  for (let i = 0; i < toCreate; i++) {
    const resp = await page.request.post("/api/ai/assist", { data: { prompt: `分页批量调用-${i + 1}` } });
    expect(await resp.text()).toContain('"type":"done"');
  }
  const totalPages = Math.ceil(targetTotal / 30);
  const lastPageStart = (totalPages - 1) * 30 + 1;
  const lastPageRows = targetTotal - (totalPages - 1) * 30;

  await page.goto("/dashboard");
  const usage = page.getByRole("region", { name: "AI 用量与费用" });
  await pickOption(page, usage.getByRole("combobox", { name: "服务商" }), providerHost);
  await expect(usage.getByText(`第 1–30 条，共 ${targetTotal} 条`)).toBeVisible();
  await expect(usage.locator(".ai-pagination-status")).toHaveText(`第 1 / ${totalPages} 页`);
  await expect(usage.locator(".ai-call-list tbody tr")).toHaveCount(30);
  await expect(usage.getByRole("button", { name: "显示更多调用" })).toHaveCount(0);

  // 统计卡总请求次数仍按完整筛选范围汇总，而非单页 30 次
  const reqStat = usage.locator(".stat-card").first();
  await expect(reqStat).toContainText(String(targetTotal));

  // 翻页仅请求 scope=calls，且更新第 2 页（31–60）及最后一页
  const pageCalls: string[] = [];
  const onReq = (req: { url: () => string }) => {
    if (new URL(req.url()).pathname === "/api/stats/ai") pageCalls.push(req.url());
  };
  page.on("request", onReq);
  await usage.getByRole("button", { name: "下一页" }).click();
  await expect(usage.getByText(`第 31–60 条，共 ${targetTotal} 条`)).toBeVisible();
  await expect(usage.locator(".ai-pagination-status")).toHaveText(`第 2 / ${totalPages} 页`);
  await expect(usage.locator(".ai-call-list tbody tr")).toHaveCount(30);
  expect(pageCalls.at(-1)).toContain("page=2");
  expect(pageCalls.at(-1)).toContain("scope=calls");

  for (let p = 3; p <= totalPages; p++) {
    await usage.getByRole("button", { name: "下一页" }).click();
  }
  await expect(usage.getByText(`第 ${lastPageStart}–${targetTotal} 条，共 ${targetTotal} 条`)).toBeVisible();
  await expect(usage.locator(".ai-pagination-status")).toHaveText(`第 ${totalPages} / ${totalPages} 页`);
  await expect(usage.locator(".ai-call-list tbody tr")).toHaveCount(lastPageRows);
  await expect(usage.getByRole("button", { name: "下一页" })).toBeDisabled();

  // 筛选条件变化时自动回到第 1 页
  await pickOption(page, usage.getByRole("combobox", { name: "模型", exact: true }), "mnotes-test-model");
  await expect(usage.getByText("第 1–30 条，")).toBeVisible();
  await expect(usage.locator(".ai-pagination-status")).toContainText("第 1 / ");
  page.off("request", onReq);
  const filteredTotalText = await usage.locator(".ai-pagination-range").innerText();
  const filteredTotal = Number(/共 ([\d,]+) 条/.exec(filteredTotalText)?.[1]?.replace(/,/g, ""));
  expect(filteredTotal).toBeGreaterThan(60);

  // 窄屏下分页控件可正常操作
  await page.setViewportSize({ width: 390, height: 844 });
  await usage.getByRole("button", { name: "下一页" }).scrollIntoViewIfNeeded();
  await usage.getByRole("button", { name: "下一页" }).click();
  await expect(usage.getByText("第 31–60 条，")).toBeVisible();
  await usage.getByRole("button", { name: "上一页" }).click();
  await expect(usage.getByText("第 1–30 条，")).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 950 });

  // 2. 开启慢速拦截模拟网络限速：连续切换「近 30 天」->「近 7 天」
  let releaseSlow30: () => void = () => {};
  const slow30Gate = new Promise<void>(resolve => {
    releaseSlow30 = resolve;
  });
  let intercepted30 = false;

  await page.route("**/api/stats/ai**", async route => {
    const url = new URL(route.request().url());
    const spanDays = Math.round((Number(url.searchParams.get("until")) - Number(url.searchParams.get("from"))) / 86400000);
    if (spanDays === 30 && !intercepted30) {
      intercepted30 = true;
      await slow30Gate;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          calls: [],
          pagination: { page: 1, pageSize: 30, totalCalls: 9999, totalPages: 334 },
          providers: ["stale-provider"],
          models: ["stale-model"],
          selectedProvider: "",
          selectedModel: "",
          summary: { calls: 9999, input: 9999, output: 9999, total: 19998, missing: { input: 0, output: 0, total: 0, amount: 0 }, costs: [] },
          buckets: [],
        }),
      });
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 260));
    await route.continue();
  });

  const heightBefore = (await usage.boundingBox())!.height;
  const btn30 = usage.getByRole("group", { name: "AI 用量日期范围" }).getByRole("button", { name: "近 30 天" });
  const btn7 = usage.getByRole("group", { name: "AI 用量日期范围" }).getByRole("button", { name: "近 7 天" });

  await btn30.click();
  await expect(btn30).toHaveAttribute("aria-pressed", "true");
  await expect(usage.getByText("更新中…")).toBeVisible();
  await expect(usage.locator(".stat-card")).toHaveCount(5);
  await expect(usage.locator(".chart-card")).toHaveCount(2);
  await expect(usage.locator(".ai-call-list table")).toBeVisible();
  const heightDuring = (await usage.boundingBox())!.height;
  expect(Math.abs(heightDuring - heightBefore)).toBeLessThan(36);

  // 快速切回「近 7 天」，再放行过期的「近 30 天」慢响应
  await btn7.click();
  await expect(btn7).toHaveAttribute("aria-pressed", "true");
  releaseSlow30();
  await expect(usage.getByText("更新中…")).toHaveCount(0);
  await expect(reqStat).toContainText(String(filteredTotal));
  await expect(reqStat).not.toContainText("9,999");

  // 验证加载失败时保留上一次成功显示的数据，并给出失败提示与重试按钮
  await page.unroute("**/api/stats/ai**");
  await page.route("**/api/stats/ai**", route => route.fulfill({ status: 500, body: "{}" }));
  await btn30.click();
  await expect(usage.getByRole("alert")).toContainText("已保留上次成功读取的数据");
  await expect(usage.locator(".stat-card")).toHaveCount(5);
  await expect(reqStat).toContainText(String(filteredTotal));
  await page.unroute("**/api/stats/ai**");
});

test("看板趋势图单列独立展开，统计刷新保留数据和明细状态", async ({ page }, testInfo) => {
  await page.goto("/dashboard");
  const activity = page.getByRole("region", { name: "笔记活动" });
  const usage = page.getByRole("region", { name: "AI 用量与费用" });
  const stats = activity.locator(".dashboard-activity-content");
  await expect(stats).toBeVisible();
  await expect(usage.locator(".chart-card")).toHaveCount(2);

  async function assertStack(section: Locator) {
    const first = section.locator(".chart-card").first();
    const second = section.locator(".chart-card").last();
    const secondToggle = second.locator("summary");
    await secondToggle.scrollIntoViewIfNeeded();
    const a = (await first.boundingBox())!;
    const b = (await second.boundingBox())!;
    expect(b.x).toBeCloseTo(a.x);
    expect(b.width).toBeCloseTo(a.width);
    expect(b.y).toBeGreaterThan(a.y + a.height);
    const firstToggle = first.locator("summary");
    await firstToggle.click();
    await expect(first.locator("details")).toHaveJSProperty("open", true);
    await expect(second.locator("details")).toHaveJSProperty("open", false);
    expect((await second.boundingBox())!.height).toBeCloseTo(b.height, 0);
    await secondToggle.click();
    await firstToggle.click();
    await expect(second.locator("details")).toHaveJSProperty("open", true);
  }
  await assertStack(activity);
  await assertStack(usage);
  await activity.scrollIntoViewIfNeeded();
  await page.locator("main.page").evaluate(node => { node.scrollTop = 0; });
  await page.screenshot({ path: testInfo.outputPath("dashboard-desktop.png"), animations: "disabled" });

  const range = activity.getByRole("button", { name: "近 30 天", exact: true });
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/stats?days=30", async route => {
    await gate;
    await route.continue();
  });
  await range.click();
  await expect(range).toHaveAttribute("aria-pressed", "true");
  await expect(activity.getByRole("status")).toHaveText("更新中…");
  await expect(stats).toContainText("近 7 天新增");
  release();
  await expect.poll(() => stats.evaluate(el => el.getAnimations().some(a => a.effect?.getTiming().duration === 360))).toBe(true);
  await expect(stats).toContainText("近 30 天新增");
  await expect(activity.locator(".chart-card").last().locator("details")).toHaveJSProperty("open", true);

  await page.setViewportSize({ width: 390, height: 844 });
  for (const section of [activity, usage]) {
    await section.locator(".chart-card").last().locator("summary").click();
    await assertStack(section);
  }
  await page.locator("main.page").evaluate(node => { node.scrollTop = 0; });
  await page.screenshot({ path: testInfo.outputPath("dashboard-narrow.png"), animations: "disabled" });
});

test("文件夹连续切换呈现最后列表并保留自动保存，减少动态效果时直接切换", async ({ page, request }) => {
  for (const name of ["过渡内容夹", "过渡空文件夹"]) {
    expect((await request.post("/api/folders", { data: { name } })).ok()).toBe(true);
  }
  await page.goto("/");
  const folder = (name: string) => library(page).getByRole("button", { name: new RegExp("^" + name) });
  const filled = folder("过渡内容夹");
  const empty = folder("过渡空文件夹");
  const all = folder("全部笔记");
  const unfiled = folder("未分类");
  await filled.click();
  await createNote(page, "文件夹过渡验收");
  await body(page).fill("切换期间应保存的内容");
  await empty.click();
  await expect(empty).toHaveAttribute("aria-current", "true");
  await expect(library(page).getByText("这里还没有笔记")).toBeVisible();
  const list = library(page).locator(".note-list");
  await expect.poll(() => list.evaluate(el => el.getAnimations().some(a => a.effect?.getTiming().duration === 360))).toBe(true);

  await library(page).evaluate(root => {
    for (const name of ["全部笔记", "未分类", "过渡内容夹"]) {
      [...root.querySelectorAll<HTMLButtonElement>(".folder-main")].find(button => button.textContent?.startsWith(name))?.click();
    }
  });
  await expect(filled).toHaveAttribute("aria-current", "true");
  await expect(list.getByText("文件夹过渡验收")).toBeVisible();
  await expect(saved(page)).toBeVisible();
  await page.reload();
  await expect(body(page)).toHaveText("切换期间应保存的内容");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await unfiled.click();
  await expect(unfiled).toHaveAttribute("aria-current", "true");
  await expect(list.getByText("文件夹过渡验收")).toHaveCount(0);
  expect(await list.evaluate(el => el.getAnimations().length)).toBe(0);
  await all.click();
  await expect(list.getByText("文件夹过渡验收")).toBeVisible();
});

test("第二轮改进：同一文件夹与未分类列表内拖动排序、插入线反馈、持久化、编辑保序及拖入文件夹兼容", async ({ page }) => {
  await page.goto("/");
  const side = library(page);

  await side.getByRole("button", { name: "新建文件夹" }).click();
  const dialog = page.getByRole("group", { name: "新建文件夹" });
  await dialog.getByRole("textbox", { name: "文件夹名称" }).fill("排序验证夹");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  // 新建笔记默认排到文件夹顶部：创建 1、2、3 后初始顺序为 [排序笔记三, 排序笔记二, 排序笔记一]
  await createNote(page, "排序笔记一");
  await expect(saved(page)).toBeVisible();
  await createNote(page, "排序笔记二");
  await expect(saved(page)).toBeVisible();
  await createNote(page, "排序笔记三");
  await expect(saved(page)).toBeVisible();

  const rowTitles = async () =>
    side.locator(".note-list .note-row strong").allInnerTexts();

  await expect.poll(rowTitles).toEqual(["排序笔记三", "排序笔记二", "排序笔记一"]);

  async function dragNoteToRow(sourceTitle: string, targetTitle: string, position: "before" | "after") {
    const src = side.locator(".note-row-main", { hasText: sourceTitle });
    const dst = side.locator(".note-row", { hasText: targetTitle });
    const dstBox = (await dst.boundingBox())!;
    const targetY = position === "before" ? dstBox.y + 4 : dstBox.y + dstBox.height - 4;

    const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
    await src.dispatchEvent("dragstart", { dataTransfer });
    await dst.dispatchEvent("dragover", {
      dataTransfer,
      clientX: dstBox.x + dstBox.width / 2,
      clientY: targetY,
    });
    await expect(dst).toHaveAttribute("data-insertion", position);
    await dst.dispatchEvent("drop", {
      dataTransfer,
      clientX: dstBox.x + dstBox.width / 2,
      clientY: targetY,
    });
    await src.dispatchEvent("dragend", { dataTransfer });
  }

  // 向下移动到末尾：将「排序笔记三」拖到「排序笔记一」之后 -> [排序笔记二, 排序笔记一, 排序笔记三]
  await dragNoteToRow("排序笔记三", "排序笔记一", "after");
  await expect.poll(rowTitles).toEqual(["排序笔记二", "排序笔记一", "排序笔记三"]);

  // 向上移动到首位：将「排序笔记三」拖到「排序笔记二」之前 -> [排序笔记三, 排序笔记二, 排序笔记一]
  await dragNoteToRow("排序笔记三", "排序笔记二", "before");
  await expect.poll(rowTitles).toEqual(["排序笔记三", "排序笔记二", "排序笔记一"]);

  // 中间调整：将「排序笔记一」拖到「排序笔记二」之前 -> [排序笔记三, 排序笔记一, 排序笔记二]
  await dragNoteToRow("排序笔记一", "排序笔记二", "before");
  await expect.poll(rowTitles).toEqual(["排序笔记三", "排序笔记一", "排序笔记二"]);

  // 普通编辑和自动保存保留手动排好的位置（编辑排在中间的「排序笔记一」，不应跳回文件夹顶部）
  await side.locator(".note-row-main", { hasText: "排序笔记一" }).click();
  await body(page).click();
  await page.keyboard.insertText("编辑后仍保持手动顺序");
  await expect(saved(page)).toBeVisible();
  await expect.poll(rowTitles).toEqual(["排序笔记三", "排序笔记一", "排序笔记二"]);

  // 切换文件夹再返回，以及刷新页面后，顺序依然一致
  await side.getByRole("button", { name: /^全部笔记/ }).click();
  // 「全部笔记」汇总视图沿用按修改时间从新到旧，刚编辑的「排序笔记一」位于最前
  expect((await rowTitles())[0]).toBe("排序笔记一");

  await side.locator(".folder-row", { hasText: "排序验证夹" }).click();
  await expect.poll(rowTitles).toEqual(["排序笔记三", "排序笔记一", "排序笔记二"]);

  await page.reload();
  await side.locator(".folder-row", { hasText: "排序验证夹" }).click();
  await expect.poll(rowTitles).toEqual(["排序笔记三", "排序笔记一", "排序笔记二"]);

  // 拖入「未分类」文件夹仍可正常移动，且「未分类」按独立列表支持排序
  const unfiledFolder = side.locator(".folder-row", { hasText: "未分类" });
  await side.locator(".note-row-main", { hasText: "排序笔记二" }).dragTo(unfiledFolder);
  await side.locator(".note-row-main", { hasText: "排序笔记三" }).dragTo(unfiledFolder);
  await expect.poll(rowTitles).toEqual(["排序笔记一"]);

  await unfiledFolder.click();
  const beforeUnfiled = await rowTitles();
  const idxTwo = beforeUnfiled.indexOf("排序笔记二");
  const idxThree = beforeUnfiled.indexOf("排序笔记三");
  expect(idxTwo).toBeGreaterThanOrEqual(0);
  expect(idxThree).toBeGreaterThanOrEqual(0);
  await dragNoteToRow("排序笔记三", "排序笔记二", "before");
  const afterUnfiled = await rowTitles();
  expect(afterUnfiled.indexOf("排序笔记三")).toBeLessThan(afterUnfiled.indexOf("排序笔记二"));
});
