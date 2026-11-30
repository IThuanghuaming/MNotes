import { modelSettings, parseModel } from "@/lib/ai-config";
import { deleteModel, getModel, updateModel } from "@/lib/db";
import { readJson } from "@/lib/read-json";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, { params }: Context) {
  let data: unknown;
  try {
    data = await readJson(request, 16 * 1024);
  } catch {
    return Response.json({ error: "模型配置格式无效。" }, { status: 400 });
  }
  const { id } = await params;
  const existing = getModel(id);
  if (!existing) return Response.json({ error: "找不到这个模型配置。" }, { status: 404 });
  const input = parseModel(data, existing);
  if (typeof input === "string") return Response.json({ error: input }, { status: 400 });
  updateModel(id, input);
  return Response.json(modelSettings());
}

export async function DELETE(_request: Request, { params }: Context) {
  const { id } = await params;
  return deleteModel(id)
    ? Response.json(modelSettings())
    : Response.json({ error: "找不到这个模型配置。" }, { status: 404 });
}
