/**
 * 题材走势、题材成分股涨跌用的日线(不复权):一次给一批股票截到某一天的约 60 天,页面只发一个请求。
 *
 * 原来页面一只一个请求去取,一个题材最多三十来只,自己把自己的并发名额挤满;参数里带着日期,换一天又全部重取,
 * 盘中取到的当天那根还会被当成收盘价一直留着。现在按代码存在数据根(stock-cache/daybars):
 * - 一只存最近约 RECENT_DAYS 天一段,看其中哪一天都从里面切,不用再取;更早的日子单独存一份。
 * - 那天 15:05 以后取的就是定稿,不再取;当天盘中取的 LIVE_MS 内直接用,过了先回这份、后台补。
 *   盘中取的到了收盘以后不拿来顶(那根不是收盘价),算「正在取」。
 * - 请求里不等上游:没有的在后台取(behind.ts),回里写明哪几只正在取(pending)、哪几只没取到(missing)。
 * - 那天停牌(没有当天那根)回空数组,是真没有,不反复取。
 *
 * 🔴 只有按代码的公开行情。
 */
import { fetchEndpoint, ServiceError, type ServiceContext } from "../../service.ts";
import type { DayBar, ThemeBars } from "../contract/batch.ts";
import { lacksToday } from "../abnormal.ts";
import { fetchBehind } from "./behind.ts";
import { clockOf } from "./intraday.ts";
import { beijingMs, SETTLE_HM } from "./settle_clock.ts";
import { readStockCache, writeStockCache } from "./stock_cache.ts";
import { symbolOf } from "./theme_calc.ts";

/** 对照的上证指数 */
export const BENCHMARK = "sh000001";
/** 一次最多多少只(题材成分股最多看 200 只,加上证) */
export const MAX_CODES = 201;
/** 往前给多少天(日历日) */
export const SPAN_DAYS = 60;
/** 每只存最近多少天(取数层一次最多给 120 根,130 个日历日不到 100 根) */
export const RECENT_DAYS = 130;
export const LIVE_MS = 5 * 60_000;

export interface ThemeBarsDeps { fetch?: typeof fetchEndpoint; now?: () => Date }

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/** 信封 → 日线。代码、周期、复权口径或任何一根对不上,整份不要 */
export function parseDayBars(envelope: Record<string, unknown>, symbol: string): DayBar[] | null {
  const x = envelope.extra as Record<string, unknown> | undefined;
  if (envelope.status === "failed" || x?.code !== symbol || x.period !== "day" || x.adjust !== "none" || !Array.isArray(x.close_series)) return null;
  const out: DayBar[] = [];
  for (const r of x.close_series as Record<string, unknown>[]) {
    const { date, open, high, low, close } = r ?? {};
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date <= (out.at(-1)?.[0] ?? "")
      || !positive(open) || !positive(high) || !positive(low) || !positive(close)
      || low > Math.min(open, close) || high < Math.max(open, close)) return null;
    out.push([date, open, high, low, close]);
  }
  return out;
}

/** 截到 day 的那一段;最后一根不是 day(停牌、还没有)就是空的 */
export function barsUntil(bars: readonly DayBar[], day: string): DayBar[] {
  const from = addDays(day, -SPAN_DAYS);
  const rows = bars.filter(([d]) => d >= from && d <= day);
  return rows.at(-1)?.[0] === day ? rows : [];
}

/** 这一天的日线存在哪份里、取哪一段 */
function placeOf(symbol: string, day: string, today: string): { key: string; start: string; end: string } {
  const recent = addDays(today, -RECENT_DAYS), from = addDays(day, -SPAN_DAYS);
  return from >= recent ? { key: symbol, start: recent, end: today } : { key: `${symbol}-${day}`, start: from, end: day };
}

async function load(ctx: ServiceContext, symbol: string, place: ReturnType<typeof placeOf>, deps: ThemeBarsDeps, signal?: AbortSignal): Promise<void> {
  // 自己按代码存,不另留一份带日期参数的快照(那种键天天变、没有第二个人读)
  const r = await (deps.fetch ?? fetchEndpoint)(ctx, { endpoint: "tx_kline", symbol, args: { period: "day", start: place.start, end: place.end, adjust: "" },
    consistency: { mode: "fresh" }, transient: true, timeout_ms: 30_000, ...(signal ? { signal } : {}) });
  const bars = parseDayBars(r.envelope, symbol);
  if (!bars?.length) throw new Error("日线没取到");
  // 收盘后取的会一直当定稿用,缺着当天那根存下就成了「那天停牌」
  if (lacksToday(r.envelope)) throw new Error("今天这根日线还没出");
  writeStockCache(ctx, "daybars", place.key, bars, (deps.now ?? (() => new Date()))().getTime());
}

