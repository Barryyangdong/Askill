/**
 * 顶栏数据状态灯：● 实时 10:32:15。点开是原来盯盘页底下的「数据状态」（监控状态 + 行情覆盖）。
 * 灯只用状态色（实时绿点、延迟琥珀、离线 / 休市灰），不发光、不闪。判定见 lib/connectivity.ts。
 * 这一屏有读数用了候补来源（主来源没取到）时，时间后面写「用了候补」，点开第一段列出哪份数据改用了谁；没用就不写。
 */
import { lazy, Suspense, useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";
import { LIGHT_LABEL, dataLight, useConnectivity, type LightState } from "@/lib/connectivity";
import { useTradingDay } from "@/lib/tradingDay";
import { useFallbackNotes } from "../lib/fallbackNotes";
import { sessionPhaseNow } from "@/lib/tradingCalendar";
import { isImeComposing } from "../../../core/lib/hotkeys";

const MonitorStatus = lazy(() => import("./MonitorStatus").then((m) => ({ default: m.MonitorStatus })));
const MarketCoverage = lazy(() => import("./MarketCoverage").then((m) => ({ default: m.MarketCoverage })));

const DOT: Record<LightState, string> = {
  live: "--live", delayed: "--warn", offline: "--offline", preopen: "--offline", closed: "--offline", holiday: "--offline", unknown: "--offline",
};

const clock = (ms: number) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(ms);

/** 每 15 秒重算一次（延迟是随时间变出来的，不能只在回包时算） */
function useTick(ms: number) {
  const [, setN] = useState(0);
  useEffect(() => { const t = window.setInterval(() => setN((n) => n + 1), ms); return () => window.clearInterval(t); }, [ms]);
}

export function DataStatusLight({ compact = false }: { compact?: boolean }) {
  useTick(15_000);
  const c = useConnectivity();
  const { calendar } = useTradingDay();
  const light = dataLight(c, sessionPhaseNow(calendar));
  const notes = useFallbackNotes();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (!isImeComposing(e) && e.key === "Escape") { e.preventDefault(); setOpen(false); } };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key); };
  }, [open]);
  const title = light === "offline"
    ? `连不上本机服务：${c.failMessage ?? ""}`
    : c.lastOk ? `最后一次从本机服务取到数据：${clock(c.lastOk)}（北京时间）` : "还没有取到数据";

  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-haspopup="dialog" title={title}
        aria-label={`数据状态：${LIGHT_LABEL[light]}`}
        className={cn("flex h-7 items-center gap-1.5 rounded px-1.5 text-caption hover:bg-layer", open && "bg-layer")}>
        <span className="status-dot" style={{ background: `hsl(var(${DOT[light]}))` }} aria-hidden="true" />
        <span className={light === "delayed" ? "text-warn" : "text-2"}>{LIGHT_LABEL[light]}</span>
        {!compact && c.lastOk && <span className="num text-3">{clock(c.lastOk)}</span>}
        {notes.length > 0 && <span className="text-3">{compact ? "候补" : "· 用了候补"}</span>}
      </button>
      {open && (
        <div role="dialog" aria-label="数据状态" className="floating absolute right-0 top-full z-50 mt-1 max-h-[70vh] w-96 max-w-[calc(100vw-1rem)] overflow-auto p-3 text-caption">
          <p className="mb-2 flex items-center gap-1.5 text-2">
            <span className="status-dot" style={{ background: `hsl(var(${DOT[light]}))` }} aria-hidden="true" />
            {title}
          </p>
          {notes.length > 0 && (
            <section aria-label="用了候补来源" className="mb-3">
              <p className="mb-1 text-1">这一屏有读数用了候补来源</p>
              <ul className="space-y-0.5 text-2">{notes.map((n) => <li key={n}>{n}</li>)}</ul>
            </section>
          )}
          <Suspense fallback={<div className="skeleton h-16" />}>
            <div className="space-y-3"><MonitorStatus /><MarketCoverage /></div>
          </Suspense>
        </div>
      )}
    </div>
  );
}
