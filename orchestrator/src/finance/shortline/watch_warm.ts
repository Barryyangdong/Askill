/**
 * 盯盘读数常备:后台进程不等页面来问,按交易时段的节奏自己取数、算好,把全市场那几块读数发布成共用快照(snapshots.ts);
 * 本机 API 进程收到页面请求时直接回快照里的结果,不现取、不现算 —— 打开盯盘就有数,开着几个页面都只算一份。
 *
 * - 发布什么:盘中面板(shortline_watch_board)和题材面板(shortline_watch_themes,全部分块)的完整读数,
 *   快照名 `watch/board`、`watch/themes`,范围是共用数据目录;正文是 WarmFile 的 JSON。
 * - 另有一条自己的循环(feedLoop)跑盯盘名单那一份(watch.ts 的 feedWatch):昨日梯队、成交额前十、大票、此刻盘中情绪,
 *   加上本机台账里持仓自选的报价,判异动,写进 watch-live.json。本机 API 进程的盯盘轮询只读它(watch.ts 的 servedPoll)。
 *   它不排在上面那一轮后面(题材、全市场扫描一轮要几秒到十几秒):连续竞价 3 秒一轮,和页面的轮询一个节拍。
 * - 多久一轮:集合竞价、连续竞价、尾盘 5 秒(各块按自己的间隔取数,见 watch_board.ts 文件头,这里只是把算好的写出去);
 *   午休 30 秒;收盘后头几分钟(到 15:08)照盘中的走,之后和开盘前、休市日一样 1 分钟。读数没变就不重新发布。
 * - 重启:快照还在,API 进程照常先回上一次的结果(每块带着取到的时刻),后台几秒内补上新的。
 * - 只在独立的后台进程里跑(workerOnly),且只跑一份(内核锁 watch-warm.owner);本机 API 进程看到 warmElsewhere 为真,就只读快照。
 *   单进程形态(直接跑 api.ts、测试)不起常备,照旧由页面请求带动取数。
 *
 * 用户自己改过盯盘规则(等级、风向标阈值等)时,题材读数和常备的那份口径不同:本机 API 进程把这套规则登记进共用快照 `watch/lanes`,
 *   后台进程每一轮另按它算一份、发布成 `watch/themes-<口径指纹>`(只算最近 5 分钟有人在用的,最多 8 套)。
 *   双进程形态里本机 API 进程从不自己算全市场:它没有全市场扫描、没有取数槽位,现算既出不来读数(原来改过规则的人题材读数是空的)、
 *   又多起取数进程挤内存(2026-12-15 实测:后台进程一被系统杀掉、读数一停更,API 就按请求现取现算,内存更紧、后台进程又被杀,越挤越死)。
 * - 点开题材 / 个股、自选股面板、持仓管理要查任意个股和题材成分:后台另发布两份精简的共用快照 —— `watch/quotes`(今天的报价精简字段、
 *   涨停梯队,和盯盘规则无关)和 `watch/theme-days`(各题材逐日历史、近几日涨停名单,按登记的另一套规则算的另有 `watch/theme-days-<口径指纹>`);
 *   本机 API 进程按它们、题材面板快照里的题材读数和数据目录里的题材名单拼回查询用的读数(servedLookup),不在本进程算全市场。
 *   只有全市场的公开读数,不带持仓、自选;持仓管理在 API 进程里按本人台账另算。只在读数变了时重新发布。
 * - 后台进程暂时不在(崩溃、正在重启):API 照常回上一次的读数,各块标「后台正在恢复」;读数是不是新鲜只看后台进程在不在,不看发布时刻
 *   (读数没变就不重新发布,午休、收盘后几十分钟不发布是常态)。
 */
import crypto from "node:crypto";

import { backgroundInSeparateProcess, registerBackgroundService } from "../../background_services.ts";
import { withFetchPriority } from "../../fetch_priority.ts";
import { tryAcquireOwnership } from "../../process_ownership.ts";
import type { ServiceContext } from "../../service.ts";
import { snapshots } from "../../snapshots.ts";
import { clockOf } from "./intraday.ts";
import { closeScanDue, marketScanMeta, tickMarket } from "./market_scan.ts";
import { schedulePersonalWatches } from "./personal_watch.ts";
import { markLocalWarm, warmElsewhere, warmIsLocal, warmOwnerFile } from "./monitor_state.ts";
import { closingDown, dayDone, FEED_IDLE_MS, feedWatch, phaseOf, setScanQuotes, type Phase, type ScanQuotes, type WQuote } from "./watch.ts";
import { symbolOf } from "./theme_calc.ts";
import { shortlineWatchBoard, type WatchBoardView } from "./watch_board.ts";
import { DEFAULT_WATCH_CONFIG, mergeConfig, watchConfig, type WatchConfig } from "./watch_config.ts";
import {
  keepLanes, sharedLookup, sharedQuotes, sharedThemeDays, shortlineWatchThemes, THEMES_LIMIT, THEMES_PARTS,
  type SharedPiece, type SharedQuotes, type SharedThemeDays, type ThemesLookup, type ThemesOpts, type ThemesPart, type WatchThemesView,
} from "./watch_themes.ts";
import { warmThemeCharts } from "./theme_detail_warm.ts";

