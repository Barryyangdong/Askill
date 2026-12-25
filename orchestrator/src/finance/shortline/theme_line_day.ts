/**
 * 后端各处要「那天的题材线」时都从这里取:AI 复盘和周报的资料、AI 助手的盘面速查、个股档案的题材位置、资讯和事件日历配的涨停只数。
 * 和页面同一份规则(./theme_lines.ts)、同一个窗口,说的主线才是同一条。
 */
import { fetchEndpoint, type ServiceContext } from "../../service.ts";
import { isFetching } from "../hand_fetch.ts";
import { pool } from "../schedule.ts";
import { tradeWindow } from "./history.ts";
import { lineTree, type LineTree } from "./theme_line_tree.ts";
import { buildLineBook, lineDayOf, missingDay, type LadderView, type LineBook, type LineRow } from "./theme_lines.ts";

/** 并线看近几个交易日的名单:和页面用同一个窗口(desktop 的 themeLineData.ts),线名和只数才一样 */
export const LINE_DAYS = 5;
export const LINE_LADDER = "cn_shortline_board_ladder";

export interface DayLines { date: string; book: LineBook; ladder: LadderView; tree: LineTree }
/** 排不出来时的原因。early = 开盘头一阵还没有涨停、涨停原因还没写,不是没取到;fetching = 正在取 */
export interface NoLines { why: string; early?: true; fetching?: true }

/** 那天的排行:收购、回购这类公司自己的事不算方向,票全在另一条线里的不单列(和题材页一样) */
export const rankedLines = (got: DayLines): LineRow[] => got.book.rows.filter((r) => !r.event && r.today > 0 && !r.inside);
/** 窗口里名单没取到的日子:少了它们,线名和「连续几天」可能和取全时不一样 */
export const missingDays = (got: DayLines): string[] => got.book.days.filter((d) => !d.available).map((d) => d.date);

/** 一个名字那天的涨停:线名说的是整条线(「机器人」连着「人形机器人」「机器人零部件」),被并掉的写法说它自己那几只 */
export interface LineCount { tag: string; limit_up: number; first: string | null; codes: string[] }
/** 那天有涨停的线和各种写法,多的在前 */
export function lineCounts({ book, date }: DayLines): LineCount[] {
  return book.all.flatMap((r) => {
    const f = r.today > 0 ? book.facts(r.tag, date) : null;
    return f ? [{ tag: r.tag, limit_up: f.count, first: f.first, codes: f.codes }] : [];
  });
}

/** 那天的连板天梯信封 → 天梯;日子对不上 = 没取到 */
export function ladderIn(envelope: unknown, day: string): LadderView | null {
  const got = (envelope as { extra?: { result?: { date?: string; ladder?: LadderView } } } | null)?.extra?.result;
  return got?.date === day ? got.ladder ?? null : null;
}

/** 近几天的天梯 → 最后那天的题材线。window 从早到晚,最后一个是要看的那天;ladders 一一对应,null = 没取到 */
export function linesOf(window: readonly string[], ladders: readonly (LadderView | null | undefined)[]): DayLines | NoLines {
  const date = window.at(-1)!, ladder = ladders[window.length - 1];
  if (!ladder?.available) return { why: "当天的连板天梯没取到" };
  if (ladder.reason_available === false) return { why: "当天的涨停原因没取到" };
  const book = buildLineBook(window.map((d, i) => ladders[i] ? lineDayOf(d, ladders[i]) : missingDay(d)));
  const tree = lineTree(book, ladder, {});
  return tree.themes.length ? { date, book, ladder, tree } : { why: "涨停原因里没有归得出来的题材" };
}

/** get = 某一天的天梯怎么取(默认有快照就用快照) */
export async function dayLines(ctx: ServiceContext, date: string, signal: AbortSignal, get: (day: string) => Promise<{ envelope: unknown }> =
  (day) => fetchEndpoint(ctx, { endpoint: LINE_LADDER, args: { date: day }, consistency: { mode: "prefer_cache" }, signal })): Promise<DayLines | NoLines> {
  const { window, gap } = await tradeWindow(ctx, date, LINE_DAYS, signal);
  // 只有当天一份名单时,「昨天几只」「连续几天」都说不了,线名也可能和页面不一样
  if (window.length < 2) return { why: gap ?? "列不出前几个交易日" };
  let early = false, fetching = false;
  const ladders = await pool(window, 3, async (day) => {
    try {
      const { envelope } = await get(day), ladder = ladderIn(envelope, day);
      if (day === date) early = (envelope as { extra?: { not_yet_published?: unknown } } | null)?.extra?.not_yet_published === true;
      return ladder;
    } catch (e) {
      if (signal.aborted) throw e;
      if (day === date) fetching = isFetching(e);
      return null;
    }
  });
  const got = linesOf(window, ladders);
  return "why" in got ? { ...got, ...(early ? { early } : {}), ...(fetching ? { fetching } : {}) } : got;
}
