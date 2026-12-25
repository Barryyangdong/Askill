/**
 * 「我的股票」总览：自选、持仓、观察条件、近期公司事件合成一张表，股票为行。
 *
 * 纯函数，界面在 components/MyStocksBoard.tsx。四个来源各自可能没取到：
 * 没取到的那一列写原因，不当成「没有」，也不显示 0。
 *
 * 持仓只在本机这张表里用：给 AI 的上下文（overviewAiContext）去掉只因持仓才出现的股票，
 * 也不带「持有」标记和盈亏（AGENTS.md 6.2）。
 */
import type { CalendarEvent } from "./calendar.ts";
import { KIND_META } from "./calendar.ts";

export interface OverviewQuote {
  name?: string; price: number | null; change_pct: number | null;
  limit_up?: number | null; limit_down?: number | null; quote_time?: string | null;
}
export interface OverviewHolding { symbol: string; name: string; shares: number; cost_total: number }
export interface OverviewPlan { id: string; symbol: string; status: string; due: string; statement: string }

export interface OverviewInput {
  watch: readonly string[];
  /** null = 持仓没取到 */
  holdings: readonly OverviewHolding[] | null;
  /** null = 观察条件没取到 */
  plans: readonly OverviewPlan[] | null;
  /** null = 事件还没取到或没取到 */
  events: readonly CalendarEvent[] | null;
  quotes: Readonly<Record<string, OverviewQuote | undefined>>;
  /** 行情完整取过一次了（成功失败都算）：之后还没有的才算「没取到」 */
  quotesSettled: boolean;
  /** 北京时间今天 YYYY-MM-DD */
  today: string;
  /** 代码 → 名称（自选里记下的名字），行情没回来时先用它 */
  nameOf?: (code: string) => string;
}

export interface OverviewRow {
  code: string;
  name: string;
  inWatch: boolean;
  held: boolean;
  price: number | null;
  changePct: number | null;
  /** 现价为空时的原因；还在取时为 null */
  quoteNote: string | null;
  /** 现价正好在涨跌停价上 */
  limit: "涨停" | "跌停" | null;
  /** 持有的浮动盈亏比例（%），算不出为 null，原因在 holdNote */
  holdPct: number | null;
  holdNote: string | null;
  /** 在观察中的计划条数 */
  plans: number;
  /** 最近一条观察条件的复核日 */
  nextDue: string | null;
  /** 今天起最近的公司事件 */
  nextEvent: { date: string; label: string; title: string } | null;
}

const round2 = (v: number) => Math.round(v * 100) / 100;

/** 持有盈亏%：与持仓页同一口径（(现价×数量 − 总成本) ÷ 总成本），总成本按移动加权平均 */
export function holdPnlPct(h: OverviewHolding, price: number | null): { pct: number | null; note: string | null } {
  if (price === null) return { pct: null, note: "没取到行情，比例算不出" };
  if (!(h.cost_total > 0)) return { pct: null, note: "总成本 ≤ 0，比例算不出" };
  return { pct: round2(((price * h.shares - h.cost_total) / h.cost_total) * 100), note: null };
}

const usablePrice = (q: OverviewQuote | undefined) =>
  q?.price != null && Number.isFinite(q.price) && q.price > 0 ? q.price : null;

/** 现价是不是正好在涨停价 / 跌停价上。09:25 前是集合竞价的撮合价，还会变，不算；没给涨跌停价的不算。 */
export function limitMark(q: OverviewQuote | undefined): OverviewRow["limit"] {
  const price = usablePrice(q);
  const hm = q?.quote_time?.match(/^\d{8}(\d{4})/)?.[1];
  if (price === null || (hm !== undefined && hm < "0925")) return null;
  const at = (p: number | null | undefined) => p != null && p > 0 && Math.abs(price - p) < 0.0005;
  return at(q?.limit_up) ? "涨停" : at(q?.limit_down) ? "跌停" : null;
}

