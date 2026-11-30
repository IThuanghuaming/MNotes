import { getNote } from "@/lib/db";
import {
  buildPrintHtml,
  ExportNoteError,
  exportNoteToDocx,
  exportNoteToMarkdown,
  exportNoteToPdf,
  sanitizeExportFilename,
  type ExportFormat,
} from "@/lib/export-note";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };

const mimeTypes: Record<ExportFormat | "zip", string> = {
  md: "text/markdown; charset=utf-8",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
  zip: "application/zip",
};

export async function GET(request: Request, { params }: Context) {
  const formatParam = new URL(request.url).searchParams.get("format")?.toLowerCase();
  // 桌面版把同一份打印 HTML 交给 Electron 生成 PDF，该格式只在桌面服务实例中开放。
  const desktopPrint = formatParam === "print" && !!process.env.MNOTES_DESKTOP_INSTANCE;
  if (!desktopPrint && formatParam !== "md" && formatParam !== "docx" && formatParam !== "pdf") {
    return Response.json({ error: "不支持的导出格式，请选择 md、docx 或 pdf。" }, { status: 400 });
  }

  const { id } = await params;
  const note = getNote(id);
  if (!note) {
    return Response.json({ error: "找不到要导出的笔记。" }, { status: 404 });
  }
  if (desktopPrint) {
    return new Response(buildPrintHtml(note), {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; img-src data: http: https:; style-src 'unsafe-inline'",
        "Cache-Control": "no-store",
      },
    });
  }

  try {
    const safeBase = sanitizeExportFilename(note.title);
    const { buffer, extension }: { buffer: Buffer; extension: ExportFormat | "zip" } =
      formatParam === "md"
        ? exportNoteToMarkdown(note, safeBase)
        : formatParam === "docx"
          ? { buffer: await exportNoteToDocx(note), extension: formatParam }
          : { buffer: await exportNoteToPdf(note), extension: "pdf" };

    const fullName = `${safeBase}.${extension}`;
    const asciiFallback = fullName.replace(/[^\x20-\x7e]/g, "_") || `note.${extension}`;
    const encoded = encodeURIComponent(fullName);

    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": mimeTypes[extension],
        "Content-Disposition": `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    const message = error instanceof ExportNoteError ? error.message : "导出笔记失败，请稍后重试。";
    return Response.json({ error: message }, { status: 500 });
  }
}
