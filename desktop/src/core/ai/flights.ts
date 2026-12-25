/**
 * 等回答的那一轮跟着对话走，不跟着界面走。
 *
 * 一轮回答要等几十秒到几分钟，用户不会一直盯着：换一页、关上侧栏、整块界面卸掉都不该打断它 ——
 * 打断了回答拿不到，后端已经算过的那部分也白算。所以请求挂在这里（模块级），不挂在组件上：
 * - 有界面正显示这份对话（`watchFlight`）：结果交给它，由它改自己的消息列表并落盘；
 * - 没有：结果交给发起时给的 `keep`，接到这份对话存着的记录后面，等用户回来看。
 * 结束了还没被看过的记在「到了的」里，外壳据此提醒「回答好了」；真的显示给用户看了，由外壳 `markSeen`。
 *
 * 🔴 同一份对话同一时刻只等一轮（`startFlight` 同步判断）：连点两次不会发两遍，也不会互相顶掉。
 * 🔴 只有用户自己点「停止」、清空对话才中止请求（`stopFlight`）。整页刷新、关掉标签页时浏览器会断开请求，这里管不了。
 */
import { useSyncExternalStore } from "react";
import type { AiAction, AiReply } from "./useAiChat";

/** 正在等的一轮 */
export interface Flight {
  /** 哪份对话 */
  key: string;
  /** 这份对话在界面上叫什么（提醒「某某的回答好了」时用） */
  title: string;
  question: string;
  /** 后端报上来的进度一句话；还没有是 null */
  progress: string | null;
  startedAt: number;
}

/** 一轮怎么结束的 */
export type FlightEnd =
  | { type: "reply"; question: string; reply: string; actions?: AiAction[] }
  | { type: "failed"; question: string; error: string }
  | { type: "stopped"; question: string };

/** 结束了、还没被看过的一轮 */
export interface Landed { key: string; title: string; question: string; at: number; ok: boolean; error?: string }

export interface FlightBoard { flying: readonly Flight[]; landed: readonly Landed[] }

interface Entry { flight: Flight; controller: AbortController }

const flying = new Map<string, Entry>();
const landed = new Map<string, Landed>();
const watching = new Map<string, Set<(end: FlightEnd) => void>>();
const listeners = new Set<() => void>();
const EMPTY: FlightBoard = { flying: [], landed: [] };
let board: FlightBoard = EMPTY;

function emit(): void {
  board = { flying: [...flying.values()].map((e) => e.flight), landed: [...landed.values()] };
  for (const fn of [...listeners]) fn();
}

export function subscribeFlights(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** 这份对话正在等的那一轮 */
export const flightOf = (key: string): Flight | undefined => flying.get(key)?.flight;
/** 这份对话结束了还没被看过的那一轮 */
export const landedOf = (key: string): Landed | undefined => landed.get(key);
export const flightBoard = (): FlightBoard => board;

/** 界面正显示这份对话：这一轮结束时把结果交给它。返回取消登记的函数 */
export function watchFlight(key: string, onEnd: (end: FlightEnd) => void): () => void {
  let set = watching.get(key);
  if (!set) { set = new Set(); watching.set(key, set); }
  set.add(onEnd);
  return () => {
    const now = watching.get(key);
    now?.delete(onEnd);
    if (now && !now.size) watching.delete(key);
  };
}

export interface FlightPlan {
  key: string;
  /**
   * 这份对话在界面上叫什么。给了名字的，结束时留下「到了没看」的记号，由外壳去提醒、看过后 `markSeen`；
   * 不给名字（空串）的界面没有地方提醒，不留记号。
   */
  title: string;
  question: string;
  run: (signal: AbortSignal, onProgress: (text: string) => void) => Promise<AiReply>;
  /** 结束时没有界面在看这份对话：结果怎么留下。回答没能留住（存储写不进去）返回 false */
  keep: (end: FlightEnd) => boolean | void;
}

/** 回答到了、当时没有界面在看、又没能存下：等用户回来时照实说 */
export const LOST_REPLY = "回答到了，但当时存储写不进去，这一轮没能留住。可以把问题再发一次。";

/**
 * 发起一轮。这份对话已经有一轮在等时不发，返回 null；否则返回一个在这一轮结束时完成的 Promise（不会 reject）。
 */
export function startFlight(plan: FlightPlan): Promise<void> | null {
  const { key, title, question } = plan;
  if (flying.has(key)) return null;
  const controller = new AbortController();
  const entry: Entry = { flight: { key, title, question, progress: null, startedAt: Date.now() }, controller };
  flying.set(key, entry);
  // 新的一问发出去了：上一轮「到了没看」的提醒不再留着
  landed.delete(key);
  emit();

  const finish = (end: FlightEnd) => {
    // 已经被停掉（或停掉后又发了新的一轮）：迟到的结果不算数
    if (flying.get(key) !== entry) return;
    flying.delete(key);
    const watchers = [...(watching.get(key) ?? [])];
    let kept = true;
    if (watchers.length) { for (const w of watchers) w(end); }
    else { try { kept = plan.keep(end) !== false; } catch { kept = false; } }
    if (end.type !== "stopped" && title) {
      // 🔴 没存下的回答不能报成「回答好了」：点开是空的，连一句说明都没有
      const lost = end.type === "reply" && !kept;
      landed.set(key, { key, title, question, at: Date.now(), ok: end.type === "reply" && kept,
        ...(end.type === "failed" ? { error: end.error } : lost ? { error: LOST_REPLY } : {}) });
    }
    emit();
  };
  entry.controller.signal.addEventListener("abort", () => finish({ type: "stopped", question }), { once: true });

  const onProgress = (text: string) => {
    if (flying.get(key) !== entry || entry.flight.progress === text) return;
    entry.flight = { ...entry.flight, progress: text };
    emit();
  };
  let run: Promise<AiReply>;
  try { run = plan.run(controller.signal, onProgress); } catch (e) { run = Promise.reject(e); }
  return run.then((raw) => {
    const reply = typeof raw === "string" ? raw : raw.content;
    const actions = typeof raw === "string" ? undefined : raw.actions?.length ? raw.actions : undefined;
    // 🔴 空回答不算回答：后端解析失败、空响应、降级都可能返回 ""，照收会在界面上留一个「正常结束的空气泡」，
    //    还会落盘、作为完整历史进入下一轮
    if (!reply.trim()) finish({ type: "failed", question, error: "模型没有返回内容（空回答）" });
    else finish({ type: "reply", question, reply, ...(actions ? { actions } : {}) });
  }, (e: unknown) => {
    finish({ type: "failed", question, error: e instanceof Error && e.message ? e.message : "对话失败" });
  });
}

/** 用户自己停掉这一轮（点停止、清空对话）。没有在等的返回 false */
export function stopFlight(key: string): boolean {
  const entry = flying.get(key);
  if (!entry) return false;
  entry.controller.abort();
  return true;
}

/** 这份对话的结果已经显示给用户看了 */
export function markSeen(key: string): void {
  if (landed.delete(key)) emit();
}

/** 全站现在有哪些在等、哪些到了没看（外壳用来提醒） */
export function useFlights(): FlightBoard {
  return useSyncExternalStore(subscribeFlights, flightBoard, () => EMPTY);
}

/** 测试用：清空所有状态 */
export function resetFlightsForTest(): void {
  for (const e of flying.values()) e.controller.abort();
  flying.clear(); landed.clear(); watching.clear();
  board = EMPTY;
}
