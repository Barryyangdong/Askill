/**
 * 观察点回看要的读数：个股日线、核对日的个股短线档案、截到核对日的全市场读数、最新报价 —— 都是全站公用的公开数据，
 * 和个股页、复盘页同一份查询（用到哪份才取哪份）。算法在 lib/debateFollowup.ts。
 *
 * 读数是什么时候取的一起交给算法：浏览器记着的上一份、页面开着跨过收盘留下的那份，都可能是收盘前的。
 * 算法认出「该换新的了」（followupBehind），这里就再取几次（越隔越久，前后十几分钟）；取不到新的就照实写「收盘读数还没取到」，不拿旧读数下结论。
 * 只有第一次换新时页面等着（一般一两秒）；这一次没换到，就先把结果摆出来（那几条写「等收盘读数」），后面几次在后台取，取到了自己换上。
 * 页面开着跨过收盘、跨过 17:00 定稿时，到点自己重算一遍（followupTicks），不用刷新。
 * 核对日盘中，读数一分钟换一次（livePoll）；开盘前就开着的页面，那一天的日线出来以后自己接上（dailyPoll）。页面切到后台时停。
 */
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { beijingToday } from "../../../../core/lib/beijingTime";
import { api } from "@/lib/api";
import { dailyPoll, followupBehind, followupDay, followupNeeds, followupTicks, isLiveDay, livePoll, outcomesFor, quotePoll, quoteReaches, stampOf, type FollowupInput, type Outcome } from "@/lib/debateFollowup";
import type { VerdictWatch } from "@/lib/debateModel";
import { staleRefetch } from "@/lib/query/cached";
import { pollEvery } from "@/lib/query/pollRules";
import { dailyQuery } from "@/lib/stockCharts";
import { dossierQuery, quoteQuery } from "@/lib/stockQueries";
import { shortlineViewQuery } from "../../shortline/useView";
import type { HistoryResult } from "../../shortline/viewTypes";

export interface WatchOutcomes {
  /** 和 watch 一一对应；null = 不核对（不是 A 股、没有数据日、没有程序认得的条件）或还在取读数 */
  outcomes: Outcome[] | null;
  /** 核对的是哪一天（辩论数据日之后这只票的第一个交易日）；还没到 = null */
  day: string | null;
  loading: boolean;
}

/**
 * 手上的读数该换新的时，隔这么久再取一次（服务端有时先回它存着的那份：盘中存的 1 分钟、收盘后没齐的 10 分钟才换），
 * 取满这几次还是旧的就不再取。
 */
const RETRY_AFTER_MS = [0, 20_000, 40_000, 120_000, 300_000, 600_000] as const;

/** 打开以后第一次取、还没回来。没取到再取的不算：那时别的几条已经摆出来了，不让整列闪回「正在核对」 */
const opening = (q: { isLoading: boolean; isFetchedAfterMount: boolean }) => q.isLoading && !q.isFetchedAfterMount;

/** 辩论当时那份行情快照里的数（老记录没有）：价位、流通市值（亿元） */
export interface WatchRef { price?: number | null; floatCap?: number | null }

