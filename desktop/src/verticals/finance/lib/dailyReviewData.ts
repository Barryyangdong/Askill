import { api, type GlobalIndex } from "./api.ts";
import { backend, withSignal, type Evidence, type PageBlock, type PageResult } from "./backend.ts";
import { beijingDay } from "./homeTasks.ts";
import { allowsPublishedHistory } from "./marketReview.ts";
import type { ReviewTiersResult } from "./reviewTiers.ts";
import { cachedQuery, FINAL_TTL, isFinal, pastDay } from "./query/cached.ts";
import { queryKeys } from "./query/keys.ts";

export type ReviewMode = "live" | "close";

// Only fixed messages from the server's closing-date check are repeatable across
// visits. Provider failures may include diagnostics and must remain retryable.
function closeCoverageReason(block: PageBlock, day?: string) {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day) || block.status !== "missing" ||
      block.business_date || block.envelope?.evidence?.length) return;
  const reasons = [
    `来源没有可核验的 ${day} 收盘数据。`,
    `来源没有可核验的 ${day} 收盘榜单。`,
    `${day} 的收盘快照尚未取得。`,
    `该指标包含 ${day} 之后的观测，无法核验本次复盘值。`,
  ];
  if (block.error && reasons.includes(block.error)) return block.error;
}

/**
 * 只取到一部分时后端写的白话原因（「2026-12-24 暂未取得，已核验数据截至 2026-12-23」「两市成交额截到 …」）。
 * 只放行这种只有日期和固定说法的句子：来源的报错、网址、路径照旧不进浏览器存储。
 */
const PARTIAL_REASON = /^[^/\\:：]{0,60}(?:暂未取得，已核验数据截至|截到|仅展示已核验的数据)[^/\\:：]{0,60}$/;
export const partialReason = (block: Pick<PageBlock, "status" | "error">): string | undefined =>
  block.status === "partial" && block.error && PARTIAL_REASON.test(block.error) ? block.error : undefined;

// Only the public read models consumed by the market panels are stored in this tab.
// In particular, omit raw envelopes, provider diagnostics, paths and request arguments.
function publicMarketSnapshot(page: PageResult): PageResult {
  const { query, title, intent, context, oldest_fetched_at, mixed_ages } = page;
  const blocks = page.blocks.map(block => {
    const {id, title, note, status, business_date, fetched_at, cached, via_fallback, envelope} = block;
    const evidence = (envelope?.evidence ?? []).map(row => {
      const { id, field, value, period, record_key, note, unit, fetched_at, source } = row as Evidence;
      return { id, field, value, period, record_key, note, unit, fetched_at, source };
    });
    return { id, title, note, status, business_date, fetched_at, cached, error: closeCoverageReason(block, context.review_date) ?? partialReason(block),
      ...(via_fallback && { via_fallback: { note: via_fallback.note, primary_status: via_fallback.primary_status } }),
      envelope: { evidence, extra: { date: envelope?.extra?.date, source_close_date: envelope?.extra?.source_close_date,
        ...(envelope?.extra?.distribution_scope !== undefined && { distribution_scope: envelope.extra.distribution_scope }),
        ...(business_date && envelope?.extra?.source_url === `https://www.yyqyx.com/moneyflow/${business_date}` && {
          source_url: envelope.extra.source_url, published_at: envelope.extra.published_at,
        }) },
        missing: Array.isArray(envelope?.missing) ? envelope.missing.map(m => ({reason: typeof m === "string" ? m : m?.reason})) : [] },
    };
  });
  // 定稿标记一起留着：浏览器记住的这一份下次打开还认得出「不会再变」，不必重取
  return { query, title, intent, context, blocks, oldest_fetched_at, mixed_ages, ...(isFinal(page) && { archive_final: true }) };
}

/**
 * 旧版页面自己判断「收盘了」就把盘面、分档存 7 天、存过不覆盖；17:00 定稿前看过的人会一直看到那份旧数。
 * 现在只认本机服务的定稿标记，这两组旧数据没有代码再读，打开页面时清掉（没有就什么也不做）。
 */
const RETIRED_STORES = ["askill:market:v2:closed-market:", "askill:market:v2:closed-tiers:"];
export function dropRetiredArchives() {
  if (typeof window === "undefined") return;
  try {
    const store = window.localStorage;
    for (const key of Object.keys(store)) if (RETIRED_STORES.some(prefix => key.startsWith(prefix))) store.removeItem(key);
  } catch { /* 存储被禁用：本来也没有旧数据 */ }
}
dropRetiredArchives();

type MarketParams = { view: ReviewMode; query: ReviewQuery; day: string };

