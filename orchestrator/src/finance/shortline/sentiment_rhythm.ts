import { localClock } from "../../notify.ts";
import { ServiceError, type FetchResult, type ServiceContext } from "../../service.ts";
import { dayFetch, daySnapshot, noteClock } from "./day_inputs.ts";
import { pool, SCHEDULE_TZ } from "../schedule.ts";
import { shortlineLimitTrend, tradeWindow, validDate } from "./history.ts";

type Evidence = { record_key?: string; field?: string; period?: string; value?: unknown; source?: string };
const markets = ["SH", "SZ", "BJ"];
const fields = ["market_up_count", "market_down_count", "market_flat_count"];

export function closingBreadth(envelope: FetchResult["envelope"], date: string) {
  const extra = envelope.extra as { date?: string; exchange_close_dates?: Record<string, string> } | undefined;
  if ((envelope.status !== "ok" && envelope.status !== "partial") || extra?.date !== date ||
      !Array.isArray(envelope.evidence)) return null;
  const evidence = envelope.evidence as Evidence[];
  let up = 0;
  let total = 0;
  for (const market of markets) {
    if (extra.exchange_close_dates?.[market] !== date) return null;
    const counts = fields.map(field => evidence.find(row => row?.record_key === "exchange|" + market &&
      row.field === field && row.period === date && row.source === "tdx")?.value);
    if (!counts.every((value): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0)) return null;
    const marketTotal = counts.reduce((sum, value) => sum + value, 0);
    if (!marketTotal) return null;
    up += counts[0]!;
    total += marketTotal;
  }
  return { up, total };
}

export function rhythmScore(breadth: {up: number; total: number} | null, limits: {up: number | null; down: number | null} | undefined) {
  if (!breadth || limits?.up == null || limits.down == null || limits.up + limits.down === 0) return null;
  return Math.round(50 * (breadth.up / breadth.total + limits.up / (limits.up + limits.down)));
}

const recentMiss = new Map<string, number>();
const MISS_RETRY_MS = 10 * 60_000;
/** 测试用 */
export function resetRhythmMisses(): void { recentMiss.clear(); }

export async function reviewSentimentRhythm(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal) {
  const date = query.date ?? "";
  const now = new Date();
  const clock = localClock(now, SCHEDULE_TZ);
  if (!validDate(date) || date > clock.day || (query.refresh !== undefined && query.refresh !== "1"))
    throw new ServiceError("bad_query", "请指定有效的复盘日期。");
  const { window, targetPresent } = await tradeWindow(ctx, date, 15, signal);
  if (!targetPresent) return { date, series: [] };

  const [breadths, limits] = await Promise.all([
    pool(window, 3, async day => {
      if (day === clock.day) noteClock("15:00", clock.hm < "15:00");
      if (day === clock.day && clock.hm < "15:00") return null;
      const endpoint = "cn_market_breadth_history";
      const args = { date: day };
      const stored = daySnapshot<FetchResult>(ctx, endpoint, args);
      const cached = stored && closingBreadth(stored.payload.envelope, day);
      const refresh = day === date && query.refresh === "1";
      if (cached && !refresh) return cached;
      // 刚没取到的那天,10 分钟内页面请求不再去等(通达信盘后包收盘后几小时才发布,每次都等 15 秒超时,面板就一直出不来);
      // 后台补数(review_prepare.ts)放宽时限去取,取到存下来后这里直接读
      const missKey = `${ctx.dataRoot}\u0000${day}`;
      if (!refresh && !ctx.fetchTimeoutFloorMs && Date.now() - (recentMiss.get(missKey) ?? 0) < MISS_RETRY_MS) return cached;
      try {
        const { envelope } = await dayFetch(ctx, {
          endpoint, args, signal, timeout_ms: 15_000, consistency: { mode: "fresh" },
        });
        const got = closingBreadth(envelope, day);
        if (got) recentMiss.delete(missKey); else recentMiss.set(missKey, Date.now());
        return got ?? cached;
      } catch (error) {
        if (signal.aborted) throw error;
        recentMiss.set(missKey, Date.now());
        return cached;
      }
    }),
    shortlineLimitTrend(ctx, query, signal, now),
  ]);
  const limitByDay = new Map(limits.series.map(row => [row.date, row]));
  return { date, series: window.map((day, index) => {
    const breadth = breadths[index] ?? null;
    return { date: day, up: breadth?.up ?? null, total: breadth?.total ?? null, score: rhythmScore(breadth, limitByDay.get(day)) };
  }) };
}