export interface WarmFile<T> {
  /** 写下的时刻(毫秒) */
  at: number;
  /** 算这份读数用的盯盘规则(口径不同的用户不能直接用) */
  cfg: string;
  view: T;
}

/**
 * themes-<口径指纹>:按某个用户改过的盯盘规则另算的那份题材读数。
 * quotes:查个股、题材成分用的共用报价(和规则无关);theme-days[-<口径指纹>]:各题材逐日历史(见 watch_themes.ts 的 SharedQuotes)
 */
export type WarmName = "board" | "themes" | `themes-${string}` | "quotes" | "theme-days" | `theme-days-${string}`;
/** 两份读数的快照名 */
export const warmSnapshotName = (name: WarmName) => `watch/${name}`;

const SESSION: ReadonlySet<Phase> = new Set(["auction", "morning", "afternoon", "closing_auction"]);
export const WARM_SESSION_MS = 5_000;
export const WARM_LUNCH_MS = 30_000;
/** 其余时候。休市日也是这个数:各块多久取一次有自己的间隔,这里只管取到以后多久换上、没取到的多久再试。原来休市日 10 分钟,
 *  重启后哪一块取得慢一点、断了一次,页面就写着「正在取」干等到下一圈(2026-12-31 按元旦演练看出来的) */
export const WARM_IDLE_MS = 60_000;
/** 单进程形态(没有独立的后台进程)下文件里的读数超过这么久没更新,页面请求退回现算;分角色部署里 API 进程不看这个(见文件头) */
export const WARM_MAX_AGE_MS = 15 * 60_000;
/** 改过的盯盘规则:最近这么久有人在用才替它算 */
export const LANE_TTL_MS = 5 * 60_000;
/** 同一套规则,一个 API 进程隔这么久才去续一次登记 */
export const LANE_TOUCH_MS = 60_000;
/** 最多替几套改过的规则算(多出来的按最近在用排) */
export const LANES_MAX = 8;
const LANES = "watch/lanes";
/** 还有块在「正在取」(刚重启、刚换日):隔这么久再看一眼,不等满一个节拍 */
export const WARM_PENDING_MS = 2_000;
/** 今天头一轮全市场扫描还在跑:隔这么久来看一次扫完没有 */
export const WARM_SCANNING_MS = 5_000;
/**
 * 刚起来时盘中面板、题材等盯盘名单那一份(feedLoop)写完头一轮再开始,最多等这么久。取数进程只有几个:面板那几个慢的
 * (涨跌家数、大盘、当天天梯)先占上,只要零点几秒的报价就得等它们一个个跑完,昨日梯队晚半分钟才有
 */
export const FEED_HEAD_START_MS = 30_000;

/**
 * `hm` = 此刻几点几分:收盘后头几分钟(closingDown)照盘中的节拍走。各块取到的要等下一圈才写出去,原来 15:00 一到就一分钟一圈,
 * 腾讯 15:00:22 已经是最后的数,页面写着「已收盘」却摆着 14:57 的指数和涨跌家数,到 15:03:31 才换上(网站版 2026-12-31 实测,同一套节拍)。
 */
export function warmDelay(phase: Phase, tradingDay: boolean | null, hm = ""): number {
  if (tradingDay === false) return WARM_IDLE_MS;
  if (SESSION.has(phase) || (hm && closingDown(true, phase, hm))) return WARM_SESSION_MS;
  return phase === "lunch" ? WARM_LUNCH_MS : WARM_IDLE_MS;
}

const cfgKeys = new WeakMap<WatchConfig, string>();
/** 盯盘规则的口径指纹 */
export function cfgKeyOf(cfg: WatchConfig): string {
  let key = cfgKeys.get(cfg);
  if (!key) { key = crypto.createHash("sha1").update(JSON.stringify(cfg)).digest("hex").slice(0, 16); cfgKeys.set(cfg, key); }
  return key;
}

// ---------------------------------------------------------------- 写

type Block = { data?: unknown; reason?: unknown };
const isBlock = (v: unknown): v is Block => typeof v === "object" && v !== null && !Array.isArray(v) && "data" in v;
/** 这一块还没取到、正在取(不是「取不到」「没有」这类定论) */
const pendingBlock = (b: Block) => (b.data === null || b.data === undefined) && typeof b.reason === "string" && b.reason.includes("正在取");
/** 视图里还有块在「正在取」 */
export function hasPending(view: object): boolean {
  return Object.values(view).some(v => isBlock(v) && pendingBlock(v));
}

/**
 * 进程刚起来时内存是空的,第一轮各块都是「正在取」:不能拿它盖掉上一次(重启前)写好的同一天、口径相同、还新鲜的读数。
 * 逐块补:新的这块在「正在取」、旧文件里这块有数,就先留旧的(页面照样看得到它的取数时刻)。
 * 收盘以后、休市日写的不看隔了多久:读数不再动,文件就停在最后一次变的时刻,夜里重启照样接上。
 */
