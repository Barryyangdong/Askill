/**
 * 这一屏用了候补来源的说明:服务端把一屏读数取数时用到的候补(主来源没取到、改用了谁)挂在视图结果的 fallback_notes 上。
 * 这里把当前屏幕上(有组件在用的)查询结果里的说明收在一起,顶栏数据状态那里写一句「用了候补」、点开列出来;
 * 没用候补就什么都不写(取数路由表第 2 条:平时不标来源,只在用了候补时写明)。
 */
import { useCallback, useSyncExternalStore } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

/** 一份视图结果里的候补说明;没有 = [] */
export function fallbackNotesOf(data: unknown): string[] {
  const notes = (data as { fallback_notes?: unknown } | null | undefined)?.fallback_notes;
  return Array.isArray(notes) ? notes.filter((n): n is string => typeof n === "string" && n.trim() !== "") : [];
}

/** 屏幕上的查询(有观察者的)里收集到的说明,去重、按出现先后;换行连成一串(给 useSyncExternalStore 比较用) */
export function collectFallbackNotes(qc: QueryClient): string {
  const seen = new Set<string>();
  for (const q of qc.getQueryCache().getAll()) {
    if (q.getObserversCount() === 0) continue;
    for (const n of fallbackNotesOf(q.state.data)) seen.add(n);
  }
  return [...seen].join("\n");
}

export function useFallbackNotes(): string[] {
  const qc = useQueryClient();
  const subscribe = useCallback((cb: () => void) => qc.getQueryCache().subscribe(cb), [qc]);
  const snap = useCallback(() => collectFallbackNotes(qc), [qc]);
  const joined = useSyncExternalStore(subscribe, snap, snap);
  return joined ? joined.split("\n") : [];
}
