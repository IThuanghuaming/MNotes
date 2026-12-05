import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import sharp from "sharp";

// 默认测试暂存目录里的未打包应用。设置 MNOTES_DESKTOP_EXE 可以改测打包目录或已安装的 MNotes.exe。
const desktopDir = resolve(__dirname, "..");
const packagedExe = process.env.MNOTES_DESKTOP_EXE;
const electronExe = join(desktopDir, "node_modules", "electron", "dist",
  process.platform === "darwin" ? "Electron.app/Contents/MacOS/Electron" : "electron.exe");
const executablePath = packagedExe || electronExe;
const baseArgs = packagedExe ? [] : [join(desktopDir, ".stage", "app")];
// 让 Chromium 解析不了任何外部域名，模拟断网。本机回环地址不受影响。
const offlineArgs = ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"];
const defaultPort = 47831;

// 数据目录特意带中文和空格。
const scratch = mkdtempSync(join(tmpdir(), "MNotes 桌面 测试-"));
test.afterAll(() => {
  try { rmSync(scratch, { recursive: true, force: true }); } catch {}
});

const strayDatabase = join(scratch, "不该被使用.sqlite");
let sequence = 0;
const newUserData = () => join(scratch, `数据 ${++sequence}`);
const dbFile = (userData: string) => join(userData, "data", "notes.sqlite");
const readState = (userData: string) => JSON.parse(readFileSync(join(userData, "desktop-state.json"), "utf8"));
const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

const library = (page: Page) => page.getByRole("complementary", { name: "笔记列表" });
const title = (page: Page) => page.getByRole("textbox", { name: "笔记标题" });
const body = (page: Page) => page.getByRole("textbox", { name: "笔记正文" });
const saved = (page: Page) => page.getByText("已保存", { exact: true });

function launchEnv(userData: string) {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  env.MNOTES_DESKTOP_USER_DATA = userData;
  // 启动环境里残留的网页版配置不应影响桌面版：数据库路径和模型密钥都不会被采用。
  env.MNOTES_DB_PATH = strayDatabase;
  env.LLM_API_KEY = "stray-env-key";
  // 模拟没有预装 Node.js 的电脑：应用进程的 PATH 里去掉所有 Node.js 相关目录。
  if (process.env.MNOTES_DESKTOP_HIDE_NODE === "1") {
    const key = Object.keys(env).find(name => name.toLowerCase() === "path") ?? "PATH";
    env[key] = (env[key] ?? "").split(process.platform === "win32" ? ";" : ":")
      .filter(entry => !/node|nvm|npm/i.test(entry)).join(process.platform === "win32" ? ";" : ":");
  }
  return env;
}

async function launch(userData: string, extraArgs: string[] = []) {
  const app = await electron.launch({ executablePath, args: [...baseArgs, ...extraArgs], env: launchEnv(userData) });
  const external: string[] = [];
  const failed: string[] = [];
  app.context().on("request", request => {
    if (!request.url().startsWith("http://127.0.0.1:") && !/^(data|blob|devtools):/.test(request.url())) external.push(request.url());
  });
  app.context().on("requestfailed", request => failed.push(request.url()));
  const page = await app.firstWindow();
  await expect(library(page)).toBeVisible({ timeout: 60_000 });
  return { app, page, external, failed };
}

// 等应用进程退出。30 秒内没有退出（例如弹出了意料之外的对话框）就让用例失败。
function exited(app: ElectronApplication) {
  const child = app.process();
  if (child.exitCode !== null) return Promise.resolve();
  return new Promise<void>((done, fail) => {
    const timer = setTimeout(() => fail(new Error("应用没有在 30 秒内退出")), 30_000);
    child.once("exit", () => { clearTimeout(timer); done(); });
  });
}

// 点窗口的关闭按钮。Windows 上等同退出应用。
async function closeWindow(app: ElectronApplication) {
  await app.evaluate(({ BrowserWindow }) => {
    const windows = BrowserWindow.getAllWindows();
    (windows.find(window => window.isVisible()) ?? windows[0])?.close();
  }).catch(() => {});
}

async function closeAndWait(app: ElectronApplication) {
  const done = exited(app);
  await closeWindow(app);
  await done;
}

async function createNote(page: Page, name: string) {
  await library(page).getByRole("button", { name: "新建笔记", exact: true }).click();
  await expect(title(page)).toHaveValue("");
  await expect(body(page)).toBeFocused();
  await title(page).fill(name);
}

