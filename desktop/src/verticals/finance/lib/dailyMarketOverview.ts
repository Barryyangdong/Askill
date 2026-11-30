import type { PageResult } from "./backend.ts";
import { peekArchivedMarket, peekDailyMarket, readDailyMarket, type ReviewMode } from "./dailyReviewData.ts";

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

/**
 * 三组同时发，谁先回来谁先上屏（publish 每回来一组调一次）。
 * 某一组超过 timeoutMs 还没回：把它标成 timeout 并让整轮结束（页面不再显示「加载中」），
 * 请求本身不撤 —— 之后回来了仍会 publish 一次，把那一组补上。
 */
export async function loadMarketOverview(mode: ReviewMode, refresh: boolean, day: string | undefined,
  publish: (page: PageResult | null, error: string | null, parts: OverviewParts) => void, timeoutMs = PART_TIMEOUT_MS) {
  const pages = refresh ? [] : cachedGroups(mode, day);
  const errors = new Map<string, string>();
  const parts = partsOf("loading");
  const emit = () => {
    const { page, mismatch } = combine(pages.filter((value): value is PageResult => Boolean(value)), day);
    const warnings = [...errors.values()];
    if (mismatch) warnings.push("部分指标的交易日或时段不一致，已省略。");
    publish(page, warnings.join("；") || null, { ...parts });
  };
  await Promise.all(groups.map(({ query, title }, index) => {
    const part = PART_OF[query];
    const request = (async () => {
      try {
        pages[index] = await readDailyMarket(mode, refresh, query, day);
        errors.delete(query);
        parts[part] = { state: "done" };
      } catch (e) {
        pages[index] = undefined;
        const why = e instanceof Error ? e.message : String(e);
        errors.set(query, `${title}：${why}`);
        parts[part] = { state: "error", error: why };
      }
      emit();
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>(resolve => {
      timer = setTimeout(() => {
        if (parts[part].state !== "loading") return resolve();
        const why = `超过 ${Math.round(timeoutMs / 1000)} 秒还没返回`;
        parts[part] = { state: "timeout", error: why };
        errors.set(query, `${title}：${why}`);
        emit();
        resolve();
      }, timeoutMs);
    });
    return Promise.race([request, timeout]).finally(() => clearTimeout(timer));
  }));
}
