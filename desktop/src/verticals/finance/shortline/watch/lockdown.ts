/**
 * 封盘（纯函数）：交易时段里把会诱发冲动操作的页面遮住的纪律工具。
 * - 配置：开不开、生效时段（默认交易日 09:00–15:00）、午休照不照封、遮住哪些页面（默认盯盘的看板、信息流、全屏看板）。
 * - 临时封盘：不管配置，从现在封到指定时刻（当天有效）。
 * - 强制解锁：输入确认文字并写原因，当天剩下的时间不再封（临时封盘也一并解除）；记进封盘记录。
 * - 只在交易日生效；休市日不封。时间一律按北京时间。
 * 判定只看传进来的「此刻」，不读系统时钟；状态存在哪由 storage.ts 的适配层决定，带状态的那一层在 stores.ts。
 */
import { clockOf, minuteOf } from "./replay.ts";

export const LOCK_VERSION = 1;
export const LOCK_LOG_MAX = 60;
export const UNLOCK_PHRASE = "我确认解锁";
export const UNLOCK_REASON_MIN = 4;
export const LUNCH_START = 11 * 60 + 30;
export const LUNCH_END = 13 * 60;

export type LockPage = "board" | "feed" | "immersive";
export const LOCK_PAGES: { key: LockPage; label: string }[] = [
  { key: "board", label: "盯盘 · 看板" }, { key: "feed", label: "盯盘 · 信息流" }, { key: "immersive", label: "盯盘 · 全屏看板" },
];
export const LOCK_SCOPE_NOTE = "封盘只遮盯盘的这三种形态；个股页、题材页、交易日志等其它页面现在不遮。";

export interface LockConfig {
  enabled: boolean;
  /** 生效时段（北京时间，当天第几分钟） */
  start: number;
  end: number;
  /** 午休（11:30–13:00）照封 */
  lunch: boolean;
  pages: Record<LockPage, boolean>;
}
export type LockLogKind = "config" | "temp" | "unlock" | "cancel";
export interface LockLogEntry { at: string; kind: LockLogKind; text: string }
export interface LockDoc {
  version: number;
  config: LockConfig;
  /** 临时封盘：哪天、封到当天第几分钟 */
  temp: { day: string; until: number } | null;
  /** 强制解锁了哪天 */
  unlockedDay: string | null;
  log: LockLogEntry[];
}
export interface LockNow { day: string; minute: number; tradingDay: boolean }

export const defaultLockConfig = (): LockConfig => ({ enabled: false, start: 9 * 60, end: 15 * 60, lunch: true, pages: { board: true, feed: true, immersive: true } });
export const defaultLockDoc = (): LockDoc => ({ version: LOCK_VERSION, config: defaultLockConfig(), temp: null, unlockedDay: null, log: [] });

const minute = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 24 * 60 ? v : fallback);
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export function parseLockDoc(raw: unknown): LockDoc {
  const base = defaultLockDoc();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  const o = raw as Record<string, unknown>;
  if (typeof o.version !== "number" || o.version < 1 || o.version > LOCK_VERSION) return base;
  const c = (o.config && typeof o.config === "object" ? o.config : {}) as Record<string, unknown>;
  const pages = (c.pages && typeof c.pages === "object" ? c.pages : {}) as Record<string, unknown>;
  let start = minute(c.start, base.config.start), end = minute(c.end, base.config.end);
  if (end <= start) { start = base.config.start; end = base.config.end; }
  const t = (o.temp && typeof o.temp === "object" ? o.temp : null) as Record<string, unknown> | null;
  const temp = t && typeof t.day === "string" && ISO_DAY.test(t.day) && typeof t.until === "number" ? { day: t.day, until: minute(t.until, 0) } : null;
  const log = Array.isArray(o.log) ? o.log.flatMap(e => {
    const x = e as Record<string, unknown> | null;
    return x && typeof x.at === "string" && typeof x.text === "string" && ["config", "temp", "unlock", "cancel"].includes(x.kind as string)
      ? [{ at: x.at, kind: x.kind as LockLogKind, text: x.text.slice(0, 200) }] : [];
  }).slice(0, LOCK_LOG_MAX) : [];
  return {
    version: LOCK_VERSION,
    config: { enabled: c.enabled === true, start, end, lunch: c.lunch !== false,
      pages: { board: pages.board !== false, feed: pages.feed !== false, immersive: pages.immersive !== false } },
    temp, unlockedDay: typeof o.unlockedDay === "string" && ISO_DAY.test(o.unlockedDay) ? o.unlockedDay : null, log,
  };
}

/** 北京时间的日期和当天第几分钟 */
export function beijingNow(now: Date): { day: string; minute: number } {
  const t = new Date(now.getTime() + 8 * 3600_000);
  return { day: t.toISOString().slice(0, 10), minute: t.getUTCHours() * 60 + t.getUTCMinutes() };
}

export interface LockStatus {
  locked: boolean;
  /** schedule = 按配置的时段；temp = 临时封盘 */
  by: "schedule" | "temp" | null;
  /** 封到当天第几分钟 */
  until: number | null;
  /** 一句话：现在为什么封着 / 为什么没封 */
  text: string;
}

const inSchedule = (c: LockConfig, m: number): boolean =>
  c.enabled && m >= c.start && m < c.end && (c.lunch || m < LUNCH_START || m >= LUNCH_END);