async function stubDialogs(app: ElectronApplication, response: number) {
  await app.evaluate(({ dialog }, initial) => {
    const shared = globalThis as unknown as { dialogs: { message: string; detail: string }[]; dialogResponse: number };
    shared.dialogs = [];
    shared.dialogResponse = initial;
    dialog.showMessageBox = (async (...parameters: unknown[]) => {
      const options = (parameters.length > 1 ? parameters[1] : parameters[0]) as { message: string; detail?: string };
      shared.dialogs.push({ message: options.message, detail: options.detail ?? "" });
      return { response: shared.dialogResponse, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  }, response);
}
const dialogs = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as unknown as { dialogs: { message: string; detail: string }[] }).dialogs);
const setDialogResponse = (app: ElectronApplication, response: number) =>
  app.evaluate((_electron, value) => { (globalThis as unknown as { dialogResponse: number }).dialogResponse = value; }, response);

// 备份、导入和数据位置的入口在「设置 → 关于」。
async function dataAction(page: Page, name: string) {
  await library(page).getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("main", { name: "设置" }).getByRole("button", { name: "关于" }).click();
  await page.getByRole("region", { name: "数据与备份" }).getByRole("button", { name }).click();
}

function tryConnect(host: string, port: number) {
  return new Promise<boolean>(done => {
    const socket = net.connect({ host, port });
    socket.setTimeout(1500);
    socket.once("connect", () => { socket.destroy(); done(true); });
    socket.once("timeout", () => { socket.destroy(); done(false); });
    socket.once("error", () => done(false));
  });
}

test("启动后只监听本机、拒绝无令牌请求，界面完整，笔记重开后仍在", async () => {
  const userData = newUserData();
  let { app, page, external, failed } = await launch(userData, offlineArgs);
  const port = readState(userData).port as number;

  // 桌面库落在指定的数据目录里，服务只接受带本轮令牌的请求。
  expect(existsSync(dbFile(userData))).toBe(true);
  expect(existsSync(strayDatabase)).toBe(false);
  expect((await fetch(`http://127.0.0.1:${port}/api/notes`)).status).toBe(403);
  expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(403);
  expect((await fetch(`http://127.0.0.1:${port}/api/notes`, { headers: { "x-mnotes-desktop-token": "0".repeat(64) } })).status).toBe(403);
  const lan = Object.values(networkInterfaces()).flat().filter(address => address && address.family === "IPv4" && !address.internal);
  for (const address of lan) expect(await tryConnect(address!.address, port)).toBe(false);
  expect(await tryConnect("::1", port)).toBe(false);

  // 渲染进程没有 Node 能力，只有受限的桌面桥接。
  expect(await page.evaluate(() => {
    const scope = globalThis as unknown as Record<string, unknown>;
    return [typeof scope.require, typeof scope.process];
  })).toEqual(["undefined", "undefined"]);
  expect(await page.evaluate(() => Object.keys(window.mnotesDesktop!).sort())).toEqual(["backupLibrary", "changeDataLocation", "checkForUpdates", "edit", "getInfo", "importLibrary", "onBeforeClose", "openDataFolder", "platform", "printNotePdf"]);

  // 没有系统标题栏和菜单栏：页面铺到窗口顶边，顶部留出与窗口按钮等高的可拖动区域。
  expect(await app.evaluate(({ Menu }) => Menu.getApplicationMenu() === null)).toBe(process.platform !== "darwin");
  const inset = await page.evaluate(() => [
    parseFloat(getComputedStyle(document.querySelector(".workspace-content")!).paddingTop),
    document.querySelector(".window-drag")!.getBoundingClientRect().height,
    parseFloat(getComputedStyle(document.querySelector(".library")!).paddingTop),
  ]);
  expect(inset[0]).toBe(process.platform === "darwin" ? 28 : 32);
  expect(inset[1]).toBe(inset[0]);
  expect(inset[2]).toBe(inset[0] + 16);
  // 顶部是一条横贯窗口的标题栏：图标、名称，下面一条分隔线。
  const windowTitle = page.locator(".window-title");
  // 分隔线的计算宽度随屏幕缩放变化（1.5 倍缩放下是 0.67px），所以只确认它是一条实线。
  const titleStyle = await windowTitle.evaluate(element => {
    const style = getComputedStyle(element);
    return [style.borderBottomStyle, parseFloat(style.borderBottomWidth) > 0, Math.round(element.getBoundingClientRect().width)];
  });
  expect(titleStyle).toEqual(["solid", true, await page.evaluate(() => document.documentElement.clientWidth)]);
  await expect(windowTitle).toHaveText("MNotes");
  await expect(windowTitle.locator("img")).toBeVisible();
  const titleBox = (await windowTitle.boundingBox())!;
  expect(titleBox.y).toBe(0);
  expect(titleBox.height).toBe(inset[0]);
  expect(await page.evaluate(() => document.styleSheets.length)).toBeGreaterThan(0);
  expect(await page.evaluate(() => getComputedStyle(document.querySelector(".editor-pane, main, body")!).fontFamily)).not.toBe("");

  await createNote(page, "桌面第一篇");
  await body(page).click();
  await page.keyboard.insertText("断网时写下的正文");
  await expect(saved(page)).toBeVisible();
  await page.getByLabel("搜索笔记").fill("断网时写下");
  await expect(library(page).getByRole("button", { name: /桌面第一篇/ })).toBeVisible();

  // 外链交给系统浏览器，应用窗口不会离开本机页面。
  await app.evaluate(({ shell }) => {
    const shared = globalThis as unknown as { opened: string[] };
    shared.opened = [];
    shell.openExternal = async url => { shared.opened.push(url); };
  });
  await page.evaluate(() => { window.open("https://example.com/docs", "_blank"); });
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)).toEqual(["https://example.com/docs"]);
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);

  expect(external).toEqual([]);
  expect(failed).toEqual([]);
  await closeAndWait(app);
  expect(await tryConnect("127.0.0.1", port)).toBe(false); // 后台服务随应用退出
  expect(existsSync(strayDatabase)).toBe(false);

  ({ app, page } = await launch(userData, offlineArgs));
  await library(page).getByRole("button", { name: /桌面第一篇/ }).click();
  await expect(title(page)).toHaveValue("桌面第一篇");
  await expect(body(page)).toHaveText("断网时写下的正文");
  await closeAndWait(app);
});

test("输入最后一句后立即关窗或退出，正在进行的保存也等到结果", async () => {
  const userData = newUserData();
  let { app, page } = await launch(userData);
  await createNote(page, "立即关窗");
  await body(page).click();
  await page.keyboard.insertText("关窗前的最后一句");
  await closeAndWait(app); // 不等自动保存的 550ms

  ({ app, page } = await launch(userData));
  await expect(title(page)).toHaveValue("立即关窗");
  await expect(body(page)).toHaveText("关窗前的最后一句");

  // 保存请求被拖慢时，退出要等这次保存和随后的新改动都写完。
  await page.route("**/api/notes/*", async route => {
    if (route.request().method() === "PUT") await new Promise(done => setTimeout(done, 1500));
    await route.continue();
  });
  await body(page).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText("，慢速保存中");
  await page.waitForTimeout(700); // 第一次保存已经发出
  await page.keyboard.insertText("，退出前补的一句");
  const done = exited(app);
  await app.evaluate(({ app: electronApp }) => electronApp.quit()).catch(() => {}); // 等同 macOS 的 ⌘Q
  await done;

  ({ app, page } = await launch(userData));
  await expect(body(page)).toHaveText("关窗前的最后一句，慢速保存中，退出前补的一句");
  await closeAndWait(app);
});

