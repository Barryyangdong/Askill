/**
 * 个股页（components/StockPage.tsx）的纯逻辑：进门落到哪只、哪个栏目，首屏读数，档案标签，消息合流，我在这只上的交易。
 *
 * ## 个股页是什么（2026-12-05 定位）
 * 一只票的档案页。别的页面按「一天」（盯盘、盘面、今日速览）、「一个题材」（题材页）、「一个人」（游资、选手）横着看市场；
 * 个股页竖着看一只票：把涨停池、连板天梯、题材树、龙虎榜、异动、快讯、公告、我的观察、我的交易里和这只有关的部分，按日子串起来。
 * - 它是「落点」不是「起点」：几乎所有入口都是在别的页面里点了一只股票名（先出抽屉，要细看再进整页）；只有「主动查一只」（⌘K、手机「个股」Tab）从这里开始。
 * - 它不另存数据、不另下判断：每个数都按代码从来源功能过滤出来，和来源页面同一份；每块都能点回来源页面。
 * - 它自己只拥有三样：K 线 / 分时图、把逐日读数串起来的「短线档案」、以一只票为输入的两个 AI 工具（深度研究、多空辩论）。
 * - 两层：抽屉回答「这是谁」（几秒，不离开当前页，J/K 换下一只）；整页回答「它怎么走到今天」（几分钟）。两层用同一份档案。
 *
 * 栏目顺序按这个分：前三个是程序读数（走势、短线档案、消息），后三个是深挖（财报和事件、深度研究、多空辩论）。
 */
import type { DossierAlert, StockDossier } from "../../../../../orchestrator/src/finance/contract/stock.ts";
import type { RunListItem } from "./backend.ts";
import type { JournalRow } from "./journal.ts";
import { normalizeMarketSymbol } from "./marketSymbol.ts";

export type StockTab = "chart" | "dossier" | "news" | "fundamentals" | "research" | "debate";
export type StockRoute = "workbench" | "research" | "debate";
export const TAB_KEYS: StockTab[] = ["chart", "dossier", "news", "fundamentals", "research", "debate"];
export const TAB_LABEL: Record<StockTab, string> = { chart: "走势", dossier: "短线档案", news: "消息", fundamentals: "财报和事件", research: "深度研究", debate: "多空辩论" };

/** 地址里的 ?tab=：旧的 overview（个股深挖的概览）就是现在的走势 */
export function tabFromParam(value: string | null): StockTab | null {
  if (value === "overview") return "chart";
  return TAB_KEYS.includes(value as StockTab) ? value as StockTab : null;
}

/** 上次看的那只和栏目（本机浏览器） */
export function readLastStock(raw: string | null): { symbol: string; tab: StockTab } {
  try {
    const value = JSON.parse(raw ?? "null") as { symbol?: unknown; tab?: unknown } | null;
    return { symbol: normalizeMarketSymbol(value?.symbol) ?? "", tab: tabFromParam(typeof value?.tab === "string" ? value.tab : null) ?? "chart" };
  } catch { return { symbol: "", tab: "chart" }; }
}

/** 进门落到哪只：地址 → 上次看的 → 最近访问的个股 → 自选第一只 */
export function landingSymbol(requested: string | null, last: string, recents: { kind: string; id: string }[], watch: string[]): string {
  return requested || last || normalizeMarketSymbol(recents.find(r => r.kind === "stock")?.id) || watch[0] || "";
}

/** 进门落到哪个栏目：地址 → /research、/debate 各自的栏目 → 上次的 */
export function landingTab(param: string | null, route: StockRoute, last: StockTab): StockTab {
  return tabFromParam(param) ?? (route === "research" ? "research" : route === "debate" ? "debate" : last);
}

/** 研究归档里这只最近一次运行 */
export function latestRunOf(runs: RunListItem[], symbol: string): RunListItem | null {
  return runs.filter(r => normalizeMarketSymbol(r.symbol) === symbol && !r.test_scenario)
    .sort((a, b) => String(b.started_at ?? "").localeCompare(String(a.started_at ?? "")))[0] ?? null;
}


// ---------------------------------------------------------------- 首屏读数

