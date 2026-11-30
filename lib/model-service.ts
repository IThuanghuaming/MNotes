import type { Attachment, Source } from "./assist";
import type { ModelConfig } from "./ai-config";
import { isRecord } from "./read-json";

type Protocol = "chat" | "responses" | "gemini" | "messages";
// Wire events vary between providers and between deltas and completed responses.
type Wire = Record<string, any>;
export type ModelService = ReturnType<typeof modelService>;
export type ModelResult = {
  model?: string;
  tier?: string;
  usage: Wire;
  sources: Map<string, Source>;
  readUrls: Set<string>;
  webCalls: number;
  billableWebSearches?: number | null;
  completed: boolean;
  finishError?: string;
};

export class ModelRequestError extends Error {
  constructor(message: string, readonly status?: number, readonly webUnsupported = false, readonly attachmentIndex?: number) { super(message); }
}

const deepSeekFlash = new Set(["deepseek-flash", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp"]);
const pdf = "application/pdf";
const hostNames: Record<string, string> = {
  "api.openai.com": "OpenAI",
  "generativelanguage.googleapis.com": "Gemini",
  "api.anthropic.com": "Claude",
  "api.deepseek.com": "DeepSeek",
  "openrouter.ai": "OpenRouter",
};

export function modelService(config: ModelConfig) {
  const url = new URL(config.baseURL);
  const path = url.pathname.replace(/\/+$/, "");
  const provider = url.protocol === "https:" && !url.port ? hostNames[url.hostname] ?? url.host : url.host;
  const native = provider !== url.host;
  let protocol: Protocol = "chat";
  if (/\/responses$/.test(path) || provider === "OpenAI" && !path.endsWith("/chat/completions")) protocol = "responses";
  if (provider === "Gemini" && !/\/openai(?:\/|$)/.test(path)) protocol = "gemini";
  if (provider === "Claude" && !/\/(openai|chat)(?:\/|$)/.test(path) ||
      provider === "DeepSeek" && path.startsWith("/anthropic")) protocol = "messages";

  const base = path.replace(/\/(chat\/completions|responses|messages)$/, "");
  const endpoint = new URL(url);
  const stream = config.mode === "stream";
  if (protocol === "gemini") {
    endpoint.pathname = (base || "/v1beta") + "/models/" + encodeURIComponent(config.model.replace(/^models\//, "")) +
      (stream ? ":streamGenerateContent" : ":generateContent");
    if (stream) endpoint.searchParams.set("alt", "sse");
  } else {
    const suffix = protocol === "responses" ? "/responses" : protocol === "messages" ? "/messages" : "/chat/completions";
    const prefix = provider === "DeepSeek" && base === "/anthropic" ? "/anthropic/v1"
      : !base && (provider === "OpenAI" || provider === "Claude") ? "/v1" : base;
    endpoint.pathname = prefix + suffix;
  }

  const flash = deepSeekFlash.has(config.model);
  const web = protocol === "gemini" || protocol === "responses" || protocol === "messages" ||
    provider === "DeepSeek" && (flash || config.model === "deepseek-v4-pro");
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (protocol === "messages") {
    headers["x-api-key"] = config.apiKey;
    headers["anthropic-version"] = "2023-06-01";
  } else if (protocol === "gemini") {
    headers["x-goog-api-key"] = config.apiKey;
  } else {
    headers.Authorization = "Bearer " + config.apiKey;
  }
  return { endpoint, provider, native, protocol, web, flash, headers, stream };
}

export function attachmentError(service: ModelService, attachments: Attachment[]) {
  if (!attachments.length) return;
  const invalid = attachments.filter(({ mime }) => {
    if (service.provider === "DeepSeek" && !service.flash) return true;
    if (mime.startsWith("image/")) return mime === "image/gif" && service.protocol === "gemini";
    if (service.provider === "DeepSeek") return true;
    return mime !== pdf && service.protocol !== "responses";
  });
  if (invalid.length) {
    const names = invalid.map(file => `「${file.name}」`).join("、");
    const reason = service.provider === "DeepSeek" && !service.flash ? "当前 DeepSeek 模型不接受附件。"
      : service.provider === "DeepSeek" ? "当前 DeepSeek 模型只接受图片。"
      : service.protocol === "gemini" ? "当前接口接受 PNG、JPEG、WebP 图片和 PDF。"
      : service.protocol === "chat" ? "当前 Chat Completions 接口仅发送图片和 PDF。"
      : "当前接口接受图片和 PDF。";
    return `${names}无法发送。${reason}请移除这些附件，或切换到支持这类文件的模型接口。`;
  }
}

export function modelPayload(
  config: ModelConfig, service: ModelService, instructions: string,
  history: { role: "user" | "assistant"; content: string }[], question: string,
  attachments: Attachment[], useWeb: boolean,
) {
  const { protocol, provider, stream } = service;
  const model = config.model;
  const dataUrl = (item: Attachment) => `data:${item.mime};base64,${item.data}`;
  const image = (item: Attachment) => item.mime.startsWith("image/");
  const turns = (content: unknown) => [...history, { role: "user", content }];
  if (protocol === "gemini") {
    const contents: { role: string; parts: ({ text: string } | { inlineData: { mimeType: string; data: string } })[] }[] =
      history.map(turn => ({ role: turn.role === "assistant" ? "model" : "user", parts: [{ text: turn.content }] }));
    contents.push({ role: "user", parts: [
      { text: question },
      ...attachments.map(item => ({ inlineData: { mimeType: item.mime, data: item.data } })),
    ] });
    return {
      systemInstruction: { parts: [{ text: instructions }] }, contents,
      generationConfig: { maxOutputTokens: 3500 }, ...(useWeb && { tools: [{ urlContext: {} }] }),
    };
  }
  if (protocol === "messages") {
    const parts = attachments.map(item => ({
      type: image(item) ? "image" : "document",
      source: { type: "base64", media_type: item.mime, data: item.data },
    }));
    const tools = provider === "DeepSeek"
      ? [{ type: "deepseek_read_url", name: "deepseek_read_url" }]
      : [{ type: "web_fetch_20250910", name: "web_fetch", max_uses: 5, max_content_tokens: 20000 }];
    return {
      model, system: instructions, stream, max_tokens: 3500,
      messages: turns(attachments.length ? [{ type: "text", text: question }, ...parts] : question),
      ...(useWeb && { tools }),
    };
  }
  if (protocol === "responses") {
    const parts = attachments.map(item => image(item)
      ? { type: "input_image", image_url: dataUrl(item) }
      : { type: "input_file", filename: item.name, file_data: dataUrl(item) });
    return {
      model, stream, store: false, instructions,
      input: turns(attachments.length ? [{ type: "input_text", text: question }, ...parts] : question),
      max_output_tokens: 3500,
      ...(useWeb && { tools: [{ type: "web_search" }], include: ["web_search_call.action.sources"] }),
    };
  }

  const parts = attachments.map(item => image(item)
    ? { type: "image_url", image_url: { url: dataUrl(item) } }
    : { type: "file", file: { filename: item.name, file_data: dataUrl(item) } });
  return {
    model, stream,
    messages: [{ role: "system", content: instructions }, ...turns(
      attachments.length ? [{ type: "text", text: question }, ...parts] : question,
    )],
    ...(provider === "OpenAI" ? { max_completion_tokens: 3500 } : { max_tokens: 3500 }),
    ...(stream && { stream_options: { include_usage: true } }),
    ...(provider === "OpenRouter" && { usage: { include: true } }),
    ...(useWeb && provider === "DeepSeek" && { tools: [{ type: "deepseek_read_url" }] }),
  };
}

export function newModelResult(): ModelResult {
  return { usage: {}, sources: new Map(), readUrls: new Set(), webCalls: 0, billableWebSearches: 0, completed: false };
}

function sourceUrl(value: unknown) {
  if (typeof value !== "string") return;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return;
    url.hash = "";
    return url.href;
  } catch { return; }
}

export function wasUrlRead(result: ModelResult, url: string) {
  const key = sourceUrl(url);
  return !!key && result.readUrls.has(key);
}

function addSource(result: ModelResult, value: unknown, title?: unknown, read = false) {
  const url = sourceUrl(value);
  if (!url) return;
  result.sources.set(url, { url, title: typeof title === "string" && title.trim() ? title.slice(0, 240) : url });
  if (read) result.readUrls.add(url);
}

function useMetadata(result: ModelResult, data: Wire) {
  if (typeof data.model === "string") result.model = data.model;
  if (typeof data.service_tier === "string") result.tier = data.service_tier;
  if (isRecord(data.usage)) Object.assign(result.usage, data.usage);
}

function requireStop(result: ModelResult, reason: unknown, accepted: string[]) {
  if (!reason) return;
  result.completed = true;
  if (!accepted.includes(String(reason))) result.finishError = "模型未完整返回正文（达到输出上限、内容受限或工具未完成）。";
}

function consumeMessagesBlock(result: ModelResult, part: Wire) {
  if (part.type === "web_fetch_tool_result" && part.content?.type === "web_fetch_result") {
    addSource(result, part.content.url, part.content.title ?? part.content.content?.title, true);
  }
  if (part.type === "web_search_tool_result" && Array.isArray(part.content)) {
    for (const item of part.content) if (item.type === "web_search_result") addSource(result, item.url, item.title);
  }
  if (part.type === "deepseek_read_url_tool_result" && part.content?.type === "read_link_result") {
    addSource(result, part.content.url, part.content.title, true);
  }
  if (part.type === "text") {
    for (const citation of part.citations ?? []) addSource(result, citation.url, citation.title);
  }
}

function consumeEvent(service: ModelService, result: ModelResult, data: Wire, write: (text: string) => void) {
  if (data.error || data.type === "error") throw new ModelRequestError("模型服务返回错误，请检查配置或重试。");
  const text = (value: unknown) => { if (typeof value === "string" && value) write(value); };

  if (service.protocol === "chat") {
    useMetadata(result, data);
    const choice = data.choices?.[0];
    const body = choice?.delta ?? choice?.message;
    text(body?.content);
    for (const group of body?.server_tool_calls ?? []) {
      for (const call of group.calls ?? []) {
        if (call.status !== "completed" || !call.page?.url) continue;
        addSource(result, call.page.url, call.page.title, true);
        const requested = sourceUrl(call.action?.url);
        if (requested) result.readUrls.add(requested);
      }
    }
    for (const annotation of body?.annotations ?? []) {
      const citation = annotation.url_citation ?? annotation;
      if (annotation.type === "url_citation") addSource(result, citation.url, citation.title);
    }
    requireStop(result, choice?.finish_reason, ["stop"]);
    return;
  }

  if (service.protocol === "gemini") {
    if (typeof data.modelVersion === "string") result.model = data.modelVersion;
    if (isRecord(data.usageMetadata)) Object.assign(result.usage, data.usageMetadata);
    const choice = data.candidates?.[0];
    for (const item of choice?.urlContextMetadata?.urlMetadata ?? []) {
      if (item.urlRetrievalStatus === "URL_RETRIEVAL_STATUS_SUCCESS") addSource(result, item.retrievedUrl, undefined, true);
    }
    for (const part of choice?.content?.parts ?? []) if (!part.thought) text(part.text);
    requireStop(result, choice?.finishReason, ["STOP"]);
    return;
  }

  if (service.protocol === "messages") {
    useMetadata(result, data.message ?? data);
    if (data.type === "content_block_start") consumeMessagesBlock(result, data.content_block);
    if (data.delta?.type === "text_delta") text(data.delta.text);
    if (data.delta?.type === "citations_delta") addSource(result, data.delta.citation?.url, data.delta.citation?.title);
    for (const part of data.content ?? []) {
      consumeMessagesBlock(result, part);
      if (part.type === "text") text(part.text);
    }
    requireStop(result, data.stop_reason ?? data.delta?.stop_reason, ["end_turn", "stop_sequence"]);
    return;
  }

  if (data.type === "response.output_text.delta") text(data.delta);
  const response = data.response ?? data;
  useMetadata(result, response);
  for (const item of response.output ?? []) {
    if (item.type === "web_search_call" && (response.status === "completed" || response.status === "incomplete")) {
      result.webCalls++;
      if (result.billableWebSearches != null) {
        const action = item.action?.type;
        if (action === "search") result.billableWebSearches++;
        else if (action !== "open_page" && action !== "find_in_page") result.billableWebSearches = null;
      }
      if (item.status === "completed") {
        if (item.action?.type === "open_page" || item.action?.type === "find_in_page") {
          addSource(result, item.action.url, undefined, true);
        }
        for (const source of item.action?.sources ?? []) addSource(result, source.url, source.title);
      }
    }
    if (item.type !== "message") continue;
    for (const part of item.content ?? []) {
      if (part.type !== "output_text") continue;
      if (!service.stream) text(part.text);
      for (const annotation of part.annotations ?? []) {
        if (annotation.type === "url_citation") addSource(result, annotation.url, annotation.title);
      }
    }
  }
  if (response.status === "completed") result.completed = true;
  if (["failed", "incomplete", "cancelled"].includes(response.status)) {
    result.completed = true;
    result.finishError = "模型未完整返回正文（达到输出上限、内容受限或工具未完成）。";
  }
}

export async function callModel(
  service: ModelService, payload: object, signal: AbortSignal, result: ModelResult, write: (text: string) => void,
) {
  const response = await fetch(service.endpoint, {
    method: "POST", headers: service.headers, body: JSON.stringify(payload),
    signal, cache: "no-store", redirect: "error",
  });
  if (!response.ok) {
    let webUnsupported = false;
    let attachmentIndex: number | undefined;
    if ([400, 422].includes(response.status)) {
      const body = await response.json().catch(() => null);
      const error = body?.error;
      const message = typeof error?.message === "string" ? error.message : "";
      const part = typeof error?.param === "string" &&
        /(?:^|\.)content(?:\[(\d+)\]|\.(\d+))/.exec(error.param);
      if (part) {
        const index = Number(part[1] ?? part[2]);
        if (index >= 1) attachmentIndex = index - 1;
      }
      webUnsupported = /unsupported_tool/.test(String(error?.code)) ||
        /(?:web[_ ]search|web[_ ]fetch|url[_ ]context|deepseek_read_url)/i.test(message) &&
        /not supported|unsupported|not available|unknown tool/i.test(message);
    } else {
      await response.body?.cancel();
    }
    throw new ModelRequestError("模型服务返回 HTTP " + response.status + "。", response.status, webUnsupported, attachmentIndex);
  }
  if (!service.stream || response.headers.get("content-type")?.includes("application/json")) {
    consumeEvent({ ...service, stream: false }, result, await response.json(), write);
  } else {
    if (!response.body) throw new ModelRequestError("模型未返回响应正文。");
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = "";
    let event: string[] = [];
    function line(value: string) {
      if (value.startsWith("data:")) { event.push(value.slice(5).trimStart()); return; }
      if (value.trim() || !event.length) return;
      const data = event.join("\n");
      event = [];
      if (data !== "[DONE]") consumeEvent(service, result, JSON.parse(data), write);
    }
    try {
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
        pending += chunk.value;
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const value of lines) line(value.trimEnd());
      }
      line(pending.trimEnd());
      line("");
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
  signal.throwIfAborted();
  if (result.finishError) throw new ModelRequestError(result.finishError);
  if (!result.completed) throw new ModelRequestError("模型连接已中断，未收到完整回复。");
}
