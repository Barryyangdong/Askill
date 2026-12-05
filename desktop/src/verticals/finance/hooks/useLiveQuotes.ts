// 自选股快照轮询，不是逐笔实时行情。
//
// 几个刻意的选择：
// - 每次明确要求 fresh，跳过产品的 5 分钟缓存；上游仍可能延迟。
// - 请求完成后等 3 秒再取，不承诺数据每 3 秒更新。
// - **递归 setTimeout 而不是 setInterval**：单次请求实测 ~750ms，网络一慢 setInterval
//   会让请求首尾叠在一起。改成「上一次结束后再等 N 秒」，永远不会堆叠。
// - **非交易时段自动暂停**：收盘后数据不再变化，继续轮询既无意义又给上游添压。
//   手动刷新按钮仍然可用。
// - **页面切走时暂停**：用户看不到的时候不该继续消耗流量（浏览器自身也会节流后台定时器）。
// - **失败退避**：连续失败时间隔翻倍（上限 30 秒），成功后立刻复位，避免断网时疯狂重试。

import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Quote } from "@/lib/api";
import { isAnyMarketTrading, tradingMarketSymbols } from "@/lib/marketSymbol";
import { startPollLoop } from "@/lib/pollLoop";
import { mergePolledQuotes, quoteFailure, quoteSnapshotTime } from "@/lib/quoteSnapshot";

export const LIVE_INTERVAL_MS = 3000;
const MAX_BACKOFF_MS = 30_000;

/** 自选中任一市场开盘就轮询；空参数保留旧的 A 股语义。 */
export const isTradingHours = (codes: string[] = [], at = new Date()): boolean => isAnyMarketTrading(codes, at);

export interface LiveQuotesState {
  quotes: Record<string, Quote>;
  loading: boolean;
  /** 已显示价格中最早的源取数时刻（ms）；缺失时为 null */
  updatedAt: number | null;
  /** 轮询是否真的在跑（开关开着 ≠ 在跑：非交易时段 / 页面切走都会暂停） */
  polling: boolean;
  error: string | null;
  /**
   * 最近一次完整取数（首次 / 名单变化 / 手动刷新）取的是哪份名单（代码用逗号连起来），成功失败都算取过；
   * 还一次都没取过时是 null。用来分清「还在取」和「取过了没拿到」。
   */
  settled: string | null;
  /** 手动刷新（任何时候都可用，不受交易时段限制） */
  refresh: () => void;
}

export function useLiveQuotes(codes: string[], enabled: boolean): LiveQuotesState {
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  const [loading, setLoading] = useState(false);
  const [polling, setPolling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settled, setSettled] = useState<string | null>(null);

  // 用 ref 存最新的 codes，让轮询循环不必因为 codes 变化而重建
  const codesRef = useRef(codes);
  codesRef.current = codes;

  const failuresRef = useRef(0);
  const generation = useRef({ list: codes.join(","), id: 0 });
  const list = codes.join(",");
  if (generation.current.list !== list) { generation.current = { list, id: generation.current.id + 1 }; failuresRef.current = 0; }
  const inFlightRef = useRef<{id:number; pending:boolean} | null>(null);
  const fetchRef = useRef<(() => Promise<boolean>) | null>(null);

  const fetchOnce = useCallback(async (onlyCodes?: string[]): Promise<boolean> => {
    const id = generation.current.id;
    const cs = onlyCodes ?? codesRef.current;
    if (!cs.length) {
      if (!onlyCodes) { setQuotes({}); setSettled(""); setLoading(false); setError(null); }
      return true;
    }
    if (inFlightRef.current?.id === id) {
      inFlightRef.current.pending = true;
      return true;
    }
    const flight = {id, pending:false};
    inFlightRef.current = flight;
    const requested = cs.join(",");
    setLoading(true);
    try {
      const data = await api.quote(requested, true);
      if (generation.current.id !== id) return true;
      setQuotes((prev) => mergePolledQuotes(prev, data, onlyCodes));
      setError(null);
      failuresRef.current = 0;
      return true;
    } catch {
      if (generation.current.id !== id) return true;
      failuresRef.current += 1;
      const failed = quoteFailure(failuresRef.current, onlyCodes);
      if (failed) { setQuotes(failed.drop); setError(failed.error); }
      else setError("行情更新失败，显示的是上次快照，正在重试…");
      return false;
    } finally {
      if (generation.current.id === id && inFlightRef.current === flight) {
        inFlightRef.current = null;
        setLoading(false);
        if (!onlyCodes) setSettled(requested);
        if (flight.pending) void fetchRef.current?.();
      }
    }
  }, []);
  fetchRef.current = fetchOnce;

  const refresh = useCallback(() => {
    void fetchOnce();
  }, [fetchOnce]);

  // 首次进入 / 自选变化：立即拉一次（与开关无关，页面总要有数据）
  // 按代码内容判断变化：调用方每次渲染新建同样内容的数组不该触发重取（否则会和 setState 互相驱动成死循环）
  useEffect(() => {
    void fetchOnce();
  }, [list, fetchOnce]);

  // 轮询循环
  useEffect(() => {
    // 循环本身(锁、定时器、停掉后不复活)在 startPollLoop 里;每次 effect 起一条、cleanup 停掉,
    // StrictMode 的 mount→unmount→mount 也不会留下第二条。
    if (!enabled) {
      setPolling(false);
      return;
    }
    const poll = startPollLoop({
      // 没在跑也要保持一个心跳，好在开盘 / 页面切回来时自动恢复
      shouldRun: () => !document.hidden && isTradingHours(codesRef.current) && codesRef.current.length > 0,
      tick: async () => {
        const ok = await fetchOnce(tradingMarketSymbols(codesRef.current));
        return ok ? LIVE_INTERVAL_MS : Math.min(LIVE_INTERVAL_MS * 2 ** failuresRef.current, MAX_BACKOFF_MS);
      },
      idleMs: 10_000,
      onState: setPolling,
    });

    // 页面切回来时立刻重新评估，不用等下一拍（一拍还在取时什么都不做，见 startPollLoop）
    const onVisible = () => {
      if (!document.hidden) poll.kick();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      poll.stop();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, fetchOnce]);

  const visibleQuotes = Object.fromEntries(codes.filter(code => quotes[code]).map(code => [code, quotes[code]!]));
  return { quotes: visibleQuotes, loading, updatedAt: quoteSnapshotTime(visibleQuotes), polling, error, settled, refresh };
}
