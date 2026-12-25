/**
 * 全局交易日：「现在看的是哪一天、盘中还是收盘」只有这一份。
 *
 * - 顶栏的交易日条、命令面板、快捷键 [ ] I 都改这里；页面读 `useTradingDay()`，或者照旧读地址里的 `?date=`。
 * - 和地址双向同步（`TradingDayUrlSync` 挂在外壳里）：旧书签 `?date=2026-11-20` 打开就是那天；在条上换日子，地址跟着换。
 *   🔴 只在「认交易日」的页面上写地址（复盘、盯盘）：选手分析的 `?date=` 是比赛日，回测的 `?mode=` 是另一回事，不能碰。
 * - 交易日历读 `trade_calendar` 视图（本机服务每天取一次、各页共用的那份）；这里再按北京日期缓存一份，同一天只取一次。
 *   每次只返回近 30 天；取到的窗口在本机（localStorage）接成一段已核对历史，核对范围随使用一天天往前延，
 *   不为此多发请求、不加大窗口。没取到隔一阵再试、越隔越久；被拒了就停下，等权限回来（calendarGate）。断开一个多月的空档不补（没核对就是没核对），存储不可用时退回只有这次的窗口。
 */
import { useCallback, useEffect, useRef } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { create } from "zustand";

import { deniedByServer, waitForAccess } from "./accessGate.ts";
import {
  EMPTY_CALENDAR, ISO_DAY, addDays, beijingToday, calendarForMode, calendarFromView, dayStatus, defaultMode, isWeekend, latestClosedDay, mergeCalendarHistory, sessionPhaseNow, snapToTradingDay, stepTradingDay,
  type CalendarFacts, type CalendarHistory, type TradingMode,
} from "./tradingCalendar.ts";

export type { TradingMode } from "./tradingCalendar.ts";

const readDate = (v: string | null) => (v && ISO_DAY.test(v) ? v : null);
const readMode = (v: string | null): TradingMode | null => (v === "intraday" || v === "close" ? v : null);

type CalendarState = "idle" | "loading" | "ready" | "failed";

interface TradingDayStore {
  /** 用户选的那天；null = 跟着最新 */
  picked: string | null;
  /** 用户选的时态；null = 按交易时段自动 */
  pickedMode: TradingMode | null;
  calendar: CalendarFacts;
  calendarState: CalendarState;
  calendarError: string | null;
  /** 日历是哪个北京日取的：页面开过夜、日子变了就要重取，否则「最新交易日」一直停在昨天 */
  calendarDay: string | null;
  /** 此刻的交易时段（盘前 / 盘中 / 收盘后 …）：时段一变，「最新」和默认时态跟着重算 */
  phase: string;
  set: (patch: Partial<Pick<TradingDayStore, "picked" | "pickedMode">>) => void;
}

/**
 * 首屏直接从地址读一次（旧书签 `?date=` / `?mode=`）：不等外壳里的同步 effect，
 * 否则子页面的 effect 先跑，会先按「最新」取一遍数再换成地址里那天。
 */
function initialFromLocation(): Pick<TradingDayStore, "picked" | "pickedMode"> {
  try {
    if (typeof window === "undefined" || !tradingDayPath(window.location.pathname)) return { picked: null, pickedMode: null };
    const q = new URLSearchParams(window.location.search);
    return { picked: readDate(q.get("date")), pickedMode: readMode(q.get("mode")) };
  } catch { return { picked: null, pickedMode: null }; }
}


/** 日历没取到时的兜底：今天（周末退到周五）当最近交易日。界面会标「日历未核对」 */
export function fallbackCalendar(today = beijingToday()): CalendarFacts {
  let d = today;
  while (isWeekend(d)) d = addDays(d, -1);
  return { tradingDates: [], latest: d, phase: null };
}

const CACHE_KEY = "askill-trade-calendar";
const HISTORY_KEY = "askill-trade-calendar-history";

/**
 * 今天取到的日历，本标签页（sessionStorage）和本机（localStorage）各记一份：新开标签页、重开浏览器，
 * 同一个北京日里不用再等日历接口，复盘日第一帧就定得下来（复盘各分页凭它先发请求，不等页头）。
 */
