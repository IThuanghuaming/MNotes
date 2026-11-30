import { listTrash, permanentlyDeleteNote, restoreNote } from "@/lib/db";
import { isRecord, readJson } from "@/lib/read-json";

export const runtime = "nodejs";

export function GET() {
  return Response.json(listTrash(), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const data: unknown = await readJson(request, 1024).catch(() => null);
  if (!isRecord(data) || typeof data.id !== "string" || typeof data.deletedAt !== "number" ||
      !Number.isSafeInteger(data.deletedAt) || (data.action !== "restore" && data.action !== "delete")) {
    return Response.json({ error: "回收站请求无效。" }, { status: 400 });
  }
  const result = data.action === "restore"
    ? restoreNote(data.id, data.deletedAt) : permanentlyDeleteNote(data.id, data.deletedAt);
  return result ? Response.json(result) :
    Response.json({ error: "这篇笔记已经恢复或删除，或已超过保留期限。" }, { status: 409 });
}
