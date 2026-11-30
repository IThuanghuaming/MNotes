import type { ModelConfig } from "./ai-config";
import type { ModelResult, ModelService } from "./model-service";

export type UsageStatus = "running" | "success" | "error" | "cancelled" | "timeout";
type Rates = { input: number; output: number; cacheRead?: number; cacheWrite?: number; cacheWriteLong?: number; webCall?: number };
export type PriceKind = "gateway" | "official";
export type PriceSnapshot = Rates & { source: string; currency: string; tier: string; effectiveFrom: string; model: string; kind?: PriceKind };

const pricing = {
  DeepSeek: "https://api-docs.deepseek.com/quick_start/pricing/",
  OpenAI: "https://developers.openai.com/api/docs/pricing",
  Claude: "https://platform.claude.com/docs/en/about-claude/pricing",
  Gemini: "https://aistudio.google.com/docs/pricing",
};
const verifiedFrom = "2026-11-26T00:00:00Z";
const deepSeekToolChange = "2026-11-18T04:00:00Z";
const deepSeekRateChange = "2026-09-14T04:00:00Z";
const specialHolidays = [
  // 国办发明电〔2025〕7号、〔2026〕10号：放假区间。周末本身始终为非高峰。
  ["2026-01-01", "2026-01-03"], ["2026-02-15", "2026-02-23"],
  ["2026-04-04", "2026-04-06"], ["2026-05-01", "2026-05-05"],
  ["2026-06-19", "2026-06-21"], ["2026-09-25", "2026-09-27"], ["2026-10-01", "2026-10-07"],
  ["2027-01-01", "2027-01-03"], ["2027-02-05", "2027-02-13"],
  ["2027-04-03", "2027-04-05"], ["2027-05-01", "2027-05-05"],
  ["2027-06-09", "2027-06-09"], ["2027-09-15", "2027-09-15"], ["2027-10-01", "2027-10-07"],
];