/** 距涨停 / 距跌停（%）：涨停价 ÷ 现价 − 1、1 − 跌停价 ÷ 现价；取不到 = null */
export function limitGap(q: { price: number | null; limit_up: number | null; limit_down: number | null } | undefined): { up: number | null; down: number | null } {
  const p = q?.price;
  if (p == null || !(p > 0)) return { up: null, down: null };
  return {
    up: q!.limit_up != null && q!.limit_up > 0 ? (q!.limit_up / p - 1) * 100 : null,
    down: q!.limit_down != null && q!.limit_down > 0 ? (1 - q!.limit_down / p) * 100 : null,
  };
}

// ---------------------------------------------------------------- 档案标签

export interface DossierChip { text: string; tone: "up" | "plain"; to?: string }
/** 页头下面的三个标签：近 20 日涨停次数（或此刻连板）、最近涨停所属题材的位置、最近一次上龙虎榜 */
export function dossierChips(d: StockDossier | null | undefined): DossierChip[] {
  if (!d) return [];
  const out: DossierChip[] = [];
  const n = d.window.length;
  if (d.streak) out.push({ text: `${d.date.slice(5)} ${d.streak}板`, tone: "up" });
  else if (d.limit_up_count) out.push({ text: `近 ${n} 日涨停 ${d.limit_up_count} 次`, tone: "up" });
  else out.push({ text: `近 ${n} 日没有涨停`, tone: "plain" });
  const t = d.themes[0];
  if (t) out.push({ text: `${d.theme_date && d.theme_date !== d.date ? `${d.theme_date.slice(5)} ` : ""}${t.tag} · 第 ${t.rank}${t.is_top ? " · 最高板" : ""}`, tone: "plain", to: `/shortline/themes?theme=${encodeURIComponent(t.tag)}&date=${d.theme_date ?? d.date}` });
  const dragon = d.dragon[0];
  if (dragon) out.push({ text: `${dragon.date.slice(5)} 龙虎榜`, tone: "plain" });
  return out;
}

// ---------------------------------------------------------------- 消息：异动 + 快讯 + 公告

export interface StockNewsRow {
  /** 「YYYY-MM-DD HH:MM」；公告只有日子，记成 00:00 */
  at: string;
  kind: "异动" | "快讯" | "公告";
  text: string;
  url: string | null;
}
/** 三样合成一条流，新的在前，去重；只要 since 以后的（含当天的公告） */
export function stockNews(input: {
  alerts: DossierAlert[];
  flashes: { time: string; title: string; url: string }[];
  filings: { date: string; title: string; url: string }[];
  since?: string; limit?: number;
}): StockNewsRow[] {
  const rows: StockNewsRow[] = [
    ...input.alerts.map((a) => ({ at: `${a.date} ${a.ts.slice(0, 5)}`, kind: "异动" as const, text: a.msg || a.kind, url: null })),
    ...input.flashes.map((f) => ({ at: f.time.slice(0, 16), kind: "快讯" as const, text: f.title, url: f.url || null })),
    ...input.filings.map((f) => ({ at: `${f.date.slice(0, 10)} 00:00`, kind: "公告" as const, text: f.title, url: f.url || null })),
  ];
  const order = { 异动: 0, 快讯: 1, 公告: 2 };
  const seen = new Set<string>();
  return rows
    .filter((r) => !input.since || r.at.slice(0, 10) >= input.since)
    .filter((r) => { const k = `${r.kind}|${r.at.slice(0, 10)}|${r.text}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => b.at.localeCompare(a.at) || order[a.kind] - order[b.kind])
    .slice(0, input.limit ?? 60);
}

// ---------------------------------------------------------------- 我在这只上的交易（只在本机页面上用）

export interface StockTradeRow {
  key: string; from: string; to: string | null; closed: boolean;
  hold_days: number | null; pct: number | null; pnl: number | null;
  playbook: string | null; as_planned: boolean | null;
}
/** 🔴 交易日志里这只的每一段持有（买到清仓算一段），新的在前。只给页面本机显示，不进页面上下文 */
export function stockTrades(rows: JournalRow[], symbol: string): StockTradeRow[] {
  return rows
    .filter((r) => r.kind === "episode" && r.episode && normalizeMarketSymbol(r.symbol) === symbol)
    .map((r) => ({
      key: r.key, from: r.episode!.first_buy, to: r.episode!.last_sell, closed: r.episode!.closed,
      hold_days: r.hold_days, pct: r.pnl_pct, pnl: r.realized_pnl, playbook: r.playbook, as_planned: r.as_planned,
    }))
    .sort((a, b) => b.from.localeCompare(a.from));
}
