"use client";

import { Activity, ChevronLeft, ChevronRight, Coins, FileText, FolderClosed, PenLine, RefreshCw, Type } from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { untitled, type Stats } from "@/lib/note";
import type { AiUsageBucket, AiUsageCallRow, AiUsagePagination, AiUsageSummary } from "@/lib/db";
import type { UsageStatus } from "@/lib/ai-usage";
import { dayKey, GalaxyDateRange, type DateRange } from "./galaxy-calendar";
import { GalaxySegmented, GalaxySelect, GalaxySurfaceButton } from "./galaxy-ui";
import { useContentTransition } from "./use-content-transition";

type Range = "7" | "30";
type Point = { label: string; value: number; axis?: string };
type Metric = "created" | "edits" | "requests" | "tokens";

type AiUsageFullData = {
  calls: AiUsageCallRow[];
  pagination: AiUsagePagination;
  providers: string[];
  models: string[];
  selectedProvider: string;
  selectedModel: string;
  summary: AiUsageSummary;
  buckets: AiUsageBucket[];
};

type AiUsageCallsOnlyData = {
  calls: AiUsageCallRow[];
  pagination: AiUsagePagination;
};

const PAGE_SIZE = 30;
const number = new Intl.NumberFormat("zh-CN");
const shades = [
  "var(--shade-1)",
  "var(--shade-2)",
  "var(--shade-3)",
  "var(--shade-4)",
  "var(--shade-5)",
  "var(--shade-6)",
  "var(--shade-7)",
];

let cachedStatsSnapshot: Stats | undefined;
let cachedAiUsageSnapshot: AiUsageFullData | undefined;

// 纵轴上限取整到便于阅读的数值，并保证中间刻度是整数。
function ceiling(max: number) {
  if (max <= 4) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 3, 4, 6, 8, 10].map(step => step * magnitude).find(value => value >= max)!;
}

