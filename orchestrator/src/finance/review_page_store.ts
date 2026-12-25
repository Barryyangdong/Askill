/**
 * 复盘各屏(整屏查询)的存取:接在 FINANCE_PAGE_CONTEXT.store 上,由服务层的 pageQuery 在取数前后调用。
 *
 * 为什么要有:盘面(review_*)和情绪复盘各块(shortline*)是整屏查询,不是视图,原来套不上数据仓 ——
 * 往日的读数每次打开都要按端点缓存重新拼(涨停情绪、指数趋势这几个端点只缓存 5–15 分钟,过期就现取),
 * 今天收盘后到 16:00 之间每个请求都现取。
 *
 * - 定稿的日子(这一屏最晚那块到了定稿时刻,见 review_archive.ts 的 SETTLE_HM)先读数据仓:齐的直接回,带 archive_final。
 * - 今天还没进仓的:读后台常备算好的(review_today.ts),不现取。
 * - 盘中「看今天」(market_snapshot / review_pulse 的 live)也读常备,常备在交易时段每 90 秒算一轮。
 * - 都没有才照常取数;取完了到了定稿时刻、而且齐了就进仓(后台补数尽力算出的不齐结果先存一阵,和视图同一套规矩)。
 * - 回给页面的上下文(在看哪一天、为什么、此刻时段)一律换成这一次现解析的,存着的只有各块读数。
 * - 只存全市场的公开读数:这些屏没有任何人的持仓、自选、成交。
 */
import type { PageStoreRequest } from "../plugin.ts";
import type { PageBlockResult, PageResult, ServiceContext } from "../service.ts";
import { bindReviewPageStore } from "./page_queries.ts";
import { daySettled, isRecomputing, PARTIAL_PAST_MS, PARTIAL_TODAY_MS, readArchive, readComplete, readStored, settleHmOf, writeArchive, writePartial } from "./review_archive.ts";
import { LIVE_MAX_AGE_MS, servedToday } from "./review_today.ts";
import { clockOf } from "./shortline/intraday.ts";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 按日期进仓的整屏查询 → 数据仓里的面板名 */
export const PAGE_ARCHIVE_IDS: Readonly<Record<string, string>> = Object.fromEntries([
  "review", "review_summary", "review_limits", "review_breadth", "review_trend", "review_indicators", "review_funds",
  "shortline", "shortline_facts", "shortline_cycle", "shortline_ladder", "shortline_themes", "shortline_rotation",
].map((q) => [q, `page_${q}`]));
/** 盘中「看今天」读常备的整屏查询(只有 live 看法) */
export const PAGE_LIVE_IDS: Readonly<Record<string, string>> = { market_snapshot: "page_market_snapshot", review_pulse: "page_review_pulse" };
export const LIVE_MODE = "live";

/** 这一次在看哪一天:各块给的日期(只许改日期)一致就用它,没给就用上下文解析出的那天 */
export function pageDay(req: Pick<PageStoreRequest, "blockArgs" | "inject">): string | undefined {
  const given = new Set(Object.values(req.blockArgs).map((a) => a.date).filter((d): d is string => typeof d === "string"));
  if (given.size > 1) return undefined;
  const day = given.size ? [...given][0] : req.inject.date;
  return typeof day === "string" && DAY_RE.test(day) ? day : undefined;
}

/** 存取用的参数:就是那一天(各屏只开放日期一个参数) */
export const pageKey = (day: string): Record<string, string> => ({ date: day });
export const liveKey = (day: string): Record<string, string> => ({ date: day, mode: LIVE_MODE });

// ---------------------------------------------------------------- 「齐了」

/** 两融、国债收益率、指数估值各按自己的节奏发布:截到之前某天也算定稿(业务日核对见 review_business_day.ts) */
const PUBLISHED = new Set(["margin", "valuation", "bond"]);

/** 这几块的新旧两份留哪份:截到的日子更近的;同一天的留条数多的(两融回看时只剩逐日那几列) */
export function newerPublished(was: PageBlockResult | undefined, now: PageBlockResult, day: string): PageBlockResult {
  if (!was || typeof was.business_date !== "string" || was.business_date > day) return now;
  const got = typeof now.business_date === "string" ? now.business_date : "";
  const size = (b: PageBlockResult) => (Array.isArray(b.envelope?.evidence) ? b.envelope.evidence.length : 0);
  return was.business_date > got || (was.business_date === got && size(was) > size(now)) ? was : now;
}

/**
 * 重算、刷新往日的一屏时,估值、国债这类只给最新一天的读数已经走到后面去了,再也取不到那天的:
 * 仓里存过的留下来,不让「包含之后的观测」盖掉它。
 */
