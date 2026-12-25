// 自选股快照轮询，不是逐笔实时行情。
//
// 几个刻意的选择：
// - 走 live_quotes 视图：自选和持仓里的沪深京个股，后台进程每轮都在取（约 3 秒一轮），这里读现成的，不再每一拍各问一遍上游；
//   其余（不在自选持仓里的个股、指数、场内基金、港美股，以及没有后台进程时）照旧现取最新的，跳过 5 分钟缓存。上游仍可能延迟。
// - 请求完成后等 3 秒再取，不承诺数据每 3 秒更新；一次请求没回来不会叠下一次。
// - **非交易时段自动暂停**：收盘后数据不再变化，继续轮询既无意义又给上游添压。手动刷新按钮仍然可用。
// - 页面切走时暂停；没取到、被拒、限流以后隔多久再问，走全站那一套（lib/query/pollRules.ts）。
// - 同一页上几处都在用（侧栏、自选页、个股页）：合成一条轮询、一次请求（lib/liveQuoteHub.ts）；
//   取到的写回公用报价缓存（stockQueries.ts 的 quoteQuery，只在内存），个股抽屉打开直接就有。

import { useCallback, useEffect, useRef, useState } from "react";
import { notifyManager } from "@tanstack/react-query";
import { api, type Quote } from "@/lib/api";
import { createQuoteHub, type QuoteSeat } from "@/lib/liveQuoteHub";
import { isAnyMarketTrading, tradingMarketSymbols } from "@/lib/marketSymbol";
import { mergePolledQuotes, quoteFailure, quoteSnapshotTime } from "@/lib/quoteSnapshot";
import { quoteQuery } from "@/lib/stockQueries";

export const LIVE_INTERVAL_MS = 3000;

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

const hub = createQuoteHub<Quote>({
  fetch: (codes) => api.liveQuote(codes.join(",")),
  trading: (codes) => (codes.length ? tradingMarketSymbols([...codes]) : []),
  publish: (quotes) => notifyManager.batch(() => {
    for (const [code, q] of Object.entries(quotes)) if (q.price !== null) quoteQuery.put(code, q);
  }),
  everyMs: LIVE_INTERVAL_MS,
});

/** 公用缓存里还新鲜的报价：打开先摆出来 */
const cachedQuotes = (codes: string[]): Record<string, Quote> =>
  Object.fromEntries(codes.flatMap((code) => { const q = quoteQuery.peek(code); return q ? [[code, q] as const] : []; }));

export function useLiveQuotes(codes: string[], enabled: boolean): LiveQuotesState {
  const [quotes, setQuotes] = useState<Record<string, Quote>>(() => cachedQuotes(codes));
  const [loading, setLoading] = useState(false);
  const [polling, setPolling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settled, setSettled] = useState<string | null>(null);
  const seat = useRef<QuoteSeat | null>(null);
  // 按代码内容判断变化：调用方每次渲染新建同样内容的数组不该触发重取（否则会和 setState 互相驱动成死循环）
  const list = codes.join(",");
  const wanted = useRef(list);
  wanted.current = list;

  useEffect(() => {
    const mine = hub.join({
      got: (data, asked) => {
        setQuotes((prev) => mergePolledQuotes(prev, data, asked));
        setError(null);
        if (!asked) setSettled(wanted.current);
      },
      failed: ({ failures, denied }, asked) => {
        const failed = quoteFailure(failures, asked);
        if (failed) { setQuotes(failed.drop); setError(denied ? "行情获取失败，可以点刷新再试" : failed.error); }
        else setError("行情更新失败，显示的是上次快照，正在重试…");
        if (!asked) setSettled(wanted.current);
      },
      busy: setLoading,
      polling: setPolling,
    });
    seat.current = mine;
    return () => { seat.current = null; mine.leave(); };
  }, []);
  // 首次进入 / 自选变化：立即拉一次（与开关无关，页面总要有数据）
  useEffect(() => {
    const now = list ? list.split(",") : [];
    seat.current?.want(now);
    if (!now.length) { setQuotes({}); setSettled(""); setError(null); }
    else setQuotes((prev) => ({ ...cachedQuotes(now), ...prev }));
  }, [list]);
  useEffect(() => { seat.current?.live(enabled); }, [enabled]);
  const refresh = useCallback(() => seat.current?.refresh(), []);

  const visibleQuotes = Object.fromEntries(codes.filter(code => quotes[code]).map(code => [code, quotes[code]!]));
  return { quotes: visibleQuotes, loading, updatedAt: quoteSnapshotTime(visibleQuotes), polling, error, settled, refresh };
}
