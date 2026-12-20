/**
 * 盯盘 · 两份由服务端保存的页面状态：**封盘**和**盯盘模版**。
 * 封盘的判定在这里做（页面按返回的 state 决定遮不遮）；封盘期间盯盘和交易相关的视图接口照常工作。
 *
 * ## 封盘（视图 `shortline_watch_lock`，文件 `<数据根>/shortline/watch-lock.json`）
 * - 配置 `config`：`enabled`；生效时段 `windows`（HH:MM–HH:MM，可多段，最多 6 段，默认 09:00–11:30、13:00–15:00）；
 *   `lunch_locked`（午休 11:30–13:00 照不照封：false 时即使时段盖住了午休，午休也不封）；
 *   `trading_days_only`（只在交易日生效：今天开不开市看交易日历——盯盘共用的那份 baostock 日历，没有当天的缓存就主动取一次；
 *   实在取不到才按周一到周五估，这时 `trading_day_basis` 是 `weekday`、`trading_day_note` 和封盘理由里都写明节假日可能被当成交易日）；
 *   `pages`（遮哪些形态：board 看板 / immersive 全屏看板；feed 是 2026-12-10 去掉的信息流，旧配置里的这个键照旧收、记录里不再写）。
 * - 此刻的判定 `state`：`locked`、`source`（schedule 时段 / lunch 午休 / temp 临时）、`until`（封到什么时候，ISO）、`until_hm`（北京时间 HH:MM）、
 *   `reason`（一句话：为什么封着 / 为什么没封）、`pages`（此刻哪些形态要遮；临时封盘三种都遮）、`trading_day`。
 * - 临时封盘：`{action:"lock", minutes, reason?}`（1–480 分钟）或 `{action:"lock", until:"close", reason?}`（封到今天 15:00）；不看配置和休市。
 * - 强制解锁：`{action:"unlock", confirm, reason}`，confirm 必须一字不差等于 `UNLOCK_PHRASE`，reason 至少 4 个字；
 *   只解到当前这一段封盘结束（时段封盘 = 连着封的这一段的结束时刻，下一段照封；临时封盘 = 直接取消），并记一条记录。
 * - 封盘中不能改配置（要改先强制解锁）。
 * - 记录 `records`：改配置、临时封盘、强制解锁各记一条（时间、类型、说明、原因），留最近 500 条，新的在前。
 *
 * ## 盯盘模版（视图 `shortline_watch_layouts`，文件 `<数据根>/shortline/watch-layouts.json`）
 * - 一套模版 = `{ id, name, version, updated_at, builtin, doc }`。`doc` 是页面的**整份版面文档**，服务端原样存取、不解析面板内部的设置：
 *   面板清单 `doc.items`（每项至少有面板名 `panel` 和网格位置 `x / y / w / h`，其余字段如联动编号、面板设置原样保留）、
 *   各联动编号当前选中的个股与题材 `doc.links`，以及页面以后加的别的键。只校验基本形状和大小（一份最多 256 KB、最多 80 个面板）。
 * - 自带一套内置默认模版（id = "builtin"，不能改、不能删）；用户的模版最多 20 套。
 * - `GET` 列出全部（含各自的 doc）；`GET ?id=` 取一套。
 * - 动作：`save` 整份保存，`rename` 仅改名。更新已有模版必须带匹配的 `version`；新建不带版本，可自定 id。
 *   `delete` 带版本时也核对，旧客户端仍可省略。`set_default` 设默认，`copy_builtin` 复制内置，`reset` 清空用户模版。
 *   新建和改名不允许与已有模版（含内置）重名；历史同名模版仍可沿用原名更新。
 *
 * ## 自选题材（视图 `shortline_watch_picks`，文件 `<数据根>/shortline/watch-picks.json`）
 * - 盯盘「自选题材」「题材全览」两个面板共用的一份题材清单：`themes` 是 `{ code, name }`（题材代码和当时的名字），最多 40 个，顺序就是显示顺序。
 * - `GET` 读；`POST {action:"save", themes, version}` 整份写，`version` 和服务端不一致说明别处改过，拒绝（错误码 conflict）。
 */
import crypto from "node:crypto";