export function keepPublished(stored: unknown, page: PageResult, day: string): PageResult {
  const was = (stored as PageResult | undefined)?.blocks;
  if (!Array.isArray(was)) return page;
  return { ...page, blocks: page.blocks.map((b) => (PUBLISHED.has(b.id) ? newerPublished(was.find((x) => x.id === b.id), b, day) : b)) };
}

function reviewBlockFinal(b: PageBlockResult, day: string): boolean {
  if (b.status === "ok" && b.business_date === day) return true;
  if (!PUBLISHED.has(b.id)) return false;
  if ((b.status === "ok" || b.status === "partial") && typeof b.business_date === "string" && b.business_date <= day) return true;
  // 往日的两融、估值序列里已经有那天之后的观测:那天的值永远核对不出来(不是没取到),也算定论
  return b.status === "missing" && b.error === `该指标包含 ${day} 之后的观测，无法核验本次复盘值。`;
}

const obj = (x: unknown): Record<string, unknown> | null => (x && typeof x === "object" && !Array.isArray(x) ? x as Record<string, unknown> : null);
/** 读数自己说没取全(和页面 shortline/api.ts 的 incompleteReading 同一口径) */
const incompleteReading = (x: unknown) => { const r = obj(x); return !!r && (r.available === false || r.partial === true); };

function shortlineBlockFinal(b: PageBlockResult, day: string): boolean {
  if (b.status !== "ok") return false;
  const result = obj(obj(b.envelope?.extra)?.result);
  if (!result || result.date !== day || result.settled === false) return false;
  return !incompleteReading(result) && !Object.values(result).some(incompleteReading);
}

/** 这一屏是不是那天收盘定稿、齐了的 */
export function pageFinal(query: string, page: PageResult, day: string): boolean {
  if (!page.blocks.length) return false;
  if (query.startsWith("shortline")) return page.blocks.every((b) => shortlineBlockFinal(b, day));
  const c = page.context;
  if (!c || c.review_date !== day || c.live || !c.session_phase || c.session_phase === "unknown") return false;
  return page.blocks.every((b) => reviewBlockFinal(b, day));
}

// ---------------------------------------------------------------- 存取

const withContext = (page: unknown, req: PageStoreRequest): PageResult => ({ ...(page as PageResult), context: req.context ? { ...req.context } : null });

export function makeReviewPageStore(now: () => Date = () => new Date()): NonNullable<import("../plugin.ts").PageContextDef["store"]> {
  return {
    read(ctx: ServiceContext, req: PageStoreRequest): PageResult | undefined {
      const at = now();
      if (req.mode === LIVE_MODE) {
        const id = PAGE_LIVE_IDS[req.query];
        const day = req.inject.date;
        if (!id || req.context?.live !== true || typeof day !== "string" || req.refresh) return undefined;
        const warm = servedToday(ctx, id, liveKey(day), at.getTime(), LIVE_MAX_AGE_MS);
        return warm === undefined ? undefined : withContext(warm, req);
      }
      if (req.mode !== undefined || isRecomputing()) return undefined;
      const id = PAGE_ARCHIVE_IDS[req.query];
      const day = id && pageDay(req);
      if (!id || !day) return undefined;
      const settled = daySettled(day, at, settleHmOf(id));
      if (settled && !req.refresh) {
        const hit = readComplete(ctx, id, pageKey(day));
        if (hit !== undefined) return { ...withContext(hit, req), archive_final: true };
      }
      const warm = servedToday(ctx, id, { ...pageKey(day), ...(req.refresh ? { refresh: "1" } : {}) }, at.getTime());
      if (warm !== undefined) return withContext(warm, req);
      // 后台补数只认齐了的:尽力版要重算
      if (settled && !req.refresh && !ctx.fetchTimeoutFloorMs) {
        const partial = readArchive(ctx, id, pageKey(day), at.getTime());
        if (partial !== undefined) return withContext(partial, req);
      }
      return undefined;
    },
    write(ctx: ServiceContext, req: PageStoreRequest, fetched: PageResult): PageResult {
      let page = fetched;
      if (req.mode !== undefined) return page;
      const id = PAGE_ARCHIVE_IDS[req.query];
      const day = id && pageDay(req);
      if (!id || !day) return page;
      const at = now();
      if (!daySettled(day, at, settleHmOf(id))) return page;
      if (page.blocks.some((b) => PUBLISHED.has(b.id))) page = keepPublished(readStored(ctx, id, pageKey(day)), page, day);
      if (pageFinal(req.query, page, day)) {
        writeArchive(ctx, id, pageKey(day), page);
        return { ...page, archive_final: true };
      }
      if (ctx.fetchTimeoutFloorMs) writePartial(ctx, id, pageKey(day), page, at.getTime() + (day < clockOf(at).day ? PARTIAL_PAST_MS : PARTIAL_TODAY_MS));
      return page;
    },
  };
}

bindReviewPageStore(makeReviewPageStore());
