import type { JSONContent } from "@tiptap/core";

const mib = 1024 * 1024;
const textBytes = 2 * mib;
const imageBytes = 12 * mib;
export const maxNoteRequestBytes = textBytes + Math.ceil(imageBytes / 3) * 4 + 256 * 1024;

const embeddedImage = /^data:image\/[\w.+-]+;base64,/i;
export const noteSizeMessages = {
  text: "笔记正文超过保存容量，请拆分笔记。",
  images: "内嵌图片合计超过 12 MiB，请缩小图片或拆分笔记。",
  request: "笔记超过保存容量，请缩小图片或拆分笔记。",
};

export function noteSizeIssue(content: JSONContent, maxTextBytes = textBytes) {
  let inlineBytes = 0;
  const withoutImages = JSON.stringify(content, (_key, value: unknown) => {
    if (value && typeof value === "object" && "type" in value && value.type === "image") {
      const image = value as JSONContent;
      const src = image.attrs?.src;
      if (typeof src === "string") {
        const prefix = embeddedImage.exec(src)?.[0];
        if (prefix) {
          inlineBytes += Buffer.byteLength(src.slice(prefix.length), "base64");
          return { ...image, attrs: { ...image.attrs, src: "" } };
        }
      }
    }
    return value;
  });
  if (inlineBytes > imageBytes) return "images";
  if (Buffer.byteLength(withoutImages) > maxTextBytes) return "text";
}
