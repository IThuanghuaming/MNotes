// MNotes 桌面版构建脚本。
//   node desktop/scripts/build.mjs stage   构建 Next.js standalone 并整理暂存目录 desktop/.stage
//   node desktop/scripts/build.mjs start   用暂存目录直接启动桌面版（开发调试）
//   node desktop/scripts/build.mjs make    stage 后生成当前平台的安装包
// 可选参数：--app-version 0.1.1（覆盖安装测试用的版本号）、--skip-next（复用上一次的 Next.js 构建）、
//           --update-url http://…（临时指定更新地址，测试自动更新用；正式的更新地址写在 desktop/update.json）
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(desktop, "..");
const stage = path.join(desktop, ".stage");
const stageApp = path.join(stage, "app");
const stageResources = path.join(stage, "resources");
const stageServer = path.join(stageResources, "server");
const cache = path.join(desktop, ".cache");
const outDir = path.join(desktop, "out");
const distDir = ".next-desktop";

const args = process.argv.slice(2);
const command = args[0];
const option = name => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const rootPackage = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const version = option("--app-version") || rootPackage.version;

const targets = { win32: "x64", darwin: "arm64" };
const platform = process.platform;
const arch = targets[platform];

function step(message) {
  console.log(`\n▸ ${message}`);
}

// 抛出错误而不是直接退出，让 finally 里的恢复步骤（例如还原 tsconfig.json）总能执行。
function fail(message) {
  throw new Error(message);
}

function run(file, parameters, options = {}) {
  const result = spawnSync(file, parameters, { stdio: "inherit", ...options });
  if (result.status !== 0) fail(`命令失败：${path.basename(file)} ${parameters.join(" ")}`);
}

function walk(dir, visit) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    visit(full, entry);
    if (entry.isDirectory() && !entry.isSymbolicLink()) walk(full, visit);
  }
}

function checkEnvironment() {
  if (!arch) fail(`不支持在 ${platform} 上构建。Windows x64 安装包在 Windows 上构建，macOS arm64 的 .dmg 在 Apple 芯片 Mac 上构建。`);
  if (process.arch !== arch) fail(`当前 Node.js 是 ${process.arch}，目标是 ${platform}-${arch}。请在目标架构的系统上用对应架构的 Node.js 构建。`);
  if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`版本号 ${version} 不是 x.y.z 形式。`);
  for (const dir of [path.join(root, "node_modules", "next"), path.join(desktop, "node_modules", "electron")]) {
    if (!fs.existsSync(dir)) fail(`缺少依赖：${dir}\n请先在项目根目录运行 npm ci，再运行 npm ci --prefix desktop。`);
  }
}

// Next.js 构建会按 distDir 改写 tsconfig.json 和 next-env.d.ts，构建后恢复原样，保持网页版工作区不变。
function buildNext() {
  step(`构建 Next.js standalone（输出到 ${distDir}，不影响网页版的 .next）`);
  const kept = ["tsconfig.json", "next-env.d.ts"]
    .map(name => path.join(root, name))
    .filter(file => fs.existsSync(file))
    .map(file => [file, fs.readFileSync(file)]);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "mnotes-desktop-build-"));
  try {
    run(process.execPath, [path.join(root, "node_modules", "next", "dist", "bin", "next"), "build", "--webpack"], {
      cwd: root,
      env: {
        ...process.env,
        MNOTES_DESKTOP_BUILD: "1",
        MNOTES_DIST_DIR: distDir,
        // 构建期间即使有代码打开数据库，也只会落在临时目录里。
        MNOTES_DB_PATH: path.join(scratch, "build.sqlite"),
        NEXT_TELEMETRY_DISABLED: "1",
      },
    });
  } finally {
    for (const [file, content] of kept) fs.writeFileSync(file, content);
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function stageServerFiles() {
  step("整理服务文件");
  const standalone = path.join(root, distDir, "standalone");
  if (!fs.existsSync(path.join(standalone, "server.js"))) fail(`没有找到 ${standalone}\\server.js，请先完成 Next.js 构建。`);
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stageResources, { recursive: true });
  // dereference 把符号链接和 Junction 展开成真实文件，安装到别的位置后不再指向开发机。
  fs.cpSync(standalone, stageServer, { recursive: true, dereference: true });
  fs.cpSync(path.join(root, distDir, "static"), path.join(stageServer, distDir, "static"), { recursive: true });
  if (fs.existsSync(path.join(root, "public"))) {
    fs.cpSync(path.join(root, "public"), path.join(stageServer, "public"), { recursive: true });
  }
  // standalone 可能带上项目里的 .env 文件，安装包里不放任何环境配置。
  for (const name of fs.readdirSync(stageServer)) {
    if (name.startsWith(".env")) fs.rmSync(path.join(stageServer, name), { force: true });
  }
  fs.cpSync(path.join(desktop, "tools"), path.join(stageResources, "tools"), { recursive: true });
}

