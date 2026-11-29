/**
 * 全局交易日：「现在看的是哪一天、盘中还是收盘」只有这一份。
 *
 * - 顶栏的交易日条、命令面板、快捷键 [ ] I 都改这里；页面读 `useTradingDay()`，或者照旧读地址里的 `?date=`。
 * - 和地址双向同步（`TradingDayUrlSync` 挂在外壳里）：旧书签 `?date=2026-11-20` 打开就是那天；在条上换日子，地址跟着换。
 *   🔴 只在「认交易日」的页面上写地址（复盘、盯盘）：选手分析的 `?date=` 是比赛日，回测的 `?mode=` 是另一回事，不能碰。
 * - 交易日历复用 `fetch_trade_calendar`（后端默认读快照，按天缓存）；这里再按北京日期缓存一份，同一天只取一次。
 */
import { useCallback, useEffect, useRef } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { create } from "zustand";

import {
  EMPTY_CALENDAR, ISO_DAY, addDays, beijingToday, calendarFromEnvelope, defaultMode, isWeekend, snapToTradingDay, stepTradingDay,
  type CalendarFacts, type TradingMode,
} from "./tradingCalendar.ts";

export type { TradingMode } from "./tradingCalendar.ts";

type CalendarState = "idle" | "loading" | "ready" | "failed";

interface TradingDayStore {
  /** 用户选的那天；null = 跟着最新 */
  picked: string | null;
  /** 用户选的时态；null = 按交易时段自动 */
  pickedMode: TradingMode | null;
  calendar: CalendarFacts;
  calendarState: CalendarState;
  calendarError: string | null;
  set: (patch: Partial<Pick<TradingDayStore, "picked" | "pickedMode">>) => void;
}

export const useTradingDayStore = create<TradingDayStore>((set) => ({
  picked: null,
  pickedMode: null,
  calendar: EMPTY_CALENDAR,
  calendarState: "idle",
  calendarError: null,
  set: (patch) => set(patch),
}));

/** 日历没取到时的兜底：今天（周末退到周五）当最近交易日。界面会标「日历未核对」 */
export function fallbackCalendar(today = beijingToday()): CalendarFacts {
  let d = today;
  while (isWeekend(d)) d = addDays(d, -1);
  return { tradingDates: [], latest: d, phase: null };
}

const CACHE_KEY = "askill-trade-calendar";
let inflight: Promise<void> | null = null;

/** 取交易日历（同一个北京日只取一次；失败了下次再试） */
export function loadTradingCalendar(refresh = false): Promise<void> {
  const store = useTradingDayStore.getState();
  const today = beijingToday();
  if (!refresh && store.calendarState === "ready") return Promise.resolve();
  if (!refresh) {
    try {
      const raw = sessionStorage.getItem(CACHE_KEY);
      const saved = raw ? JSON.parse(raw) as { day: string; facts: CalendarFacts } : null;
      if (saved?.day === today && saved.facts?.latest) {
        useTradingDayStore.setState({ calendar: saved.facts, calendarState: "ready", calendarError: null });
        return Promise.resolve();
      }
    } catch { /* 存储不可用：照常去取 */ }
  }
  if (inflight) return inflight;
  useTradingDayStore.setState({ calendarState: "loading" });
  inflight = import("./backend.ts")
    .then(({ backend }) => backend.fetch("fetch_trade_calendar", { symbol: "300308", refresh }))
    .then((r) => {
      const facts = calendarFromEnvelope(r.envelope);
      if (!facts) throw new Error("交易日历的返回里没有交易日");
      useTradingDayStore.setState({ calendar: facts, calendarState: "ready", calendarError: null });
      try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ day: today, facts })); } catch { /* 不缓存也能用 */ }
    })
    .catch((e: unknown) => {
      useTradingDayStore.setState({ calendarState: "failed", calendarError: e instanceof Error ? e.message : String(e) });
    })
    .finally(() => { inflight = null; });
  return inflight;
}

