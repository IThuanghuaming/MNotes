"use strict";
// 沙箱内的预加载脚本：只向页面暴露关窗前保存、PDF 生成，以及「设置 → 桌面版」里的几个入口。
const { contextBridge, ipcRenderer } = require("electron");

const prefix = "mnotes:";

// 主题、栏宽等偏好存在 localStorage 里，按来源（含端口）隔离。
// 后台服务换了端口，或者数据目录搬到了新位置时，在页面脚本运行前把上次保存的偏好补回来。
try {
  const saved = ipcRenderer.sendSync("desktop:prefs-load");
  if (saved && saved.items) {
    for (const [key, value] of Object.entries(saved.items)) {
      if (key.startsWith(prefix) && localStorage.getItem(key) === null) localStorage.setItem(key, value);
    }
  }
} catch {}

function currentPrefs() {
  const items = {};
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key && key.startsWith(prefix)) items[key] = localStorage.getItem(key);
    }
  } catch {}
  return { origin: location.origin, items };
}

let beforeClose = null;

ipcRenderer.on("desktop:flush-request", async (_event, id) => {
  let ok = true;
  try {
    if (beforeClose) ok = (await beforeClose()) === true;
  } catch {
    ok = false;
  }
  ipcRenderer.send("desktop:flush-result", id, { ok, prefs: currentPrefs() });
});

contextBridge.exposeInMainWorld("mnotesDesktop", {
  platform: process.platform,
  edit: action => ipcRenderer.invoke("desktop:edit", action),
  onBeforeClose(handler) {
    beforeClose = handler;
    return () => {
      if (beforeClose === handler) beforeClose = null;
    };
  },
  printNotePdf: noteId => ipcRenderer.invoke("desktop:print-note-pdf", noteId),
  backupLibrary: () => ipcRenderer.invoke("desktop:backup-library"),
  importLibrary: () => ipcRenderer.invoke("desktop:import-library"),
  openDataFolder: () => ipcRenderer.invoke("desktop:open-data-folder"),
  getInfo: () => ipcRenderer.invoke("desktop:get-info"),
  changeDataLocation: () => ipcRenderer.invoke("desktop:change-data-location"),
  checkForUpdates: () => ipcRenderer.invoke("desktop:check-updates"),
});

// 系统标题栏已隐藏。在页面开始排版前写入顶部要留出的高度，避免内容先顶到窗口边再下移。
const titleBarHeight = Number((process.argv.find(value => value.startsWith("--mnotes-titlebar=")) || "").split("=")[1]) || 0;
function reserveTitleBar() {
  const root = document.documentElement;
  if (!root) return false;
  root.style.setProperty("--titlebar-h", titleBarHeight + "px");
  root.dataset.desktop = process.platform;
  return true;
}
if (!reserveTitleBar()) {
  new MutationObserver((_records, observer) => {
    if (reserveTitleBar()) observer.disconnect();
  }).observe(document, { childList: true });
}

// 窗口按钮叠在页面上。页面切换深浅色时告诉主进程，让按钮的颜色跟着变。
function reportTheme() {
  ipcRenderer.send("desktop:theme", document.documentElement.dataset.theme === "dark" ? "dark" : "light");
}
window.addEventListener("DOMContentLoaded", () => {
  reportTheme();
  new MutationObserver(reportTheme).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
});
