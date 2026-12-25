/**
 * 视图变更通知（后端 `GET /api/view-stream?ids=…`，Server-Sent Events）：
 * 后台进程把盯盘读数算好、写下来的那一刻，后端推一条「这一屏变了」，页面马上去取（只推通知、不推内容，
 * 各页面只取自己要的那几块）。整个页面共用一条连接，订阅的视图变了就换一条。
 *
 * - 推得了的视图（连接建立时后端说的指纹不是 null）：页面轮询放慢成兜底（usePushed 为真时由调用方决定间隔）；
 * - 推不了、断线（浏览器 3 秒自动重连）：usePushed 为假，页面照常按原来的间隔轮询，不会因为推送断了就停更。
 * - 连接被直接回绝（远程访问的口令过期、正在更新）时浏览器不会再连，也不说是什么状态：
 *   改用普通请求问同一个地址，按全站那一套规则来（query/pollRules.ts），问通了再连。
 * - 订阅变了先等 STREAM_GATHER_MS：换页、切面板时一口气退订又订上，只换一次连接；一直都在的视图不当成断过。
 * - 收到通知后随机等 0–400ms 再让页面去取：同一刻收到通知的页面错开来取，不一起涌到后端（回放、手动刷新不经过这里）。
 * - 换连接、断线重连的那一会儿收不到通知：连上后拿这时的指纹和断开前的比，中间变过就补一次。
 */
import { useSyncExternalStore } from "react";
import { deniedByServer } from "./accessGate.ts";
import { pollWhileVisible } from "./pollLoop.ts";
import { responseError } from "./query/pollRules.ts";

type Listener = () => void;
const listeners = new Map<string, Set<Listener>>();
const pushed = new Map<string, boolean>();
const pushedSubs = new Set<Listener>();
let source: EventSource | null = null;
let connectedIds = "";
let scheduled: ReturnType<typeof setTimeout> | null = null;
/** 连接被回绝以后在问的那条循环；denied = 因为没有权限停着时，当时要的那些视图 */
let probe: { stop: () => void; denied: string[] | null } | null = null;

/** 订阅变了以后等这么久再换连接 */
export const STREAM_GATHER_MS = 300;
/** 连接被回绝以后第一次多久再问 */
const PROBE_MS = 3_000;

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

/** 正在订的每个视图上一次知道的指纹 */
const known = new Map<string, string>();

const notifyPushed = () => { for (const fn of pushedSubs) fn(); };
function setPushed(id: string, on: boolean) {
  if (pushed.get(id) === on) return;
  pushed.set(id, on);
  notifyPushed();
}

const wanted = () => [...listeners.keys()].filter((id) => listeners.get(id)!.size > 0).sort();
const urlOf = (ids: readonly string[]) => `/api/view-stream?ids=${encodeURIComponent(ids.join(","))}`;
function stopProbe() { probe?.stop(); probe = null; }

function reconnect() {
  scheduled = null;
  const ids = wanted();
  if (ids.length && probe) {
    // 正在等着再问：问的时候本来就按最新的名单。只有因为没有权限停着、而当时要的有几个已经不看了，才换新名单马上再问一次
    if (probe.denied?.some((id) => !ids.includes(id))) ask(0);
    return;
  }
  stopProbe();
  if (ids.join(",") === connectedIds && source) return;
  open(ids);
}

function open(ids: string[]) {
  source?.close();
  source = null;
  connectedIds = ids.join(",");
  for (const id of [...pushed.keys()]) if (!ids.includes(id)) setPushed(id, false);
  for (const id of [...known.keys()]) if (!ids.includes(id)) known.delete(id);   // 不看了的忘掉：再打开时页面自己会取
  if (!ids.length || typeof EventSource === "undefined") return;
  const es = new EventSource(urlOf(ids));
  source = es;
  es.addEventListener("ready", (e) => {
    try {
      const stamps = JSON.parse((e as MessageEvent<string>).data) as Record<string, string | null>;
      for (const id of ids) {
        const stamp = stamps[id], before = known.get(id);
        setPushed(id, typeof stamp === "string");
        if (typeof stamp !== "string") continue;
        known.set(id, stamp);
        if (before !== undefined && before !== stamp) fire(id);
      }
    } catch { /* 坏消息当推不了 */ }
  });
  es.onmessage = (e) => {
    try {
      const { id, stamp } = JSON.parse(e.data) as { id: string; stamp: string | null };
      setPushed(id, typeof stamp === "string");
      if (typeof stamp === "string") { known.set(id, stamp); fire(id); }
    } catch { /* 跳过 */ }
  };
  // 断了：先当推不了（照常轮询）。网络断的浏览器自己重连，连上后 ready 再说；被回绝的（CLOSED）它不会再连，改由 ask 去问
  es.onerror = () => {
    for (const id of ids) setPushed(id, false);
    if (source === es && es.readyState === 2) { source = null; ask(PROBE_MS); }
  };
}

/** 连接被回绝以后：隔一会儿问同一个地址，按状态码决定再等多久；问通了就重新连 */
function ask(firstMs: number) {
  stopProbe();
  const mine: NonNullable<typeof probe> = { stop: () => {}, denied: null };
  probe = mine;
  let asked: string[] = [];
  mine.stop = pollWhileVisible(async () => {
    asked = wanted();
    // 只看回什么状态，看完就断开，不占着连接
    const leave = new AbortController();
    try {
      const res = await fetch(urlOf(asked), { headers: { Accept: "text/event-stream" }, cache: "no-store", signal: leave.signal });
      if (!res.ok) throw await responseError(res);
      if (!res.headers.get("content-type")?.includes("text/event-stream")) throw new Error("推送地址回的不是推送");
    } finally { leave.abort(); }
    if (probe === mine) { probe = null; open(wanted()); }
    return null;
  }, PROBE_MS, { firstMs, onFail: (error) => { mine.denied = deniedByServer(error) ? asked : null; } });
}

function schedule() {
  if (scheduled) return;
  scheduled = setTimeout(reconnect, STREAM_GATHER_MS);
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