export function buildOverview(input: OverviewInput): OverviewRow[] {
  const held = new Map<string, OverviewHolding>();
  for (const h of input.holdings ?? []) if (h.shares > 0) held.set(h.symbol, h);
  const pending = (input.plans ?? []).filter((p) => !p.status || p.status === "pending");
  // 顺序：自选原顺序在前，然后是只在持仓里的，最后是只有观察条件的
  const codes: string[] = [];
  const add = (c: string) => { if (c && !codes.includes(c)) codes.push(c); };
  input.watch.forEach(add);
  held.forEach((_h, c) => add(c));
  pending.forEach((p) => add(p.symbol));
  const watch = new Set(input.watch);

  return codes.map((code) => {
    const q = input.quotes[code];
    const price = usablePrice(q);
    const h = held.get(code);
    const hold = h ? holdPnlPct(h, price) : { pct: null, note: null };
    const mine = pending.filter((p) => p.symbol === code);
    const dues = mine.map((p) => p.due).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
    const next = (input.events ?? [])
      .filter((e) => e.symbol === code && KIND_META[e.kind].group === "company" && e.date >= input.today)
      .sort((a, b) => a.date.localeCompare(b.date))[0];
    return {
      code,
      name: q?.name || h?.name || input.nameOf?.(code) || code,
      inWatch: watch.has(code),
      held: !!h,
      price,
      changePct: price === null ? null : q?.change_pct ?? null,
      quoteNote: price !== null ? null : input.quotesSettled ? "没取到行情" : null,
      limit: limitMark(q),
      holdPct: hold.pct,
      holdNote: hold.note,
      plans: mine.length,
      nextDue: dues[0] ?? null,
      nextEvent: next ? { date: next.date, label: KIND_META[next.kind].label, title: next.title } : null,
    };
  });
}

export type OverviewScope = "all" | "watch" | "held" | "plan" | "event";
export const SCOPES: { key: OverviewScope; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "watch", label: "自选" },
  { key: "held", label: "持有" },
  { key: "plan", label: "有观察条件" },
  { key: "event", label: "30 天内有事" },
];

export function inScope(r: OverviewRow, scope: OverviewScope): boolean {
  if (scope === "watch") return r.inWatch;
  if (scope === "held") return r.held;
  if (scope === "plan") return r.plans > 0;
  if (scope === "event") return r.nextEvent !== null;
  return true;
}

/**
 * 给 AI 的总览：只因持仓才出现的股票整行不给；给出去的行也不带「持有」和盈亏。
 * 自选、观察条件、公开的公司事件可以给。
 */
export function overviewAiContext(rows: readonly OverviewRow[]): string {
  const shown = rows.filter((r) => r.inWatch || r.plans > 0);
  if (!shown.length) return "我的股票：还没有自选和观察条件。持仓按本产品规则不发给 AI。";
  const pct = (v: number | null) => (v == null ? "涨跌没取到" : `${v > 0 ? "+" : ""}${v}%`);
  return "我的股票（自选与观察条件，本地；持仓按规则不发给 AI）：\n" + shown.map((r) => [
    `${r.name}(${r.code})`,
    r.price === null ? (r.quoteNote ?? "行情还在取") : `现价${r.price} ${pct(r.changePct)}`,
    r.inWatch ? "自选" : "",
    r.plans ? `观察条件${r.plans}条${r.nextDue ? `，最近复核${r.nextDue}` : ""}` : "",
    r.nextEvent ? `近期${r.nextEvent.label} ${r.nextEvent.date}` : "",
  ].filter(Boolean).join(" ")).join("\n");
}

/** 观察条件台账记录 → 总览用的精简形 */
export function plansFromLedger(records: readonly Record<string, unknown>[]): OverviewPlan[] {
  return records.flatMap((r) => typeof r.symbol === "string" && r.symbol
    ? [{ id: String(r.id ?? ""), symbol: r.symbol, status: String(r.status ?? ""), due: String(r.due ?? ""), statement: String(r.statement ?? "") }]
    : []);
}
