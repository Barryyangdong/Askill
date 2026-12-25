/**
 * 最近访问：个股、题材、游资、页面。命令面板把它们排在最前面。只存本机浏览器，最多 24 条。
 */
import { useSyncExternalStore } from "react";

import { currentCode } from "./marketSymbol.ts";
import { storageGet, storageSet } from "./storage.ts";

export type RecentKind = "stock" | "theme" | "person" | "page";
export interface RecentItem { kind: RecentKind; id: string; label: string; sub?: string; at: number }

const KEY = "askill-recent";
const MAX = 24;
const listeners = new Set<() => void>();

/** 记着的北交所老代码换成现在的；新老代码各看过一次的只留最近那条 */
export function latestCodes(list: RecentItem[]): RecentItem[] {
  const seen = new Set<string>();
  return list.flatMap((x) => {
    if (x.kind !== "stock") return [x];
    const id = currentCode(x.id);
    if (seen.has(id)) return [];
    seen.add(id);
    return [id === x.id ? x : { ...x, id, label: x.label === x.id ? id : x.label, ...(x.sub === x.id ? { sub: id } : {}) }];
  });
}

function read(): RecentItem[] {
  try {
    const raw = JSON.parse(storageGet(KEY) ?? "[]");
    return Array.isArray(raw) ? latestCodes(raw.filter((x): x is RecentItem => !!x && typeof x.id === "string" && typeof x.label === "string" && typeof x.kind === "string")) : [];
  } catch { return []; }
}

let items: RecentItem[] = typeof window === "undefined" ? [] : read();

/** 加一条：同一个对象挪到最前 */
export function addRecent(list: RecentItem[], item: Omit<RecentItem, "at">, now = Date.now()): RecentItem[] {
  return [{ ...item, at: now }, ...list.filter((x) => !(x.kind === item.kind && x.id === item.id))].slice(0, MAX);
}

/** 当前这一份（不订阅）：搜索给最近看过的股票排先后用 */
export const loadRecents = (): RecentItem[] => items;

export function pushRecent(item: Omit<RecentItem, "at">): void {
  items = addRecent(items, item);
  storageSet(KEY, JSON.stringify(items));
  listeners.forEach((l) => l());
}

export function useRecents(): RecentItem[] {
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => items, () => items);
}
