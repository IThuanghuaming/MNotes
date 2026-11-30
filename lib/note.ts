import type { JSONContent } from "@tiptap/core";

export type NoteSummary = {
  id: string;
  title: string;
  updatedAt: number;
  createdAt: number;
  version: number;
  sortPosition: number;
  folderId: string | null;
};

export type NoteContent = { title: string; content: JSONContent };
export type Note = NoteSummary & { content: JSONContent };
export type TrashedNote = { id: string; title: string; deletedAt: number };
export type Folder = { id: string; name: string; createdAt: number };
export const untitled = "无标题笔记";
export const folderNameLimit = 40;

export type Stats = {
  days: number;
  totals: { notes: number; folders: number; edits: number; words: number };
  recent: { created: number; edits: number };
  daily: { day: string; created: number; edits: number }[];
  topEdited: { id: string; title: string; edits: number; words: number }[];
  byFolder: { id: string | null; name: string; notes: number }[];
};

// 中日韩文字逐字计数，其余语言按连续的字母或数字计为一个词。
const wordPattern = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]|[A-Za-z0-9\u00c0-\u024f\u0370-\u03ff\u0400-\u04ff]+/g;

export function countWords(text: string) {
  return text.match(wordPattern)?.length ?? 0;
}

export function noteText(node: JSONContent): string {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak") return "\n";
  const children = node.content ?? [];
  const inline = children.some(child => child.type === "text" || child.type === "hardBreak");
  return children.map(noteText).join(inline ? "" : "\n");
}

export const importAccept = ".md,.markdown,.pdf,.docx,.doc,.xlsx,.xls,.csv";
export const importLimits = { maxFileBytes: 20 * 1024 * 1024, maxFiles: 30, maxRows: 400, maxCols: 32 };