export function carryOver<V extends object>(view: V, prev: WarmFile<unknown> | null, cfg: string, now: number): V {
  if (!prev || prev.cfg !== cfg) return view;
  const old = prev.view as Record<string, unknown> | null;
  if (now - prev.at > WARM_MAX_AGE_MS && !dayDone({ at: prev.at, view: old ?? {} })) return view;
  if (!old || (old as { date?: unknown }).date !== (view as { date?: unknown }).date) return view;
  let out: Record<string, unknown> | null = null;
  for (const [k, v] of Object.entries(view)) {
    const was = old[k];
    if (isBlock(v) && pendingBlock(v) && isBlock(was) && was.data !== null && was.data !== undefined) { out ??= { ...view } as Record<string, unknown>; out[k] = was; }
  }
  return (out ?? view) as V;
}

const written = new Map<string, string>();
/** 读数没变(除了「算的时刻」)就不重新发布:API 进程不用重读,推送也不发 */
async function publishIfChanged(root: string, name: WarmName, cfg: string, fresh: { clock?: string }): Promise<boolean> {
  const view = carryOver(fresh, (await readWarm(root, name))?.file ?? null, cfg, Date.now());
  const { clock: _clock, ...rest } = view;
  const sig = crypto.createHash("sha1").update(cfg).update(JSON.stringify(rest)).digest("hex");
  const key = `${root}\0${name}`;
  if (written.get(key) === sig) return false;
  await snapshots(root).publish(warmSnapshotName(name), JSON.stringify({ at: Date.now(), cfg, view } satisfies WarmFile<unknown>));
  written.set(key, sig);
  return true;
}

export interface WarmDeps {
  board?: (ctx: ServiceContext, signal: AbortSignal) => Promise<WatchBoardView>;
  themes?: (ctx: ServiceContext, signal: AbortSignal) => Promise<WatchThemesView>;
  tick?: (ctx: ServiceContext, signal: AbortSignal) => Promise<void>;
  /** 最近扫完的那一轮全市场扫描是几点开扫的(测试用;默认读 market_scan.ts) */
  scannedFrom?: (ctx: ServiceContext) => string | null;
  /** 按改过的盯盘规则另算的那份;false = 这一轮不算(测试用) */
  lanes?: false | ((ctx: ServiceContext, cfg: WatchConfig, lane: string, signal: AbortSignal) => Promise<WatchThemesView>);
  /** 头部题材和有人在看的题材的走势常备(theme_detail_warm.ts) */
  themeCharts?: (ctx: ServiceContext, themes: WatchThemesView) => unknown;
  clock?: () => Date;
}

/** 推一轮:取数(各块到点才真去取)、算好、发布快照。返回下一轮隔多久 */
export async function warmOnce(ctx: ServiceContext, signal: AbortSignal, deps: WarmDeps = {}): Promise<number> {
  const root = ctx.dataRoot;
  // 这一轮只读一次盯盘规则:算题材和写文件用同一份
  const wcfg = await watchConfig(ctx);
  const board = await (deps.board ?? ((c, s) => shortlineWatchBoard(c, true, s)))(ctx, signal);
  const now = (deps.clock ?? (() => new Date()))();
  const phase = phaseOf(now);
  const trading = board.trading_day;
  const cfg = cfgKeyOf(wcfg);
  // 盘中面板算好就发布:指数、涨跌分布这些不靠下面的全市场扫描
  await publishIfChanged(root, "board", cfg, board);
  // 全市场扫描(综合排名、题材读数都靠它):盘中 30 秒一轮,自己会去重;收盘后接着扫到有一轮定稿时刻以后才开扫的为止(closeScanWanted)
  let scanning = firstScans.has(root);
  if (!scanning && trading !== false && (SESSION.has(phase) || (phase === "closed" && closeScanWanted(ctx, now, deps)))) {
    const from = deps.scannedFrom ? deps.scannedFrom(ctx) : marketScanMeta(ctx).completed_from;
    let over = false;
    const scan = (deps.tick ?? tickMarket)(ctx, signal).catch(() => {}).finally(() => { over = true; firstScans.delete(root); });
    // 今天的头一轮要先取五千多只的名单(五十多页):不等它扫完,题材名单、涨停梯队先备着、先发出去,扫完再换上
    if (from && clockOf(new Date(from)).day === clockOf(now).day) await scan;
    else {
      // 刚失败过、还没到再扫的时候,扫描那边马上就回:这一轮没在扫,照常节拍,不每隔几秒来问(收盘后的补扫有次数上限)
      await new Promise((r) => setImmediate(r));
      if (!over) { scanning = true; firstScans.add(root); }
    }
  }
  // 二级题材全给(themes_limit 0),页面要前 300 个时在读的时候裁(servedThemes)
  const themes = await (deps.themes ?? ((c, s) => shortlineWatchThemes(c, true, { themes_limit: 0 }, s, { cfg: wcfg })))(ctx, signal);
  await publishIfChanged(root, "themes", cfg, themes);
  void Promise.resolve((deps.themeCharts ?? warmThemeCharts)(ctx, themes)).catch(() => {});
  await publishShared(root, "quotes", SHARED, sharedQuotes(ctx, board.date));
  await publishShared(root, "theme-days", cfg, sharedThemeDays(ctx, board.date));
  // 改过盯盘规则的用户:按各自的规则另算一份(只读不取、不落盘,取到的数据和上面那份共用)
  if (deps.lanes !== false && backgroundInSeparateProcess()) await warmLanes(ctx, signal, cfg, board.date, deps).catch(() => {});
  // 专属盯盘：有开着的计划才核对，沿用上面这一轮全市场扫描，不等它
  if (trading === true) schedulePersonalWatches(ctx, signal);
  const pending = hasPending(board) || hasPending(themes);
  const beat = warmDelay(phase, trading, clockOf(now).hm);
  const delay = scanning ? Math.min(beat, WARM_SCANNING_MS) : beat;
  // 连着「正在取」最多快看一分钟(题材名单这种要一两分钟才建好的,之后照常节拍,不一直空转算)
  const streak = pending ? (pendingStreak.get(root) ?? 0) + 1 : 0;
  pendingStreak.set(root, streak);
  return pending && streak <= WARM_PENDING_TRIES ? Math.min(delay, WARM_PENDING_MS) : delay;
}
const pendingStreak = new Map<string, number>();
/** 今天头一轮全市场扫描还在跑的数据目录(warmOnce 没等它) */
const firstScans = new Set<string>();
const WARM_PENDING_TRIES = 30;