import { ServiceError, fetchEndpoint, type FetchResult, type ServiceContext } from "../../service.ts";
import { cachedCalendar } from "./calendar_cache.ts";
import { fetchTodayCalendar } from "./intraday.ts";
import { dateFormat } from "../../intl_cache.ts";
import { declareDocKind, userStore } from "../../user_store.ts";

// 三份文档都在 <数据根>/shortline/ 下,编号就是文件名
declareDocKind("watch-lock", { dir: "shortline" });
declareDocKind("watch-layouts", { dir: "shortline", maxBytes: 8 * 1024 * 1024 });
declareDocKind("watch-picks", { dir: "shortline" });
const parseJson = <T>(text: string | null): T | null => { if (text === null) return null; try { return JSON.parse(text) as T; } catch { return null; } };
const readDoc = async <T>(dataRoot: string, kind: string): Promise<T | null> => parseJson<T>((await userStore(dataRoot).docs.get(kind, kind))?.body ?? null);
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const bad = (msg: string) => new ServiceError("bad_request", msg);

// ---------------------------------------------------------------- 封盘

export const UNLOCK_PHRASE = "我确认解锁";
export const UNLOCK_REASON_MIN = 4;
export const LOCK_RECORDS_KEEP = 500;
export const LOCK_PAGES = ["board", "feed", "immersive"] as const;
export type LockPage = (typeof LOCK_PAGES)[number];
export interface LockWindow { start: string; end: string }
export interface LockConfig { enabled: boolean; windows: LockWindow[]; lunch_locked: boolean; trading_days_only: boolean; pages: Record<LockPage, boolean> }
export type LockRecordKind = "config" | "temp_lock" | "force_unlock";
export interface LockRecord { at: string; kind: LockRecordKind; detail: string; reason: string | null }
interface LockFile { config: LockConfig; temp: { from: string; until: string; reason: string | null } | null; unlocked_until: string | null; records: LockRecord[] }
export type LockSource = "schedule" | "lunch" | "temp";
export interface LockState {
  locked: boolean; source: LockSource | null;
  /** 封到什么时候（ISO）和它的北京时间 HH:MM */
  until: string | null; until_hm: string | null;
  /** 一句话：现在为什么封着 / 为什么没封 */
  reason: string;
  /** 此刻哪些形态要遮（没封时全是 false） */
  pages: Record<LockPage, boolean>;
  /** 强制解锁到什么时候（没有解锁过或已经过了是 null） */
  unlocked_until: string | null;
  /** 今天是不是交易日；basis 写明是交易日历说的还是按星期几估的 */
  trading_day: boolean; trading_day_basis: "calendar" | "weekday";
  /** 日历没取到、trading_day 是按星期几估的时候写明（节假日可能被当成交易日）；其余是 null */
  trading_day_note: string | null;
}
export interface LockView { config: LockConfig; state: LockState; temp: LockFile["temp"]; records: LockRecord[]; unlock_phrase: string; unlock_reason_min: number; now: string }

