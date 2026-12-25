/**
 * 盘中个股分时推送:页面的个股抽屉开着时订阅 `stock_minute:<代码>`(变更推送 GET /view-stream,views.ts 的 watch),
 * 把正在看的票合在一起,每 PUSH_EVERY_MS 取一轮分时写进数据根;文件一变,推送就通知那些页面去取(读缓存,不现取)。
 *
 * - 谁来取:双进程形态(scripts/start)由后台进程取 —— 本机 API 进程只有一个常驻取数进程,
 *   一轮最多 40 只、好几个请求,在那里取会和页面请求抢。API 进程只把「正在看哪些代码」写成一个小文件
 *   (`shortline/minute-watch/<本进程编号>.json`,每 BEAT_MS 续一次),后台每 POLL_MS 看一眼、合起来取。
 *   单进程形态没有别的进程,就在本进程里取。
 * - 只在交易时段取;同一只开了几个窗口也只取一份;新开的那只不等下一轮,马上取。
 * - 最多同时盯 PUSH_MAX 只:腾讯分时一只要两次请求(价格、主力资金),盯太多会把源站和取数进程占满。
 *   超出的、迟迟没取到新的(后台没在跑、源站不通)指纹给 null,页面照常 30 秒问一次,不会因此没数。
 * - 取数按后台档排队(fetch_priority.ts),不挡页面请求;上一轮没取完就跳过这一轮。
 * - 只按代码记「有几个页面在看」;名单文件里也只有代码,没有页面在看了就删。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { backgroundInSeparateProcess, registerBackgroundService } from "../../background_services.ts";
import { withFetchPriority } from "../../fetch_priority.ts";
import { type ServiceContext } from "../../service.ts";
import { inSession } from "./settle_clock.ts";
import { stockCacheFile } from "./stock_cache.ts";
import { prepareMinutes } from "./stock_dossier.ts";
import { symbolOf } from "./theme_calc.ts";

export const PUSH_EVERY_MS = 15_000;
export const PUSH_MAX = 40;
/** API 进程多久续一次名单 */
export const BEAT_MS = 10_000;
/** 名单这么久没续 = 写它的进程不在了,不算,文件删掉 */
export const LIST_TTL_MS = 35_000;
/** 后台多久看一眼名单 */
export const POLL_MS = 2_000;
/** 盯着的这只这么久没有新的,就不当它在推了 */
export const STALE_MS = 60_000;

export interface PushDeps {
  fetch?: (ctx: ServiceContext, symbols: string[], signal: AbortSignal) => Promise<unknown>;
  clock?: () => Date;
  everyMs?: number;
  /** 是不是由别的进程取;不给按进程形态判断 */
  elsewhere?: boolean;
}

const valid = (s: string) => /^\d{6}$/.test(s) && symbolOf(s) !== null;

// ---------------------------------------------------------------- 取

/** 一个取数循环的状态:上一轮整轮的时刻、已经取过的代码 */
interface Rounds { running: boolean; fullAt: number; known: Set<string> }
const newRounds = (): Rounds => ({ running: false, fullAt: -Infinity, known: new Set() });

/** 到点了取全部,没到点只取新来的;不在交易时段、上一轮没完就什么都不做 */
async function round(ctx: ServiceContext, r: Rounds, codes: readonly string[], signal: AbortSignal, deps: PushDeps): Promise<void> {
  if (r.running) return;
  const now = (deps.clock ?? (() => new Date()))();
  if (!codes.length || !inSession(now, ctx.dataRoot)) { r.known.clear(); return; }
  const all = Date.now() - r.fullAt >= (deps.everyMs ?? PUSH_EVERY_MS);
  const list = all ? [...codes] : codes.filter((c) => !r.known.has(c));
  r.known = new Set(codes);
  if (!list.length) return;
  if (all) r.fullAt = Date.now();
  r.running = true;
  try { await withFetchPriority("background", () => (deps.fetch ?? prepareMinutes)(ctx, list, signal)); }
  catch { /* 这一轮没取到:下一轮再来,页面照常有兜底轮询 */ }
  finally { r.running = false; }
}

// ---------------------------------------------------------------- 名单文件(API 进程写、后台读)

const listDir = (ctx: ServiceContext) => path.join(ctx.dataRoot, "shortline", "minute-watch");
/** 每个进程一个编号(进程号会被系统重复使用,不用 pid:重启后撞上旧文件就分不清是谁写的) */
const SELF = crypto.randomUUID();

