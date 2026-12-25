/**
 * 盯盘 · 实时动态的轮询（TanStack Query 的 refetchInterval）：
 * - 请求永不叠加（同一查询同时只有一个请求）；成功后从目标间隔扣除请求耗时，至少等待 500ms；目标听后端 `poll_ms`；
 *   后端说还在更新（updating）时 500ms 后再问；
 * - 页面切走时停（refetchIntervalInBackground: false，后台不再取行情，异动也就不判断），切回来立刻问一次；
 * - 没取到时隔多久再问走全站那一套（lib/query/pollRules.ts）。上一次的内容留着，但标出「这次没取到」。
 */
import { useCallback, useState, useSyncExternalStore } from "react";
import { hashKey, useQuery, useQueryClient } from "@tanstack/react-query";
import { backend } from "@/lib/backend";
import { queryKeys } from "@/lib/query/keys";
import { lastSeen } from "@/lib/query/lastSeen";
import { pollEvery } from "@/lib/query/pollRules";
import { publicPart } from "./watchPublic";
import { cleanReason } from "./api";
import type { WatchView } from "./watchTypes";

const BASE_MS = 3000;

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

/** 一条轮询的节拍记录：上次请求花了多久、第一次要带 snapshot */
interface Beat { took: number; first: boolean }
const beats = new Map<string, Beat>();
const beatOf = (hash: string) => {
  let beat = beats.get(hash);
  if (!beat) beats.set(hash, beat = { took: 0, first: true });
  return beat;
};

export const watchPollKey = queryKeys.market.watch("poll");
const remembered = lastSeen<WatchView>(watchPollKey, publicPart);

export function watchPollOptions(enabled = true) {
  return {
    queryKey: watchPollKey,
    enabled,
    queryFn: async ({ signal, queryKey }: { signal: AbortSignal; queryKey: readonly unknown[] }) => {
      const beat = beatOf(hashKey(queryKey));
      const started = Date.now();
      const v = await backend.shortlineWatchPoll<WatchView>(signal, beat.first);
      beat.first = false;
      // 刚启动、后台第一份还没写出来的空读数不记：别把当天上一次看到的盖掉
      if (!v.preparing) remembered.save(v);
      beat.took = Date.now() - started;
      return v;
    },
    ...remembered.initial(),
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: true,
    refetchIntervalInBackground: false,
    refetchInterval: pollEvery<WatchView>((query) => {
      const v = query.state.data, every = v?.poll_ms || BASE_MS;
      if (query.state.status === "error") return every;
      if (v?.updating === true) return 500;
      return Math.max(500, every - beatOf(query.queryHash).took);
    }),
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
  useState(() => { beatOf(hashKey(watchPollKey)).first = true; });
  const read = useQuery(watchPollOptions(enabled));
  const live = useSyncExternalStore(subscribeVisibility, visibleNow, () => true);
  // 一拍还在取时再催什么都不做，由这一拍回来后照常排下一拍
  const refresh = useCallback(() => {
    void client.refetchQueries({ queryKey: watchPollKey, exact: true }, { cancelRefetch: false });
  }, [client]);
  return {
    data: read.data ?? null,
    error: read.isError ? cleanReason(read.error.message) || "原因不明" : null,
    live,
    receivedAt: read.dataUpdatedAt || null,
    refresh,
  };
}