test("保存失败或版本冲突时保留窗口和草稿，可以重试", async () => {
  const userData = newUserData();
  let { app, page } = await launch(userData);
  await createNote(page, "保存失败");
  await expect(saved(page)).toBeVisible();
  await stubDialogs(app, 1); // 「返回继续编辑」

  let failing = true;
  await page.route("**/api/notes/*", route =>
    failing && route.request().method() === "PUT" ? route.fulfill({ status: 500, body: "{}" }) : route.continue());
  await body(page).click();
  await page.keyboard.insertText("这句还没能保存");
  await closeWindow(app);
  await expect.poll(() => dialogs(app)).toHaveLength(1);
  expect((await dialogs(app))[0].message).toBe("有笔记尚未保存成功");
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(window => window.isVisible()).length)).toBe(1);
  await expect(body(page)).toHaveText("这句还没能保存");
  await page.keyboard.insertText("，窗口还在");
  await expect(body(page)).toHaveText("这句还没能保存，窗口还在");

  // 恢复后选择「重试保存」，写入成功才退出。
  failing = false;
  await setDialogResponse(app, 0);
  await closeAndWait(app);
  ({ app, page } = await launch(userData));
  await expect(body(page)).toHaveText("这句还没能保存，窗口还在");

  // 版本冲突：别处先保存了新版本。
  await stubDialogs(app, 1);
  await page.evaluate(async () => {
    const [note] = await (await fetch("/api/notes")).json();
    const full = await (await fetch("/api/notes/" + note.id)).json();
    await fetch("/api/notes/" + note.id, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: full.title, content: full.content, version: full.version }),
    });
  });
  await body(page).click();
  await page.keyboard.insertText("冲突中的草稿");
  await closeWindow(app);
  await expect.poll(() => dialogs(app)).toHaveLength(1);
  await expect(body(page)).toContainText("冲突中的草稿");
  await setDialogResponse(app, 2); // 「放弃未保存的内容并退出」
  await closeAndWait(app);
});

test("重复启动只聚焦已有窗口", async () => {
  const userData = newUserData();
  const { app, page } = await launch(userData);
  const second = spawnSync(executablePath, baseArgs, { env: launchEnv(userData), timeout: 30_000 });
  expect(second.status).toBe(0);
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  await expect(library(page)).toBeVisible();
  await closeAndWait(app);
});

test("剪贴板复制粘贴可用，可从带中文和空格的路径选择文件导入", async () => {
  const userData = newUserData();
  const { app, page } = await launch(userData);
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  const clipboardText = () => app.evaluate(({ clipboard }) => clipboard.readText());
  const previous = await clipboardText(); // 测试结束后把系统剪贴板里原来的文字放回去
  try {
    await createNote(page, "剪贴板");
    await body(page).click();
    await page.keyboard.insertText("要复制的一句");
    await page.keyboard.press(modifier + "+A");
    await page.keyboard.press(modifier + "+C");
    await expect.poll(clipboardText).toBe("要复制的一句");
    await page.keyboard.press("End");
    await page.keyboard.press(modifier + "+V");
    await expect(body(page)).toHaveText("要复制的一句要复制的一句");
    // 页面里的「复制」按钮走 navigator.clipboard。
    await page.evaluate(() => navigator.clipboard.writeText("按钮复制的内容"));
    expect(await clipboardText()).toBe("按钮复制的内容");
  } finally {
    await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), previous).catch(() => {});
  }
  await expect(saved(page)).toBeVisible();

  const importDir = join(scratch, "待导入 文件夹");
  mkdirSync(importDir, { recursive: true });
  const file = join(importDir, "中文 文件名.md");
  writeFileSync(file, "# 导入的标题\n\n从带空格的路径导入的正文");
  await library(page).getByRole("button", { name: "导入笔记" }).click();
  await page.getByLabel("选择导入文件").setInputFiles(file);
  await page.getByRole("button", { name: "开始导入" }).click();
  await expect(body(page)).toContainText("从带空格的路径导入的正文", { timeout: 15_000 });
  await closeAndWait(app);
});

