/**
 * 视图变更通知（后端 `GET /api/view-stream?ids=…`，Server-Sent Events）：
 * 后台进程把盯盘读数算好、写下来的那一刻，后端推一条「这一屏变了」，页面马上去取（只推通知、不推内容，
 * 各页面只取自己要的那几块）。整个页面共用一条连接，订阅的视图变了就换一条。
 *
 * - 推得了的视图（连接建立时后端说的指纹不是 null）：页面轮询放慢成兜底（usePushed 为真时由调用方决定间隔）；
 * - 推不了、断线（浏览器 3 秒自动重连）：usePushed 为假，页面照常按原来的间隔轮询，不会因为推送断了就停更。
 * - 收到通知后随机等 0–400ms 再让页面去取：同一刻收到通知的页面错开来取，不一起涌到后端（回放、手动刷新不经过这里）。
 */
import { useSyncExternalStore } from "react";

type Listener = () => void;
const listeners = new Map<string, Set<Listener>>();
const pushed = new Map<string, boolean>();
const pushedSubs = new Set<Listener>();
let source: EventSource | null = null;
let connectedIds = "";
let scheduled = false;

/** 收到通知后最多等这么久再取 */
export const PUSH_JITTER_MS = 400;
/** 同一个视图等着的那一次：等的时候又来通知就并成一次 */
const waiting = new Map<string, ReturnType<typeof setTimeout>>();
function fire(id: string) {
  if (waiting.has(id)) return;
  waiting.set(id, setTimeout(() => {
    waiting.delete(id);
    for (const fn of listeners.get(id) ?? []) fn();
  }, Math.floor(Math.random() * PUSH_JITTER_MS)));
}

const notifyPushed = () => { for (const fn of pushedSubs) fn(); };
function setPushed(id: string, on: boolean) {
  if (pushed.get(id) === on) return;
  pushed.set(id, on);
  notifyPushed();
}

function reconnect() {
  scheduled = false;
  const ids = [...listeners.keys()].filter((id) => listeners.get(id)!.size > 0).sort();
  const key = ids.join(",");
  if (key === connectedIds && source) return;
  source?.close();
  source = null;
  connectedIds = key;
  for (const id of [...pushed.keys()]) setPushed(id, false);
  if (!ids.length || typeof EventSource === "undefined") return;
  const es = new EventSource(`/api/view-stream?ids=${encodeURIComponent(key)}`);
  source = es;
  es.addEventListener("ready", (e) => {
    try {
      const stamps = JSON.parse((e as MessageEvent<string>).data) as Record<string, string | null>;
      for (const id of ids) setPushed(id, typeof stamps[id] === "string");
    } catch { /* 坏消息当推不了 */ }
  });
  es.onmessage = (e) => {
    try {
      const { id, stamp } = JSON.parse(e.data) as { id: string; stamp: string | null };
      setPushed(id, typeof stamp === "string");
      if (typeof stamp === "string") fire(id);
    } catch { /* 跳过 */ }
  };
  // 断了：先当推不了（照常轮询），浏览器自己重连，连上后 ready 再说
  es.onerror = () => { for (const id of ids) setPushed(id, false); };
}
function schedule() {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(reconnect);
}

/** 订阅一个视图的变更：变了就调 fn。返回退订 */
export function subscribeView(id: string, fn: Listener): () => void {
  let set = listeners.get(id);
  if (!set) listeners.set(id, set = new Set());
  set.add(fn);
  schedule();
  return () => {
    set!.delete(fn);
    if (!set!.size) listeners.delete(id);
    schedule();
  };
}

function subscribePushed(fn: Listener) {
  pushedSubs.add(fn);
  return () => { pushedSubs.delete(fn); };
}

/** 这个视图此刻有没有变更推送（有就可以把轮询放慢） */
export function usePushed(id: string): boolean {
  return useSyncExternalStore(subscribePushed, () => pushed.get(id) === true, () => false);
}

/** 有推送时的兜底轮询间隔 */
export const PUSHED_FALLBACK_MS = 60_000;