function writeList(ctx: ServiceContext, codes: readonly string[]): void {
  try {
    const dir = listDir(ctx), file = path.join(dir, `${SELF}.json`);
    if (!codes.length) { fs.rmSync(file, { force: true }); return; }
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ at: Date.now(), codes }), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch { /* 写不了:指纹过 STALE_MS 变 null,页面照常轮询 */ }
}

/** 各份名单里正在看的代码合在一起(最多 PUSH_MAX 只;重启前后两份会短暂并存);写它的进程已经不在的那份顺手删掉 */
export function listedMinutes(ctx: ServiceContext, now = Date.now()): string[] {
  const out = new Set<string>();
  let dir: string, names: string[];
  try { dir = listDir(ctx); names = fs.readdirSync(dir).filter((n) => n.endsWith(".json")).sort(); } catch { return []; }
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      const { at, codes } = JSON.parse(fs.readFileSync(file, "utf8")) as { at: number; codes: string[] };
      if (now - at > LIST_TTL_MS) { fs.rmSync(file, { force: true }); continue; }
      for (const c of codes) if (out.size < PUSH_MAX && valid(c)) out.add(c);
    } catch { /* 刚好被删 */ }
  }
  return [...out];
}

/** 后台那一头:看名单、取数。返回停止函数 */
export function startMinutePush(ctx: ServiceContext, deps: PushDeps & { pollMs?: number } = {}): () => void {
  const r = newRounds(), controller = new AbortController();
  const timer = setInterval(() => { void round(ctx, r, listedMinutes(ctx), controller.signal, deps); }, deps.pollMs ?? POLL_MS);
  timer.unref?.();
  return () => { clearInterval(timer); controller.abort(); };
}
registerBackgroundService("finance-minute-push", (ctx) => startMinutePush(ctx), { workerOnly: true });

// ---------------------------------------------------------------- API 进程:哪些在看

interface Pool { counts: Map<string, number>; since: Map<string, number>; changed: () => void; stop: () => void }
const pools = new Map<string, Pool>();

function openPool(ctx: ServiceContext, deps: PushDeps): Pool {
  const counts = new Map<string, number>(), since = new Map<string, number>();
  const codes = () => [...counts.keys()];
  let changed: () => void, every: number, onStop: () => void;
  if (deps.elsewhere ?? backgroundInSeparateProcess()) {
    changed = () => writeList(ctx, codes());
    every = BEAT_MS;
    onStop = changed;
  } else {
    const r = newRounds(), controller = new AbortController();
    changed = () => { void round(ctx, r, codes(), controller.signal, deps); };
    every = deps.everyMs ?? PUSH_EVERY_MS;
    onStop = () => controller.abort();
  }
  const timer = setInterval(changed, every);
  timer.unref?.();
  return { counts, since, changed, stop: () => { clearInterval(timer); onStop(); } };
}

/** 有一个页面开始看这只:记上一笔。返回这个页面不看了时调的收尾 */
export function watchMinute(ctx: ServiceContext, symbol: string, deps: PushDeps = {}): () => void {
  if (!valid(symbol)) return () => {};
  const root = ctx.dataRoot;
  let p = pools.get(root);
  if (!p) { p = openPool(ctx, deps); pools.set(root, p); }
  const pool = p;
  const n = pool.counts.get(symbol) ?? 0;
  if (!n && pool.counts.size >= PUSH_MAX) return () => {};
  pool.counts.set(symbol, n + 1);
  if (!n) { pool.since.set(symbol, Date.now()); pool.changed(); }
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const left = (pool.counts.get(symbol) ?? 1) - 1;
    if (left > 0) { pool.counts.set(symbol, left); return; }
    pool.counts.delete(symbol);
    pool.since.delete(symbol);
    if (pool.counts.size) pool.changed();
    else { pools.delete(root); pool.stop(); }
  };
}

/** 这只的分时指纹:有页面在看、在交易时段、一直有新的时是缓存那份文件的修改时间;否则 null(页面照常轮询) */
export function minuteStamp(ctx: ServiceContext, symbol: string, now = new Date()): string | null {
  const root = ctx.dataRoot;
  const since = pools.get(root)?.since.get(symbol);
  if (since === undefined || !inSession(now, root)) return null;
  let at: number | null = null;
  try { at = fs.statSync(stockCacheFile(ctx, "minute", symbol)).mtimeMs; } catch { /* 还没取到过 */ }
  if (Date.now() - Math.max(since, at ?? 0) > STALE_MS) return null;
  return at === null ? "none" : String(at);
}

/** 测试用:此刻在盯哪些 */
export function watchedMinutes(ctx: ServiceContext): string[] {
  return [...(pools.get(ctx.dataRoot)?.counts.keys() ?? [])];
}