/** 收盘后补扫:这个进程一天最多要这么多次(隔 60 秒才算下一次,约半小时;源站一直坏着就不整晚去试) */
export const CLOSE_SCAN_TRIES = 30;
const CLOSE_TRY_MS = 60_000;
const closeTries = new Map<string, { day: string; n: number; at: number }>();
/**
 * 收盘后这一轮要不要扫全市场:还没有一轮「定稿时刻以后才开扫」的就扫(market_scan.ts 的 closeScanDue)。
 * 原来只在交易时段扫,最后一轮落在 14:59:收盘后各面板停在收盘集合竞价之前的价上,题材的收盘记录也只有那一轮恰好拖过 15:00 的日子才存得上
 * (网站版 2026-12-11 到 12-24 的 10 个交易日只存上 5 天,同一套节拍)。
 */
function closeScanWanted(ctx: ServiceContext, now: Date, deps: WarmDeps): boolean {
  const from = deps.scannedFrom ? deps.scannedFrom(ctx) : marketScanMeta(ctx).completed_from;
  if (!closeScanDue(from, now)) return false;
  const root = ctx.dataRoot, day = clockOf(now).day;
  const was = closeTries.get(root), nowMs = now.getTime();
  const n = was?.day === day ? was.n : 0;
  // 收盘后头几分钟几秒就转一圈:一分钟里的都算同一次(扫描自己隔 30 秒才真扫一轮),不然次数在定稿时刻之前就用完了
  if (n && nowMs - was!.at < CLOSE_TRY_MS) return true;
  if (n >= CLOSE_SCAN_TRIES) return false;
  closeTries.set(root, { day, n: n + 1, at: nowMs });
  return true;
}

/** 共用报价的口径(和盯盘规则无关) */
const SHARED = "shared";
const sharedSigs = new Map<string, string>();
/** 共用快照:按调用方给的签名判断变没变(报价几十秒才换一轮,不用每轮整份序列化比对) */
async function publishShared(root: string, name: WarmName, cfg: string, got: SharedPiece<{ date: string }> | null): Promise<void> {
  if (!got) return;
  const key = `${root}\0${name}`, sig = `${cfg}|${got.sig}`;
  if (sharedSigs.get(key) === sig) return;
  await snapshots(root).publish(warmSnapshotName(name), JSON.stringify({ at: Date.now(), cfg, view: got.build() } satisfies WarmFile<unknown>));
  sharedSigs.set(key, sig);
}

// ---------------------------------------------------------------- 改过的盯盘规则

interface LaneReq { cfg: WatchConfig; at: number }
type LaneBook = Record<string, LaneReq>;
async function readLanes(root: string): Promise<LaneBook> {
  const got = await snapshots(root).read(LANES).catch(() => null);
  if (!got) return {};
  try {
    const raw = JSON.parse(got.body) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: LaneBook = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const r = v as Partial<LaneReq> | null;
      if (/^[0-9a-f]{16}$/.test(k) && r && typeof r.at === "number" && r.cfg && typeof r.cfg === "object") out[k] = { cfg: r.cfg, at: r.at };
    }
    return out;
  } catch { return {}; }
}
/** 现在还有人在用的几套规则(最近在用的在前) */
function liveLanes(book: LaneBook, now: number): [string, LaneReq][] {
  return Object.entries(book).filter(([, r]) => now - r.at < LANE_TTL_MS && r.at - now < 60_000).sort((a, b) => b[1].at - a[1].at);
}

