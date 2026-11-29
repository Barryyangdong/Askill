/** 指标带和结论行要的两份按日序列：情绪历史（近 20 日，带分位）和涨跌停趋势（近 15 日）。都走现有缓存，和其他页共用请求。 */
import { useEffect, useRef, useState } from "react";
import { readLimits } from "@/components/ReviewMarketCharts";
import { readShortlineView } from "@/shortline/useView";
import type { HistoryResult } from "@/shortline/viewTypes";

export type LimitPoint = Awaited<ReturnType<typeof readLimits>>[number];

export const HISTORY_DAYS = 20;

function useDayRead<T>(day: string | null, refreshNonce: number, read: (day: string, refresh: boolean, signal: AbortSignal) => Promise<T>) {
  const [state, setState] = useState<{ day: string; value: T | null; error: string } | null>(null);
  const seen = useRef(refreshNonce);
  useEffect(() => {
    if (!day) return;
    const refresh = seen.current !== refreshNonce;
    seen.current = refreshNonce;
    const ctl = new AbortController();
    void read(day, refresh, ctl.signal)
      .then(value => { if (!ctl.signal.aborted) setState({ day, value, error: "" }); })
      .catch(e => { if (!ctl.signal.aborted) setState({ day, value: null, error: e instanceof Error ? e.message : String(e) }); });
    return () => ctl.abort();
    // read 是模块级函数
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day, refreshNonce]);
  const current = state?.day === day ? state : null;
  return { value: current?.value ?? null, error: current?.error ?? "", done: Boolean(current) };
}

const readHistory = (day: string, refresh: boolean, signal: AbortSignal) =>
  readShortlineView<HistoryResult>("shortline_history", day, HISTORY_DAYS, refresh, signal);
const readLimitSeries = (day: string, refresh: boolean) => readLimits(day, refresh);

export function useReviewHistory(day: string | null, refreshNonce: number) {
  return useDayRead(day, refreshNonce, readHistory);
}

export function useLimitSeries(day: string | null, refreshNonce: number) {
  return useDayRead(day, refreshNonce, readLimitSeries);
}

/** 情绪历史里某项读数：当天值、前一个有数的交易日的值、后端算的分位 */
export function historyReading(h: HistoryResult | null, day: string | null, key: string) {
  if (!h || !day) return { value: null, prev: null, percentile: null };
  const rows = h.series ?? [];
  const index = rows.findIndex(r => r.date === day);
  const value = index >= 0 ? rows[index]!.values[key] ?? null : null;
  let prev: number | null = null;
  for (let i = index - 1; i >= 0 && i >= index - 3; i--) {
    const v = rows[i]!.values[key];
    if (typeof v === "number" && Number.isFinite(v)) { prev = v; break; }
  }
  const item = h.context.available ? h.context.items.find(it => it.key === key) : undefined;
  return { value, prev, percentile: item?.percentile ?? null };
}