function readCachedCalendar(today: string): CalendarFacts | null {
  for (const read of [() => sessionStorage, () => localStorage]) {
    try {
      const raw = read().getItem(CACHE_KEY);
      const saved = raw ? JSON.parse(raw) as { day: string; facts: CalendarFacts } : null;
      if (saved?.day === today && saved.facts?.latest && Array.isArray(saved.facts.tradingDates)) return saved.facts;
    } catch { /* 存储不可用：看下一处 */ }
  }
  return null;
}
function writeCachedCalendar(today: string, facts: CalendarFacts) {
  const raw = JSON.stringify({ day: today, facts });
  for (const store of [() => sessionStorage, () => localStorage]) {
    try { store().setItem(CACHE_KEY, raw); } catch { /* 不缓存也能用 */ }
  }
}

/** 建 store 时就把今天记住的日历摆上（不等页面的 effect），没有就是空的、等着去取 */
function initialCalendar(): Pick<TradingDayStore, "calendar" | "calendarState" | "calendarError" | "calendarDay"> {
  const empty = { calendar: EMPTY_CALENDAR, calendarState: "idle" as const, calendarError: null, calendarDay: null };
  if (typeof window === "undefined") return empty;
  const today = beijingToday();
  const facts = readCachedCalendar(today);
  return facts ? { calendar: facts, calendarState: "ready", calendarError: null, calendarDay: today } : empty;
}

export const useTradingDayStore = create<TradingDayStore>((set) => ({
  ...initialFromLocation(),
  phase: "",
  ...initialCalendar(),
  set: (patch) => set(patch),
}));

/** 本机的已核对历史；读不到（隐私模式、被清理、格式不对）就当没有 */
function readHistory(): CalendarHistory | null {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const h = raw ? JSON.parse(raw) as CalendarHistory : null;
    return h && typeof h.from === "string" && typeof h.to === "string" && Array.isArray(h.dates) ? h : null;
  } catch { return null; }
}
function writeHistory(h: CalendarHistory | null) {
  if (!h) return;
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(h)); } catch { /* 不存也能用：只是核对范围不往前延 */ }
}
let inflight: Promise<void> | null = null;

type CalendarFetcher = () => Promise<unknown>;
const defaultFetcher: CalendarFetcher = () =>
  import("./backend.ts").then(({ callBackend }) => callBackend("/view/trade_calendar"));

/** 没取到以后隔多久再试：半分钟起，每次翻倍，最多一刻钟 */
export const calendarRetryDelay = (failures: number): number => Math.min(15 * 60_000, 30_000 * 2 ** Math.max(0, failures - 1));

/**
 * 什么时候可以再发一次。全站只有一份日历，页面上每个用交易日的地方挂上来都会来要，
 * 所以「没取到先等等」「被拒了别再问」记在这里，不记在各处。
 */
const calendarGate = {
  failures: 0,
  nextAt: 0,
  /** 被拒了在等权限回来（或窗口重新获得焦点）：取消等待的函数；null = 没被拒 */
  waiting: null as (() => void) | null,
  open(now: number): boolean { return !this.waiting && now >= this.nextAt; },
  reset() { this.waiting?.(); this.waiting = null; this.failures = 0; this.nextAt = 0; },
};
/** 测试用：当作刚打开页面 */
export function resetCalendarGate(): void { calendarGate.reset(); }

