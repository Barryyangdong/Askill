/**
 * 情绪复盘页取数:先取 `shortline`(定业务日 + 情绪四项),再按同一天并发取盘面事实、题材与首板、情绪周期、连板天梯。
 * 「近 5 天」分页的题材轮动也走这里(`shortline_rotation`)。
 * 页面只认查询名,端点 id 只在后端的查询声明里(orchestrator/src/finance/shortline/pages.ts)。
 */
import { backend, withSignal, type PageBlock, type PageContext, type PageResult } from "@/lib/backend";
import { cachedQuery, FINAL_TTL, isFinal, reviewTtl } from "@/lib/query/cached";
import { queryKeys } from "@/lib/query/keys";
import type { EmotionResult } from "./types";

/** 一块数据:还在取 / 取完(结果可能为空,原因照实说) */
export type Panel<T> =
  | { state: "loading" }
  | { state: "done"; status: PageBlock["status"]; result: T | null; why: string; settled: boolean | null; cached: boolean; fetched_at: string | null };

export const LOADING = { state: "loading" } as const;

/** 取数层的报错带着异常类名(「DataNotAvailable: 2026-10-04 不是交易日」),给人看时去掉 */
export function cleanReason(s: string): string {
  return s.replace(/^[A-Za-z_][\w.]*(Error|Exception|NotAvailable|Timeout)?:\s*/, "").trim();
}

/** 块没取到的原因:主源抛错 / 信封写的原因 / 信封里第一条错误 */
export function blockWhy(b: PageBlock | undefined): string {
  if (!b) return "这一块没有返回";
  const env = b.envelope as { reason?: unknown; missing?: { reason?: unknown }[]; errors?: { error?: unknown }[] } | undefined;
  const parts = [
    b.error,
    typeof env?.reason === "string" ? env.reason : "",
    Array.isArray(env?.missing) ? String(env!.missing[0]?.reason ?? "") : "",
    Array.isArray(env?.errors) ? String(env!.errors[0]?.error ?? "") : "",
  ];
  const why = parts.find((p) => typeof p === "string" && p.trim());
  return why ? cleanReason(why).slice(0, 200) : "上游没回数据";
}

/** 页面块 → 面板。结果在信封的 extra.result;failed 时结果作废,只留原因 */
export function panelOf<T>(b: PageBlock | undefined): Panel<T> {
  if (!b) return { state: "done", status: "missing", result: null, why: "这一块没有返回", settled: null, cached: false, fetched_at: null };
  const raw = b.status === "ok" || b.status === "partial" ? (b.envelope?.extra as { result?: unknown } | undefined)?.result : undefined;
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as { settled?: unknown }) : null;
  const result = obj ? (obj as T) : null;
  const settled = typeof obj?.settled === "boolean" ? obj.settled : null;
  return {
    state: "done", status: b.status, result, settled,
    why: result ? "" : blockWhy(b),
    cached: !!b.cached, fetched_at: b.fetched_at ?? null,
  };
}

/** 选的日子本身不能复盘(节假日 / 还没到):换哪一块都一样,不必再取、也别叫人刷新重试 */
export function badDayReason(p: Panel<unknown>): string | null {
  return p.state === "done" && !p.result && /(不是交易日|还没到)$/.test(p.why) ? p.why : null;
}

const failed = (e: unknown): Panel<never> => ({
  state: "done", status: "missing", result: null, settled: null, cached: false, fetched_at: null,
  why: e instanceof Error ? e.message : String(e),
});

export interface DayHead { context: PageContext | null; contextError: string | null; day: string | null }

function panelForDay<T extends { date?: string }>(block: PageBlock | undefined, day?: string | null): Panel<T> {
  const panel = panelOf<T>(block);
  return day && panel.state === "done" && panel.result && panel.result.date !== day
    ? failed(`没有取得 ${day} 的同日数据`)
    : panel;
}

function incompleteReading(value: unknown) {
  if (value === null || typeof value !== "object") return false;
  const reading = value as { available?: boolean; partial?: boolean };
  return reading.available === false || reading.partial === true;
}

type MarketPageParams = { query: string; ids: string[]; date: string | undefined };

