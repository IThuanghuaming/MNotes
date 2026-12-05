"use strict";
// MNotes 桌面版主进程：管理后台服务、窗口、关窗前保存、PDF 生成、笔记库的位置与备份导入，以及自动更新。
const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, session, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const dataLocation = require("./lib/data-location.cjs");
const library = require("./lib/library.cjs");
const { startServer } = require("./lib/server.cjs");
const { createUpdater } = require("./lib/updater.cjs");

const isMac = process.platform === "darwin";
const defaultPort = 47831;
// 窗口按钮叠在页面右上角：底色透明，图标颜色取页面的正文色。
const titleBarHeight = isMac ? 28 : 32;
const windowControls = theme => ({
  color: "rgba(0, 0, 0, 0)",
  symbolColor: theme === "dark" ? "#f1f5f9" : "#0f172a",
  height: titleBarHeight,
});

let paths;
let state = {};
let server = null;
let mainWindow = null;
let quitting = false; // 用户已请求退出整个应用
let quitApproved = false; // 保存已确认，可以真正退出
let closing = false;
let switching = false; // 正在主动停止或更换后台服务
let busy = false;
let flushSequence = 0;
const flushWaiters = new Map();
const closable = new WeakSet();

let updater = null;
let startupNotice = "";

start();

function start() {
  // 默认的数据目录。自动化测试用环境变量换成临时目录，避免碰到试用者的桌面库。
  const home = process.env.MNOTES_DESKTOP_USER_DATA
    ? path.resolve(process.env.MNOTES_DESKTOP_USER_DATA)
    : app.getPath("userData");
  app.setPath("userData", home);
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }

  const resources = app.isPackaged
    ? process.resourcesPath
    : path.resolve(process.env.MNOTES_DESKTOP_RESOURCES || path.join(__dirname, "..", "resources"));
  const runtime = {
    node: path.join(resources, "node", process.platform === "win32" ? "node.exe" : "node"),
    serverDir: path.join(resources, "server"),
    tools: path.join(resources, "tools"),
  };
  // 用户可以把笔记库放到别的位置（例如另一个盘）。有待完成的搬移时在这里完成。
  const userData = dataLocation.resolve(home, runtime, message => { startupNotice = message; });
  app.setPath("userData", userData);
  paths = {
    ...runtime,
    home,
    userData,
    dataDir: path.join(userData, "data"),
    db: path.join(userData, "data", "notes.sqlite"),
    staging: path.join(userData, "data", "staging"),
    backups: path.join(userData, "backups"),
    logs: path.join(userData, "logs"),
    state: path.join(userData, "desktop-state.json"),
  };

  app.on("second-instance", showWindow);
  app.on("activate", showWindow);
  app.on("window-all-closed", () => {
    if (!isMac) app.quit();
  });
  app.on("before-quit", event => {
    if (quitApproved) return;
    event.preventDefault();
    quitting = true;
    void requestClose();
  });
  app.on("will-quit", () => server?.kill());
  app.on("web-contents-created", (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      openExternal(url);
      return { action: "deny" };
    });
    const guard = (event, url) => {
      if (isAppUrl(url)) return;
      event.preventDefault();
      openExternal(url);
    };
    contents.on("will-navigate", guard);
    contents.on("will-redirect", guard);
    contents.on("will-attach-webview", event => event.preventDefault());
  });

  ipcMain.on("desktop:prefs-load", event => {
    event.returnValue = fromApp(event) ? state.prefs ?? null : null;
  });
  ipcMain.on("desktop:flush-result", (event, id, result) => {
    if (!fromApp(event)) return;
    flushWaiters.get(id)?.(result);
  });
  ipcMain.handle("desktop:edit", (event, action) => {
    if (!fromApp(event) || !["copy", "cut", "paste", "selectAll"].includes(action)) return;
    event.sender[action]();
  });
  ipcMain.handle("desktop:print-note-pdf", (event, noteId) => {
    if (!fromApp(event) || typeof noteId !== "string" || !/^[\w-]{1,64}$/.test(noteId)) {
      throw new Error("invalid request");
    }
    return printNotePdf(noteId);
  });
  const trusted = action => event => {
    if (!fromApp(event)) throw new Error("invalid request");
    return action();
  };
  ipcMain.handle("desktop:backup-library", trusted(backupNow));
  ipcMain.handle("desktop:import-library", trusted(importLibrary));
  ipcMain.handle("desktop:open-data-folder", trusted(openDataFolder));
  ipcMain.handle("desktop:get-info", trusted(() => ({
    version: app.getVersion(),
    dataDir: paths.userData,
    updateUnavailable: updater.reason,
  })));
  ipcMain.handle("desktop:change-data-location", trusted(changeDataLocation));
  ipcMain.handle("desktop:check-updates", trusted(() => updater.check()));
  ipcMain.on("desktop:theme", (event, theme) => {
    if (!isMac && fromApp(event)) mainWindow.setTitleBarOverlay(windowControls(theme));
  });

  void app.whenReady().then(boot).catch(fatal);
}