/** 当前生效的日历：没取到就用兜底 */
export function effectiveCalendar(s: Pick<TradingDayStore, "calendar">): CalendarFacts {
  return s.calendar.latest ? s.calendar : fallbackCalendar();
}

export interface TradingDay {
  /** 生效的交易日（YYYY-MM-DD） */
  date: string;
  mode: TradingMode;
  /** 看的是最近一个交易日 */
  isLatest: boolean;
  /** 最近一个交易日 */
  latest: string;
  calendar: CalendarFacts;
  /** 日历是 baostock 核对过的（false = 按工作日估计） */
  verified: boolean;
  calendarState: CalendarState;
  setDate: (day: string | null) => void;
  setMode: (mode: TradingMode | null) => void;
  toggleMode: () => void;
  /** 上一个 / 下一个交易日；走不动返回 false */
  step: (dir: 1 | -1) => boolean;
  goLatest: () => void;
}

export type TradingDayState = Pick<TradingDay, "date" | "mode" | "isLatest" | "latest" | "calendar" | "verified" | "calendarState">;

/** 由 store 的几项算出生效的交易日 */
export function computeTradingDay(s: Pick<TradingDayStore, "picked" | "pickedMode" | "calendar" | "calendarState">): TradingDayState {
  const cal = effectiveCalendar(s);
  const latest = cal.latest!;
  const date = s.picked && s.picked <= latest ? s.picked : latest;
  return {
    date, latest, calendar: cal, calendarState: s.calendarState,
    verified: s.calendarState === "ready",
    isLatest: date === latest,
    mode: s.pickedMode ?? defaultMode(date, cal),
  };
}

/** 不在 React 里也能用（快捷键、命令面板的命令） */
export const tradingDayActions = {
  state(): TradingDayState {
    return computeTradingDay(useTradingDayStore.getState());
  },
  setDate(day: string | null) {
    const s = useTradingDayStore.getState();
    if (day === null || !ISO_DAY.test(day)) { s.set({ picked: null }); return; }
    const cal = effectiveCalendar(s);
    const snapped = snapToTradingDay(day, cal);
    s.set({ picked: snapped === cal.latest ? null : snapped });
  },
  setMode(mode: TradingMode | null) {
    useTradingDayStore.getState().set({ pickedMode: mode });
  },
  toggleMode() {
    const { mode } = tradingDayActions.state();
    tradingDayActions.setMode(mode === "intraday" ? "close" : "intraday");
  },
  step(dir: 1 | -1): boolean {
    const { date, calendar } = tradingDayActions.state();
    const next = stepTradingDay(date, dir, calendar);
    if (!next) return false;
    tradingDayActions.setDate(next);
    return true;
  },
  goLatest() {
    useTradingDayStore.getState().set({ picked: null, pickedMode: null });
  },
};

export function useTradingDay(): TradingDay {
  const picked = useTradingDayStore((s) => s.picked);
  const pickedMode = useTradingDayStore((s) => s.pickedMode);
  const calendar = useTradingDayStore((s) => s.calendar);
  const calendarState = useTradingDayStore((s) => s.calendarState);
  useEffect(() => { void loadTradingCalendar(); }, []);
  const state = computeTradingDay({ picked, pickedMode, calendar, calendarState });
  const setDate = useCallback((d: string | null) => tradingDayActions.setDate(d), []);
  const setMode = useCallback((m: TradingMode | null) => tradingDayActions.setMode(m), []);
  const toggleMode = useCallback(() => tradingDayActions.toggleMode(), []);
  const step = useCallback((dir: 1 | -1) => tradingDayActions.step(dir), []);
  const goLatest = useCallback(() => tradingDayActions.goLatest(), []);
  return { ...state, setDate, setMode, toggleMode, step, goLatest };
}

/** 认交易日的页面：只在这些地址上读写 `?date=` / `?mode=` */
export function tradingDayPath(path: string): boolean {
  return path === "/shortline" || path.startsWith("/shortline/") || path === "/watch" || path.startsWith("/watch/");
}

