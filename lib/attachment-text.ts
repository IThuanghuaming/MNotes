import { posix } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { unzipSync } from "fflate";
import { JSDOM } from "jsdom";
import * as XLSX from "xlsx";
import type { Attachment } from "./assist";
import { ImportNoteError, parseWordFile, readWorkbook } from "./import-note";
import { importLimits, noteText } from "./note";

export const maxAttachmentText = 24000;
export class AttachmentReadError extends Error {}

export function needsAttachmentText({ mime }: Attachment) {
  return mime !== "application/pdf" && !mime.startsWith("image/");
}

function decodeText(bytes: Uint8Array) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" :
    bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw new ImportNoteError("文字编码无法识别，请另存为 UTF-8 后重试。");
  }
}

function officeEntries(bytes: Buffer, include: (path: string) => boolean) {
  if (bytes.length < 22 || bytes.readUInt32LE(0) !== 0x04034b50) {
    throw new ImportNoteError("Office 文件格式无效或受密码保护。");
  }
  let count = 0;
  let total = 0;
  return unzipSync(bytes, {
    filter({ name, size, originalSize }) {
      total += Math.max(size, originalSize);
      if (++count > 2048 || total > 32 * 1024 * 1024) {
        throw new ImportNoteError("Office 文件解压后的内容过大，请拆分文件后重试。");
      }
      return include(name);
    },
  });
}

function wordText(document: JSONContent) {
  return (document.content ?? []).map(block => {
    if (block.type === "table") {
      return (block.content ?? []).map((row, i) => {
        const cells = (row.content ?? []).map(cell => noteText(cell));
        return `第 ${i + 1} 行 ${JSON.stringify(cells)}`;
      }).join("\n");
    }
    const text = noteText(block);
    return block.type === "heading" && text ? `${"#".repeat(block.attrs?.level ?? 1)} ${text}` : text;
  }).filter(Boolean).join("\n\n");
}

function workbookText(bytes: Buffer, extension: string) {
  const workbook = extension === "csv"
    ? readWorkbook(Buffer.from(decodeText(bytes)), extension, { raw: true, sheetRows: importLimits.maxRows + 1 })
    : readWorkbook(bytes, extension);
  const tables = workbook.SheetNames.flatMap(name => {
    const sheet = workbook.Sheets[name];
    if (!sheet?.["!ref"]) return [];
    const full = XLSX.utils.decode_range(sheet["!ref"]);
    const lastRow = Math.min(full.e.r, full.s.r + importLimits.maxRows - 1);
    const lastColumn = Math.min(full.e.c, full.s.c + importLimits.maxCols - 1);
    const range = { s: full.s, e: { r: lastRow, c: lastColumn } };
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { range, header: 1, blankrows: true, defval: "", raw: false });
    if (!rows.some(row => row.some(value => String(value ?? "").trim()))) return [];
    const columns = `${XLSX.utils.encode_col(full.s.c)}–${XLSX.utils.encode_col(lastColumn)}`;
    const scope = `工作表「${name.slice(0, 120)}」第 ${full.s.r + 1}–${lastRow + 1} 行、${columns} 列`;
    return [{
      text: [scope, ...rows.map((row, i) => `第 ${full.s.r + i + 1} 行 ${JSON.stringify(row)}`)].join("\n"),
      limited: lastRow < full.e.r || lastColumn < full.e.c,
      scope,
    }];
  });
  return {
    text: tables.map(table => table.text).join("\n\n"),
    limits: tables.filter(table => table.limited).map(table => table.scope),
  };
}

function presentationText(bytes: Buffer) {
  const entries = officeEntries(bytes, name => name === "ppt/presentation.xml" ||
    name === "ppt/_rels/presentation.xml.rels" || /^ppt\/slides\/[^/]+\.xml$/.test(name));
  const dom = new JSDOM();
  try {
    const parser = new dom.window.DOMParser();
    function elements(path: string, name: string) {
      const entry = entries[path];
      if (!entry) throw new ImportNoteError("PPTX 缺少幻灯片数据。");
      const doc = parser.parseFromString(decodeText(entry), "application/xml");
      if (doc.getElementsByTagName("parsererror").length) throw new ImportNoteError("PPTX 的幻灯片数据无效。");
      return Array.from(doc.getElementsByTagNameNS("*", name));
    }
    const targets = new Map(elements("ppt/_rels/presentation.xml.rels", "Relationship")
      .filter(node => node.getAttribute("Type")?.endsWith("/slide") && node.getAttribute("TargetMode") !== "External")
      .map(node => [node.getAttribute("Id"), node.getAttribute("Target")]));
    const pages = elements("ppt/presentation.xml", "sldId").map((node, index) => {
      const id = Array.from(node.attributes).find(attr => attr.localName === "id" && attr.namespaceURI)?.value;
      const target = id && targets.get(id);
      if (!target) throw new ImportNoteError("PPTX 缺少幻灯片数据。");
      const text = elements(posix.resolve("/ppt", target).slice(1), "p")
        .map(paragraph => Array.from(paragraph.getElementsByTagNameNS("*", "t"))
          .map(run => run.textContent).join("").trim()).filter(Boolean).join("\n");
      return text ? `第 ${index + 1} 页\n${text}` : "";
    });
    return pages.filter(Boolean).join("\n\n");
  } finally {
    dom.window.close();
  }
}

export async function readAttachmentText(file: Attachment, maxChars: number) {
  const bytes = Buffer.from(file.data, "base64");
  const extension = file.name.split(".").at(-1)?.toLowerCase();
  try {
    let text: string;
    let limitedTables: string[] = [];
    switch (extension) {
      case "docx":
        officeEntries(bytes, () => false);
        text = wordText((await parseWordFile(file.name, bytes, extension)).content);
        break;
      case "xlsx":
      case "csv": {
        if (extension === "xlsx") officeEntries(bytes, () => false);
        const table = workbookText(bytes, extension);
        text = table.text;
        limitedTables = table.limits;
        break;
      }
      case "pptx":
        text = presentationText(bytes);
        break;
      default:
        text = decodeText(bytes);
    }
    if (!text.trim() || text.includes("\u0000")) {
      throw new ImportNoteError("没有提取到可发送的文字，请确认文件内容。");
    }
    const clipped = text.length > maxChars;
    if (clipped) {
      const lastLine = text.lastIndexOf("\n", maxChars);
      const end = lastLine >= maxChars * 0.8 ? lastLine : maxChars;
      text = text.slice(0, end).replace(/[\uD800-\uDBFF]$/, "");
    }
    const range = clipped ? `仅包含提取内容的前 ${text.length} 字符` :
      limitedTables.length ? `以下表格仅包含部分行列：${limitedTables.slice(0, 4).join("，")}${limitedTables.length > 4 ? "等" : ""}` : "";
    return { name: file.name, text, range };
  } catch (error) {
    const reason = error instanceof ImportNoteError ? error.message : "解析失败，请确认文件未损坏或受密码保护。";
    throw new AttachmentReadError(`「${file.name}」${reason}`);
  }
}