const touched = new Map<string, number>();
/**
 * API 进程:登记「有人在用这套规则」。同一套规则一个进程一分钟只续一次;几个进程同时写可能互相盖掉对方新加的一条,
 * 下一分钟各自再续上,最多晚一分钟。
 */
export async function wantLane(root: string, key: string, cfg: WatchConfig, now = Date.now()): Promise<void> {
  const at = `${root}\0${key}`;
  if (now - (touched.get(at) ?? 0) < LANE_TOUCH_MS) return;
  // 规则改一次就多一个键:过了登记有效期的不留
  if (touched.size > 500) for (const [k, t] of touched) if (now - t >= LANE_TTL_MS) touched.delete(k);
  touched.set(at, now);
  const book = await readLanes(root);
  const next: LaneBook = Object.fromEntries(liveLanes(book, now).slice(0, LANES_MAX * 4));
  next[key] = { cfg, at: now };
  await snapshots(root).publish(LANES, JSON.stringify(next));
}

/** 后台进程:按还有人在用的几套规则各算一份、发布 */
async function warmLanes(ctx: ServiceContext, signal: AbortSignal, defaultKey: string, date: string, deps: WarmDeps): Promise<void> {
  const root = ctx.dataRoot;
  const live = liveLanes(await readLanes(root), Date.now()).filter(([k, r]) => k !== defaultKey && cfgKeyOf(r.cfg) === k).slice(0, LANES_MAX);
  keepLanes(ctx, live.map(([k]) => k));
  const run = typeof deps.lanes === "function" ? deps.lanes
    : (c: ServiceContext, cfg: WatchConfig, lane: string, s: AbortSignal) => shortlineWatchThemes(c, false, { themes_limit: 0 }, s, { cfg, lane, owner: () => false });
  for (const [key, req] of live) {
    if (signal.aborted) return;
    try {
      // 登记的可能还是上一个版本的 API 进程（一键更新先换后台进程，那几分钟新旧并存）：它不认识的新规则按默认值补上，不然这一套整段算不出来
      await publishIfChanged(root, `themes-${key}`, key, await run(ctx, mergeConfig(DEFAULT_WATCH_CONFIG, req.cfg), key, signal));
      await publishShared(root, `theme-days-${key}`, key, sharedThemeDays(ctx, date, key));
    }
    catch (e) { if (signal.aborted) return; console.error(`[warm] 按改过的盯盘规则(${key})算题材读数没算完:${e instanceof Error ? e.message.slice(0, 120) : String(e)}`); }
  }
}

// 页面打开盯盘直接读这里算好的快照 —— 等于有人在等:取数按「页面」档排队(fetch_priority.ts),不排在定时任务、资讯抓取后面
registerBackgroundService("finance-watch-warm", (ctx) => withFetchPriority("user", () => {
  const root = ctx.dataRoot;
  let closed = false, release: (() => void) | null = null, timer: ReturnType<typeof setTimeout> | undefined, told = false, first = true;
  const controller = new AbortController();
  let fedOnce = () => {};
  const fed = new Promise<void>((r) => { fedOnce = r; });
  const loop = async () => {
    if (first) { first = false; await Promise.race([fed, new Promise<void>((r) => { setTimeout(r, FEED_HEAD_START_MS).unref(); })]); }
    if (closed) return;
    let next = WARM_SESSION_MS;
    try { next = await warmOnce(ctx, controller.signal); }
    catch (e) { if (!closed && !told) { console.error(`[warm] 盯盘读数这一轮没算完:${e instanceof Error ? e.message.slice(0, 120) : String(e)}`); told = true; } }
    if (!closed) { timer = setTimeout(loop, next); timer.unref(); }
  };
  const attempt = () => {
    if (closed) return;
    try { release = tryAcquireOwnership(warmOwnerFile(root)); } catch { release = null; }
    if (release) { markLocalWarm(root, true); void loop(); return; }
    // 别的进程(上一个后台进程正在退出)拿着锁:5 秒后再试
    timer = setTimeout(attempt, 5_000); timer.unref();
  };
  attempt();
  // 锁拿到以后再起:马上就能取头一轮,不用隔一秒再看
  const stopFeed = feedLoop(ctx, controller.signal, () => release !== null, { feed: (c, s) => feedWatch(c, s).finally(fedOnce) });
  return () => { closed = true; controller.abort(); clearTimeout(timer); stopFeed(); markLocalWarm(root, false); release?.(); };
}), { workerOnly: true });

/**
 * 盯盘名单那一份的循环(每轮 watch.ts 的 feedWatch:取报价、判异动、发布 watch-live.json)。
 * 自己一条循环:上面那一轮(题材、全市场扫描)要几秒到十几秒,排在它后面的话持仓自选的行情也跟着十几秒才换一次。
 * `owning` 为假(常备的锁还没拿到:上一个后台进程正在退出)时不跑,免得两个进程同时取、同时判。
 * 一轮从开始算起隔 `feedWatch` 给的间隔再跑下一轮(连续竞价 3 秒),最少歇半秒。返回停掉它的函数。
 */
