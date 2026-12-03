/**
 * 顶栏交易日条：◀ 11-24 周一 ▶ [盘中｜收盘] 最新
 * 点日期弹出自绘的交易日日历（非交易日置灰）；不用原生 date 输入框（英文系统显示 mm/dd/yyyy，也不认交易日）。
 * 快捷键 [ ] 换日、I 换时态，在外壳里登记（components/GlobalHotkeys.tsx）。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { cn } from "@/lib/utils";
import { useTradingDay } from "@/lib/tradingDay";
import { calendarNote, dayLabel, monthGrid, selectable, stepTradingDay, type MonthCell } from "@/lib/tradingCalendar";
import { formatCombo, isImeComposing } from "../../../core/lib/hotkeys";

const WEEK_HEAD = ["一", "二", "三", "四", "五", "六", "日"];

export function TradingDayBar({ compact = false }: { compact?: boolean }) {
  const td = useTradingDay();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const canPrev = !!stepTradingDay(td.date, -1, td.navCalendar);
  const canNext = !!stepTradingDay(td.date, 1, td.navCalendar);
  const iconBtn = "grid h-7 w-6 place-items-center rounded text-2 hover:bg-layer hover:text-1 disabled:text-4 disabled:hover:bg-transparent";

  return (
    <div role="group" aria-label="交易日" className="relative flex shrink-0 items-center gap-1">
      <button type="button" className={iconBtn} disabled={!canPrev} onClick={() => td.step(-1)}
        aria-label="上一个交易日" title={`上一个交易日  ${formatCombo("[")}`} aria-keyshortcuts="[">
        <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
      </button>
      <button ref={anchor} type="button" onClick={() => setOpen((v) => !v)} aria-haspopup="dialog" aria-expanded={open}
        title={calendarNote(td.verified, td.calendar).title}
        className={cn("flex h-7 items-center rounded px-1.5 text-body hover:bg-layer", open && "bg-layer")}>
        <span className="num font-medium text-1">{td.date.slice(5)}</span>
        <span className="ml-1 text-2">{dayLabel(td.date).slice(6)}</span>
        {!td.isLatest && !compact && <span className="sr-only">（不是最新交易日）</span>}
      </button>
      <button type="button" className={iconBtn} disabled={!canNext} onClick={() => td.step(1)}
        aria-label="下一个交易日" title={`下一个交易日  ${formatCombo("]")}`} aria-keyshortcuts="]">
        <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} />
      </button>
      {!compact && <>
        <div role="radiogroup" aria-label="时态" title={`盘中 / 收盘  ${formatCombo("i")}`}
          className="ml-1 inline-flex h-7 items-center gap-0.5 rounded bg-layer p-0.5">
          {(["intraday", "close"] as const).map((m) => (
            <button key={m} type="button" role="radio" aria-checked={td.mode === m} onClick={() => td.setMode(m)}
              className={cn("h-6 rounded-xs px-2 text-caption", td.mode === m ? "bg-selected font-medium text-1" : "text-2 hover:text-1")}>
              {m === "intraday" ? "盘中" : "收盘"}
            </button>
          ))}
        </div>
        <button type="button" onClick={td.goLatest}
          aria-pressed={td.isLatest}
          className={cn("ml-0.5 h-7 rounded px-2 text-caption", td.isLatest ? "text-3" : "text-1 hover:bg-layer")}
          title={td.isLatest ? `已是最新（${td.mode === "intraday" ? "盘中" : "已收盘"}）${td.latest}` : `回到最新（${td.mode === "intraday" ? "盘中" : "已收盘"}）${td.latest}`}>
          最新
        </button>
      </>}
      {open && <TradingCalendarPopover alignRight={compact} onClose={() => { setOpen(false); anchor.current?.focus(); }} anchor={anchor.current} />}
    </div>
  );
}

/** 交易日日历：月视图，键盘方向键移动，Enter 选中，Esc 关闭 */
function TradingCalendarPopover({ onClose, anchor, alignRight = false }: { onClose: () => void; anchor: HTMLElement | null; alignRight?: boolean }) {
  const td = useTradingDay();
  const [cursor, setCursor] = useState(td.date);
  const [ym, setYm] = useState(() => ({ y: Number(td.date.slice(0, 4)), m: Number(td.date.slice(5, 7)) }));
  const cells = useMemo(() => monthGrid(ym.y, ym.m, td.navCalendar), [ym, td.navCalendar]);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>(`[data-day="${cursor}"]`)?.focus();
  }, [cursor, ym]);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !anchor?.contains(t)) onClose();
    };
    document.addEventListener("mousedown", down);
    return () => document.removeEventListener("mousedown", down);
  }, [anchor, onClose]);

  const shiftMonth = (d: number) => setYm(({ y, m }) => {
    const n = m + d;
    return n < 1 ? { y: y - 1, m: 12 } : n > 12 ? { y: y + 1, m: 1 } : { y, m: n };
  });
  const moveCursor = (days: number) => {
    const d = new Date(`${cursor}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    const next = d.toISOString().slice(0, 10);
    setCursor(next);
    const y = Number(next.slice(0, 4)), m = Number(next.slice(5, 7));
    if (y !== ym.y || m !== ym.m) setYm({ y, m });
  };
  const pick = (c: MonthCell) => {
    if (!selectable(c.status)) return;
    td.setDate(c.day);
    onClose();
  };
  const latestMonth = td.latest.slice(0, 7);
  const thisMonth = `${ym.y}-${String(ym.m).padStart(2, "0")}`;

  return (
    <div ref={ref} role="dialog" aria-label="选择交易日"
      onKeyDown={(e) => {
        if (isImeComposing(e)) return;
        const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
        if (e.key in steps) { e.preventDefault(); moveCursor(steps[e.key]!); }
        else if (e.key === "PageUp") { e.preventDefault(); shiftMonth(-1); }
        else if (e.key === "PageDown") { e.preventDefault(); shiftMonth(1); }
        else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
      }}
      className={cn("floating absolute top-full z-50 mt-1 w-64 p-2", alignRight ? "right-0" : "left-0")}>
      <div className="mb-1 flex h-7 items-center justify-between">
        <button type="button" aria-label="上个月" onClick={() => shiftMonth(-1)} className="grid h-7 w-7 place-items-center rounded text-2 hover:bg-selected hover:text-1">
          <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
        </button>
        <span className="num text-body font-medium text-1">{ym.y}-{String(ym.m).padStart(2, "0")}</span>
        <button type="button" aria-label="下个月" disabled={thisMonth >= latestMonth} onClick={() => shiftMonth(1)}
          className="grid h-7 w-7 place-items-center rounded text-2 hover:bg-selected hover:text-1 disabled:text-4 disabled:hover:bg-transparent">
          <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} />
        </button>
      </div>
      <div className="grid grid-cols-7 text-center text-micro text-3" aria-hidden="true">
        {WEEK_HEAD.map((w) => <span key={w} className="h-6 leading-6">{w}</span>)}
      </div>
      <div role="grid" className="grid grid-cols-7 gap-px">
        {cells.map((c) => {
          const ok = selectable(c.status);
          const current = c.day === td.date;
          return (
            <button key={c.day} type="button" data-day={c.day} tabIndex={c.day === cursor ? 0 : -1}
              disabled={!ok} onClick={() => pick(c)}
              onKeyDown={(e) => { if (!isImeComposing(e) && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); pick(c); } }}
              aria-current={current ? "date" : undefined}
              aria-label={`${c.day}${c.status === "closed" ? " 休市" : c.status === "weekend" ? " 周末" : c.status === "future" ? " 未到" : c.status === "assumed" ? "（未核对）" : ""}`}
              className={cn(
                "num relative h-8 rounded text-caption outline-none focus-visible:ring-1 focus-visible:ring-accent",
                !c.inMonth && "opacity-40",
                ok ? "text-1 hover:bg-selected" : "cursor-default text-4",
                c.status === "assumed" && "text-2",
                current && "bg-accent font-medium text-white hover:bg-accent",
              )}>
              {Number(c.day.slice(8))}
              {c.day === td.latest && !current && <span aria-hidden="true" className="absolute bottom-1 left-1/2 h-px w-3 -translate-x-1/2 bg-accent" />}
            </button>
          );
        })}
      </div>
      <div className="mt-2 flex items-center justify-between border-t border-line pt-2 text-micro text-3">
        <span>{calendarNote(td.verified, td.calendar).footer}</span>
        <button type="button" onClick={() => { td.goLatest(); onClose(); }} className="rounded px-1.5 py-0.5 text-2 hover:bg-selected hover:text-1">最新 {td.latest.slice(5)}</button>
      </div>
    </div>
  );
}
