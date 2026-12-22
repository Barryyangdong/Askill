/**
 * 封盘（纯函数）：交易时段里把会诱发冲动操作的页面遮住的纪律工具。
 *
 * 封不封、封到几点、遮哪些形态，全部由服务端判定（视图 shortline_watch_lock 的 state，规则见 orchestrator/src/finance/shortline/watch_store.ts）：
 * - 配置：开不开、生效时段（可以多段）、午休照不照封、只在交易日、遮住哪些形态。封盘中不能改配置。
 * - 临时封盘：不看配置和休市，从现在封 N 分钟，或封到当天 15:00。
 * - 强制解锁：原样输入确认文字并写原因；只解到当前这一段结束，之后的时段照封；记进封盘记录。
 * 这里只有页面要用的那几样：读 state、编辑时段的校验、服务端取不到时拿上一次的读数顶着、把切服务端之前的本机配置换成新形状。
 * 带状态的那一层在 stores.ts 的 useLockStore。
 */
import type { LockConfig, LockPage, LockRecordKind, LockState, LockView, LockWindow } from "../watchTypes.ts";

export type { LockConfig, LockPage, LockState, LockView, LockWindow };

export const LOCK_WINDOWS_MAX = 6;
export const TEMP_MINUTES_MAX = 480;
/** 设置里能勾的页面。「feed」（原来的信息流）已去掉，旧配置里的这个键照旧存、不再显示 */
export const LOCK_PAGES: { key: LockPage; label: string }[] = [
  { key: "board", label: "盯盘 · 看板" }, { key: "immersive", label: "盯盘 · 全屏看板" },
];
export const LOCK_SCOPE_NOTE = "封盘只遮盯盘的看板和全屏看板；个股页、题材页、交易日志等其它页面现在不遮。";
export const UNLOCK_SCOPE_NOTE = "强制解锁只解到当前这一段结束，之后的时段照常封；每次解锁都记进封盘记录。";
export const RECORD_KIND_TEXT: Record<LockRecordKind, string> = { config: "配置", temp_lock: "临时封盘", force_unlock: "强制解锁" };

const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const ALL_PAGES: Record<LockPage, boolean> = { board: true, feed: true, immersive: true };
/** 和服务端的默认配置一致（DEFAULT_LOCK） */
export const defaultLockConfig = (): LockConfig => ({
  enabled: false, windows: [{ start: "09:00", end: "11:30" }, { start: "13:00", end: "15:00" }], lunch_locked: true, trading_days_only: true, pages: { ...ALL_PAGES },
});

/** 这个形态此刻要不要遮：只看服务端给的 state；还没有任何读数（null）时不遮 */
export const pageLocked = (state: LockState | null | undefined, page: LockPage): boolean => Boolean(state?.locked && state.pages?.[page]);

const pagesText = (c: LockConfig) => LOCK_PAGES.filter(p => c.pages[p.key]).map(p => p.label.replace("盯盘 · ", "")).join("、") || "不遮任何形态";
export const windowsText = (windows: readonly LockWindow[]): string => windows.map(w => `${w.start}–${w.end}`).join("、") || "没有时段";
export const configText = (c: LockConfig): string =>
  c.enabled ? `${c.trading_days_only ? "交易日" : "每天"} ${windowsText(c.windows)}，午休${c.lunch_locked ? "照封" : "不封"}，遮：${pagesText(c)}` : "关闭";

/** 时段填得对不对；对 → null。规则和服务端一致：最多 6 段，HH:MM，开始早于结束 */
export function windowsIssue(windows: readonly LockWindow[]): string | null {
  if (windows.length > LOCK_WINDOWS_MAX) return `时段最多 ${LOCK_WINDOWS_MAX} 段。`;
  for (const [i, w] of windows.entries()) {
    if (!HM.test(w.start) || !HM.test(w.end)) return `第 ${i + 1} 段的时间没填全。`;
    if (w.start >= w.end) return `第 ${i + 1} 段的结束时间要晚于开始时间。`;
  }
  return null;
}
export const sortWindows = (windows: readonly LockWindow[]): LockWindow[] => [...windows].map(w => ({ start: w.start, end: w.end })).sort((a, b) => a.start.localeCompare(b.start));
export const sameConfig = (a: LockConfig, b: LockConfig): boolean =>
  JSON.stringify({ ...a, windows: sortWindows(a.windows) }) === JSON.stringify({ ...b, windows: sortWindows(b.windows) });

