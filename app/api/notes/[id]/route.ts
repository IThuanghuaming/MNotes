import type { JSONContent } from "@tiptap/core";
import { deleteNote, getFolder, getNote, moveNote, updateNote } from "@/lib/db";
import { maxNoteRequestBytes, noteSizeIssue, noteSizeMessages } from "@/lib/note-size";
import { isRecord, readJson, RequestBodyTooLargeError } from "@/lib/read-json";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Context) {
  const { id } = await params;
  const note = getNote(id);
  return note
    ? Response.json(note, { headers: { "Cache-Control": "no-store" } })
    : Response.json({ error: "找不到笔记。" }, { status: 404 });
}

export async function PUT(request: Request, { params }: Context) {
  let data: unknown;
  try {
    data = await readJson(request, maxNoteRequestBytes);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return Response.json({ error: noteSizeMessages.request }, { status: 413 });
    }
    return Response.json({ error: "笔记格式无效。" }, { status: 400 });
  }
  if (!isRecord(data) || typeof data.title !== "string" || data.title.length > 200 ||
      typeof data.version !== "number" || !Number.isSafeInteger(data.version) || data.version < 1 ||
      !isRecord(data.content) || data.content.type !== "doc" || !Array.isArray(data.content.content)) {
    return Response.json({ error: "笔记格式无效。" }, { status: 400 });
  }

  const content = data.content as JSONContent;
  const sizeIssue = noteSizeIssue(content);
  if (sizeIssue) return Response.json({ error: noteSizeMessages[sizeIssue] }, { status: 413 });

  const { id } = await params;
  const updated = updateNote(id, data.version, { title: data.title, content });
  if (updated) return Response.json(updated);
  return getNote(id)
    ? Response.json({ error: "另一标签页已保存更新版本。" }, { status: 409 })
    : Response.json({ error: "找不到笔记。" }, { status: 404 });
}

export async function PATCH(request: Request, { params }: Context) {
  let data: unknown;
  try {
    data = await readJson(request, 1024);
  } catch {
    return Response.json({ error: "请求格式无效。" }, { status: 400 });
  }
  if (!isRecord(data) || (data.folderId !== null && typeof data.folderId !== "string")) {
    return Response.json({ error: "请求格式无效。" }, { status: 400 });
  }
  if (data.folderId && !getFolder(data.folderId)) {
    return Response.json({ error: "找不到文件夹。" }, { status: 400 });
  }
  const { id } = await params;
  const moved = moveNote(id, data.folderId || null);
  return moved ? Response.json(moved) : Response.json({ error: "找不到笔记。" }, { status: 404 });
}

export async function DELETE(_request: Request, { params }: Context) {
  const { id } = await params;
  return deleteNote(id)
    ? new Response(null, { status: 204 })
    : Response.json({ error: "找不到笔记。" }, { status: 404 });
}
