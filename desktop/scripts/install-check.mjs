// 安装后的实机验收：在已安装的 MNotes 上走一遍「断网写笔记 → 立即关窗 → 重开 → 导出 PDF」。
// 使用的是真实的桌面试用库（不是临时目录），会留下一篇标题为「安装验收笔记（可删除）」的笔记。
//   node desktop/scripts/install-check.mjs write  <MNotes 可执行文件>   写入一句并立即关窗
//   node desktop/scripts/install-check.mjs verify <MNotes 可执行文件>   重开后核对内容并导出 PDF
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const [mode, executablePath] = process.argv.slice(2);
if (!["write", "verify"].includes(mode) || !executablePath) {
  console.error("用法：node desktop/scripts/install-check.mjs <write|verify> <MNotes 可执行文件>");
  process.exit(1);
}

const noteTitle = "安装验收笔记（可删除）";
const marker = path.join(os.tmpdir(), "mnotes-install-check.json");

// 应用进程看不到任何 Node.js 目录，也解析不了外部域名：相当于没装 Node.js 且断网。
const separator = process.platform === "win32" ? ";" : ":";
const env = Object.fromEntries(Object.entries(process.env).filter(([, value]) => value !== undefined));
const pathKey = Object.keys(env).find(name => name.toLowerCase() === "path") ?? "PATH";
env[pathKey] = (env[pathKey] ?? "").split(separator).filter(entry => !/node|nvm|npm/i.test(entry)).join(separator);
delete env.MNOTES_DESKTOP_USER_DATA;

const app = await electron.launch({
  executablePath,
  args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
  env,
});
const child = app.process();
const exited = new Promise(resolve => child.once("exit", resolve));
const closeWindow = () =>
  app.evaluate(({ BrowserWindow }) => {
    const windows = BrowserWindow.getAllWindows();
    (windows.find(window => window.isVisible()) ?? windows[0])?.close();
  }).catch(() => {});

const result = { mode, version: await app.evaluate(({ app: electronApp }) => electronApp.getVersion()) };
try {
  const page = await app.firstWindow();
  const library = page.getByRole("complementary", { name: "笔记列表" });
  await library.waitFor({ timeout: 60_000 });
  const body = page.getByRole("textbox", { name: "笔记正文" });
  result.userData = await app.evaluate(({ app: electronApp }) => electronApp.getPath("userData"));

  if (mode === "write") {
    const sentence = "安装后断网写下的一句，写完立即关窗 " + new Date().toISOString();
    await library.getByRole("button", { name: "新建笔记", exact: true }).click();
    await page.getByRole("textbox", { name: "笔记标题" }).fill(noteTitle);
    await body.click();
    await page.keyboard.insertText(sentence);
    fs.writeFileSync(marker, JSON.stringify({ sentence }));
    result.written = true;
  } else {
    const { sentence } = JSON.parse(fs.readFileSync(marker, "utf8"));
    await library.getByRole("button", { name: new RegExp(noteTitle.replace(/[()（）]/g, ".")) }).first().click();
    await body.getByText(sentence).waitFor({ timeout: 15_000 });
    result.noteIntact = true;

    const exportDir = fs.mkdtempSync(path.join(os.tmpdir(), "MNotes 安装验收 导出-"));
    await app.evaluate(({ session }, dir) => {
      globalThis.downloads = [];
      session.defaultSession.on("will-download", (_event, item) => {
        const file = dir + "/" + item.getFilename();
        item.setSavePath(file);
        item.once("done", (_done, state) => globalThis.downloads.push({ file, state }));
      });
    }, exportDir);
    await page.getByRole("button", { name: "导出笔记" }).click();
    await page.getByRole("menuitem", { name: /导出为 PDF/ }).click();
    const deadline = Date.now() + 30_000;
    let downloads = [];
    while (!downloads.length && Date.now() < deadline) {
      downloads = await app.evaluate(() => globalThis.downloads);
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    const pdf = downloads[0]?.state === "completed" ? fs.readFileSync(downloads[0].file) : Buffer.alloc(0);
    result.pdf = { file: downloads[0]?.file, bytes: pdf.length, valid: pdf.subarray(0, 5).toString("latin1") === "%PDF-" };
  }
} finally {
  await closeWindow();
  await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 30_000))]);
  result.exitedCleanly = child.exitCode === 0;
  if (child.exitCode === null) child.kill();
}
console.log(JSON.stringify(result, null, 2));
process.exit(result.exitedCleanly && (result.written || (result.noteIntact && result.pdf?.valid)) ? 0 : 1);
