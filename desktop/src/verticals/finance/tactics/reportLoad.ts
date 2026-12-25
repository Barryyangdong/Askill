/**
 * 两个回测报告页共用的取数：按编号取一份回测，还在跑就隔一会儿再取。
 * 只有服务端明确答复（没有这份回测，或远程访问的口令过期了）才停下来；连不上、超时、服务正在重启这类一时的毛病不算「没找到」：
 * 已经读到的内容留在页面上，隔一会儿自己再读，读到了接着更新。
 */
import { useEffect, useRef, useState } from "react";
import { deniedByServer } from "@/lib/accessGate";
import { ApiError } from "@/lib/backend";
import { pollWhileVisible } from "@/lib/pollLoop";

export type RunLoad<T> =
  | { state: "loading" }
  /** 服务端明确说没有（或远程访问的口令过期了，暂时不让看） */
  | { state: "missing"; why: string }
  /** 一直没连上、还一次都没读到；仍在自动重试 */
  | { state: "offline"; why: string }
  | { state: "ready"; record: T; /** 上一次读取没连上，正在重试；页面上是之前读到的内容 */ stale?: boolean };

/** 服务端给了明确答复的错误：再读多少次也一样，不重试 */
export function settledError(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  return e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429;
}

const whyOf = (e: unknown) => (e instanceof Error ? e.message : "没读到");

/**
 * 一份回测的读取循环：打开先读一次（在后台标签页里打开也读），还在跑就隔一会儿再读，跑完就停；页面切走就停、切回来马上再读。
 * 没读到时隔多久再读按全站那一套退避规则（lib/query/pollRules.ts）。返回停下的函数。
 */
export function watchRun<T extends { status: string }>(
  read: (signal: AbortSignal) => Promise<T>, show: (next: (prev: RunLoad<T>) => RunLoad<T>) => void, pollMs: number,
): () => void {
  return pollWhileVisible(async (signal) => {
    try {
      const record = await read(signal);
      if (signal.aborted) return null;
      show(() => ({ state: "ready", record }));
      return record.status === "running" ? pollMs : null;
    } catch (e) {
      if (signal.aborted) return null;
      if (deniedByServer(e) || !settledError(e)) throw e;
      show(() => ({ state: "missing", why: whyOf(e) }));
      return null;
    }
  }, pollMs, {
    firstHidden: true,
    onFail: (e, next, failures) => show((prev) =>
      // 不让看：写出原因，重新放行了自己再读
      next === false ? { state: "missing", why: whyOf(e) }
        : prev.state === "ready" ? { ...prev, stale: true }
        // 头一次没连上先不说话（多半几秒就好），第二次起把原因写出来，但仍然接着读
        : failures >= 2 ? { state: "offline", why: whyOf(e) } : prev),
  });
}

export function useRunRecord<T extends { status: string }>(
  runId: string, pull: (id: string, signal: AbortSignal) => Promise<T>, pollMs: number,
): { load: RunLoad<T>; retry: () => void } {
  const [load, setLoad] = useState<RunLoad<T>>({ state: "loading" });
  const [tick, setTick] = useState(0);
  // 取数函数每次渲染都是新的，但只跟着编号变：放进 ref，不让它触发重读
  const fetcher = useRef(pull);
  fetcher.current = pull;
  useEffect(() => {
    if (!runId) { setLoad({ state: "missing", why: "地址里没有回测编号" }); return; }
    setLoad({ state: "loading" });
    return watchRun<T>((signal) => fetcher.current(runId, signal), setLoad, pollMs);
  }, [runId, tick, pollMs]);
  return { load, retry: () => setTick((n) => n + 1) };
}