const ALL_PAGES: Record<LockPage, boolean> = { board: true, feed: true, immersive: true };
const NO_PAGES: Record<LockPage, boolean> = { board: false, feed: false, immersive: false };
export const DEFAULT_LOCK: LockConfig = { enabled: false, windows: [{ start: "09:00", end: "11:30" }, { start: "13:00", end: "15:00" }], lunch_locked: true, trading_days_only: true, pages: ALL_PAGES };
function lockOf(j: Partial<LockFile> | null): LockFile {
  return { config: j?.config ? normalizeLock(j.config) ?? DEFAULT_LOCK : DEFAULT_LOCK, temp: j?.temp ?? null, unlocked_until: j?.unlocked_until ?? null, records: Array.isArray(j?.records) ? j.records : [] };
}
function normalizeLock(c: unknown): LockConfig | null {
  if (!c || typeof c !== "object") return null;
  const x = c as Record<string, unknown>;
  if (typeof x.enabled !== "boolean" || !Array.isArray(x.windows) || x.windows.length > 6) return null;
  const windows: LockWindow[] = [];
  for (const w of x.windows) {
    const s = (w as LockWindow)?.start, e = (w as LockWindow)?.end;
    if (typeof s !== "string" || typeof e !== "string" || !HM.test(s) || !HM.test(e) || s >= e) return null;
    windows.push({ start: s, end: e });
  }
  windows.sort((a, b) => a.start.localeCompare(b.start));
  const pg = x.pages && typeof x.pages === "object" ? (x.pages as Record<string, unknown>) : {};
  // 没写的形态按遮算；写了就要是布尔值
  const pages = { ...ALL_PAGES };
  for (const k of LOCK_PAGES) { if (pg[k] === undefined) continue; if (typeof pg[k] !== "boolean") return null; pages[k] = pg[k]; }
  return { enabled: x.enabled, windows, lunch_locked: x.lunch_locked !== false, trading_days_only: x.trading_days_only !== false, pages };
}
const shClock = (now: Date) => {
  const p = Object.fromEntries(dateFormat("en-GB", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" }).formatToParts(now).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}`, weekend: p.weekday === "Sat" || p.weekday === "Sun" };
};
const atSh = (day: string, hm: string) => new Date(`${day}T${hm === "24:00" ? "23:59" : hm}:00+08:00`).toISOString();
const hmOf = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const minOf = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));
const LUNCH_FROM = 11 * 60 + 30, LUNCH_TO = 13 * 60;

/** 按配置，北京时间当天第 min 分钟封不封、是哪一种 */
export function scheduleAt(c: LockConfig, min: number): "schedule" | "lunch" | null {
  if (!c.enabled) return null;
  if (min >= LUNCH_FROM && min < LUNCH_TO) return c.lunch_locked ? "lunch" : null;
  return c.windows.some((w) => min >= minOf(w.start) && min < minOf(w.end)) ? "schedule" : null;
}
/** 从第 min 分钟起连着封到第几分钟（时段和照封的午休接在一起算一段） */
export function segmentEnd(c: LockConfig, min: number): number {
  let m = min;
  while (m < 24 * 60 && scheduleAt(c, m)) m++;
  return m;
}

/**
 * 今天开不开市。basis = calendar：交易日历（盯盘、定时任务共用的那份 baostock 日历，取到一次按天缓存在 calendar_cache.ts）说的；
 * basis = weekday：日历没取到，只能按星期几估——周末一定休市；周一到周五先当交易日，note 里写明「节假日可能被当成交易日」。
 */
export interface TradingDay { is: boolean; basis: "calendar" | "weekday"; note?: string | null }
type Fetch = (ctx: ServiceContext, req: Parameters<typeof fetchEndpoint>[1]) => Promise<Pick<FetchResult, "envelope">>;
export const CALENDAR_UNKNOWN_NOTE = "交易日历没取到，先按周一到周五算；今天如果是节假日休市，会被当成交易日";
const CAL_RETRY_MS = 60_000, CAL_WAIT_MS = 8_000;
const calAsk = new Map<string, { day: string; failedAt: number; flight: Promise<boolean | null> | null }>();
export function resetLockCalendar(): void { calAsk.clear(); }

/**
 * 没有当天的日历缓存时主动去取一次（同一天同时只取一次；最多等 8 秒，等不到这次先按星期几、取数照常在后台走完并进缓存；
 * 没取到的 1 分钟内不再问）。周末不用问：交易所周末不开市。
 */
async function tradingDayOf(ctx: ServiceContext, now: Date, fetch: Fetch, signal: AbortSignal): Promise<TradingDay> {
  const { day, hm, weekend } = shClock(now);
  try { const c = cachedCalendar(ctx.dataRoot, day, hm); if (c) return { is: c.facts.is_today_trading_day, basis: "calendar", note: null }; } catch { /* 没有缓存：去取 */ }
  if (weekend) return { is: false, basis: "weekday", note: null };
  let ask = calAsk.get(ctx.dataRoot);
  if (!ask || ask.day !== day) calAsk.set(ctx.dataRoot, ask = { day, failedAt: 0, flight: null });
  const slot = ask;
  if (!slot.flight && now.getTime() - slot.failedAt >= CAL_RETRY_MS) {
    // 取数用自己的信号：页面这一次请求断了，日历照样取完进缓存
    slot.flight = fetchTodayCalendar(ctx, day, fetch, new AbortController().signal).then((f) => (f ? f.is_today_trading_day : null), () => null)
      .then((is) => { slot.flight = null; if (is === null) slot.failedAt = now.getTime(); return is; });
  }
  let is: boolean | null = null;
  if (slot.flight) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), CAL_WAIT_MS); signal.addEventListener("abort", () => resolve(null), { once: true }); });
    try { is = await Promise.race([slot.flight, waited]); } finally { clearTimeout(timer); }
  }
  return is === null ? { is: true, basis: "weekday", note: CALENDAR_UNKNOWN_NOTE } : { is, basis: "calendar", note: null };
}

