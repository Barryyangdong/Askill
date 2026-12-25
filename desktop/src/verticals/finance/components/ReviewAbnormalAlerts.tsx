import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { DataState, Freshness } from "@/components/ui/DataState";
import { fallbackNotesOf } from "../lib/fallbackNotes";
import { TriangleAlert } from "lucide-react";
import { ContextHelp } from "@/components/ui/ContextHelp";
import { GlassCard } from "@/components/ui/GlassCard";
import { backend, withSignal } from "@/lib/backend";
import { beijingDay } from "@/lib/homeTasks";
import { cn } from "@/lib/utils";
import { cachedQuery, readReply } from "@/lib/query/cached";
import { queryKeys } from "@/lib/query/keys";
import { ReviewBadge } from "./ReviewBadge";
import { StockLink } from "@/components/StockLink";

type Kind = "near" | "disclosures" | "monitor";
export type AlertRow = {
  code: string; name: string; market: "SH" | "SZ" | "BJ"; pct?: number | null; topic?: string;
  /** 复盘日那天停牌：没有涨跌幅，写「停牌」，不留空 */
  suspended?: boolean;
  deviation?: number; threshold?: number; ratio?: number; rule?: string;
  start?: string; end?: string; title?: string; url?: string;
};
type Result = { date: string; blocks: Record<Kind, AlertRow[] | null>; gaps: Partial<Record<Kind, string>> };

/** 严重异动预警：当天或有缺口 5 分钟，历史日 1 天 */
export const abnormalQuery = cachedQuery<Result, string>({
  key: day => queryKeys.market.panel("abnormal", day),
  id: day => day,
  persist: {
    namespace: "review-abnormal", limit: 8, project: value => value,
    valid: value => !!value?.date && !!value.blocks && Object.values(value.blocks).some(Array.isArray),
  },
  fetch: async (day, { signal, refresh }) => {
    // 当天盘中异动随时在出：本机服务 5 分钟内的直接给，过了先给上一份、后台补（注册表 cache_max_age_sec）；16:00 以后取的是定稿
    const reply = await withSignal(signal, () => backend.fetch("cn_review_abnormal", { args: { day }, refresh }));
    return readReply(reply, ({ envelope }) => {
      const result = envelope.extra as Result | undefined;
      if (!result || result.date !== day || !result.blocks || !result.gaps) throw new Error("暂无该复盘日可用的异动数据。");
      return result;
    });
  },
  ttl: (result, day) => day === beijingDay() || Object.keys(result.gaps).length ? 300_000 : 86_400_000,
});
const titles: Record<Kind, string> = { near: "次日预警", disclosures: "当日严重异动公告", monitor: "严重异动监控中" };
const empty: Record<Kind, string> = {
  near: "接近度名单中暂无符合条件的股票。",
  disclosures: "按当日公告披露日期检索，未见符合条件的记录。",
  monitor: "东财名单中暂无当日生效的股票监控记录。",
};
const pct = (value: number) => `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;

export function AlertList({ kind, rows, loading, problem, filtered, solo }: {
  kind: Kind; rows: AlertRow[] | null | undefined; loading: boolean; problem?: string; filtered: boolean;
  /** 单独成格（看板）：类别名已经在格子标题里，这里只留只数 */
  solo?: boolean;
}) {
  return <section className={solo ? undefined : "border-t border-border/60 pt-3"}>
    <h4 className="mb-2 flex flex-wrap items-center gap-2 text-xs font-semibold">
      {!solo && titles[kind]}
      {rows && <span className="font-normal tabular-nums text-muted-foreground">{rows.length} 只</span>}
      {kind === "near" && <ReviewBadge>接近度观察</ReviewBadge>}
    </h4>
    {!rows?.length ? (rows ? <DataState status="empty" emptyText={filtered ? "当前筛选下无记录。" : empty[kind]} />
      : loading && !problem ? <DataState loading rows={2} source="异动数据" /> : <DataState error={problem || "数据暂不可用。"} errorTitle="没取到" />) : <ul className="divide-y divide-border/45">
      {rows.map(row => <li key={row.code} className="py-2 text-xs">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <StockLink code={row.code} name={row.name} /><span className="font-mono text-muted-foreground">{row.code}</span>
          {row.market === "BJ" && <ReviewBadge>北交所</ReviewBadge>}
          {row.suspended ? <span className="text-muted-foreground">停牌</span>
            : row.pct != null && <span className={cn("tabular-nums", row.pct > 0 && "text-danger", row.pct < 0 && "text-success")}>{pct(row.pct)}</span>}
          {row.topic && <ReviewBadge tone="blue">{row.topic}</ReviewBadge>}
        </div>
        {kind === "near" && row.deviation != null && row.threshold != null && <p className="mt-1 rv-alert">
          {row.threshold !== 0 && <meter aria-label="偏离幅度与阈值的绝对值之比" min={0} max={Math.abs(row.threshold)} value={Math.min(Math.abs(row.deviation),Math.abs(row.threshold))}/>}
          <span className="text-warning">累计偏离 {pct(row.deviation)}</span> · 阈值 {pct(row.threshold)}
          {row.rule && <span className="ml-1" title={row.rule}>（{row.rule.includes("三十") || row.rule.includes("30") ? "30 日" : "10 日"}）</span>}
        </p>}
        {kind === "disclosures" && row.title && <p className="mt-1">
          {row.url && /^https:\/\/(?:www|static)\.cninfo\.com\.cn\//.test(row.url)
            ? <a href={row.url} target="_blank" rel="noreferrer" className="text-1 underline-offset-2 hover:underline">{row.title}</a> : row.title}
        </p>}
        {kind === "monitor" && <p className="mt-1 tabular-nums text-muted-foreground">监控期 {row.start} — {row.end}</p>}
      </li>)}
    </ul>}
  </section>;
}

export type AbnormalKind = Kind;

/** only：只画其中一类（看板格里三类各占一格）；不给 = 三类都画 */
export function ReviewAbnormalAlerts({ day, only }: { day: string; only?: Kind }) {
  const query = useQuery(abnormalQuery.options(day));
  const data = query.data;
  const loading = query.isFetching;
  const error = query.isError ? "暂未取得该复盘日的异动数据。" : "";
  const [beijing, setBeijing] = useState(false);
  return <GlassCard className="min-w-0">
    <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold"><TriangleAlert className="h-4 w-4 text-warning" />严重异动预警</h3>
      <ReviewBadge>{day}</ReviewBadge>
      <Freshness at={query.dataUpdatedAt} fetching={query.isFetching && query.data !== undefined} error={query.isError ? "重取失败" : ""} onRetry={() => void query.refetch()} notes={fallbackNotesOf(query.data)} />
      <ContextHelp>次日预警按东财收盘候选的累计偏离计算，显示已达到对应阈值 70% 至未达阈值的个股，供下一交易日观察。公告按巨潮资讯披露日期检索。监控区间取东财保留的名单。涨跌幅仅采用该日可核对的行情。</ContextHelp>
      <label className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
        <input type="checkbox" checked={beijing} onChange={event => setBeijing(event.target.checked)} />显示北交所
      </label>
    </div>
    <div className="space-y-3">
      {(Object.keys(titles) as Kind[]).filter(kind => !only || kind === only).map(kind => {
        const rows = data?.blocks[kind];
        const visible = rows?.filter(row => beijing || row.market !== "BJ");
        return <AlertList key={kind} kind={kind} solo={Boolean(only)} rows={rows ? visible : rows} loading={loading}
          problem={data?.gaps[kind] ?? error} filtered={!!rows?.length && !visible?.length} />;
      })}
    </div>
  </GlassCard>;
}
