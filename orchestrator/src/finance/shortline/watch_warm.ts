/**
 * 盯盘读数常备:后台进程不等页面来问,按交易时段的节奏自己取数、算好,把全市场那几块读数写成文件;
 * 本机 API 进程收到页面请求时直接回文件里的结果,不现取、不现算 —— 打开盯盘就有数,开着几个页面都只算一份。
 *
 * - 写什么:盘中面板(shortline_watch_board)和题材面板(shortline_watch_themes,全部分块)的完整读数,
 *   在数据目录 `shortline/watch-views/{board,themes}.json`。
 * - 多久一轮:集合竞价、连续竞价、尾盘 5 秒(各块按自己的间隔取数,见 watch_board.ts 文件头,这里只是把算好的写出去);
 *   午休 30 秒;开盘前、收盘后 1 分钟;休市日 10 分钟。读数没变就不重写文件。
 * - 重启:文件留在磁盘上,API 进程照常先回上一次的结果(每块带着取到的时刻),后台几秒内补上新的。
 * - 只在独立的后台进程里跑(workerOnly),且只跑一份(内核锁 watch-warm.owner);本机 API 进程看到 warmElsewhere 为真,就只读文件。
 *   单进程形态(直接跑 api.ts、测试)不起常备,照旧由页面请求带动取数。
 *
 * 用户自己改过盯盘规则(等级、风向标阈值等)时,题材读数和常备的那份口径不同,那个用户的请求退回现算(见 servedThemes)。
 */
import crypto from "node:crypto";
import fs from "node:fs";

import { registerBackgroundService } from "../../background_services.ts";
import { tryAcquireOwnership } from "../../process_ownership.ts";
import type { ServiceContext } from "../../service.ts";
import { clockOf } from "./intraday.ts";
import { tickMarket } from "./market_scan.ts";
import { markLocalWarm, warmElsewhere, warmIsLocal, warmOwnerFile, warmViewFile, writePrivateJson } from "./monitor_state.ts";
import { phaseOf, type Phase } from "./watch.ts";
import { shortlineWatchBoard, type WatchBoardView } from "./watch_board.ts";
import { watchConfig, type WatchConfig } from "./watch_config.ts";
import { shortlineWatchThemes, THEMES_LIMIT, THEMES_PARTS, type ThemesOpts, type ThemesPart, type WatchThemesView } from "./watch_themes.ts";

export interface WarmFile<T> {
  /** 写下的时刻(毫秒) */
  at: number;
  /** 算这份读数用的盯盘规则(口径不同的用户不能直接用) */
  cfg: string;
  view: T;
}

const SESSION: ReadonlySet<Phase> = new Set(["auction", "morning", "afternoon", "closing_auction"]);
export const WARM_SESSION_MS = 5_000;
export const WARM_LUNCH_MS = 30_000;
export const WARM_IDLE_MS = 60_000;
export const WARM_CLOSED_DAY_MS = 10 * 60_000;
/** 文件里的读数超过这么久没更新(后台进程停了),页面请求退回现算 */
export const WARM_MAX_AGE_MS = 15 * 60_000;
/** 还有块在「正在取」(刚重启、刚换日):隔这么久再看一眼,不等满一个节拍 */
export const WARM_PENDING_MS = 2_000;

