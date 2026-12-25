/**
 * 题材轮动矩阵读的形状和口径。题材线怎么并、每天几只在 orchestrator/src/finance/shortline/theme_lines.ts（AI 复盘也用那一份）。
 */
import { LINE_RULE, type LineBook, type LineRow } from "../../../../../orchestrator/src/finance/shortline/theme_lines.ts";
import type { ThemeRotation } from "./types.ts";

/** 题材轮动矩阵的口径 */
export const ROTATION_CALIBER = `${LINE_RULE}
格子里的数是那天这条线的涨停只数，颜色越深越多；「当日排名」只在不属于别的线的题材之间排，并列同名次。
「连续 N 天」数到复盘日为止每天都有涨停；「隔 k 天回流」是中间断了 k 天又有；「新出现」是窗口里这天才第一次有。
某天的涨停名单或涨停原因没取到，那一列画「—」，按缺数处理（不是 0），跨过它的连续和回流都会注明说不准；有涨停股缺原因的那天，没出现的题材也画「—」，出现的只数是下限。北交所的涨停股没有涨停原因，不算进任何题材。`;

/** 矩阵读的形状：和后端轮动一样，行换成题材线 */
export interface LineMatrix {
  date: string; days: number; settled?: boolean;
  rotation: Omit<ThemeRotation, "themes"> & { themes?: LineRow[] };
}

/** 那天的名单还在取（不是没取到，过一会儿自己补上） */
export const WAITING = "还在取";

/** 排行 → 矩阵。whyOf = 某天没有名单时写什么（还在取 / 没取到的原因） */
export function lineMatrix(book: LineBook, settled: boolean | undefined, whyOf: (date: string) => string): LineMatrix {
  const last = book.days.at(-1)!;
  return { date: last.date, days: book.dates.length, settled, rotation: last.available ? {
    available: true, dates: book.dates, themes: book.rows, tag_count: new Set(book.days.flatMap(d => d.stocks.flatMap(s => s.tags))).size,
    days: book.days.map(d => ({ date: d.date, available: d.available, limit_up: d.total, unknown: d.unknown, ...(d.available ? {} : { reason: whyOf(d.date) }) })),
    missing_days: book.days.filter(d => !d.available).map(d => d.date), partial_days: book.days.filter(d => d.available && d.unknown).map(d => d.date),
  } : { available: false, reason: whyOf(last.date) } };
}
