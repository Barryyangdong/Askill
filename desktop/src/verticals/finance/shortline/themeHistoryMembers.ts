/**
 * 历史活跃股（纯函数，有单测）：窗口内各交易日归到这条题材线的涨停股，按代码合起来。
 * 名单就是题材线用的那几天（themeLineData 的 useLineBook 已经取好），不另外取数。
 */
import type { LineDay } from "../../../../../orchestrator/src/finance/shortline/theme_lines.ts";

export interface ThemeHistoryMember { code: string; name: string; lastHit: string; hitDays: number; maxBoards: number }
export interface ThemeHistoryResult { members: ThemeHistoryMember[]; missingDays: string[]; availableDays: string[] }

/** tags = 这条线的全部标签；days = 到样本日为止的交易日（升序）。最近涨停的在前，同一天的板数高的在前 */
export function reduceThemeHistory(tags: readonly string[], days: readonly LineDay[]): ThemeHistoryResult {
  const own = new Set(tags), members = new Map<string, ThemeHistoryMember>();
  const missingDays: string[] = [], availableDays: string[] = [];
  for (const day of [...days].reverse()) {
    if (!day.available) { missingDays.push(day.date); continue; }
    availableDays.push(day.date);
    // 有涨停股没拿到原因：这天可能少算，算有缺口
    if (day.unknown) missingDays.push(day.date);
    for (const stock of day.stocks) {
      if (!stock.tags.some(t => own.has(t))) continue;
      const known = members.get(stock.code);
      if (!known) members.set(stock.code, { code: stock.code, name: stock.name || stock.code, lastHit: day.date, hitDays: 1, maxBoards: stock.boards });
      else { known.hitDays++; known.maxBoards = Math.max(known.maxBoards, stock.boards); }
    }
  }
  return { members: [...members.values()].sort((a, b) => b.lastHit.localeCompare(a.lastHit) || b.maxBoards - a.maxBoards || a.code.localeCompare(b.code)), missingDays, availableDays };
}
