import { createFolder, listFolders } from "@/lib/db";
import { folderNameLimit } from "@/lib/note";
import { isRecord, readJson } from "@/lib/read-json";

export const runtime = "nodejs";

export function GET() {
  return Response.json(listFolders(), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  let data: unknown;
  try {
    data = await readJson(request, 1024);
  } catch {
    return Response.json({ error: "请求格式无效。" }, { status: 400 });
  }
  const name = isRecord(data) && typeof data.name === "string" ? data.name.trim() : "";
  if (!name || name.length > folderNameLimit) {
    return Response.json({ error: "请输入 40 字以内的文件夹名称。" }, { status: 400 });
  }
  if (listFolders().some(folder => folder.name === name)) {
    return Response.json({ error: "已有同名文件夹。" }, { status: 409 });
  }
  return Response.json(createFolder(name), { status: 201 });
}
