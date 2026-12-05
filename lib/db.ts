import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import Database from "better-sqlite3";
import { and, asc, desc, eq, gte, isNull, lt, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { integer, primaryKey, real, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { JSONContent } from "@tiptap/core";
import { countWords, noteText, type NoteContent, type Stats } from "./note";
import type { ModelBilling } from "./models";
import { estimateLegacyGatewayUsage, type PriceKind, type PriceSnapshot, type UsageStatus } from "./ai-usage";

const notes = sqliteTable("notes", {
  id: text("id").primaryKey().notNull(),
  title: text("title").notNull(),
  content: text("content", { mode: "json" }).$type<JSONContent>().notNull(),
  updatedAt: integer("updated_at").notNull(),
  version: integer("version").notNull(),
  createdAt: integer("created_at").notNull(),
  folderId: text("folder_id"),
  sortPosition: integer("sort_position").notNull().default(0),
  deletedAt: integer("deleted_at"),
});
const activeNote = isNull(notes.deletedAt);
const trashRetention = 7 * 24 * 60 * 60 * 1000;

const folders = sqliteTable("folders", {
  id: text("id").primaryKey().notNull(),
  name: text("name").notNull(),
  createdAt: integer("created_at").notNull(),
});

const aiUsage = sqliteTable("ai_usage", {
  id: text("id").primaryKey().notNull(),
  at: integer("started_at").notNull(),
  provider: text("provider").notNull(),
  model: text("model").notNull(),
  requestedModel: text("requested_model").notNull(),
  tier: text("tier"),
  status: text("status").$type<UsageStatus>().notNull(),
  input: integer("input_tokens"),
  output: integer("output_tokens"),
  total: integer("total_tokens"),
  amount: real("amount"),
  price: text("price", { mode: "json" }).$type<PriceSnapshot>(),
  usage: text("usage", { mode: "json" }).$type<Record<string, unknown>>(),
  pricingChecked: integer("pricing_checked").notNull().default(0),
});

// 按天汇总每篇笔记的新建和保存次数，供看板展示趋势。
const activity = sqliteTable("activity", {
  day: text("day").notNull(),
  noteId: text("note_id").notNull(),
  created: integer("created").notNull().default(0),
  edits: integer("edits").notNull().default(0),
}, table => [primaryKey({ columns: [table.day, table.noteId] })]);

const settings = sqliteTable("settings", {
  key: text("key").primaryKey().notNull(),
  value: text("value", { mode: "json" }).$type<unknown>().notNull(),
});

const aiModels = sqliteTable("ai_models", {
  id: text("id").primaryKey().notNull(),
  name: text("name").notNull(),
  baseUrl: text("base_url").notNull(),
  apiKey: text("api_key").notNull(),
  model: text("model").notNull(),
  responseMode: text("response_mode").notNull(),
  timeoutSeconds: integer("timeout_seconds").notNull(),
  createdAt: integer("created_at").notNull(),
  billing: text("billing", { mode: "json" }).$type<ModelBilling>(),
});

export type StoredModel = typeof aiModels.$inferSelect;
export type ModelInput = Omit<StoredModel, "id" | "createdAt">;

function dayOf(time: number) {
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function openDatabase() {
  const path = resolve(process.env.MNOTES_DB_PATH || ".mnotes/notes.sqlite");
  mkdirSync(dirname(path), { recursive: true });
  const sqlite = new Database(path, { timeout: 5000 });
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      version INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chat_turns (
      seq INTEGER PRIMARY KEY, note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      turn_id TEXT NOT NULL, payload TEXT NOT NULL, UNIQUE(note_id, turn_id)
    );
    CREATE INDEX IF NOT EXISTS chat_note_seq ON chat_turns(note_id,seq);
    CREATE TABLE IF NOT EXISTS folders (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS activity (
      day TEXT NOT NULL,
      note_id TEXT NOT NULL,
      created INTEGER NOT NULL DEFAULT 0,
      edits INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, note_id)
    );
    CREATE INDEX IF NOT EXISTS activity_note_id ON activity (note_id);
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ai_models (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      base_url TEXT NOT NULL,
      api_key TEXT NOT NULL,
      model TEXT NOT NULL,
      response_mode TEXT NOT NULL,
      timeout_seconds INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      billing TEXT
    );
    CREATE TABLE IF NOT EXISTS ai_usage (
      id TEXT PRIMARY KEY NOT NULL,
      started_at INTEGER NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      requested_model TEXT NOT NULL,
      tier TEXT,
      status TEXT NOT NULL,
      input_tokens INTEGER,
      output_tokens INTEGER,
      total_tokens INTEGER,
      amount REAL,
      price TEXT,
      usage TEXT
    );
    CREATE INDEX IF NOT EXISTS ai_usage_started_at ON ai_usage (started_at);
  `);

  const modelColumns = sqlite.pragma("table_info(ai_models)") as { name: string }[];
  const usageColumns = sqlite.pragma("table_info(ai_usage)") as { name: string }[];
  if (!usageColumns.some(column => column.name === "pricing_checked")) {
    sqlite.exec("ALTER TABLE ai_usage ADD COLUMN pricing_checked INTEGER NOT NULL DEFAULT 0");
  }
  if (!modelColumns.some(column => column.name === "billing")) {
    sqlite.exec("ALTER TABLE ai_models ADD COLUMN billing TEXT");
  }
  sqlite.prepare("DELETE FROM settings WHERE key = ? AND value = ?").run("activeModel", JSON.stringify("env"));
  const columns = new Set((sqlite.pragma("table_info(notes)") as { name: string }[]).map(column => column.name));
  if (!columns.has("folder_id")) sqlite.exec("ALTER TABLE notes ADD COLUMN folder_id TEXT");
  if (!columns.has("deleted_at")) sqlite.exec("ALTER TABLE notes ADD COLUMN deleted_at INTEGER");
  sqlite.exec("CREATE INDEX IF NOT EXISTS notes_deleted_at ON notes (deleted_at) WHERE deleted_at IS NOT NULL");
  if (!columns.has("created_at")) {
    // 旧笔记没有记录创建时间，以最后修改时间作为近似值。
    sqlite.transaction(() => {
      sqlite.exec("ALTER TABLE notes ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0");
      sqlite.exec("UPDATE notes SET created_at = updated_at");
      const record = sqlite.prepare("INSERT OR IGNORE INTO activity (day, note_id, created, edits) VALUES (?, ?, 1, 0)");
      const existing = sqlite.prepare("SELECT id, created_at AS createdAt FROM notes").all() as { id: string; createdAt: number }[];
      for (const note of existing) record.run(dayOf(note.createdAt), note.id);
    })();
  }
  if (!columns.has("sort_position")) {
    sqlite.transaction(() => {
      sqlite.exec("ALTER TABLE notes ADD COLUMN sort_position INTEGER NOT NULL DEFAULT 0");
      sqlite.exec(`WITH ranked AS MATERIALIZED (
        SELECT id, ROW_NUMBER() OVER (PARTITION BY folder_id ORDER BY updated_at DESC, id DESC) AS position FROM notes
      ) UPDATE notes SET sort_position = (SELECT position FROM ranked WHERE ranked.id = notes.id)`);
    }).immediate();
  }
  return drizzle(sqlite);
}

const database = globalThis as typeof globalThis & { mnotesDb?: ReturnType<typeof openDatabase> };
const db = () => (database.mnotesDb ??= openDatabase());

export function chatPage(id: string, before: number) {
  const rows = db().$client.prepare("SELECT seq,payload FROM chat_turns WHERE note_id=? AND seq<? ORDER BY seq DESC LIMIT 51")
    .all(id, before) as { seq: number; payload: string }[];
  const page = rows.slice(0, 50).reverse();
  return { history: page.map(row => JSON.parse(row.payload)), before: rows.length > 50 ? page[0].seq : null };
}

export function saveChatTurn(id: string, turnId: string, payload: string, legacy: boolean) {
  const conflict = legacy ? "DO NOTHING" : "DO UPDATE SET payload=excluded.payload";
  return db().$client.prepare(`INSERT INTO chat_turns(note_id,turn_id,payload)
    SELECT id,?,? FROM notes WHERE id=? AND deleted_at IS NULL
    ON CONFLICT(note_id,turn_id) ${conflict}`).run(turnId,payload,id);
}

export function finishChatTurn(noteId: string, turnId: string, answer: string, sources: unknown[], web: unknown[]) {
  db().$client.prepare("UPDATE chat_turns SET payload=json_patch(payload, ?) WHERE note_id=? AND turn_id=?")
    .run(JSON.stringify({ answer, sources, web, interrupted: null }), noteId, turnId);
}

const summary = {
  id: notes.id, title: notes.title, updatedAt: notes.updatedAt, createdAt: notes.createdAt,
  version: notes.version, folderId: notes.folderId, sortPosition: notes.sortPosition,
};

export function listNotes(query: string) {
  const filter = query
    ? sql`(instr(lower(coalesce(nullif(${notes.title}, ''), '无标题笔记')), lower(${query})) > 0
      OR EXISTS (
        SELECT 1 FROM json_tree(${notes.content})
        WHERE key = 'text' AND instr(lower(value), lower(${query})) > 0
      ))`
    : undefined;
  return db().select(summary).from(notes).where(and(activeNote, filter))
    .orderBy(desc(notes.updatedAt), desc(notes.id)).all();
}

export function createNote(folderId: string | null, initial?: NoteContent) {
  return db().transaction(tx => {
    const now = Date.now();
    const folder = folderId ? tx.select({ id: folders.id }).from(folders).where(eq(folders.id, folderId)).get() : undefined;
    const note = tx.insert(notes).values({
      id: randomUUID(),
      title: initial?.title ?? "",
      content: initial?.content ?? { type: "doc", content: [{ type: "paragraph" }] },
      updatedAt: now,
      createdAt: now,
      version: 1,
      folderId: folder?.id ?? null,
      sortPosition: sql`(SELECT coalesce(min(sort_position), 1) - 1 FROM notes WHERE folder_id IS ${folder?.id ?? null} AND deleted_at IS NULL)`,
    }).returning().get();
    tx.insert(activity).values({ day: dayOf(now), noteId: note.id, created: 1, edits: 0 }).run();
    return note;
  });
}

export function getNote(id: string) {
  return db().select().from(notes).where(and(eq(notes.id, id), activeNote)).get();
}

export function updateNote(id: string, version: number, changes: NoteContent) {
  return db().transaction(tx => {
    const now = Date.now();
    const saved = tx.update(notes).set({
      ...changes,
      updatedAt: now,
      version: sql`${notes.version} + 1`,
    }).where(and(eq(notes.id, id), eq(notes.version, version), activeNote)).returning(summary).get();
    if (saved) {
      tx.insert(activity).values({ day: dayOf(now), noteId: id, created: 0, edits: 1 })
        .onConflictDoUpdate({ target: [activity.day, activity.noteId], set: { edits: sql`${activity.edits} + 1` } })
        .run();
    }
    return saved;
  });
}

// 移动笔记不算编辑，版本号和修改时间保持不变。
export function moveNote(id: string, folderId: string | null) {
  return db().update(notes).set({ folderId,
    sortPosition: sql`CASE WHEN folder_id IS ${folderId} THEN sort_position ELSE
      (SELECT coalesce(max(sort_position), 0) + 1 FROM notes WHERE folder_id IS ${folderId} AND deleted_at IS NULL) END`,
  }).where(and(eq(notes.id, id), activeNote)).returning(summary).get();
}

export function reorderNote(folderId: string | null, id: string, target: string, after: boolean) {
  const client = db().$client;
  return client.transaction(() => {
    const order = client.prepare("SELECT id FROM notes WHERE folder_id IS ? AND deleted_at IS NULL ORDER BY sort_position, id").pluck().all(folderId) as string[];
    if (id === target || !order.includes(id) || !order.includes(target)) return null;
    order.splice(order.indexOf(id), 1);
    order.splice(order.indexOf(target) + Number(after), 0, id);
    const update = client.prepare("UPDATE notes SET sort_position = ? WHERE id = ?");
    order.forEach((noteId, index) => update.run(index, noteId));
    return order;
  }).immediate();
}

export function deleteNote(id: string) {
  return db().update(notes).set({ deletedAt: Date.now() })
    .where(and(eq(notes.id, id), activeNote)).returning({ id: notes.id }).get();
}

export function listTrash() {
  return db().select({ id: notes.id, title: notes.title, deletedAt: sql<number>`${notes.deletedAt}` })
    .from(notes).where(sql`${notes.deletedAt} > ${Date.now() - trashRetention}`)
    .orderBy(desc(notes.deletedAt), desc(notes.id)).all();
}

export function restoreNote(id: string, deletedAt: number) {
  const folder = sql`(SELECT id FROM folders WHERE id = notes.folder_id)`;
  return db().update(notes).set({
    deletedAt: null, folderId: folder, version: sql`${notes.version} + 1`,
    sortPosition: sql`(SELECT coalesce(max(other.sort_position), -1) + 1 FROM notes AS other
      WHERE other.deleted_at IS NULL AND other.folder_id IS ${folder})`,
  }).where(and(eq(notes.id, id), eq(notes.deletedAt, deletedAt),
    sql`${notes.deletedAt} > ${Date.now() - trashRetention}`)).returning(summary).get();
}

function purgeNotes(condition: ReturnType<typeof sql>) {
  return db().transaction(tx => {
    const removed = tx.delete(notes).where(condition).returning({ id: notes.id }).all();
    for (const { id } of removed) tx.delete(activity).where(eq(activity.noteId, id)).run();
    return removed.length;
  });
}

export function permanentlyDeleteNote(id: string, deletedAt: number) {
  return purgeNotes(sql`${notes.id} = ${id} AND ${notes.deletedAt} = ${deletedAt}`) > 0;
}

export function purgeExpiredNotes() {
  purgeNotes(sql`${notes.deletedAt} <= ${Date.now() - trashRetention}`);
}

let trashTimer: ReturnType<typeof setTimeout> | undefined;
export function scheduleTrashCleanup() {
  clearTimeout(trashTimer);
  purgeExpiredNotes();
  const next = db().select({ at: sql<number | null>`min(${notes.deletedAt})` }).from(notes).get()?.at;
  // Poll for deletions created by another server process, too.
  const delay = next == null ? 60000 : Math.max(1, Math.min(60000, next + trashRetention - Date.now()));
  trashTimer = setTimeout(scheduleTrashCleanup, delay);
  trashTimer.unref();
}

export function listFolders() {
  return db().select().from(folders).orderBy(asc(folders.createdAt), asc(folders.id)).all();
}

export function getFolder(id: string) {
  return db().select().from(folders).where(eq(folders.id, id)).get();
}

export function createFolder(name: string) {
  return db().insert(folders).values({ id: randomUUID(), name, createdAt: Date.now() }).returning().get();
}

export function renameFolder(id: string, name: string) {
  return db().update(folders).set({ name }).where(eq(folders.id, id)).returning().get();
}

export function deleteFolder(id: string) {
  const client = db().$client;
  return client.transaction(() => {
    const removed = client.prepare("DELETE FROM folders WHERE id = ? RETURNING id").get(id) as { id: string } | undefined;
    if (!removed) return undefined;
    const movedIds = client.prepare("SELECT id FROM notes WHERE folder_id = ? AND deleted_at IS NULL ORDER BY sort_position, id").pluck().all(id) as string[];
    if (movedIds.length) {
      const { maxPos } = client.prepare("SELECT coalesce(max(sort_position), -1) AS maxPos FROM notes WHERE folder_id IS NULL").get() as { maxPos: number };
      const update = client.prepare("UPDATE notes SET folder_id = NULL, sort_position = ? WHERE id = ?");
      movedIds.forEach((noteId, index) => update.run(maxPos + 1 + index, noteId));
    }
    return removed;
  }).immediate();
}

export function readSetting<T>(key: string) {
  return db().select({ value: settings.value }).from(settings).where(eq(settings.key, key)).get()?.value as T | undefined;
}

export function writeSetting(key: string, value: unknown) {
  db().insert(settings).values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value } }).run();
}

export function listModels() {
  return db().select().from(aiModels).orderBy(asc(aiModels.createdAt), asc(aiModels.id)).all();
}

export function getModel(id: string) {
  return db().select().from(aiModels).where(eq(aiModels.id, id)).get();
}

export function createModel(input: ModelInput) {
  return db().insert(aiModels).values({ ...input, id: randomUUID(), createdAt: Date.now() }).returning().get();
}

export function updateModel(id: string, input: ModelInput) {
  return db().update(aiModels).set(input).where(eq(aiModels.id, id)).returning().get();
}

export function deleteModel(id: string) {
  return db().delete(aiModels).where(eq(aiModels.id, id)).returning({ id: aiModels.id }).get();
}

export function startAiUsage(provider: string, model: string, at: number) {
  const id = randomUUID();
  db().insert(aiUsage).values({ id, at, provider, model, requestedModel: model, status: "running", pricingChecked: 1 }).run();
  return id;
}

export function finishAiUsage(id: string, result: Omit<typeof aiUsage.$inferInsert, "id" | "at" | "provider" | "requestedModel">) {
  db().update(aiUsage).set(result).where(and(eq(aiUsage.id, id), eq(aiUsage.status, "running"))).run();
}

export type AiUsageCallRow = {
  id: string;
  at: number;
  provider: string;
  model: string;
  requestedModel: string;
  tier: string | null;
  status: UsageStatus;
  input: number | null;
  output: number | null;
  total: number | null;
  amount: number | null;
  price: PriceSnapshot | null;
};

export type AiUsageSummary = {
  calls: number;
  input: number;
  output: number;
  total: number;
  missing: { input: number; output: number; total: number; amount: number };
  costs: { currency: string; amount: number; kind: PriceKind }[];
};

export type AiUsageBucket = {
  at: number;
  label: string;
  axis: string;
  calls: number;
  tokens: number;
};

export type AiUsagePagination = {
  page: number;
  pageSize: number;
  totalCalls: number;
  totalPages: number;
};

export function listAiUsage(from: number, until: number) {
  return db().select().from(aiUsage).where(and(gte(aiUsage.at, from), lt(aiUsage.at, until)))
    .orderBy(desc(aiUsage.at), desc(aiUsage.id)).all();
}

export function queryAiUsage(options: {
  from: number;
  until: number;
  provider?: string;
  model?: string;
  page?: number;
  pageSize?: number;
  buckets?: { at: number; label: string; axis: string }[];
  callsOnly?: boolean;
}) {
  const { from, until, provider, model, buckets = [], callsOnly = false } = options;
  const pageSize = Math.min(Math.max(1, Math.trunc(options.pageSize ?? 30)), 100);
  const requestedPage = Math.max(1, Math.trunc(options.page ?? 1));

  const baseRange = and(gte(aiUsage.at, from), lt(aiUsage.at, until));
  const missingPrices = db().select().from(aiUsage).where(and(baseRange, eq(aiUsage.status, "success"), eq(aiUsage.pricingChecked, 0),
    isNull(aiUsage.amount), isNull(aiUsage.price), sql`${aiUsage.usage} IS NOT NULL`)).all();
  if (missingPrices.length) db().transaction(tx => {
    for (const row of missingPrices) {
      const estimate = estimateLegacyGatewayUsage(row);
      if (estimate) tx.update(aiUsage).set({ amount: estimate.amount, price: estimate.price, tier: estimate.tier })
        .where(and(eq(aiUsage.id, row.id), isNull(aiUsage.amount), isNull(aiUsage.price))).run();
    }
  });
  const providers = db()
    .selectDistinct({ provider: aiUsage.provider })
    .from(aiUsage)
    .where(baseRange)
    .orderBy(asc(aiUsage.provider))
    .all()
    .map(row => row.provider);
  const selectedProvider = provider && providers.includes(provider) ? provider : "";
  const providerFilter = selectedProvider ? and(baseRange, eq(aiUsage.provider, selectedProvider)) : baseRange;
  const models = db()
    .selectDistinct({ model: aiUsage.model })
    .from(aiUsage)
    .where(providerFilter)
    .orderBy(asc(aiUsage.model))
    .all()
    .map(row => row.model);
  const selectedModel = model && models.includes(model) ? model : "";
  const fullFilter = selectedModel ? and(providerFilter, eq(aiUsage.model, selectedModel)) : providerFilter;

  const countRow = db()
    .select({ count: sql<number>`count(*)` })
    .from(aiUsage)
    .where(fullFilter)
    .get();
  const totalCalls = countRow?.count ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCalls / pageSize));
  const page = Math.min(requestedPage, totalPages);

  const calls: AiUsageCallRow[] = db()
    .select({
      id: aiUsage.id,
      at: aiUsage.at,
      provider: aiUsage.provider,
      model: aiUsage.model,
      requestedModel: aiUsage.requestedModel,
      tier: aiUsage.tier,
      status: aiUsage.status,
      input: aiUsage.input,
      output: aiUsage.output,
      total: aiUsage.total,
      amount: aiUsage.amount,
      price: aiUsage.price,
    })
    .from(aiUsage)
    .where(fullFilter)
    .orderBy(desc(aiUsage.at), desc(aiUsage.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize)
    .all();

  const pagination: AiUsagePagination = { page, pageSize, totalCalls, totalPages };
  if (callsOnly) {
    return { calls, pagination };
  }

  const agg = db()
    .select({
      calls: sql<number>`count(*)`,
      input: sql<number>`coalesce(sum(${aiUsage.input}), 0)`,
      output: sql<number>`coalesce(sum(${aiUsage.output}), 0)`,
      total: sql<number>`coalesce(sum(${aiUsage.total}), 0)`,
      missingInput: sql<number>`coalesce(sum(case when ${aiUsage.input} is null then 1 else 0 end), 0)`,
      missingOutput: sql<number>`coalesce(sum(case when ${aiUsage.output} is null then 1 else 0 end), 0)`,
      missingTotal: sql<number>`coalesce(sum(case when ${aiUsage.total} is null then 1 else 0 end), 0)`,
      missingAmount: sql<number>`coalesce(sum(case when ${aiUsage.amount} is null or ${aiUsage.price} is null then 1 else 0 end), 0)`,
    })
    .from(aiUsage)
    .where(fullFilter)
    .get()!;

  const currencyExpr = sql<string>`json_extract(${aiUsage.price}, '$.currency')`;
  const kindExpr = sql<PriceKind>`coalesce(json_extract(${aiUsage.price}, '$.kind'),
    case when ${aiUsage.provider} in ('OpenAI','DeepSeek','Claude','Gemini') then 'official' else 'gateway' end)`;
  const costs = db()
    .select({
      currency: currencyExpr,
      kind: kindExpr,
      amount: sql<number>`coalesce(sum(${aiUsage.amount}), 0)`,
    })
    .from(aiUsage)
    .where(and(fullFilter, sql`${aiUsage.amount} is not null and ${aiUsage.price} is not null and json_extract(${aiUsage.price}, '$.currency') is not null`))
    .groupBy(currencyExpr, kindExpr)
    .orderBy(asc(currencyExpr), asc(kindExpr))
    .all();

  const summary: AiUsageSummary = {
    calls: agg.calls,
    input: agg.input,
    output: agg.output,
    total: agg.total,
    missing: {
      input: agg.missingInput,
      output: agg.missingOutput,
      total: agg.missingTotal,
      amount: agg.missingAmount,
    },
    costs,
  };

  let series: AiUsageBucket[] = [];
  if (buckets.length > 0) {
    const validStarts = buckets.map(item => Math.trunc(item.at));
    const clauses: string[] = [];
    for (let i = validStarts.length - 1; i >= 1; i--) {
      if (Number.isSafeInteger(validStarts[i])) {
        clauses.push(`WHEN started_at >= ${validStarts[i]} THEN ${i}`);
      }
    }
    const caseExpr = clauses.length ? `CASE ${clauses.join(" ")} ELSE 0 END` : "0";
    const whereParts = ["started_at >= ?", "started_at < ?"];
    const whereArgs: (string | number)[] = [from, until];
    if (selectedProvider) {
      whereParts.push("provider = ?");
      whereArgs.push(selectedProvider);
    }
    if (selectedModel) {
      whereParts.push("model = ?");
      whereArgs.push(selectedModel);
    }
    const grouped = db().$client
      .prepare(
        `SELECT (${caseExpr}) AS idx, count(*) AS calls, coalesce(sum(total_tokens), 0) AS tokens
         FROM ai_usage
         WHERE ${whereParts.join(" AND ")}
         GROUP BY idx`,
      )
      .all(...whereArgs) as { idx: number; calls: number; tokens: number }[];
    const byIdx = new Map(grouped.map(row => [row.idx, row]));
    series = buckets.map((bucket, idx) => ({
      ...bucket,
      calls: byIdx.get(idx)?.calls ?? 0,
      tokens: byIdx.get(idx)?.tokens ?? 0,
    }));
  }

  return {
    calls,
    pagination,
    providers,
    models,
    selectedProvider,
    selectedModel,
    summary,
    buckets: series,
  };
}

export function readStats(days: number): Stats {
  const today = new Date();
  const range: string[] = [];
  for (let offset = days - 1; offset >= 0; offset--) {
    range.push(dayOf(new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset).getTime()));
  }
  const rows = db().select({
    day: activity.day,
    created: sql<number>`sum(${activity.created})`,
    edits: sql<number>`sum(${activity.edits})`,
  }).from(activity).innerJoin(notes, eq(notes.id, activity.noteId))
    .where(and(activeNote, gte(activity.day, range[0]))).groupBy(activity.day).all();
  const byDay = new Map(rows.map(row => [row.day, row]));
  const daily = range.map(day => ({ day, created: byDay.get(day)?.created ?? 0, edits: byDay.get(day)?.edits ?? 0 }));

  const folderList = listFolders();
  const folderIds = new Set(folderList.map(folder => folder.id));
  const perFolder = new Map<string | null, number>();
  const counted = db().select({
    id: notes.id, title: notes.title, folderId: notes.folderId, content: notes.content,
    edits: sql<number>`(SELECT coalesce(sum(edits), 0) FROM activity WHERE note_id = ${notes.id})`,
  }).from(notes).where(activeNote).all().map(note => {
    const folder = note.folderId && folderIds.has(note.folderId) ? note.folderId : null;
    perFolder.set(folder, (perFolder.get(folder) ?? 0) + 1);
    return { id: note.id, title: note.title, edits: note.edits, words: countWords(noteText(note.content)) };
  });
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

  return {
    days,
    totals: {
      notes: counted.length,
      folders: folderList.length,
      edits: sum(counted.map(note => note.edits)),
      words: sum(counted.map(note => note.words)),
    },
    recent: { created: sum(daily.map(item => item.created)), edits: sum(daily.map(item => item.edits)) },
    daily,
    topEdited: counted.filter(note => note.edits > 0).sort((a, b) => b.edits - a.edits).slice(0, 8),
    byFolder: [
      ...folderList.map(folder => ({ id: folder.id, name: folder.name, notes: perFolder.get(folder.id) ?? 0 })),
      { id: null, name: "未分类", notes: perFolder.get(null) ?? 0 },
    ],
  };
}