export function lockStateOf(f: Pick<LockFile, "config" | "temp" | "unlocked_until">, now: Date, td: TradingDay = { is: !shClock(now).weekend, basis: "weekday" }): LockState {
  const iso = now.toISOString();
  const base = { trading_day: td.is, trading_day_basis: td.basis, trading_day_note: td.note ?? null };
  // 日历没取到、按星期几估的时候，封着的理由里要说出来（节假日可能被误封）
  const guess = f.config.trading_days_only && td.note ? `；${td.note}` : "";
  const open = (reason: string): LockState => ({ locked: false, source: null, until: null, until_hm: null, reason, pages: NO_PAGES, unlocked_until: f.unlocked_until && f.unlocked_until > iso ? f.unlocked_until : null, ...base });
  if (f.temp && f.temp.from <= iso && iso < f.temp.until) {
    const hm = shClock(new Date(f.temp.until)).hm;
    return { locked: true, source: "temp", until: f.temp.until, until_hm: hm, reason: `临时封盘中，到 ${hm}${f.temp.reason ? `（${f.temp.reason}）` : ""}`, pages: ALL_PAGES, unlocked_until: null, ...base };
  }
  if (!f.config.enabled) return open("没有开启封盘");
  if (f.config.trading_days_only && !td.is) return open(td.basis === "calendar" ? "今天休市，不封盘" : "周末不封盘");
  const { day, hm } = shClock(now);
  const min = minOf(hm), source = scheduleAt(f.config, min);
  if (!source) return open("不在封盘时段");
  const end = hmOf(segmentEnd(f.config, min));
  if (f.unlocked_until && f.unlocked_until > iso) return open(`已强制解锁到这一段结束（${shClock(new Date(f.unlocked_until)).hm}）`);
  if (!LOCK_PAGES.some((k) => f.config.pages[k])) return open("封盘时段内，但三种形态都没选要遮");
  return { locked: true, source, until: atSh(day, end), until_hm: end, reason: `${source === "lunch" ? "午休封盘中" : "封盘中"}，到 ${end}${guess}`, pages: f.config.pages, unlocked_until: null, ...base };
}

const lockView = (f: LockFile, now: Date, td: TradingDay): LockView => ({ config: f.config, state: lockStateOf(f, now, td), temp: f.temp && f.temp.until > now.toISOString() ? f.temp : null,
  records: [...f.records].reverse(), unlock_phrase: UNLOCK_PHRASE, unlock_reason_min: UNLOCK_REASON_MIN, now: now.toISOString() });
const NEVER = new AbortController().signal;
export async function watchLock(ctx: ServiceContext, _q?: Record<string, string>, signal?: AbortSignal, now: Date = new Date(), td?: TradingDay, fetch: Fetch = fetchEndpoint): Promise<LockView> {
  const f = lockOf(await readDoc<Partial<LockFile>>(ctx.dataRoot, "watch-lock"));
  return lockView(f, now, td ?? await tradingDayOf(ctx, now, fetch, signal ?? NEVER));
}

