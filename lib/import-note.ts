import { getSchema, type JSONContent } from "@tiptap/core";
import { DOMParser as ProseMirrorDOMParser } from "@tiptap/pm/model";
import { JSDOM } from "jsdom";
import mammoth from "mammoth";
import { extractText } from "unpdf";
import WordExtractor from "word-extractor";
import * as XLSX from "xlsx";
import { noteExtensions } from "./extensions";
import { noteMarkdown, prepareNoteMarkdown } from "./note-markdown-input";
import { importLimits, untitled } from "./note";
import { noteSizeIssue, noteSizeMessages } from "./note-size";

export class ImportNoteError extends Error {}
export { importLimits };

const schema = getSchema(noteExtensions);
const parser = ProseMirrorDOMParser.fromSchema(schema);

function baseTitle(filename: string) {
  const cleaned = filename.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "").trim();
  return (cleaned || untitled).slice(0, 200);
}

function extensionOf(filename: string) {
  const match = /\.([a-z0-9]+)$/i.exec(filename.trim());
  return match ? match[1].toLowerCase() : "";
}

function htmlToDoc(html: string, isMarkdown = false): JSONContent {
  const dom = new JSDOM(`<!DOCTYPE html><html><body><div>${html}</div></body></html>`);
  try {
    const root = dom.window.document.body.firstElementChild!;
    for (const bad of root.querySelectorAll(isMarkdown ? "script, style, iframe, object" : "img, script, style, iframe, object")) bad.remove();
    if (isMarkdown) prepareNoteMarkdown(root as HTMLElement);
    for (const anchor of root.querySelectorAll("a")) {
      const href = anchor.getAttribute("href") ?? "";
      if (!/^https?:\/\//i.test(href)) anchor.replaceWith(...anchor.childNodes);
    }
    const json = parser.parse(root).toJSON() as JSONContent;
    if (!Array.isArray(json.content) || !json.content.length) {
      return { type: "doc", content: [{ type: "paragraph" }] };
    }
    return json;
  } finally {
    dom.window.close();
  }
}

function textBlocksToDoc(blocks: string[]): JSONContent {
  const content: JSONContent[] = [];
  for (const raw of blocks) {
    const lines = raw.replace(/\r\n?/g, "\n").split(/\n{2,}/);
    for (const block of lines) {
      const text = block.replace(/[ \t]+\n/g, "\n").trim();
      if (!text) continue;
      const parts: JSONContent[] = [];
      const rows = text.split("\n");
      rows.forEach((row, index) => {
        if (index > 0) parts.push({ type: "hardBreak" });
        if (row) parts.push({ type: "text", text: row });
      });
      content.push({ type: "paragraph", content: parts.length ? parts : undefined });
    }
  }
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}

function parseMarkdownFile(filename: string, buffer: Buffer): { title: string; content: JSONContent } {
  let raw = buffer.toString("utf-8").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  let title = baseTitle(filename);
  const frontmatter = /^---\n([\s\S]*?)\n---\n?/.exec(raw);
  if (frontmatter) {
    const titleLine = /^title\s*:\s*["'`]?(.+?)["'`]?\s*$/m.exec(frontmatter[1]);
    if (titleLine?.[1]?.trim()) title = titleLine[1].trim().slice(0, 200);
    raw = raw.slice(frontmatter[0].length);
  }
  const doc = htmlToDoc(noteMarkdown.render(raw), true);
  const first = doc.content?.[0];
  if (first?.type === "heading" && first.attrs?.level === 1) {
    const headingText = (first.content ?? []).map(node => node.text ?? "").join("").trim();
    if (headingText && headingText.toLowerCase() === title.toLowerCase()) {
      const rest = doc.content!.slice(1);
      doc.content = rest.length ? rest : [{ type: "paragraph" }];
    }
  }
  return { title, content: doc };
}

async function parsePdfFile(filename: string, buffer: Buffer): Promise<{ title: string; content: JSONContent }> {
  if (buffer.byteLength < 5 || buffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
    throw new ImportNoteError("PDF 文件格式无效。");
  }
  const extracted = await extractText(new Uint8Array(buffer), { mergePages: false });
  const pages = (Array.isArray(extracted.text) ? extracted.text : [String(extracted.text ?? "")])
    .map(page => page.trim())
    .filter(Boolean);
  if (!pages.length) {
    throw new ImportNoteError("未从 PDF 中提取到文字（可能是纯扫描图片）。");
  }
  const content: JSONContent[] = [];
  pages.forEach((pageText, index) => {
    if (pages.length > 1) {
      content.push({
        type: "heading",
        attrs: { level: 2 },
        content: [{ type: "text", text: `第 ${index + 1} 页` }],
      });
    }
    const parsed = textBlocksToDoc([pageText]);
    if (parsed.content) content.push(...parsed.content);
  });
  return { title: baseTitle(filename), content: { type: "doc", content } };
}

export async function parseWordFile(filename: string, buffer: Buffer, ext: string): Promise<{ title: string; content: JSONContent }> {
  if (ext === "doc") {
    const extractor = new WordExtractor();
    const doc = await extractor.extract(buffer);
    const body = doc.getBody().trim();
    if (!body) throw new ImportNoteError("Word 文档内容为空。");
    return { title: baseTitle(filename), content: textBlocksToDoc([body]) };
  }
  const { value } = await mammoth.convertToHtml({ buffer });
  if (!value.trim()) {
    const raw = (await mammoth.extractRawText({ buffer })).value.trim();
    if (!raw) throw new ImportNoteError("Word 文档内容为空。");
    return { title: baseTitle(filename), content: textBlocksToDoc([raw]) };
  }
  return { title: baseTitle(filename), content: htmlToDoc(value) };
}

function cellNode(type: "tableHeader" | "tableCell", value: unknown): JSONContent {
  const text = String(value ?? "").replace(/\r\n?/g, "\n").trim();
  if (!text) return { type, content: [{ type: "paragraph" }] };
  const parts: JSONContent[] = [];
  text.split("\n").forEach((line, idx) => {
    if (idx > 0) parts.push({ type: "hardBreak" });
    if (line) parts.push({ type: "text", text: line });
  });
  return { type, content: [{ type: "paragraph", content: parts }] };
}

export function readWorkbook(buffer: Buffer, ext: string, options?: XLSX.ParsingOptions) {
  return ext === "csv"
    ? XLSX.read(buffer.toString("utf-8").replace(/^\uFEFF/, ""), { ...options, type: "string" })
    : XLSX.read(buffer, { ...options, type: "buffer" });
}

function parseExcelFile(filename: string, buffer: Buffer, ext: string): { title: string; content: JSONContent } {
  const workbook = readWorkbook(buffer, ext);

  const content: JSONContent[] = [];
  const validSheets = workbook.SheetNames.filter(name => workbook.Sheets[name]);

  for (const sheetName of validSheets) {
    const sheet = workbook.Sheets[sheetName];
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: "", raw: false });
    let lastRow = matrix.length - 1;
    while (lastRow >= 0 && (!Array.isArray(matrix[lastRow]) || matrix[lastRow].every(cell => !String(cell ?? "").trim()))) {
      lastRow--;
    }
    if (lastRow < 0) continue;

    const slicedRows = matrix.slice(0, Math.min(lastRow + 1, importLimits.maxRows));
    let maxCols = 0;
    for (const row of slicedRows) {
      if (!Array.isArray(row)) continue;
      for (let col = Math.min(row.length, importLimits.maxCols) - 1; col >= 0; col--) {
        if (String(row[col] ?? "").trim()) {
          if (col + 1 > maxCols) maxCols = col + 1;
          break;
        }
      }
    }
    if (maxCols === 0) continue;

    if (validSheets.length > 1 || (sheetName && sheetName !== "Sheet1")) {
      content.push({
        type: "heading",
        attrs: { level: 2 },
        content: [{ type: "text", text: sheetName }],
      });
    }

    const tableRows: JSONContent[] = slicedRows.map((row, rowIndex) => {
      const cells: JSONContent[] = [];
      const kind = rowIndex === 0 ? "tableHeader" : "tableCell";
      for (let col = 0; col < maxCols; col++) {
        cells.push(cellNode(kind, Array.isArray(row) ? row[col] : ""));
      }
      return { type: "tableRow", content: cells };
    });

    content.push({ type: "table", content: tableRows });

    if (lastRow + 1 > importLimits.maxRows) {
      content.push({
        type: "paragraph",
        content: [{ type: "text", text: `（共 ${lastRow + 1} 行，已导入前 ${importLimits.maxRows} 行）` }],
      });
    }
  }

  if (!content.length) {
    throw new ImportNoteError("表格文件没有可导入的数据。");
  }
  return { title: baseTitle(filename), content: { type: "doc", content } };
}