function fatal(error) {
  const message = error && error.message ? error.message : String(error);
  console.error("[mnotes-desktop] fatal: " + message);
  dialog.showErrorBox("MNotes 无法启动", message);
  server?.kill();
  app.exit(1);
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(paths.state, "utf8"));
  } catch {
    return {};
  }
}

function writeState() {
  try {
    fs.writeFileSync(paths.state, JSON.stringify(state, null, 2));
  } catch {}
}

// 数据目录不可用时直接报错。桌面版不会改用别处的笔记库。
function prepareDataDir() {
  try {
    for (const dir of [paths.dataDir, paths.backups, paths.logs]) fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(paths.dataDir, `.write-test-${process.pid}`);
    fs.writeFileSync(probe, "");
    fs.rmSync(probe);
    if (fs.existsSync(paths.db)) fs.accessSync(paths.db, fs.constants.R_OK | fs.constants.W_OK);
    const log = path.join(paths.logs, "server.log");
    if (fs.existsSync(log) && fs.statSync(log).size > 1024 * 1024) fs.rmSync(log);
  } catch (error) {
    throw new Error(
      `无法读写桌面版的数据目录：\n${paths.dataDir}\n\n${error.message}\n\n` +
      "请检查目录权限或磁盘空间后重新打开 MNotes。桌面版不会改用其他位置的笔记库。",
    );
  }
}

function startMainServer() {
  return startServer({
    node: paths.node,
    serverDir: paths.serverDir,
    guard: path.join(paths.tools, "server-guard.cjs"),
    dbPath: paths.db,
    preferredPort: state.port || defaultPort,
    logFile: path.join(paths.logs, "server.log"),
    onExit: () => void serverStopped(),
  });
}

// 只给发往本轮后台服务的请求附上会话令牌。
function adoptServer(next) {
  server = next;
  state.port = next.port;
  writeState();
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: [`${next.origin}/*`] }, (details, callback) => {
    callback({ requestHeaders: { ...details.requestHeaders, "X-MNotes-Desktop-Token": next.token } });
  });
}

async function boot() {
  updater = createUpdater(app, version => void offerUpdate(version));
  prepareDataDir();
  state = readState();
  const version = app.getVersion();

  // 版本变化后的第一次启动：先备份桌面库，新版本打不开时恢复原样。
  let upgradeBackup = null;
  if (fs.existsSync(paths.db) && state.version !== version) {
    upgradeBackup = await library.backup(paths, `before-v${version}`);
  }
  let started;
  try {
    started = await startMainServer();
  } catch (error) {
    if (upgradeBackup && error.code !== "PORT_IN_USE" && error.code !== "RUNTIME_MISSING") {
      library.restore(paths, upgradeBackup);
      throw new Error(
        `${error.message}\n\n这个版本无法打开现有的桌面笔记库。笔记库已恢复为升级前的内容，` +
        `请重新安装之前的版本后再打开。\n\n升级前的备份：\n${upgradeBackup}`,
      );
    }
    throw error;
  }
  state.version = version;
  adoptServer(started);

  const allowed = new Set(["clipboard-read", "clipboard-sanitized-write"]);
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(allowed.has(permission) && isAppUrl(details.requestingUrl || contents.getURL()));
  });
  session.defaultSession.setPermissionCheckHandler((_contents, permission, origin) =>
    allowed.has(permission) && isAppUrl(origin));

  // Windows 上不显示菜单栏，备份和导入在「设置 → 数据与备份」里。macOS 保留系统菜单栏。
  Menu.setApplicationMenu(isMac ? buildMenu() : null);
  createWindow();
  updater.start();
  if (startupNotice) {
    void ask({ type: "warning", message: "数据位置没有更改", detail: startupNotice, buttons: ["好"] });
  }
}