export function feedLoop(ctx: ServiceContext, signal: AbortSignal, owning: () => boolean, deps: {
  feed?: (ctx: ServiceContext, signal: AbortSignal) => Promise<number>; clock?: () => number;
  /** 过 ms 毫秒后跑 fn,返回取消它的函数(测试里换成马上跑) */
  later?: (fn: () => void, ms: number) => () => void;
} = {}): () => void {
  let stopped = false, cancel: (() => void) | undefined, told = false;
  const clock = deps.clock ?? Date.now;
  const later = deps.later ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); });
  const round = async () => {
    if (stopped || signal.aborted) return;
    const started = clock();
    let next = FEED_IDLE_MS;
    if (owning()) {
      try { next = await (deps.feed ?? feedWatch)(ctx, signal); told = false; }
      catch (e) { if (!stopped && !told) { console.error(`[warm] 盯盘名单这一轮没算完:${e instanceof Error ? e.message.slice(0, 120) : String(e)}`); told = true; } }
      next = Math.max(500, next - (clock() - started));
    } else next = 1_000;
    if (stopped || signal.aborted) return;
    cancel = later(() => { void round(); }, next);
  };
  void round();
  return () => { stopped = true; cancel?.(); };
}

// 本机 API 进程拼盯盘时,后台那一份还没取到的代码(刚加的自选)先用全市场共用报价垫着(watch.ts 的 servedPoll)
export const scanQuotesFromWarm: ScanQuotes = async (ctx, codes, nowMs) => {
  const out = new Map<string, WQuote>();
  const got = await servable<SharedQuotes>(ctx.dataRoot, "quotes", nowMs);
  if (!got) return out;
  const q = got.file.view;
  const at = (k: string) => q.cols.indexOf(k);
  const iName = at("name"), iPrice = at("price"), iPct = at("pct"), iAmount = at("amount"), iUp = at("limit_up"), iDown = at("limit_down"), iTime = at("quote_time");
  for (const code of codes) {
    const sym = symbolOf(code);
    const r = sym ? (q.quotes[sym] as readonly unknown[] | undefined) : undefined;
    if (!r) continue;
    const n = (i: number) => { const v = i >= 0 ? r[i] : null; return typeof v === "number" && Number.isFinite(v) ? v : null; };
    const amount = n(iAmount);   // 扫描给的是万元
    out.set(code, { name: typeof r[iName] === "string" ? r[iName] as string : "", price: n(iPrice), pct: n(iPct), amount_yuan: amount === null ? null : amount * 1e4,
      limit_up: n(iUp), limit_down: n(iDown), quote_time: typeof r[iTime] === "string" ? r[iTime] as string : "" });
  }
  return out;
};
setScanQuotes(scanQuotesFromWarm);

// ---------------------------------------------------------------- 读(本机 API 进程)

/**
 * 给变更通知(GET /view-stream)用的指纹:常备在跑(别的进程或本进程)时是快照的指纹,
 * 不在跑就是 null(没人发布这份,页面照常轮询)。
 */
export function warmStamp(ctx: ServiceContext, name: WarmName): string | null {
  const root = ctx.dataRoot;
  if (!warmIsLocal(root) && !warmElsewhere(root) && !readsOnly(root)) return null;
  const snap = snapshots(root), key = warmSnapshotName(name);
  snap.track(key);
  return snap.stamp(key);
}

/** 本进程按指纹留一份解析好的:同一版只解析一次 */
const parsed = new Map<string, { stamp: string; file: WarmFile<unknown> | null }>();
/** 按改过的规则各一份的(`themes-<指纹>`、`theme-days-<指纹>`)最多留这么多份,最久没用的先丢 */
export const LANE_PARSED_MAX = LANES_MAX * 2;
const isLaneName = (name: WarmName) => name.startsWith("themes-") || name.startsWith("theme-days-");
function keepParsed(root: string, name: WarmName, hit: { stamp: string; file: WarmFile<unknown> | null }): void {
  const at = `${root}\0${name}`;
  parsed.delete(at);
  parsed.set(at, hit);
  if (!isLaneName(name)) return;
  const lanesKept = [...parsed.keys()].filter((k) => isLaneName(k.slice(k.indexOf("\0") + 1) as WarmName));
  for (const k of lanesKept.slice(0, Math.max(0, lanesKept.length - LANE_PARSED_MAX))) {
    parsed.delete(k);
    const i = k.indexOf("\0");
    snapshots(k.slice(0, i)).forget?.(warmSnapshotName(k.slice(i + 1) as WarmName));
  }
}
/** 测试用:本进程留着的解析结果的名字 */
export const parsedNames = () => [...parsed.keys()].map((k) => k.slice(k.indexOf("\0") + 1));
export async function readWarm<T>(root: string, name: WarmName, eager = false): Promise<{ stamp: string; file: WarmFile<T> } | null> {
  const snap = snapshots(root), key = warmSnapshotName(name), at = `${root}\0${name}`;
  snap.track(key);
  const known = snap.stamp(key);
  let hit = parsed.get(at);
  // 只读快照的进程刚启动、还不知道指纹时直接读已发布的内容
  if (!known && !eager) return null;
  if (!hit || hit.stamp !== known) {
    const got = await snap.read(key);
    if (!got) return null;
    // 指纹还不知道(刚启动)时每次都要读一遍;内容没变就不再解析
    if (hit && hit.stamp === got.stamp) return hit.file ? { stamp: hit.stamp, file: hit.file as WarmFile<T> } : null;
    let file: WarmFile<unknown> | null = null;
    try {
      const raw = JSON.parse(got.body) as WarmFile<unknown>;
      if (raw && typeof raw.at === "number" && typeof raw.cfg === "string" && raw.view && typeof raw.view === "object") file = raw;
    } catch { file = null; }
    hit = { stamp: got.stamp, file };
  }
  keepParsed(root, name, hit);
  return hit.file ? { stamp: hit.stamp, file: hit.file as WarmFile<T> } : null;
}

