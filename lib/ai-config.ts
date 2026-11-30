import { finishAiUsage, getModel, listModels, readSetting, startAiUsage, type ModelInput, type StoredModel } from "./db";
import { modelLimits, type CatalogModel, type GatewayRate, type ModelBilling, type ModelSettings, type ModelTest, type ModelView, type ResponseMode } from "./models";
import { isRecord } from "./read-json";
import { measureUsage } from "./ai-usage";
import { callModel, ModelRequestError, modelPayload, modelService, newModelResult } from "./model-service";

export type ModelConfig = { baseURL: string; apiKey: string; model: string; mode: ResponseMode; timeoutMs: number; billing?: ModelBilling | null };

export function normalizeBaseUrl(value: string) {
  try {
    const url = new URL(value.trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || !url.hostname) return "";
    url.hash = "";
    return url.href.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function storedConfig(row: StoredModel): ModelConfig {
  return {
    baseURL: row.baseUrl, apiKey: row.apiKey, model: row.model,
    mode: row.responseMode === "response" ? "response" : "stream",
    timeoutMs: row.timeoutSeconds * 1000, billing: row.billing,
  };
}

export function activeModelId() {
  const id = readSetting<string>("activeModel");
  return id && getModel(id) ? id : "";
}

export function modelConfig(id: string) {
  const row = id ? getModel(id) : undefined;
  return row && storedConfig(row);
}

export function resolveModel() {
  return modelConfig(activeModelId());
}

function view(id: string, name: string, config: ModelConfig): ModelView {
  return {
    id, name, baseUrl: config.baseURL, model: config.model, responseMode: config.mode,
    timeoutSeconds: Math.round(config.timeoutMs / 1000),
    keyHint: config.apiKey.length >= 8 ? "····" + config.apiKey.slice(-4) : "····",
    billing: config.billing ?? undefined,
  };
}

// 浏览器只会拿到密钥的末四位。
export function modelSettings(): ModelSettings {
  return {
    active: activeModelId(),
    models: listModels().map(row => view(row.id, row.name, storedConfig(row))),
  };
}

export function parseModel(data: unknown, existing?: StoredModel): ModelInput | string {
  if (!isRecord(data)) return "模型配置格式无效。";
  const text = (key: string) => (typeof data[key] === "string" ? data[key].trim() : "");
  const name = text("name");
  const model = text("model");
  const baseUrl = normalizeBaseUrl(text("baseUrl"));
  const apiKey = text("apiKey") || existing?.apiKey || "";
  const timeoutSeconds = Number(data.timeoutSeconds);
  if (!name || name.length > modelLimits.name) return "请填写 40 字以内的名称。";
  if (!baseUrl || baseUrl.length > modelLimits.baseUrl) return "请填写完整的 HTTP 或 HTTPS 接口地址。";
  if (!model || model.length > modelLimits.model) return "请填写模型 ID。";
  if (!apiKey || apiKey.length > modelLimits.apiKey) return "请填写 API Key。";
  if (data.responseMode !== "stream" && data.responseMode !== "response") return "响应方式须为流式或一次性。";
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < modelLimits.minTimeout || timeoutSeconds > modelLimits.maxTimeout) {
    return "超时须为 5 到 180 秒之间的整数。";
  }
  let billing: ModelBilling | null = data.billing === undefined && existing?.baseUrl === baseUrl && existing.model === model
    ? existing.billing : null;
  if (isRecord(data.billing)) {
    const geminiTier = data.billing.geminiTier;
    const rate = data.billing.gateway;
    billing = {};
    if (geminiTier === "free" || geminiTier === "paid") billing.geminiTier = geminiTier;
    if (rate !== undefined) {
      if (!isRecord(rate)) return "网关费率格式无效。";
      const { source, currency, tier, effectiveFrom, input, output, cacheRead, cacheWrite, webCall } = rate;
      const billingModel = rate.model;
      const valid = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1e6;
      if (typeof source !== "string" || source.length > 2048 || !normalizeBaseUrl(source)?.startsWith("https://") ||
          typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency) ||
          typeof tier !== "string" || !tier.trim() || tier.length > 80 ||
          billingModel !== undefined && (typeof billingModel !== "string" || !billingModel.trim() || billingModel.length > modelLimits.model) ||
          typeof effectiveFrom !== "string" || !Number.isFinite(Date.parse(effectiveFrom)) || !valid(input) || !valid(output) ||
          [cacheRead, cacheWrite, webCall].some(value => value !== undefined && !valid(value))) {
        return "请填写网关费率来源、币种、档位、生效时间和有效的输入、输出单价。";
      }
      billing.gateway = { source, currency, tier: tier.trim(), effectiveFrom: new Date(effectiveFrom).toISOString(),
        model: typeof billingModel === "string" ? billingModel.trim() : undefined, input, output, cacheRead, cacheWrite, webCall } as GatewayRate;
    }
  }
  return { name, baseUrl, apiKey, model, responseMode: data.responseMode, timeoutSeconds, billing };
}

