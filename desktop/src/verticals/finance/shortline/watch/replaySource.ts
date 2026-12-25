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
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { callBackend } from "@/lib/backend";
import { queryKeys } from "@/lib/query/keys";
import { cleanReason } from "../api";
import type { IntradayResult, ReplayDayView, WatchThemesView } from "../watchTypes";
import { clockOf, minuteSource, parseFrameTimes, parseFrameView, snapshotSource, type ReplaySource } from "./replay";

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
    queryFn: ({ signal }) => callBackend<ReplayDayView>(`${REPLAY_FRAMES_PATH}?date=${encodeURIComponent(day!)}`, { signal }),
  });
  const times = useMemo(() => parseFrameTimes(index.data), [index.data]);
  const clock = clockOf(Math.floor(minute));
  const frameQuery = (time: string, wanted: boolean) => ({
    queryKey: queryKeys.market.watch("replay", day ?? "today", time), enabled: on && wanted && times.some(t => t <= time), staleTime: Infinity, retry: false,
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
    return minutes && day && times.length
      ? minuteSource(day, times, intraday, loaded?.date === day && !frame.isPlaceholderData ? loaded : null, { rebuilt, liveThemes, frozen })
      : intraday ? snapshotSource(intraday) : null;
  }, [enabled, on, index.isPending, minutes, day, times, intraday, loaded, frame.isPlaceholderData, rebuilt, liveThemes, frozen]);
  const empty = on && index.isSuccess && !times.length ? index.data?.reason ?? `${day} 没有留下回放帧` : null;
  return { source, empty, error: minutes && index.isError ? `分钟帧没取到（${cleanReason(index.error instanceof Error ? index.error.message : String(index.error)) || "原因不明"}），先用时点快照回放` : null };
}