export async function parseImportedFile(filename: string, buffer: Buffer): Promise<{ title: string; content: JSONContent }> {
  if (!buffer.byteLength) throw new ImportNoteError("文件内容为空。");
  if (buffer.byteLength > importLimits.maxFileBytes) {
    throw new ImportNoteError("单个文件不能超过 20 MB。");
  }
  const ext = extensionOf(filename);
  let result: { title: string; content: JSONContent };
  try {
    switch (ext) {
      case "md":
      case "markdown":
        result = parseMarkdownFile(filename, buffer);
        break;
      case "pdf":
        result = await parsePdfFile(filename, buffer);
        break;
      case "docx":
      case "doc":
        result = await parseWordFile(filename, buffer, ext);
        break;
      case "xlsx":
      case "xls":
      case "csv":
        result = parseExcelFile(filename, buffer, ext);
        break;
      default:
        throw new ImportNoteError("仅支持导入 .md、.pdf、.docx/.doc、.xlsx/.xls/.csv 文件。");
    }
  } catch (error) {
    if (error instanceof ImportNoteError) throw error;
    throw new ImportNoteError("解析文件失败，请确认文件未损坏或受密码保护。");
  }

  const sizeIssue = noteSizeIssue(result.content, 1_900_000);
  if (sizeIssue) throw new ImportNoteError(noteSizeMessages[sizeIssue]);
  return result;
}