interface CalendarDeps { today?: string; now?: number; fetchCalendar?: CalendarFetcher }
/** 取交易日历（同一个北京日只取一次；没取到隔一阵再试，被拒了等权限回来；北京日期变了视同没有缓存） */
export function loadTradingCalendar(deps: CalendarDeps = {}): Promise<void> {
  const store = useTradingDayStore.getState();
  const today = deps.today ?? beijingToday();
  if (store.calendarState === "ready" && store.calendarDay === today) return Promise.resolve();
  const saved = readCachedCalendar(today);
  if (saved) {
    calendarGate.reset();
    useTradingDayStore.setState({ calendar: saved, calendarState: "ready", calendarError: null, calendarDay: today });
    return Promise.resolve();
  }
  if (inflight) return inflight;
  const clock = () => deps.now ?? Date.now();
  if (!calendarGate.open(clock())) return Promise.resolve();
  const later = () => { calendarGate.failures += 1; calendarGate.nextAt = clock() + calendarRetryDelay(calendarGate.failures); };
  useTradingDayStore.setState({ calendarState: "loading" });
  inflight = (deps.fetchCalendar ?? defaultFetcher)()
    .then((view) => {
      const fetched = calendarFromView(view);
      if (!fetched) throw new Error("交易日历的返回里没有交易日");
      const { facts, history } = mergeCalendarHistory(fetched, readHistory());
      writeHistory(history);
      // 本机服务那份是哪天的就记哪天：零点刚过它还没取到今天的，拿到的是昨天那份，不能当成今天的存一整天
      const day = (view as { day?: unknown }).day;
      const calendarDay = typeof day === "string" && ISO_DAY.test(day) ? day : today;
      useTradingDayStore.setState({ calendar: facts, calendarState: "ready", calendarError: null, calendarDay });
      if (calendarDay !== today) { later(); return; }
      calendarGate.reset();
      writeCachedCalendar(today, facts);
    })
    .catch((e: unknown) => {
      useTradingDayStore.setState({ calendarState: "failed", calendarError: e instanceof Error ? e.message : String(e) });
      if (deniedByServer(e)) {
        calendarGate.waiting = waitForAccess(() => { calendarGate.waiting = null; void loadTradingCalendar({ fetchCalendar: deps.fetchCalendar }); });
      } else later();
    })
    .finally(() => { inflight = null; });
  return inflight;
}

const pageHidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";
/**
 * 定时检查（每 30 秒、标签页重新露出来时）：今天的日历还没有 —— 页面开过夜、日子变了，或者一直没取到 —— 就去取。
 * 标签页藏着、正在取、还没到重试的时候、被拒了在等权限，都不发。返回这次发起的取数，没发起是 null。
 */
export function refreshCalendarIfStale(deps: CalendarDeps & { hidden?: boolean } = {}): Promise<void> | null {
  const st = useTradingDayStore.getState();
  const today = deps.today ?? beijingToday();
  if ((deps.hidden ?? pageHidden()) || inflight || (st.calendarState === "ready" && st.calendarDay === today)) return null;
  return calendarGate.open(deps.now ?? Date.now()) ? loadTradingCalendar(deps) : null;
}

/** 当前生效的日历：没取到就用兜底 */
export function effectiveCalendar(s: Pick<TradingDayStore, "calendar">): CalendarFacts {
  return s.calendar.latest ? s.calendar : fallbackCalendar();
}

/**
 * 复盘日的本机估计：日历核对过（今天取到的或本机记住的）才给，否则 null（照旧等后端定）。
 * - 跟着最新（date 不给）：最近一个已收盘的交易日 —— 与后端 session.ts 的 review_date 同一口径（盘前 / 盘中看上一交易日，收盘后看今天）。
 * - 钉了某天：那天在核对范围内是交易日、且已收盘，才给那天；节假日、还没到的日子交给后端说清楚。
 * 复盘各分页拿它先发请求，不等页头那一次往返；后端定下的日子不一样时以后端为准（页面跟着换）。
 */
export function reviewDayGuess(date: string | undefined, s: Pick<TradingDayStore, "calendar" | "calendarState">, now = new Date()): string | null {
  if (s.calendarState !== "ready" || !s.calendar.latest) return null;
  const closed = latestClosedDay(s.calendar, now);
  if (!closed) return null;
  if (!date) return closed;
  return date <= closed && dayStatus(date, s.calendar) === "trading" ? date : null;
}

/** 同上，组件里用：日历一到、时段一变（09:30 / 15:00）跟着重算 */
export function useReviewDayGuess(date: string | undefined): string | null {
  // 订阅这三项只为跟着重画；值从 getState 现读（服务端渲染时 zustand 给的是初始状态，读不到已经备好的日历）
  useTradingDayStore((s) => s.calendar);
  useTradingDayStore((s) => s.calendarState);
  useTradingDayStore((s) => s.phase);
  return reviewDayGuess(date, useTradingDayStore.getState());
}