function isAppUrl(url) {
  try {
    return !!server && new URL(url).origin === server.origin;
  } catch {
    return false;
  }
}

function openExternal(url) {
  if (/^(https?|mailto):/i.test(url) && !isAppUrl(url)) void shell.openExternal(url);
}

async function openDataFolder() {
  const error = await shell.openPath(paths.dataDir);
  if (error) await ask({ type: "error", message: "无法打开数据目录", detail: error, buttons: ["好"] });
}

function fromApp(event) {
  return !!mainWindow && event.sender === mainWindow.webContents && isAppUrl(event.senderFrame?.url ?? "");
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 950,
    minWidth: 760,
    minHeight: 560,
    show: false,
    title: "MNotes",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#121417" : "#FFFFFF",
    // 隐藏系统标题栏，页面一直铺到窗口顶边，只保留系统的窗口按钮。
    titleBarStyle: isMac ? "hiddenInset" : "hidden",
    titleBarOverlay: isMac ? true : windowControls(nativeTheme.shouldUseDarkColors ? "dark" : "light"),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      additionalArguments: [`--mnotes-titlebar=${titleBarHeight}`],
    },
  });
  mainWindow = window;
  window.once("ready-to-show", () => window.show());
  window.on("close", event => {
    if (closable.has(window)) return;
    event.preventDefault();
    void requestClose();
  });
  window.on("closed", () => {
    if (mainWindow === window) mainWindow = null;
  });
  void window.loadURL(server.origin + "/").catch(() => {});
}