/**
 * 交易日条改了日子 / 时态之后地址该是什么样：只动 date / mode；
 * 换了日子就退出提醒上下文（reminder / reminderDay）和样本日（sampleDate）—— 和原来页面里手选日期的规矩一样。
 */
export function paramsForTradingDay(prev: URLSearchParams, picked: string | null, mode: TradingMode | null, dateChanged: boolean): URLSearchParams {
  const next = new URLSearchParams(prev);
  if (picked) next.set("date", picked); else next.delete("date");
  if (mode) next.set("mode", mode); else next.delete("mode");
  if (dateChanged) for (const k of ["reminder", "reminderDay", "sampleDate"]) next.delete(k);
  return next;
}

const readDate = (v: string | null) => (v && ISO_DAY.test(v) ? v : null);
const readMode = (v: string | null): TradingMode | null => (v === "intraday" || v === "close" ? v : null);

/**
 * 地址 ⇄ 交易日。挂在外壳里一次。
 * - 地址变了（打开书签、点了带 ?date= 的链接、浏览器后退）：以地址为准。
 * - 交易日条 / 快捷键改了：写回地址（replace，不往历史里塞一串日子）。
 * - 进了一个不带 ?date= 的复盘 / 盯盘地址，而全局正看着某一天：把那天补进地址，页面和条上说的是同一天。
 */
export function TradingDayUrlSync() {
  const { pathname } = useLocation();
  const [params, setParams] = useSearchParams();
  const picked = useTradingDayStore((s) => s.picked);
  const pickedMode = useTradingDayStore((s) => s.pickedMode);
  const aware = tradingDayPath(pathname);
  const urlDate = aware ? readDate(params.get("date")) : null;
  const urlMode = aware ? readMode(params.get("mode")) : null;
  const seen = useRef<{ url: string; store: string } | null>(null);
  const urlSig = `${pathname}|${urlDate ?? ""}|${urlMode ?? ""}`;
  const storeSig = `${picked ?? ""}|${pickedMode ?? ""}`;

  useEffect(() => { void loadTradingCalendar(); }, []);

  useEffect(() => {
    // 🔴 store 的值现读，不用渲染时的闭包：开发模式下 effect 会跑两遍，第二遍的闭包还是旧值，
    //    拿它去写地址会把刚从地址读进来的日子又抹掉（连带清掉 sampleDate）。
    const st = useTradingDayStore.getState();
    const storeNow = `${st.picked ?? ""}|${st.pickedMode ?? ""}`;
    const last = seen.current;
    seen.current = { url: urlSig, store: storeNow };
    if (!aware) return;
    const urlChanged = last === null || last.url !== urlSig;
    const storeChanged = last !== null && last.store !== storeNow;
    if (storeChanged && !urlChanged) {
      // 条上 / 快捷键改的：写回地址
      const dateChanged = last.store.split("|")[0] !== (st.picked ?? "");
      setParams((prev) => paramsForTradingDay(prev, st.picked, st.pickedMode, dateChanged), { replace: true });
      return;
    }
    if (!urlChanged) return;
    // 地址里有就听地址的
    if (urlDate || urlMode) {
      const patch: Partial<Pick<TradingDayStore, "picked" | "pickedMode">> = {};
      if (urlDate && urlDate !== st.picked) patch.picked = urlDate;
      if (urlMode && urlMode !== st.pickedMode) patch.pickedMode = urlMode;
      if (Object.keys(patch).length) {
        st.set(patch);
        seen.current = { url: urlSig, store: `${patch.picked ?? st.picked ?? ""}|${patch.pickedMode ?? st.pickedMode ?? ""}` };
      }
    }
    // 地址里没有、而全局选着某天：补进地址
    if ((!urlDate && st.picked) || (!urlMode && st.pickedMode)) {
      setParams((prev) => {
        const next = new URLSearchParams(prev);
        if (!urlDate && st.picked) next.set("date", st.picked);
        if (!urlMode && st.pickedMode) next.set("mode", st.pickedMode);
        return next;
      }, { replace: true });
    }
  }, [aware, urlSig, storeSig, urlDate, urlMode, setParams]);

  return null;
}
