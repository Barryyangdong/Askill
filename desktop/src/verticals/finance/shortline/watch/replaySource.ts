/**
 * 回放帧数据源的适配层：给一天，拿到一个 ReplaySource（见 replay.ts）。
 *
 * 用后端每分钟落的回放帧（orchestrator/src/finance/shortline/watch_replay.ts，视图 shortline_watch_replay）：
 *   GET ?date=YYYY-MM-DD            → { date, times: ["09:25", …], rebuilt, reason }   那天有帧的时刻，画成时间轴刻度
 *   GET ?date=…&time=HH:MM          → { date, time, exact, frame, alerts, events, auction }   不晚于那一分钟的最近一帧
 * 帧在 frameViews.ts 里拼回盯盘轮询、盘中面板、题材读数三路，面板照实时的画法画；收盘后回填的帧只有精简读数，标「回填，精简」。
 * 回放到 10:30 / 14:30 之后另取那两分钟的帧，当作开仓管理的早盘、尾盘定格。
 * 那天没有帧、或没取到时退回当天存下的时点快照（只有指标带、情绪路径、验证读数、竞价强弱能回放），回放条上写明。
 * 最近一个交易日没有帧时可以让后端回填（backfill，约 1 分钟）。
 */
import { useMemo } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { callBackend } from "@/lib/backend";
import { queryKeys } from "@/lib/query/keys";
import { cleanReason } from "../api";
import type { BackfillResult, IntradayResult, ReplayDayView, WatchThemesView } from "../watchTypes";
import { clockOf, cutIntraday, minuteOf, minuteSource, parseFrameTimes, parseFrameView, snapshotSource, type ReplaySource } from "./replay";

export const REPLAY_SOURCE_KIND: "snapshots" | "minutes" = "minutes";
export const REPLAY_FRAMES_PATH = "/view/shortline_watch_replay";
const MORNING_AT = "10:30", CLOSING_AT = "14:30";

export interface ReplaySourceState {
  source: ReplaySource | null;
  /** 分钟帧没取到、或那天没有帧时的说明（这时退回时点快照） */
  error: string | null;
  /** 那天没有帧的原因（后端写的） */
  empty: string | null;
}

export function useReplaySource(date: string | null, intraday: IntradayResult | null, enabled: boolean, minute = 0, liveThemes: WatchThemesView | null = null): ReplaySourceState {
  const minutes = REPLAY_SOURCE_KIND === "minutes";
  const day = date ?? intraday?.date ?? null;
  const on = enabled && minutes && Boolean(day);
  const index = useQuery<ReplayDayView>({
    queryKey: queryKeys.market.watch("replay", day ?? "today"), enabled: on, staleTime: 60_000, retry: false,
    refetchInterval: q => q.state.data?.delayed ? 60_000 : false,
    queryFn: ({ signal }) => callBackend<ReplayDayView>(`${REPLAY_FRAMES_PATH}?date=${encodeURIComponent(day!)}`, { signal }),
  });
  const times = useMemo(() => parseFrameTimes(index.data), [index.data]);
  const limit = minuteOf(index.data?.visible_until);
  const asOf = index.data?.asOf;
  const clock = clockOf(Math.min(limit ?? Infinity, Math.floor(minute)));
  const frameQuery = (time: string, wanted: boolean) => ({
    queryKey: queryKeys.market.watch("replay", day ?? "today", time, asOf ?? ""), enabled: on && wanted && times.some(t => t <= time), staleTime: Infinity, retry: false,
    queryFn: ({ signal }: { signal: AbortSignal }) => callBackend<unknown>(`${REPLAY_FRAMES_PATH}?date=${encodeURIComponent(day!)}&time=${encodeURIComponent(time)}`, { signal }),
  });
  const frame = useQuery({ ...frameQuery(clock, true), placeholderData: keepPreviousData });
  const morning = useQuery(frameQuery(MORNING_AT, clock >= MORNING_AT));
  const closing = useQuery(frameQuery(CLOSING_AT, clock >= CLOSING_AT));
  const loaded = useMemo(() => parseFrameView(frame.data), [frame.data]);
  const frozen = useMemo(() => ({
    morning: clock >= MORNING_AT ? parseFrameView(morning.data)?.frame ?? null : null,
    closing: clock >= CLOSING_AT ? parseFrameView(closing.data)?.frame ?? null : null,
  }), [clock, morning.data, closing.data]);
  const rebuilt = index.data?.rebuilt ?? 0;
  const source = useMemo<ReplaySource | null>(() => {
    if (!enabled || (on && index.isPending)) return null;
    const visible = intraday && limit != null && asOf ? cutIntraday(intraday, limit, Date.parse(asOf)) : intraday;
    const base = minutes && day && times.length
      ? minuteSource(day, times, visible, loaded?.date === day && !frame.isPlaceholderData ? loaded : null, { rebuilt, liveThemes, frozen })
      : visible ? snapshotSource(visible) : null;
    return base && limit != null ? { ...base, visibleUntil: limit, label: "延迟 · 截至 " + clockOf(limit) } : base;
  }, [enabled, on, index.isPending, limit, asOf, minutes, day, times, intraday, loaded, frame.isPlaceholderData, rebuilt, liveThemes, frozen]);
  const empty = on && index.isSuccess && !times.length ? index.data?.reason ?? `${day} 没有留下回放帧` : null;
  return { source, empty, error: minutes && index.isError ? `分钟帧没取到（${cleanReason(index.error instanceof Error ? index.error.message : String(index.error)) || "原因不明"}），先用时点快照回放` : null };
}

/** 让后端用分钟线和涨停池首封时间回填最近一个交易日的帧（约 1 分钟）。回填完重取那天的帧清单 */
export function useReplayBackfill(day: string | null) {
  const client = useQueryClient();
  const run = useMutation({
    mutationFn: () => callBackend<BackfillResult>(REPLAY_FRAMES_PATH, { method: "POST", body: JSON.stringify({ action: "backfill", ...(day ? { date: day } : {}) }) }),
    onSuccess: () => { void client.invalidateQueries({ queryKey: queryKeys.market.watch("replay") }); },
  });
  return {
    run: () => run.mutate(), busy: run.isPending,
    note: run.isError ? `回填没成：${cleanReason(run.error instanceof Error ? run.error.message : String(run.error)) || "原因不明"}`
      : run.data ? `回填了 ${run.data.written} 帧（${run.data.themes} 个题材、${run.data.limit_ups} 只涨停股）` : null,
  };
}
