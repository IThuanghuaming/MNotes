"use strict";
// 自动更新：从构建时配置的更新地址检查新版本，后台下载，重启或下次退出时安装。
// 只对 Windows 安装包安装的版本生效。更新地址写在随包的 app-update.yml 里。
const fs = require("node:fs");
const path = require("node:path");

const sixHours = 6 * 60 * 60 * 1000;

function createUpdater(app, onDownloaded) {
  const reason = !app.isPackaged ? "开发模式下不检查更新。"
    : process.platform !== "win32" ? "这个平台的安装包还不支持自动更新。"
    : !fs.existsSync(path.join(process.resourcesPath, "app-update.yml")) ? "这个版本没有配置更新地址。"
    : !fs.existsSync(path.join(path.dirname(process.execPath), "Uninstall MNotes.exe")) ? "免安装版本不支持自动更新，请下载新的压缩包替换。"
    : null;
  if (reason) {
    return { reason, check: async () => ({ status: "unsupported", message: reason }), install() {}, start() {} };
  }

  const { autoUpdater } = require("electron-updater");
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = null;
  let downloaded = null;
  autoUpdater.on("update-downloaded", info => {
    downloaded = info.version;
    onDownloaded(info.version);
  });
  // 断网或更新地址暂时不可用时不打扰用户，手动检查时再给出原因。
  autoUpdater.on("error", () => {});

  async function check() {
    if (downloaded) return { status: "downloaded", version: downloaded };
    try {
      const result = await autoUpdater.checkForUpdates();
      if (!result || !result.isUpdateAvailable) return { status: "latest" };
      return { status: "downloading", version: result.updateInfo.version };
    } catch (error) {
      return { status: "error", message: String(error && error.message ? error.message : error).split("\n")[0].slice(0, 200) };
    }
  }

  return {
    reason: null,
    check,
    // 静默安装并在完成后重新打开。调用前要先保存草稿并停掉后台服务。
    install: () => autoUpdater.quitAndInstall(true, true),
    start() {
      setTimeout(() => void check(), 10_000);
      setInterval(() => void check(), sixHours).unref();
    },
  };
}

module.exports = { createUpdater };
