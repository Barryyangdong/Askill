/**
 * 盯盘 · 竞价榜：集合竞价成交额前 N（默认 50），09:25 撮合后定格并落盘。
 *
 * - **09:15–09:25（撮合前）**：全市场扫描的腾讯报价在竞价时段带虚拟匹配价、匹配量和没匹配上的买量 / 卖量；
 *   这时按「虚拟匹配额 = 匹配价 × 匹配量 × 100」排，stage = "matching"，每轮扫描换一次，不落盘。
 * - **09:25–09:30（撮合后）**：报价里的成交额就是竞价成交额，按它排，stage = "fixed"，落盘到 `<数据根>/shortline/auction/<日期>.json`；
 *   09:30 以后一直读这份定格的。
 * - 腾讯五档没有「委买额」这个数：定格后的榜用竞价成交额，撮合前的榜用虚拟匹配额，并带未匹配量。
 * - 当天 09:25–09:30 程序没开着就没有定格的榜：收盘后可以用 tx_auction_open 按候选名单（当日成交额前若干 + 涨停股）补算一份，
 *   标 rebuilt（候选之外的票没算，是近似）。
 */
import fs from "node:fs";
import path from "node:path";

import { roundTo } from "./history.ts";
import type { MarketQuote } from "./market_scan.ts";
import { symbolOf } from "./theme_calc.ts";
import { writePrivateJson } from "./monitor_state.ts";

export interface AuctionRow {
  rank: number; code: string; name: string; price: number | null;
  /** 竞价涨跌幅 %（匹配价 ÷ 昨收 − 1） */
  pct: number | null;
  /** 定格后：竞价成交额；撮合前：虚拟匹配额（元） */
  amount_yuan: number;
  match_volume_lot: number | null; unmatched_buy_lot: number | null; unmatched_sell_lot: number | null;
}
export interface AuctionData {
  date: string; stage: "matching" | "fixed";
  /** 这份榜用的那轮扫描是什么时候扫完的 */
  as_of: string | null;
  rebuilt: boolean;
  basis: string;
  rows: AuctionRow[];
  /** 参与排序的票数 */
  sample: number;
  notes: string[];
}

export const BASIS_FIXED = "竞价成交额（09:25 撮合成交的金额）";
export const BASIS_MATCHING = "虚拟匹配额 = 匹配价 × 匹配量 × 100（撮合前，随时会变）";
export const BASIS_REBUILT = "竞价成交额（收盘后按候选名单从逐笔第一笔补算，候选之外的票没算）";

const hhmmss = (q: MarketQuote) => q.quote_time.slice(8);
const rank = (rows: Omit<AuctionRow, "rank">[], top: number): AuctionRow[] =>
  rows.sort((a, b) => b.amount_yuan - a.amount_yuan || a.code.localeCompare(b.code)).slice(0, top).map((r, i) => ({ rank: i + 1, ...r }));

/** 撮合前的榜：只收行情时间在 09:15–09:25 之间、带匹配量的票 */
export function auctionMatching(quotes: readonly MarketQuote[], day: string, top: number): { rows: AuctionRow[]; sample: number } {
  const ymd = day.replaceAll("-", "");
  const rows = quotes.flatMap((q): Omit<AuctionRow, "rank">[] => {
    const t = hhmmss(q), m = q.auction?.match ?? null;
    if (!q.quote_time.startsWith(ymd) || t < "091500" || t >= "092500" || q.price === null || !(q.price > 0) || m === null || !(m > 0)) return [];
    return [{ code: q.symbol.slice(2), name: q.name, price: q.price, pct: q.pct === null ? null : roundTo(q.pct, 2), amount_yuan: Math.round(q.price * m * 100),
      match_volume_lot: m, unmatched_buy_lot: q.auction?.unmatched_buy ?? null, unmatched_sell_lot: q.auction?.unmatched_sell ?? null }];
  });
  return { sample: rows.length, rows: rank(rows, top) };
}

/** 撮合后的榜：只收行情时间在 09:25–09:30 之间、有成交额的票 */
export function auctionFixed(quotes: readonly MarketQuote[], day: string, top: number): { rows: AuctionRow[]; sample: number } {
  const ymd = day.replaceAll("-", "");
  const rows = quotes.flatMap((q): Omit<AuctionRow, "rank">[] => {
    const t = hhmmss(q);
    if (!q.quote_time.startsWith(ymd) || t < "092500" || t >= "093000" || q.price === null || !(q.price > 0) || q.amount === null || !(q.amount > 0)) return [];
    return [{ code: q.symbol.slice(2), name: q.name, price: q.price, pct: q.pct === null ? null : roundTo(q.pct, 2), amount_yuan: Math.round(q.amount * 1e4),
      match_volume_lot: q.volume ?? null, unmatched_buy_lot: null, unmatched_sell_lot: null }];
  });
  return { sample: rows.length, rows: rank(rows, top) };
}

export const auctionFile = (dataRoot: string, day: string) => path.join(dataRoot, "shortline", "auction", `${day}.json`);
export function readAuction(dataRoot: string, day: string): AuctionData | null {
  try {
    const a = JSON.parse(fs.readFileSync(auctionFile(dataRoot, day), "utf8")) as AuctionData;
    return a && a.date === day && Array.isArray(a.rows) ? a : null;
  } catch { return null; }
}
/** 定格落盘。已经有一份更全的（参与排序的票更多）就不覆盖；补算的不覆盖盘中定格的 */
export function saveAuction(dataRoot: string, data: AuctionData): boolean {
  const have = readAuction(dataRoot, data.date);
  if (have && (have.sample >= data.sample || (!have.rebuilt && data.rebuilt))) return false;
  writePrivateJson(auctionFile(dataRoot, data.date), data);
  return true;
}

/** 收盘后补算：候选 = 当日成交额前若干 + 涨停股 */
export function auctionCandidates(quotes: readonly MarketQuote[], day: string, limitUps: readonly string[], n: number): string[] {
  const ymd = day.replaceAll("-", "");
  const byAmount = quotes.filter((q) => q.quote_time.startsWith(ymd) && q.amount !== null && !q.symbol.startsWith("bj"))
    .sort((a, b) => b.amount! - a.amount!).slice(0, n).map((q) => q.symbol);
  const prefix = (c: string) => { const s = symbolOf(c); return s && !s.startsWith("bj") ? s : ""; };
  return [...new Set([...byAmount, ...limitUps.map(prefix).filter(Boolean)])];
}
export function auctionRebuilt(day: string, opens: readonly { symbol: string; price: number; volume_lot: number; amount_yuan: number }[], quotes: ReadonlyMap<string, MarketQuote>, top: number, candidates: number, asOf: string): AuctionData {
  const rows = opens.filter((o) => o.amount_yuan > 0).map((o) => {
    const q = quotes.get(o.symbol);
    return { code: o.symbol.slice(2), name: q?.name ?? o.symbol.slice(2), price: o.price,
      pct: q?.last_close && q.last_close > 0 ? roundTo((o.price / q.last_close - 1) * 100, 2) : null, amount_yuan: Math.round(o.amount_yuan),
      match_volume_lot: o.volume_lot, unmatched_buy_lot: null, unmatched_sell_lot: null };
  });
  return { date: day, stage: "fixed", as_of: asOf, rebuilt: true, basis: BASIS_REBUILT, rows: rank(rows, top), sample: rows.length,
    notes: [`候选 ${candidates} 只（当日成交额前列 + 涨停股），取到竞价成交的 ${rows.length} 只；候选之外的票没算，北交所不在内`] };
}
