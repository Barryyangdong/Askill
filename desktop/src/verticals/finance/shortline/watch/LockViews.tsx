/**
 * 封盘的界面：页头「封盘」按钮和它的浮层（配置、临时封盘、封盘记录），以及遮住页面时显示的那一块（说明 + 强制解锁）。
 * 封不封只听服务端（视图 shortline_watch_lock 的 state）：页面每 15 秒问一次，到点（这一段结束、下一段开始）再问一次；
 * 状态在 stores.ts 的 useLockStore，页面要用的纯函数在 lockdown.ts。
 */
import { isImeComposing } from "../../../../core/lib/hotkeys";
import { useEffect, useRef, useState } from "react";
import { Anchored } from "./Anchored";
import { Lock, LockOpen, Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { cn } from "@/lib/utils";
import {
  LOCK_PAGES, LOCK_SCOPE_NOTE, LOCK_WINDOWS_MAX, RECORD_KIND_TEXT, TEMP_MINUTES_MAX, UNLOCK_SCOPE_NOTE, beijingStamp, configText, nextWindow, pageLocked, windowsIssue, windowsText,
  type LockConfig, type LockPage, type LockState, type LockView, type LockWindow,
} from "./lockdown";
import { useLockStore, type LockTempArg } from "./stores";

const CONTROL = "h-7 rounded border border-line-strong bg-selected px-2 text-caption text-1 disabled:opacity-50";
const POLL_MS = 15_000;

/** 北京时间今天 HH:MM 离现在还有多少毫秒（已经过了 → 负数） */
function msUntilBeijing(hm: string, now: Date): number {
  const t = new Date(now.getTime() + 8 * 3600_000);
  const minute = t.getUTCHours() * 60 + t.getUTCMinutes();
  const want = Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));
  return (want - minute) * 60_000 - t.getUTCSeconds() * 1000;
}

/**
 * 页面级：把封盘读数和服务端对齐（进页面取一次、每 15 秒一次、切回页面时一次、到下一个时段边界时一次），
 * 返回这个形态此刻要不要遮。一个页面只调一次。
 */
export function useLockGuard(page: LockPage): boolean {
  const hydrate = useLockStore(s => s.hydrate);
  const refresh = useLockStore(s => s.refresh);
  useEffect(() => {
    void hydrate();
    const t = window.setInterval(() => { if (document.visibilityState !== "hidden") void refresh(); }, POLL_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.clearInterval(t); document.removeEventListener("visibilitychange", onVisible); };
  }, [hydrate, refresh]);
  // 到点再问一次：这一段封盘结束、强制解锁到期、下一段时段开始（含午休的两头），不等下一轮 15 秒
  const until = useLockStore(s => s.state?.until ?? s.state?.unlocked_until ?? null);
  const edges = useLockStore(s => (s.view?.config.enabled ? [...s.view.config.windows.flatMap(w => [w.start, w.end]), "11:30", "13:00"].join(",") : ""));
  useEffect(() => {
    const now = new Date();
    const waits = [until ? Date.parse(until) - now.getTime() : NaN, ...edges.split(",").filter(Boolean).map(hm => msUntilBeijing(hm, now))].filter(ms => Number.isFinite(ms) && ms > 0);
    if (!waits.length) return;
    const t = window.setTimeout(() => void refresh(), Math.min(...waits) + 800);
    return () => window.clearTimeout(t);
  }, [until, edges, refresh]);
  return useLockStore(s => pageLocked(s.state, page));
}

