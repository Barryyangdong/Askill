import { Fragment, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, RefreshCw } from "lucide-react";
import { Panel } from "@/components/ui/Panel";
import { ApiError } from "@/lib/backend";
import { forceFetch } from "@/lib/query/cached";
import { earningsQuery } from "@/lib/stockQueries";
import {
  MOVE_RULE, PAST_ONLY, amountText, consensusRange, daysText, forecastText, moveText, publishedText, reactionLine, surpriseText,
  type EarningsBriefResult,
} from "@/lib/earningsBrief";
import { zhText } from "@/lib/zhText";
import { shortTime } from "@/lib/chatSources";
import { cn } from "@/lib/utils";

const BTN = "inline-flex h-7 items-center gap-1.5 rounded border border-line-strong px-2 text-caption text-1 hover:bg-layer disabled:opacity-50";
const BOX = "rounded bg-layer/50 px-3 py-2.5";

/**
 * 个股页:财报前瞻与复盘。查到的主体变了就重新取(竞态守卫:慢请求回来时已经换了票就丢掉)。
 * `onData` 把结果交给页面拼「问 Agent」的上下文。数字照抄 calc 的 display,不用红绿(这里不是行情涨跌的颜色位)。
 */
export function EarningsBriefCard({ symbol, asOf, onData }: { symbol: string; asOf?:string; onData: (r: EarningsBriefResult | null) => void }) {
  // 统一查询层（lib/stockQueries.ts）：查询键带着代码，换了票不会拿上一只的结果；记住上一次，再打开先摆出来
  const client = useQueryClient();
  const options = earningsQuery.options(asOf?{symbol,asOf}:symbol);
  const read = useQuery({ ...options, retry: false });
  const data = read.data?.as_of === asOf && read.data?.symbol===symbol.toUpperCase() ? read.data : null;
  // 后台还在取：手上有上一份就先摆着；一份都没有时（没有来源）照「正在取」显示
  const waiting = !!data?.stale && data.sources.length === 0;
  const loading = read.isFetching || !!data?.stale;
  const error = read.isError ? (read.error instanceof ApiError || read.error instanceof Error ? read.error.message : String(read.error)) : "";
  // 「重新取」：后端也不用缓存
  const load = (_refresh: true) => { void forceFetch(client, options).catch(() => undefined); };
  useEffect(() => { onData(waiting ? null : data); }, [data, waiting, onData]);

  const up = data?.upcoming;
  const c = data?.consensus;
  return <Panel className="mb-4">
    <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-1.5 text-body font-semibold text-1"><CalendarClock className="h-4 w-4 text-3" /> 财报前瞻与复盘</h3>
      <button type="button" onClick={() => void load(true)} disabled={read.isFetching} className={BTN} title="不用缓存，全部重新取">
        <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} /> 重新取
      </button>
    </div>
    <p className="mb-3 text-xs leading-5 text-muted-foreground">
      {asOf ? `截至 ${asOf} · 按实际披露日回看。未留存当时的预约、预测和修订版本，已隐藏。` : "下一份财报什么时候出、市场预期多少；过去几次财报出来后第一个交易日涨跌多少、实际和预期差多少。"}{PAST_ONLY}。
    </p>

    {error && <p role="alert" className="mb-3 text-xs alert-error">{error}</p>}
    {loading && (!data || waiting) && <p role="status" className="py-3 text-body text-3">正在取财报日、预期和日 K…</p>}

    {data && !waiting && <>
      {(up || c || data.forecast) && <div className="mb-4 grid gap-3 md:grid-cols-3">
        {up && <div className={BOX}>
          <p className="text-micro text-3">下一份财报</p>
          <p className="mt-0.5 text-sm font-medium leading-5">{up.label}</p>
          <p className="font-mono text-title font-semibold tabular-nums">{up.date}</p>
          {up.days !== null && <p className="text-caption text-3">{daysText(up.days)}</p>}
          <p className="mt-1 text-micro leading-4 text-muted-foreground">{zhText(up.note)}</p>
        </div>}
        {c && <div className={BOX}>
          <p className="text-micro text-3">{zhText(c.label)}</p>
          <p className="mt-0.5 num text-title font-semibold tabular-nums">{c.mean}{c.unit && <span className="ml-1 text-xs font-normal text-muted-foreground">{c.unit}</span>}</p>
          <p className="text-xs tabular-nums text-muted-foreground">区间 {consensusRange(c)}</p>
          {c.dispersion?.status === "ok" && c.dispersion.display && <p className="text-caption text-3">最高 ÷ 最低 {c.dispersion.display}（越大分歧越大）</p>}
          {c.revenue_mean !== null && <p className="text-caption text-3">营收预期均值 {amountText(c.revenue_mean, c.unit)}</p>}
        </div>}
        {data.forecast && <div className={BOX}>
          <p className="text-micro text-3">业绩预告（下一期）</p>
          <p className="mt-0.5 text-sm leading-5">{zhText(forecastText(data.forecast))}</p>
          <p className="mt-1 text-micro text-3">公司自己公布的预告，以公告为准</p>
        </div>}
      </div>}

      {data.history.length > 0 && <>
        <h4 className="mb-1 text-xs font-semibold">过去几次财报</h4>
        <div className="-mx-2 overflow-x-auto">
          {/* 手机上只摆三列：发布日写在报告期下面，「实际和预期」有数时单独占下面一行，最要紧的当天涨跌不用横着拖才看得到 */}
          <table className="w-full border-collapse text-sm sm:min-w-[640px]">
            <thead>
              <tr className="border-b border-line text-left text-caption text-3">
                {["报告期", "发布", "反应日", "当天涨跌", "实际和预期"].map((h) => <th key={h} scope="col" className={cn("whitespace-nowrap px-2 py-2 font-normal", (h === "发布" || h === "实际和预期") && "max-sm:hidden")}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {data.history.map((h) => <Fragment key={h.id}><tr className="border-t border-line first:border-t-0">
                <td className="whitespace-nowrap px-2 py-2 align-top font-medium">{h.id}<span className="block text-micro font-normal text-3 sm:hidden">{zhText(publishedText(h, data.market))}</span></td>
                <td className="whitespace-nowrap px-2 py-2 align-top text-caption text-3 max-sm:hidden">{zhText(publishedText(h, data.market))}</td>
                <td className="whitespace-nowrap px-2 py-2 align-top num text-xs tabular-nums">
                  {h.reaction_day ?? "—"}
                  {h.merged.length > 0 && <span className="block font-sans text-micro text-3">和 {h.merged.join("、")} 同一天</span>}
                </td>
                <td className="whitespace-nowrap px-2 py-2 align-top num tabular-nums" title={h.move?.reason || undefined}>{moveText(h)}</td>
                <td className="px-2 py-2 align-top text-xs leading-5 text-1 max-sm:hidden">{h.surprise ? zhText(surpriseText(h.surprise)) : <span className="text-muted-foreground">—</span>}</td>
              </tr>{h.surprise && <tr className="sm:hidden"><td colSpan={3} className="px-2 pb-2 text-xs leading-5 text-1">{zhText(surpriseText(h.surprise))}</td></tr>}</Fragment>)}
            </tbody>
          </table>
        </div>
        {data.reaction && <p className="mt-2 text-xs leading-5 text-1">{zhText(reactionLine(data.reaction))}</p>}
        {data.intraday && <p className="mt-1 text-micro text-warn">最近一次的反应日就是今天、还没收盘：涨跌按最新价，收盘后会变。</p>}
      </>}

      {data.gaps.length > 0 && <div className="mt-4">
        <h4 className="mb-1 text-xs font-semibold">没取到的</h4>
        <ul className="space-y-1 text-caption text-3">{data.gaps.map((g) => <li key={g}>{zhText(g)}</li>)}</ul>
      </div>}
      <p className="mt-3 text-micro leading-4 text-2">
        {data.sources.length > 0 && `来源：${data.sources.join("、")}`}{data.fetched_at && <> · 取于 {shortTime(data.fetched_at)}（北京时间）{data.cached ? "，用的是缓存" : ""}</>}{data.sources.length > 0 && "。"}
        {MOVE_RULE}；财报日以公司公告为准。
      </p>
    </>}
  </Panel>;
}