export function modelError(error: unknown, timedOut: boolean) {
  if (timedOut) return "模型响应超时，请重新发送。";
  if (error instanceof ModelRequestError) {
    if ([401, 403].includes(error.status ?? 0)) return "模型鉴权失败，请在设置中检查 API Key。";
    if (error.status === 404) return "模型或接口不存在，请在设置中检查接口地址和模型 ID。";
    if (error.status === 429) return "模型服务暂时限流，请稍后重试。";
    return error.message;
  }
  return "模型暂时无法完成回答，请检查模型配置或重新发送。";
}

// 按配置的响应方式发一条最短的消息，确认地址、密钥和模型 ID 都能用。
export async function testModel(config: ModelConfig, signal: AbortSignal): Promise<ModelTest> {
  const service = modelService(config);
  const limit = Math.min(config.timeoutMs, 30_000);
  const deadline = AbortSignal.timeout(limit);
  const abortSignal = AbortSignal.any([signal, deadline]);
  const payload = modelPayload(config, service, "这是连接测试。", [], "连接测试，请只回复 OK", [], false);
  const started = Date.now();
  const result = newModelResult();
  abortSignal.throwIfAborted();
  const usageId = startAiUsage(service.provider, config.model, started);
  let status: "success" | "error" | "timeout" | "cancelled" = "error";
  try {
    let reply = "";
    await callModel(service, payload, abortSignal, result, text => { reply += text; });
    status = "success";
    reply = reply.trim();
    return {
      ok: true, ms: Date.now() - started,
      message: reply ? "模型回复：" + reply.slice(0, 60) : "接口已响应，但没有返回正文。",
    };
  } catch (error) {
    status = deadline.aborted ? "timeout" : signal.aborted ? "cancelled" : "error";
    const message = deadline.aborted ? `连接超时，${Math.round(limit / 1000)} 秒内没有响应。`
      : modelError(error, false);
    return { ok: false, ms: Date.now() - started, message };
  } finally {
    finishAiUsage(usageId, { status, ...measureUsage(config, service, result, started, false) });
  }
}
// 通过 OpenAI 兼容协议的 GET {baseURL}/models 获取可用模型列表，绝不向日志输出 API Key。
export async function fetchModelCatalog(
  baseURL: string,
  apiKey: string,
  signal: AbortSignal,
): Promise<{ ok: true; models: CatalogModel[] } | { ok: false; status: number; error: string }> {
  const deadline = AbortSignal.timeout(15_000);
  const abortSignal = AbortSignal.any([signal, deadline]);
  const service = modelService({ baseURL, apiKey, model: "model", mode: "response", timeoutMs: 15000 });
  const endpoint = new URL(service.endpoint);
  endpoint.pathname = endpoint.pathname.replace(/\/(chat\/completions|responses|messages|models\/[^/]+)$/, "/models");

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "GET",
      headers: {
        ...service.headers,
        Accept: "application/json",
      },
      cache: "no-store",
      redirect: "error",
      signal: abortSignal,
    });
  } catch {
    return {
      ok: false,
      status: 502,
      error: deadline.aborted ? "获取模型列表超时（15 秒），请检查接口地址或仍可手动输入模型 ID。" : "无法连接接口地址，请检查网络或接口地址是否正确。",
    };
  }

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      return { ok: false, status: response.status, error: "接口鉴权失败，请检查 API Key 是否有效。" };
    }
    if (response.status === 404 || response.status === 405) {
      return { ok: false, status: response.status, error: "该服务未提供 /models 列表接口，请直接手动输入模型 ID。" };
    }
    if (response.status === 429) {
      return { ok: false, status: 429, error: "接口请求过于频繁（429），请稍后重试。" };
    }
    return { ok: false, status: response.status, error: `获取模型列表失败（HTTP ${response.status}），可手动输入模型 ID。` };
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, status: 502, error: "接口返回的不是有效 JSON（请确认接口地址已填写到 /v1）。" };
  }

  const rawList = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.data)
      ? payload.data
      : isRecord(payload) && Array.isArray(payload.models)
        ? payload.models
        : null;

  if (!rawList) {
    return { ok: false, status: 502, error: "接口返回结构不兼容 OpenAI /models 协议，请手动输入模型 ID。" };
  }

  const seen = new Set<string>();
  const models: CatalogModel[] = [];
  for (const item of rawList) {
    if (typeof item === "string" && item.trim()) {
      const id = item.trim().slice(0, modelLimits.model);
      if (!seen.has(id)) {
        seen.add(id);
        models.push({ id });
      }
      continue;
    }
    if (!isRecord(item)) continue;
    const rawId = typeof item.id === "string" ? item.id.trim() : typeof item.name === "string" ? item.name.trim() : "";
    if (!rawId) continue;
    const id = (service.protocol === "gemini" ? rawId.replace(/^models\//, "") : rawId).slice(0, modelLimits.model);
    if (seen.has(id)) continue;
    seen.add(id);
    const ownedBy = typeof item.owned_by === "string" && item.owned_by.trim() ? item.owned_by.trim().slice(0, 60) : undefined;
    models.push({ id, ownedBy });
  }

  models.sort((a, b) => a.id.localeCompare(b.id, "en"));
  return { ok: true, models };
}