function token(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function deepSeekTier(at: number) {
  const utc = new Date(at);
  const day = utc.getUTCDay();
  const hour = utc.getUTCHours();
  if (!day || day === 6 || !((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10))) return "off-peak";
  const chinaDate = new Date(at + 8 * 3600000).toISOString().slice(0, 10);
  if (!/^202[67]-/.test(chinaDate)) return null;
  return specialHolidays.some(([start, end]) => start <= chinaDate && chinaDate <= end) ? "off-peak" : "peak";
}

function usageParts(service: Pick<ModelService, "provider" | "protocol">, result: ModelResult) {
  const u = result.usage;
  if (service.protocol === "gemini") {
    const prompt = token(u.promptTokenCount);
    const toolInput = token(u.toolUsePromptTokenCount) ?? 0;
    const candidates = token(u.candidatesTokenCount);
    const thoughts = token(u.thoughtsTokenCount) ?? 0;
    return {
      input: prompt === null ? null : prompt + toolInput,
      output: candidates === null ? null : candidates + thoughts,
      total: token(u.totalTokenCount), read: token(u.cachedContentTokenCount) ?? 0, write: 0, writeLong: 0,
    };
  }
  if (service.protocol === "messages" && service.provider !== "DeepSeek") {
    const regular = token(u.input_tokens);
    const read = token(u.cache_read_input_tokens) ?? 0;
    const written = token(u.cache_creation_input_tokens) ?? 0;
    const writeLong = token(u.cache_creation?.ephemeral_1h_input_tokens) ?? 0;
    const output = token(u.output_tokens);
    const input = regular === null ? null : regular + read + written;
    return { input, output, total: input === null || output === null ? null : input + output, read, write: written - writeLong, writeLong };
  }
  const detail = (service.protocol === "responses" ? u.input_tokens_details : u.prompt_tokens_details) ?? {};
  const input = token(u.prompt_tokens ?? u.input_tokens);
  const output = token(u.completion_tokens ?? u.output_tokens);
  const read = token(u.prompt_cache_hit_tokens ?? u.cache_read_input_tokens ?? detail.cached_tokens);
  const written = token(u.cache_creation_input_tokens ?? detail.cache_write_tokens ?? detail.cache_creation_input_tokens) ?? 0;
  const writeLong = token(detail.cache_write_tokens_details?.ttl_12h_tokens) ?? 0;
  const splitInput = service.protocol === "messages" && input !== null ? input + (read ?? 0) + written : input;
  const total = token(u.total_tokens) ?? (splitInput === null || output === null ? null : splitInput + output);
  return { input: splitInput, output, total, read, write: written - writeLong, writeLong };
}

const openAiShort: Record<string, [number, number, number]> = {
  "gpt-6.2-astra": [8, 0.4, 40], "gpt-6.2-sol": [2, 0.1, 10], "gpt-6-astra": [10, 1, 50], "gpt-6.1-sol": [2, 0.1, 10],
};
const claudeStandard: Record<string, [number, number, number, number, number]> = {
  "claude-sonnet-4-6": [3, 0.3, 3.75, 6, 15], "claude-sonnet-4-5-20250929": [3, 0.3, 3.75, 6, 15],
  "claude-sonnet-4-20250514": [3, 0.3, 3.75, 6, 15], "claude-opus-4-20250514": [15, 1.5, 18.75, 30, 75],
};
const geminiStandard: Record<string, [number, number, number]> = {
  "gemini-2.5-flash": [0.30, 0.03, 2.50], "gemini-3.5-flash-lite": [0.30, 0.03, 2.50],
  "gemini-3.1-flash-lite": [0.25, 0.025, 1.50],
  "gemini-4-carbon": [2, 0.10, 10],
};
const carbonChange = "2026-12-01T00:00:00Z";
const modelAliases: Record<string, string> = {
  "devin/gpt-6-2-sol": "gpt-6.2-sol",
  "gpt-6-2-sol": "gpt-6.2-sol",
  "devin/gemini-4-carbon": "gemini-4-carbon",
};

const deepSeekFlashIds = ["deepseek-flash", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp", "DeepSeek-V4.1-Flash-1017"];
const deepSeekProIds = ["deepseek-v4-pro", "DeepSeek-V4-Pro-0813"];

function officialModel(id: string) {
  // These namespaces have a known mapping. An arbitrary gateway prefix is not a model identifier.
  if (Object.hasOwn(modelAliases, id)) return modelAliases[id];
  return id.replace(/^(?:models\/|openai\/(?=gpt-)|anthropic\/(?=claude-)|google\/(?=gemini-)|deepseek\/(?=deepseek-))/i, "");
}

function officialProvider(model: string) {
  if (Object.hasOwn(openAiShort, model)) return "OpenAI";
  if (Object.hasOwn(claudeStandard, model)) return "Claude";
  if (Object.hasOwn(geminiStandard, model)) return "Gemini";
  if (deepSeekFlashIds.includes(model) || deepSeekProIds.includes(model)) return "DeepSeek";
  return "";
}

function priceFor(config: Pick<ModelConfig, "model" | "billing">, service: Pick<ModelService, "provider" | "native" | "protocol">,
  result: ModelResult, at: number, tokens: ReturnType<typeof usageParts>): PriceSnapshot | null {
  const gateway = !service.native || service.provider === "OpenRouter";
  const rate = gateway ? config.billing?.gateway : undefined;
  if (rate) {
    const billingModel = rate.model ?? config.model;
    const returned = result.model ?? config.model;
    const canonical = officialModel(billingModel);
    const sameModel = returned === billingModel || officialProvider(canonical) && officialModel(returned) === canonical;
    if (at < Date.parse(rate.effectiveFrom) || !sameModel ||
        result.tier && result.tier !== rate.tier) return null;
    return { ...rate, model: billingModel, kind: "gateway" };
  }
  let model = officialModel(result.model || config.model);
  const vendor = officialProvider(model);
  if (!vendor || !gateway && service.provider !== vendor) return null;
  const provider = vendor;
  let tier = result.tier?.toLowerCase() ?? "standard";
  if (tier === "default") tier = "standard";
  let effectiveFrom = verifiedFrom;
  let rates: Rates;
  switch (provider) {
    case "DeepSeek": {
      effectiveFrom = deepSeekRateChange;
      const timeTier = deepSeekTier(at);
      if (!timeTier || at < Date.parse(effectiveFrom)) return null;
      if (tier !== "standard" && tier !== timeTier) return null;
      tier = timeTier;
      if (deepSeekFlashIds.includes(model)) {
        model = "deepseek-flash";
        rates = { input: .30, cacheRead: .006, output: 1.20 };
      } else if (deepSeekProIds.includes(model)) {
        rates = { input: 1.32, cacheRead: .044, output: 3.96 };
      } else return null;
      if (tier === "off-peak") {
        rates = { input: rates.input / 2, cacheRead: rates.cacheRead! / 2, output: rates.output / 2 };
      }
      if (at >= Date.parse(deepSeekToolChange)) rates.webCall = 0;
      break;
    }
    case "OpenAI": {
      const short = openAiShort[model];
      if (!short || !["standard", "batch", "flex", "priority", "fast", "ultrafast"].includes(tier) || tokens.input === null) return null;
      const long = tokens.input > 272000;
      const fast = tier === "fast" || tier === "priority";
      const version62 = model.startsWith("gpt-6.2-");
      if (tier === "flex" && version62) return null;
      const increase = "2027-03-01T08:00:00Z";
      if (tier === "ultrafast" && version62 && at >= Date.parse(increase)) effectiveFrom = increase;
      const multiplier = tier === "flex" || tier === "batch" ? .5 : fast ? 2 : tier === "ultrafast"
        ? version62 && at < Date.parse(increase) ? 3 : 6 : 1;
      const input = short[0] * multiplier * (long ? 2 : 1);
      rates = {
        input, cacheRead: short[1] * multiplier * (long ? 2 : 1), output: short[2] * multiplier * (long ? 1.5 : 1),
        cacheWrite: input * 1.25, cacheWriteLong: input * 2.5, webCall: .01,
      };
      tier = `${fast ? "fast" : tier} / ${long ? "long" : "short"}`;
      break;
    }
    case "Claude": {
      const standard = claudeStandard[model];
      if (!standard || tier !== "standard" || service.protocol !== "messages" || result.usage.inference_geo === "us" ||
          tokens.input === null || model !== "claude-sonnet-4-6" && tokens.input > 200000) return null;
      rates = { input: standard[0], cacheRead: standard[1], cacheWrite: standard[2], cacheWriteLong: standard[3], output: standard[4], webCall: 0 };
      break;
    }
    case "Gemini": {
      if (model === "gemini-4-carbon") {
        if (config.billing?.geminiTier === "free" || !["standard", "paid", "priority", "batch", "flex"].includes(tier)) return null;
        const multiplier = tier === "batch" || tier === "flex" ? .5 : tier === "priority" ? 1.8 : 1;
        const raised = at >= Date.parse(carbonChange);
        if (raised) effectiveFrom = carbonChange;
        const scale = multiplier * (raised ? 2 : 1);
        rates = { input: 2 * scale, cacheRead: .10 * scale, output: 10 * scale, webCall: 0 };
        tier = tier === "paid" ? "standard" : tier;
        break;
      }
      const paidTier = config.billing?.geminiTier;
      if (!paidTier || service.protocol !== "gemini" || tier !== "standard" && tier !== paidTier) return null;
      tier = paidTier;
      if (model === "gemini-2.5-flash" && at >= Date.parse(carbonChange)) return null;
      const standard = geminiStandard[model];
      if (!standard) return null;
      rates = paidTier === "free"
        ? { input: 0, output: 0, webCall: 0 }
        : { input: standard[0], cacheRead: standard[1], output: standard[2], webCall: 0 };
      break;
    }
    default: return null;
  }
  return at >= Date.parse(effectiveFrom)
    ? { ...rates, source: pricing[provider], currency: "USD", tier, effectiveFrom, model, kind: "official" }
    : null;
}

export function measureUsage(config: Pick<ModelConfig, "model" | "billing">,
  service: Pick<ModelService, "provider" | "native" | "protocol">, result: ModelResult, at: number, useWeb: boolean) {
  const tokens = usageParts(service, result);
  const { input, output, total, write, writeLong } = tokens;
  const price = priceFor(config, service, result, at, tokens);
  const openAi = price?.kind === "official" && Object.hasOwn(openAiShort, price.model);
  const webCalls = openAi && useWeb ? result.billableWebSearches : result.webCalls;
  const readRequired = service.provider === "DeepSeek" || price?.kind === "official" && price.source === pricing.DeepSeek ||
    price?.cacheRead !== undefined && price.cacheRead !== price.input && (!openAi || (input ?? 0) >= 1024);
  const read = tokens.read ?? (readRequired ? null : 0);
  let amount: number | null = null;
  if (price && result.completed && input !== null && output !== null && read !== null &&
      (total === null || total === input + output) &&
      write >= 0 && input >= read + write + writeLong &&
      (!read || price.cacheRead !== undefined) && (!write || price.cacheWrite !== undefined) &&
      (!writeLong || price.cacheWriteLong !== undefined) && (!useWeb || price.webCall !== undefined && webCalls != null)) {
    const u = result.usage;
    const miss = input - read - write - writeLong;
    const declaredMiss = token(u.prompt_cache_miss_tokens);
    if (declaredMiss === null || declaredMiss === miss) {
      amount = (miss * price.input + read * (price.cacheRead ?? 0) + write * (price.cacheWrite ?? 0) +
        writeLong * (price.cacheWriteLong ?? 0) + output * price.output) / 1e6 +
        (webCalls ?? 0) * (price.webCall ?? 0);
    }
  }
  return {
    model: result.model ?? config.model, tier: price?.tier ?? result.tier ?? null,
    input, output, total, amount, price, usage: Object.keys(result.usage).length ? result.usage : null,
  };
}

export function estimateLegacyGatewayUsage(row: {
  provider: string; model: string; requestedModel: string; at: number; tier: string | null;
  usage: Record<string, unknown> | null; input: number | null; output: number | null; total: number | null;
}) {
  // The legacy gateway Chat Completions path never enabled a web tool. Responses
  // records lack call-count metadata and cannot reliably reconstruct tool charges.
  if (!row.usage || (row.provider !== "OpenRouter" && ["OpenAI", "DeepSeek", "Claude", "Gemini"].includes(row.provider)) ||
      token(row.usage.prompt_tokens) === null || token(row.usage.completion_tokens) === null) return;
  const estimate = measureUsage({ model: row.requestedModel },
    { native: false, provider: row.provider, protocol: "chat" },
    { model: row.model, tier: row.tier ?? undefined, usage: row.usage, completed: true,
      sources: new Map(), readUrls: new Set(), webCalls: 0 }, row.at, false);
  if (estimate.input === row.input && estimate.output === row.output && estimate.total === row.total &&
      estimate.amount !== null && estimate.price) return estimate;
}