export async function watchLockAct(ctx: ServiceContext, body: Record<string, unknown>, signal?: AbortSignal, now: Date = new Date(), tdIn?: TradingDay, fetch: Fetch = fetchEndpoint): Promise<LockView> {
  if (body.action !== "config" && body.action !== "lock" && body.action !== "unlock") throw bad("action 只能是 config、lock 或 unlock");
  const td = tdIn ?? await tradingDayOf(ctx, now, fetch, signal ?? NEVER);
  // 读-改-写在同一次原子更新里:同时到的两个请求不会互相盖掉记录
  return userStore(ctx.dataRoot).docs.update("watch-lock", "watch-lock", (cur) => {
    const f = lockOf(parseJson<Partial<LockFile>>(cur));
    const iso = now.toISOString();
    const record = (kind: LockRecordKind, detail: string, reason: string | null) => { f.records = [...f.records, { at: iso, kind, detail, reason }].slice(-LOCK_RECORDS_KEEP); };
    const reasonOf = (min: number): string | null => {
      const r = typeof body.reason === "string" ? body.reason.trim() : "";
      if (r.length > 200) throw bad("原因太长（最多 200 字）");
      if (r.length < min) throw bad(`要写原因（至少 ${min} 个字）`);
      return r || null;
    };
    if (body.action === "config") {
      const c = normalizeLock(body.config);
      if (!c) throw bad("封盘配置不对：enabled 要是布尔值，windows 是最多 6 段 {start, end}（HH:MM，开始早于结束），pages 里的值要是布尔值");
      if (lockStateOf(f, now, td).locked && JSON.stringify(c) !== JSON.stringify(f.config)) throw bad("封盘中不能改封盘配置；要改先强制解锁");
      f.config = c;
      const labels: Record<LockPage, string> = { board: "看板", feed: "信息流", immersive: "全屏看板" };
      record("config", `${c.enabled ? "开启" : "关闭"}封盘；时段 ${c.windows.map((w) => `${w.start}–${w.end}`).join("、") || "无"}；午休${c.lunch_locked ? "照封" : "不封"}；遮 ${LOCK_PAGES.filter((k) => k !== "feed" && c.pages[k]).map((k) => labels[k]).join("、") || "无"}`, null);
    } else if (body.action === "lock") {
      let until: Date, detail: string;
      if (body.until === "close") {
        const { day, hm } = shClock(now);
        if (hm >= "15:00") throw bad("今天 15:00 已经过了，没法封到收盘");
        until = new Date(`${day}T15:00:00+08:00`); detail = "临时封盘到 15:00";
      } else {
        const minutes = body.minutes;
        if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 1 || minutes > 480) throw bad("minutes 要是 1–480 的整数，或者 until 写 \"close\"（封到 15:00）");
        until = new Date(now.getTime() + minutes * 60_000); detail = `临时封盘 ${minutes} 分钟（到 ${shClock(until).hm}）`;
      }
      const reason = reasonOf(0);
      f.temp = { from: iso, until: until.toISOString(), reason };
      f.unlocked_until = null;
      record("temp_lock", detail, reason);
    } else {
      const state = lockStateOf(f, now, td);
      if (!state.locked) throw bad("现在没有在封盘");
      if (body.confirm !== UNLOCK_PHRASE) throw bad(`确认文字不对，要一字不差地输入「${UNLOCK_PHRASE}」`);
      const reason = reasonOf(UNLOCK_REASON_MIN);
      if (state.source === "temp") {
        f.temp = null;
        // 取消临时封盘后如果正落在时段封盘里，这一段也一起解开（不然解了等于没解）
        const again = lockStateOf(f, now, td);
        if (again.locked) f.unlocked_until = again.until;
        record("force_unlock", `强制解锁：取消临时封盘${again.locked ? `，并解开到 ${again.until_hm} 的这一段` : ""}`, reason);
      } else { f.unlocked_until = state.until; record("force_unlock", `强制解锁：这一段（到 ${state.until_hm}）不再封，之后的时段照封`, reason); }
    }
    return { body: JSON.stringify(f), result: lockView(f, now, td) };
  });
}

// ---------------------------------------------------------------- 盯盘模版