/** 按配置这一段封到几点（午休不封时，上午那段封到 11:30） */
const scheduleUntil = (c: LockConfig, m: number): number => (!c.lunch && m < LUNCH_START && c.end > LUNCH_START ? LUNCH_START : c.end);

export function lockStatus(doc: LockDoc, now: LockNow): LockStatus {
  const off = (text: string): LockStatus => ({ locked: false, by: null, until: null, text });
  if (doc.unlockedDay === now.day) return off("今天已强制解锁，明天恢复。");
  const temp = doc.temp && doc.temp.day === now.day && now.minute < doc.temp.until ? doc.temp : null;
  if (temp) return { locked: true, by: "temp", until: temp.until, text: `临时封盘中，到 ${clockOf(temp.until)} 解除。` };
  if (!doc.config.enabled) return off("没开封盘。");
  if (!now.tradingDay) return off("今天休市，不封。");
  if (inSchedule(doc.config, now.minute)) {
    const until = scheduleUntil(doc.config, now.minute);
    return { locked: true, by: "schedule", until, text: `封盘中：交易日 ${clockOf(doc.config.start)}–${clockOf(doc.config.end)} 生效，到 ${clockOf(until)} 解除。` };
  }
  if (now.minute < doc.config.start) return off(`今天 ${clockOf(doc.config.start)} 开始封盘。`);
  if (now.minute >= doc.config.end) return off("今天的封盘时段已过。");
  return off(`午休不封，${clockOf(LUNCH_END)} 接着封。`);
}

/** 这个页面此刻要不要遮 */
export const pageLocked = (doc: LockDoc, now: LockNow, page: LockPage): boolean => lockStatus(doc, now).locked && doc.config.pages[page];

const logged = (doc: LockDoc, at: string, kind: LockLogKind, text: string): LockDoc => ({ ...doc, log: [{ at, kind, text }, ...doc.log].slice(0, LOCK_LOG_MAX) });
const stamp = (now: LockNow) => `${now.day} ${clockOf(now.minute)}`;

const pagesText = (c: LockConfig) => LOCK_PAGES.filter(p => c.pages[p.key]).map(p => p.label.replace("盯盘 · ", "")).join("、") || "不遮任何页面";
export const configText = (c: LockConfig): string =>
  c.enabled ? `交易日 ${clockOf(c.start)}–${clockOf(c.end)}，午休${c.lunch ? "照封" : "不封"}，遮：${pagesText(c)}` : "关闭";

/** 改配置。封盘生效期间不能改（要先强制解锁），否则改一下配置就绕过去了 */
export function updateLockConfig(doc: LockDoc, patch: Partial<Omit<LockConfig, "pages">> & { pages?: Partial<Record<LockPage, boolean>> }, now: LockNow): { doc: LockDoc; error: string | null } {
  if (lockStatus(doc, now).locked) return { doc, error: "封盘生效期间不能改配置，先强制解锁。" };
  const config: LockConfig = { ...doc.config, ...patch, pages: { ...doc.config.pages, ...(patch.pages ?? {}) } };
  if (!(config.end > config.start)) return { doc, error: "结束时间要晚于开始时间。" };
  if (JSON.stringify(config) === JSON.stringify(doc.config)) return { doc, error: null };
  return { doc: logged({ ...doc, config }, stamp(now), "config", `封盘配置改为：${configText(config)}`), error: null };
}

/** 临时封盘到当天 until 分钟（不晚于 24:00，要晚于现在） */
export function startTempLock(doc: LockDoc, until: number, now: LockNow): { doc: LockDoc; error: string | null } {
  const end = Math.min(24 * 60, Math.round(until));
  if (!(end > now.minute)) return { doc, error: "解除时间要晚于现在。" };
  // 强制解锁过的当天再点临时封盘：解锁作废，重新封
  return { doc: logged({ ...doc, temp: { day: now.day, until: end }, unlockedDay: doc.unlockedDay === now.day ? null : doc.unlockedDay }, stamp(now), "temp", `临时封盘到 ${clockOf(end)}`), error: null };
}

/** 强制解锁：确认文字要一字不差，原因至少 UNLOCK_REASON_MIN 个字。解锁后当天不再封 */
export function forceUnlock(doc: LockDoc, phrase: string, reason: string, now: LockNow): { doc: LockDoc; error: string | null } {
  if (!lockStatus(doc, now).locked) return { doc, error: "现在没有封盘。" };
  if (phrase.trim() !== UNLOCK_PHRASE) return { doc, error: `请原样输入「${UNLOCK_PHRASE}」。` };
  const why = reason.replace(/\s+/g, " ").trim();
  if ([...why].length < UNLOCK_REASON_MIN) return { doc, error: `写一下解锁原因（至少 ${UNLOCK_REASON_MIN} 个字）。` };
  return { doc: logged({ ...doc, temp: null, unlockedDay: now.day }, stamp(now), "unlock", `强制解锁，原因：${why.slice(0, 120)}`), error: null };
}

/** 「HH:MM」输入框的值 ⇄ 分钟 */
export const timeInput = (m: number): string => clockOf(Math.min(m, 24 * 60 - 1));
export const parseTimeInput = (v: string): number | null => minuteOf(v);
