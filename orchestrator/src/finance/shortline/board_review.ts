import { localClock } from "../../notify.ts";
import { ServiceError, snapshotFileOf, type FetchResult, type ServiceContext } from "../../service.ts";
import { writeSnapshot, type Consistency } from "../../snapshot.ts";
import { isRecomputing } from "../review_archive.ts";
import { dayFetch, daySnapshot, noteClock } from "./day_inputs.ts";
import { pool, SCHEDULE_TZ } from "../schedule.ts";
import { handFetch, isFetching } from "../hand_fetch.ts";
import { fetchingNote, retentionFloor, tradeWindow, validDate } from "./history.ts";
import { POOL_FINAL_HM } from "./settle_clock.ts";

/** settled=false:今天这一行取全了,但取在涨停池定稿之前、定稿后还没按定稿的池子换过 —— 不算齐,不进数据仓 */
type Row = { date: string; values: Record<string, unknown> | null; complete?: boolean; settled?: false };

const recentMiss = new Map<string, number>();
const MISS_RETRY_MS = 10 * 60_000;
/** 测试用 */
export function resetBoardMetricMisses(): void { recentMiss.clear(); }

/** 测试用:换掉取数、交易日窗口和此刻 */
export interface BoardMetricDeps { fetch?: typeof dayFetch; window?: typeof tradeWindow; now?: Date }

/** 齐了 = 保留期以内的每一天都取全,而且没有「定稿前取的、还没换成定稿版」的那一行(数据仓按这个判能不能存) */
export function boardSeriesComplete(result: unknown, floor: string): boolean {
  return ((result as { series?: Row[] } | null)?.series ?? []).every((row) => (row.complete === true && row.settled !== false) || (row.date ?? "") < floor);
}

/** 那一天涨停池定稿的时刻(北京时间 17:00,settle_clock.ts) */
const poolSettledAt = (day: string) => Date.parse(`${day}T${POOL_FINAL_HM}:00+08:00`);

