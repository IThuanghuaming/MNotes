"use strict";
// 桌面笔记库的备份、导入校验和替换。数据库操作交给随包 Node.js 运行的 db-tool，
// Electron 主进程自身不加载 better-sqlite3。
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const keptBackups = 10;

function runTool(paths, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(paths.node, [path.join(paths.tools, "db-tool.cjs"), ...args], {
      env: { ...process.env, MNOTES_SERVER_DIR: paths.serverDir },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let output = "";
    let problem = "";
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { problem += chunk; });
    child.once("error", reject);
    child.once("close", code => {
      if (code !== 0) return reject(new Error(problem.trim() || `笔记库工具异常退出（${code}）。`));
      try {
        resolve(JSON.parse(output));
      } catch {
        reject(new Error("笔记库工具返回了无法识别的结果。"));
      }
    });
  });
}

const inspect = (paths, file) => runTool(paths, ["inspect", file]);
// 同步版本，供启动早期（Electron 就绪之前）核对搬移后的笔记库。
function inspectSync(paths, file) {
  const result = spawnSync(paths.node, [path.join(paths.tools, "db-tool.cjs"), "inspect", file], {
    env: { ...process.env, MNOTES_SERVER_DIR: paths.serverDir },
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status !== 0) throw new Error((result.stderr || "").trim() || "无法检查笔记库。");
  return JSON.parse(result.stdout);
}
const snapshot = (paths, source, target) => runTool(paths, ["snapshot", source, target]);
const stripModels = (paths, file) => runTool(paths, ["strip-models", file]);
const carryModels = (paths, target, desktop) => runTool(paths, ["carry-models", target, desktop]);

// 备份文件名里的时间用本机时间，方便对照。
function stamp() {
  const now = new Date();
  const pad = value => String(value).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

// 用在线备份生成一致的副本，校验通过后才算备份成功。
async function backup(paths, label) {
  fs.mkdirSync(paths.backups, { recursive: true });
  const target = path.join(paths.backups, `notes-${label}-${stamp()}.sqlite`);
  const result = await snapshot(paths, paths.db, target);
  if (result.integrity !== "ok") {
    fs.rmSync(target, { force: true });
    throw new Error("备份没有通过完整性校验。");
  }
  const old = fs.readdirSync(paths.backups).filter(name => /^notes-.*\.sqlite$/.test(name))
    .map(name => ({ name, time: fs.statSync(path.join(paths.backups, name)).mtimeMs }))
    .sort((a, b) => b.time - a.time).slice(keptBackups);
  for (const { name } of old) fs.rmSync(path.join(paths.backups, name), { force: true });
  return target;
}

// 调用前必须已经停止后台服务。
function replaceDatabase(paths, file) {
  for (const suffix of ["-journal", "-wal", "-shm"]) fs.rmSync(paths.db + suffix, { force: true });
  fs.renameSync(file, paths.db);
}

// 把出问题的库留作排查，再把备份放回原位。调用前必须已经停止后台服务。
function restore(paths, backupFile) {
  if (fs.existsSync(paths.db)) {
    fs.renameSync(paths.db, path.join(paths.backups, `notes-failed-${stamp()}.sqlite`));
  }
  const pending = paths.db + ".restore";
  fs.copyFileSync(backupFile, pending);
  replaceDatabase(paths, pending);
}

// 迁移前后必须一致的内容：笔记正文、回收站、文件夹、排序、活动统计和用量记录。
// 旧版本还没有的表和列由迁移补齐，只比较迁移前已经存在的部分。
function migrationProblems(before, after) {
  const problems = [];
  const same = (label, a, b) => { if (a !== b) problems.push(label); };
  if (after.integrity !== "ok") problems.push("完整性校验");
  same("笔记数量", before.notes.total, after.notes?.total);
  same("回收站数量", before.notes.trashed, after.notes?.trashed);
  same("笔记正文", before.digest.content, after.digest.content);
  const optional = [["chat", "AI 对话"], ["folders", "文件夹"], ["aiUsage", "用量记录"], ["trash", "回收站记录"], ["placement", "文件夹归属和排序"]];
  for (const [key, label] of optional) {
    if (before.digest[key]) same(label, before.digest[key], after.digest[key]);
  }
  if (before.columns.includes("created_at") && before.digest.activity) {
    same("活动统计", before.digest.activity, after.digest.activity);
  }
  return problems;
}

module.exports = { inspect, inspectSync, snapshot, stripModels, carryModels, backup, replaceDatabase, restore, migrationProblems };
