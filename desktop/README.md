# MNotes 桌面版

桌面版把现有的 MNotes 网页（Next.js 页面、Tiptap 编辑器、API 和 SQLite）装进一个 Electron 应用。安装包自带 Node.js 运行环境，后台服务由应用启动和关闭，只监听本机 `127.0.0.1`。

Windows x64 安装包和免安装版可以在 [GitHub Releases](https://github.com/IThuanghuaming/MNotes/releases) 下载。桌面版和网页版各自使用独立的笔记库。

| 平台 | 安装包 | 状态 |
| --- | --- | --- |
| Windows x64 | `MNotes-Setup-<版本>-win-x64.exe` | 已在 Windows 11 上构建并安装实测 |
| macOS arm64（Apple 芯片） | `MNotes-<版本>-mac-arm64.dmg` | 构建配置已就绪，尚未在 Mac 上出包和实测 |

## 安装和使用（Windows）

1. 双击 `MNotes-Setup-<版本>-win-x64.exe`。安装包没有代码签名，Windows 可能提示「Windows 已保护你的电脑」，可先按 [README 的步骤](../README.md#下载和安装) 核对 SHA-256，再通过「更多信息 → 仍要运行」继续。
2. 安装向导先显示欢迎页，下一步选择安装位置。默认是 `%LOCALAPPDATA%\Programs\MNotes`，点「浏览」可以换到其他盘，例如 `D:\MNotes\app`。安装只针对当前用户，不需要管理员权限。
3. 安装完成后在开始菜单和桌面创建「MNotes」快捷方式。重复打开只会回到已有的窗口。
4. 断网时可以写笔记、搜索、保存和导出。AI 助手需要联网，并在「设置 → 模型配置」里单独填写模型和密钥。网页版的模型配置不会带过来。

| 欢迎页 | 选择安装位置 |
| --- | --- |
| ![安装向导的欢迎页](../docs/images/installer-welcome.png) | ![选择安装位置](../docs/images/installer-directory.png) |

关闭窗口时，应用会先等所有笔记保存完成再退出。保存失败或版本冲突时会弹出提示，可以重试、返回继续编辑，或放弃未保存的内容后退出。

窗口没有系统标题栏和菜单栏。顶部是一条横贯窗口的标题栏：左侧是应用图标和名称，右侧是系统的窗口按钮，下面一条分隔线，按住它可以拖动窗口。数据位置、备份、导入和版本信息在「设置 → 桌面版」里。

### 关于安装位置

- 再次运行安装包时，向导默认填的是上次的安装位置。
- 覆盖安装和卸载只删除安装包自己放进去的文件，同一个文件夹里的其他文件会保留。即便如此，仍建议把笔记库放在安装目录之外，应用也不允许把笔记库搬进安装目录。
- 安装和卸载时，安装程序会结束所有从安装目录里运行的程序。不要把 MNotes 装进放着其他软件的文件夹。
- 用命令行静默安装到指定位置：`MNotes-Setup-<版本>-win-x64.exe /S /D=D:\MNotes\app`（`/D=` 必须是最后一个参数，路径不加引号）。

### 免安装压缩包

构建同时生成压缩包 `MNotes-win32-x64-<版本>.zip`，适合不想运行安装程序的场合：

1. 解压到目标位置，运行里面的 `MNotes.exe`。需要快捷方式时，右键它选「发送到 → 桌面快捷方式」。
2. 升级时先退出 MNotes，把这个目录里的旧文件删掉，再解压新版本。笔记库不在这个目录里，不受影响。
3. 不再使用时删除这个目录和快捷方式即可。

安装包和压缩包使用同一个笔记库位置（见下一节），功能没有区别。不要同时保留两份程序。

## 数据存在哪

| 内容 | Windows | macOS |
| --- | --- | --- |
| 笔记库 | `%APPDATA%\MNotes\data\notes.sqlite` | `~/Library/Application Support/MNotes/data/notes.sqlite` |
| 自动和手动备份 | `%APPDATA%\MNotes\backups\` | `~/Library/Application Support/MNotes/backups/` |
| 后台服务日志 | `%APPDATA%\MNotes\logs\server.log` | `~/Library/Application Support/MNotes/logs/server.log` |

上表是默认位置。「设置 → 桌面版 → 打开文件夹」可以直接打开当前的数据位置（macOS 上也在菜单栏的「文件」里）。数据目录不可用时应用会报错并停止启动，不会改用其他位置的笔记库。

### 把笔记库搬到别的文件夹

1. 打开「设置 → 桌面版」，在「数据位置」一行点「更改位置…」，选一个空文件夹，例如 `D:\MNotes\library`。不能选安装目录里面的文件夹，也不能选当前数据文件夹里面的文件夹。
2. 确认后应用退出。再次打开时，在启动的最开始完成搬移：把 `data`、`backups`、`logs` 和 `desktop-state.json` 复制到新位置，核对新旧两份笔记库的笔记、文件夹和正文摘要一致，然后才删除原位置的内容。
3. 任何一步失败，笔记库都留在原位置，应用会说明原因。

搬走以后，默认目录（`%APPDATA%\MNotes`）里只剩一个很小的 `data-location.json`，记录笔记库的新位置。不要删除它：删掉后应用会在默认位置新建一个空白库，原来的笔记库仍完好地留在新位置，把这个文件按 `{"dir":"D:\\MNotes\\library"}` 的格式写回去即可恢复。浏览器内核的缓存不搬，会在新位置重新生成。

网页版的笔记库仍在项目目录的 `.mnotes/notes.sqlite`（或 `MNOTES_DB_PATH` 指定的位置），桌面版不会打开它。

## 试用旧笔记的副本

真实笔记只通过副本进入桌面版，网页版的原库保持不动。

1. 在项目目录用 SQLite 在线备份生成一份一致的快照。网页版可以保持运行，来源以只读方式打开：

   ```powershell
   $env:MNOTES_SERVER_DIR = (Get-Location).Path
   node desktop\tools\db-tool.cjs snapshot .mnotes\notes.sqlite "$env:USERPROFILE\Desktop\mnotes-snapshot.sqlite"
   ```

   命令输出完整性校验结果（`integrity` 应为 `ok`）以及笔记、回收站、文件夹和用量记录的数量，不输出正文。快照里仍带有网页版的模型密钥，用完请删除。
2. 在桌面版里打开「设置 → 桌面版」，点「导入笔记库快照」右边的「选择文件…」，选中这份快照。
3. 应用会依次：复制一份副本并校验完整性 → 在确认框里列出快照和桌面版现有的笔记数量 → 清除副本里的模型配置和密钥 → 用当前版本在副本上完成结构迁移，并核对笔记正文、回收站、文件夹、排序和用量记录没有变化 → 备份当前桌面库 → 整体替换。
4. 任何一步失败都会停止，桌面库保持原样。导入成功后，原来的桌面库备份在 `backups\notes-before-import-<时间>.sqlite`。

导入是整体替换，不是合并。桌面版已有的模型配置会保留。超过 7 天的回收站笔记在导入后的第一次启动时按正常规则清理。

## 覆盖升级和恢复备份

- **覆盖升级**：先退出 MNotes，再运行新版本的安装包，安装位置保持向导默认填好的上次位置。笔记库不随程序目录变动。新版本第一次启动时，会先把桌面库备份为 `backups\notes-before-v<新版本>-<时间>.sqlite`。如果新版本打不开这份库，应用会把库恢复成升级前的内容并提示，这时重新安装之前的版本即可继续使用。
- **手动备份**：「设置 → 桌面版 → 立即备份」，备份完成后会在资源管理器里选中文件。
- **恢复备份**：「设置 → 桌面版 → 选择文件…」，在默认打开的 `backups` 目录里选一份备份。流程和导入旧库相同，当前的库会先被备份。
- 备份目录最多保留最近 10 份，更早的自动删除。
- **卸载**：在「设置 → 应用」里卸载 MNotes。卸载只删除程序，笔记库和备份（默认在 `%APPDATA%\MNotes`，或你改到的位置）会保留，重新安装后还在。想彻底清除时手动删除数据位置和 `%APPDATA%\MNotes`。

## 自动更新（尚未启用）

自动更新的代码已经在项目里，但默认关闭，也**还没有做过实机验证**。项目开源并有了发布地址以后再启用：

1. 在 `desktop/update.json` 里填写发布地址。GitHub Releases 写 `{"provider":"github","owner":"<用户或组织>","repo":"<仓库>"}`，自建的静态地址写 `{"provider":"generic","url":"https://…"}`。留空时构建出的安装包不带更新地址，应用里显示「这个版本没有配置更新地址」。
2. 修改根目录 `package.json` 的 `version`，运行 `npm run desktop:make`。
3. 把 `desktop\out\make\nsis` 里的 `MNotes-Setup-<版本>-win-x64.exe`、同名的 `.blockmap` 和 `latest.yml` 上传到这个版本的 Release（或静态地址）。
4. 已安装的旧版本启动 10 秒后以及之后每 6 小时检查一次，后台下载，下载好后提示重启；选择稍后时在下次退出时安装。

只有用 Windows 安装包安装的版本会自动更新。免安装压缩包和 macOS 不支持。启用前需要走一遍「旧版本发现 → 下载 → 重启安装 → 笔记仍在」的实机验证。

## macOS（尚未实测）

Windows 上不能生成 `.dmg`，需要在 Apple 芯片 Mac 上按下面的步骤构建。以下内容来自构建配置，还没有在真机上验证。

- 本地构建出的 `.dmg` 没有 Apple 开发者签名和公证。在构建它的同一台 Mac 上可以直接打开。拷到另一台 Mac 后，首次打开需要在访达里右键「打开」，或在「系统设置 → 隐私与安全性」里放行。
- 将来正式签名并公证、从网站下载的安装体验是另一回事，需要 Apple 开发者账号，届时单独验收。
- 关闭窗口后应用和后台服务继续运行，点 Dock 图标重新打开窗口。`⌘Q` 会等保存完成后退出并结束后台服务。
- 窗口同样隐藏了系统标题栏，红绿灯按钮叠在左上角，标题栏里的图标和名称居中。系统菜单栏保留，「文件」菜单里有备份和导入。
- Mac 图标 `desktop/assets/icon.icns` 由 `desktop/scripts/make-assets.mjs` 生成，还没有在真机上看过效果。

## 构建

需要 Node.js 22.13 或更高的 22.x 版本。安装包里随附的 Node.js 与构建时使用的版本完全相同（当前为 22.23.2），这样 `better-sqlite3` 原生模块的 ABI 才一致。目标平台的安装包只能在该平台上构建。

```powershell
npm ci                    # 网页版依赖（含当前平台的 better-sqlite3）
npm ci --prefix desktop   # Electron 45.5.0、Electron Forge 8.0.1 和 electron-builder 26.18.0，单独装在 desktop/node_modules
npm run desktop:make      # 构建并生成当前平台的安装包
```

- Windows 输出：安装包 `desktop\out\make\nsis\MNotes-Setup-<版本>-win-x64.exe`，免安装压缩包 `desktop\out\make\zip\win32\x64\MNotes-win32-x64-<版本>.zip`
- macOS 输出：`desktop/out/make/dmg/arm64/MNotes-<版本>-mac-arm64.dmg`（需要 Xcode 命令行工具）
- 版本号取自项目根目录 `package.json` 的 `version`。`npm run desktop:make -- --app-version 0.1.1` 可以临时指定，用来做覆盖升级测试。

其他命令：

| 命令 | 作用 |
| --- | --- |
| `npm run desktop:stage` | 只构建并整理暂存目录 `desktop/.stage`，不生成安装包 |
| `npm run desktop:start` | 用暂存目录直接启动桌面版，调试用 |
| `npm run desktop:test` | 桌面版验收测试。默认测暂存目录，设置 `MNOTES_DESKTOP_EXE` 可改测已安装的 `MNotes.exe` |
| `node desktop/scripts/install-check.mjs write\|verify <MNotes.exe>` | 在已安装的应用和真实桌面库上走一遍「断网写笔记 → 立即关窗 → 重开 → 导出 PDF」 |

构建过程：

1. Next.js 以 standalone 方式构建到独立目录 `.next-desktop`，不覆盖网页版使用的 `.next`。构建期间数据库路径指向临时目录。
2. standalone 输出、静态资源、桌面工具和随包 Node.js 整理到 `desktop/.stage`。链接会展开成真实文件，`.env` 文件不会带入。
3. 从 nodejs.org 下载对应平台的 Node.js（不通时自动改用 npmmirror，也可以用 `MNOTES_NODE_MIRROR` 指定镜像），并用 nodejs.org 发布的 SHA-256 校验。
4. 用随包的 Node.js 实际加载 `better-sqlite3` 并启动一次服务，确认架构、ABI 和令牌校验正常。
5. Electron Forge 只打包暂存目录，并检查打包内容里没有 `.env`、数据库、日志、测试产物和链接。Windows 的压缩包和 macOS 的 `.dmg` 由 Forge 生成。
6. Windows 安装包由 electron-builder 用同一份程序目录生成（NSIS），不重新打包。安装向导的欢迎页、只为当前用户安装、字体和「只删除自己的文件」这几项，由构建脚本生成的 `desktop/.stage/installer.nsh` 提供。

下载 Electron 较慢时可以设置 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`。第一次生成安装包会下载 NSIS 组件到 `desktop/.cache/electron-builder`，较慢时可以设置 `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`。

图标和安装向导里的图片在 `desktop/assets`，由 `node desktop/scripts/make-assets.mjs` 生成，图形改动后重新运行一次。

## 目录说明

| 路径 | 内容 |
| --- | --- |
| `desktop/app/main.cjs` | 主进程：后台服务、窗口、关窗前保存、PDF、数据位置、备份和导入 |
| `desktop/app/preload.cjs` | 沙箱内的预加载脚本，只暴露关窗前保存、PDF 生成、备份导入、数据位置和版本信息的入口 |
| `desktop/app/lib/server.cjs` | 启动随包 Node.js 运行 standalone `server.js`，选择端口并做就绪检查 |
| `desktop/app/lib/library.cjs` | 备份、恢复、导入校验 |
| `desktop/app/lib/data-location.cjs` | 笔记库的位置记录和启动时的搬移 |
| `desktop/app/lib/updater.cjs` | 自动更新（尚未启用） |
| `desktop/tools/server-guard.cjs` | 预加载到服务进程：校验会话令牌，启动器退出时结束服务 |
| `desktop/tools/db-tool.cjs` | 由随包 Node.js 运行的笔记库工具：在线备份、完整性和数量校验 |
| `desktop/forge.config.cjs` | Electron Forge 打包配置 |
| `desktop/scripts/build.mjs` | 构建脚本，包括 Windows 安装包的配置 |
| `desktop/scripts/make-assets.mjs` | 生成图标和安装向导图片 |
| `desktop/assets/` | 图标和安装向导图片 |
| `desktop/update.json` | 自动更新的发布地址，留空表示不启用 |
| `desktop/tests/desktop.spec.ts` | 桌面版验收测试 |

## 已知限制

- 导出 Word 时公式不会保留。PDF 和 Markdown 会保留。
- 安装包没有代码签名。
- 自动更新没有启用，也没有实机验证。升级需要手动运行新版本的安装包。
- 安装向导的默认位置在 C 盘的用户目录下，需要装到其他盘时要在向导里手动选择。