test("笔记库可以搬到别的文件夹，核对无误后才清理原位置", async () => {
  const home = newUserData();
  let { app, page } = await launch(home);
  await createNote(page, "搬家前的笔记");
  await body(page).click();
  await page.keyboard.insertText("搬家前的正文");
  await expect(saved(page)).toBeVisible();
  await page.evaluate(() => localStorage.setItem("mnotes:theme", "dark"));
  const pickFolder = (folder: string) => app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [chosen] })) as unknown as typeof dialog.showOpenDialog;
  }, folder);
  const pointer = join(home, "data-location.json");

  // 当前版本信息和数据位置显示在设置页。未打包或没有配置更新地址时，不显示「检查更新」，并说明原因。
  const info = await page.evaluate(() => window.mnotesDesktop!.getInfo());
  expect(info.dataDir).toBe(home);
  expect(info.version).toMatch(/^\d+\.\d+\.\d+$/);
  expect(typeof info.updateUnavailable).toBe("string");

  // 非空文件夹：拒绝，什么都不改。
  const occupied = join(scratch, "已有文件的 文件夹");
  mkdirSync(occupied, { recursive: true });
  writeFileSync(join(occupied, "别的文件.txt"), "不能被动到");
  await stubDialogs(app, 1);
  await pickFolder(occupied);
  await dataAction(page, "更改位置…");
  await expect.poll(() => dialogs(app)).toEqual([{ message: "不能使用这个文件夹", detail: "请选择一个空文件夹。" }]);
  expect(existsSync(pointer)).toBe(false);
  await expect(page.getByRole("button", { name: "检查更新" })).toBeVisible();

  // 空文件夹：确认后应用退出，下次启动时完成搬移。
  const target = join(scratch, "新的 数据位置");
  mkdirSync(target, { recursive: true });
  await app.evaluate(({ app: electronApp }) => { electronApp.relaunch = () => {}; }); // 由测试来重新启动
  await stubDialogs(app, 1);
  await pickFolder(target);
  const done = exited(app);
  await dataAction(page, "更改位置…");
  await done;
  expect(JSON.parse(readFileSync(pointer, "utf8"))).toEqual({ dir: target, moveFrom: home });

  ({ app, page } = await launch(home));
  await library(page).getByRole("button", { name: /搬家前的笔记/ }).click();
  await expect(body(page)).toHaveText("搬家前的正文");
  expect(existsSync(join(target, "data", "notes.sqlite"))).toBe(true);
  expect(readdirSync(home).filter(name => name !== "lockfile")).toEqual(["data-location.json"]); // 原位置只剩位置记录
  expect(JSON.parse(readFileSync(pointer, "utf8"))).toEqual({ dir: target });
  expect(await page.evaluate(() => [localStorage.getItem("mnotes:theme"), document.documentElement.dataset.theme])).toEqual(["dark", "dark"]);
  await library(page).getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("main", { name: "设置" }).getByRole("button", { name: "关于" }).click();
  await expect(page.getByRole("region", { name: "数据与备份" }).getByText(target)).toBeVisible();
  await app.evaluate(({ shell }) => {
    shell.openPath = async folder => {
      (globalThis as typeof globalThis & { openedDataFolder?: string }).openedDataFolder = folder;
      return "";
    };
  });
  await page.getByRole("button", { name: "关于", exact: true }).click();
  await page.getByRole("button", { name: "打开数据目录", exact: true }).click();
  await expect.poll(() => app.evaluate(() =>
    (globalThis as typeof globalThis & { openedDataFolder?: string }).openedDataFolder)).toBe(join(target, "data"));
  expect(readFileSync(join(occupied, "别的文件.txt"), "utf8")).toBe("不能被动到");
  await closeAndWait(app);
});

test("端口被占用时改用其他端口，主题和栏宽偏好跟着保留", async () => {
  const userData = newUserData();
  let { app, page } = await launch(userData);
  const firstPort = readState(userData).port as number;
  await page.evaluate(() => {
    localStorage.setItem("mnotes:theme", "dark");
    localStorage.setItem("mnotes:sidebar-width-test", "333");
  });
  await closeAndWait(app);

  const requests: string[] = [];
  const blocker = http.createServer((request, response) => {
    requests.push(JSON.stringify(request.headers));
    response.end("someone else");
  });
  await new Promise<void>(done => blocker.listen(firstPort, "127.0.0.1", done));
  try {
    ({ app, page } = await launch(userData));
    const secondPort = readState(userData).port as number;
    expect(secondPort).not.toBe(firstPort);
    expect(new URL(page.url()).port).toBe(String(secondPort));
    expect(await page.evaluate(() => [localStorage.getItem("mnotes:theme"), localStorage.getItem("mnotes:sidebar-width-test"),
      document.documentElement.dataset.theme])).toEqual(["dark", "333", "dark"]);
    await createNote(page, "换端口后仍可写");
    await expect(saved(page)).toBeVisible();
    await closeAndWait(app);
    expect(requests).toEqual([]); // 占用端口的其他程序没有收到任何请求，更拿不到令牌
  } finally {
    blocker.close();
  }
});