export const LAYOUT_COLS = 24;
export const LAYOUTS_MAX = 20;
export const LAYOUT_ITEMS_MAX = 80;
export const LAYOUT_DOC_BYTES = 256 * 1024;
export const LAYOUT_NAME_MAX = 30;
export const BUILTIN_ID = "builtin";
/** 页面的整份版面文档：服务端只看 items 的基本形状，别的原样存 */
export type LayoutDoc = Record<string, unknown> & { items: Record<string, unknown>[] };
export interface Layout { id: string; name: string; version: number; updated_at: string | null; builtin: boolean; doc: LayoutDoc }
interface LayoutFile { schema: 2; default_id: string; layouts: Layout[] }
export interface LayoutsView { schema: 2; cols: number; default_id: string; layouts: Layout[]; limits: { layouts: number; items: number; doc_bytes: number; name: number } }
export interface LayoutOneView { layout: Layout; is_default: boolean }

/** 内置默认排法：和页面自带的默认版面是同一份（面板名、24 列网格里的 x / y / w / h）；link 0 = 不联动 */
export const BUILTIN_PLACES: [string, number, number, number, number][] = [
  ["band", 0, 0, 24, 3], ["liveLadder", 0, 3, 14, 21], ["breadth", 14, 3, 10, 13], ["path", 14, 16, 10, 8], ["boardFeedback", 0, 24, 10, 12], ["themes", 10, 24, 14, 12],
  ["allThemes", 0, 36, 8, 16], ["members", 8, 36, 8, 16], ["minute", 16, 36, 8, 8], ["kline", 16, 44, 8, 8], ["flow", 0, 52, 14, 13], ["themeLadder", 14, 52, 10, 13],
  ["dragon", 0, 65, 14, 14], ["vaneToday", 14, 65, 10, 14], ["pool", 0, 79, 12, 14], ["ranks", 12, 79, 12, 14], ["vane", 0, 93, 13, 13], ["alerts", 13, 93, 11, 13],
  ["gate", 0, 106, 10, 20], ["positions", 10, 106, 14, 10], ["vaneMarket", 10, 116, 7, 10], ["watchStocks", 17, 116, 7, 10], ["themeOverview", 0, 126, 18, 12], ["watchThemes", 18, 126, 6, 12],
  ["checks", 0, 138, 12, 12], ["planLive", 12, 138, 12, 12], ["close", 0, 150, 24, 4], ["auction", 0, 154, 10, 13], ["auctionTop", 10, 154, 6, 13], ["auctionRank", 16, 154, 8, 13],
  ["plan", 0, 167, 8, 15], ["voice", 8, 167, 6, 15], ["yesterday", 14, 167, 10, 7], ["ladderNames", 14, 174, 10, 8], ["slots", 0, 182, 24, 11],
];
export const BUILTIN_LAYOUT: Layout = { id: BUILTIN_ID, name: "默认模版", version: 1, updated_at: null, builtin: true,
  doc: { items: BUILTIN_PLACES.map(([panel, x, y, w, h]) => ({ i: panel, panel, x, y, w, h, link: 0 })), links: {} } };

function layoutsOf(j: Partial<LayoutFile> | null): LayoutFile {
  // 旧结构（schema 1，面板清单在 panels 里）不认，当没存过
  const layouts = j?.schema === 2 && Array.isArray(j.layouts)
    ? j.layouts.filter((l) => l && typeof l.id === "string" && l.id !== BUILTIN_ID && l.doc && typeof l.doc === "object" && Array.isArray(l.doc.items)).map((l) => ({ ...l, builtin: false })) : [];
  const def = typeof j?.default_id === "string" && layouts.some((l) => l.id === j.default_id) ? j.default_id : BUILTIN_ID;
  return { schema: 2, default_id: def, layouts };
}
const layoutsView = (f: LayoutFile): LayoutsView => ({ schema: 2, cols: LAYOUT_COLS, default_id: f.default_id, layouts: [BUILTIN_LAYOUT, ...f.layouts],
  limits: { layouts: LAYOUTS_MAX, items: LAYOUT_ITEMS_MAX, doc_bytes: LAYOUT_DOC_BYTES, name: LAYOUT_NAME_MAX } });

