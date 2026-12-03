/**
 * 回放帧数据源的适配层：给一天，拿到一个 ReplaySource（见 replay.ts）。
 *
 * 现在（REPLAY_SOURCE_KIND = "snapshots"）：用当天存下的 6 张时点快照拼，只有 intraday 一路——
 * 指标带、情绪路径、验证读数、竞价强弱这些能回放；行情池、异动、题材、排名等原地写「这块不支持回放」。
 *
 * 后端分钟帧（orchestrator/src/finance/shortline/watch_replay.ts，视图 shortline_watch_replay）接上以后，把 REPLAY_SOURCE_KIND 改成 "minutes"：
 *   GET ?date=YYYY-MM-DD            → { date, times: ["09:25", …], reason }      那天有帧的时刻，画成时间轴刻度
 *   GET ?date=…&time=HH:MM          → { date, time, exact, frame }               不晚于那一分钟的最近一帧
 * 帧是面板读数的精简版（indices、breadth、themes、theme_limits、ranks、flow、gate、vane、dragon），和实时轮询的形状不一样，
 * 所以单算一路 "frame"：注册表里 needs 写了 "frame" 的面板回放时从 useWatchData().frame 读；只认 poll / board 的老面板仍然写「这块不支持回放」。
 * 那天没有帧、或没取到时退回时点快照。
 */
import { useMemo } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { callBackend } from "@/lib/backend";
import { queryKeys } from "@/lib/query/keys";
import type { IntradayResult } from "../watchTypes";
import { clockOf, minuteSource, parseFrameTimes, parseMinuteFrame, snapshotSource, type ReplaySource } from "./replay";

export const REPLAY_SOURCE_KIND: "snapshots" | "minutes" = "snapshots";
export const REPLAY_FRAMES_PATH = "/view/shortline_watch_replay";

export function useReplaySource(date: string | null, intraday: IntradayResult | null, enabled: boolean, minute = 0): { source: ReplaySource | null; error: string | null } {
  const minutes = REPLAY_SOURCE_KIND === "minutes";
  const day = date ?? intraday?.date ?? null;
  const on = enabled && minutes && Boolean(day);
  const index = useQuery({
    queryKey: queryKeys.market.watch("replay", day ?? "today"), enabled: on, staleTime: 60_000, retry: false,
    queryFn: ({ signal }) => callBackend<unknown>(`${REPLAY_FRAMES_PATH}?date=${encodeURIComponent(day!)}`, { signal }),
  });
  const times = useMemo(() => parseFrameTimes(index.data), [index.data]);
  const clock = clockOf(Math.floor(minute));
  const frame = useQuery({
    queryKey: queryKeys.market.watch("replay", day ?? "today", clock), enabled: on && times.length > 0, staleTime: Infinity, retry: false,
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => callBackend<unknown>(`${REPLAY_FRAMES_PATH}?date=${encodeURIComponent(day!)}&time=${encodeURIComponent(clock)}`, { signal }),
  });
  const loaded = useMemo(() => parseMinuteFrame(frame.data), [frame.data]);
  const source = useMemo<ReplaySource | null>(() => {
    if (!enabled) return null;
    if (minutes && day && times.length) return minuteSource(day, times, intraday, loaded);
    return intraday ? snapshotSource(intraday) : null;
  }, [enabled, minutes, day, times, intraday, loaded]);
  return { source, error: minutes && index.isError ? "分钟帧没取到，先用时点快照回放" : null };
}