test("断网时由 Electron 生成 PDF，并把 PDF、Word、Markdown 导出到带中文和空格的路径", async () => {
  const userData = newUserData();
  const { app, page, external } = await launch(userData, offlineArgs);
  const exportDir = join(scratch, "导出 目录");
  mkdirSync(exportDir, { recursive: true });
  await app.evaluate(({ session }, dir) => {
    const shared = globalThis as unknown as { downloads: { file: string; state: string }[] };
    shared.downloads = [];
    session.defaultSession.on("will-download", (_event, item) => {
      const file = dir + "/" + item.getFilename();
      item.setSavePath(file);
      item.once("done", (_done, state) => shared.downloads.push({ file, state }));
    });
  }, exportDir);

  const picture = await sharp({ create: { width: 96, height: 64, channels: 3, background: "#2563eb" } }).png().toBuffer();
  const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
  const cell = (type: string, text: string) => ({ type, content: [paragraph(text)] });
  const content = {
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "一级标题：链表" }] },
      paragraph("中文正文：保存下一个节点，再反转指针。"),
      { type: "paragraph", content: [{ type: "text", text: "行内公式：" }, { type: "inlineMath", attrs: { latex: "E=mc^2" } }] },
      { type: "blockMath", attrs: { latex: "\\frac{a}{b}" } },
      { type: "image", attrs: { src: "data:image/png;base64," + picture.toString("base64"), alt: "示意图" } },
      { type: "codeBlock", attrs: { language: "java" }, content: [{ type: "text", text: "ListNode next = curr.next;\ncurr.next = prev;" }] },
      { type: "table", content: [
        { type: "tableRow", content: [cell("tableHeader", "序号"), cell("tableHeader", "说明")] },
        ...Array.from({ length: 90 }, (_unused, index) =>
          ({ type: "tableRow", content: [cell("tableCell", "行" + (index + 1)), cell("tableCell", "长表格第 " + (index + 1) + " 行的内容")] })),
      ] },
      ...Array.from({ length: 40 }, (_unused, index) => paragraph("分页段落 " + (index + 1) + "：用来把内容撑到多页。")),
      paragraph("文末标记"),
    ],
  };
  const noteTitle = "导出验收 中文 标题";
  await page.evaluate(async ([name, doc]) => {
    const headers = { "Content-Type": "application/json" };
    const note = await (await fetch("/api/notes", { method: "POST", headers, body: JSON.stringify({ folderId: null }) })).json();
    const response = await fetch("/api/notes/" + note.id, {
      method: "PUT", headers, body: JSON.stringify({ title: name, content: doc, version: note.version }),
    });
    if (!response.ok) throw new Error("seed failed " + response.status);
  }, [noteTitle, content] as const);
  await page.reload();
  await library(page).getByRole("button", { name: new RegExp(noteTitle) }).click();
  await expect(title(page)).toHaveValue(noteTitle);

  const exportRequests: string[] = [];
  app.context().on("request", request => { if (request.url().includes("/export?")) exportRequests.push(new URL(request.url()).search); });
  const downloads = () => app.evaluate(() => (globalThis as unknown as { downloads: { file: string; state: string }[] }).downloads);
  for (const [index, item] of [/导出为 PDF/, /导出为 Word/, /导出为 Markdown/].entries()) {
    await page.getByRole("button", { name: "导出笔记" }).click();
    await page.getByRole("menuitem", { name: item }).click();
    await expect.poll(downloads, { timeout: 30_000 }).toHaveLength(index + 1);
  }
  expect((await downloads()).map(download => download.state)).toEqual(["completed", "completed", "completed"]);
  // PDF 走 Electron 的打印，不请求依赖本机 Chrome 的 format=pdf。
  expect(exportRequests.filter(search => search.includes("format=pdf"))).toEqual([]);
  expect(exportRequests.filter(search => search.includes("format=print"))).toHaveLength(1);
  expect(external).toEqual([]);

  const pdf = readFileSync(join(exportDir, noteTitle + ".pdf"));
  expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  const { extractText, getDocumentProxy, getResolvedPDFJS } = await import("unpdf");
  const document = await getDocumentProxy(new Uint8Array(pdf));
  const parsed = await extractText(document, { mergePages: true });
  const text = parsed.text.replace(/\s+/g, "");
  expect(parsed.totalPages).toBeGreaterThanOrEqual(3);
  for (const expected of ["导出验收中文标题", "一级标题：链表", "中文正文：保存下一个节点，再反转指针。", "curr.next=prev;",
    "长表格第1行的内容", "长表格第90行的内容", "分页段落40", "文末标记"]) {
    expect(text).toContain(expected);
  }
  // 公式以 MathML 排版，字母会被映射成数学斜体字符，归一化后再比较。
  expect(text.normalize("NFKC")).toContain("行内公式：E=mc2".normalize("NFKC"));
  const { OPS } = await getResolvedPDFJS();
  const imageOperators = [OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageXObjectRepeat];
  let images = 0;
  for (let number = 1; number <= parsed.totalPages; number++) {
    const operators = await (await document.getPage(number)).getOperatorList();
    images += operators.fnArray.filter((code: number) => imageOperators.includes(code)).length;
  }
  expect(images).toBeGreaterThan(0);

  expect(statSync(join(exportDir, noteTitle + ".docx")).size).toBeGreaterThan(2000);
  const exported = readdirSync(exportDir);
  expect(exported.some(name => name.startsWith(noteTitle) && /\.(md|zip)$/.test(name))).toBe(true);
  await closeAndWait(app);
});

// 生成一个结构最老的笔记库：没有文件夹、回收站、排序和创建时间等后来加的列。
function writeLegacyLibrary(file: string) {
  const db = new Database(file);
  db.exec(`
    CREATE TABLE notes (id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, updated_at INTEGER NOT NULL, version INTEGER NOT NULL);
    CREATE TABLE settings (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
  `);
  const doc = (text: string) => JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
  const insert = db.prepare("INSERT INTO notes VALUES (?, ?, ?, ?, 1)");
  insert.run("00000000-0000-4000-8000-000000000001", "旧库笔记甲", doc("旧库正文甲"), Date.now() - 86_400_000);
  insert.run("00000000-0000-4000-8000-000000000002", "旧库笔记乙", doc("旧库正文乙"), Date.now() - 3_600_000);
  db.prepare("INSERT INTO settings VALUES ('activeModel', '\"env\"')").run();
  db.close();
}

const secretKey = "mnotes-fixture-secret-for-import";

