import { readStats } from "@/lib/db";

export const runtime = "nodejs";

export function GET(request: Request) {
  const days = new URL(request.url).searchParams.get("days") === "30" ? 30 : 7;
  return Response.json(readStats(days), { headers: { "Cache-Control": "no-store" } });
}
