import { fetchModelCatalog, modelConfig, normalizeBaseUrl } from "@/lib/ai-config";
import { getModel } from "@/lib/db";
import { modelLimits } from "@/lib/models";
import { isRecord, readJson } from "@/lib/read-json";

export const runtime = "nodejs";

export async function POST(request: Request) {
  let data: unknown;
  try {
    data = await readJson(request, 16 * 1024);
  } catch {
    return Response.json({ error: "请求格式无效。" }, { status: 400 });
  }
  if (!isRecord(data)) {
    return Response.json({ error: "请求格式无效。" }, { status: 400 });
  }

  const id = typeof data.id === "string" ? data.id.trim() : "";
  const rawBaseUrl = typeof data.baseUrl === "string" ? data.baseUrl.trim() : "";
  const rawApiKey = typeof data.apiKey === "string" ? data.apiKey.trim() : "";

  let baseURL = "";
  let apiKey = "";

  if (!rawBaseUrl && id) {
    const config = modelConfig(id);
    if (!config) return Response.json({ error: "找不到这个模型配置。" }, { status: 404 });
    baseURL = config.baseURL;
    apiKey = config.apiKey;
  } else {
    baseURL = normalizeBaseUrl(rawBaseUrl);
    const existing = id ? getModel(id) : undefined;
    // 若修改了接口地址，且未重新填写 API Key，只有接口地址与原保存地址一致时才复用旧密钥，防止把旧密钥发往新第三方地址。
    apiKey = rawApiKey || (existing && existing.baseUrl === baseURL ? existing.apiKey : "");
  }

  if (!baseURL || baseURL.length > modelLimits.baseUrl) {
    return Response.json({ error: "请先填写完整的 HTTP 或 HTTPS 接口地址（例如 https://api.example.com/v1）。" }, { status: 400 });
  }
  if (!apiKey || apiKey.length > modelLimits.apiKey) {
    return Response.json({ error: "请先填写 API Key 后再获取模型列表。" }, { status: 400 });
  }

  const result = await fetchModelCatalog(baseURL, apiKey, request.signal);
  if (!result.ok) {
    return Response.json({ error: result.error }, { status: result.status >= 400 && result.status < 600 ? result.status : 502 });
  }
  return Response.json({ models: result.models }, { headers: { "Cache-Control": "no-store" } });
}