test("导入旧库快照：校验、迁移、备份后替换，密钥不进入桌面库，失败时原库不变", async () => {
  // 先用应用本身生成一份当前结构的「网页版快照」，含文件夹、回收站、用量和模型密钥。
  const sourceData = newUserData();
  let { app, page } = await launch(sourceData);
  await page.evaluate(async () => {
    const headers = { "Content-Type": "application/json" };
    const post = async (url: string, data: unknown) => (await fetch(url, { method: "POST", headers, body: JSON.stringify(data) })).json();
    const folder = await post("/api/folders", { name: "资料夹" });
    const doc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
    for (const [name, text, folderId] of [["快照笔记一", "快照正文一", folder.id], ["快照笔记二", "快照正文二", null], ["快照已删除", "回收站里的正文", null]] as const) {
      const note = await post("/api/notes", { folderId });
      await fetch("/api/notes/" + note.id, { method: "PUT", headers, body: JSON.stringify({ title: name, content: doc(text), version: note.version }) });
      await fetch("/api/notes/" + note.id + "/chat", { method: "PUT", headers,
        body: JSON.stringify({ id: "轮次一", prompt: name, answer: "随库恢复的回答", sources: [] }) });
      if (name === "快照已删除") await fetch("/api/notes/" + note.id, { method: "DELETE" });
    }
  });
  await closeAndWait(app);
  const snapshot = join(scratch, "网页版 快照.sqlite");
  copyFileSync(dbFile(sourceData), snapshot);
  const source = new Database(snapshot);
  source.prepare("INSERT INTO ai_models (id, name, base_url, api_key, model, response_mode, timeout_seconds, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run("model-1", "网页版模型", "https://api.example.invalid/v1", secretKey, "fixture-model", "stream", 30, Date.now());
  source.prepare("INSERT INTO settings (key, value) VALUES ('activeModel', ?)").run(JSON.stringify("model-1"));
  source.prepare("INSERT INTO ai_usage (id, started_at, provider, model, requested_model, status, input_tokens, output_tokens, total_tokens) VALUES (?, ?, ?, ?, ?, ?, 10, 20, 30)")
    .run("usage-1", Date.now(), "fixture", "fixture-model", "fixture-model", "success");
  // 一篇已超过 7 天保留期的回收站笔记：校验迁移时不能被清理，否则前后数量对不上。
  source.prepare("INSERT INTO notes (id, title, content, updated_at, version, created_at, folder_id, sort_position, deleted_at) VALUES (?, ?, ?, ?, 1, ?, NULL, 99, ?)")
    .run("00000000-0000-4000-8000-0000000000ff", "快照里过期的回收站笔记", JSON.stringify({ type: "doc", content: [] }),
      Date.now() - 9 * 86_400_000, Date.now() - 9 * 86_400_000, Date.now() - 8 * 86_400_000);
  const usageBefore = source.prepare("SELECT count(*) FROM ai_usage").pluck().get();
  source.close();
  const snapshotHash = sha(snapshot);

  // 桌面版已有一篇笔记和自己的模型配置。
  const userData = newUserData();
  ({ app, page } = await launch(userData));
  await createNote(page, "桌面原有笔记");
  await expect(saved(page)).toBeVisible();
  await page.evaluate(async () => {
    const headers = { "Content-Type": "application/json" };
    const saved = await (await fetch("/api/settings/models", { method: "POST", headers, body: JSON.stringify({
      name: "桌面模型", baseUrl: "http://127.0.0.1:9/v1", apiKey: "desktop-own-key", model: "desktop-model", timeoutSeconds: 5, responseMode: "stream",
    }) })).json();
    await fetch("/api/settings/models", { method: "PUT", headers, body: JSON.stringify({ active: saved.models.at(-1).id }) });
  });
  const pick = (file: string) => app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [chosen] })) as unknown as typeof dialog.showOpenDialog;
  }, file);
  const beforeImport = sha(dbFile(userData));

  // 1. 不是笔记库的文件：报错，桌面库不变。
  const garbage = join(scratch, "不是笔记库.sqlite");
  writeFileSync(garbage, Buffer.alloc(8192, 7));
  await stubDialogs(app, 1);
  await pick(garbage);
  await dataAction(page, "选择文件…");
  await expect.poll(() => dialogs(app)).toHaveLength(1);
  expect((await dialogs(app))[0].message).toBe("导入没有完成");

  // 2. 能通过完整性校验、但新版本打不开的库：迁移校验失败，桌面库不变。
  const incompatible = join(scratch, "迁移会失败.sqlite");
  writeLegacyLibrary(incompatible);
  const broken = new Database(incompatible);
  broken.exec("DROP TABLE settings; CREATE TABLE settings (key TEXT PRIMARY KEY NOT NULL)");
  broken.close();
  await stubDialogs(app, 1);
  await pick(incompatible);
  await dataAction(page, "选择文件…");
  await expect.poll(() => dialogs(app), { timeout: 60_000 }).toHaveLength(2);
  expect((await dialogs(app)).map(entry => entry.message)).toEqual(["用所选笔记库替换桌面版现有的笔记？", "导入没有完成"]);
  await expect(library(page).getByRole("button", { name: /桌面原有笔记/ })).toBeVisible();
  expect(sha(dbFile(userData))).toBe(beforeImport);

  // 3. 取消确认：不替换。
  await stubDialogs(app, 0);
  await pick(snapshot);
  await dataAction(page, "选择文件…");
  await expect.poll(() => dialogs(app)).toHaveLength(1);
  expect((await dialogs(app))[0].detail).toContain("桌面版现有：1 篇笔记");
  expect((await dialogs(app))[0].detail).toContain("回收站 2 篇");
  await page.waitForTimeout(500);
  expect(sha(dbFile(userData))).toBe(beforeImport);

  // 4. 确认后导入。
  await stubDialogs(app, 1);
  await pick(snapshot);
  await dataAction(page, "选择文件…");
  await expect.poll(async () => (await dialogs(app)).map(entry => entry.message), { timeout: 60_000 })
    .toEqual(["用所选笔记库替换桌面版现有的笔记？", "导入完成"]);
  await expect(library(page).getByRole("button", { name: /快照笔记一/ })).toBeVisible();
  await expect(library(page).getByRole("button", { name: /快照笔记二/ })).toBeVisible();
  await expect(library(page).getByRole("button", { name: /桌面原有笔记/ })).toHaveCount(0);
  const models = await page.evaluate(async () => (await fetch("/api/settings/models")).json());
  expect(models.models.map((model: { name: string }) => model.name)).toEqual(["桌面模型"]); // 桌面自己的配置保留
  expect(models.active).toBe(models.models[0].id);
  await closeAndWait(app);

  expect(sha(snapshot)).toBe(snapshotHash); // 来源文件没有被改动
  const imported = new Database(dbFile(userData), { readonly: true });
  expect(imported.prepare("SELECT title FROM notes WHERE deleted_at IS NULL ORDER BY title").pluck().all()).toEqual(["快照笔记一", "快照笔记二"]);
  // 过期的那篇通过了迁移校验，随后在正式启动时按正常规则清理。
  expect(imported.prepare("SELECT title FROM notes WHERE deleted_at IS NOT NULL").pluck().all()).toEqual(["快照已删除"]);
  expect(imported.prepare("SELECT name FROM folders").pluck().all()).toEqual(["资料夹"]);
  expect(imported.prepare("SELECT f.name FROM notes n JOIN folders f ON f.id = n.folder_id WHERE n.title = '快照笔记一'").pluck().get()).toBe("资料夹");
  expect(imported.prepare("SELECT content FROM notes WHERE title = '快照笔记二'").pluck().get()).toContain("快照正文二");
  expect(imported.prepare("SELECT json_extract(payload, '$.prompt') FROM chat_turns ORDER BY seq").pluck().all())
    .toEqual(["快照笔记一", "快照笔记二", "快照已删除"]);
  expect(imported.prepare("SELECT count(*) FROM ai_usage").pluck().get()).toBe(usageBefore);
  expect(imported.prepare("SELECT count(*) FROM activity").pluck().get()).toBeGreaterThan(0);
  imported.close();
  expect(readFileSync(dbFile(userData)).includes(secretKey)).toBe(false); // 网页版的密钥连残留都没有
  const backups = readdirSync(join(userData, "backups")).filter(name => name.startsWith("notes-before-import-"));
  expect(backups).toHaveLength(1);
  const backup = new Database(join(userData, "backups", backups[0]), { readonly: true });
  expect(backup.prepare("SELECT title FROM notes").pluck().all()).toEqual(["桌面原有笔记"]);
  backup.close();
  expect(existsSync(join(userData, "data", "staging"))).toBe(false);

  // 5. 最老结构的库导入空白桌面版，由迁移补齐新列。
  const legacy = join(scratch, "最老结构.sqlite");
  writeLegacyLibrary(legacy);
  const freshData = newUserData();
  ({ app, page } = await launch(freshData));
  await stubDialogs(app, 1);
  await pick(legacy);
  await dataAction(page, "选择文件…");
  await expect.poll(async () => (await dialogs(app)).map(entry => entry.message), { timeout: 60_000 }).toEqual(["导入所选笔记库？", "导入完成"]);
  await library(page).getByRole("button", { name: /旧库笔记甲/ }).click();
  await expect(body(page)).toHaveText("旧库正文甲");
  await closeAndWait(app);
});

