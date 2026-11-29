import { JourneyLink as Link } from "@/components/JourneyLink";
import { useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { CalendarDays, Gavel, RefreshCw, RotateCcw, Zap } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { PageTabs, type PageTab } from "@/components/ui/PageTabs";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { cn } from "@/lib/utils";
import { LiveTab } from "@/shortline/LiveTab";
import { MonitorStatus } from "@/components/MonitorStatus";
import { MarketCoverage } from "@/components/MarketCoverage";
import { IntradayTab } from "@/shortline/IntradayTab";

type Tab = "live" | "intraday";
const TABS: PageTab<Tab>[] = [
  { key: "live", label: "实时动态", icon: Zap },
  { key: "intraday", label: "竞价与盘中", icon: Gavel },
];
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 盯盘(Vibe AStock 短线,Simon 2026-10-10 定在首页和复盘之间):盘中看昨日涨停股怎么走、持仓自选有没有异动。
 * - 实时动态:页面开着就盯,自动刷新;切走页面就停。
 * - 竞价与盘中路径:后台按时点自动存快照;`?date=` 回看以前存的。
 */
export function Watch() {
  const { pathname } = useLocation();
  const tab: Tab = pathname.replace(/\/+$/, "") === "/watch/intraday" ? "intraday" : "live";
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const picked = params.get("date");
  const date = picked && ISO_DAY.test(picked) ? picked : null;
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [busy, setBusy] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);

  const setDate = (d: string | null) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (d) next.set("date", d); else next.delete("date");
    return next;
  });
  const pickTab = (t: Tab) => navigate({ pathname: t === "live" ? "/watch" : `/watch/${t}`, search: params.toString() ? `?${params}` : "" });
  const tabs = <PageTabs label="盯盘的分页" value={tab} onChange={pickTab} options={TABS} />;

  return (
    <div>

      <PageHeader
        title="盯盘"
        actions={<>
          <Link to={'/distillation?view=desk' + (date && tab === 'intraday' ? '&date='+encodeURIComponent(date) : '')} className="rounded border border-border px-2.5 py-1 text-xs text-primary hover:bg-primary/5">游资观点台</Link>
          {tab === "intraday" ? (
          <>
            {date && <Link to={`/shortline?date=${encodeURIComponent(date)}`} className="rounded border border-border px-2.5 py-1 text-xs text-primary hover:bg-primary/5">同日复盘</Link>}
            <label className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 px-2.5 py-1 text-xs text-muted-foreground">
              <CalendarDays className="h-3.5 w-3.5" />
              <span className="sr-only">看哪一天</span>
              <input type="date" aria-label="看哪一天" value={date ?? ""} onChange={(ev) => setDate(ev.target.value || null)}
                className="bg-transparent text-foreground outline-none" />
            </label>
            {date && (
              <button type="button" onClick={() => setDate(null)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground">
                <RotateCcw className="h-3.5 w-3.5" /> 回到今天
              </button>
            )}
            <button type="button" onClick={() => setRefreshNonce((n) => n + 1)} disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50">
              <RefreshCw className={cn("h-3.5 w-3.5", busy && "animate-spin")} /> 刷新
            </button>
          </>
        ) : null}</>}
      />
      {tab === "live" ? <LiveTab tabs={tabs} /> : <>{tabs}<IntradayTab key={date ?? "today"} date={date} refreshNonce={refreshNonce} onBusy={setBusy} /></>}
      <details className="my-4 rounded border border-border px-3 py-2 text-xs" onToggle={event => setStatusOpen(event.currentTarget.open)}>
        <summary className="cursor-pointer font-medium">数据状态</summary>
        {statusOpen && <div className="mt-3 space-y-3"><MonitorStatus /><MarketCoverage /></div>}
      </details>
      <Disclaimer />
    </div>
  );
}
