/**
 * 一份读数的查询：原来各组件 `useEffect + useState` 自己取的那种（游资档案、对账、手记、选手明细……），
 * 换成 TanStack Query：同一会话里再打开先摆上次的；换了对象（查询键变了）不拿上一份顶着；`revision` 变了（写过手记等）重取。
 * 只在内存里，不进浏览器存储（公开内容要先摆上次看到的，由调用方给 initial）——个人和用户自己的内容（own / kb）用它；公开行情用 cachedQuery。
 */
import { useEffect, useRef } from "react";
import { useQuery, type QueryKey } from "@tanstack/react-query";
import { errorText } from "./client.ts";

export interface Read<T> { data: T | undefined; error: string; loading: boolean; retry: () => void }

export function useRead<T>(queryKey: QueryKey, fetch: (signal: AbortSignal) => Promise<T>, options: { enabled?: boolean; staleTime?: number; revision?: unknown; fallbackError?: string; initial?: { initialData: () => T | undefined; initialDataUpdatedAt: () => number | undefined } } = {}): Read<T> {
  const read = useQuery({ queryKey, queryFn: ({ signal }) => fetch(signal), ...options.initial, enabled: options.enabled ?? true, staleTime: options.staleTime ?? 30_000, retry: false });
  const { refetch } = read;
  const seen = useRef(options.revision);
  useEffect(() => {
    if (seen.current === options.revision) return;
    seen.current = options.revision;
    void refetch();
  }, [options.revision, refetch]);
  // 最近一次没取到就报没取到（和原来一样）；已经有内容时照常摆着
  const failed = read.isError && read.errorUpdatedAt >= read.dataUpdatedAt;
  const message = failed ? (read.error instanceof Error && read.error.message ? read.error.message : options.fallbackError ?? errorText(read.error)) : "";
  return { data: read.data, error: message, loading: read.isFetching, retry: () => { void refetch(); } };
}