test("版本变化后先备份桌面库，新版本打不开时恢复原样并报错", async () => {
  const userData = newUserData();
  let { app, page } = await launch(userData);
  await createNote(page, "升级前的笔记");
  await body(page).click();
  await page.keyboard.insertText("升级前的正文");
  await closeAndWait(app);
  const statePath = join(userData, "desktop-state.json");
  const state = readState(userData);

  // 模拟覆盖安装了新版本：记录的版本号与当前程序不同。
  writeFileSync(statePath, JSON.stringify({ ...state, version: "0.0.1" }));
  ({ app, page } = await launch(userData));
  await expect(library(page).getByRole("button", { name: /升级前的笔记/ })).toBeVisible();
  await closeAndWait(app);
  const upgradeBackups = readdirSync(join(userData, "backups")).filter(name => name.startsWith("notes-before-v"));
  expect(upgradeBackups).toHaveLength(1);
  expect(readState(userData).version).toBe(state.version);

  // 同版本再次启动不重复备份。设置页里的手动备份生成一份可读的副本。
  ({ app, page } = await launch(userData));
  await app.evaluate(({ shell }) => {
    shell.showItemInFolder = file => { (globalThis as unknown as { shown: string }).shown = file; };
  });
  await dataAction(page, "立即备份");
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { shown?: string }).shown ?? "")).toContain("notes-manual-");
  await expect(page.getByRole("region", { name: "数据与备份" }).getByRole("status")).toContainText("notes-manual-");
  await closeAndWait(app);
  expect(readdirSync(join(userData, "backups")).filter(name => name.startsWith("notes-before-v"))).toHaveLength(1);
  const manual = readdirSync(join(userData, "backups")).filter(name => name.startsWith("notes-manual-"));
  expect(manual).toHaveLength(1);
  const copy = new Database(join(userData, "backups", manual[0]), { readonly: true });
  expect(copy.prepare("SELECT title FROM notes").pluck().all()).toEqual(["升级前的笔记"]);
  copy.close();

  // 模拟新版本的迁移失败：库变成当前程序打不开的结构。启动应报错，库恢复为启动前的内容。
  const db = new Database(dbFile(userData));
  db.exec("DROP TABLE settings; CREATE TABLE settings (key TEXT PRIMARY KEY NOT NULL)");
  db.close();
  const logical = () => {
    const current = new Database(dbFile(userData), { readonly: true });
    const rows = JSON.stringify([current.prepare("SELECT * FROM notes ORDER BY id").all(),
      current.prepare("SELECT name, sql FROM sqlite_master ORDER BY name").all()]);
    current.close();
    return rows;
  };
  const before = logical();
  writeFileSync(statePath, JSON.stringify({ ...readState(userData), version: "0.0.2" }));
  const child = spawn(executablePath, baseArgs, { env: launchEnv(userData), stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr!.on("data", chunk => { stderr += chunk; });
  try {
    await expect.poll(() => stderr, { timeout: 90_000 }).toContain("[mnotes-desktop] fatal:");
    expect(stderr).toContain("笔记库已恢复为升级前的内容");
    expect(logical()).toBe(before);
    expect(before).toContain("升级前的正文");
    expect(readdirSync(join(userData, "backups")).some(name => name.startsWith("notes-failed-"))).toBe(true);
    expect(readState(userData).version).toBe("0.0.2"); // 失败的启动不会把版本记成已升级
  } finally {
    child.kill();
  }
});