export function useWatchOutcomes(symbol: string, asOf: string | undefined, watch: readonly VerdictWatch[], ref?: WatchRef): WatchOutcomes {
  const refPrice = ref?.price ?? null, refFloatCap = ref?.floatCap ?? null;
  const needs = useMemo(() => followupNeeds(watch), [watch]);
  const on = /^\d{6}$/.test(symbol) && !!asOf && needs.any;
  const [openedAt] = useState(Date.now);
  // 几份公用查询自己的规则照旧（服务端先回旧的一份时，很快再要一次），它们不急的时候按这里的节奏换新
  const dailyOptions = dailyQuery(symbol);
  const daily = useQuery({
    ...dailyOptions, enabled: on,
    refetchInterval: q => dailyOptions.refetchInterval(q) || pollEvery(on ? dailyPoll(q.state.data?.bars, asOf!, symbol) : false)(q),
  });
  // 服务端这次没取到时回的是一份空的：按没取到算（下面会再取）
  const bars = daily.data?.bars.length ? daily.data.bars : null;
  // 服务端写了取数时刻就用它（它回的可能是早些时候存下的一份）；没写才用浏览器拿到的时刻
  const barsAt = stampOf(daily.data?.fetched_at) ?? stampOf(daily.dataUpdatedAt);
  const day = on && bars ? followupDay(bars, asOf!) : null;
  // 核对日当天页面一直开着：过了收盘、过了定稿各重算一遍（tick 变了下面就重新看「哪几份该换新」）
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!day) return;
    const timers = followupTicks(day).map(t => t - Date.now()).filter(ms => ms > 0 && ms < 12 * 3_600_000)
      .map(ms => setTimeout(() => setTick(x => x + 1), ms));
    return () => timers.forEach(clearTimeout);
  }, [day]);
  // 今天的档案和个股页用同一份（不带日期）
  const past = !!day && day !== beijingToday();
  const dossier = useQuery({
    ...dossierQuery.options({ symbol, ...(past ? { date: day! } : {}) }), enabled: !!day && needs.dossier, retry: 1,
    refetchInterval: q => staleRefetch(q) || pollEvery(day && needs.broken ? livePoll(day, symbol) : false)(q),
  });
  // 盘中不下结论，当天的全市场读数收盘后才有：这时候不去取
  // tick 变了要重新看收没收盘
  const live = useMemo(() => !!day && isLiveDay(day), [day, tick]);
  const marketOn = !!day && needs.market && !live;
  const history = useQuery({ ...shortlineViewQuery.options({ id: "shortline_history", day: day ?? "", days: 5 }), enabled: marketOn, retry: 1 });
  const quote = useQuery({
    ...quoteQuery.options(symbol), enabled: !!day && needs.quote,
    // 核对日当天每次都要最新的（和页头一样）：服务端存着的那份 5 分钟内都算没过期，照平常的取法会和页头差出几分钟
    ...(day && !past ? { queryFn: async () => (await api.quote(symbol, true))[symbol] ?? null } : {}),
    refetchInterval: q => staleRefetch(q) || pollEvery(day ? quotePoll(day, symbol, q.state.data, q.state.dataUpdateCount + q.state.errorUpdateCount) : false)(q),
  });
  const view = history.data as HistoryResult | undefined;
  const input = useMemo((): FollowupInput | null => {
    if (!on) return null;
    return {
      symbol, asOf: asOf!, watch, refPrice, refFloatCap,
      bars, barsAt,
      dossier: dossier.data ?? null,
      market: view?.series ?? null,
      quote: quote.data ?? null,
    };
  }, [on, symbol, asOf, watch, refPrice, refFloatCap, bars, barsAt, dossier.data, view, quote.data]);

  // 手上哪几份是收盘前（定稿前）的、或没取到：再取。每一场、每个核对日、每过一个时点（tick）各取 RETRY_AFTER_MS 那几次
  const behind = useMemo(() => (input ? followupBehind(input) : null), [input, tick]);
  const lag = behind ? [behind.bars ? "bars" : "", behind.dossier ? "dossier" : "", behind.market && marketOn ? "market" : "", behind.quote ? "quote" : ""].filter(Boolean).join(",") : "";
  const key = `${symbol}:${asOf ?? ""}:${day ?? ""}:${tick}`;
  const [tried, setTried] = useState({ key: "", n: 0 });
  const n = tried.key === key ? tried.n : 0;
  const refreshing = lag !== "" && n < RETRY_AFTER_MS.length;
  useEffect(() => {
    if (!refreshing) return;
    const timer = setTimeout(() => {
      setTried({ key, n: n + 1 });
      // 已经在取的不打断，等它回来
      if (lag.includes("bars")) void daily.refetch({ cancelRefetch: false });
      if (lag.includes("dossier")) void dossier.refetch({ cancelRefetch: false });
      if (lag.includes("market")) void history.refetch({ cancelRefetch: false });
      if (lag.includes("quote")) void quote.refetch({ cancelRefetch: false });
    }, RETRY_AFTER_MS[n]);
    return () => clearTimeout(timer);
    // 查询对象每次渲染都是新的：这里只看「哪几份落后」和已经取了几次
  }, [refreshing, key, n, lag]);

  const fetching = opening(daily)
    // 日线是打开这一页以前留下的、正在第一次换新：等新的出来再说「下一个交易日到没到」（之后每隔几分钟换新的不算，不然那一行会闪）
    || (!day && daily.isFetching && !daily.isFetchedAfterMount && daily.dataUpdatedAt < openedAt - 60_000)
    || (!!day && ((needs.dossier && opening(dossier)) || (marketOn && opening(history))
      || (needs.quote && (opening(quote) || (quote.isFetching && !quote.isFetchedAfterMount && !quoteReaches(day, quote.data))))));
  // 第一次换新：还没发出去（n = 0），或发出去了还没回来
  const firstSwap = refreshing && (n === 0 || (n === 1 && (
    (lag.includes("bars") && daily.isFetching) || (lag.includes("dossier") && dossier.isFetching) || (lag.includes("market") && history.isFetching) || (lag.includes("quote") && quote.isFetching))));
  const loading = on && (fetching || firstSwap);
  // tick 变了要按此刻重算
  const outcomes = useMemo(() => (!input || loading ? null : outcomesFor(input)), [input, loading, tick]);
  return { outcomes, day, loading };
}