/** 封盘生效时页面上只留这一块：说明 + 解锁入口 */
export function LockScreenView({ state, view, page, notice, error, busy, onUnlock }: {
  state: LockState; view: LockView | null; page: LockPage; notice?: string | null; error: string | null; busy?: boolean; onUnlock: (phrase: string, reason: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [phrase, setPhrase] = useState("");
  const [reason, setReason] = useState("");
  const label = LOCK_PAGES.find(p => p.key === page)?.label ?? "盯盘";
  const want = view?.unlock_phrase ?? "我确认解锁", min = view?.unlock_reason_min ?? 4;
  return (
    <div className="watch-lock panel" role="status" aria-label="封盘中">
      <Lock className="h-5 w-5 text-2" strokeWidth={1.75} aria-hidden="true" />
      <h2 className="text-title font-semibold text-1">封盘中</h2>
      <p className="text-body text-2">{state.reason}。</p>
      <p className="max-w-xl text-caption text-3">「{label}」已遮住，盘中读数、行情池和异动都不显示。{state.until_hm && <>到 <span className="num">{state.until_hm}</span> 自动解除。</>}这是你自己定的纪律，{state.source === "temp" ? "这次是临时封盘。" : view ? `配置：${configText(view.config)}。` : ""}</p>
      {state.trading_day_note && <p className="max-w-xl text-caption text-warn">{state.trading_day_note}。</p>}
      {notice && <p className="max-w-xl text-caption text-warn">{notice}</p>}
      {!open ? <Button size="sm" variant="ghost" onClick={() => setOpen(true)} icon={<LockOpen aria-hidden="true" />}>强制解锁</Button> : (
        <form className="watch-lock-form" onSubmit={e => { e.preventDefault(); onUnlock(phrase, reason); }}>
          <p className="text-caption text-2">{UNLOCK_SCOPE_NOTE}{state.until_hm && <>这一段到 <span className="num">{state.until_hm}</span>。</>}</p>
          <label className="watch-lock-field">原样输入「{want}」
            <input className={cn(CONTROL, "w-full")} aria-label="确认文字" value={phrase} onChange={e => setPhrase(e.target.value)} autoComplete="off" />
          </label>
          <label className="watch-lock-field">解锁原因（至少 {min} 个字）
            <input className={cn(CONTROL, "w-full")} aria-label="解锁原因" value={reason} onChange={e => setReason(e.target.value)} autoComplete="off" maxLength={200} />
          </label>
          {error && <p role="alert" className="text-caption text-warn">{error}</p>}
          <div className="flex gap-2"><Button size="sm" variant="danger" type="submit" disabled={busy}>确认解锁</Button><Button size="sm" variant="ghost" onClick={() => setOpen(false)}>算了</Button></div>
        </form>
      )}
    </div>
  );
}

export function LockScreen({ page }: { page: LockPage }) {
  const { state, view, notice, error, busy, unlock } = useLockStore();
  if (!state) return null;
  return <LockScreenView state={state} view={view} page={page} notice={notice} error={error} busy={busy} onUnlock={(p, r) => void unlock(p, r)} />;
}

/** 时段编辑：改完点「保存时段」才提交（一格一格改的中间状态不发给服务端） */
function WindowsEditor({ config, frozen, busy, onSave }: { config: LockConfig; frozen: boolean; busy?: boolean; onSave: (windows: LockWindow[]) => void }) {
  const [draft, setDraft] = useState<LockWindow[] | null>(null);
  const saved = windowsText(config.windows);
  // 服务端的时段变了（存上了、别处改了）：草稿作废
  useEffect(() => { setDraft(null); }, [saved]);
  const rows = draft ?? config.windows;
  const issue = draft ? windowsIssue(draft) : null;
  const edit = (i: number, patch: Partial<LockWindow>) => setDraft(rows.map((w, k) => (k === i ? { ...w, ...patch } : w)));
  const more = nextWindow(rows);
  return (
    <div className="mt-2">
      <ol className="flex flex-col gap-1.5" aria-label="封盘时段">
        {rows.map((w, i) => (
          <li key={i} className="flex flex-wrap items-center gap-1.5 text-caption text-2">
            <span className="num w-10 text-3">第 {i + 1} 段</span>
            <input type="time" aria-label={`第 ${i + 1} 段开始时间`} className={cn(CONTROL, "num")} disabled={frozen} value={w.start} onChange={e => edit(i, { start: e.target.value })} />
            <span>到</span>
            <input type="time" aria-label={`第 ${i + 1} 段结束时间`} className={cn(CONTROL, "num")} disabled={frozen} value={w.end} onChange={e => edit(i, { end: e.target.value })} />
            <button type="button" className="inline-flex h-7 w-7 items-center justify-center rounded text-2 hover:bg-layer hover:text-1 disabled:opacity-40" disabled={frozen}
              aria-label={`删掉第 ${i + 1} 段`} title="删掉这一段" onClick={() => setDraft(rows.filter((_, k) => k !== i))}><Trash2 size={14} strokeWidth={1.75} aria-hidden="true" /></button>
          </li>
        ))}
        {!rows.length && <li className="text-caption text-3">没有时段：开了也只有午休那一段（午休照封时）会封。</li>}
      </ol>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" disabled={frozen || !more} icon={<Plus aria-hidden="true" />} title={more ? "在最后一段后面再加一段" : `最多 ${LOCK_WINDOWS_MAX} 段`}
          onClick={() => more && setDraft([...rows, more])}>添加一段</Button>
        {draft && <>
          <Button size="sm" variant="primary" disabled={frozen || busy || Boolean(issue)} onClick={() => onSave(draft)}>保存时段</Button>
          <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>不改了</Button>
          <span className={cn("text-caption", issue ? "text-warn" : "text-3")} role={issue ? "alert" : undefined}>{issue ?? "时段改了还没保存。"}</span>
        </>}
      </div>
    </div>
  );
}

/** 「封盘」浮层：配置、临时封盘、记录 */
export function LockPanelView({ view, state, notice, error, busy, onConfig, onTemp, onClose }: {
  view: LockView | null; state: LockState | null; notice?: string | null; error: string | null; busy?: boolean;
  onConfig: (config: LockConfig) => void; onTemp: (arg: LockTempArg, reason?: string) => void; onClose: () => void;
}) {
  const [minutes, setMinutes] = useState("45");
  const [why, setWhy] = useState("");
  const frozen = Boolean(state?.locked);
  const c = view?.config;
  const custom = Number(minutes);
  const customOk = Number.isInteger(custom) && custom >= 1 && custom <= TEMP_MINUTES_MAX;
  const temping = state?.source === "temp";
  return (
    <div className="watch-lock-panel floating" role="dialog" aria-label="封盘" data-overlay-open data-capture-skip>
      <div className="watch-library-head">
        <h2 className="text-body font-semibold text-1">封盘</h2>
        <span className={cn("text-caption", state?.locked ? "text-warn" : "text-3")}>{state ? `${state.reason}。` : "正在取封盘状态"}</span>
        <button type="button" onClick={onClose} aria-label="关闭" className="ml-auto inline-flex h-7 w-7 items-center justify-center rounded text-2 hover:bg-layer hover:text-1"><X size={15} /></button>
      </div>
      <div className="watch-lock-body">
        <p className="text-caption text-3">交易时段里把盯盘遮住，只留一条说明和解锁入口，管住手。封不封由本机服务按北京时间判定，换浏览器、开多个页面都是同一份。</p>
        {state?.trading_day_note && <p className="text-caption text-warn">{state.trading_day_note}。</p>}
        {notice && <p role="status" className="text-caption text-warn">{notice}</p>}
        {error && <p role="alert" className="text-caption text-warn">{error}</p>}
        {!c ? <p className="text-caption text-3" role="status">封盘配置还没从服务端取到，取到之前不能改。</p> : (
          <section>
            <h3 className="watch-lock-h">配置{frozen && <span className="ml-2 font-normal text-warn">封盘中不能改，先强制解锁</span>}</h3>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Switch on={c.enabled} disabled={frozen || busy} onChange={enabled => onConfig({ ...c, enabled })}>按时段封盘</Switch>
              <Switch on={c.lunch_locked} disabled={frozen || busy} onChange={lunch_locked => onConfig({ ...c, lunch_locked })} title="午休 11:30–13:00">午休照封</Switch>
              <Switch on={c.trading_days_only} disabled={frozen || busy} onChange={trading_days_only => onConfig({ ...c, trading_days_only })} title="按交易日历判断；关掉以后休市日也按时段封">只在交易日</Switch>
            </div>
            <WindowsEditor config={c} frozen={frozen} busy={busy} onSave={windows => onConfig({ ...c, windows })} />
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className="text-caption text-2">遮住</span>
              {LOCK_PAGES.map(p => <Switch key={p.key} on={c.pages[p.key]} disabled={frozen || busy} onChange={on => onConfig({ ...c, pages: { ...c.pages, [p.key]: on } })}>{p.label.replace("盯盘 · ", "")}</Switch>)}
            </div>
            <p className="mt-1.5 text-micro text-3">{LOCK_SCOPE_NOTE}今天{state ? (state.trading_day ? "是交易日" : "休市") : "是不是交易日还不知道"}{state?.trading_day_basis === "weekday" ? "（按星期几估的）" : ""}。</p>
          </section>
        )}
        <section>
          <h3 className="watch-lock-h">临时封盘</h3>
          <div className="flex flex-wrap items-center gap-2">
            {[30, 60, 120].map(m => <Button key={m} size="sm" disabled={temping || busy} onClick={() => onTemp({ minutes: m }, why)}>{m < 60 ? `${m} 分钟` : `${m / 60} 小时`}</Button>)}
            <Button size="sm" disabled={temping || busy} onClick={() => onTemp({ until: "close" }, why)} title="封到今天 15:00；15:00 以后不能用">封到收盘</Button>
            <label className="inline-flex items-center gap-1.5 text-caption text-2">
              <input type="number" min={1} max={TEMP_MINUTES_MAX} step={1} aria-label="临时封盘分钟数" className={cn(CONTROL, "num w-16")} value={minutes} onChange={e => setMinutes(e.target.value)} />分钟
            </label>
            <Button size="sm" disabled={temping || busy || !customOk} onClick={() => onTemp({ minutes: custom }, why)} title={customOk ? undefined : `填 1–${TEMP_MINUTES_MAX} 的整数`}>开始</Button>
          </div>
          <label className="mt-2 flex flex-wrap items-center gap-1.5 text-caption text-2">为什么封（可不写）
            <input className={cn(CONTROL, "min-w-0 flex-1")} aria-label="临时封盘原因" value={why} onChange={e => setWhy(e.target.value)} maxLength={200} autoComplete="off" />
          </label>
          <p className="mt-1.5 text-micro text-3">不看上面的配置，从现在起看板和全屏看板都遮；休市日也可以用。{temping && state?.until_hm ? `现在这次封到 ${state.until_hm}。` : ""}</p>
        </section>
        <section>
          <h3 className="watch-lock-h">封盘记录 <span className="num font-normal text-3">{view?.records.length ?? 0} 条</span></h3>
          {!view?.records.length ? <p className="text-caption text-3">还没有记录。改配置、临时封盘、强制解锁都会记在这里。</p>
            : <ol className="watch-lock-log" aria-label="封盘记录">{view.records.slice(0, 30).map((e, i) => <li key={`${e.at}-${i}`}>
                <span className="font-mono text-3">{beijingStamp(e.at)}</span><span className="text-2">{RECORD_KIND_TEXT[e.kind] ?? e.kind}</span>
                <span className="min-w-0 flex-1 text-1">{e.detail}{e.reason ? `；原因：${e.reason}` : ""}</span>
              </li>)}</ol>}
        </section>
      </div>
    </div>
  );
}

/** 页头按钮 + 浮层。封盘读数的轮询由页面的 useLockGuard 管 */
export function LockButton() {
  const { view, state, notice, error, busy, configure, tempLock, refresh, clearError } = useLockStore();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (!isImeComposing(e) && e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);
  return (
    <span className="relative" data-capture-skip ref={anchor}>
      <button type="button" className="watch-tool" aria-haspopup="dialog" aria-expanded={open} data-on={state?.locked ? "true" : undefined} title={state?.reason ?? "封盘"}
        onClick={() => { clearError(); if (!open) void refresh(); setOpen(v => !v); }}>
        <Lock className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />封盘{state?.locked ? "中" : view?.config.enabled ? " · 已开" : ""}
      </button>
      {open && <Anchored anchor={anchor}><LockPanelView view={view} state={state} notice={notice} error={error} busy={busy}
        onConfig={config => void configure(config)} onTemp={(arg, reason) => void tempLock(arg, reason)} onClose={() => setOpen(false)} /></Anchored>}
    </span>
  );
}
