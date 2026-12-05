import { chatPage, getNote, saveChatTurn } from "@/lib/db";
import { readJson, isRecord } from "@/lib/read-json";

type Context = { params: Promise<{ id: string }> };
export async function GET(request: Request, ctx: Context) {
  const { id } = await ctx.params;
  if (!getNote(id)) return new Response(null, { status: 404 });
  const before = Number(new URL(request.url).searchParams.get("before") || Number.MAX_SAFE_INTEGER);
  if (!Number.isSafeInteger(before)) return new Response(null, { status: 400 });
  return Response.json(chatPage(id, before), { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(request: Request, ctx: Context) {
  const { id } = await ctx.params;
  const turn = await readJson(request, 512 * 1024).catch(() => null);
  if (!isRecord(turn) || typeof turn.id !== "string" || turn.id.length > 100 ||
      typeof turn.prompt !== "string" || typeof turn.answer !== "string" ||
      (turn.quote !== undefined && typeof turn.quote !== "string") ||
      (turn.selection !== undefined && typeof turn.selection !== "string") ||
      !Array.isArray(turn.sources) || !turn.sources.every(source => isRecord(source) &&
        typeof source.url === "string" && (source.url.startsWith("https://") || source.url.startsWith("http://")) && typeof source.title === "string") ||
      (turn.files !== undefined && (!Array.isArray(turn.files) || !turn.files.every(file =>
        isRecord(file) && typeof file.name === "string" && typeof file.mime === "string"))) ||
      (turn.web !== undefined && (!Array.isArray(turn.web) || !turn.web.every(item =>
        isRecord(item) && typeof item.url === "string" && typeof item.status === "string"))))
    return new Response(null, { status: 400 });
  if (!getNote(id)) return new Response(null, { status: 404 });
  saveChatTurn(id, turn.id, JSON.stringify(turn), new URL(request.url).searchParams.has("legacy"));
  return new Response(null, { status: 204 });
}
