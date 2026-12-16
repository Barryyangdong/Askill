/**
 * 这一屏用了候补来源的说明:服务端把一屏读数取数时用到的候补(主来源没取到、改用了谁)挂在视图结果的 fallback_notes 上。
 * 这里把当前屏幕上(有组件在用的)查询结果里的说明收在一起,顶栏数据状态那里写一句「用了候补」、点开列出来;
 * 没用候补就什么都不写(取数路由表第 2 条:平时不标来源,只在用了候补时写明)。
 */
import { useCallback, useSyncExternalStore } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

/** 一份结果里的候补说明;没有 = []。视图结果读 fallback_notes;页面查询(/page)的块读各块的 via_fallback(主源没取到、换了备用来源) */
export function fallbackNotesOf(data: unknown): string[] {
  const d = data as { fallback_notes?: unknown; blocks?: unknown } | null | undefined;
  const notes = Array.isArray(d?.fallback_notes) ? d.fallback_notes.filter((n): n is string => typeof n === "string" && n.trim() !== "") : [];
  const blocks = Array.isArray(d?.blocks) ? d.blocks : [];
  for (const b of blocks as { title?: unknown; via_fallback?: { note?: unknown } }[]) {
    const note = b?.via_fallback?.note;
    if (typeof note === "string" && note.trim()) notes.push(`${typeof b.title === "string" ? b.title : "一块数据"}：主来源没取到，用的备用来源（${note.trim()}）`);
  }
  return notes;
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