/** 只校验基本形状和大小；面板内部的设置、联动选中等原样返回 */
export function normalizeDoc(raw: unknown): LayoutDoc {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw bad("doc 要是一个对象（整份版面文档）");
  const doc = raw as Record<string, unknown>;
  if (!Array.isArray(doc.items) || doc.items.length > LAYOUT_ITEMS_MAX) throw bad(`doc.items 要是数组，最多 ${LAYOUT_ITEMS_MAX} 个面板`);
  doc.items.forEach((r, i) => {
    const x = r as Record<string, unknown>;
    if (!x || typeof x !== "object" || Array.isArray(x)) throw bad(`第 ${i + 1} 个面板要是一个对象`);
    if (typeof x.panel !== "string" || !x.panel || x.panel.length > 40) throw bad(`第 ${i + 1} 个面板没有面板名 panel`);
    for (const k of ["x", "y", "w", "h"]) if (typeof x[k] !== "number" || !Number.isFinite(x[k]) || (x[k] as number) < 0) throw bad(`第 ${i + 1} 个面板的 ${k} 要是不小于 0 的数`);
  });
  if (doc.links !== undefined && (doc.links === null || typeof doc.links !== "object" || Array.isArray(doc.links))) throw bad("doc.links 要是一个对象（联动编号 → 选中的个股与题材）");
  if (Buffer.byteLength(JSON.stringify(doc), "utf8") > LAYOUT_DOC_BYTES) throw bad(`版面文档太大（最多 ${LAYOUT_DOC_BYTES / 1024} KB）`);
  return doc as LayoutDoc;
}

const loadLayouts = async (dataRoot: string): Promise<LayoutFile> => layoutsOf(await readDoc<Partial<LayoutFile>>(dataRoot, "watch-layouts"));
export async function watchLayouts(ctx: ServiceContext): Promise<LayoutsView> { return layoutsView(await loadLayouts(ctx.dataRoot)); }
export async function watchLayout(ctx: ServiceContext, id: string): Promise<LayoutOneView> {
  const f = await loadLayouts(ctx.dataRoot);
  const layout = [BUILTIN_LAYOUT, ...f.layouts].find((l) => l.id === id);
  if (!layout) throw new ServiceError("not_found", "没有这套模版");
  return { layout, is_default: f.default_id === layout.id };
}
export async function watchLayoutsAct(ctx: ServiceContext, body: Record<string, unknown>, _signal?: AbortSignal, now: Date = new Date()): Promise<LayoutsView> {
  // 版本核对和写入在同一次原子更新里
  return userStore(ctx.dataRoot).docs.update("watch-layouts", "watch-layouts", (cur) => {
    const f = layoutsOf(parseJson<Partial<LayoutFile>>(cur));
    const target = f.layouts.find(l => l.id === body.id);
    const requireUserLayout = () => {
      if (body.id === BUILTIN_ID) throw bad("内置默认模版不能改、不能删；复制一套再改");
      if (!target) throw new ServiceError("not_found", "没有这套模版");
      return target;
    };
    const checkVersion = (layout: Layout) => {
      if (typeof body.version !== "number" || body.version !== layout.version) throw new ServiceError("conflict", typeof body.version === "number"
        ? `这套模版在别处改过了（现在是第 ${layout.version} 版，你手上是第 ${body.version} 版），重新读取后再存`
        : `改已有的模版要带 version（现在是第 ${layout.version} 版）`);
    };
    const taken = (name: string) => name === BUILTIN_LAYOUT.name || f.layouts.some(l => typeof l.name === "string" && l.name.trim() === name);
    const nameOf = (current?: Layout) => {
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!name || name.length > LAYOUT_NAME_MAX) throw bad(`模版名字要 1–${LAYOUT_NAME_MAX} 个字`);
      const unchanged = typeof current?.name === "string" && current.name.trim() === name;
      if (!unchanged && taken(name)) {
        throw bad(`已有名为「${name}」的模版，请换个名字`);
      }
      return name;
    };
    const copyName = () => {
      if (body.name != null) return nameOf();
      const base = `${BUILTIN_LAYOUT.name} 副本`;
      let name = base;
      for (let n = 2; taken(name); n++) name = `${base} ${n}`;
      return name;
    };
    const room = () => { if (f.layouts.length >= LAYOUTS_MAX) throw bad(`最多存 ${LAYOUTS_MAX} 套模版`); };
    const newId = () => crypto.randomUUID().slice(0, 12);
    if (body.action === "rename" || (body.action === "save" && (target || body.id === BUILTIN_ID))) {
      const layout = requireUserLayout();
      checkVersion(layout);
      layout.name = nameOf(layout);
      if (body.action === "save") layout.doc = normalizeDoc(body.doc);
      layout.version++;
      layout.updated_at = now.toISOString();
    } else if (body.action === "save") {
      if (body.version !== undefined) throw new ServiceError("conflict", "这套模版已被删除，请重新读取后再存");
      if (body.id != null && (typeof body.id !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(body.id))) throw bad("id 只能是 1–40 位的字母、数字、- 和 _");
      room();
      f.layouts.push({ id: typeof body.id === "string" ? body.id : newId(), name: nameOf(), version: 1, updated_at: now.toISOString(), builtin: false, doc: normalizeDoc(body.doc) });
    } else if (body.action === "copy_builtin") {
      room();
      f.layouts.push({ id: newId(), name: copyName(), version: 1, updated_at: now.toISOString(), builtin: false, doc: structuredClone(BUILTIN_LAYOUT.doc) });
    } else if (body.action === "delete") {
      const l = requireUserLayout();
      if (body.version !== undefined) checkVersion(l);
      f.layouts = f.layouts.filter((x) => x !== l);
      if (f.default_id === l.id) f.default_id = BUILTIN_ID;
    } else if (body.action === "set_default") {
      if (body.id !== BUILTIN_ID) requireUserLayout();
      f.default_id = body.id as string;
    } else if (body.action === "reset") {
      f.layouts = []; f.default_id = BUILTIN_ID;
    } else throw bad("action 只能是 save、rename、copy_builtin、delete、set_default 或 reset");
    return { body: JSON.stringify(f), result: layoutsView(f) };
  });
}