/**
 * 本进程只读快照、从不自己算全市场:全市场读数由独立的后台进程备着(双进程形态的本机 API)。
 * 后台进程本身(常备在本进程跑)不算。
 */
export function readsOnly(root: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return backgroundInSeparateProcess(env) && !warmIsLocal(root);
}

/**
 * 还能直接回给页面:同一天算的。只读快照的进程不看发布时刻(读数没变就不重新发布,停更与否看后台进程在不在);
 * 单进程形态下太久没更新就退回现算。
 */
function usable(f: WarmFile<{ date?: string }> | null, nowMs: number, anyAge: boolean): boolean {
  if (!f) return false;
  const age = nowMs - f.at;
  return age >= -60_000 && (anyAge || age < WARM_MAX_AGE_MS) && f.view.date === clockOf(new Date(nowMs)).day;
}

export const RECOVERING = "后台正在恢复,先显示上一次的读数";
/** 后台进程暂时不在:有数的块标成停更(写明原因),页面照样看得到各块的取数时刻 */
function recovering<V extends object>(view: V): V {
  const out: Record<string, unknown> = { ...(view as Record<string, unknown>) };
  for (const [k, v] of Object.entries(view)) {
    if (typeof v === "object" && v !== null && !Array.isArray(v) && "data" in v && (v as { data: unknown }).data !== null) out[k] = { ...v, stale: true, reason: RECOVERING };
  }
  return out as V;
}
export const LANE_PENDING = "正在按你改过的盯盘规则算(几秒)";
/** 按改过的规则那一份还没算出来:各块先空着、写明在算,页面两秒后再来 */
function lanePending(view: WatchThemesView): WatchThemesView {
  const out = { ...view, updating: true, poll_ms: 2_000 };
  for (const part of THEMES_PARTS) if (out[part]) out[part] = { data: null, reason: LANE_PENDING, as_of: null, stale: false } as never;
  return out;
}

/** 读一份能直接回的快照;只读快照的进程刚启动、还不知道指纹时直接读 */
async function servable<T extends { date?: string }>(root: string, name: WarmName, nowMs: number): Promise<{ stamp: string; file: WarmFile<T>; live: boolean } | null> {
  const only = readsOnly(root);
  const live = warmElsewhere(root, nowMs);
  if (!live && !only) return null;
  const got = await readWarm<T>(root, name, only);
  return got && usable(got.file, nowMs, only) ? { ...got, live } : null;
}

/** 盘中面板的现成结果(连同快照指纹):常备在别的进程里(或本进程只读快照)、快照可用才有;后台进程暂时不在时标出来 */
export async function preparedBoard(ctx: ServiceContext, nowMs = Date.now()): Promise<{ etag: string; body: WatchBoardView } | null> {
  const got = await servable<WatchBoardView>(ctx.dataRoot, "board", nowMs);
  if (!got) return null;
  return got.live ? { etag: got.stamp, body: got.file.view } : { etag: `${got.stamp}.r`, body: recovering(got.file.view) };
}

/** 盘中面板:常备在别的进程里、快照可用,就回快照 */
export async function servedBoard(ctx: ServiceContext, nowMs = Date.now()): Promise<WatchBoardView | null> {
  return (await preparedBoard(ctx, nowMs))?.body ?? null;
}

const sliced = new WeakMap<object, Map<string, WatchThemesView>>();
/**
 * 题材面板的现成结果(连同快照指纹):只回要的那几块(和现算一样,没要的块是 null),二级题材按要的条数裁(默认最热的 300 个,0 = 全部)。
 * - 用户改过盯盘规则(`cfg` 是调用方这次取到的规则):只读快照的进程回后台按这套规则另算的那份,还没有就登记、先回「正在算」;
 *   单进程形态下没有(退回现算)。
 * - 指定了别的资金流数据源:只读快照的进程照回常备那份(按候补顺序取的,数据来源一栏写明用的谁);单进程形态下退回现算。
 */