// 连续 30 秒收不到数据就放弃，避免在不通的网络上一直等待。
async function download(url, target) {
  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const chunks = [];
    for await (const chunk of response.body) {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), 30000);
      chunks.push(chunk);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, Buffer.concat(chunks));
  } catch (error) {
    throw new Error(`下载失败：${url}（${controller.signal.aborted ? "30 秒内没有收到数据" : error.message}）`);
  } finally {
    clearTimeout(timer);
  }
}

async function downloadFromAny(urls, target) {
  let lastError;
  for (const url of urls) {
    try {
      console.log(`  下载 ${url}`);
      return await download(url, target);
    } catch (error) {
      lastError = error;
      console.log(`  ${error.message}`);
    }
  }
  throw lastError;
}

// 随包携带与构建用 Node.js 完全相同的版本，保证 better-sqlite3 原生模块的 ABI 一致。
async function stageNode() {
  const nodeVersion = process.version;
  step(`准备随包的 Node.js ${nodeVersion}（${platform}-${arch}）`);
  // 默认先从 nodejs.org 下载，不通时改用 npmmirror。可用 MNOTES_NODE_MIRROR 指定其他镜像。
  // 无论从哪里下载，都要通过 nodejs.org 发布的 SHA-256 校验。
  const official = `https://nodejs.org/dist/${nodeVersion}`;
  const sources = (process.env.MNOTES_NODE_MIRROR
    ? [process.env.MNOTES_NODE_MIRROR.replace(/\/$/, "")]
    : ["https://nodejs.org/dist", "https://npmmirror.com/mirrors/node"]).map(base => `${base}/${nodeVersion}`);
  const item = platform === "win32" ? "win-x64/node.exe" : `node-${nodeVersion}-darwin-arm64.tar.gz`;
  const cached = path.join(cache, "node", nodeVersion, item.replace("/", "-"));
  const sums = path.join(cache, "node", nodeVersion, "SHASUMS256.txt");
  if (!fs.existsSync(sums)) await download(`${official}/SHASUMS256.txt`, sums);
  if (!fs.existsSync(cached)) await downloadFromAny(sources.map(base => `${base}/${item}`), cached);
  const expected = fs.readFileSync(sums, "utf8").split("\n").find(line => line.trim().endsWith("  " + item))?.split(/\s+/)[0];
  const actual = createHash("sha256").update(fs.readFileSync(cached)).digest("hex");
  if (!expected || expected !== actual) {
    fs.rmSync(cached, { force: true });
    fail(`Node.js 运行环境的 SHA-256 校验失败：${item}`);
  }
  const nodeDir = path.join(stageResources, "node");
  fs.mkdirSync(nodeDir, { recursive: true });
  if (platform === "win32") {
    fs.copyFileSync(cached, path.join(nodeDir, "node.exe"));
    const license = path.join(path.dirname(sums), "LICENSE");
    if (!fs.existsSync(license)) await download(`https://raw.githubusercontent.com/nodejs/node/${nodeVersion}/LICENSE`, license);
    fs.copyFileSync(license, path.join(nodeDir, "LICENSE"));
  } else {
    const folder = `node-${nodeVersion}-darwin-arm64`;
    run("tar", ["-xzf", cached, "-C", nodeDir, "--strip-components=2", `${folder}/bin/node`]);
    run("tar", ["-xzf", cached, "-C", nodeDir, "--strip-components=1", `${folder}/LICENSE`]);
    fs.chmodSync(path.join(nodeDir, "node"), 0o755);
  }
  fs.writeFileSync(path.join(nodeDir, "VERSION"), `${nodeVersion} ${platform}-${arch} sha256:${actual}\n`);
  return path.join(nodeDir, platform === "win32" ? "node.exe" : "node");
}

// 自动更新的地址。命令行的 --update-url 优先（测试用），否则读取 desktop/update.json。没有配置时不启用自动更新。
function updateFeed() {
  const url = option("--update-url");
  if (url) return { provider: "generic", url };
  const file = path.join(desktop, "update.json");
  if (!fs.existsSync(file)) return null;
  const feed = JSON.parse(fs.readFileSync(file, "utf8"));
  if (feed.provider === "github" && feed.owner && feed.repo) return { provider: "github", owner: feed.owner, repo: feed.repo };
  if (feed.provider === "generic" && feed.url) return { provider: "generic", url: feed.url };
  return null;
}

