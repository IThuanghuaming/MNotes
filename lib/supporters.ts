import { isRecord } from "./read-json";

export type Supporter = { id: string; nickname: string; platform?: "wechat" | "alipay"; avatarUrl?: string };
export type SupporterDirectory = { supporters: Supporter[] };
export type SupporterResult = { source: "remote" | "cache"; data: SupporterDirectory };

const directoryUrl = "https://api.github.com/repos/IThuanghuaming/MNotes/contents/supporters.json";
const cacheKey = "mnotes:public-supporters:v1";

function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch {}
}

function parseDirectory(value: unknown): SupporterDirectory {
  if (!isRecord(value) || !Array.isArray(value.supporters)) throw new Error("公开名单格式无效");
  const supporters: Supporter[] = [];
  const seen = new Set<string>();
  for (const entry of value.supporters) {
    if (!isRecord(entry) || typeof entry.id !== "string" || !entry.id.trim()
      || typeof entry.nickname !== "string" || !entry.nickname.trim()) throw new Error("公开名单条目无效");
    const id = entry.id.trim();
    if (seen.has(id)) continue;
    seen.add(id);
    const platform = entry.platform === "wechat" || entry.platform === "alipay" ? entry.platform : undefined;
    supporters.push({ id, nickname: entry.nickname.trim(), platform, avatarUrl: platform ? httpsUrl(entry.avatarUrl) : undefined });
  }
  return { supporters };
}

export async function loadSupporters(signal: AbortSignal): Promise<SupporterResult> {
  try {
    const response = await fetch(`${directoryUrl}?ref=main&t=${Date.now()}`, {
      headers: { Accept: "application/vnd.github.raw+json" }, cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    });
    if (!response.ok) throw new Error("公开名单请求失败");
    const data = parseDirectory(await response.json());
    signal.throwIfAborted();
    try { localStorage.setItem(cacheKey, JSON.stringify(data)); } catch {}
    return { source: "remote", data };
  } catch (error) {
    signal.throwIfAborted();
    try {
      const cached = localStorage.getItem(cacheKey);
      if (cached !== null) return { source: "cache", data: parseDirectory(JSON.parse(cached)) };
    } catch {}
    throw error;
  }
}