export interface TradingDay {
  /** 生效的交易日（YYYY-MM-DD） */
  date: string;
  mode: TradingMode;
  /** 看的是这个时态下最新的那天 */
  isLatest: boolean;
  /** 这个时态下最新的那天：盘中 = 最新交易日（今天是交易日就是今天）；收盘 = 最近一个已收盘的交易日 */
  latest: string;
  /** 用户在条上 / 地址里指定了日子（false = 跟着最新） */
  pinned: boolean;
  /** 原始交易日历（latest = 最新交易日，不分时态） */
  calendar: CalendarFacts;
  /** 按当前时态裁过的日历：步进、月历都用它（收盘时态下没收盘的今天算「还没到」） */
  navCalendar: CalendarFacts;
  /** 日历取到了（false = 全部按工作日估计）；取到了也只有 calendar.verifiedFrom 起的范围核对过 */
  verified: boolean;
  calendarState: CalendarState;
  setDate: (day: string | null) => void;
  setMode: (mode: TradingMode | null) => void;
  toggleMode: () => void;
  /** 上一个 / 下一个交易日；走不动返回 false */
  step: (dir: 1 | -1) => boolean;
  goLatest: () => void;
}

export type TradingDayState = Pick<TradingDay, "date" | "mode" | "isLatest" | "latest" | "pinned" | "calendar" | "navCalendar" | "verified" | "calendarState">;

/**
 * 由 store 的几项算出生效的交易日。统一口径：
 * - 时态：用户选了就听用户的；没选时，今天是交易日且没收盘、看的又是今天 → 盘中，其余收盘（defaultMode）。
 * - 「最新」随时态走：盘中 = 最新交易日（今天）；收盘 = 最近一个已收盘的交易日（盘中时段是上一交易日）。
 * - 选的日子晚于该时态的最新（比如盘中时段切到收盘、而选的是今天）→ 落到最新。
 */
export function computeTradingDay(s: Pick<TradingDayStore, "picked" | "pickedMode" | "calendar" | "calendarState">, now = new Date()): TradingDayState {
  const cal = effectiveCalendar(s);
  const pickedMode = s.pickedMode;
  const mode = pickedMode ?? defaultMode(s.picked && s.picked < cal.latest! ? s.picked : cal.latest!, cal, now);
  const latest = calendarForMode(mode, cal, now).latest!;
  // 用户钉了时态才按时态限制能走到哪天；时态跟着日子走时（没钉），能一路走回今天，走到今天自动变回盘中
  const navCalendar = pickedMode ? calendarForMode(pickedMode, cal, now) : cal;
  const date = s.picked && s.picked <= navCalendar.latest! ? s.picked : latest;
  return {
    date, latest, mode, calendar: cal, navCalendar, calendarState: s.calendarState,
    verified: s.calendarState === "ready",
    isLatest: date === latest,
    pinned: Boolean(s.picked),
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
    // 先按「选了这天」算时态，再看它是不是该时态下的最新：是就不钉住（之后跟着最新走）
    const cal = effectiveCalendar(s);
    const snapped = snapToTradingDay(day, cal);
    //（比较的是「不钉住时」会落到哪天：盘中时段没选时态时，选昨天要钉住，不然又回到今天）
    const unpinned = computeTradingDay({ ...s, picked: null });
    s.set({ picked: unpinned.date === snapped ? null : snapped });
  },
  setMode(mode: TradingMode | null) {
    useTradingDayStore.getState().set({ pickedMode: mode });
  },
  toggleMode() {
    const { mode } = tradingDayActions.state();
    tradingDayActions.setMode(mode === "intraday" ? "close" : "intraday");
  },
  step(dir: 1 | -1): boolean {
    const { date, navCalendar } = tradingDayActions.state();
    const next = stepTradingDay(date, dir, navCalendar);
    if (!next) return false;
    tradingDayActions.setDate(next);
    return true;
  },
  /** 回到当前时态下的最新那天（盘中 = 今天；收盘 = 最近已收盘的交易日）；时态不动 */
  goLatest() {
    useTradingDayStore.getState().set({ picked: null });
  },
};

