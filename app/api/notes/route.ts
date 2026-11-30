import { createNote, listNotes } from "@/lib/db";
import { isRecord, readJson } from "@/lib/read-json";

export const runtime = "nodejs";

export function GET(request: Request) {
  const query = new URL(request.url).searchParams.get("q")?.trim().slice(0, 200) ?? "";
  return Response.json(listNotes(query), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  let data: unknown;
  try {
    data = await readJson(request, 1024);
  } catch {
    return Response.json({ error: "无效的新建请求。" }, { status: 400 });
  }
  const folderId = isRecord(data) && typeof data.folderId === "string" ? data.folderId : null;
  return Response.json(createNote(folderId), { status: 201 });
}
