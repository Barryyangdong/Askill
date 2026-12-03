/**
 * 随身看板最上面的「盘面一眼」：交易阶段、昨日涨停股此刻强弱、自选涨跌、最新几条异动。
 * 数据和盯盘页同一条轮询（useWatchPoll：页面切走就停、失败退避）；完整的看盯盘页。
 * 持仓不在这里列；隐私模式下只因持仓才进名单的异动也不列。
 */
import { Link } from "react-router-dom";
import { DataState } from "@/components/ui/DataState";
import { Num } from "@/components/ui/Num";
import { StockLink } from "@/components/StockLink";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { cn } from "@/lib/utils";
import { ladderStats } from "@/shortline/LiveTab";
import { useWatchPoll } from "@/shortline/useWatchPoll";
import type { WatchView } from "@/shortline/watchTypes";

export function CompanionMarketView({ v, hide = false }: { v: WatchView; hide?: boolean }) {
  const ls = v.ladder ? ladderStats(v.ladder.rows) : null;
  const watch = [...v.watchlist].sort((a, b) => (b.pct ?? -Infinity) - (a.pct ?? -Infinity)).slice(0, 8);
  const alerts = v.alerts.filter(a => !(hide && a.sources.every(s => s === "持仓"))).slice(0, 5);
  const cells = [
    { label: "昨涨停 · 红 / 绿", value: ls && ls.sample ? <><Num value={ls.up} digits={0} colorBy="up" /><span className="mx-0.5 text-3">/</span><Num value={ls.down} digits={0} colorBy="down" /></> : "—" },
    { label: "昨涨停 · 封住", value: ls?.sealed ?? "—" },
    { label: "今天异动", value: v.alerts.length },
  ];
  return (
    <section aria-label="盘面一眼" className="panel mb-4">
      <header className="flex h-9 items-center gap-2 border-b border-line px-3 text-caption">
        <span className={cn("status-dot", v.detecting ? "bg-live" : "bg-flat")} aria-hidden="true" />
        <span className="text-1">{v.phase_label}</span>
        <span className="num text-3">北京时间 {v.clock}</span>
        <Link to="/watch" className="ml-auto text-2 underline-offset-2 hover:text-1 hover:underline">进盯盘</Link>
      </header>
      <div className="metric-strip">{cells.map(c => <div key={c.label} className="metric-strip-cell">
        <p className="truncate text-micro text-2">{c.label}</p>
        <p className="mt-1 text-metric font-semibold text-1">{c.value}</p>
      </div>)}</div>
      <div className="grid gap-x-6 border-t border-line px-3 py-2 sm:grid-cols-2">
        <div>
          <h3 className="mb-1 text-caption font-medium text-2">自选</h3>
          {v.personal_unavailable ? <p className="text-caption text-3">自选这次没读到。</p>
            : !watch.length ? <p className="text-caption text-3">自选里还没有 A 股。<Link to="/my-stocks?tab=watch" className="text-1 underline underline-offset-2">添加自选</Link></p>
            : <ul aria-label="自选涨跌" className="divide-y divide-line">{watch.map(r => <li key={r.code} className="flex h-9 items-center justify-between gap-2 text-body">
                <StockLink code={r.code} name={r.name} className="stock-name" />
                <span className="flex items-baseline gap-1"><Num value={r.pct} unit="%" signed colorBy="sign" />{!r.today && <span className="text-micro text-3">非今日</span>}</span>
              </li>)}</ul>}
        </div>
        <div>
          <h3 className="mb-1 text-caption font-medium text-2">最新异动</h3>
          {!alerts.length ? <p className="text-caption text-3">{v.detecting ? "还没有异动。" : `${v.phase_label},不判断异动。`}</p>
            : <ul aria-label="最新异动" className="divide-y divide-line">{alerts.map((a, i) => <li key={`${a.ts}-${a.code}-${i}`} className="flex h-9 items-center gap-2 text-body">
                <span className="font-mono text-caption text-3">{a.ts.slice(0, 5)}</span>
                <span className={cn("text-micro font-medium", a.kind === "急跌" ? "text-down" : a.kind === "开板" ? "text-2" : "text-up")}>{a.kind}</span>
                <StockLink code={a.code} name={a.name} className="stock-name" />
              </li>)}</ul>}
        </div>
      </div>
    </section>
  );
}

export function CompanionMarket() {
  const poll = useWatchPoll();
  const { on: hide } = usePrivacyMode();
  if (!poll.data) return <section aria-label="盘面一眼" className="panel mb-4 p-3">
    {poll.error ? <DataState error={poll.error} errorTitle="盘面没取到" onRetry={poll.refresh} /> : <DataState loading skeleton="metric" source="盘面" />}
  </section>;
  return <CompanionMarketView v={poll.data} hide={hide} />;
}