export function useTradingDay(): TradingDay {
  const picked = useTradingDayStore((s) => s.picked);
  const pickedMode = useTradingDayStore((s) => s.pickedMode);
  const calendar = useTradingDayStore((s) => s.calendar);
  const calendarState = useTradingDayStore((s) => s.calendarState);
  // 时段变了（09:30 / 15:00）要重算「最新」和默认时态
  useTradingDayStore((s) => s.phase);
  useEffect(() => { void loadTradingCalendar(); }, []);
  const state = computeTradingDay({ picked, pickedMode, calendar, calendarState });
  const setDate = useCallback((d: string | null) => tradingDayActions.setDate(d), []);
  const setMode = useCallback((m: TradingMode | null) => tradingDayActions.setMode(m), []);
  const toggleMode = useCallback(() => tradingDayActions.toggleMode(), []);
  const step = useCallback((dir: 1 | -1) => tradingDayActions.step(dir), []);
  const goLatest = useCallback(() => tradingDayActions.goLatest(), []);
  return { ...state, setDate, setMode, toggleMode, step, goLatest };
}

/**
 * 全局交易日 → 今日页看什么（纯函数，单测在 test/trading_day.test.ts）。
 * - 跟着最新：看今天的实时台（休市日按收盘后看上一交易日，TodayDesk 自己处理）；
 *   只有「收盘」时态且最近已收盘的那天不是最新交易日（盘中时段切到收盘）时，回看那天的时点快照。
 * - 钉了某天：是今天 → 实时台；更早 → 回看那天的竞价与盘中时点快照。
 * - 阶段：收盘时态 → 收盘后视图；盘中时态但已收盘 / 休市（用户明确切到盘中）→ 盘中视图；其余按后端轮询的阶段。
 */
export function watchView(td: Pick<TradingDay, "date" | "mode" | "pinned" | "calendar">, now = new Date()): { date: string | null; stage?: "pre" | "auction" | "live" | "closed" } {
  const today = beijingToday(now);
  const replay = td.pinned ? td.date !== today : td.mode === "close" && td.date !== td.calendar.latest;
  if (replay) return { date: td.date };
  if (td.mode === "close") return { date: null, stage: "closed" };
  const phase = sessionPhaseNow(td.calendar, now);
  return { date: null, stage: phase === "post_close" || phase === "non_trading_day" ? "live" : undefined };
}

/**
 * 页面用的交易日：和 useTradingDay 一样，但地址里的 `?date=` / `?mode=` 优先。
 * 地址是页面的事实来源 —— 旧书签、站内带日期的链接、浏览器后退，第一次渲染就是那天，
 * 不用等外壳里的同步把它写进全局（那之前子页面的 effect 已经按「最新」取过一遍了）。
 * 交易日条改了日子：先改全局，同步随即写回地址，页面跟着地址走。
 */
export function usePageTradingDay(): TradingDay {
  const td = useTradingDay();
  const picked = useTradingDayStore((s) => s.picked);
  const pickedMode = useTradingDayStore((s) => s.pickedMode);
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const urlDate = readDate(params.get("date"));
  const urlMode = readMode(params.get("mode"));
  if (!tradingDayPath(pathname) || (!urlDate && !urlMode)) return td;
  if ((urlDate ?? picked) === picked && (urlMode ?? pickedMode) === pickedMode) return td;
  const state = computeTradingDay({ picked: urlDate ?? picked, pickedMode: urlMode ?? pickedMode, calendar: td.calendar, calendarState: td.calendarState });
  return { ...td, ...state };
}

/**
 * 复盘和盯盘各记各的日子：复盘里翻到哪天，不带进盯盘。
 * - 进盯盘(地址里没写日子)一律看今天(跟着最新);要看往日盯盘,从「回放」进去(地址带 ?date=)。
 * - 回到复盘(地址里没写日子)接着看上次在复盘里选的那天。
 */