test("数据目录不可用时明确报错，不启动服务也不改用其他笔记库", async () => {
  const userData = newUserData();
  mkdirSync(userData, { recursive: true });
  writeFileSync(join(userData, "data"), "这里本该是目录"); // 数据目录的位置被一个文件占住
  const portBusyBefore = await tryConnect("127.0.0.1", defaultPort); // 试用者自己的 MNotes 可能正开着
  const child = spawn(executablePath, baseArgs, { env: launchEnv(userData), stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr!.on("data", chunk => { stderr += chunk; });
  try {
    await expect.poll(() => stderr, { timeout: 60_000 }).toContain("[mnotes-desktop] fatal:");
    expect(stderr).toContain("无法读写桌面版的数据目录");
    expect(stderr).toContain("不会改用其他位置的笔记库");
    expect(existsSync(join(userData, "desktop-state.json"))).toBe(false);
    expect(await tryConnect("127.0.0.1", defaultPort)).toBe(portBusyBefore); // 没有新起的服务
  } finally {
    child.kill();
  }
});

function startFixture(port: number): Promise<ChildProcess> {
  const child = spawn(process.execPath, [join(desktopDir, "..", "tests", "chat-completions-fixture.mjs")], {
    env: { ...process.env, MNOTES_FIXTURE_PORT: String(port) }, stdio: "ignore",
  });
  return new Promise((done, fail) => {
    const deadline = Date.now() + 15_000;
    const check = () => fetch(`http://127.0.0.1:${port}/health`).then(() => done(child), () =>
      Date.now() > deadline ? fail(new Error("fixture did not start")) : setTimeout(check, 200));
    check();
  });
}

test("配置测试模型后可测试连接、流式回复、取消，并手动插入正文", async () => {
  const fixturePort = 32_410;
  const fixture = await startFixture(fixturePort);
  const userData = newUserData();
  let { app, page } = await launch(userData);
  let closed = false;
  try {
    await library(page).getByRole("button", { name: "设置", exact: true }).click();
    const settings = page.getByRole("main", { name: "设置" });
    await settings.getByRole("button", { name: "添加模型" }).click();
    const form = page.getByRole("group", { name: "添加模型" });
    await form.getByLabel("名称").fill("桌面测试模型");
    await form.getByLabel("模型 ID").fill("mnotes-test-model");
    await form.getByLabel("接口地址").fill(`http://127.0.0.1:${fixturePort}/v1`);
    await form.getByLabel("API Key").fill("wrong-key");
    // 等弹窗的入场动画结束再点底部按钮。
    await form.evaluate(element => Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {}))));
    await form.getByRole("button", { name: "测试连接" }).click();
    await expect(form.getByRole("status")).toContainText("鉴权失败");
    await form.getByLabel("API Key").fill("mnotes-test-key");
    await form.getByRole("button", { name: "测试连接" }).click();
    await expect(form.getByRole("status")).toContainText("连接成功");
    await form.getByRole("button", { name: "保存", exact: true }).click();
    const card = settings.getByRole("article", { name: "桌面测试模型" });
    await card.getByRole("button", { name: "设为当前" }).click();
    await expect(card).toContainText("使用中");

    await library(page).getByRole("button", { name: "笔记", exact: true }).click();
    await createNote(page, "桌面 AI 验收");
    await page.getByRole("button", { name: "AI 助手", exact: true }).click();
    const assistant = page.getByRole("complementary", { name: "AI 助手" });
    await expect(assistant).toBeVisible();
    const reply = page.getByRole("article", { name: "AI 回复" }).last();
    const send = async (text: string) => {
      await page.getByRole("textbox", { name: "提示词" }).fill(text);
      await page.getByRole("button", { name: "发送", exact: true }).click();
    };

    // 流式回复：生成期间没有插入按钮，正文保持原样，完成后手动插入。
    const input = page.getByRole("textbox", { name: "提示词" });
    const previous = await app.evaluate(({ clipboard }) => clipboard.readText());
    try {
      await app.evaluate(({ clipboard }) => clipboard.writeText("流式验收\\n第二行"));
      await input.click({ button: "right" });
      await page.getByRole("menu").getByRole("button", { name: "粘贴" }).click();
      await expect(input).toHaveValue("流式验收\\n第二行");
      await page.getByRole("button", { name: "发送", exact: true }).click();
    } finally {
      await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), previous);
    }
    await expect(reply.locator(".chat-rich")).toContainText("链表反转", { timeout: 10_000 });
    await expect(body(page)).toHaveText("");
    const insert = reply.getByRole("button", { name: "插入笔记", exact: true });
    await expect(insert).toBeEnabled({ timeout: 10_000 });
    await body(page).click();
    await insert.click();
    await expect(body(page)).toContainText("链表反转");
    await expect(saved(page)).toBeVisible();

    // 取消生成：不产生新的可插入回复。
    await send("延迟回答后取消");
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await expect(page.getByText(/取消，可以重新发送/)).toBeVisible();
    await expect(page.getByRole("article", { name: "AI 回复" }).getByRole("button", { name: "插入笔记" })).toHaveCount(1);
    await createNote(page, "另一篇桌面笔记");
    if (!await assistant.isVisible()) await page.getByRole("button", { name: "AI 助手", exact: true }).click();
    await send("仅属于第二篇的问题");
    await expect(reply.getByRole("button", { name: "插入笔记", exact: true })).toBeVisible();
    await closeAndWait(app);
    ({ app, page } = await launch(userData));
    for (const [note, question, other] of [
      ["桌面 AI 验收", "流式验收", "仅属于第二篇的问题"],
      ["另一篇桌面笔记", "仅属于第二篇的问题", "流式验收"],
    ]) {
      await library(page).getByRole("button", { name: new RegExp(note) }).click();
      if (!await page.getByRole("textbox", { name: "提示词" }).isVisible())
        await page.getByRole("button", { name: "AI 助手", exact: true }).click();
      const log = page.getByRole("log", { name: "对话记录" });
      await expect(log).toContainText(question);
      await expect(log).toContainText("链表反转");
      await expect(log).not.toContainText(other);
    }
    await page.getByRole("button", { name: "关闭 AI 助手" }).click();
    await body(page).click({ button: "right" });
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await menu.screenshot({ path: test.info().outputPath("editor-context-menu.png") });
    await menu.getByText("插入", { exact: true }).click();
    await menu.getByRole("button", { name: "表格", exact: true }).click();
    await page.getByLabel("插入 2 行 3 列表格").click();
    await expect(body(page).locator("tr")).toHaveCount(2);
    await expect(body(page).locator("tr").first().locator("td,th")).toHaveCount(3);
    await closeAndWait(app);
    closed = true;
  } finally {
    fixture.kill();
    if (!closed) await app.close().catch(() => {});
  }
});
