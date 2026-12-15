/**
 * 盘中个股分时推送:页面的个股抽屉开着时订阅 `stock_minute:<代码>`(变更推送 GET /view-stream,views.ts 的 watch),
 * 这里把正在看的票合在一起,每 PUSH_EVERY_MS 取一轮分时写进数据根;文件一变,推送就通知那些页面去取(读缓存,不现取)。
 *
 * - 只在交易时段取;同一只开了几个窗口也只取一份。
 * - 最多同时盯 PUSH_MAX 只:腾讯分时一只要两次请求(价格、主力资金),盯太多会把源站和取数进程占满。
 *   超出的那只指纹给 null,页面照常 30 秒问一次,不会因此没数。
 * - 取数按后台档排队(fetch_priority.ts),不挡页面请求;上一轮没取完就跳过这一轮。
 * - 只按代码记「有几个连接在看」。
 */
import fs from "node:fs";

import { withFetchPriority } from "../../fetch_priority.ts";
import { type ServiceContext } from "../../service.ts";
import { inSession } from "./settle_clock.ts";
import { stockCacheFile } from "./stock_cache.ts";
import { prepareMinutes } from "./stock_dossier.ts";
import { symbolOf } from "./theme_calc.ts";

export const PUSH_EVERY_MS = 15_000;
export const PUSH_MAX = 40;

export interface PushDeps {
  fetch?: (ctx: ServiceContext, symbols: string[], signal: AbortSignal) => Promise<unknown>;
  clock?: () => Date;
  everyMs?: number;
}

interface Pool { ctx: ServiceContext; counts: Map<string, number>; timer: ReturnType<typeof setInterval> | null; running: boolean; controller: AbortController; deps: PushDeps }
const pools = new Map<string, Pool>();

const valid = (s: string) => /^\d{6}$/.test(s) && symbolOf(s) !== null;

async function tick(p: Pool): Promise<void> {
  if (p.running || !p.counts.size) return;
  const now = (p.deps.clock ?? (() => new Date()))();
  if (!inSession(now, p.ctx.dataRoot)) return;
  p.running = true;
  try {
    await withFetchPriority("background", () => (p.deps.fetch ?? ((c, list, sig) => prepareMinutes(c, list, sig)))(p.ctx, [...p.counts.keys()], p.controller.signal));
  } catch { /* 这一轮没取到:下一轮再来,页面照常有兜底轮询 */ }
  finally { p.running = false; }
}

/** 有一个页面开始看这只:记上一笔;第一只开始时起定时器、马上取一轮。返回这个页面不看了时调的收尾 */
export function watchMinute(ctx: ServiceContext, symbol: string, deps: PushDeps = {}): () => void {
  if (!valid(symbol)) return () => {};
  const root = ctx.dataRoot;
  let p = pools.get(root);
  if (!p) { p = { ctx, counts: new Map(), timer: null, running: false, controller: new AbortController(), deps }; pools.set(root, p); }
  const pool = p;
  if (!pool.counts.has(symbol) && pool.counts.size >= PUSH_MAX) return () => {};
  pool.counts.set(symbol, (pool.counts.get(symbol) ?? 0) + 1);
  if (!pool.timer) {
    pool.timer = setInterval(() => { void tick(pool); }, deps.everyMs ?? PUSH_EVERY_MS);
    pool.timer.unref?.();
    void tick(pool);
  }
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const n = (pool.counts.get(symbol) ?? 1) - 1;
    if (n > 0) pool.counts.set(symbol, n); else pool.counts.delete(symbol);
    if (!pool.counts.size) {
      if (pool.timer) clearInterval(pool.timer);
      pool.controller.abort();
      pools.delete(root);
    }
  };
}

/** 这只的分时指纹:有人在看、在交易时段时是缓存那份文件的修改时间;否则 null(页面照常轮询) */
export function minuteStamp(ctx: ServiceContext, symbol: string, now = new Date()): string | null {
  const root = ctx.dataRoot;
  if (!pools.get(root)?.counts.has(symbol) || !inSession(now, root)) return null;
  try { return String(fs.statSync(stockCacheFile(ctx, "minute", symbol)).mtimeMs); } catch { return "none"; }
}

/** 测试用:此刻在盯哪些 */
export function watchedMinutes(ctx: ServiceContext): string[] {
  return [...(pools.get(ctx.dataRoot)?.counts.keys() ?? [])];
}
