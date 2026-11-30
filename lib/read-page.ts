export function pageUrl(value: string) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || !url.hostname) {
    throw new Error("只支持公开的 HTTP 或 HTTPS 链接。");
  }
  url.hash = "";
  return url;
}