function showWindow() {
  if (!server || closing) return;
  if (!mainWindow) return createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function ask(options) {
  const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  const full = { title: "MNotes", noLink: true, ...options };
  return window ? dialog.showMessageBox(window, full) : dialog.showMessageBox(full);
}

// 让页面把所有草稿写完并报告结果，同时带回要跨端口保留的偏好。
function flushDrafts() {
  const window = mainWindow;
  if (!window || window.isDestroyed() || window.webContents.isCrashed() || !isAppUrl(window.webContents.getURL())) {
    return Promise.resolve({ ok: true });
  }
  return new Promise(resolve => {
    const id = ++flushSequence;
    const done = result => {
      clearTimeout(timer);
      flushWaiters.delete(id);
      if (result.prefs && typeof result.prefs === "object") {
        state.prefs = result.prefs;
        writeState();
      }
      resolve(result);
    };
    const timer = setTimeout(() => done({ ok: false, timeout: true }), 20000);
    flushWaiters.set(id, done);
    window.webContents.send("desktop:flush-request", id);
  });
}

// 关窗、退出和 macOS 的 ⌘Q 都走这里：草稿全部写入后才真正关闭，失败时保留窗口和草稿。
async function requestClose() {
  if (closing) return;
  closing = true;
  try {
    for (;;) {
      const result = await flushDrafts();
      if (result.ok) break;
      mainWindow?.show();
      const { response } = await ask({
        type: "warning",
        message: "有笔记尚未保存成功",
        detail: result.timeout
          ? "保存没有在预期时间内完成。可以重试，或返回继续编辑。"
          : "保存失败，或与其他位置保存的版本冲突。可以重试，或返回处理后再关闭。",
        buttons: ["重试保存", "返回继续编辑", "放弃未保存的内容并退出"],
        defaultId: 0,
        cancelId: 1,
      });
      if (response === 1) {
        quitting = false;
        return;
      }
      if (response === 2) break;
    }
    // macOS 关闭窗口后应用和后台服务继续运行，可以从 Dock 重新打开。
    const exit = !isMac || quitting;
    if (exit) quitApproved = true;
    const window = mainWindow;
    if (window) {
      closable.add(window);
      window.destroy();
    }
    if (!exit) return;
    switching = true;
    await server?.stop();
    app.quit();
  } finally {
    closing = false;
  }
}

async function serverStopped() {
  if (switching || quitApproved) return;
  const { response } = await ask({
    type: "error",
    message: "MNotes 的后台服务意外停止",
    detail: `重新启动后会重新载入页面，尚未保存的输入可能丢失。\n日志：${path.join(paths.logs, "server.log")}`,
    buttons: ["重新启动", "退出"],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 1) {
    quitApproved = true;
    app.quit();
    return;
  }
  try {
    await restartServer();
  } catch (error) {
    fatal(error);
  }
}

async function restartServer() {
  adoptServer(await startMainServer());
  if (mainWindow) void mainWindow.loadURL(server.origin + "/").catch(() => {});
}

// 复用网页版的打印 HTML，由 Electron 自带的 Chromium 生成 PDF。
async function printNotePdf(noteId) {
  const printer = new BrowserWindow({
    show: false,
    width: 794,
    height: 1123,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, spellcheck: false },
  });
  try {
    let status = 0;
    printer.webContents.once("did-navigate", (_event, _url, code) => { status = code; });
    await Promise.race([
      printer.loadURL(`${server.origin}/api/notes/${noteId}/export?format=print`),
      new Promise((_resolve, reject) => setTimeout(() => reject(new Error("print source timed out")), 15000)),
    ]);
    if (status !== 200) throw new Error("print source unavailable");
    const millimetres = value => value / 25.4;
    return await printer.webContents.printToPDF({
      pageSize: "A4",
      printBackground: true,
      margins: { top: millimetres(18), bottom: millimetres(18), left: millimetres(16), right: millimetres(16) },
    });
  } finally {
    printer.destroy();
  }
}

// 保存草稿、停掉后台服务后退出。next 决定退出之后做什么（重新启动，或安装更新）。
async function leave(next) {
  const flushed = await flushDrafts();
  if (!flushed.ok) {
    await ask({ type: "warning", message: "有笔记尚未保存成功", detail: "请先处理保存失败或冲突的笔记，再继续。", buttons: ["好"] });
    return false;
  }
  quitApproved = true;
  switching = true;
  if (mainWindow) {
    closable.add(mainWindow);
    mainWindow.destroy();
  }
  await server?.stop();
  next();
  return true;
}

// 新版本下载完成后询问是否立即重启。选择稍后时，下次退出会自动安装。
async function offerUpdate(version) {
  const { response } = await ask({
    type: "info",
    message: `新版本 ${version} 已经下载好`,
    detail: "重启 MNotes 后完成更新，笔记库不受影响。现在不重启的话，下次退出时会自动安装。",
    buttons: ["立即重启", "稍后"],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) await leave(() => updater.install());
}

// 把笔记库搬到用户选的文件夹：这里只做检查和记录，实际搬移在重新启动的最开始完成。
async function changeDataLocation() {
  if (busy) return;
  busy = true;
  try {
    const options = { title: "选择保存笔记库的文件夹", properties: ["openDirectory", "createDirectory"] };
    const picked = await (mainWindow ? dialog.showOpenDialog(mainWindow, options) : dialog.showOpenDialog(options));
    if (picked.canceled || !picked.filePaths[0]) return;
    const target = picked.filePaths[0];
    const installDir = app.isPackaged ? path.dirname(process.execPath) : null;
    const reason = dataLocation.problem(paths.home, paths.userData, target, installDir);
    if (reason) {
      await ask({ type: "warning", message: "不能使用这个文件夹", detail: reason, buttons: ["好"] });
      return;
    }
    const { response } = await ask({
      type: "question",
      message: "把笔记库移到这个文件夹？",
      detail: `${target}\n\nMNotes 会重新启动。笔记库、备份和日志先复制过去，核对无误后才删除原位置的文件。`,
      buttons: ["取消", "移动并重启"],
      defaultId: 1,
      cancelId: 0,
    });
    if (response !== 1) return;
    dataLocation.request(paths.home, paths.userData, target);
    const left = await leave(() => {
      app.relaunch();
      app.quit();
    });
    if (!left) dataLocation.cancel(paths.home, paths.userData);
  } catch (error) {
    await ask({ type: "error", message: "数据位置没有更改", detail: error.message, buttons: ["好"] });
  } finally {
    busy = false;
  }
}

// 返回备份文件的路径，没有备份成功时返回 null。
async function backupNow() {
  if (busy) return null;
  busy = true;
  try {
    const flushed = await flushDrafts();
    if (!flushed.ok) {
      await ask({ type: "warning", message: "有笔记尚未保存成功", detail: "请先处理保存失败或冲突的笔记，再进行备份。", buttons: ["好"] });
      return null;
    }
    const target = await library.backup(paths, "manual");
    shell.showItemInFolder(target);
    return target;
  } catch (error) {
    await ask({ type: "error", message: "备份失败", detail: error.message, buttons: ["好"] });
    return null;
  } finally {
    busy = false;
  }
}

// 把明确选中的笔记库（旧库快照或桌面备份）导入桌面版：
// 先做在线备份得到一致副本，校验并迁移通过后，备份当前桌面库再整体替换。来源文件只读。
async function importLibrary() {
  if (busy) return;
  busy = true;
  const staged = path.join(paths.staging, "import.sqlite");
  let stoppedForSwap = false;
  let backupFile;
  try {
    const options = {
      title: "选择要导入的笔记库快照",
      defaultPath: paths.backups,
      properties: ["openFile"],
      filters: [{ name: "SQLite 笔记库", extensions: ["sqlite", "db"] }, { name: "所有文件", extensions: ["*"] }],
    };
    const picked = await (mainWindow ? dialog.showOpenDialog(mainWindow, options) : dialog.showOpenDialog(options));
    if (picked.canceled || !picked.filePaths[0]) return;
    const source = picked.filePaths[0];
    if (path.resolve(source).toLowerCase() === path.resolve(paths.db).toLowerCase()) {
      throw new Error("这是桌面版正在使用的笔记库，不需要导入。");
    }

    fs.rmSync(paths.staging, { recursive: true, force: true });
    fs.mkdirSync(paths.staging, { recursive: true });
    let before;
    try {
      before = await library.snapshot(paths, source, staged);
    } catch (error) {
      throw new Error(`无法读取所选文件，它可能不是 MNotes 的笔记库。\n${error.message}`);
    }
    if (before.integrity !== "ok") throw new Error("所选笔记库没有通过完整性校验，已停止导入。");
    if (!before.notes) throw new Error("所选文件里没有 MNotes 的笔记表，已停止导入。");

    const current = await library.inspect(paths, paths.db);
    const existing = current.notes?.total ?? 0;
    const { response } = await ask({
      type: existing ? "warning" : "question",
      message: existing ? "用所选笔记库替换桌面版现有的笔记？" : "导入所选笔记库？",
      detail:
        `所选笔记库：${before.notes.active} 篇笔记，${before.folders} 个文件夹，回收站 ${before.notes.trashed} 篇。\n` +
        (existing
          ? `桌面版现有：${current.notes.active} 篇笔记，回收站 ${current.notes.trashed} 篇。它们会先备份，再被整体替换。\n`
          : "") +
        "所选文件只会被读取，不会被修改。模型配置和密钥不会导入，桌面版现有的模型配置保持不变。",
      buttons: ["取消", existing ? "备份并替换" : "导入"],
      defaultId: 0,
      cancelId: 0,
    });
    if (response !== 1) return;

    await library.stripModels(paths, staged);

    // 用同一套服务代码在副本上完成结构迁移，核对内容没有变化后才替换。期间不清理回收站。
    const probe = await startServer({
      node: paths.node,
      serverDir: paths.serverDir,
      guard: path.join(paths.tools, "server-guard.cjs"),
      dbPath: staged,
      logFile: path.join(paths.logs, "server.log"),
      env: { MNOTES_SKIP_TRASH_CLEANUP: "1" },
    });
    await probe.stop();
    const after = await library.inspect(paths, staged);
    const problems = library.migrationProblems(before, after);
    if (problems.length) throw new Error(`迁移后的内容与所选笔记库不一致（${problems.join("、")}），已停止导入。`);

    const flushed = await flushDrafts();
    if (!flushed.ok) throw new Error("当前有笔记尚未保存成功，请先处理后再导入。");

    // 先停止后台服务，再备份和替换，备份里就是替换前的最终内容。
    switching = true;
    stoppedForSwap = true;
    await server.stop();
    backupFile = await library.backup(paths, "before-import");
    await library.carryModels(paths, staged, paths.db);
    library.replaceDatabase(paths, staged);
    try {
      await restartServer();
    } catch (error) {
      library.restore(paths, backupFile);
      await restartServer();
      throw new Error(`导入后的笔记库无法打开，已恢复为导入前的内容。\n${error.message}`);
    }
    stoppedForSwap = false;
    switching = false;
    await ask({
      type: "info",
      message: "导入完成",
      detail: `已导入 ${after.notes.active} 篇笔记，回收站 ${after.notes.trashed} 篇。\n导入前的桌面库备份在：\n${backupFile}`,
      buttons: ["好"],
    });
  } catch (error) {
    if (stoppedForSwap) {
      // 替换过程中出错：确保后台服务重新运行在可用的笔记库上。
      try {
        await restartServer();
        switching = false;
      } catch (restartError) {
        fatal(restartError);
        return;
      }
    }
    await ask({ type: "error", message: "导入没有完成", detail: error.message, buttons: ["好"] });
  } finally {
    switching = false;
    fs.rmSync(paths.staging, { recursive: true, force: true });
    busy = false;
  }
}

function buildMenu() {
  const file = {
    label: "文件",
    submenu: [
      { label: "导入笔记库快照…", click: () => void importLibrary() },
      { label: "备份当前笔记库", click: () => void backupNow() },
      { label: "打开数据文件夹", click: () => void openDataFolder() },
      ...(isMac ? [] : [{ type: "separator" }, { label: "退出", role: "quit" }]),
    ],
  };
  const edit = {
    label: "编辑",
    submenu: [
      { label: "撤销", role: "undo" },
      { label: "重做", role: "redo" },
      { type: "separator" },
      { label: "剪切", role: "cut" },
      { label: "复制", role: "copy" },
      { label: "粘贴", role: "paste" },
      { label: "粘贴并匹配样式", role: "pasteAndMatchStyle" },
      { label: "全选", role: "selectAll" },
    ],
  };
  const view = {
    label: "视图",
    submenu: [
      { label: "重新载入", role: "reload" },
      { type: "separator" },
      { label: "实际大小", role: "resetZoom" },
      { label: "放大", role: "zoomIn" },
      { label: "缩小", role: "zoomOut" },
      { type: "separator" },
      { label: "切换全屏", role: "togglefullscreen" },
    ],
  };
  const template = isMac
    ? [
        {
          label: "MNotes",
          submenu: [
            { label: "关于 MNotes", role: "about" },
            { type: "separator" },
            { label: "隐藏 MNotes", role: "hide" },
            { label: "隐藏其他", role: "hideOthers" },
            { label: "全部显示", role: "unhide" },
            { type: "separator" },
            { label: "退出 MNotes", role: "quit" },
          ],
        },
        file,
        edit,
        view,
        { label: "窗口", submenu: [{ label: "最小化", role: "minimize" }, { label: "关闭窗口", role: "close" }] },
      ]
    : [file, edit, view];
  return Menu.buildFromTemplate(template);
}
