import { queryAiUsage } from "@/lib/db";

export const runtime = "nodejs";

const localDay = (date: Date) => new Intl.DateTimeFormat("sv-SE").format(date);

function buildBuckets(from: number, until: number) {
  const days = Math.max(1, Math.round((until - from) / 86400000));
  const stride = Math.max(1, Math.ceil(days / 31));
  const count = Math.ceil(days / stride);
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(from);
    date.setDate(date.getDate() + index * stride);
    return {
      at: +date,
      label: localDay(date),
      axis: `${date.getMonth() + 1}/${date.getDate()}`,
    };
  });
}

export function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const from = Number(params.get("from"));
  const until = Number(params.get("until"));
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(until) || from <= 0 || until <= from) {
    return Response.json({ error: "日期范围无效。" }, { status: 400 });
  }
  const pageRaw = params.get("page");
  const pageSizeRaw = params.get("pageSize");
  const page = pageRaw === null ? 1 : Number(pageRaw);
  const pageSize = pageSizeRaw === null ? 30 : Number(pageSizeRaw);
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    return Response.json({ error: "分页参数无效。" }, { status: 400 });
  }
  const provider = params.get("provider")?.trim() || "";
  const model = params.get("model")?.trim() || "";
  const callsOnly = params.get("scope") === "calls";

  const result = queryAiUsage({
    from,
    until,
    provider,
    model,
    page,
    pageSize,
    buckets: callsOnly ? undefined : buildBuckets(from, until),
    callsOnly,
  });

  return Response.json(result, { headers: { "Cache-Control": "no-store" } });
}
