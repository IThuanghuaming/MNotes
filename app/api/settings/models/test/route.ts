import { modelConfig, parseModel, testModel } from "@/lib/ai-config";
import { getModel } from "@/lib/db";
import { isRecord, readJson } from "@/lib/read-json";

export const runtime = "nodejs";

// 传 id 测试已保存的配置；同时传表单字段时测试尚未保存的改动，密钥留空则沿用已保存的密钥。
export async function POST(request: Request) {
  let data: unknown;
  try {
    data = await readJson(request, 16 * 1024);
  } catch {
    return Response.json({ error: "请求格式无效。" }, { status: 400 });
  }
  if (!isRecord(data)) return Response.json({ error: "请求格式无效。" }, { status: 400 });
  const id = typeof data.id === "string" ? data.id : "";
  if (typeof data.baseUrl !== "string") {
    const config = modelConfig(id);
    return config
      ? Response.json(await testModel(config, request.signal))
      : Response.json({ error: "找不到这个模型配置。" }, { status: 404 });
  }
  const input = parseModel({ name: "连接测试", ...data }, id ? getModel(id) : undefined);
  if (typeof input === "string") return Response.json({ error: input }, { status: 400 });
  return Response.json(await testModel({
    baseURL: input.baseUrl, apiKey: input.apiKey, model: input.model,
    mode: input.responseMode === "response" ? "response" : "stream",
    timeoutMs: input.timeoutSeconds * 1000,
    billing: input.billing,
  }, request.signal));
}