// ---------------------------------------------------------------- 自选题材

export const PICKS_MAX = 40;
export interface ThemePick { code: string; name: string }
export interface PicksView { themes: ThemePick[]; version: number; updated_at: string | null; limits: { themes: number } }
interface PicksFile { themes: ThemePick[]; version: number; updated_at: string | null }
function normalizePicks(raw: unknown): ThemePick[] | null {
  if (!Array.isArray(raw) || raw.length > PICKS_MAX) return null;
  const out: ThemePick[] = [];
  for (const r of raw) {
    const x = r as Partial<ThemePick> | null;
    if (!x || typeof x.code !== "string" || !/^[A-Za-z0-9._-]{1,24}$/.test(x.code) || typeof x.name !== "string") return null;
    const name = x.name.trim();
    if (!name || name.length > 30) return null;
    if (!out.some((p) => p.code === x.code)) out.push({ code: x.code, name });
  }
  return out;
}
function picksOf(j: Partial<PicksFile> | null): PicksFile {
  const themes = normalizePicks(j?.themes) ?? [];
  return { themes, version: typeof j?.version === "number" && j.version >= 0 ? j.version : 0, updated_at: typeof j?.updated_at === "string" ? j.updated_at : null };
}
const picksView = (f: PicksFile): PicksView => ({ ...f, limits: { themes: PICKS_MAX } });
export async function watchPicks(ctx: ServiceContext): Promise<PicksView> { return picksView(picksOf(await readDoc<Partial<PicksFile>>(ctx.dataRoot, "watch-picks"))); }
export async function watchPicksAct(ctx: ServiceContext, body: Record<string, unknown>, _signal?: AbortSignal, now: Date = new Date()): Promise<PicksView> {
  if (body.action !== "save") throw bad("action 只能是 save");
  const themes = normalizePicks(body.themes);
  if (!themes) throw bad(`themes 要是最多 ${PICKS_MAX} 个 { code, name }`);
  return userStore(ctx.dataRoot).docs.update("watch-picks", "watch-picks", (cur) => {
    const f = picksOf(parseJson<Partial<PicksFile>>(cur));
    if (body.version !== f.version) throw new ServiceError("conflict", `自选题材在别处改过了（现在是第 ${f.version} 版），重新读取后再改`);
    const next: PicksFile = { themes, version: f.version + 1, updated_at: now.toISOString() };
    return { body: JSON.stringify(next), result: picksView(next) };
  });
}