export async function reviewBoardMetrics(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal, deps: BoardMetricDeps = {}) {
  const fetchDay = deps.fetch ?? dayFetch, windowOf = deps.window ?? tradeWindow;
  const date = query.date ?? "";
  const now = deps.now ?? new Date();
  const clock = localClock(now, SCHEDULE_TZ);
  if (!validDate(date) || date > clock.day || (query.days && !["1", "15"].includes(query.days)))
    throw new ServiceError("bad_query", "请指定有效的复盘日和取数窗口。");
  const days = query.days === "1" ? 1 : 15;
  const { window, targetPresent, gap } = await windowOf(ctx, date, days + 2, signal);
  if (!targetPresent) return { date, series: [], gap: gap ?? "所选日期未在交易日窗口中。" };
  const sessions = window.slice(-days);
  const oldest = retentionFloor(now);
  // 手动重算(review_redo.ts):复盘日那一行必须是这次重取、取全了的,不拿原来存的那份顶 ——
  // 不然源站一时不通也会报「重算了」,存下的还是要换掉的旧数。
  const redo = isRecomputing() && query.refresh === "1";
  /** 手上没有、后台正在取的那几天 */
  const fetching = new Set<string>();
  async function loadDay(day: string, consistency: Consistency, strict = false): Promise<Row> {
    const index = window.indexOf(day);
    const args = { day, prev: window[index - 1] ?? null, earlier: window[index - 2] ?? null };
    const endpoint = "cn_review_board_metrics";
    const parse = (envelope: FetchResult["envelope"]): Row | undefined => {
      const extra = envelope.extra as Partial<Row> | undefined;
      if (extra?.date === day && extra.values && (envelope.status === "ok" || envelope.status === "partial"))
        return { date: day, values: extra.values, complete: extra.complete === true };
    };
    const snapshot = daySnapshot<FetchResult>(ctx, endpoint, args);
    const previous = snapshot && parse(snapshot.payload.envelope);
    // 取全了、而且是那天涨停池定稿以后取的,才算定下来、以后不再变。收盘后几分钟取全的那份是按没定稿的池子算的
    // (池子收盘后还会变:回封的补进来、不算的剔出去),过了定稿时刻要按定稿的池子再算一遍,不然这一格的家数、炸板率和天梯、炸板池对不上。
    const settleAt = poolSettledAt(day), today = day === clock.day;
    if (today) noteClock(POOL_FINAL_HM, clock.hm < POOL_FINAL_HM);
    const final = previous?.complete === true && (now.getTime() < settleAt || Date.parse(snapshot!.fetched_at) >= settleAt);
    const early = previous?.complete === true && !final;      // 取全了,但取在定稿之前
    // 今天这一行过了定稿时刻还是定稿前那份:照样给,但标明没按定稿的池子换过(不算齐、不进数据仓),换成了才算。
    // 往日的定稿前那份照常用(家数最多差一两只),后台顺手换;页面请求不为它去等。
    const held = (): Row => !previous ? { date: day, values: null } : early && today ? { ...previous, settled: false } : previous;
    if (consistency.mode === "cache_only" || (consistency.mode !== "fresh" && (final || (early && !today && !ctx.fetchTimeoutFloorMs))))
      return held();
    // 刚没取到的那天,10 分钟内页面请求不再去等(一天 30 秒超时 × 15 天,面板四五分钟出不来);后台补数放宽时限去取
    const missKey = `${ctx.dataRoot}\u0000${JSON.stringify(args)}`;
    if (consistency.mode !== "fresh" && !ctx.fetchTimeoutFloorMs && Date.now() - (recentMiss.get(missKey) ?? 0) < MISS_RETRY_MS)
      return held();
    // 手里那份已经取全、这次是重取(强制刷新,或者换成定稿版):这份读数没取全也会写快照(登记里的 cache_partial),
    // 源站一时不通就会把取全的那天盖成半份,之后每个含这天的 15 日窗口都凑不齐。重取的结果先不落盘,取全了才换掉旧的。
    const guard = previous?.complete === true;
    const ask = async (how: Consistency, stop?: AbortSignal): Promise<FetchResult> => {
      try {
        const got = await fetchDay(ctx, {
          endpoint, args, timeout_ms: 30_000, ...(stop ? { signal: stop } : {}),
          ...(guard ? { consistency: { mode: "fresh" as const }, transient: true } : { consistency: how }),
        });
        const complete = parse(got.envelope)?.complete;
        if (complete) recentMiss.delete(missKey); else recentMiss.set(missKey, Date.now());
        if (complete && guard) {
          const at = snapshotFileOf(ctx, { endpoint, args });
          writeSnapshot(at.root, at.key, { endpoint, symbol: "" }, got, () => true);
        }
        return got;
      } catch (error) {
        if (!stop?.aborted) recentMiss.set(missKey, Date.now());
        throw error;
      }
    };
    try {
      // 页面请求只读手上的,没有的那几天后台取;后台补数、重算和「重新取」照旧等取完
      const fetched = await handFetch(ctx, { endpoint, args, consistency, signal },
        { direct: () => ask(consistency, signal), run: () => ask({ mode: "fresh" }),
          // 今天过了定稿时刻,定稿前取的那份不能当成新的直接给(不然没有「没定稿」的标记,会当成齐的存进数据仓):去后台取定稿的
          accept: (r) => !!parse(r.envelope) && !(early && today && Date.parse(r.fetched_at) < settleAt) });
      // 先拿手上那份顶着、后台在换新的:就是原来那份,该标没定稿的照样标
      if (fetched.stale) return held();
      const current = parse(fetched.envelope);
      if (current?.complete || (current && !previous?.complete)) return current;
      if (strict && current) return current;
    } catch (error) {
      if (signal.aborted) throw error;
      if (isFetching(error)) fetching.add(day);
    }
    return strict ? { date: day, values: null } : held();
  }
  const series = await pool(sessions, 3, async day => {
    if (day < oldest) return loadDay(day, { mode: "cache_only" });
    if (day === date && query.refresh === "1") {
      const fresh = await loadDay(day, { mode: "fresh" }, redo);
      return fresh.values || redo ? fresh : loadDay(day, { mode: "cache_only" });
    }
    return loadDay(day, { mode: "prefer_cache" });
  });
  const note = [gap, fetchingNote([...fetching], "打板指标")].filter(Boolean).join(";") || null;
  const missing = series.filter(row => !row.values && row.date >= oldest && !fetching.has(row.date) && !(redo && row.date === date));
  if (sessions.length === 1 || series.some(row => row.values)) {
    const retries = await pool(missing, 2, row => loadDay(row.date, { mode: "prefer_cache" }));
    const recovered = new Map(retries.map(row => [row.date, row]));
    return { date, series: series.map(row => recovered.get(row.date) ?? row), gap: note };
  }
  return { date, series, gap: note };
}
