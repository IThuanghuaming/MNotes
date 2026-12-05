# MNotes

MNotes 是一个在本机运行的中文学习笔记应用。你在富文本编辑器里写笔记，遇到问题时向侧栏的 AI 助手提问，再把有用的回复留在笔记里。笔记、模型配置和用量记录都保存在本机的 SQLite 文件中。

Windows 桌面版自带运行环境，下载安装后就能开始写。也可以从源码启动网页版，在浏览器里使用。

**[下载 Windows 安装包](https://github.com/IThuanghuaming/MNotes/releases/download/v0.1.3/MNotes-Setup-0.1.3-win-x64.exe)** · [免安装版](https://github.com/IThuanghuaming/MNotes/releases/download/v0.1.3/MNotes-win32-x64-0.1.3.zip) · [版本记录与校验文件](https://github.com/IThuanghuaming/MNotes/releases)

![MNotes 编辑器与 AI 助手](docs/images/assistant.png)

## 目录

- [功能](#功能)
- [截图](#截图)
- [使用场景](#使用场景)
- [从源码运行网页版](#从源码运行网页版)
- [桌面版](#桌面版)
- [配置 AI 助手](#配置-ai-助手)
- [使用 AI 助手](#使用-ai-助手)
- [技术栈](#技术栈)
- [架构](#架构)
- [项目结构](#项目结构)
- [数据与隐私](#数据与隐私)
- [维护公开感谢名单](#维护公开感谢名单)
- [开发与测试](#开发与测试)
- [已知限制](#已知限制)
- [致谢](#致谢)
- [许可证](#许可证)

## 功能

**写作**

- 富文本编辑：H1–H6 标题、列表、引用、代码块（带语法高亮）、表格、链接、图片和 LaTeX 公式。输入 `#`、`$$` 等 Markdown 写法会自动转换。
- AI 助手输入框支持鼠标右键剪切、复制、粘贴和全选，回复区可复制选中文字或整条回复。
- 每篇笔记的 AI 对话保存在本机笔记库，退出再打开后可继续查看，也可加载更早记录。
- 笔记正文的右键菜单提供剪贴板、加粗、斜体、调色、高亮、列表和表格等操作。
- 正文自动保存，带版本冲突保护：另一个窗口保存了更新的版本时不会被覆盖。
- 标题目录侧栏，可跳转、折叠。笔记列表、目录和 AI 助手三栏的宽度都可以拖动调整。
- 深色和浅色主题，默认跟随系统。

**AI 助手**

- 侧栏对话，回复是可编辑的 Markdown。默认由你决定是否插入正文，插入后可以撤销。也可以开启「自动写入」。
- 选中正文后可以追问、润色或翻译，结果确认后才替换原文。
- 可以粘贴图片和网址、添加附件。公开网页会先在本机提取正文再发给模型。
- 支持 OpenAI 兼容接口（包括 Ollama 和各类网关）、OpenAI Responses、Gemini 原生和 Claude Messages。

**整理、导入和导出**

- 文件夹分类，拖动笔记归档和排序。删除的笔记进回收站，保留 7 天。
- 单个或批量导入 Markdown、PDF、Word（`.docx`/`.doc`）和 Excel（`.xlsx`/`.xls`/`.csv`），表格会变成可编辑的表格。
- 导出为 Markdown、Word 或 PDF。PDF 保留代码块、表格和公式。

**看板**

- 笔记数量、编辑次数、字数和文件夹分布的趋势。
- 每次 AI 调用的状态、Token 用量和按费率估算的金额。

## 截图

| 深色模式 | 看板 |
| --- | --- |
| ![深色模式下的编辑器](docs/images/editor-dark.png) | ![看板](docs/images/dashboard.png) |

| 模型配置 | 导出的 PDF |
| --- | --- |
| ![模型配置](docs/images/settings-models.png) | ![导出的 PDF 第一页](docs/images/export-pdf.png) |

| 桌面版窗口 | 桌面版设置 |
| --- | --- |
| ![桌面版窗口](docs/images/desktop-window.png) | ![桌面版设置：数据位置、备份和版本](docs/images/settings-data.png) |

| 安装向导 | 选择安装位置 |
| --- | --- |
| ![安装向导的欢迎页](docs/images/installer-welcome.png) | ![选择安装位置](docs/images/installer-directory.png) |

截图里的笔记是演示数据，AI 回复来自项目自带的本机测试模型服务，数据位置是示例路径。

## 使用场景

- **边读边记边问**：读教程或文档时把理解写下来，卡住的地方选中一段直接问 AI，把讲清楚的那几句插回笔记。
- **算法和编程笔记**：代码块、公式和表格放在同一篇里，目录侧栏方便在长笔记里跳转。
- **整理已有资料**：把零散的 Markdown、PDF、Word 和 Excel 批量导入，统一放进文件夹，再导出成需要的格式。
- **只想留在本机**：不需要账号，断网也能写、搜索和导出。只有主动使用 AI 助手时，相关内容才会发给你配置的模型服务。

## 从源码运行网页版

需要 Git 和 Node.js 22.12+。建议使用 Node.js 22.x。

```powershell
git clone https://github.com/IThuanghuaming/MNotes.git
cd MNotes
npm ci
npm run build
npm start
```

打开 <http://127.0.0.1:3000>。服务默认只监听本机，笔记保存在项目目录的 `.mnotes/notes.sqlite`。

- 3000 端口被占用时：`npm start -- --port 3001`
- 开发模式（改代码后自动刷新）：`npm run dev`
- 把笔记库放到别处：设置环境变量 `MNOTES_DB_PATH` 为数据库文件的路径

## 桌面版

### 下载和安装

| 平台 | 下载 | 验证状态 |
| --- | --- | --- |
| Windows x64 | [安装包 EXE](https://github.com/IThuanghuaming/MNotes/releases/download/v0.1.3/MNotes-Setup-0.1.3-win-x64.exe) · [免安装 ZIP](https://github.com/IThuanghuaming/MNotes/releases/download/v0.1.3/MNotes-win32-x64-0.1.3.zip) | 已在 Windows 11 x64 上测试 |
| macOS arm64 | 构建步骤见 [桌面版说明](desktop/README.md#构建) | 暂无公开安装包，尚未在真机验证 |

1. 打开 Windows 安装包，点「下一步」，选择专用的安装文件夹。默认位置是 `%LOCALAPPDATA%\Programs\MNotes`。
2. 安装后从桌面或开始菜单打开 MNotes。免安装版解压后运行 `MNotes.exe`。两种方式都自带 Node.js。
3. 创建一篇笔记，输入标题和正文。正文会自动保存。要使用 AI 助手，再进入「设置 → 模型配置」添加你自己的模型。
4. 升级时先退出 MNotes，运行新版本安装包并使用原来的安装位置。备份和恢复入口在「设置 → 关于」。

v0.1.3 的 Windows 安装包未签名，SmartScreen 可能显示提示。可以先下载 [SHA256SUMS.txt](https://github.com/IThuanghuaming/MNotes/releases/download/v0.1.3/SHA256SUMS.txt)，再用 PowerShell 检查文件哈希是否一致。

```powershell
Get-FileHash .\MNotes-Setup-0.1.3-win-x64.exe -Algorithm SHA256
```

### 数据与构建

桌面版拥有独立的笔记库。Windows 默认位置是 `%APPDATA%\MNotes\data\notes.sqlite`。在「设置 → 关于」可以查看或更改位置、备份、导入和恢复。卸载程序后，笔记库和备份会保留。

```powershell
npm ci
npm ci --prefix desktop
npm run desktop:make
```

桌面打包请使用 Node.js 22.13+ 的 22.x 版本。完整步骤见 [桌面版说明](desktop/README.md)，运行结果与平台覆盖范围见 [桌面版验收记录](desktop/ACCEPTANCE.md)。


## 配置 AI 助手

点侧边栏底部的齿轮进入「设置 → 模型配置」。填写接口地址、API Key 和模型 ID，或通过「获取模型列表」选择模型。保存前后都可测试连接。保存后点「设为当前」以启用。

- 支持 OpenAI 兼容接口，以及 OpenAI Responses、Gemini 原生和 Claude Messages 官方直连。兼容网关的 Responses 接口请填写含 `/responses` 的地址。
- 本机已有 Ollama 时，接口地址填 `http://127.0.0.1:11434/v1`，密钥填 `ollama`，模型 ID 填已下载的模型。
- 模型配置和密钥保存在本机的笔记库里，页面和接口只返回密钥的末四位。

## 使用 AI 助手

- 默认手动插入整条回复或选中文字。切换到「自动写入」后，成功完成的回复追加到发起笔记的末尾，并沿用正文的自动保存和撤销。
- 在正文选中文字后通过「问 AI」自由提问、润色或翻译。润色和翻译完成后可复制结果，也可在原选区有效时确认替换。切换笔记后可回到原笔记的对话查看结果。
- 同一标签页内切换页面，助手会继续生成，并按笔记保留会话、草稿和待发送附件。在其他页面完成的自动写入会在返回原笔记时追加，仍可撤销。
- 输入框支持粘贴图片和网址，回形针按钮可添加附件。每条最多 4 个附件，单个最多 5 MiB，合计最多 10 MiB。MNotes 会尝试直接读取公开网页并将提取的正文发给当前模型。读取失败时，支持网页工具的模型接口可继续尝试读取。回复区显示读取状态和来源，附件类型取决于所用接口。
- 支持原生文件输入的 Responses 接口可接收 Markdown、文本、CSV、JSON、Word、Excel 和 PowerPoint 原始文件。使用兼容网关时，文件格式取决于该网关和模型的实际能力。
- 通过 Chat Completions 等接口发送上述文档时，MNotes 会在本机提取文字或表格，再随问题发送给当前模型。长文档会注明实际发送范围。Word 和 PowerPoint 的图片以及 Excel 图表不包含在提取结果中。
- 看板显示每次推理调用的状态和服务端用量，连接测试也计入。优先使用适用的网关费率，网关未配置费率时可按返回模型、档位和调用时间匹配已核实的官方费率。Gemini 直连需要在模型配置中选择实际计费档位。

## 技术栈

| 部分 | 使用的技术 |
| --- | --- |
| 页面和接口 | Next.js 16（App Router，webpack 构建）、React 19、TypeScript |
| 编辑器 | Tiptap 3（ProseMirror）、KaTeX 公式、lowlight 代码高亮 |
| 样式 | 手写 CSS 和设计变量，Tailwind CSS 4 只用基础层；图标来自 lucide-react |
| 数据 | SQLite，通过 better-sqlite3 和 Drizzle ORM 访问 |
| 导入 | markdown-it、unpdf（PDF）、mammoth 和 word-extractor（Word）、xlsx（Excel）、jsdom（网页正文） |
| 导出 | docx（Word）、fflate（打包图片）、Chromium 打印（PDF） |
| 桌面版 | Electron 45、Electron Forge 8、electron-builder 26（NSIS 安装包）、随包 Node.js 22 运行 Next.js standalone 服务 |
| 测试 | Playwright（网页版 51 个端到端用例，桌面版 12 个验收用例） |

## 架构

```mermaid
flowchart LR
    Browser["浏览器（网页版）"] --> Pages
    Window["Electron 窗口（桌面版）"] --> Pages
    subgraph Server["本机 Next.js 服务"]
        Pages["页面和 Tiptap 编辑器"] --> Api["API 路由"]
    end
    Api --> Db[("SQLite 笔记库")]
    Api -. "使用 AI 助手时" .-> Model["你配置的模型服务"]
    Main["Electron 主进程"] -. "启动、关闭、会话令牌" .-> Server
```

- 网页版和桌面版运行的是同一个 Next.js 服务，区别只在谁来启动它、笔记库放在哪。
- 桌面版的主进程用随包的 Node.js 启动服务，每次启动生成一个会话令牌，服务拒绝不带令牌的请求。页面运行在沙箱里，只能通过一个很小的桥接调用关窗前保存、PDF 生成、备份导入和数据位置更改。
- 笔记正文以 Tiptap 的 JSON 文档保存，保存时带版本号，用来发现并拒绝过期的写入。

## 项目结构

```text
app/            页面和 API 路由（笔记、文件夹、导入导出、模型配置、AI 助手、统计）
components/     工作区、编辑器、AI 助手、看板、设置等界面组件
lib/            数据库访问、导入导出、模型接口适配、用量和费率计算
tests/          网页版端到端测试和本机测试模型服务
desktop/        桌面版：Electron 主进程、预加载脚本、构建脚本、验收测试和说明
docs/images/    README 用到的截图
PRODUCT.md      产品定位和原则
DESIGN.md       界面设计规范
```

## 数据与隐私

- 网页版的笔记库在项目目录的 `.mnotes/notes.sqlite`，桌面版默认在系统的用户数据目录（Windows 是 `%APPDATA%\MNotes`），可以在设置里改到别的文件夹。没有账号，也没有云同步。
- 服务默认只监听本机。用 `--hostname 0.0.0.0` 开放到局域网后，同一网络里的任何人都能读写你的笔记和模型配置，网页版没有登录保护，请只在可信的网络里这样做。
- 使用 AI 助手时，提示词、选中的正文和附件会发给你配置的模型服务。
- 打开「设置 → 关于」会从 GitHub 读取公开感谢名单，带头像的条目会从对应图片地址加载。点击「检查更新」会查询 GitHub Releases。这些请求只读取公开资源，笔记与模型配置保存在本机。
- API Key 以明文保存在笔记库文件里。请像保管密钥文件一样保管这个文件和它的备份。

## 维护公开感谢名单

作者在 `main` 分支根目录维护 [supporters.json](supporters.json)。网页版和桌面版每次进入「设置 → 关于」都会重新读取这份文件，网络异常时显示上次成功读取的名单。更新文件后即可生效，无需发布应用新版。

- 微信、支付宝收款码随应用打包，点击「支持作者」即可离线查看。
- `supporters` 按最近支持在前排列。作者确认支持记录并征得公开昵称的同意后，为该支持者分配固定、无个人信息的 `id`，填入 `nickname`。`platform` 填最近一次支付的平台（`wechat` 或 `alipay`）。仅在本人同意时填写该平台头像的 HTTPS 地址 `avatarUrl`；再次支持时一并更新平台，并清除未获同意的头像。
- 同一人再次支持时，将已有条目移到首位，沿用原 ID。相同昵称可以属于不同的人。没有公开记录时保留空数组 `[]`。
- 支持完全自愿，所有功能照常可用。选择匿名或不公开署名的支持者，其记录留在作者私下对账资料中。公开文件只收录同意展示的昵称和可选头像，切勿写入支付账号、交易号或联系方式。

## 开发与测试

网页版端到端测试使用生产构建，先执行 `npm run build`。桌面版端到端测试需要先执行 `npm run desktop:stage`。

```powershell
npm run dev          # 开发模式
npm run typecheck    # 类型检查
npm run build        # 生产构建
npm run test:e2e     # 网页版端到端测试，需要本机安装 Chrome
npm run desktop:test # 桌面版验收测试，需要先运行 npm run desktop:stage
```

端到端测试使用临时的 SQLite 文件和 `tests/chat-completions-fixture.mjs` 提供的本机测试模型，不会碰到你的笔记，也不需要真实的密钥。

欢迎提交 [Issue](https://github.com/IThuanghuaming/MNotes/issues) 和 [Pull Request](https://github.com/IThuanghuaming/MNotes/pulls)。提交前请跑通类型检查、构建和相关测试。界面改动请遵循 [DESIGN.md](DESIGN.md)。

## 已知限制

- 目前是单用户的本机应用，没有账号、协作和同步。
- 网页版导出 PDF 需要本机安装 Chrome 或 Edge。桌面版不需要。
- 导出 Word 时公式不会保留。
- 桌面版的安装包没有代码签名。自动更新的代码已经加入，但还没有启用，也没有实机验证，目前升级需要手动运行新版本的安装包。macOS 版本尚未实测。
- 看板筛选相关的两个端到端用例偶发失败，原因还在排查。

## 致谢

- 界面基础组件改编自 [uiverse-io/galaxy](https://github.com/uiverse-io/galaxy)（MIT License）。
- 编辑器基于 [Tiptap](https://tiptap.dev)，公式渲染使用 [KaTeX](https://katex.org)。

## 许可证

MNotes 采用 [MIT 许可证](LICENSE)。改编组件和随附运行时的许可说明见 [第三方许可](THIRD_PARTY_NOTICES.md)。
