"use strict";
// Electron Forge 配置。构建脚本会把它和主进程代码一起复制到暂存目录 desktop/.stage/app，
// Forge 只打包暂存目录里列出的内容，项目里的 .env、笔记库和日志不会进入安装包。
const fs = require("node:fs");
const path = require("node:path");
const { version } = require("./package.json");

const resources = path.join(__dirname, "..", "resources");
const icon = path.join(__dirname, "icon");
const hasIcon = fs.existsSync(icon + (process.platform === "darwin" ? ".icns" : ".ico"));

module.exports = {
  packagerConfig: {
    name: "MNotes",
    executableName: "MNotes",
    appBundleId: "local.mnotes.desktop",
    appCategoryType: "public.app-category.productivity",
    asar: true,
    // 暂存目录里的 node_modules 已经只含运行时依赖（由构建脚本复制），不需要再按 package.json 裁剪。
    prune: false,
    ...(hasIcon ? { icon } : {}),
    ignore: [/^\/forge\.config\.cjs$/, /^\/icon\.(ico|icns)$/],
    // app-update.yml 只在配置了更新地址时存在。
    extraResource: ["node", "server", "tools", "app-update.yml"].map(name => path.join(resources, name)).filter(fs.existsSync),
    download: {
      cacheRoot: path.join(__dirname, "..", "..", ".cache", "electron"),
      checksums: require("electron/checksums.json"),
    },
    win32metadata: { CompanyName: "MNotes", ProductName: "MNotes", FileDescription: "MNotes" },
  },
  makers: [
    // Windows 的免安装压缩包。带安装界面的安装包由构建脚本用 electron-builder 另行生成。
    { name: "@electron-forge/maker-zip", platforms: ["win32"] },
    {
      name: "@electron-forge/maker-dmg",
      platforms: ["darwin"],
      config: { name: `MNotes-${version}-mac-arm64`, title: "MNotes", overwrite: true },
    },
  ],
};