// 主进程运行时用到的依赖（electron-updater 和它的依赖）从 desktop/node_modules 复制进暂存目录。
function copyRuntimeDependencies(names) {
  const source = path.join(desktop, "node_modules");
  const seen = new Set();
  const visit = (name, from) => {
    let found = null;
    for (let dir = from; dir.startsWith(desktop); dir = path.dirname(dir)) {
      const candidate = path.join(dir, "node_modules", name);
      if (fs.existsSync(path.join(candidate, "package.json"))) {
        found = candidate;
        break;
      }
    }
    if (!found) fail(`找不到运行时依赖 ${name}，请先运行 npm ci --prefix desktop。`);
    if (seen.has(found)) return;
    seen.add(found);
    fs.cpSync(found, path.join(stageApp, "node_modules", path.relative(source, found)), {
      recursive: true,
      filter: entry => path.basename(entry) !== "node_modules",
    });
    const manifest = JSON.parse(fs.readFileSync(path.join(found, "package.json"), "utf8"));
    for (const dependency of Object.keys(manifest.dependencies ?? {})) visit(dependency, found);
  };
  for (const name of names) visit(name, desktop);
  return seen.size;
}

function stageAppFiles() {
  step("整理桌面主进程文件");
  fs.cpSync(path.join(desktop, "app"), stageApp, { recursive: true });
  for (const name of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) {
    fs.copyFileSync(path.join(root, name), path.join(stageApp, name));
  }
  fs.copyFileSync(path.join(desktop, "forge.config.cjs"), path.join(stageApp, "forge.config.cjs"));
  // Standalone tracing selects executable files, so dependency license files are copied separately.
  const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
  for (const [directory, metadata] of Object.entries(lock.packages)) {
    if (!directory.startsWith("node_modules/") || metadata.dev) continue;
    const source = path.join(root, directory);
    if (!fs.existsSync(source)) continue;
    for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
      if (!entry.isFile() || !/^(licen[cs]es?|notice|copying|copyright)(\..+)?$/i.test(entry.name)) continue;
      const destination = path.join(stageApp, "third-party-licenses", directory.slice("node_modules/".length));
      fs.mkdirSync(destination, { recursive: true });
      fs.copyFileSync(path.join(source, entry.name), path.join(destination, entry.name));
    }
  }
  const iconFile = platform === "darwin" ? "icon.icns" : "icon.ico";
  fs.copyFileSync(path.join(desktop, "assets", iconFile), path.join(stageApp, iconFile));
  const versionOf = name => require(path.join(desktop, "node_modules", name, "package.json")).version;
  fs.writeFileSync(path.join(stageApp, "package.json"), JSON.stringify({
    name: "mnotes-desktop",
    productName: "MNotes",
    version,
    description: "MNotes 桌面试用版",
    author: "MNotes",
    private: true,
    main: "main.cjs",
    config: { forge: "./forge.config.cjs" },
    dependencies: { "electron-updater": versionOf("electron-updater") },
    devDependencies: { electron: versionOf("electron") },
  }, null, 2) + "\n");
  const copied = copyRuntimeDependencies(["electron-updater"]);
  const feed = updateFeed();
  if (feed) {
    const lines = Object.entries({ ...feed, updaterCacheDirName: "mnotes-updater" }).map(([key, value]) => `${key}: ${value}`);
    fs.writeFileSync(path.join(stageResources, "app-update.yml"), lines.join("\n") + "\n");
  }
  console.log(`  运行时依赖 ${copied} 个包；自动更新：${feed ? `${feed.provider} ${feed.url ?? `${feed.owner}/${feed.repo}`}` : "未配置（desktop/update.json 里填写后生效）"}`);
}

// 安装包只应包含运行所需的文件。出现环境配置、数据库、日志、测试产物或链接时直接失败。
function audit(dir) {
  const forbidden = /(^\.env)|(\.(sqlite|sqlite3|db|log)(-journal|-wal|-shm)?$)|(^\.mnotes$)|(^test-results$)|(^playwright-report$)|(^study-assistant)|(^\.git$)/i;
  const problems = [];
  let files = 0;
  let bytes = 0;
  walk(dir, (full, entry) => {
    if (entry.isSymbolicLink()) problems.push(`链接：${full}`);
    else if (forbidden.test(entry.name)) problems.push(`不应打包：${full}`);
    if (entry.isFile()) {
      files++;
      bytes += fs.statSync(full).size;
    }
  });
  if (problems.length) fail(`打包内容检查没有通过：\n${problems.join("\n")}`);
  return { files, megabytes: Math.round(bytes / 1024 / 1024) };
}

