/** 私有日志与公开行情只在这次打开的页面里相交。交集不给助手，也不存进浏览器存储或服务端缓存。 */
import { mean, pyRound, sum } from "../../../../../orchestrator/src/finance/journal/num.ts";
import type { JournalRow } from "../lib/journal.ts";
import { importReview } from "./importReviewModel.ts";

export const moods = { ice: "冰点", cold: "低迷", neutral: "中性", warm: "活跃", hot: "高潮" } as const;
export interface EntryContext {
  key: string; date: string; prev_date: string | null; prev_mood: keyof typeof moods | null;
  prev_emotion_index: number | null; prev_pct: number | null; prev_5d_pct: number | null;
  prev_lb: number | null; prev_zt: boolean | null; prev_zb: boolean | null;
  prev_zt_count: number | null; prev_max_lb: number | null; prev_zb_rate: number | null; prev_up_ratio: number | null;
  first_open: number | null; first_prev_close: number | null; first_limit_up: number | null; gap: string | null;
}
export interface EntryView { available: boolean; reason?: string; note: string; rows: EntryContext[] }
export interface SignalMatch { id: string; name: string; hash: string; rank: number }
export interface TradingSignals {
  start: string; end: string; count: number;
  /** null 表示没有这一交易日的公开对照资料，不能归到「没有入选」。 */
  lookup: (date: string, symbol: string) => { previous: string; hits: SignalMatch[] } | null;
}

export type Closed = ReturnType<typeof importReview>["complete"][number];
export type ProfilePeriod = "batch" | "year" | "all" | string;

/** 取历史上最后一次真实买入为锚点，旧交割单也可直接查看完整一年。按入场日归组，跨年卖出仍跟随这轮交易。 */
export function periodRange(rows: readonly JournalRow[], period: ProfilePeriod) {
  const dates = rows.flatMap(r => r.episode?.fills.some(f => f.type === "buy") ? [r.date] : []).sort();
  const end = dates.at(-1) ?? "";
  const years = Array.from(new Set(dates.map(d => d.slice(0, 4)))).reverse();
  const from = new Date((end || "2000-01-01") + "T00:00Z");
  const month = from.getUTCMonth();
  from.setUTCFullYear(from.getUTCFullYear() - 1);
  // 2 月 29 日移到上一年时 JS 会自然滚到 3 月 1 日。
  if (from.getUTCMonth() === month) from.setUTCDate(from.getUTCDate() + 1);
  if (period === "year" && end) return { start: from.toISOString().slice(0, 10), end, years };
  if (/^\d{4}$/.test(period)) return { start: period + "-01-01", end: period + "-12-31", years };
  return { start: dates[0] ?? "", end, years };
}

const positive = (n: number | null | undefined): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

function entryPattern(row: JournalRow, market: EntryContext | undefined) {
  const buys = row.episode!.fills.filter(f => f.type === "buy");
  const initial = buys.filter(f => f.date === row.date);
  const avg = initial.length ? sum(initial.map(f => f.price * f.shares)) / sum(initial.map(f => f.shares)) : null;
  const pc = market?.first_prev_close;
  const limit = market?.first_limit_up;
  const relative = positive(pc) && positive(avg) ? pyRound(100 * (avg / pc - 1), 2) : null;
  const opened = market?.first_open;
  const fromOpen = positive(opened) && positive(avg) ? pyRound(100 * (avg / opened - 1), 2) : null;
  const atLimit = positive(limit) && initial.some(f => Math.abs(f.price - limit) < 0.000001);
  const prev = market?.prev_date && market.prev_date < row.date ? market : null;
  let board = "板位未知";
  if (prev?.prev_zt === true && positive(prev.prev_lb)) board = prev.prev_lb === 1 ? "首板次日" : "连板次日";
  else if (prev?.prev_zb && prev.prev_zt === false) board = "炸板次日";
  else if (prev?.prev_zt === false && prev.prev_zb === false) board = "前日未触板";
  const price = atLimit ? "涨停价有成交" : relative === null ? "价位未知"
    : relative > 0 ? "前收上方买入" : relative < 0 ? "前收下方买入" : "接近前收买入";
  // 「前日板位」与「当日成交位置」是独立的事实。不用买入日最高价、收盘结果或这轮盈亏反推意图。
  const pattern = atLimit ? price : ["首板次日", "连板次日", "炸板次日"].includes(board) ? board
    : relative !== null ? price : "资料不足";
  const mood = prev?.prev_mood ? moods[prev.prev_mood] : undefined;
  const five = prev?.prev_5d_pct;
  const trend = five == null ? "走势未知" : five > 0 ? "前五日上涨" : five < 0 ? "前五日下跌" : "前五日持平";
  const behavior = buys.some(f => f.date > row.date) ? "跨日再买" : initial.length > 1 ? "首日多笔买入" : "单笔买入";
  const sells = row.episode!.fills.filter(f => f.type === "sell");
  const exit = new Set(sells.map(f => f.date)).size > 1 ? "分日卖出" : "同一日卖完";
  return { pattern, board, price, trend, behavior, exit, relative, fromOpen, initial: initial.length, mood: mood ?? "情绪未知" };
}

