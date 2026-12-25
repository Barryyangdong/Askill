/**
 * 盯盘「点开一个题材 / 一只票」要的几条走势(分时、日 K、逐分钟主力净流入)的现成存货。请求只读存货,不等上游。
 *
 * - 存哪:数据根的 `stock-cache/theme/<代码>.<哪一条>.json`(stock_cache.ts),一条一份,各自带取到的时刻;本机 API 进程和后台进程读同一份。
 *   只有按代码的公开行情。
 * - 多新算新:分时、资金 30 秒;日 K 5 分钟(盘中只有最后一根在变,不跟着分时重取);收盘定稿(15:05)后取到的一直算新(settle_clock.ts)。
 * - 过期了:先回手上的(带它取到的时刻),后台补一份新的(stale_refresh.ts)。分时、资金只先回同一天的;日 K 前几天的也先回(历史那些根不变)。
 * - 一份都没有:后台去取,请求最多等 FIRST_WAIT_MS;没等到就回「正在取」,页面隔一两秒再问。
 * - 取的办法照旧是候补链(series_chain.ts):腾讯 → 东财,连不上的源在冷却期里直接跳过。后台补取不带取消信号 —— 页面关了也让它做完:
 *   半路掐掉既杀掉常驻取数进程,又来不及把「这个源连不上」记进冷却,下一次还得从头等一遍。
 * - 没取到的那条记住原因,FAIL_RETRY_MS 内不再试、直接把原因回给页面。
 */
import { currentFetchPriority, type FetchPriority } from "../../fetch_priority.ts";
import type { ServiceContext } from "../../service.ts";
import { clockOf } from "./intraday.ts";
import { seriesChain, type SeriesBoard, type SeriesFetch, type SeriesItem, type SeriesPart } from "./series_chain.ts";
import { freshEnough } from "./settle_clock.ts";
import type { SourceId, Tried } from "./source_fallback.ts";
import { refreshInBackground, refreshing } from "./stale_refresh.ts";
import { readStockCache, writeStockCache, type Cached } from "./stock_cache.ts";

export const LINE_LIVE_MS = 30_000;
export const KLINE_LIVE_MS = 5 * 60_000;
/** 存货由后台进程按时续着时(双进程形态的本机 API),再宽限这么久还没续上才自己补,免得两边各取一遍 */
export const KEPT_GRACE_MS = 60_000;
/** 一份存货都没有时,请求最多等这么久(腾讯一次多半一秒以内,等得到就省得页面再问一次) */
export const FIRST_WAIT_MS = 500;
export const FAIL_RETRY_MS = 30_000;
/** 一次取数最多几个代码:一个代码一条线就是一次 HTTP,攒太多会把取数进程占住好几秒 */
export const GROUP_MAX = 4;
const KLINE_KEEP_MS = 10 * 86_400_000;
export const SERIES_PENDING = "正在取";

/** 要哪几条;code 是存货的名字(题材代码,或带市场前缀的股票代码),item 是各家自己的代码 */
export interface SeriesWant { code: string; item: SeriesItem; parts: readonly SeriesPart[] }
interface SavedPiece { board: SeriesBoard; source: SourceId; fetched_at: string; tried: Tried[] }
export interface SeriesStock {
  got: Partial<Record<SeriesPart, SavedPiece>>;
  tried: Record<SeriesPart, Tried[]>;
  /** 没有的那几条:为什么(还没取到过就是「正在取」) */
  why: Partial<Record<SeriesPart, string>>;
  /** 有一条正在后台取(第一次取,或手上的过期了):页面隔一两秒再问 */
  updating: boolean;
}
export interface SeriesReadOpts {
  fetch: SeriesFetch; now: Date;
  /** 存货由别的进程按时续着 */
  kept?: boolean;
  signal?: AbortSignal;
}

const FAILURES_MAX = 2000;
const failures = new Map<string, { at: number; why: string; tried: Tried[] }>();
const keyOf = (root: string, code: string, part: SeriesPart) => `${root}\u0000${code}.${part}`;
function noteFailure(key: string, f: { at: number; why: string; tried: Tried[] }): void {
  failures.delete(key);
  failures.set(key, f);
  if (failures.size > FAILURES_MAX) failures.delete(failures.keys().next().value!);
}

/** 存着的那一条(不管新旧);没有返回 null */
export function savedSeries(ctx: Pick<ServiceContext, "dataRoot">, code: string, part: SeriesPart): Cached<SavedPiece> | null {
  const hit = readStockCache<SavedPiece>(ctx, "theme", `${code}.${part}`);
  return hit?.value?.board?.[part] ? hit : null;
}

const isFresh = (at: number, part: SeriesPart, now: Date, root: string, graceMs: number) => freshEnough(at, now, (part === "kline" ? KLINE_LIVE_MS : LINE_LIVE_MS) + graceMs, root);
/** 过期了还能不能先顶上 */
const usable = (at: number, part: SeriesPart, now: Date, root: string) => freshEnough(at, now, LINE_LIVE_MS, root)
  || (part === "kline" ? now.getTime() - at < KLINE_KEEP_MS : clockOf(new Date(at)).day === clockOf(now).day);

/** 这几条里哪些该去取了:没有或过期,且不是刚失败过 */
function due(ctx: ServiceContext, w: SeriesWant, now: Date, graceMs: number, failRetryMs: number): SeriesPart[] {
  const root = ctx.dataRoot, nowMs = now.getTime();
  return w.parts.filter((p) => {
    const hit = savedSeries(ctx, w.code, p);
    if (hit && isFresh(hit.at, p, now, root, graceMs)) return false;
    const f = failures.get(keyOf(root, w.code, p));
    return !f || nowMs - f.at >= failRetryMs || nowMs < f.at;
  });
}