/** 新加一段：接在最后一段后面一小时（到不了 24:00 就给 15:00–16:00 之外的空位），填不下返回 null */
export function nextWindow(windows: readonly LockWindow[]): LockWindow | null {
  if (windows.length >= LOCK_WINDOWS_MAX) return null;
  if (!windows.length) return { start: "09:00", end: "11:30" };
  const last = sortWindows(windows).at(-1)!;
  const from = Number(last.end.slice(0, 2)) * 60 + Number(last.end.slice(3));
  const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  return from + 1 >= 24 * 60 ? null : { start: hm(from), end: hm(Math.min(from + 60, 24 * 60 - 1)) };
}

/** 服务端返回的读数认不认得出（缓存、接口返回都过一遍） */
export function parseLockView(raw: unknown): LockView | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const v = raw as Partial<LockView>;
  const s = v.state, c = v.config;
  if (!s || typeof s !== "object" || typeof s.locked !== "boolean" || !s.pages || typeof s.pages !== "object") return null;
  if (!c || typeof c !== "object" || typeof c.enabled !== "boolean" || !Array.isArray(c.windows) || !c.pages) return null;
  return {
    config: { enabled: c.enabled, windows: c.windows.filter(w => w && typeof w.start === "string" && typeof w.end === "string").map(w => ({ start: w.start, end: w.end })),
      lunch_locked: c.lunch_locked !== false, trading_days_only: c.trading_days_only !== false,
      pages: { board: c.pages.board !== false, feed: c.pages.feed !== false, immersive: c.pages.immersive !== false } },
    state: { ...s, reason: typeof s.reason === "string" ? s.reason : "", pages: { board: s.pages.board === true, feed: s.pages.feed === true, immersive: s.pages.immersive === true } },
    temp: v.temp && typeof v.temp === "object" ? v.temp : null,
    records: Array.isArray(v.records) ? v.records.filter(r => r && typeof r.at === "string" && typeof r.detail === "string") : [],
    unlock_phrase: typeof v.unlock_phrase === "string" && v.unlock_phrase ? v.unlock_phrase : "我确认解锁",
    unlock_reason_min: typeof v.unlock_reason_min === "number" ? v.unlock_reason_min : 4,
    now: typeof v.now === "string" ? v.now : new Date(0).toISOString(),
  };
}

/**
 * 服务端取不到时，拿上一次取到的读数顶着：那时封着、而且还没到它写的解除时刻 → 照封；
 * 已经过了解除时刻，或那时没封 → 不遮（之后封不封只有服务端知道，不在本机另算一套）。
 */
export function staleState(view: LockView, now: Date): LockState {
  const s = view.state;
  if (s.locked && (!s.until || now.toISOString() < s.until)) return s;
  return { ...s, locked: false, source: null, until: null, until_hm: null, pages: { board: false, feed: false, immersive: false },
    reason: s.locked ? "上一次取到的那一段封盘已经到点" : s.reason };
}

/** ISO 时刻 → 北京时间「MM-DD HH:MM」 */
export function beijingStamp(iso: string): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return iso;
  const d = new Date(t + 8 * 3600_000).toISOString();
  return `${d.slice(5, 10)} ${d.slice(11, 16)}`;
}
export const beijingClock = (iso: string): string => beijingStamp(iso).slice(6);

/**
 * 切服务端之前存在本机的封盘配置 → 服务端的形状；没存过、认不出、或没改过默认（没开）→ null（不用迁）。
 * 旧形状：{ version: 1, config: { enabled, start, end（当天第几分钟）, lunch, pages } }，一段时段、午休可以不封。
 */
export function legacyLockConfig(raw: unknown): LockConfig | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const c = (raw as { config?: unknown }).config;
  if (!c || typeof c !== "object") return null;
  const o = c as Record<string, unknown>;
  const minute = (v: unknown, fallback: number) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 24 * 60 ? v : fallback);
  let start = minute(o.start, 9 * 60), end = minute(o.end, 15 * 60);
  if (end <= start) { start = 9 * 60; end = 15 * 60; }
  const hm = (m: number) => { const x = Math.min(m, 24 * 60 - 1); return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`; };
  const pages = (o.pages && typeof o.pages === "object" ? o.pages : {}) as Record<string, unknown>;
  const config: LockConfig = {
    enabled: o.enabled === true, windows: [{ start: hm(start), end: hm(end) }], lunch_locked: o.lunch !== false, trading_days_only: true,
    pages: { board: pages.board !== false, feed: pages.feed !== false, immersive: pages.immersive !== false },
  };
  const untouched = !config.enabled && start === 9 * 60 && end === 15 * 60 && config.lunch_locked && config.pages.board && config.pages.feed && config.pages.immersive;
  return untouched ? null : config;
}