export type TradingDayScope = "review" | "watch";
export function tradingDayScope(path: string): TradingDayScope | null {
  if (path === "/watch/personal") return null; // 专属盯盘自己选留存的观察日
  if (path === "/watch" || path.startsWith("/watch/")) return "watch";
  if (path === "/shortline" || path.startsWith("/shortline/")) return "review";
  return null;
}
type ScopePick = Pick<TradingDayStore, "picked" | "pickedMode">;
const NONE: ScopePick = { picked: null, pickedMode: null };
/**
 * 从 from 换到 to 时该用的日子(纯函数,单测在 test/trading_day.test.ts)。
 * memory 存每个范围上次的日子;返回换过去后的日子和更新过的 memory。
 */
export function switchScope(from: TradingDayScope | null, to: TradingDayScope, current: ScopePick, memory: Partial<Record<TradingDayScope, ScopePick>>): { pick: ScopePick; memory: Partial<Record<TradingDayScope, ScopePick>> } {
  if (from === to) return { pick: current, memory };
  const next = { ...memory, ...(from ? { [from]: { picked: current.picked, pickedMode: current.pickedMode } } : {}) };
  return { pick: to === "watch" ? NONE : (next.review ?? NONE), memory: next };
}
let scopeMemory: Partial<Record<TradingDayScope, ScopePick>> = {};
let lastScope: TradingDayScope | null = typeof window === "undefined" ? null : tradingDayScope(window.location.pathname);

/** 认交易日的页面：只在这些地址上读写 `?date=` / `?mode=` */
export function tradingDayPath(path: string): boolean {
  return tradingDayScope(path) !== null;
}

/**
 * 交易日条改了日子 / 时态之后地址该是什么样：只动 date / mode；
 * 换了日子就退出提醒上下文（reminder / reminderDay）和样本日（sampleDate）—— 和原来页面里手选日期的规矩一样。
 */
export function paramsForTradingDay(prev: URLSearchParams, picked: string | null, mode: TradingMode | null, dateChanged: boolean): URLSearchParams {
  const next = new URLSearchParams(prev);
  if (picked) next.set("date", picked); else next.delete("date");
  if (mode) next.set("mode", mode); else next.delete("mode");
  if (dateChanged) for (const k of ["reminder", "reminderDay", "sampleDate", "archive"]) next.delete(k);
  return next;
}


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
  // 每 30 秒看一眼交易时段：跨过 09:30 / 15:00 时让各页按新口径重算（收盘后「最新已收盘」变成今天）；
  // 过了零点（北京时间）还要重取日历，开过夜的页面才认得今天；标签页藏着时不取，露出来马上看一眼
  useEffect(() => {
    const tick = () => {
      void refreshCalendarIfStale();
      const st = useTradingDayStore.getState();
      const phase = sessionPhaseNow(effectiveCalendar(st));
      if (phase !== st.phase) useTradingDayStore.setState({ phase });
    };
    tick();
    const id = window.setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
    return () => { window.clearInterval(id); document.removeEventListener("visibilitychange", tick); };
  }, []);

  useEffect(() => {
    // 🔴 store 的值现读，不用渲染时的闭包：开发模式下 effect 会跑两遍，第二遍的闭包还是旧值，
    //    拿它去写地址会把刚从地址读进来的日子又抹掉（连带清掉 sampleDate）。
    let st = useTradingDayStore.getState();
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
    // 换了范围(复盘 ⇄ 盯盘):先换成那个范围该看的日子,地址里写了日子的话下面再以地址为准
    const scope = tradingDayScope(pathname);
    if (scope && scope !== lastScope) {
      const { pick, memory } = switchScope(lastScope, scope, { picked: st.picked, pickedMode: st.pickedMode }, scopeMemory);
      scopeMemory = memory;
      lastScope = scope;
      if (pick.picked !== st.picked || pick.pickedMode !== st.pickedMode) {
        st.set(pick);
        st = useTradingDayStore.getState();
        seen.current = { url: urlSig, store: `${pick.picked ?? ""}|${pick.pickedMode ?? ""}` };
      }
    }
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