function interpret(row: Closed, market: EntryContext | undefined, signals: TradingSignals | null) {
  if (market?.date !== row.date || (market.prev_date && market.prev_date >= row.date)) market = undefined;
  const signal = signals?.lookup(row.date, row.symbol) ?? null;
  const conflict = !!(market?.prev_date && signal && signal.previous !== market.prev_date);
  return { row, market, ...entryPattern(row, market), signal: conflict ? null : signal, conflict };
}
export type PatternItem = ReturnType<typeof interpret>;

export function measures(items: PatternItem[]) {
  const values = items.map(i => i.row.pnl_pct);
  const gains = values.filter(v => v > 0), losses = values.filter(v => v < 0);
  const n = gains.length + losses.length;
  return {
    items, count: items.length, rate: n ? pyRound(gains.length / n, 3) : null,
    avg: values.length ? pyRound(mean(values), 2) : null,
    avgGain: gains.length ? pyRound(mean(gains), 2) : null,
    avgLoss: losses.length ? pyRound(mean(losses), 2) : null,
    net: items.length ? pyRound(sum(items.map(i => i.row.realized_pnl)), 2) : null,
  };
}

export const dimensions = {
  pattern: "入场模式", tactic: "预设战法", mood: "前日情绪", pairing: "模式与情绪", board: "前日板位", trend: "前五日走势",
  price: "成交位置", behavior: "买入节奏", exit: "卖出节奏", playbook: "我的标注", month: "入场月份",
};
export type Dimension = keyof typeof dimensions;

function labels(i: PatternItem, d: Dimension) {
  switch (d) {
    case "tactic": return !i.signal ? ["对照缺失"] : i.signal.hits.length ? i.signal.hits.map(h => h.name) : ["未重合"];
    case "playbook": return [i.row.playbook || "未标注"];
    case "pairing": return [i.pattern + " · " + i.mood];
    case "month": return [i.row.date.slice(0, 7)];
    default: return [i[d]];
  }
}

export function breakdown(items: PatternItem[], d: Dimension) {
  const groups = new Map<string, PatternItem[]>();
  for (const item of items) for (const name of new Set(labels(item, d))) {
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(item);
  }
  return [...groups].map(([label, list]) => ({ label, ...measures(list) })).sort((a, b) =>
    d === "month" ? b.label.localeCompare(a.label) : b.count - a.count || a.label.localeCompare(b.label, "zh-CN"));
}

export function tradeProfile(rows: readonly JournalRow[], entries: EntryContext[], signals: TradingSignals | null,
  period: ProfilePeriod, batch?: string[]) {
  const isBatch = period === "batch" && !!batch;
  const range = periodRange(rows, period);
  const inRange = isBatch ? rows : rows.filter(r => r.date >= range.start && r.date <= range.end);
  const ids = isBatch ? batch : inRange.flatMap(r => r.episode?.trade_ids ?? []);
  const review = importReview(inRange, ids);
  const context = new Map(entries.map(e => [e.key, e]));
  const items = review.complete.map(r => interpret(r, context.get(r.key), signals)).sort((a, b) => b.row.date.localeCompare(a.row.date));
  const patterns = breakdown(items, "pattern").filter(g => g.label !== "资料不足");
  const matched = items.filter(i => i.signal?.hits.length).length;
  const covered = items.filter(i => i.signal).length;
  const fees = items.map(i => i.row.episode!.fees);
  const allFees = fees.length && fees.every((f): f is number => f !== null && Number.isFinite(f)) ? pyRound(sum(fees), 2) : null;
  const byMood = breakdown(items, "mood").filter(g => g.label !== "情绪未知");
  const meaningful = patterns.filter(g => g.count >= 10);
  const weak = meaningful.filter(g => g.label !== patterns[0]?.label && g.avg !== null && g.avg < 0).sort((a, b) => a.avg! - b.avg!)[0];
  const risingLoss = items.filter(i => positive(i.row.episode!.gross_pnl) && i.row.realized_pnl < 0).length;
  const dates = isBatch ? review.matched.map(r => r.date).sort() : [];
  return {
    ...measures(items), review, range: isBatch ? { ...range, start: dates[0], end: dates.at(-1) } : range,
    recognized: patterns.reduce((n, g) => n + g.count, 0), matched, covered, allFees,
    withMood: byMood.reduce((n, g) => n + g.count, 0),
    untagged: items.filter(i => !i.row.playbook).length,
    top: patterns[0], weak, risingLoss,
    conflict: items.some(i => i.conflict),
  };
}
export type Profile = ReturnType<typeof tradeProfile>;
