import { useQueries } from "@tanstack/react-query";
import { dailyTiersQuery } from "../lib/dailyReviewData.ts";
import { normalizeMarketSymbol } from "../lib/marketSymbol.ts";
import type { ReviewTiersResult } from "../lib/reviewTiers.ts";

export interface ThemeHistoryMember { code: string; name: string; lastHit: string; hitDays: number; maxBoards: number | null }
export interface ThemeHistoryResult { members: ThemeHistoryMember[]; missingDays: string[]; availableDays: string[] }

function validDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

export function historyDates(dates: readonly string[]): string[] {
  return [...new Set(dates.filter(validDate))].sort().reverse().slice(0, 10);
}

export function reduceThemeHistory(tag: string, dates: readonly string[], days: ReadonlyMap<string, ReviewTiersResult | null>): ThemeHistoryResult {
  const members = new Map<string, ThemeHistoryMember>();
  const missingDays: string[] = [], availableDays: string[] = [];
  for (const date of historyDates(dates)) {
    const day = days.get(date);
    if (!day || day.date !== date || day.total == null || (day.total > 0 && !day.groups.some(g => g.stocks.length))) {
      missingDays.push(date); continue;
    }
    availableDays.push(date);
    if (day.gaps.length) missingDays.push(date);
    const seen = new Set<string>();
    for (const stock of day.groups.flatMap(g => g.stocks)) {
      const code = normalizeMarketSymbol(stock.symbol);
      if (!code || !/^\d{6}$/.test(code) || !stock.tags.includes(tag)) continue;
      const existing = members.get(code);
      if (!existing) members.set(code, { code, name: stock.name || code, lastHit: date, hitDays: 1, maxBoards: stock.boards });
      else {
        if (!seen.has(code)) existing.hitDays++;
        if (stock.boards != null) existing.maxBoards = existing.maxBoards == null ? stock.boards : Math.max(existing.maxBoards, stock.boards);
      }
      seen.add(code);
    }
  }
  return { members: [...members.values()], missingDays, availableDays };
}

/** 某题材近 10 个交易日出现过的涨停股：逐日读涨停分档（同一份查询，和复盘页共用） */
export function useThemeHistoryMembers(tag: string, dates: readonly string[], enabled: boolean): ThemeHistoryResult & { loading: boolean } {
  const requested = historyDates(dates);
  const on = enabled && !!tag && requested.length > 0;
  const reads = useQueries({ queries: requested.map(date => ({ ...dailyTiersQuery.options(date), enabled: on })) });
  const loading = on && reads.some(r => r.isPending && r.fetchStatus !== "idle");
  if (!on || loading) return { members: [], missingDays: [], availableDays: [], loading };
  const days = new Map<string, ReviewTiersResult | null>(requested.map((date, i) => [date, reads[i]!.isError ? null : reads[i]!.data ?? null]));
  return { ...reduceThemeHistory(tag, requested, days), loading };
}
