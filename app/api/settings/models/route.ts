import { modelConfig, modelSettings, parseModel } from "@/lib/ai-config";
import { createModel, writeSetting } from "@/lib/db";
import { isRecord, readJson } from "@/lib/read-json";

export const runtime = "nodejs";
const noStore = { headers: { "Cache-Control": "no-store" } };

export function GET() {
  return Response.json(modelSettings(), noStore);
}

export async function POST(request: Request) {
  let data: unknown;
  try {
    data = await readJson(request, 16 * 1024);
  } catch {
    return Response.json({ error: "模型配置格式无效。" }, { status: 400 });
  }
  const input = parseModel(data);
  if (typeof input === "string") return Response.json({ error: input }, { status: 400 });
  createModel(input);
  return Response.json(modelSettings(), { status: 201 });
}

// 切换助手当前使用的模型。
export async function PUT(request: Request) {
  let data: unknown;
  try {
    data = await readJson(request, 1024);
  } catch {
    return Response.json({ error: "请求格式无效。" }, { status: 400 });
  }
  const id = isRecord(data) && typeof data.active === "string" ? data.active : "";
  if (!modelConfig(id)) return Response.json({ error: "找不到这个模型配置。" }, { status: 404 });
  writeSetting("activeModel", id);
  return Response.json(modelSettings());
}