async function fetchGroup(ctx: ServiceContext, list: readonly SeriesWant[], fetch: SeriesFetch, nowMs: number, priority: FetchPriority): Promise<void> {
  const root = ctx.dataRoot;
  // 要的几条一样的放一起问(候补链按这一批各自缺什么再分)
  const groups = new Map<string, SeriesWant[]>();
  for (const w of list) groups.set(w.parts.join(), [...(groups.get(w.parts.join()) ?? []), w]);
  for (const g of groups.values()) {
    const parts = g[0]!.parts;
    const res = await seriesChain(ctx, g.map((w) => w.item), parts, fetch, new AbortController().signal, nowMs,
      { count: 120, consistency: { mode: "prefer_cache", max_age_ms: LINE_LIVE_MS }, priority });
    g.forEach((w, i) => {
      const o = res[i]!;
      for (const p of parts) {
        const key = keyOf(root, w.code, p), got = o.got[p];
        if (!got) { noteFailure(key, { at: nowMs, why: o.why[p] ?? "没取到", tried: o.tried[p] }); continue; }
        const at = got.fetched_at ? Date.parse(got.fetched_at) : nowMs;
        const when = Number.isFinite(at) ? at : nowMs;
        try {
          writeStockCache(ctx, "theme", `${w.code}.${p}`, { board: { code: got.board.code, errors: {}, [p]: got.board[p] }, source: got.source, fetched_at: new Date(when).toISOString(), tried: o.tried[p] } satisfies SavedPiece, when);
          failures.delete(key);
        } catch { noteFailure(key, { at: nowMs, why: "取到了,但存不进数据目录", tried: o.tried[p] }); }
      }
    });
  }
}

/** 把该取的分批交给后台取;返回「代码 → 那次取数的键」(刚补过、这次不补的不在里面) */
function kick(ctx: ServiceContext, wants: readonly SeriesWant[], fetch: SeriesFetch, nowMs: number, priority: FetchPriority): Map<string, string> {
  const root = ctx.dataRoot, out = new Map<string, string>();
  for (let i = 0; i < wants.length; i += GROUP_MAX) {
    const mine: SeriesWant[] = [];
    let run: Promise<void> | null = null;
    for (const w of wants.slice(i, i + GROUP_MAX)) {
      const key = `series|${root}|${w.code}|${w.parts.join()}`;
      if (refreshing(key)) { out.set(w.code, key); continue; }
      // 这一批共用一次取数:等这一圈登记完再真正开始(refreshInBackground 下一个微任务才跑)
      if (!refreshInBackground(key, () => (run ??= fetchGroup(ctx, mine, fetch, nowMs, priority)), nowMs)) continue;
      mine.push(w);
      out.set(w.code, key);
    }
  }
  return out;
}

/**
 * 后台按时续存货(后台进程每一轮调,theme_detail_warm.ts):只取过期的那几条,取完才返回。
 * `failRetryMs`:没取到的隔多久再试(盘后不用试得那么勤)
 */
export async function refreshSeries(ctx: ServiceContext, wants: readonly SeriesWant[], opts: { fetch: SeriesFetch; now: Date; failRetryMs?: number }): Promise<void> {
  const todo = wants.map((w) => ({ ...w, parts: due(ctx, w, opts.now, 0, opts.failRetryMs ?? FAIL_RETRY_MS) })).filter((w) => w.parts.length);
  await Promise.all([...kick(ctx, todo, opts.fetch, opts.now.getTime(), currentFetchPriority()).values()].map(refreshing));
}

/** 页面请求:读存货,过期的后台补;一份都没有的最多等 FIRST_WAIT_MS */
export async function readSeries(ctx: ServiceContext, wants: readonly SeriesWant[], opts: SeriesReadOpts): Promise<Map<string, SeriesStock>> {
  const root = ctx.dataRoot, { now } = opts, nowMs = now.getTime();
  const have = (w: SeriesWant, p: SeriesPart) => { const hit = savedSeries(ctx, w.code, p); return hit && usable(hit.at, p, now, root) ? hit : null; };
  const never = (w: SeriesWant, p: SeriesPart) => !have(w, p) && !failures.has(keyOf(root, w.code, p));
  const todo = wants.map((w) => ({ ...w, parts: due(ctx, w, now, opts.kept ? KEPT_GRACE_MS : 0, FAIL_RETRY_MS) })).filter((w) => w.parts.length);
  // 用户点开、正看着的:插队(fetch_priority.ts)
  const flying = kick(ctx, todo, opts.fetch, nowMs, "interactive");
  const first = todo.filter((w) => w.parts.some((p) => never(w, p))).flatMap((w) => refreshing(flying.get(w.code) ?? "") ?? []);
  if (first.length) await atMost(Promise.all(first), FIRST_WAIT_MS, opts.signal);
  return new Map(wants.map((w) => {
    const out: SeriesStock = { got: {}, tried: { minute: [], kline: [], fund: [] }, why: {}, updating: refreshing(flying.get(w.code) ?? "") !== undefined };
    for (const p of w.parts) {
      const hit = have(w, p), f = failures.get(keyOf(root, w.code, p));
      if (hit) { out.got[p] = hit.value; out.tried[p] = hit.value.tried; }
      else if (f) { out.why[p] = f.why; out.tried[p] = f.tried; }
      else { out.why[p] = SERIES_PENDING; out.updating = true; }
    }
    return [w.code, out];
  }));
}

/** 等 p,最多 ms 毫秒;请求取消了也不再等 */
function atMost(p: Promise<unknown>, ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); signal?.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
    if (signal?.aborted) done();
    void p.then(done, done);
  });
}

/** 测试用 */
export function resetSeries(): void { failures.clear(); }