// 用随包的 Node.js 实际加载原生模块并启动一次服务，确认运行环境、架构和令牌校验都正常。
async function verifyStage(node) {
  step("检查暂存目录");
  const summary = audit(stage);
  console.log(`  文件 ${summary.files} 个，共 ${summary.megabytes} MB，没有链接、环境配置、数据库或日志`);

  const probe = spawnSync(node, ["-e", `
    const Database = require("./node_modules/better-sqlite3");
    const db = new Database(":memory:");
    db.exec("CREATE TABLE t (v TEXT)");
    console.log([process.version, process.platform, process.arch, process.versions.modules].join(" "));
  `], { cwd: stageServer, encoding: "utf8", env: { PATH: "", SystemRoot: process.env.SystemRoot ?? "" } });
  if (probe.status !== 0) fail(`随包的 Node.js 无法加载 better-sqlite3：\n${probe.stderr}`);
  const expected = [process.version, platform, arch, process.versions.modules].join(" ");
  if (probe.stdout.trim() !== expected) fail(`运行环境不匹配：期望 ${expected}，实际 ${probe.stdout.trim()}`);
  console.log(`  better-sqlite3 可由随包 Node.js 加载：${probe.stdout.trim()}（ABI ${process.versions.modules}）`);

  const { startServer } = require(path.join(stageApp, "lib", "server.cjs"));
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "mnotes-desktop-verify-"));
  try {
    const server = await startServer({
      node,
      serverDir: stageServer,
      guard: path.join(stageResources, "tools", "server-guard.cjs"),
      dbPath: path.join(scratch, "verify.sqlite"),
    });
    try {
      const anonymous = await fetch(server.origin + "/api/notes");
      const trusted = await fetch(server.origin + "/api/notes", { headers: { "x-mnotes-desktop-token": server.token } });
      const page = await fetch(server.origin + "/", { headers: { "x-mnotes-desktop-token": server.token } });
      const asset = /\/_next\/static\/[^"']+\.css/.exec(await page.text())?.[0];
      const css = asset && await fetch(server.origin + asset, { headers: { "x-mnotes-desktop-token": server.token } });
      if (anonymous.status !== 403) fail(`没有令牌的请求应被拒绝，实际返回 ${anonymous.status}`);
      if (!trusted.ok || !page.ok || !css?.ok) fail("暂存的服务没有正常返回接口、页面或静态资源。");
      console.log(`  服务在 ${server.origin} 启动正常：无令牌请求 403，接口、页面和静态资源 200`);
    } finally {
      await server.stop();
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

async function stageAll() {
  checkEnvironment();
  if (!args.includes("--skip-next")) buildNext();
  stageServerFiles();
  const node = await stageNode();
  stageAppFiles();
  await verifyStage(node);
}

// Windows 安装包用 electron-builder 的 NSIS 目标生成：可以选择安装位置，带安装界面，并支持自动更新。
// 它直接使用 Electron Forge 已经打好的程序目录，不重新打包。
async function makeWindowsInstaller(packaged) {
  process.env.ELECTRON_BUILDER_CACHE ??= path.join(cache, "electron-builder");
  const builder = require("electron-builder");
  const assets = path.join(desktop, "assets");
  const feed = updateFeed();
  const output = path.join(outDir, "make", "nsis");
  // 卸载和升级时只删除安装包自己放进去的文件。默认做法是清空整个安装目录，
  // 如果用户把笔记库或别的文件放在同一个文件夹里（例如装到 D:\MNotes，笔记库在 D:\MNotes\data），会被一起删掉。
  const include = path.join(stage, "installer.nsh");
  const entries = fs.readdirSync(packaged, { withFileTypes: true });
  // 文件开头的 BOM 是给 NSIS 看的：没有它，NSIS 会按系统默认编码读取，中文会变成乱码。
  fs.writeFileSync(include, "\ufeff" + [
    // 按屏幕缩放比例清晰显示，文字用系统的界面字体。
    "ManifestDPIAware true",
    'SetFont "Microsoft YaHei UI" 9',
    // 安装向导从欢迎页开始；笔记库按用户保存，所以只为当前用户安装，不再询问“为谁安装”。
    "!macro customWelcomePage",
    '  !define MUI_WELCOMEPAGE_TITLE "安装 MNotes"',
    '  !define MUI_WELCOMEPAGE_TEXT "MNotes 是保存在这台电脑上的学习笔记本，断网也能写笔记、搜索和导出。$\\r$\\n$\\r$\\n下一步可以选择安装位置。笔记库和程序分开保存，以后升级或卸载都不会删除笔记。$\\r$\\n$\\r$\\n点击「下一步」继续。"',
    "  !insertmacro MUI_PAGE_WELCOME",
    '  !define MUI_DIRECTORYPAGE_TEXT_TOP "MNotes 会安装到下面的文件夹。想装到别的位置（例如 D 盘），点击「浏览」选择文件夹，然后点击「安装」。"',
    "!macroend",
    "!macro customInstallMode",
    '  StrCpy $isForceCurrentInstall "1"',
    "!macroend",
    "!macro customRemoveFiles",
    "  SetOutPath $TEMP",
    ...entries.map(entry => `  ${entry.isDirectory() ? "RMDir /r" : "Delete"} "$INSTDIR\\${entry.name}"`),
    '  Delete "$INSTDIR\\${UNINSTALL_FILENAME}"',
    '  Delete "$INSTDIR\\uninstallerIcon.ico"',
    '  RMDir "$INSTDIR"',
    "!macroend",
    "",
  ].join("\r\n"));
  await builder.build({
    targets: builder.Platform.WINDOWS.createTarget("nsis", builder.Arch.x64),
    projectDir: stageApp,
    prepackaged: packaged,
    publish: "never",
    config: {
      appId: "local.mnotes.desktop",
      productName: "MNotes",
      electronVersion: require(path.join(desktop, "node_modules", "electron", "package.json")).version,
      directories: { output, buildResources: assets },
      win: { icon: path.join(assets, "icon.ico") },
      nsis: {
        oneClick: false,
        allowToChangeInstallationDirectory: true,
        perMachine: false,
        artifactName: "MNotes-Setup-${version}-win-x64.${ext}",
        shortcutName: "MNotes",
        uninstallDisplayName: "MNotes",
        createDesktopShortcut: true,
        createStartMenuShortcut: true,
        runAfterFinish: true,
        deleteAppDataOnUninstall: false,
        installerIcon: path.join(assets, "icon.ico"),
        uninstallerIcon: path.join(assets, "icon.ico"),
        installerSidebar: path.join(assets, "installer-sidebar.bmp"),
        uninstallerSidebar: path.join(assets, "installer-sidebar.bmp"),
        installerHeader: path.join(assets, "installer-header.bmp"),
        installerLanguages: ["zh_CN"],
        include,
      },
      publish: feed ? [feed] : null,
    },
  });
  fs.rmSync(path.join(output, "builder-debug.yml"), { force: true });
  return fs.readdirSync(output).filter(name => /\.(exe|yml|blockmap)$/.test(name)).map(name => path.join(output, name));
}

async function make() {
  step(`生成 ${platform}-${arch} 安装包（版本 ${version}）`);
  // 每次从空目录出包，避免混入上一次的产物。
  fs.rmSync(outDir, { recursive: true, force: true });
  const { api } = await import("@electron-forge/core");
  const results = await api.make({ dir: stageApp, platform, arch, outDir, interactive: false });
  const artifacts = results.flatMap(result => result.artifacts);
  const packaged = path.join(outDir, `MNotes-${platform}-${arch}`);
  const summary = audit(packaged);
  console.log(`\n✓ 打包内容：${summary.files} 个文件，${summary.megabytes} MB，检查通过`);
  if (platform === "win32") artifacts.push(...await makeWindowsInstaller(packaged));
  for (const file of artifacts) console.log(`✓ ${file}`);
}

try {
  if (command === "stage") {
    await stageAll();
    console.log(`\n✓ 暂存目录已就绪：${stage}`);
  } else if (command === "make") {
    await stageAll();
    await make();
  } else if (command === "start") {
    if (!fs.existsSync(path.join(stageApp, "main.cjs"))) fail("还没有暂存目录，请先运行 npm run desktop:stage。");
    const electron = require(path.join(desktop, "node_modules", "electron"));
    spawn(electron, [stageApp], { stdio: "inherit" }).on("exit", code => process.exit(code ?? 0));
  } else {
    fail("用法：node desktop/scripts/build.mjs <stage|start|make> [--app-version x.y.z] [--skip-next]");
  }
} catch (error) {
  console.error(`\n✗ ${error.message}`);
  process.exit(1);
}
