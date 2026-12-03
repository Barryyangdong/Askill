import { useEffect, useState } from "react";
import { hashKey, useQueries, useQueryClient } from "@tanstack/react-query";
import type { PageResult } from "./backend.ts";
import { dailyMarketQuery, peekArchivedMarket, peekDailyMarket, type ReviewMode } from "./dailyReviewData.ts";

const groups = [
  { query: "review_limits", title: "涨跌停与连板" },
  { query: "review_breadth", title: "涨跌面" },
  { query: "review_trend", title: "指数与成交额" },
] as const;

function combine(pages: PageResult[], requestedDay?: string) {
  const dayOf = (page: PageResult) => page.context?.review_date ?? page.context?.last_trading_day;
  const dated = pages.filter(page => dayOf(page));
  const base = dated.find(page => requestedDay && dayOf(page) === requestedDay)
    ?? dated.sort((a, b) => dayOf(b)!.localeCompare(dayOf(a)!))[0];
  if (!base) return { page: null, mismatch: pages.length > 0 };
  const compatible = pages.filter(page => dayOf(page) === dayOf(base) && Boolean(page.context.live) === Boolean(base.context.live));
  const blocks = compatible.flatMap(page => page.blocks);
  const stamps = blocks.flatMap(block => block.fetched_at ? [block.fetched_at] : []).sort();
  const mixed = new Set(stamps.map(stamp => stamp.slice(0, 10))).size > 1;
  return {
    page: { ...base, query: "review_summary", blocks, oldest_fetched_at: stamps[0] ?? null, mixed_ages: mixed || compatible.some(page => page.mixed_ages) },
    mismatch: compatible.length !== pages.length,
  };
}

function cachedGroups(mode: ReviewMode, day?: string) {
  return groups.map(group => peekDailyMarket(mode, group.query, day));
}

export function peekMarketOverview(mode: ReviewMode, day?: string) {
  return combine(cachedGroups(mode, day).filter((page): page is PageResult => Boolean(page)), day).page;
}

export function archivedOverview(day: string) {
  const queries = [...groups.map(group => group.query), "review_indicators", "review_funds"] as const;
  const pages = queries.map(query => peekArchivedMarket(day, query)).filter((page): page is PageResult => Boolean(page));
  const full = peekArchivedMarket(day, "review");
  if (full) {
    const available = new Set(pages.flatMap(page => page.blocks.map(block => block.id)));
    pages.push({ ...full, blocks: full.blocks.filter(block => !available.has(block.id)) });
  }
  return combine(pages, day).page;
}

/** 盘面首屏三组查询各自的进度：指标带每格、涨跌分布等按自己依赖的那一组显示，不等别的组 */
export type OverviewPart = "limits" | "breadth" | "trend";
export interface PartState {
  /** loading 还在等 / done 回来了 / error 这一组失败 / timeout 超过上限还没回（请求没撤，回来了照常显示） */
  state: "loading" | "done" | "error" | "timeout";
  error?: string;
}
export type OverviewParts = Record<OverviewPart, PartState>;
const PART_OF = { review_limits: "limits", review_breadth: "breadth", review_trend: "trend" } as const;
export const partsOf = (state: PartState["state"]): OverviewParts => ({ limits: { state }, breadth: { state }, trend: { state } });
/** 一组查询等多久算超时（毫秒）。后端单个端点上限是 180 秒，这里先让界面给出说法和重试，不让骨架一直挂着 */
export const PART_TIMEOUT_MS = 45_000;

/** 一组查询这一刻的样子（来自 useQueries 的结果） */
export interface GroupResult { data?: PageResult; error?: unknown; timedOut?: boolean }

/**
 * 三组的结果 → 合成的一屏 + 警告 + 各组进度。谁先回来谁先上屏；失败的组不拿旧内容顶着。
 * 超过上限还没回的组标成 timeout（请求本身不撤，回来了照常补上）。
 */
export function overviewOf(results: GroupResult[], day: string | undefined, timeoutMs = PART_TIMEOUT_MS) {
  const errors: string[] = [];
  const parts = partsOf("loading");
  const pages: PageResult[] = [];
  groups.forEach(({ query, title }, index) => {
    const result = results[index] ?? {};
    const part = PART_OF[query];
    if (result.error !== undefined && result.error !== null) {
      const why = result.error instanceof Error ? result.error.message : String(result.error);
      errors.push(`${title}：${why}`);
      parts[part] = { state: "error", error: why };
    } else if (result.data) {
      pages.push(result.data);
      parts[part] = { state: "done" };
    } else if (result.timedOut) {
      const why = `超过 ${Math.round(timeoutMs / 1000)} 秒还没返回`;
      errors.push(`${title}：${why}`);
      parts[part] = { state: "timeout", error: why };
    }
  });
  const { page, mismatch } = combine(pages, day);
  if (mismatch) errors.push("部分指标的交易日或时段不一致，已省略。");
  return { page, error: errors.join("；") || null, parts, done: Object.values(parts).every(p => p.state !== "loading") };
}

/**
 * 盘面首屏：三组同时发（同 key 的请求全站共用一次），按组上屏。
 * 某一组超过 timeoutMs 还没回：标成 timeout，页面不再显示「加载中」，请求不撤。
 */
export function useMarketOverview(mode: ReviewMode, day: string | undefined, enabled: boolean, timeoutMs = PART_TIMEOUT_MS) {
  const client = useQueryClient();
  const options = groups.map(({ query }) => dailyMarketQuery.options({ view: mode, query, day: day ?? "" }));
  const results = useQueries({ queries: options.map(o => ({ ...o, enabled })) });
  // 还没有内容、正在取的那几组：同一时刻开始计时
  const waiting = results.map((r, i) => enabled && r.data === undefined && r.fetchStatus === "fetching" ? hashKey(options[i]!.queryKey) : "").join("|");
  const [timedOut, setTimedOut] = useState<string>("");
  useEffect(() => {
    if (!waiting.replace(/\|/g, "")) return;
    const timer = setTimeout(() => setTimedOut(waiting), timeoutMs);
    return () => clearTimeout(timer);
  }, [waiting, timeoutMs]);
  const late = timedOut && timedOut === waiting ? new Set(waiting.split("|").filter(Boolean)) : new Set<string>();
  const overview = overviewOf(results.map((r, i) => ({
    data: r.isError ? undefined : r.data, error: r.isError ? r.error : undefined, timedOut: late.has(hashKey(options[i]!.queryKey)),
  })), day, timeoutMs);
  return {
    ...overview,
    fetching: results.some(r => r.isFetching),
    /** 单格 / 单面板的「重试」：只重取没回来的那几组（已回来的走缓存） */
    retryMissing: () => {
      results.forEach((r, i) => { if (r.isError || r.data === undefined) void client.refetchQueries({ queryKey: options[i]!.queryKey, exact: true }); });
    },
  };
}
