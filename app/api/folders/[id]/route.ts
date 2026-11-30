import { deleteFolder, listFolders, renameFolder } from "@/lib/db";
import { folderNameLimit } from "@/lib/note";
import { isRecord, readJson } from "@/lib/read-json";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, { params }: Context) {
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
  const { id } = await params;
  if (listFolders().some(folder => folder.name === name && folder.id !== id)) {
    return Response.json({ error: "已有同名文件夹。" }, { status: 409 });
  }
  const renamed = renameFolder(id, name);
  return renamed ? Response.json(renamed) : Response.json({ error: "找不到文件夹。" }, { status: 404 });
}

// 删除文件夹只解除归类，里面的笔记保留为未分类。
export async function DELETE(_request: Request, { params }: Context) {
  const { id } = await params;
  return deleteFolder(id)
    ? new Response(null, { status: 204 })
    : Response.json({ error: "找不到文件夹。" }, { status: 404 });
}
