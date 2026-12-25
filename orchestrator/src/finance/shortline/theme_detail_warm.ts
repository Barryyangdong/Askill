/**
 * 题材走势常备:后台进程(盯盘读数常备 watch_warm.ts 每一轮叫一次)替本机 API 进程把题材的分时、日 K 续着(theme_series.ts 的存货),
 * 页面点开题材直接读,不等上游。
 *
 * - 续哪些:涨停最多的 TOP_MAX 个二级题材(图表没选题材时默认看第一名,题材全览也是这几个),加上最近有人看过走势的。
 *   看过哪些由 API 进程记进共用快照 `watch/theme-wants`:只有题材代码和时刻。
 * - 取多少:本机每分钟聚合的分时够用后(开盘约半小时)不再取板块分时,只剩每 5 分钟一次的日 K;过期的才取,没过期这一轮什么都不做。
 * - 收盘定稿后补取一次,之后一直算新,夜里、周末不再取。取数按后台档排队,不挡页面。
 * - 没有后台进程的单进程形态没有这一层:页面点开时读存货,过期的自己补。
 */
import { withFetchPriority } from "../../fetch_priority.ts";
import { fetchEndpoint, type ServiceContext } from "../../service.ts";
import { snapshots } from "../../snapshots.ts";
import { inSession } from "./settle_clock.ts";
import type { SeriesFetch } from "./series_chain.ts";
import { FAIL_RETRY_MS, refreshSeries } from "./theme_series.ts";
import { chartSeriesWants, type WatchThemesView } from "./watch_themes.ts";

export const TOP_MAX = 8;
export const WANTS_MAX = 16;
/** 最近这么久有人看过才替它续 */
export const WANT_TTL_MS = 5 * 60_000;
/** 同一个题材,隔这么久才去续一次登记 */
export const WANT_TOUCH_MS = 60_000;
/** 盘后没取到的隔这么久再试 */
const IDLE_RETRY_MS = 10 * 60_000;
const WANTS = "watch/theme-wants";

type Book = Record<string, number>;
const live = (book: Book, now: number): [string, number][] =>
  Object.entries(book).filter(([, at]) => now - at < WANT_TTL_MS && at - now < 60_000).sort((a, b) => b[1] - a[1]);
async function readWants(root: string): Promise<Book> {
  try {
    const raw = JSON.parse((await snapshots(root).read(WANTS))?.body ?? "{}") as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw as Book).filter(([k, v]) => /^[0-9A-Za-z]{4,12}$/.test(k) && typeof v === "number"));
  } catch { return {}; }
}

const mine = new Map<string, Book>();
/**
 * API 进程:登记「页面在看这几个题材的走势」。本进程登记过的都带上再写;重启前后两个进程同时写可能互相盖掉对方新加的,
 * 下一分钟各自再续上(没登记上的那会儿,存货超过宽限时间 API 进程自己补)。
 */
export function wantThemeCharts(root: string, codes: readonly string[], now = Date.now()): Promise<void> {
  const book = mine.get(root) ?? {};
  if (codes.every((c) => now - (book[c] ?? -Infinity) < WANT_TOUCH_MS)) return Promise.resolve();
  const next: Book = { ...Object.fromEntries(live(book, now)), ...Object.fromEntries(codes.map((c) => [c, now])) };
  mine.set(root, next);
  return (async () => {
    const merged = { ...(await readWants(root)) };
    for (const [c, at] of Object.entries(mine.get(root) ?? next)) merged[c] = Math.max(at, merged[c] ?? 0);
    await snapshots(root).publish(WANTS, JSON.stringify(Object.fromEntries(live(merged, now).slice(0, WANTS_MAX * 4))));
  })().catch(() => undefined);
}

/** 涨停最多的几个二级题材(和页面默认看哪个的排法一样) */
export function topThemes(view: WatchThemesView, max = TOP_MAX): string[] {
  const rows = view.themes?.data?.level2;
  return Array.isArray(rows) ? rows.filter((t) => t.limit_up > 0).sort((a, b) => b.limit_up - a.limit_up || (b.pct ?? -99) - (a.pct ?? -99)).slice(0, max).map((t) => t.code) : [];
}

/** 后台进程:续一轮,续完才返回(调用方不用等) */
export async function warmThemeCharts(ctx: ServiceContext, view: WatchThemesView, deps: { fetch?: SeriesFetch; now?: Date } = {}): Promise<void> {
  const root = ctx.dataRoot, now = deps.now ?? new Date();
  const wanted = live(await readWants(root), now.getTime()).slice(0, WANTS_MAX).map(([c]) => c);
  const codes = [...new Set([...topThemes(view), ...wanted])];
  if (!codes.length) return;
  await withFetchPriority("background", () => refreshSeries(ctx, chartSeriesWants(ctx, codes),
    { fetch: deps.fetch ?? fetchEndpoint, now, failRetryMs: inSession(now, root) ? FAIL_RETRY_MS : IDLE_RETRY_MS }));
}

/** 测试用 */
export function resetThemeWants(): void { mine.clear(); }
