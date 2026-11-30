import { reorderNote } from "@/lib/db";
import { isRecord, readJson } from "@/lib/read-json";

export async function PUT(request: Request) {
  const data = await readJson(request, 2048).catch(() => null);
  if (!isRecord(data) || (data.folderId !== null && typeof data.folderId !== "string") ||
    typeof data.id !== "string" || typeof data.target !== "string" || typeof data.after !== "boolean") {
    return Response.json({ error: "排序请求无效。" }, { status: 400 });
  }
  const order = reorderNote(data.folderId, data.id, data.target, data.after);
  return order ? Response.json(order) : Response.json({ error: "笔记所在文件夹已变化，请刷新后重试。" }, { status: 409 });
}
