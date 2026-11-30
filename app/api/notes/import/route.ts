import { createNote, getFolder } from "@/lib/db";
import { ImportNoteError, importLimits, parseImportedFile } from "@/lib/import-note";
import type { Note } from "@/lib/note";

export const runtime = "nodejs";

export async function POST(request: Request) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ error: "请通过表单上传要导入的文件。" }, { status: 400 });
  }

  const folderRaw = form.get("folderId");
  const folderId = typeof folderRaw === "string" && folderRaw.trim() ? folderRaw.trim() : null;
  if (folderId && !getFolder(folderId)) {
    return Response.json({ error: "目标文件夹不存在。" }, { status: 400 });
  }

  const entries = form.getAll("files").filter((entry): entry is File => entry instanceof File);
  if (!entries.length) {
    return Response.json({ error: "请至少选择一个文件。" }, { status: 400 });
  }
  if (entries.length > importLimits.maxFiles) {
    return Response.json({ error: `单次最多批量导入 ${importLimits.maxFiles} 个文件。` }, { status: 400 });
  }

  const imported: Note[] = [];
  const errors: { name: string; error: string }[] = [];

  for (const file of entries) {
    try {
      if (file.size > importLimits.maxFileBytes) {
        throw new ImportNoteError("单个文件不能超过 20 MB。");
      }
      const buffer = Buffer.from(await file.arrayBuffer());
      const parsed = await parseImportedFile(file.name, buffer);
      imported.push(createNote(folderId, parsed));
    } catch (error) {
      errors.push({
        name: file.name,
        error: error instanceof ImportNoteError ? error.message : "导入失败，请检查文件格式。",
      });
    }
  }

  const status = imported.length ? 201 : 422;
  return Response.json({ imported, errors }, { status });
}