function UpdatingBadge({ label = "更新中…" }: { label?: string }) {
  return (
    <span className="section-updating" role="status" aria-live="polite">
      <RefreshCw size={13} className="gx-spin" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

function Stat({
  icon,
  label,
  value,
  note,
  metric,
}: {
  icon: ReactNode;
  label: string;
  value: number;
  note: string;
  metric?: Metric;
}) {
  return (
    <section className="gx-card stat-card" data-metric={metric}>
      <span className="stat-icon">{icon}</span>
      <div>
        <p>{label}</p>
        <strong>{number.format(value)}</strong>
        <small>{note}</small>
      </div>
    </section>
  );
}

function Trend({
  title,
  total,
  unit,
  kind,
  points,
  metric,
}: {
  title: string;
  total: number;
  unit: string;
  kind: "bar" | "area";
  points: Point[];
  metric: Metric;
}) {
  const [readout, setReadout] = useState<string>();
  const safePoints = points.length ? points : [{ label: "-", value: 0 }];
  const top = ceiling(Math.max(...safePoints.map(point => point.value)));
  const every = Math.max(1, Math.ceil(safePoints.length / 8));
  const columns = { gridTemplateColumns: `repeat(${safePoints.length}, minmax(0, 1fr))` };
  const x = (index: number) => ((index + 0.5) / safePoints.length) * 100;
  const line = safePoints
    .map((point, index) => `${index ? "L" : "M"}${x(index)} ${100 - (point.value / top) * 100}`)
    .join(" ");

  return (
    <section className="gx-card chart-card" data-metric={metric}>
      <header className="card-header">
        <h3>
          <span className="chart-key" aria-hidden="true" />
          {title}
        </h3>
        <strong>
          {number.format(total)}
          <small>{unit}</small>
        </strong>
      </header>
      <div className="chart" role="img" aria-label={`${title}，共 ${total} ${unit}`}>
        <div className="chart-scale" aria-hidden="true">
          <span>{top}</span>
          <span>{top / 2}</span>
          <span>0</span>
        </div>
        <div className="chart-plot">
          {kind === "area" && (
            <svg className="chart-area" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <path className="chart-area-fill" d={`${line} L${x(safePoints.length - 1)} 100 L${x(0)} 100 Z`} />
              <path className="chart-area-line" d={line} vectorEffect="non-scaling-stroke" />
            </svg>
          )}
          <div className="chart-columns" style={columns}>
            {safePoints.map(point => (
              <div
                className="chart-column"
                key={point.label}
                data-readout={readout === point.label || undefined}
                style={{ "--value": `${(point.value / top) * 100}%` } as CSSProperties}
                onPointerUp={event => {
                  if (event.pointerType === "touch") {
                    setReadout(current => (current === point.label ? undefined : point.label));
                  }
                }}
              >
                {kind === "area" ? <i className="chart-dot" /> : point.value > 0 && <i className="chart-bar" />}
                <span className="chart-tip">
                  <span className="chart-tip-head">
                    <i className="chart-tip-dot" aria-hidden="true" />
                    {point.label}
                  </span>
                  <b>
                    {number.format(point.value)} {unit}
                  </b>
                </span>
              </div>
            ))}
          </div>
        </div>
        <div className="chart-axis" aria-hidden="true" style={columns}>
          {safePoints.map((point, index) => {
            const fromEnd = safePoints.length - 1 - index;
            return (
              <span key={point.label} data-compact-label={fromEnd % (every * 2) === 0 || undefined}>
                {fromEnd % every === 0 ? (point.axis ?? point.label) : ""}
              </span>
            );
          })}
        </div>
      </div>
      <details className="chart-data">
        <summary aria-label={`${title}明细数据`}>明细数据</summary>
        <div className="chart-data-scroll" role="region" aria-label={`${title}数据表`} tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th scope="col">日期</th>
                <th scope="col">
                  <span className="chart-th-metric">
                    <i className="chart-tip-dot" aria-hidden="true" />
                    {title}（{unit}）
                  </span>
                </th>
              </tr>
            </thead>
            <tbody>
              {safePoints.map(point => (
                <tr key={point.label}>
                  <th scope="row">{point.label}</th>
                  <td>{number.format(point.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

const time = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" });
const callStatuses: Record<UsageStatus, string> = {
  running: "进行中",
  success: "成功",
  error: "失败",
  cancelled: "已取消",
  timeout: "超时",
};

const moneyDisplay = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const costText = (amount: number, currency: string) => `${moneyDisplay.format(amount)} ${currency}`;

function AiUsage() {
  const [range, setRange] = useState<Range | "custom">("7");
  const [customRange, setCustomRange] = useState<DateRange>();
  const [provider, setProvider] = useState("");
  const [model, setModel] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<AiUsageFullData | undefined>(cachedAiUsageSnapshot);
  const [appliedQuery, setAppliedQuery] = useState("");
  const contentRef = useContentTransition<HTMLDivElement>(data?.summary);
  const [updating, setUpdating] = useState(false);
  const [pageLoading, setPageLoading] = useState(false);
  const [error, setError] = useState("");
  const [pageError, setPageError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const filterSeqRef = useRef(0);
  const pageSeqRef = useRef(0);
  const pageAbortRef = useRef<AbortController | null>(null);

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const fromDate = range === "custom" ? new Date(`${customRange?.start ?? ""}T00:00:00`) : new Date(today);
  const untilDate = range === "custom" ? new Date(`${customRange?.end ?? ""}T00:00:00`) : new Date(today);
  if (range !== "custom") fromDate.setDate(fromDate.getDate() - Number(range) + 1);
  untilDate.setDate(untilDate.getDate() + 1);
  const fromMs = +fromDate;
  const untilMs = +untilDate;
  const validRange = Number.isFinite(fromMs) && Number.isFinite(untilMs) && fromMs < untilMs;

  const baseFilterQuery = validRange
    ? (() => {
        const qs = new URLSearchParams({
          from: String(fromMs),
          until: String(untilMs),
          pageSize: String(PAGE_SIZE),
        });
        if (provider) qs.set("provider", provider);
        if (model) qs.set("model", model);
        return qs.toString();
      })()
    : "";

  useEffect(() => {
    pageAbortRef.current?.abort();
    setPageLoading(false);
    setPageError("");

    if (!baseFilterQuery) {
      filterSeqRef.current++;
      setUpdating(false);
      setError("");
      return;
    }

    const seq = ++filterSeqRef.current;
    const controller = new AbortController();
    setUpdating(true);
    setError("");

    fetch(`/api/stats/ai?${baseFilterQuery}&page=1`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(reply => (reply.ok ? (reply.json() as Promise<AiUsageFullData>) : Promise.reject(new Error(String(reply.status)))))
      .then(payload => {
        if (controller.signal.aborted || seq !== filterSeqRef.current) return;
        cachedAiUsageSnapshot = payload;
        setData(payload);
        setAppliedQuery(baseFilterQuery);
        setPage(payload.pagination.page);
        setUpdating(false);
        setError("");
      })
      .catch(() => {
        if (controller.signal.aborted || seq !== filterSeqRef.current) return;
        setUpdating(false);
        setError("读取失败");
      });

    return () => controller.abort();
  }, [baseFilterQuery, attempt]);

  function loadPage(nextPage: number) {
    if (!baseFilterQuery || !data) return;
    const clamped = Math.min(Math.max(1, nextPage), data.pagination.totalPages);
    if (clamped === data.pagination.page && !pageError) return;

    pageAbortRef.current?.abort();
    const controller = new AbortController();
    pageAbortRef.current = controller;
    const seq = ++pageSeqRef.current;

    const qs = new URLSearchParams(baseFilterQuery);
    if (data.selectedProvider) qs.set("provider", data.selectedProvider);
    else qs.delete("provider");
    if (data.selectedModel) qs.set("model", data.selectedModel);
    else qs.delete("model");
    qs.set("page", String(clamped));
    qs.set("scope", "calls");

    setPage(clamped);
    setPageLoading(true);
    setPageError("");

    fetch(`/api/stats/ai?${qs.toString()}`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(reply => (reply.ok ? (reply.json() as Promise<AiUsageCallsOnlyData>) : Promise.reject(new Error(String(reply.status)))))
      .then(payload => {
        if (controller.signal.aborted || seq !== pageSeqRef.current) return;
        setData(current => {
          if (!current) return current;
          const updated = { ...current, calls: payload.calls, pagination: payload.pagination };
          cachedAiUsageSnapshot = updated;
          return updated;
        });
        setPage(payload.pagination.page);
        setPageLoading(false);
      })
      .catch(() => {
        if (controller.signal.aborted || seq !== pageSeqRef.current) return;
        setPage(data.pagination.page);
        setPageLoading(false);
        setPageError("翻页读取失败，已保留当前页记录。");
      });
  }

  const providers = data?.providers ?? [];
  const selectedProvider = appliedQuery === baseFilterQuery ? data?.selectedProvider ?? provider : provider;
  const models = data?.models ?? [];
  const selectedModel = appliedQuery === baseFilterQuery ? data?.selectedModel ?? model : model;
  const summary = data?.summary;
  const buckets = data?.buckets ?? [];
  const calls = data?.calls ?? [];
  const pagination = data?.pagination ?? { page: 1, pageSize: PAGE_SIZE, totalCalls: 0, totalPages: 1 };
  const tokenText = (value: number | null) => (value === null ? "未知" : number.format(value));

  const startRow = pagination.totalCalls ? (pagination.page - 1) * pagination.pageSize + 1 : 0;
  const endRow = pagination.totalCalls ? Math.min(startRow + Math.max(calls.length, 1) - 1, pagination.totalCalls) : 0;
  const displayedPage = pageLoading ? page : pagination.page;

  return (
    <section className="ai-usage" aria-label="AI 用量与费用" aria-busy={updating || pageLoading || undefined}>
      <header className="section-header">
        <div className="section-heading-row">
          <h2>AI 用量与费用</h2>
          {updating && data && <UpdatingBadge label="更新中…" />}
        </div>
        <GalaxySegmented
          label="AI 用量日期范围"
          value={range}
          onChange={value => {
            if (value === range) return;
            if (value === "custom") {
              const date = dayKey(new Date());
              setCustomRange({ start: date, end: date });
              setProvider("");
              setModel("");
            }
            setRange(value);
            setPage(1);
          }}
          options={[
            { value: "7", label: "近 7 天" },
            { value: "30", label: "近 30 天" },
            { value: "custom", label: "自定义" },
          ]}
        />
      </header>

      <div className="ai-usage-filters">
        {range === "custom" && (
          <GalaxyDateRange
            label="日期范围"
            value={customRange}
            onChange={next => {
              setCustomRange(next);
              setPage(1);
            }}
          />
        )}
        <GalaxySelect
          ariaLabel="服务商"
          value={selectedProvider}
          options={[{ value: "", label: "全部服务商" }, ...providers.map(item => ({ value: item, label: item }))]}
          onChange={next => {
            setProvider(next);
            setModel("");
            setPage(1);
          }}
        />
        <GalaxySelect
          ariaLabel="模型"
          value={selectedModel}
          options={[{ value: "", label: "全部模型" }, ...models.map(item => ({ value: item, label: item }))]}
          onChange={next => {
            setModel(next);
            setPage(1);
          }}
        />
      </div>

      {!validRange && <p className="gx-card card-empty">请选择有效的起止日期。</p>}

      {validRange && error && (
        <p className="inline-error" role="alert">
          {data ? "更新 AI 用量失败，已保留上次成功读取的数据。" : "读取 AI 用量失败。"}{" "}
          <button type="button" className="text-button" onClick={() => setAttempt(value => value + 1)}>
            重试
          </button>
        </p>
      )}

      {validRange && !data && !error && (
        <p className="gx-card card-empty ai-loading-placeholder" role="status">
          正在读取 AI 用量…
        </p>
      )}

      {validRange && data && summary && (
        <div ref={contentRef} className="ai-usage-content" data-updating={updating || undefined}>
          <div className="stat-grid ai-stat-grid">
            <Stat icon={<Activity size={18} />} label="请求次数" value={summary.calls} note="含连接测试" metric="requests" />
            {(["input", "output", "total"] as const).map((key, index) => (
              <section
                className="gx-card stat-card ai-stat"
                key={key}
                data-metric={key === "total" ? "tokens" : undefined}
              >
                <span className="stat-icon">
                  <Type size={18} />
                </span>
                <div>
                  <p>{["输入 Token", "输出 Token", "总 Token"][index]}</p>
                  <strong>
                    {tokenText(summary.missing[key] > 0 && summary.missing[key] === summary.calls ? null : summary[key])}
                  </strong>
                  {summary.missing[key] > 0 && <small>{summary.missing[key]} 笔未知</small>}
                </div>
              </section>
            ))}
            <section className="gx-card stat-card ai-stat">
              <span className="stat-icon">
                <Coins size={18} />
              </span>
              <div>
                <p>预估费用</p>
                <strong>
                  {summary.costs.length
                    ? [...new Set(summary.costs.map(cost => cost.currency))].map(currency => {
                      const costs = summary.costs.filter(cost => cost.currency === currency);
                      return <span key={currency}>{costText(costs.reduce((sum, cost) => sum + cost.amount, 0), currency)}</span>;
                    })
                    : summary.missing.amount
                      ? "费用未知"
                      : "—"}
                </strong>
                {[...new Set(summary.costs.map(cost => cost.kind))].map(kind =>
                  <small key={kind}>{kind === "official" ? "官方费率估算" : "网关费率"}</small>)}
                {summary.missing.amount > 0 && <small>{summary.missing.amount} 笔费用未知</small>}
              </div>
            </section>
          </div>

          <div className="trend-stack">
            <Trend
              title="请求次数趋势"
              unit="次"
              kind="bar"
              metric="requests"
              total={summary.calls}
              points={buckets.map(item => ({ label: item.label, axis: item.axis, value: item.calls }))}
            />
            <Trend
              title="已知 Token 趋势"
              unit="Token"
              kind="area"
              metric="tokens"
              total={summary.total}
              points={buckets.map(item => ({ label: item.label, axis: item.axis, value: item.tokens }))}
            />
          </div>

          <section className="gx-card list-card ai-call-list" data-updating={pageLoading || undefined}>
            <header className="card-header">
              <div className="card-title-row">
                <h3>调用记录</h3>
                {pageLoading && <UpdatingBadge label="换页中…" />}
              </div>
            </header>

            {pageError && (
              <p className="inline-error ai-page-error" role="alert">
                {pageError}{" "}
                <button type="button" className="text-button" onClick={() => loadPage(page)}>
                  重试
                </button>
              </p>
            )}

            {pagination.totalCalls > 0 ? (
              <>
                <div className="ai-call-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>时间</th>
                        <th>服务商 / 模型</th>
                        <th>状态</th>
                        <th>输入 / 输出 / 总 Token</th>
                        <th>费用 / 费率</th>
                      </tr>
                    </thead>
                    <tbody>
                      {calls.map(call => (
                        <tr key={call.id}>
                          <td>{time.format(call.at)}</td>
                          <td>
                            {call.provider}
                            <br />
                            {call.model}
                          </td>
                          <td>{callStatuses[call.status]}</td>
                          <td>
                            {tokenText(call.input)} / {tokenText(call.output)} / {tokenText(call.total)}
                          </td>
                          <td>
                            <span>{call.amount === null || !call.price ? "费用未知" : costText(call.amount, call.price.currency)}</span>
                            {call.price && (
                              <details>
                                <summary>{(call.price.kind ?? (["OpenAI", "DeepSeek", "Claude", "Gemini"].includes(call.provider) ? "official" : "gateway")) === "official"
                                  ? "官方费率估算" : "网关费率"} · {call.price.tier}</summary>
                                <a href={call.price.source} target="_blank" rel="noreferrer">
                                  价格来源
                                </a>
                                <p>
                                  {call.price.model} · {call.price.currency} / 百万 Token
                                </p>
                                <p>
                                  输入 {call.price.input} · 输出 {call.price.output}
                                  {call.price.cacheRead !== undefined && ` · 缓存读取 ${call.price.cacheRead}`}
                                  {call.price.cacheWrite !== undefined && ` · 缓存写入 ${call.price.cacheWrite}`}
                                  {call.price.cacheWriteLong !== undefined && ` · 长时缓存写入 ${call.price.cacheWriteLong}`}
                                </p>
                                {call.price.webCall !== undefined && (
                                  <p>
                                    工具每次 {call.price.webCall} {call.price.currency}
                                  </p>
                                )}
                                <p>生效时间 {time.format(new Date(call.price.effectiveFrom))}</p>
                              </details>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <footer className="ai-pagination" aria-label="调用记录分页">
                  <span className="ai-pagination-range">
                    第 {number.format(startRow)}–{number.format(endRow)} 条，共 {number.format(pagination.totalCalls)} 条
                  </span>
                  <div className="ai-pagination-controls">
                    <GalaxySurfaceButton
                      type="button"
                      className="ai-page-btn"
                      disabled={pagination.page <= 1 || pageLoading || updating}
                      onClick={() => loadPage(pagination.page - 1)}
                    >
                      <ChevronLeft size={15} aria-hidden="true" />
                      上一页
                    </GalaxySurfaceButton>
                    <span className="ai-pagination-status" aria-live="polite">
                      第 <strong>{displayedPage}</strong> / {pagination.totalPages} 页
                    </span>
                    <GalaxySurfaceButton
                      type="button"
                      className="ai-page-btn"
                      disabled={pagination.page >= pagination.totalPages || pageLoading || updating}
                      onClick={() => loadPage(pagination.page + 1)}
                    >
                      下一页
                      <ChevronRight size={15} aria-hidden="true" />
                    </GalaxySurfaceButton>
                  </div>
                </footer>
              </>
            ) : (
              <p className="card-empty">此日期范围没有 AI 调用。</p>
            )}
          </section>
        </div>
      )}
    </section>
  );
}

export function Dashboard({ onOpen }: { onOpen: (id: string) => void }) {
  const [range, setRange] = useState<Range>("7");
  const [stats, setStats] = useState<Stats | undefined>(cachedStatsSnapshot);
  const contentRef = useContentTransition<HTMLDivElement>(stats);
  const [updating, setUpdating] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const statsSeqRef = useRef(0);

  useEffect(() => {
    const seq = ++statsSeqRef.current;
    const abort = new AbortController();
    setUpdating(true);
    fetch(`/api/stats?days=${range}`, { signal: abort.signal, cache: "no-store" })
      .then(response => (response.ok ? (response.json() as Promise<Stats>) : Promise.reject()))
      .then(data => {
        if (abort.signal.aborted || seq !== statsSeqRef.current) return;
        cachedStatsSnapshot = data;
        setStats(data);
        setUpdating(false);
        setFailed(false);
      })
      .catch(() => {
        if (abort.signal.aborted || seq !== statsSeqRef.current) return;
        setUpdating(false);
        setFailed(true);
      });
    return () => abort.abort();
  }, [range, attempt]);

  const label = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
  const groups = stats?.byFolder.filter(folder => folder.notes > 0) ?? [];

  return (
    <main className="page" aria-label="看板">
      <div className="page-inner">
        <header className="page-header">
          <h1>看板</h1>
        </header>
        <section className="dashboard-activity" aria-labelledby="mnotes-note-activity" aria-busy={updating || undefined}>
          <header className="section-header">
            <div className="section-heading-row">
              <h2 id="mnotes-note-activity">笔记活动</h2>
              {updating && stats && <UpdatingBadge label="更新中…" />}
            </div>
            <GalaxySegmented
              label="统计范围"
              value={range}
              onChange={setRange}
              options={[
                { value: "7", label: "近 7 天" },
                { value: "30", label: "近 30 天" },
              ]}
            />
          </header>
          {failed && (
            <p className="inline-error" role="alert">
              {stats ? "更新统计失败，已保留上次成功读取的数据。" : "读取统计失败。"}{" "}
              <button type="button" className="text-button" onClick={() => setAttempt(attempt + 1)}>
                重试
              </button>
            </p>
          )}
          {!stats && !failed && <p className="gx-card card-empty">正在读取统计…</p>}
          {stats && (
            <div ref={contentRef} className="dashboard-activity-content" data-updating={updating || undefined}>
              <div className="stat-grid dashboard-summary">
                <Stat
                  icon={<FileText size={18} />}
                  label="笔记总数"
                  value={stats.totals.notes}
                  note={`近 ${stats.days} 天新增 ${stats.recent.created} 篇`}
                  metric="created"
                />
                <Stat
                  icon={<PenLine size={18} />}
                  label="累计编辑次数"
                  value={stats.totals.edits}
                  note={`近 ${stats.days} 天 ${stats.recent.edits} 次`}
                  metric="edits"
                />
                <Stat
                  icon={<Type size={18} />}
                  label="总字数"
                  value={stats.totals.words}
                  note={`平均每篇 ${number.format(Math.round(stats.totals.words / (stats.totals.notes || 1)))} 字`}
                />
                <Stat
                  icon={<FolderClosed size={18} />}
                  label="文件夹"
                  value={stats.totals.folders}
                  note={`未分类 ${stats.byFolder.at(-1)?.notes ?? 0} 篇`}
                />
              </div>
              <div className="trend-stack">
                <Trend
                  title="新增笔记"
                  unit="篇"
                  kind="bar"
                  metric="created"
                  total={stats.recent.created}
                  points={stats.daily.map(item => ({ label: label(item.day), value: item.created }))}
                />
                <Trend
                  title="编辑次数"
                  unit="次"
                  kind="area"
                  metric="edits"
                  total={stats.recent.edits}
                  points={stats.daily.map(item => ({ label: label(item.day), value: item.edits }))}
                />
              </div>
              <div className="chart-grid dashboard-details">
                <section className="list-card">
                  <header className="card-header">
                    <h3>编辑次数排行</h3>
                    <span>累计</span>
                  </header>
                  {stats.topEdited.length ? (
                    <ol className="rank-list">
                      {stats.topEdited.map((note, index) => (
                        <li key={note.id}>
                          <button className="rank-row" title="打开这篇笔记" onClick={() => onOpen(note.id)}>
                            <span className="rank-index">{index + 1}</span>
                            <span className="rank-title">{note.title.trim() || untitled}</span>
                            <span className="rank-value">{number.format(note.edits)} 次</span>
                            <span className="rank-bar" aria-hidden="true">
                              <i style={{ width: `${(note.edits / stats.topEdited[0].edits) * 100}%` }} />
                            </span>
                          </button>
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p className="card-empty">还没有编辑记录</p>
                  )}
                </section>
                <section className="list-card">
                  <header className="card-header">
                    <h3>文件夹分布</h3>
                    <span>{number.format(stats.totals.notes)} 篇</span>
                  </header>
                  {groups.length ? (
                    <>
                      <div className="share-bar" aria-hidden="true">
                        {groups.map((folder, index) => {
                          const pct = Math.round((folder.notes / stats.totals.notes) * 100);
                          return (
                            <i
                              key={folder.id ?? "none"}
                              title={`${folder.name}：${folder.notes} 篇（${pct}%）`}
                              style={{ flexGrow: folder.notes, background: shades[index % shades.length] }}
                            />
                          );
                        })}
                      </div>
                      <ul className="share-list">
                        {groups.map((folder, index) => (
                          <li key={folder.id ?? "none"}>
                            <i style={{ background: shades[index % shades.length] }} />
                            <span>{folder.name}</span>
                            <b>{number.format(folder.notes)} 篇</b>
                            <small>{Math.round((folder.notes / stats.totals.notes) * 100)}%</small>
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : (
                    <p className="card-empty">还没有笔记</p>
                  )}
                </section>
              </div>
            </div>
          )}
        </section>
        <AiUsage />
      </div>
    </main>
  );
}
