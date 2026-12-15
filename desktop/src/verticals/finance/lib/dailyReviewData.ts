import { api, type GlobalIndex } from "./api.ts";
import { backend, withSignal, type Evidence, type PageBlock, type PageResult } from "./backend.ts";
import { beijingDay } from "./homeTasks.ts";
import { allowsPublishedHistory } from "./marketReview.ts";
import type { ReviewTiersResult } from "./reviewTiers.ts";
import { cachedQuery, FINAL_TTL, isFinal, snapshotStore } from "./query/cached.ts";
import { queryClient } from "./query/client.ts";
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
    return { id, title, note, status, business_date, fetched_at, cached, error: closeCoverageReason(block, context.review_date),
      ...(via_fallback && { via_fallback: { note: via_fallback.note, primary_status: via_fallback.primary_status } }),
      envelope: { evidence, extra: { date: envelope?.extra?.date, source_close_date: envelope?.extra?.source_close_date,
        ...(business_date && envelope?.extra?.source_url === `https://www.yyqyx.com/moneyflow/${business_date}` && {
          source_url: envelope.extra.source_url, published_at: envelope.extra.published_at,
        }) },
        missing: Array.isArray(envelope?.missing) ? envelope.missing.map(m => ({reason: typeof m === "string" ? m : m?.reason})) : [] },
    };
  });
  return { query, title, intent, context, blocks, oldest_fetched_at, mixed_ages };
}

const archiveTtl = 7 * 24 * 60 * 60_000;
function confirmedMarketClose(page: PageResult, day: string, query: ReviewQuery) {
  return !!day && query !== "market_snapshot" && query === page?.query && day === page.context?.review_date
    && !page.context.live && !!page.context.session_phase && page.context.session_phase !== "unknown"
    && page.blocks.length > 0 && page.blocks.every(b => b.status === "ok" && b.business_date === day);
}
// 确认过的收盘归档：本机快照（localStorage），跨标签复用；不是取数缓存，只有 peek / save / forget
const closedMarket = snapshotStore<PageResult>({
  namespace: "closed-market", limit: 30, archive: true, project: publicMarketSnapshot,
  valid: page => confirmedMarketClose(page, page.context.review_date ?? "", page.query as ReviewQuery),
});
const closedTiers = snapshotStore<ReviewTiersResult>({
  namespace: "closed-tiers", limit: 10, archive: true, project: value => value,
  valid: result => !!result?.date && result.total !== null && Array.isArray(result.groups) && result.gaps.length === 0,
});
function archivedPage(day: string, query: ReviewQuery) {
  const hit = day ? closedMarket.peek(`${day}:${query}`) : undefined;
  return hit && confirmedMarketClose(hit.value, day, query) ? hit : undefined;
}
function archivedTiers(day: string) {
  const hit = closedTiers.peek(day);
  return hit?.value.date === day ? hit : undefined;
}

type MarketParams = { view: ReviewMode; query: ReviewQuery; day: string };

/** 盘面 / 市场快照的整屏或分组查询：新鲜期按内容（盘中 30/60 秒、收盘 5/30 分钟） */
export const dailyMarketQuery = cachedQuery<PageResult, MarketParams>({
  key: ({ view, query, day }) => queryKeys.market.page(query, view, day),
  id: ({ view, query, day }) => `${query}:${view}:${day}`,
  persist: {
    namespace: "daily-close-history", limit: 8, project: publicMarketSnapshot,
    valid: page => !!page?.context?.review_date && Array.isArray(page.blocks) && page.blocks.every(b => Array.isArray(b.envelope?.evidence)),
  },
  rememberValue: page => page.blocks.some(b => b.status === "ok" || (b.status === "partial" && Boolean(b.envelope?.evidence?.length))),
  // 收盘口径：确认过的收盘归档直接用（跨标签），强制重取时先作废它
  fallback: ({ view, query, day }) => view === "close" ? archivedPage(day, query) : undefined,
  fetch: (params, { signal, refresh }) => {
    const { view, query, day } = params;
    if (view === "close") {
      const knownDay = day || queryClient.getQueryData<PageResult>(dailyMarketQuery.key(params))?.context.review_date;
      if (refresh && knownDay) closedMarket.forget(`${knownDay}:${query}`);
      const archived = refresh ? undefined : archivedPage(day, query);
      if (archived) return Promise.resolve(archived.value);
    }
    return withSignal(signal, () => backend.page(query, {
      ...(refresh ? { refresh: true } : {}),
      ...(view === "live" ? { mode: "live" as const } : { ...(day ? { day } : {}) }),
    }));
  },
  ttl: (page, { view, query, day }) => {
    if (!page.context?.review_date || page.context.session_phase === "unknown") return 0;
    if (day && day !== page.context.review_date) return 0;
    if (view === "close" && query !== "market_snapshot") {
      const key = `${page.context.review_date}:${query}`;
      if (confirmedMarketClose(page, page.context.review_date, query)) {
        if (!closedMarket.peek(key)) closedMarket.save(key, page, Date.now() + archiveTtl);
      } else closedMarket.forget(key);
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

/** 涨停分档（按业务日） */
export const dailyTiersQuery = cachedQuery<ReviewTiersResult, string>({
  key: day => queryKeys.market.tiers(day),
  id: day => day,
  persist: { namespace: "tiers", limit: 4, project: result => result, valid: result => !!result?.date && Array.isArray(result.groups) },
  fallback: archivedTiers,
  fetch: (day, { signal, refresh }) => {
    if (refresh) closedTiers.forget(day);
    const archived = refresh ? undefined : archivedTiers(day);
    if (archived) return Promise.resolve(archived.value);
    return withSignal(signal, () => backend.reviewTiers({ date: day, refresh }));
  },
  ttl: (value, day) => {
    if (value.date !== day || value.total === null) return 0;
    if (value.total > 0 && !value.groups.some(group => group.stocks.length > 0)) return 0;
    if (value.gaps.length) {
      if (value.total === 0) return 0;
      return day === beijingDay() ? 30_000 : 5 * 60_000;
    }
    // A strictly dated, nonempty historical pool with coverage for both preceding
    // trading days. Same-day polls may still be intraday and never enter the archive.
    const generated = Date.parse(value.generated_at);
    if (Number.isFinite(generated) && day < beijingDay(new Date(generated)) && value.total > 0
      && value.prev_dates?.length === 2 && value.prev_dates.every(d => d && d < day)) {
      if (!closedTiers.peek(day)) closedTiers.save(day, value, Date.now() + archiveTtl);
    }
    return day === beijingDay() ? 30_000 : 30 * 60_000;
  },
});

export type ReviewQuery = "market_snapshot" | "review" | "review_summary" | "review_limits" | "review_breadth" | "review_trend" | "review_indicators" | "review_funds";

export function peekArchivedMarket(day: string, query: ReviewQuery) {
  return archivedPage(day, query)?.value;
}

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
