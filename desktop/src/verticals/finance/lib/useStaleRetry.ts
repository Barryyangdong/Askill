import { useEffect, useRef } from "react";
import { serverStale, STALE_RETRY_MS } from "./query/cached.ts";

/** 第几次（从 0 起）拿到「先看手上的、后台在补」的那份以后，隔多久再问；不是就不问 */
export function staleDelay(value: unknown, times: number): number | null {
  return serverStale(value) ? STALE_RETRY_MS[Math.min(times, STALE_RETRY_MS.length - 1)]! : null;
}

/** 自己管读取状态（没走查询层）的几处：拿到的还缺着、后台在补时，过几秒悄悄再读一次，补好就停 */
export function useStaleRetry(data: unknown, again: () => void): void {
  const times = useRef(0), run = useRef(again);
  useEffect(() => { run.current = again; });
  useEffect(() => {
    const wait = staleDelay(data, times.current);
    if (wait === null) { times.current = 0; return; }
    times.current++;
    const timer = window.setTimeout(() => run.current(), wait);
    return () => window.clearTimeout(timer);
  }, [data]);
}
