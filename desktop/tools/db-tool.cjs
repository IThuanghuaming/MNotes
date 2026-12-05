"use strict";
// 桌面版的笔记库工具，由随包 Node.js 运行，使用服务目录里的 better-sqlite3。
// 输出只包含数量和校验值，不输出笔记正文或密钥。
const { createHash } = require("node:crypto");
const path = require("node:path");

const Database = require(path.join(process.env.MNOTES_SERVER_DIR, "node_modules", "better-sqlite3"));

function columnsOf(db, table) {
  return new Set(db.pragma(`table_info(${table})`).map(column => column.name));
}

function digest(db, sql) {
  const hash = createHash("sha256");
  for (const row of db.prepare(sql).raw().iterate()) {
    for (const value of row) hash.update(value === null ? "\u0000null" : String(value)).update("\u0000");
  }
  return hash.digest("hex");
}

function inspect(file) {
  const db = new Database(file, { readonly: true, fileMustExist: true, timeout: 5000 });
  try {
    const integrity = db.pragma("integrity_check").map(row => Object.values(row)[0]).join("; ");
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").pluck().all();
    const count = table => (tables.includes(table) ? db.prepare(`SELECT count(*) FROM ${table}`).pluck().get() : 0);
    const result = { integrity, tables, notes: null, folders: count("folders"), activity: count("activity"),
      aiUsage: count("ai_usage"), aiModels: count("ai_models"), columns: [], digest: {} };
    if (tables.includes("notes")) {
      const columns = columnsOf(db, "notes");
      result.columns = [...columns];
      const total = count("notes");
      const trashed = columns.has("deleted_at")
        ? db.prepare("SELECT count(*) FROM notes WHERE deleted_at IS NOT NULL").pluck().get() : 0;
      result.notes = { total, active: total - trashed, trashed };
      result.digest.content = digest(db, "SELECT id, title, content FROM notes ORDER BY id");
      if (columns.has("deleted_at")) {
        result.digest.trash = digest(db, "SELECT id, deleted_at FROM notes WHERE deleted_at IS NOT NULL ORDER BY id");
      }
      if (columns.has("folder_id") && columns.has("sort_position")) {
        result.digest.placement = digest(db, "SELECT id, folder_id, sort_position FROM notes ORDER BY id");
      }
    }
    if (tables.includes("folders")) result.digest.folders = digest(db, "SELECT id, name FROM folders ORDER BY id");
    if (tables.includes("activity")) {
      result.digest.activity = digest(db, "SELECT day, note_id, created, edits FROM activity ORDER BY day, note_id");
    }
    if (tables.includes("chat_turns")) {
      result.digest.chat = digest(db, "SELECT seq, note_id, turn_id, payload FROM chat_turns ORDER BY seq");
    }
    if (tables.includes("ai_usage")) result.digest.aiUsage = digest(db, "SELECT id FROM ai_usage ORDER BY id");
    return result;
  } finally {
    db.close();
  }
}

// SQLite 在线备份：来源即使正被其他进程读写，也能得到一致的副本。来源以只读方式打开。
async function snapshot(source, target) {
  const db = new Database(source, { readonly: true, fileMustExist: true, timeout: 5000 });
  try {
    await db.backup(target);
  } finally {
    db.close();
  }
  return inspect(target);
}

// 模型配置和密钥不随快照进入桌面库。VACUUM 用来清掉已删除记录在空闲页里的残留。
function stripModels(file) {
  const db = new Database(file, { fileMustExist: true, timeout: 5000 });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all();
    if (tables.includes("ai_models")) db.exec("DELETE FROM ai_models");
    if (tables.includes("settings")) db.prepare("DELETE FROM settings WHERE key = ?").run("activeModel");
    db.exec("VACUUM");
  } finally {
    db.close();
  }
  return { ok: true };
}

// 把桌面库现有的模型配置带到已迁移的导入副本里，导入旧笔记后不用重新填写。
function carryModels(target, desktop) {
  const db = new Database(target, { fileMustExist: true, timeout: 5000 });
  try {
    db.prepare("ATTACH DATABASE ? AS desktop").run(desktop);
    const has = name => db.prepare("SELECT 1 FROM desktop.sqlite_master WHERE type = 'table' AND name = ?").get(name);
    let models = 0;
    db.transaction(() => {
      if (has("ai_models")) {
        const targetColumns = columnsOf(db, "ai_models");
        const shared = db.pragma("desktop.table_info(ai_models)").map(column => column.name)
          .filter(name => targetColumns.has(name)).join(", ");
        models = db.prepare(`INSERT INTO ai_models (${shared}) SELECT ${shared} FROM desktop.ai_models`).run().changes;
      }
      if (has("settings")) {
        db.prepare("INSERT OR REPLACE INTO settings (key, value) SELECT key, value FROM desktop.settings WHERE key = ?")
          .run("activeModel");
      }
    })();
    db.exec("DETACH DATABASE desktop");
    return { ok: true, models };
  } finally {
    db.close();
  }
}

async function main() {
  const [command, first, second] = process.argv.slice(2);
  if (command === "inspect") return inspect(first);
  if (command === "snapshot") return snapshot(first, second);
  if (command === "strip-models") return stripModels(first);
  if (command === "carry-models") return carryModels(first, second);
  throw new Error("unknown command");
}

main().then(
  result => process.stdout.write(JSON.stringify(result)),
  error => {
    process.stderr.write(String(error && error.message ? error.message : error));
    process.exitCode = 1;
  },
);
