/**
 * 封盘的界面：页头「封盘」按钮和它的浮层（配置、临时封盘、强制解锁、封盘记录），以及遮住页面时显示的那一块。
 * 规则在 lockdown.ts；状态在 stores.ts 的 useLockStore（现在存本机，见 storage.ts）。
 */
import { isImeComposing } from "../../../../core/lib/hotkeys";
import { useEffect, useMemo, useRef, useState } from "react";
import { Anchored } from "./Anchored";
import { Lock, LockOpen, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { useTradingDay } from "@/lib/tradingDay";
import { cn } from "@/lib/utils";
import type { WatchView } from "../watchTypes";
import {
  LOCK_PAGES, LOCK_SCOPE_NOTE, UNLOCK_PHRASE, UNLOCK_REASON_MIN, beijingNow, configText, lockStatus, parseTimeInput, timeInput,
  type LockDoc, type LockLogEntry, type LockNow, type LockPage, type LockStatus,
} from "./lockdown";
import { clockOf } from "./replay";
import { useLockStore } from "./stores";

const CONTROL = "h-7 rounded border border-line-strong bg-selected px-2 text-caption text-1 disabled:opacity-50";
const KIND_TEXT: Record<LockLogEntry["kind"], string> = { config: "配置", temp: "临时封盘", unlock: "强制解锁", cancel: "取消" };

/** 此刻（北京时间）和今天是不是交易日：交易日看轮询回来的，没有就看交易日历。每 15 秒重算一次 */
export function useLockNow(v: WatchView | null): LockNow {
  const td = useTradingDay();
  const [tick, setTick] = useState(0);
  useEffect(() => { const t = window.setInterval(() => setTick(n => n + 1), 15_000); return () => window.clearInterval(t); }, []);
  return useMemo(() => {
    const { day, minute } = beijingNow(new Date());
    const tradingDay = v && v.date === day && v.trading_day != null ? v.trading_day : td.calendar.latest === day;
    return { day, minute, tradingDay };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, v?.date, v?.trading_day, td.calendar.latest]);
}

/** 封盘生效时页面上只留这一块：说明 + 解锁入口 */
export function LockScreenView({ status, doc, page, onUnlock, error }: {
  status: LockStatus; doc: LockDoc; page: LockPage; error: string | null; onUnlock: (phrase: string, reason: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [phrase, setPhrase] = useState("");
  const [reason, setReason] = useState("");
  const label = LOCK_PAGES.find(p => p.key === page)?.label ?? "盯盘";
  return (
    <div className="watch-lock panel" role="status" aria-label="封盘中">
      <Lock className="h-5 w-5 text-2" strokeWidth={1.75} aria-hidden="true" />
      <h2 className="text-title font-semibold text-1">封盘中</h2>
      <p className="text-body text-2">{status.text}</p>
      <p className="max-w-xl text-caption text-3">「{label}」已遮住，盘中读数、行情池和异动都不显示。{status.until != null && <>到 <span className="num">{clockOf(status.until)}</span> 自动解除。</>}这是你自己定的纪律，{doc.config.enabled ? `配置：${configText(doc.config)}。` : "这次是临时封盘。"}</p>
      {!open ? <Button size="sm" variant="ghost" onClick={() => setOpen(true)} icon={<LockOpen aria-hidden="true" />}>强制解锁</Button> : (
        <form className="watch-lock-form" onSubmit={e => { e.preventDefault(); onUnlock(phrase, reason); }}>
          <p className="text-caption text-2">强制解锁后今天不再封盘，会记进封盘记录。</p>
          <label className="watch-lock-field">原样输入「{UNLOCK_PHRASE}」
            <input className={cn(CONTROL, "w-full")} aria-label="确认文字" value={phrase} onChange={e => setPhrase(e.target.value)} autoComplete="off" />
          </label>
          <label className="watch-lock-field">解锁原因（至少 {UNLOCK_REASON_MIN} 个字）
            <input className={cn(CONTROL, "w-full")} aria-label="解锁原因" value={reason} onChange={e => setReason(e.target.value)} autoComplete="off" maxLength={120} />
          </label>
          {error && <p role="alert" className="text-caption text-warn">{error}</p>}
          <div className="flex gap-2"><Button size="sm" variant="danger" type="submit">确认解锁</Button><Button size="sm" variant="ghost" onClick={() => setOpen(false)}>算了</Button></div>
        </form>
      )}
    </div>
  );
}

export function LockScreen({ now, page }: { now: LockNow; page: LockPage }) {
  const { doc, error, unlock } = useLockStore();
  return <LockScreenView status={lockStatus(doc, now)} doc={doc} page={page} error={error} onUnlock={(p, r) => unlock(p, r, now)} />;
}

/** 「封盘」浮层：配置、临时封盘、记录 */
export function LockPanelView({ doc, now, error, onConfig, onTemp, onClose }: {
  doc: LockDoc; now: LockNow; error: string | null;
  onConfig: (patch: Parameters<ReturnType<typeof useLockStore.getState>["configure"]>[0]) => void;
  onTemp: (until: number) => void; onClose: () => void;
}) {
  const status = lockStatus(doc, now);
  const c = doc.config;
  const frozen = status.locked;
  const temps = [{ label: "30 分钟", until: now.minute + 30 }, { label: "1 小时", until: now.minute + 60 }, { label: "到 15:00", until: 15 * 60 }].filter(t => t.until > now.minute && t.until <= 24 * 60);
  return (
    <div className="watch-lock-panel floating" role="dialog" aria-label="封盘" data-overlay-open data-capture-skip>
      <div className="watch-library-head">
        <h2 className="text-body font-semibold text-1">封盘</h2>
        <span className={cn("text-caption", status.locked ? "text-warn" : "text-3")}>{status.text}</span>
        <button type="button" onClick={onClose} aria-label="关闭" className="ml-auto inline-flex h-7 w-7 items-center justify-center rounded text-2 hover:bg-layer hover:text-1"><X size={15} /></button>
      </div>
      <div className="watch-lock-body">
        <p className="text-caption text-3">交易时段里把盯盘遮住，只留一条说明和解锁入口，管住手。只在交易日生效，时间按北京时间。</p>
        {error && <p role="alert" className="text-caption text-warn">{error}</p>}
        <section>
          <h3 className="watch-lock-h">配置{frozen && <span className="ml-2 font-normal text-warn">封盘生效期间不能改，先强制解锁</span>}</h3>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Switch on={c.enabled} disabled={frozen} onChange={enabled => onConfig({ enabled })}>按时段封盘</Switch>
            <label className="inline-flex items-center gap-1.5 text-caption text-2">从
              <input type="time" aria-label="封盘开始时间" className={cn(CONTROL, "num")} disabled={frozen} value={timeInput(c.start)}
                onChange={e => { const m = parseTimeInput(e.target.value); if (m != null) onConfig({ start: m }); }} />
              到
              <input type="time" aria-label="封盘结束时间" className={cn(CONTROL, "num")} disabled={frozen} value={timeInput(c.end)}
                onChange={e => { const m = parseTimeInput(e.target.value); if (m != null) onConfig({ end: m }); }} />
            </label>
            <Switch on={c.lunch} disabled={frozen} onChange={lunch => onConfig({ lunch })}>午休照封</Switch>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="text-caption text-2">遮住</span>
            {LOCK_PAGES.map(p => <Switch key={p.key} on={c.pages[p.key]} disabled={frozen} onChange={on => onConfig({ pages: { [p.key]: on } })}>{p.label.replace("盯盘 · ", "")}</Switch>)}
          </div>
          <p className="mt-1.5 text-micro text-3">{LOCK_SCOPE_NOTE}</p>
        </section>
        <section>
          <h3 className="watch-lock-h">临时封盘</h3>
          <div className="flex flex-wrap items-center gap-2">
            {temps.map(t => <Button key={t.label} size="sm" onClick={() => onTemp(t.until)} disabled={status.by === "temp"}>{t.label}</Button>)}
            <span className="text-caption text-3">不管上面的配置，从现在封到那一刻；休市日也可以用。</span>
          </div>
        </section>
        <section>
          <h3 className="watch-lock-h">封盘记录 <span className="num font-normal text-3">{doc.log.length} 条</span></h3>
          {!doc.log.length ? <p className="text-caption text-3">还没有记录。改配置、临时封盘、强制解锁都会记在这里。</p>
            : <ol className="watch-lock-log" aria-label="封盘记录">{doc.log.slice(0, 20).map((e, i) => <li key={`${e.at}-${i}`}>
                <span className="font-mono text-3">{e.at}</span><span className="text-2">{KIND_TEXT[e.kind]}</span><span className="min-w-0 flex-1 text-1">{e.text}</span>
              </li>)}</ol>}
        </section>
      </div>
    </div>
  );
}

/** 页头按钮 + 浮层 */
export function LockButton({ now }: { now: LockNow }) {
  const { doc, error, configure, tempLock, hydrate, clearError } = useLockStore();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  useEffect(() => { hydrate(); }, [hydrate]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (!isImeComposing(e) && e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);
  const status = lockStatus(doc, now);
  return (
    <span className="relative" data-capture-skip ref={anchor}>
      <button type="button" className="watch-tool" aria-haspopup="dialog" aria-expanded={open} data-on={status.locked ? "true" : undefined} title={status.text}
        onClick={() => { clearError(); setOpen(v => !v); }}>
        <Lock className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />封盘{status.locked ? "中" : doc.config.enabled ? " · 已开" : ""}
      </button>
      {open && <Anchored anchor={anchor}><LockPanelView doc={doc} now={now} error={error} onConfig={patch => configure(patch, now)} onTemp={until => tempLock(until, now)} onClose={() => setOpen(false)} /></Anchored>}
    </span>
  );
}
