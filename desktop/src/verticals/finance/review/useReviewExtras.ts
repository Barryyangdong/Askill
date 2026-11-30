/** 指标带和结论行要的两份按日序列：情绪历史（近 20 日，带分位）和涨跌停趋势（近 15 日）。都走现有缓存，和其他页共用请求。 */
import { useEffect, useRef, useState } from "react";
import { readLimits } from "@/components/ReviewMarketCharts";
import { readShortlineView } from "@/shortline/useView";
import type { HistoryResult } from "@/shortline/viewTypes";

export type LimitPoint = Awaited<ReturnType<typeof readLimits>>[number];

export const HISTORY_DAYS = 20;
/** 先取的短窗口（后端最少 5 天）：只为「较昨日」 */
export const HISTORY_QUICK_DAYS = 5;

function useDayRead<T>(day: string | null, refreshNonce: number, read: (day: string, refresh: boolean, signal: AbortSignal) => Promise<T>, enabled = true) {
  const [state, setState] = useState<{ day: string; value: T | null; error: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const seen = useRef(refreshNonce);
  useEffect(() => {
    if (!day || !enabled) return;
    const refresh = seen.current !== refreshNonce;
    seen.current = refreshNonce;
    const ctl = new AbortController();
    void read(day, refresh, ctl.signal)
      .then(value => { if (!ctl.signal.aborted) setState({ day, value, error: "" }); })
      .catch(e => { if (!ctl.signal.aborted) setState({ day, value: null, error: e instanceof Error ? e.message : String(e) }); });
    return () => ctl.abort();
    // read 是模块级函数
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day, refreshNonce, enabled, attempt]);
  const current = state?.day === day ? state : null;
  /** 没取到时再读一遍（不带 refresh：成功的结果在缓存里，失败的不缓存） */
  const retry = () => { setState(null); setAttempt(n => n + 1); };
  return { value: current?.value ?? null, error: current?.error ?? "", done: Boolean(current), retry };
}

const readHistory = (day: string, refresh: boolean, signal: AbortSignal) =>
  readShortlineView<HistoryResult>("shortline_history", day, HISTORY_DAYS, refresh, signal);
const readHistoryQuick = (day: string, refresh: boolean, signal: AbortSignal) =>
  readShortlineView<HistoryResult>("shortline_history", day, HISTORY_QUICK_DAYS, refresh, signal);
const readLimitSeries = (day: string, refresh: boolean) => readLimits(day, refresh);

/**
 * 情绪历史分两步取：先取近 5 日（只为「较昨日」，冷缓存下也快），回来后再取近 20 日（补分位）。
 * 后端每个交易日要算一遍（约 4 次上游请求、并发 3），20 天第一次打开要一分多钟 ——
 * 以前指标带的当日值和「较昨日」都等这一份，所以长期停在骨架。两步串行，不让长的那份和短的抢上游。
 *   value     有哪份用哪份（20 日的优先）
 *   done      至少一份回来了（或都失败了）
 *   fullDone  20 日那份回来了：没有分位就是真的没有，不用再等
 */
export function useReviewHistory(day: string | null, refreshNonce: number) {
  const quick = useDayRead(day, refreshNonce, readHistoryQuick);
  const full = useDayRead(day, refreshNonce, readHistory, quick.done);
  return {
    value: full.value ?? quick.value,
    error: full.done ? full.error : quick.error,
    done: quick.done && (Boolean(quick.value) || full.done),
    fullDone: full.done,
    retry: () => { quick.retry(); full.retry(); },
  };
}

export function useLimitSeries(day: string | null, refreshNonce: number) {
  return useDayRead(day, refreshNonce, readLimitSeries);
}

export { historyReading } from "./percentile";