export function warmDelay(phase: Phase, tradingDay: boolean | null): number {
  if (tradingDay === false || phase === "weekend") return WARM_CLOSED_DAY_MS;
  if (SESSION.has(phase)) return WARM_SESSION_MS;
  if (phase === "lunch") return WARM_LUNCH_MS;
  return WARM_IDLE_MS;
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
 */
export function carryOver<V extends object>(view: V, prev: WarmFile<unknown> | null, cfg: string, now: number): V {
  if (!prev || prev.cfg !== cfg || now - prev.at > WARM_MAX_AGE_MS) return view;
  const old = prev.view as Record<string, unknown> | null;
  if (!old || (old as { date?: unknown }).date !== (view as { date?: unknown }).date) return view;
  let out: Record<string, unknown> | null = null;
  for (const [k, v] of Object.entries(view)) {
    const was = old[k];
    if (isBlock(v) && pendingBlock(v) && isBlock(was) && was.data !== null && was.data !== undefined) { out ??= { ...view } as Record<string, unknown>; out[k] = was; }
  }
  return (out ?? view) as V;
}

const written = new Map<string, string>();
/** 读数没变(除了「算的时刻」)就不重写:API 进程不用重读,推送也不发 */
function writeIfChanged(file: string, cfg: string, fresh: { clock?: string }): boolean {
  const view = carryOver(fresh, readWarm(file), cfg, Date.now());
  const { clock: _clock, ...rest } = view;
  const sig = crypto.createHash("sha1").update(cfg).update(JSON.stringify(rest)).digest("hex");
  if (written.get(file) === sig) return false;
  writePrivateJson(file, { at: Date.now(), cfg, view } satisfies WarmFile<unknown>);
  written.set(file, sig);
  return true;
}

export interface WarmDeps {
  board?: (ctx: ServiceContext, signal: AbortSignal) => Promise<WatchBoardView>;
  themes?: (ctx: ServiceContext, signal: AbortSignal) => Promise<WatchThemesView>;
  tick?: (ctx: ServiceContext, signal: AbortSignal) => Promise<void>;
  clock?: () => Date;
}

/** 推一轮:取数(各块到点才真去取)、算好、写文件。返回下一轮隔多久 */
export async function warmOnce(ctx: ServiceContext, signal: AbortSignal, deps: WarmDeps = {}): Promise<number> {
  const root = ctx.dataRoot;
  // 这一轮只读一次盯盘规则:算题材和写文件用同一份
  const wcfg = await watchConfig(ctx);
  const board = await (deps.board ?? ((c, s) => shortlineWatchBoard(c, true, s)))(ctx, signal);
  const phase = phaseOf((deps.clock ?? (() => new Date()))());
  const trading = board.trading_day;
  // 全市场扫描(综合排名、题材读数都靠它):盘中 30 秒一轮,自己会去重
  if (trading !== false && SESSION.has(phase)) await (deps.tick ?? tickMarket)(ctx, signal).catch(() => {});
  // 二级题材全给(themes_limit 0),页面要前 300 个时在读的时候裁(servedThemes)
  const themes = await (deps.themes ?? ((c, s) => shortlineWatchThemes(c, true, { themes_limit: 0 }, s, { cfg: wcfg })))(ctx, signal);
  const cfg = cfgKeyOf(wcfg);
  writeIfChanged(warmViewFile(root, "board"), cfg, board);
  writeIfChanged(warmViewFile(root, "themes"), cfg, themes);
  const pending = hasPending(board) || hasPending(themes);
  const delay = warmDelay(phase, trading);
  // 连着「正在取」最多快看一分钟(题材名单这种要一两分钟才建好的,之后照常节拍,不一直空转算)
  const streak = pending ? (pendingStreak.get(root) ?? 0) + 1 : 0;
  pendingStreak.set(root, streak);
  return pending && streak <= WARM_PENDING_TRIES ? Math.min(delay, WARM_PENDING_MS) : delay;
}
const pendingStreak = new Map<string, number>();
const WARM_PENDING_TRIES = 30;

registerBackgroundService("finance-watch-warm", (ctx) => {
  const root = ctx.dataRoot;
  let closed = false, release: (() => void) | null = null, timer: ReturnType<typeof setTimeout> | undefined, told = false;
  const controller = new AbortController();
  const loop = async () => {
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
  return () => { closed = true; controller.abort(); clearTimeout(timer); markLocalWarm(root, false); release?.(); };
}, { workerOnly: true });

// ---------------------------------------------------------------- 读(本机 API 进程)

/**
 * 给变更通知(GET /view-stream)用的指纹:常备在跑(别的进程或本进程)时是文件的修改时间和大小,
 * 不在跑就是 null(没人写这个文件,页面照常轮询)。
 */
export function warmStamp(ctx: ServiceContext, name: "board" | "themes"): string | null {
  const root = ctx.dataRoot;
  if (!warmIsLocal(root) && !warmElsewhere(root)) return null;
  try { const st = fs.statSync(warmViewFile(root, name)); return `${st.mtimeMs}:${st.size}`; } catch { return null; }
}

const readCache = new Map<string, { stamp: string; value: WarmFile<unknown> | null }>();
export function readWarm<T>(file: string): WarmFile<T> | null {
  let stamp: string;
  try { const st = fs.statSync(file); stamp = `${st.mtimeMs}:${st.size}`; } catch { return null; }
  const hit = readCache.get(file);
  if (hit && hit.stamp === stamp) return hit.value as WarmFile<T> | null;
  let value: WarmFile<T> | null = null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as WarmFile<T>;
    if (raw && typeof raw.at === "number" && typeof raw.cfg === "string" && raw.view && typeof raw.view === "object") value = raw;
  } catch { value = null; }
  readCache.set(file, { stamp, value });
  return value;
}

/** 还能直接回给页面:同一天算的,且没停更太久(后台进程停了就退回现算) */
function usable(f: WarmFile<{ date?: string }> | null, nowMs: number): boolean {
  if (!f) return false;
  const age = nowMs - f.at;
  return age >= -60_000 && age < WARM_MAX_AGE_MS && f.view.date === clockOf(new Date(nowMs)).day;
}

/** 盘中面板:常备在别的进程里、文件可用,就回文件 */
export function servedBoard(ctx: ServiceContext, nowMs = Date.now()): WatchBoardView | null {
  const root = ctx.dataRoot;
  if (!warmElsewhere(root, nowMs)) return null;
  const f = readWarm<WatchBoardView>(warmViewFile(root, "board"));
  return f && usable(f, nowMs) ? f.view : null;
}

const sliced = new WeakMap<object, Map<string, WatchThemesView>>();
/**
 * 题材面板:只回要的那几块(和现算一样,没要的块是 null),二级题材按要的条数裁(默认最热的 300 个,0 = 全部)。
 * 指定了别的数据源,或用户改过盯盘规则(`cfg` 是调用方这次取到的规则),就退回现算。
 */
export function servedThemes(ctx: ServiceContext, opts: ThemesOpts, cfg: WatchConfig, nowMs = Date.now()): WatchThemesView | null {
  const root = ctx.dataRoot;
  if (!warmElsewhere(root, nowMs)) return null;
  if (opts.flow_source !== undefined && opts.flow_source !== "auto") return null;
  const f = readWarm<WatchThemesView>(warmViewFile(root, "themes"));
  if (!f || !usable(f, nowMs) || f.cfg !== cfgKeyOf(cfg)) return null;
  const want: ThemesPart[] = opts.parts?.length ? [...new Set(opts.parts)].sort() : [...THEMES_PARTS];
  const limit = opts.themes_limit ?? THEMES_LIMIT;
  const key = `${want.join(",")}|${limit}`;
  let byKey = sliced.get(f.view);
  if (!byKey) { byKey = new Map(); sliced.set(f.view, byKey); }
  let out = byKey.get(key);
  if (!out) {
    const keep = new Set<ThemesPart>(want);
    out = { ...f.view };
    for (const part of THEMES_PARTS) if (!keep.has(part)) out[part] = null;
    const t = out.themes?.data;
    if (out.themes && t && Array.isArray(t.level2) && limit > 0 && t.level2.length > limit) out.themes = { ...out.themes, data: { ...t, level2: t.level2.slice(0, limit), truncated: true } };
    byKey.set(key, out);
  }
  return out;
}