/** 盘面 / 市场快照的整屏或分组查询：本机服务标了定稿的长期有效，其余按内容定（盘中 30/60 秒、收盘 5/30 分钟） */
export const dailyMarketQuery = cachedQuery<PageResult, MarketParams>({
  key: ({ view, query, day }) => queryKeys.market.page(query, view, day),
  id: ({ view, query, day }) => `${query}:${view}:${day}`,
  persist: {
    namespace: "daily-close-history", limit: 8, project: publicMarketSnapshot,
    valid: page => !!page?.context?.review_date && Array.isArray(page.blocks) && page.blocks.every(b => Array.isArray(b.envelope?.evidence)),
  },
  rememberValue: page => page.blocks.some(b => b.status === "ok" || (b.status === "partial" && Boolean(b.envelope?.evidence?.length))),
  // 往日的收盘盘面不随今天的交易阶段变，不按阶段分开存
  acrossPeriods: ({ view, day }) => view === "close" && pastDay(day),
  fetch: async ({ view, query, day }, { signal, refresh }) => {
    const page = await withSignal(signal, () => backend.page(query, {
      ...(refresh ? { refresh: true } : {}),
      ...(view === "live" ? { mode: "live" as const } : { ...(day ? { day } : {}) }),
    }));
    // 没指定日子问的是「默认那天」：那天的内容定稿了，默认是哪天还会变，这份答复不能当定稿长期留着
    return !day && isFinal(page) ? { ...page, archive_final: false } : page;
  },
  ttl: (page, { view, query, day }) => {
    if (!page.context?.review_date || page.context.session_phase === "unknown") return 0;
    if (day && day !== page.context.review_date) return 0;
    if (view === "close" && query !== "market_snapshot") {
      // 指定了日子、本机服务标了定稿（进了复盘数据仓）：以后不会再变
      if (day && isFinal(page)) return FINAL_TTL;
      if (page.blocks.some(b => b.business_date && b.business_date !== page.context.review_date &&
        !(b.status === "partial" && allowsPublishedHistory(b.id) && b.business_date < page.context.review_date!))) return 0;
      if (page.query === query && !page.context.live && page.blocks.length &&
        page.blocks.every(block => closeCoverageReason(block, page.context.review_date))) return 5 * 60_000;
    }
    if (!page.blocks.some(b => b.status === "ok" || (b.status === "partial" && b.envelope?.evidence?.length))) return 0;
    const incomplete = page.blocks.some(b => b.status !== "ok");
    if (page.context.live || page.context.live_available) return incomplete ? 30_000 : 60_000;
    return incomplete ? 5 * 60_000 : 30 * 60_000;
  },
});

/** 海外指数：A 股收盘后海外仍可能交易，使用独立的短有效期 */
export const dailyIndicesQuery = cachedQuery<GlobalIndex[], void>({
  key: () => queryKeys.market.indices(),
  id: () => "global",
  persist: { namespace: "indices", limit: 1, project: rows => rows, valid: Array.isArray },
  fetch: (_, { signal, refresh }) => withSignal(signal, () => api.globalIndices(refresh)),
  ttl: rows => !rows.some(r => r.price != null || r.change_pct != null) ? 0 :
    rows.every(r => r.price !== null && r.change_pct !== null) ? 30_000 : 15_000,
});

/** 批量读一次最多几天（本机服务上限 20） */
const TIERS_BATCH = 20;
let tiersBatch: { days: Set<string>; saved: Promise<Map<string, ReviewTiersResult>> } | null = null;
/**
 * 同时要好几个往日的（题材页近 10 天）并成一个请求，拿已定稿存下的；没存下的那几天再各自去取。只要一天的直接取。
 */
async function readTiers(day: string, signal: AbortSignal): Promise<ReviewTiersResult> {
  const one = () => withSignal(signal, () => backend.reviewTiers({ date: day }));
  if (!pastDay(day)) return one();
  if (!tiersBatch || tiersBatch.days.size >= TIERS_BATCH) {
    const days = new Set<string>();
    const batch = { days, saved: new Promise<void>(resolve => setTimeout(resolve, 0)).then(async () => {
      if (tiersBatch === batch) tiersBatch = null;
      if (days.size < 2) return new Map<string, ReviewTiersResult>();
      return new Map((await backend.reviewTiersDays([...days])).days.map(r => [r.date, r]));
    }) };
    tiersBatch = batch;
  }
  tiersBatch.days.add(day);
  const saved = (await tiersBatch.saved).get(day);
  signal.throwIfAborted();
  return saved ?? one();
}

/** 涨停分档（按业务日）。往日的不随交易阶段变；定稿的长期有效、浏览器记着 */
export const dailyTiersQuery = cachedQuery<ReviewTiersResult, string>({
  key: day => queryKeys.market.tiers(day),
  id: day => day,
  acrossPeriods: pastDay,
  persist: { namespace: "tiers", limit: 4, project: result => result, valid: result => !!result?.date && Array.isArray(result.groups) },
  fetch: (day, { signal, refresh }) => refresh ? withSignal(signal, () => backend.reviewTiers({ date: day, refresh })) : readTiers(day, signal),
  ttl: (value, day) => {
    if (value.date !== day || value.total === null) return 0;
    if (value.total > 0 && !value.groups.some(group => group.stocks.length > 0)) return 0;
    if (isFinal(value)) return FINAL_TTL;
    if (value.gaps.length) {
      if (value.total === 0) return 0;
      return day === beijingDay() ? 30_000 : 5 * 60_000;
    }
    return day === beijingDay() ? 30_000 : 30 * 60_000;
  },
});

export type ReviewQuery = "market_snapshot" | "review" | "review_summary" | "review_limits" | "review_breadth" | "review_trend" | "review_indicators" | "review_funds";

export function peekDailyMarket(view: ReviewMode, query: ReviewQuery = "review", day = "") {
  return dailyMarketQuery.peek({ view, query, day });
}

export const peekDailyIndices = () => dailyIndicesQuery.peek();
export function peekDailyTiers(day: string) {
  const value = dailyTiersQuery.peek(day);
  return value?.date === day ? value : undefined;
}

export function readDailyMarket(view: ReviewMode, refresh: boolean, query: ReviewQuery = "review", day = "") {
  return dailyMarketQuery.read({ view, query, day }, refresh);
}

export function readDailyIndices(refresh: boolean) {
  return dailyIndicesQuery.read(undefined, refresh);
}

export function readDailyTiers(day: string, refresh: boolean) {
  return dailyTiersQuery.read(day, refresh);
}
