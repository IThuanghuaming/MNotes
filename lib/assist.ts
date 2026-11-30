export const assistLimits = {
  prompt: 4000, quote: 4000, translation: 10_000, answer: 20000, turns: 4,
  files: 4, fileBytes: 5 * 1024 * 1024, totalBytes: 10 * 1024 * 1024,
};

export const attachmentTypes: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif",
  pdf: "application/pdf", txt: "text/plain", md: "text/markdown", csv: "text/csv",
  json: "application/json", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export const translationLimitMessage = "最多可翻译 10,000 字符，请缩小选区";
export const translationLanguages = ["中文", "英语", "日语", "韩语"] as const;
export function exceedsTranslationLimit(text: string) {
  return text.length > assistLimits.translation && Array.from(text).length > assistLimits.translation;
}

export type SelectionAction = { kind: "polish" } | { kind: "translate"; language: typeof translationLanguages[number] };
export type SelectionRequest = SelectionAction & { key: string; text: string };
export type WriteMode = "manual" | "auto";
export type AttachmentInfo = { name: string; mime: string };
export type Attachment = AttachmentInfo & { data: string };
export type Source = { title: string; url: string; manual?: boolean };
export type Turn = { prompt: string; answer: string; quote?: string };
export type WebStatus = { url: string; status: "read" | "failed" | "unsupported" };
export type AssistEvent =
  | { type: "generating" | "done" }
  | { type: "source"; source: Source }
  | { type: "web"; items: WebStatus[] }
  | { type: "delta"; text: string }
  | { type: "error"; code: "model" | "timeout" | "config"; message: string };

export function attachmentMime(name: string) {
  const extension = /\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? "";
  return Object.hasOwn(attachmentTypes, extension) ? attachmentTypes[extension] : undefined;
}
