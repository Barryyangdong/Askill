/**
 * 「消息」栏目：这只的盯盘异动、点名它的快讯、它的公告合成一条流，新的在前。
 * 异动来自短线档案（全市场扫描和自选的存档，只因持仓记下的不收）；快讯来自消息台存档（最近 5 个交易日）；公告来自巨潮。
 * 回看某天时只列到那天为止。每条都能点回来源：快讯和公告是原文链接，「全部」进市场资讯。
 */
import { useQueries, useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { Link } from "react-router-dom";
import { DataState } from "@/components/ui/DataState";
import { deskQuery, filingsQuery } from "@/lib/stockQueries";
import { useTradingDay } from "@/lib/tradingDay";
import { beijingToday } from "../../../core/lib/beijingTime.ts";
import { stockNews, type StockNewsRow } from "@/lib/stockPage";
import { cn } from "@/lib/utils";
import { hasDossier, useStockDossier } from "./Dossier";

const FLASH_DAYS = 5;

export function StockNewsList({ rows }: { rows: StockNewsRow[] }) {
  return (
    <ul className="divide-y divide-line">{rows.map((r, i) => (
      <li key={`${r.kind}-${r.at}-${i}`} className="grid grid-cols-[5.6rem_2.4rem_minmax(0,1fr)] items-baseline gap-x-2 py-1.5 text-caption">
        <span className="num text-3">{r.kind === "公告" ? r.at.slice(5, 10) : r.at.slice(5, 16)}</span>
        <span className={cn(r.kind === "异动" ? "text-up" : r.kind === "公告" ? "text-2" : "text-1")}>{r.kind}</span>
        {r.url
          ? <a href={r.url} target="_blank" rel="noopener noreferrer" className="min-w-0 text-2 hover:text-1">{r.text}<ExternalLink className="ml-0.5 inline h-3 w-3 align-baseline" strokeWidth={1.75} /></a>
          : r.more
            ? <details className="min-w-0 text-2">
              <summary className="cursor-pointer hover:text-1">{r.text}</summary>
              <ul className="mt-1 space-y-1 border-l border-line pl-2">{r.more.map((m, k) => <li key={`${m.at}-${k}`}><span className="num mr-2 text-3">{m.at.slice(11, 16)}</span>{m.text}</li>)}</ul>
            </details>
            : <span className="min-w-0 text-2">{r.text}</span>}
      </li>
    ))}</ul>
  );
}

/** 要查快讯的那几天：交易日历里截到回看日的最近几个交易日（不等短线档案回来）；日历还没有时退回档案的窗口 */
export function flashDays(tradingDates: readonly string[], asOf: string | undefined, dossierWindow: readonly string[] | undefined): string[] {
  const until = asOf ?? "9999-12-31";
  const fromCalendar = tradingDates.filter((d) => d <= until && d <= beijingToday()).slice(-FLASH_DAYS);
  return fromCalendar.length ? fromCalendar : (dossierWindow ?? []).slice(-FLASH_DAYS);
}

export function StockNews({ symbol, asOf }: { symbol: string; asOf?: string }) {
  const dossier = useStockDossier(symbol, asOf);
  const { calendar } = useTradingDay();
  // 异动（档案）、快讯、公告三样同时取：快讯的日子按交易日历定，不再等档案
  const days = flashDays(calendar.tradingDates, asOf, dossier.data?.window);
  const desks = useQueries({ queries: days.map((day) => deskQuery.options(day)) });
  const filings = useQuery({ ...filingsQuery.options(symbol), enabled: hasDossier(symbol) });
  if (!hasDossier(symbol)) return <p className="panel p-3 text-body text-3">消息合流只有 A 股有。<Link className="sp-link" to={`/intel/filings?symbol=${symbol}`}>看这只的公告与新闻 →</Link></p>;

  const flashes = desks.flatMap((q) => (q.data?.items ?? []).filter((it) => it.stocks.some((s) => s.code === symbol)).map((it) => ({ time: it.time, title: it.title, url: it.url })));
  const until = asOf ?? "9999-12-31";
  const rows = stockNews({
    alerts: dossier.data?.alerts ?? [],
    flashes: flashes.filter((f) => f.time.slice(0, 10) <= until),
    filings: (filings.data ?? []).filter((f) => f.date.slice(0, 10) <= until),
    since: dossier.data?.window[0],
  });
  const loading = dossier.isPending || filings.isPending || desks.some((q) => q.isPending);
  const failed = [dossier.isError && "异动", desks.some((q) => q.isError) && "快讯", filings.isError && "公告"].filter(Boolean);
  return (
    <section aria-label="消息" className="panel min-w-0">
      <h2 className="sp-panel-head">异动、快讯、公告<Link className="sp-head-link" to={`/intel/filings?symbol=${symbol}`}>全部公告与新闻 →</Link></h2>
      <div className="p-3">
        {failed.length > 0 && <p role="status" className="mb-2 text-caption text-warn">{failed.join("、")}这次没取到，下面只列取到的。</p>}
        {loading && !rows.length ? <DataState loading skeleton="text" rows={4} source="异动存档、快讯存档、巨潮公告" />
          : !rows.length ? <p className="text-caption text-3">{dossier.data?.window[0] ?? "近期"} 以来没有这只的异动、快讯和公告。</p>
          : <StockNewsList rows={rows} />}
        <p className="mt-2 text-micro text-3">异动是盯盘存下的（全市场扫描和自选）；快讯只查最近 {FLASH_DAYS} 个交易日、工作台开着时存下的；公告来自巨潮资讯。</p>
      </div>
    </section>
  );
}