/** 情绪复盘页的分组查询：结果齐全且同日才算新鲜；收稳的历史日 30 分钟，当天或没收稳的 1 分钟 */
export const shortlinePageQuery = cachedQuery<PageResult, MarketPageParams>({
  key: ({ query, ids, date }) => queryKeys.market.shortlinePage(query, ids, date),
  id: ({ query, ids, date }) => JSON.stringify([query, ids, date]),
  persist: {
    namespace: "shortline-public",
    limit: 10,
    project: page => ({
      ...page,
      blocks: page.blocks.map(({ id, title, note, status, fetched_at, cached, envelope }) => ({
        id, title, note, status, fetched_at, cached, envelope: { extra: { result: envelope?.extra?.result } },
      })),
    }),
    valid: page => Array.isArray(page?.blocks) && page.blocks.every(b => b?.envelope?.extra?.result),
  },
  fetch: ({ query, ids, date }, { signal, refresh }) => withSignal(signal, () => backend.page(query, {
    ...(refresh ? { refresh: true } : {}),
    ...(date ? { blockArgs: Object.fromEntries(ids.map(id => [id, { date }])) } : {}),
  })),
  ttl: (page, { query, ids, date }) => {
    if (query === "shortline" && (!page.context || "error" in page.context)) return 0;
    // 指定了日子、本机服务标了定稿（进了复盘数据仓）：以后不会再变。没指定日子的（默认那天会换）照下面的规矩
    if (date && isFinal(page) && ids.every(id => { const panel = panelOf<{date?: string}>(page.blocks.find(block => block.id === id)); return panel.state === "done" && panel.result?.date === date; })) return FINAL_TTL;
    const panels = ids.map(id => panelOf<{date?: string}>(page.blocks.find(block => block.id === id)));
    let partial = false;
    for (const panel of panels) {
      if (panel.state !== "done" || !panel.result) return 0;
      const expectedDay = date ?? page.context?.review_date;
      if (expectedDay && panel.result.date !== expectedDay) return 0;
      if (incompleteReading(panel.result)) return 0;
      if (panel.status === "partial" || Object.values(panel.result).some(incompleteReading)) partial = true;
    }
    if (partial) return 60_000;
    return reviewTtl(date ?? page.context?.review_date, panels.every(p => p.state === "done" && p.settled !== false));
  },
});

function readMarketPage(query: string, ids: string[], date: string | undefined, refresh: boolean) {
  return shortlinePageQuery.read({ query, ids, date }, refresh);
}

/** 情绪四项那一页的读法：页面块 → 表头 + 面板 */
export function emotionOf(page: PageResult, date: string | undefined) {
  const ctx = page.context as (PageContext & { error?: string }) | null;
  const contextError = ctx && typeof ctx.error === "string" ? ctx.error : null;
  const def = contextError ? null : ctx?.review_date ?? ctx?.last_trading_day ?? null;
  const emotion = panelForDay<EmotionResult>(page.blocks.find((b) => b.id === "emotion"), date ?? def);
  // 这一屏在看哪一天:用户选的 > 端点算的那天 > 后端解析的默认那天;都拿不到就是 null,不拿本地日期顶上
  const day = date ?? (emotion.state === "done" ? emotion.result?.date : undefined) ?? def;
  return { head: { context: contextError ? null : ctx, contextError, day } as DayHead, emotion, defaultDay: def };
}

/** 取失败时的读法：表头带原因，面板写明没取到 */
export function emotionFailed(e: unknown, date: string | undefined) {
  return { head: { context: null, contextError: e instanceof Error ? e.message : String(e), day: date ?? null } as DayHead, emotion: failed(e) as Panel<EmotionResult>, defaultDay: null };
}

/** 一组块的读法：按同一天核对 */
export function blocksOf(page: PageResult, ids: string[], date: string): Record<string, Panel<unknown>> {
  return Object.fromEntries(ids.map((id) => [id, panelForDay(page.blocks.find((b) => b.id === id), date)]));
}
export const blocksFailed = (e: unknown, ids: string[]): Record<string, Panel<unknown>> => Object.fromEntries(ids.map((id) => [id, failed(e)]));

/** 第一步:业务日 + 情绪四项。`date` 不给 = 后端解析的默认那天 */
export async function loadEmotion(opts: { date?: string; refresh?: boolean }) {
  try {
    return emotionOf(await readMarketPage("shortline", ["emotion"], opts.date, !!opts.refresh), opts.date);
  } catch (e) {
    return emotionFailed(e, opts.date);
  }
}

/** 第二步:同一天的其余面板,各自回来各自显示 */
export type BlockQuery = "shortline_facts" | "shortline_themes" | "shortline_cycle" | "shortline_ladder" | "shortline_rotation";

export async function loadBlocks(query: BlockQuery, ids: string[], date: string, refresh: boolean): Promise<Record<string, Panel<unknown>>> {
  try {
    return blocksOf(await readMarketPage(query, ids, date, refresh), ids, date);
  } catch (e) {
    return blocksFailed(e, ids);
  }
}
