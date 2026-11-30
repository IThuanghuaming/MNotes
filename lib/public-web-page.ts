import { lookup } from "node:dns/promises";
import { get as httpGet, type IncomingMessage } from "node:http";
import { get as httpsGet } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { JSDOM } from "jsdom";
import type { Source } from "./assist";

const maxBytes = 1024 * 1024;
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const synthetic = new BlockList();
synthetic.addSubnet("198.18.0.0", 15);
synthetic.addSubnet("2001:2::", 48, "ipv6");
const special = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const) special.addSubnet(network, prefix);
for (const [network, prefix] of [
  ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20],
] as const) special.addSubnet(network, prefix, "ipv6");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

function publicAddress(address: string) {
  const family = isIP(address);
  if (family === 4) return !special.check(address) && !synthetic.check(address);
  return family === 6 && globalV6.check(address, "ipv6") && !special.check(address, "ipv6");
}

export function publicPageUrl(value: string) {
  const url = URL.parse(value);
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) return;
  const host = url.hostname.replace(/^\[|\]$|\.$/g, "");
  if (isIP(host) ? !publicAddress(host) :
      !host.includes(".") || /\.(?:localhost|local|internal|onion|home\.arpa)$/.test(host)) return;
  url.hash = "";
  return url;
}

async function resolvePublicHost(host: string, signal: AbortSignal) {
  const addresses = await lookup(host, { all: true });
  const usable = addresses.filter(({ address }) => publicAddress(address));
  if (usable.length) return usable;
  // Some local DNS proxies return synthetic addresses. Resolve those names over HTTPS and pin a public result.
  if (!addresses.length || !addresses.every(({ address, family }) =>
    synthetic.check(address, family === 6 ? "ipv6" : "ipv4"))) return [];
  const query = new URL("https://dns.google/resolve");
  query.searchParams.set("name", host);
  const answers = await Promise.all(["A", "AAAA"].map(async type => {
    const response = await fetch(query.href + "&type=" + type, { signal, redirect: "error" });
    if (!response.ok) throw new Error("Public DNS resolution failed");
    const data = await response.json() as { Answer?: { data: string }[] };
    return (data.Answer ?? []).map(({ data: address }) => ({ address, family: isIP(address) }))
      .filter(({ address }) => publicAddress(address));
  }));
  return answers.flat();
}

function getPage(url: URL, signal: AbortSignal) {
  const pinnedLookup: LookupFunction = (host, options, callback) => {
    void resolvePublicHost(host, signal).then(addresses => {
      if (!addresses.length) return callback(new Error("No public address"), "", 0);
      if (options.all) return callback(null, addresses);
      callback(null, addresses[0].address, addresses[0].family);
    }, () => callback(new Error("Host resolution failed"), "", 0));
  };
  const get = url.protocol === "https:" ? httpsGet : httpGet;
  return new Promise<IncomingMessage>((resolve, reject) => {
    get(url, {
      agent: false, lookup: pinnedLookup, signal, rejectUnauthorized: true,
      headers: { Accept: "text/html, application/xhtml+xml, text/plain", "Accept-Encoding": "identity" },
    }, resolve).once("error", reject);
  });
}

function extractPage(bytes: Buffer, contentType: string) {
  if (/^text\/plain(?:\s*;|$)/i.test(contentType)) {
    const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1];
    return { title: "", text: new TextDecoder(charset).decode(bytes).trim() };
  }
  const dom = new JSDOM(bytes, { contentType });
  try {
    const { document } = dom.window;
    document.querySelectorAll("script,style,noscript,template,nav,header,footer,aside,form,svg,[hidden],[aria-hidden='true']").forEach(node => node.remove());
    const main = document.querySelector("main,[role=main]") ?? document.body;
    if (!main) return;
    let article: Element | undefined;
    for (const candidate of main.querySelectorAll("article,[itemprop=articleBody]")) {
      if ((candidate.textContent?.trim().length ?? 0) > (article?.textContent?.trim().length ?? 100)) article = candidate;
    }
    const root = article ?? main;
    const title = (root.querySelector("h1")?.textContent ?? document.title).trim();
    root.querySelectorAll("br").forEach(node => node.replaceWith("\n"));
    root.querySelectorAll("h1,h2,h3,h4,h5,h6,p,pre,li,tr,blockquote,div,section").forEach(node => node.append("\n"));
    root.querySelectorAll("td,th").forEach(node => node.append(" "));
    const text = (root.textContent ?? "").split(/\n/).map(line => line.trimEnd()).join("\n")
      .replace(/\n\s*\n+/g, "\n\n").trim();
    return text.length >= 80 ? { title, text } : undefined;
  } finally {
    dom.window.close();
  }
}

export type PublicPage = Source & { text: string; truncated: boolean };

export async function readPublicPage(url: URL, maxChars: number, signal: AbortSignal): Promise<PublicPage | undefined> {
  try {
    for (let redirects = 0; redirects <= 4; redirects++) {
      const response = await getPage(url, signal);
      const { statusCode = 0, headers } = response;
      if (redirectStatuses.has(statusCode)) {
        response.destroy();
        const next = headers.location && URL.parse(headers.location, url);
        const target = next && publicPageUrl(next.href);
        if (!target) return;
        url = target;
        continue;
      }
      const contentType = headers["content-type"] ?? "";
      if (statusCode !== 200 || !/^(?:text\/(?:html|plain)|application\/xhtml\+xml)(?:\s*;|$)/i.test(contentType) ||
          headers["content-encoding"] && headers["content-encoding"] !== "identity" ||
          Number(headers["content-length"]) > maxBytes) {
        response.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of response) {
        size += chunk.length;
        if (size > maxBytes) return;
        chunks.push(chunk);
      }
      const page = extractPage(Buffer.concat(chunks), contentType);
      if (page?.text) return {
        url: url.href, title: page.title.slice(0, 240) || url.href,
        text: page.text.slice(0, maxChars), truncated: page.text.length > maxChars,
      };
      return;
    }
  } catch {
    // A network, decoding or parsing failure leaves this link unread.
  }
}
