/**
 * 顶栏状态灯的数据：本机服务最后一次成功回包是什么时候、最近一次是不是连不上。
 * backend.ts 的 call() 每次回包都报到这里；不另起轮询。
 *
 * 状态怎么判（纯函数 dataLight，单测覆盖）：
 * - 最近一次连不上本机服务 → 离线
 * - 交易时段里，最后一次成功回包超过 2 分钟 → 延迟
 * - 交易时段里，2 分钟内有回包 → 实时
 * - 不在交易时段 → 未开盘 / 已收盘 / 休市（灰点）：这时没有「实时」可言，不能亮绿灯
 */
import { useSyncExternalStore } from "react";

export interface Connectivity { lastOk: number | null; lastFail: number | null; failMessage: string | null }

let state: Connectivity = { lastOk: null, lastFail: null, failMessage: null };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function reportApiOk(now = Date.now()) {
  // 成功很频繁：同一秒内只记一次，免得顶栏跟着每个请求重渲染
  if (state.lastOk && now - state.lastOk < 1000 && !state.lastFail) return;
  state = { lastOk: now, lastFail: null, failMessage: null };
  emit();
}

export function reportApiDown(message: string, now = Date.now()) {
  state = { ...state, lastFail: now, failMessage: message };
  emit();
}

export function useConnectivity(): Connectivity {
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => state, () => state);
}

export type LightState = "live" | "delayed" | "offline" | "preopen" | "closed" | "holiday" | "unknown";

export const STALE_MS = 2 * 60_000;

export function dataLight(c: Connectivity, phase: string | null, now = Date.now()): LightState {
  if (c.lastFail && (!c.lastOk || c.lastFail >= c.lastOk)) return "offline";
  if (!c.lastOk) return "unknown";
  if (phase === "pre_open") return "preopen";
  if (phase === "post_close") return "closed";
  if (phase !== "trading") return "holiday";
  return now - c.lastOk > STALE_MS ? "delayed" : "live";
}

export const LIGHT_LABEL: Record<LightState, string> = {
  live: "实时", delayed: "延迟", offline: "离线", preopen: "未开盘", closed: "已收盘", holiday: "休市", unknown: "连接中",
};
