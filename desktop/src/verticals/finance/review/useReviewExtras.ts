/** 指标带和结论行要的两份按日序列：情绪历史（近 20 日，带分位）和涨跌停趋势（近 15 日）。都走查询层，和其他页共用请求。 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { limitsQuery } from "@/components/ReviewMarketCharts";
import { shortlineViewQuery } from "@/shortline/useView";
import type { HistoryResult } from "@/shortline/viewTypes";

export type LimitPoint = Awaited<ReturnType<typeof limitsQuery.read>>[number];

export const HISTORY_DAYS = 20;
/** 先取的短窗口（后端最少 5 天）：只为「较昨日」 */
export const HISTORY_QUICK_DAYS = 5;

/** 一份按日查询的读法：value / error / done（回来了或失败了），retry 只重取没取到的 */
function useDayRead<T>(options: { queryKey: readonly unknown[] }, enabled: boolean) {
  const client = useQueryClient();
  const query = useQuery({ ...(options as Parameters<typeof useQuery>[0]), enabled });
  const error = query.isError ? (query.error instanceof Error ? query.error.message : String(query.error)) : "";
  return {
    value: (query.data as T | undefined) ?? null,
    error,
    done: query.isSuccess || query.isError,
    /** 没取到时再读一遍（不带 refresh：成功的结果在缓存里，失败的不缓存） */
    retry: () => { void client.refetchQueries({ queryKey: options.queryKey, exact: true }); },
  };
}

/**
 * 情绪历史分两步取：先取近 5 日（只为「较昨日」，冷缓存下也快），回来后再取近 20 日（补分位）。
 * 后端每个交易日要算一遍（约 4 次上游请求、并发 3），20 天第一次打开要一分多钟 ——
 * 以前指标带的当日值和「较昨日」都等这一份，所以长期停在骨架。两步串行，不让长的那份和短的抢上游。
 *   value     有哪份用哪份（20 日的优先）
 *   done      至少一份回来了（或都失败了）
 *   fullDone  20 日那份回来了：没有分位就是真的没有，不用再等
 */
export function useReviewHistory(day: string | null) {
  const quick = useDayRead<HistoryResult>(shortlineViewQuery.options({ id: "shortline_history", day: day ?? "", days: HISTORY_QUICK_DAYS }), Boolean(day));
  const full = useDayRead<HistoryResult>(shortlineViewQuery.options({ id: "shortline_history", day: day ?? "", days: HISTORY_DAYS }), Boolean(day) && quick.done);
  return {
    value: full.value ?? quick.value,
    error: full.done ? full.error : quick.error,
    done: quick.done && (Boolean(quick.value) || full.done),
    fullDone: full.done,
    retry: () => { quick.retry(); full.retry(); },
  };
}

export function useLimitSeries(day: string | null) {
  return useDayRead<LimitPoint[]>(limitsQuery.options(day ?? ""), Boolean(day));
}

export { historyReading } from "./percentile";
