import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import type { JSONContent } from "@tiptap/core";
import {
  BorderStyle,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from "docx";
import { zipSync } from "fflate";
import katex from "katex";
import { chromium, type Browser } from "playwright-core";
import sharp from "sharp";
import { pageUrl } from "./read-page";
import { noteBodyMarkdown } from "./note-markdown-output";
import { untitled, type Note } from "./note";

export type ExportFormat = "md" | "docx" | "pdf";
export class ExportNoteError extends Error {}

// 过滤操作系统非法文件名字符、控制字符及 Windows 保留设备名
export function sanitizeExportFilename(rawTitle: string): string {
  const base = rawTitle.trim() || untitled;
  let cleaned = base
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, "_")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "");
  if (!cleaned) cleaned = untitled;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(cleaned)) {
    cleaned = `_${cleaned}`;
  }
  return cleaned.slice(0, 120);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ======================= 1. Markdown (.md) 导出 =======================

const imageExtensions = new Map([
  ["jpeg", "jpg"], ["svg+xml", "svg"], ["vnd.microsoft.icon", "ico"], ["x-icon", "ico"], ["x-ms-bmp", "bmp"],
]);

export function exportNoteToMarkdown(note: Note, safeBase: string): { buffer: Buffer; extension: "md" | "zip" } {
  const files: Record<string, Uint8Array> = {};
  const imagePaths = new Map<string, string>();

  function separateImages(node: JSONContent): JSONContent {
    const src = node.attrs?.src;
    if (node.type === "image" && typeof src === "string") {
      const data = /^data:image\/([\w.+-]+);base64,/i.exec(src);
      if (data) {
        let path = imagePaths.get(src);
        if (!path) {
          const image = Buffer.from(src.slice(data[0].length), "base64");
          const subtype = data[1].toLowerCase();
          const extension = imageExtensions.get(subtype) ?? (/^[a-z0-9]{1,12}$/.test(subtype) ? subtype : "img");
          const hash = createHash("sha256").update(image).digest("hex").slice(0, 20);
          path = `images/image-${hash}.${extension}`;
          files[path] = image;
          imagePaths.set(src, path);
        }
        return { ...node, attrs: { ...node.attrs, src: path } };
      }
    }
    return node.content ? { ...node, content: node.content.map(separateImages) } : node;
  }

  const title = note.title.trim() || untitled;
  const blocks = noteBodyMarkdown(separateImages(note.content));
  const full = [`# ${title}`, blocks].filter(Boolean).join("\n\n") + "\n";
  const markdown = Buffer.from(full, "utf-8");
  if (!imagePaths.size) return { buffer: markdown, extension: "md" };

  files[`${safeBase}.md`] = markdown;
  return { buffer: Buffer.from(zipSync(files, { level: 0 })), extension: "zip" };
}

// ======================= 2. Word (.docx) 导出 =======================

type ResolvedImage = { data: Buffer; width: number; height: number; type: "png" | "jpg" };