export async function preparedThemes(ctx: ServiceContext, opts: ThemesOpts, cfg: WatchConfig, nowMs = Date.now()): Promise<{ etag: string; body: WatchThemesView } | null> {
  const root = ctx.dataRoot;
  const only = readsOnly(root);
  if (!only && opts.flow_source !== undefined && opts.flow_source !== "auto") return null;
  let got = await servable<WatchThemesView>(root, "themes", nowMs);
  if (!got) return null;
  const want = cfgKeyOf(cfg);
  let pending = false;
  if (got.file.cfg !== want) {
    if (!only) return null;
    void wantLane(root, want, cfg, nowMs).catch(() => {});
    const lane = await servable<WatchThemesView>(root, `themes-${want}`, nowMs);
    if (lane && lane.file.cfg === want) got = lane;
    else pending = true;
  }
  const view = got.file.view;
  const parts: ThemesPart[] = opts.parts?.length ? [...new Set(opts.parts)].sort() : [...THEMES_PARTS];
  const limit = opts.themes_limit ?? THEMES_LIMIT;
  const key = `${parts.join(",")}|${limit}`;
  let byKey = sliced.get(view);
  if (!byKey) { byKey = new Map(); sliced.set(view, byKey); }
  let out = byKey.get(key);
  if (!out) {
    const keep = new Set<ThemesPart>(parts);
    out = { ...view };
    for (const part of THEMES_PARTS) if (!keep.has(part)) out[part] = null;
    const t = out.themes?.data;
    if (out.themes && t && Array.isArray(t.level2) && limit > 0 && t.level2.length > limit) out.themes = { ...out.themes, data: { ...t, level2: t.level2.slice(0, limit), truncated: true } };
    byKey.set(key, out);
  }
  // 同一版快照的不同裁法指纹不同
  const etag = `${got.stamp}.${crypto.createHash("sha256").update(key).digest("hex").slice(0, 8)}`;
  if (pending) return { etag: `${etag}.p`, body: lanePending(out) };
  return got.live ? { etag, body: out } : { etag: `${etag}.r`, body: recovering(out) };
}

/** 题材面板:能直接回快照就回(见 preparedThemes) */
export async function servedThemes(ctx: ServiceContext, opts: ThemesOpts, cfg: WatchConfig, nowMs = Date.now()): Promise<WatchThemesView | null> {
  return (await preparedThemes(ctx, opts, cfg, nowMs))?.body ?? null;
}

// ---------------------------------------------------------------- 查个股、题材成分(只读快照的进程)

const lookups = new Map<string, { key: string; look: ThemesLookup | null }>();
export const LANE_GRADES_PENDING = "题材等级先按改规则之前算好的那份；按新规则算的几秒后就有";
/**
 * 只读快照的进程查个股、题材成分用的读数:共用报价(`watch/quotes`) + 这套盯盘规则的题材读数(题材面板快照)和逐日历史(`watch/theme-days…`)
 * + 数据目录里的题材名单。不取数、不算全市场。还没有今天的共用报价、或名单文件不在,返回 null。
 * 刚改过盯盘规则、后台还没按新规则算过一轮时:登记这套规则(后台和本机 API 读同一份规则,下一轮就按它算),等级先按改之前那份给、写明。
 */
export async function servedLookup(ctx: ServiceContext, cfg: WatchConfig, nowMs = Date.now()): Promise<ThemesLookup | null> {
  const root = ctx.dataRoot;
  const q = await servable<SharedQuotes>(root, "quotes", nowMs);
  if (!q) return null;
  const want = cfgKeyOf(cfg);
  const notes: string[] = [];
  let themes = await servable<WatchThemesView>(root, "themes", nowMs);
  let days = await servable<SharedThemeDays>(root, "theme-days", nowMs);
  if (themes && themes.file.cfg !== want) {
    void wantLane(root, want, cfg, nowMs).catch(() => {});
    const lane = await servable<WatchThemesView>(root, `themes-${want}`, nowMs);
    if (lane && lane.file.cfg === want) {
      themes = lane;
      const laneDays = await servable<SharedThemeDays>(root, `theme-days-${want}`, nowMs);
      days = laneDays && laneDays.file.cfg === want ? laneDays : null;
    } else notes.push(LANE_GRADES_PENDING);
  }
  if (!q.live) notes.push(RECOVERING);
  const key = `${q.stamp}|${themes?.stamp ?? ""}|${days?.stamp ?? ""}|${cfg.roles.recent_days}|${notes.join()}`;
  const at = `${root}\0${want}`;
  const hit = lookups.get(at);
  if (hit?.key === key) return hit.look;
  const t = themes?.file.view.themes?.data;
  const look = sharedLookup(root, q.file.view, t ? [...t.level1, ...t.level2] : [], days?.file.view ?? null, cfg.roles.recent_days, notes);
  // 名单文件还没读到:不留,下次请求再读(报价快照盘后、午休不变,留着就一直答不出)
  if (!look) { lookups.delete(at); return null; }
  // 一套规则只留最新的一份;几套规则的总数和题材面板一样有上限
  lookups.delete(at);
  lookups.set(at, { key, look });
  while (lookups.size > LANES_MAX + 1) lookups.delete(lookups.keys().next().value!);
  return look;
}
