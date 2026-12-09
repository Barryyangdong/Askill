/**
 * 盯盘 · 实时动态的轮询（TanStack Query 的 refetchInterval）：
 * - 请求永不叠加（同一查询同时只有一个请求）；成功后从目标间隔扣除请求耗时，至少等待 500ms；目标听后端 `poll_ms`；
 *   后端说还在更新（updating）时 500ms 后再问；
 * - 页面切走时停（refetchIntervalInBackground: false，后台不再取行情，异动也就不判断），切回来立刻问一次；
 * - 失败退避：连续失败间隔翻倍，上限 30 秒；成功复位。上一次的内容留着，但标出「这次没取到」。
 */
import { useCallback, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { backend } from "@/lib/backend";
import { queryKeys } from "@/lib/query/keys";
import { lastSeen } from "@/lib/query/lastSeen";
import { publicPart } from "./watchPublic";
import { cleanReason } from "./api";
import type { WatchView } from "./watchTypes";

const BASE_MS = 3000;
const MAX_BACKOFF_MS = 30_000;

export interface WatchPoll {
  data: WatchView | null;
  /** 最近一次没取到的原因(取到就清掉) */
  error: string | null;
  /** 页面切走时为 false */
  live: boolean;
  /** 收到最近一次结果的本机时刻(ms) */
  receivedAt: number | null;
  refresh: () => void;
}

/** 下一次隔多久:成功听后端;失败按连续失败次数翻倍 */
export function nextDelay(okMs: number | null, failures: number): number {
  if (failures <= 0) return okMs && okMs > 0 ? okMs : BASE_MS;
  return Math.min(BASE_MS * 2 ** failures, MAX_BACKOFF_MS);
}

/** 一条轮询的节拍记录：连续失败几次、上次请求花了多久、第一次要带 snapshot */
interface Beat { failures: number; took: number; first: boolean }
const beats = new Map<string, Beat>();
const beatOf = (hash: string) => {
  let beat = beats.get(hash);
  if (!beat) beats.set(hash, beat = { failures: 0, took: 0, first: true });
  return beat;
};

export const watchPollKey = queryKeys.market.watch("poll");
const remembered = lastSeen<WatchView>(watchPollKey, publicPart);

export function watchPollOptions(enabled = true) {
  return {
    queryKey: watchPollKey,
    enabled,
    queryFn: async ({ signal, queryKey }: { signal: AbortSignal; queryKey: readonly unknown[] }) => {
      const beat = beatOf(JSON.stringify(queryKey));
      const started = Date.now();
      try {
        const v = await backend.shortlineWatchPoll<WatchView>(signal, beat.first);
        beat.first = false;
        remembered.save(v);
        beat.failures = 0;
        beat.took = Date.now() - started;
        return v;
      } catch (e) {
        if (!signal.aborted) beat.failures += 1;
        throw new Error(cleanReason(e instanceof Error ? e.message : String(e)) || "原因不明");
      }
    },
    ...remembered.initial(),
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: true,
    refetchIntervalInBackground: false,
    refetchInterval: (query: { queryKey: readonly unknown[]; state: { data?: WatchView; status: string } }) => {
      const beat = beatOf(JSON.stringify(query.queryKey));
      if (beat.failures) return nextDelay(null, beat.failures);
      const v = query.state.data;
      if (v?.updating === true) return 500;
      return Math.max(500, nextDelay(v?.poll_ms ?? null, 0) - beat.took);
    },
  };
}

function subscribeVisibility(fn: () => void) {
  document.addEventListener("visibilitychange", fn);
  return () => document.removeEventListener("visibilitychange", fn);
}
const visibleNow = () => !document.hidden;

/** enabled = false（回看历史日）时不轮询 */
export function useWatchPoll(enabled = true): WatchPoll {
  const client = useQueryClient();
  // 每次打开盯盘，第一拍带 snapshot（后端顺手存一张时点快照）
  useState(() => { beatOf(JSON.stringify(watchPollKey)).first = true; });
  const read = useQuery(watchPollOptions(enabled));
  const live = useSyncExternalStore(subscribeVisibility, visibleNow, () => true);
  // 一拍还在取时再催什么都不做，由这一拍回来后照常排下一拍
  const refresh = useCallback(() => {
    void client.refetchQueries({ queryKey: watchPollKey, exact: true }, { cancelRefetch: false });
  }, [client]);
  return {
    data: read.data ?? null,
    error: read.isError ? read.error.message : null,
    live,
    receivedAt: read.dataUpdatedAt || null,
    refresh,
  };
}