async function resolveImageForDocx(src: string): Promise<ResolvedImage | null> {
  try {
    let rawBuffer: Buffer | null = null;
    const dataMatch = /^data:image\/([a-z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(src);
    if (dataMatch) {
      rawBuffer = Buffer.from(dataMatch[2], "base64");
    } else if (/^https?:\/\//i.test(src)) {
      const valid = pageUrl(src);
      const res = await fetch(valid.href, { signal: AbortSignal.timeout(6000) });
      if (res.ok) {
        const arr = await res.arrayBuffer();
        if (arr.byteLength <= 8 * 1024 * 1024) rawBuffer = Buffer.from(arr);
      }
    }
    if (!rawBuffer) return null;
    const pipeline = sharp(rawBuffer);
    const meta = await pipeline.metadata();
    const pngBuffer = await pipeline.png().toBuffer();
    const rawW = meta.width && meta.width > 0 ? meta.width : 480;
    const rawH = meta.height && meta.height > 0 ? meta.height : 320;
    const maxW = 540;
    const scale = rawW > maxW ? maxW / rawW : 1;
    return {
      data: pngBuffer,
      width: Math.max(24, Math.round(rawW * scale)),
      height: Math.max(24, Math.round(rawH * scale)),
      type: "png",
    };
  } catch {
    return null;
  }
}

const docxHeadingMap = {
  1: HeadingLevel.HEADING_1,
  2: HeadingLevel.HEADING_2,
  3: HeadingLevel.HEADING_3,
  4: HeadingLevel.HEADING_4,
  5: HeadingLevel.HEADING_5,
  6: HeadingLevel.HEADING_6,
} as const;

type DocxRunChild = TextRun | ExternalHyperlink | ImageRun;

async function buildDocxInlineRuns(nodes: JSONContent[] | undefined): Promise<DocxRunChild[]> {
  if (!nodes?.length) return [];
  const runs: DocxRunChild[] = [];

  for (const node of nodes) {
    if (node.type === "hardBreak") {
      runs.push(new TextRun({ text: "", break: 1 }));
      continue;
    }
    if (node.type === "image" && typeof node.attrs?.src === "string") {
      const img = await resolveImageForDocx(node.attrs.src);
      if (img) {
        runs.push(
          new ImageRun({
            type: img.type,
            data: img.data,
            transformation: { width: img.width, height: img.height },
          }),
        );
      }
      continue;
    }
    if (node.type !== "text") {
      runs.push(...(await buildDocxInlineRuns(node.content)));
      continue;
    }
    const text = node.text ?? "";
    if (!text) continue;
    const marks = node.marks ?? [];
    const isCode = marks.some(m => m.type === "code");
    const isBold = marks.some(m => m.type === "bold");
    const isItalic = marks.some(m => m.type === "italic");
    const isStrike = marks.some(m => m.type === "strike");
    const linkMark = marks.find(m => m.type === "link");
    const href = typeof linkMark?.attrs?.href === "string" ? linkMark.attrs.href : "";

    const textRun = new TextRun({
      text,
      bold: isBold,
      italics: isItalic,
      strike: isStrike,
      font: isCode ? "Consolas" : "Microsoft YaHei",
      color: href ? "1D4ED8" : isCode ? "18181B" : undefined,
      underline: href ? {} : undefined,
      shading: isCode ? { type: ShadingType.CLEAR, color: "auto", fill: "F1F2F5" } : undefined,
    });

    if (href && /^https?:\/\//i.test(href)) {
      runs.push(new ExternalHyperlink({ link: href, children: [textRun] }));
    } else {
      runs.push(textRun);
    }
  }
  return runs;
}

async function buildDocxBlocks(nodes: JSONContent[] | undefined, quoteDepth = 0): Promise<(Paragraph | Table)[]> {
  if (!nodes?.length) return [];
  const out: (Paragraph | Table)[] = [];

  for (const node of nodes) {
    switch (node.type) {
      case "heading": {
        const level = Math.min(Math.max(Number(node.attrs?.level) || 1, 1), 6) as 1 | 2 | 3 | 4 | 5 | 6;
        const children = await buildDocxInlineRuns(node.content);
        out.push(
          new Paragraph({
            heading: docxHeadingMap[level],
            spacing: { before: 240, after: 120 },
            children,
          }),
        );
        break;
      }
      case "paragraph": {
        const children = await buildDocxInlineRuns(node.content);
        out.push(
          new Paragraph({
            spacing: { after: 140, line: 340 },
            indent: quoteDepth ? { left: quoteDepth * 360 } : undefined,
            border: quoteDepth
              ? { left: { color: "CBD5E1", space: 8, style: BorderStyle.SINGLE, size: 18 } }
              : undefined,
            children,
          }),
        );
        break;
      }
      case "image": {
        if (typeof node.attrs?.src === "string") {
          const img = await resolveImageForDocx(node.attrs.src);
          if (img) {
            out.push(
              new Paragraph({
                spacing: { before: 120, after: 160 },
                children: [
                  new ImageRun({
                    type: img.type,
                    data: img.data,
                    transformation: { width: img.width, height: img.height },
                  }),
                ],
              }),
            );
          }
        }
        break;
      }
      case "bulletList":
      case "orderedList": {
        const ordered = node.type === "orderedList";
        const items = node.content ?? [];
        for (let idx = 0; idx < items.length; idx++) {
          const item = items[idx];
          for (let cIdx = 0; cIdx < (item.content ?? []).length; cIdx++) {
            const child = item.content![cIdx];
            if (child.type === "bulletList" || child.type === "orderedList") {
              out.push(...(await buildDocxBlocks([child], quoteDepth + 1)));
            } else {
              const prefix = cIdx === 0 ? (ordered ? `${idx + 1}. ` : "• ") : "   ";
              const runs = await buildDocxInlineRuns(child.content);
              out.push(
                new Paragraph({
                  spacing: { after: 80, line: 320 },
                  indent: { left: (quoteDepth + 1) * 320 },
                  children: [new TextRun({ text: prefix, font: "Microsoft YaHei" }), ...runs],
                }),
              );
            }
          }
        }
        break;
      }
      case "blockquote": {
        out.push(...(await buildDocxBlocks(node.content, quoteDepth + 1)));
        break;
      }
      case "codeBlock": {
        const codeText = (node.content ?? []).map(c => c.text ?? "").join("");
        const lines = codeText.replace(/\r\n?/g, "\n").split("\n");
        const runs: TextRun[] = [];
        lines.forEach((line, idx) => {
          runs.push(
            new TextRun({
              text: line || " ",
              break: idx > 0 ? 1 : undefined,
              font: "Consolas",
              size: 20,
              color: "18181B",
            }),
          );
        });
        out.push(
          new Paragraph({
            spacing: { before: 140, after: 160, line: 300 },
            shading: { type: ShadingType.CLEAR, color: "auto", fill: "F4F5F7" },
            border: {
              top: { color: "E4E4E7", space: 6, style: BorderStyle.SINGLE, size: 6 },
              bottom: { color: "E4E4E7", space: 6, style: BorderStyle.SINGLE, size: 6 },
              left: { color: "E4E4E7", space: 10, style: BorderStyle.SINGLE, size: 6 },
              right: { color: "E4E4E7", space: 10, style: BorderStyle.SINGLE, size: 6 },
            },
            children: runs,
          }),
        );
        break;
      }
      case "table": {
        const rowNodes = node.content ?? [];
        if (!rowNodes.length) break;
        const docxRows: TableRow[] = [];
        for (const rNode of rowNodes) {
          const cellNodes = rNode.content ?? [];
          if (!cellNodes.length) continue;
          const cells: TableCell[] = [];
          for (const cNode of cellNodes) {
            const isHeader = cNode.type === "tableHeader";
            const cellParagraphs = await buildDocxBlocks(cNode.content, 0);
            cells.push(
              new TableCell({
                shading: isHeader ? { type: ShadingType.CLEAR, color: "auto", fill: "F4F5F7" } : undefined,
                margins: { top: 100, bottom: 100, left: 140, right: 140 },
                children: cellParagraphs.length ? cellParagraphs : [new Paragraph({})],
              }),
            );
          }
          docxRows.push(new TableRow({ children: cells }));
        }
        if (docxRows.length) {
          out.push(
            new Table({
              width: { size: 100, type: WidthType.PERCENTAGE },
              rows: docxRows,
            }),
          );
          out.push(new Paragraph({ spacing: { after: 120 } }));
        }
        break;
      }
      case "horizontalRule": {
        out.push(
          new Paragraph({
            spacing: { before: 160, after: 160 },
            border: { bottom: { color: "D4D4D8", space: 4, style: BorderStyle.SINGLE, size: 8 } },
          }),
        );
        break;
      }
      default: {
        out.push(...(await buildDocxBlocks(node.content, quoteDepth)));
      }
    }
  }
  return out;
}

export async function exportNoteToDocx(note: Note): Promise<Buffer> {
  const title = note.title.trim() || untitled;
  const bodyBlocks = await buildDocxBlocks(note.content.content);
  const doc = new Document({
    styles: {
      default: {
        document: {
          run: { font: "Microsoft YaHei", size: 22, color: "18181B" },
        },
      },
    },
    sections: [
      {
        children: [
          new Paragraph({
            spacing: { after: 280 },
            children: [new TextRun({ text: title, bold: true, size: 40, font: "Microsoft YaHei", color: "09090B" })],
          }),
          ...bodyBlocks,
        ],
      },
    ],
  });
  return Buffer.from(await Packer.toBuffer(doc));
}

// ======================= 3. PDF (.pdf) 导出 =======================

// 公式输出为 MathML，由打印用的 Chromium 直接排版，不需要额外的字体和样式文件。
function renderMathHtml(node: JSONContent, displayMode: boolean): string {
  const latex = String(node.attrs?.latex ?? "").trim();
  if (!latex) return "";
  return katex.renderToString(latex, { output: "mathml", displayMode, throwOnError: false });
}

function renderInlineHtml(nodes: JSONContent[] | undefined): string {
  if (!nodes?.length) return "";
  return nodes
    .map(node => {
      if (node.type === "hardBreak") return "<br>";
      if (node.type === "inlineMath") return renderMathHtml(node, false);
      if (node.type === "image") {
        const src = String(node.attrs?.src ?? "");
        if (!/^data:image\/|^https?:\/\//i.test(src)) return "";
        const alt = escapeHtml(String(node.attrs?.alt ?? ""));
        return `<img src="${escapeHtml(src)}" alt="${alt}">`;
      }
      if (node.type !== "text") return renderInlineHtml(node.content);
      let html = escapeHtml(node.text ?? "");
      if (!html) return "";
      const marks = node.marks ?? [];
      if (marks.some(m => m.type === "code")) {
        html = `<code>${html}</code>`;
      } else {
        if (marks.some(m => m.type === "bold")) html = `<strong>${html}</strong>`;
        if (marks.some(m => m.type === "italic")) html = `<em>${html}</em>`;
        if (marks.some(m => m.type === "strike")) html = `<s>${html}</s>`;
      }
      const linkMark = marks.find(m => m.type === "link");
      const href = typeof linkMark?.attrs?.href === "string" ? linkMark.attrs.href : "";
      if (href && /^https?:\/\//i.test(href)) {
        html = `<a href="${escapeHtml(href)}">${html}</a>`;
      }
      return html;
    })
    .join("");
}

function renderBlockHtml(node: JSONContent): string {
  switch (node.type) {
    case "heading": {
      const level = Math.min(Math.max(Number(node.attrs?.level) || 1, 1), 6);
      return `<h${level}>${renderInlineHtml(node.content)}</h${level}>`;
    }
    case "paragraph":
      return `<p>${renderInlineHtml(node.content) || "&nbsp;"}</p>`;
    case "bulletList":
      return `<ul>${(node.content ?? []).map(renderBlockHtml).join("")}</ul>`;
    case "orderedList":
      return `<ol>${(node.content ?? []).map(renderBlockHtml).join("")}</ol>`;
    case "listItem":
      return `<li>${(node.content ?? []).map(renderBlockHtml).join("")}</li>`;
    case "blockquote":
      return `<blockquote>${(node.content ?? []).map(renderBlockHtml).join("")}</blockquote>`;
    case "codeBlock": {
      const code = escapeHtml((node.content ?? []).map(c => c.text ?? "").join(""));
      return `<pre><code>${code}</code></pre>`;
    }
    case "table":
      return `<table>${(node.content ?? []).map(renderBlockHtml).join("")}</table>`;
    case "tableRow":
      return `<tr>${(node.content ?? []).map(renderBlockHtml).join("")}</tr>`;
    case "tableHeader":
      return `<th>${(node.content ?? []).map(renderBlockHtml).join("")}</th>`;
    case "tableCell":
      return `<td>${(node.content ?? []).map(renderBlockHtml).join("")}</td>`;
    case "horizontalRule":
      return `<hr>`;
    case "blockMath":
      return `<div class="math-block">${renderMathHtml(node, true)}</div>`;
    case "image": {
      const src = String(node.attrs?.src ?? "");
      if (!/^data:image\/|^https?:\/\//i.test(src)) return "";
      const alt = escapeHtml(String(node.attrs?.alt ?? ""));
      return `<figure><img src="${escapeHtml(src)}" alt="${alt}"></figure>`;
    }
    default:
      return (node.content ?? []).map(renderBlockHtml).join("");
  }
}

export function buildPrintHtml(note: Note): string {
  const title = escapeHtml(note.title.trim() || untitled);
  const body = (note.content.content ?? []).map(renderBlockHtml).join("\n");
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>
  @page { size: A4; margin: 18mm 16mm; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font: 11pt/1.75 "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Segoe UI", sans-serif;
    color: #18181b;
    background: #ffffff;
    overflow-wrap: anywhere;
  }
  .doc-title {
    margin: 0 0 18pt;
    padding-bottom: 10pt;
    border-bottom: 1px solid #e4e4e7;
    font-size: 22pt;
    font-weight: 700;
    line-height: 1.3;
    color: #09090b;
  }
  h1, h2, h3, h4, h5, h6 {
    color: #09090b;
    line-height: 1.35;
    break-after: avoid-page;
    page-break-after: avoid;
  }
  h1 { font-size: 17pt; font-weight: 700; margin: 16pt 0 7pt; }
  h2 { font-size: 14.5pt; font-weight: 700; margin: 14pt 0 6pt; }
  h3 { font-size: 12.5pt; font-weight: 700; margin: 12pt 0 5pt; }
  h4 { font-size: 11.5pt; font-weight: 700; margin: 10pt 0 4pt; }
  h5 { font-size: 10.5pt; font-weight: 700; margin: 9pt 0 4pt; color: #27272a; }
  h6 { font-size: 10pt; font-weight: 600; margin: 8pt 0 4pt; color: #52525b; }
  p { margin: 0 0 8pt; }
  ul, ol { margin: 4pt 0 9pt; padding-left: 18pt; }
  li > p { margin-bottom: 3pt; }
  blockquote {
    margin: 8pt 0;
    padding: 5pt 11pt;
    border-left: 3pt solid #cbd5e1;
    background: #f8fafc;
    color: #3f3f46;
  }
  code {
    padding: 1pt 4pt;
    border-radius: 3pt;
    background: #f1f5f9;
    font: 9.5pt "Cascadia Code", Consolas, "Microsoft YaHei", monospace;
  }
  pre {
    margin: 9pt 0;
    padding: 10pt 12pt;
    border-radius: 6pt;
    background: #18181b;
    color: #f4f4f5;
    white-space: pre-wrap;
    word-break: break-word;
    line-height: 1.55;
    break-inside: avoid;
  }
  pre code { padding: 0; background: transparent; color: inherit; }
  table {
    width: 100%;
    border-collapse: collapse;
    margin: 10pt 0;
    font-size: 10pt;
  }
  tr { break-inside: avoid; page-break-inside: avoid; }
  th, td {
    padding: 6pt 8pt;
    border: 1px solid #cbd5e1;
    text-align: left;
    vertical-align: top;
  }
  th { background: #f1f5f9; font-weight: 700; }
  a { color: #1d4ed8; text-decoration: underline; }
  hr { border: 0; border-top: 1px solid #e4e4e7; margin: 12pt 0; }
  figure { margin: 10pt 0; break-inside: avoid; }
  math { font-size: 1.08em; }
  .math-block { margin: 10pt 0; text-align: center; break-inside: avoid; }
  .katex-error { color: #b91c1c; font: 9.5pt "Cascadia Code", Consolas, monospace; }
  img { max-width: 100%; height: auto; border-radius: 4pt; }
</style>
</head>
<body>
  <div class="doc-title">${title}</div>
  ${body}
</body>
</html>`;
}

async function launchPrintBrowser(): Promise<Browser> {
  for (const channel of ["chrome", "msedge"] as const) {
    try {
      return await chromium.launch({ channel, headless: true });
    } catch {}
  }
  const winPaths = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ];
  for (const executablePath of winPaths) {
    if (existsSync(executablePath)) {
      return chromium.launch({ executablePath, headless: true });
    }
  }
  return chromium.launch({ headless: true });
}

export async function exportNoteToPdf(note: Note): Promise<Buffer> {
  let browser: Browser | undefined;
  try {
    browser = await launchPrintBrowser();
    const page = await browser.newPage();
    await page.setContent(buildPrintHtml(note), { waitUntil: "load", timeout: 15_000 });
    const pdfBytes = await page.pdf({
      format: "A4",
      printBackground: true,
      margin: { top: "18mm", bottom: "18mm", left: "16mm", right: "16mm" },
    });
    return Buffer.from(pdfBytes);
  } catch {
    throw new ExportNoteError("生成 PDF 失败，请确认本机已安装 Chrome 或 Edge 浏览器。");
  } finally {
    await browser?.close().catch(() => {});
  }
}
