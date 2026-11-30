import { listFolders } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 桌面版启动器的就绪检查：确认响应来自本次启动的服务实例，并且笔记库可以打开。网页版不提供该接口。
export function GET() {
  const instance = process.env.MNOTES_DESKTOP_INSTANCE;
  if (!instance) return new Response(null, { status: 404 });
  const headers = { "Cache-Control": "no-store" };
  try {
    listFolders();
  } catch (error) {
    const detail = error instanceof Error ? error.message.slice(0, 300) : "";
    return Response.json({ app: "mnotes", instance, database: "error", detail }, { status: 500, headers });
  }
  return Response.json({ app: "mnotes", instance, database: "ok" }, { headers });
}