/** 能不能用:定稿 / 还新鲜 / 先顶着 / 不能用 */
function stateOf(at: number, day: string, today: string, now: number): "final" | "fresh" | "old" | "none" {
  const close = beijingMs(day, SETTLE_HM);
  if (at >= close) return "final";
  if (day !== today || now >= close) return "none";
  // 今天盘中取的;昨天或更早取的里面没有今天这根
  if (clockOf(new Date(at)).day !== today) return "none";
  return now - at < LIVE_MS ? "fresh" : "old";
}

/** 纯读现成的,缺的交给后台 */
export function themeBars(ctx: ServiceContext, day: string, symbols: readonly string[], deps: ThemeBarsDeps = {}): ThemeBars {
  const at = (deps.now ?? (() => new Date()))(), now = at.getTime(), today = clockOf(at).day;
  const out: ThemeBars = { day, bars: {}, pending: [], missing: [], fetched_at: null };
  let oldest = Infinity, final = true, stale = false;
  for (const symbol of symbols) {
    const place = placeOf(symbol, day, today);
    const hit = readStockCache<DayBar[]>(ctx, "daybars", place.key);
    const state = hit ? stateOf(hit.at, day, today, now) : "none";
    if (hit && state !== "none") { out.bars[symbol] = barsUntil(hit.value, day); oldest = Math.min(oldest, hit.at); }
    if (state === "final") continue;
    final = false;
    if (state === "fresh") continue;
    const got = fetchBehind(`daybars:${ctx.dataRoot}:${place.key}`, () => load(ctx, symbol, place, deps), now);
    if (got.pending) { stale = true; if (state === "none") out.pending.push(symbol); }
    else if (state === "none") out.missing.push(symbol);
  }
  if (Number.isFinite(oldest)) out.fetched_at = new Date(oldest).toISOString();
  return { ...out, ...(stale ? { stale: true as const } : {}), ...(final ? { archive_final: true as const } : {}) };
}

const isSymbol = (s: string) => s === BENCHMARK || (/^(?:sh|sz|bj)\d{6}$/.test(s) && symbolOf(s.slice(2)) === s);

/** 视图 theme_bars:?date=YYYY-MM-DD&codes=sh000001,sz000001,… */
export async function themeBarsView(ctx: ServiceContext, q: Record<string, string>): Promise<ThemeBars> {
  const symbols = [...new Set((q.codes ?? "").split(",").filter(Boolean))];
  if (!symbols.length || symbols.length > MAX_CODES || !symbols.every(isSymbol)) throw new ServiceError("bad_query", "请指定有效股票代码。");
  const day = q.date ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(`${day}T00:00:00Z`)) || day > clockOf(new Date()).day) throw new ServiceError("bad_query", "请指定有效的日期。");
  return themeBars(ctx, day, symbols);
}

/** 盘后预算:上证和给定的股票各备好一份(已经是那天定稿的跳过)。返回备好了几只 */
export async function prepareDayBars(ctx: ServiceContext, day: string, symbols: readonly string[], signal: AbortSignal,
  opts: ThemeBarsDeps & { going?: () => boolean; rest?: () => Promise<unknown> } = {}): Promise<number> {
  const now = opts.now ?? (() => new Date());
  let n = 0;
  for (const symbol of new Set([BENCHMARK, ...symbols])) {
    if (signal.aborted || !(opts.going ?? (() => true))()) break;
    const today = clockOf(now()).day, place = placeOf(symbol, day, today);
    const hit = readStockCache<DayBar[]>(ctx, "daybars", place.key);
    if (hit && stateOf(hit.at, day, today, now().getTime()) === "final") { n++; continue; }
    try { await load(ctx, symbol, place, opts, signal); n++; } catch { if (signal.aborted) break; }
    await opts.rest?.();
  }
  return n;
}
