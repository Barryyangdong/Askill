/**
 * 个股页（components/StockPage.tsx）的纯逻辑：进门落到哪只、哪个栏目，首屏读数，档案标签，消息合流，我在这只上的交易。
 *
 * ## 个股页是什么（2026-12-05 定位）
 * 一只票的档案页。别的页面按「一天」（盯盘、盘面、今日速览）、「一个题材」（题材页）、「一个人」（游资、选手）横着看市场；
 * 个股页竖着看一只票：把涨停池、连板天梯、题材线、龙虎榜、异动、快讯、公告、我的观察、我的交易里和这只有关的部分，按日子串起来。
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
import { quoteDay } from "./homeDashboard.ts";
import { beijingHm, beijingToday, latestClosedDay, sessionPhaseNow, type CalendarFacts } from "./tradingCalendar.ts";
import { zhText } from "./zhText.ts";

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

/** 距涨停 / 距跌停那一格怎么写：已经封在涨停价 / 跌停价上就直说，不写「距涨停 0.00%」 */
export function limitGapText(gap: { up: number | null; down: number | null }): { up: string | null; down: string | null } {
  const at = (v: number | null) => v != null && v <= 0.005;
  return { up: at(gap.up) ? "已涨停" : null, down: at(gap.down) ? "已跌停" : null };
}

// ---------------------------------------------------------------- 带着日子打开时的读数

/**
 * 报价此刻说的是哪个交易日：今天是交易日且过了 09:00（竞价的价已经不是昨天的收盘）= 今天；
 * 否则是最近一个已收盘的交易日（周末、开盘前看到的还是上一个交易日的收盘和成交额）。
 */
export function quoteSessionDay(cal: CalendarFacts, now = new Date()): string | null {
  const phase = sessionPhaseNow(cal, now);
  if (phase === "trading" || (phase === "pre_open" && beijingHm(now) >= "09:00")) return beijingToday(now);
  return latestClosedDay(cal, now);
}

/**
 * 抽屉页头用报价还是用那天的收盘：没带日子，或带的那天就是报价此刻说的那个交易日，用报价（换手、成交额都是那天的）；
 * 更早的日子用日线里那天的收盘 —— 盘中翻看昨天的复盘时，不拿今天的现价顶替昨天的收盘。
 */
export const usesLiveQuote = (day: string | undefined, sessionDay: string | null): boolean => !day || (sessionDay != null && day >= sessionDay);

/**
 * 带着日子来开抽屉、开个股页时，要回看的是哪天。带的就是报价此刻说的那个交易日不算回看：盯盘的股票名带着今天，
 * 收盘后当天的复盘也带着当天，都和没带日子一样看此刻（现价、分时、研究和辩论都在）。更早的才是回看日。
 * 晚于今天的原样交回，由调用方说「无效」。
 */
export function lookBackDay(day: string | undefined, cal: CalendarFacts, now = new Date()): string | undefined {
  if (!day || day > beijingToday(now)) return day;
  return usesLiveQuote(day, quoteSessionDay(cal, now)) ? undefined : day;
}

/** 报价自己带的日期比要看的那天晚（日历没认出的开市日）：这份报价不是那天的 */
export function quoteAfter(quoteTime: string | null | undefined, day: string | undefined): boolean {
  const qd = quoteDay(quoteTime);
  return !!day && qd != null && qd > day;
}

export interface DayReading { date: string; close: number; prev: number | null; pct: number | null }
/**
 * 某一天的收盘读数：收盘价、前一根的收盘、涨跌幅。取那天或之前最近的一根（和抽屉里那张日 K 截到同一根；
 * 停牌、日线还没更新到那天时 date 会早于要看的那天，调用方照 date 写明）。更早没有日线 = null。
 * 日线是前复权的：那天之后除过权的话，价是复权后的价，涨跌幅不受影响。
 */
export function dayReading(bars: readonly { date: string; close: number }[] | undefined, day: string | undefined): DayReading | null {
  if (!bars?.length || !day) return null;
  let i = -1;
  for (let k = 0; k < bars.length; k++) if (bars[k]!.date.slice(0, 10) <= day) i = k;
  const bar = i < 0 ? null : bars[i]!;
  if (!bar || !(bar.close > 0)) return null;
  const prev = i > 0 && bars[i - 1]!.close > 0 ? bars[i - 1]!.close : null;
  return { date: bar.date.slice(0, 10), close: bar.close, prev, pct: prev == null ? null : (bar.close / prev - 1) * 100 };
}

// ---------------------------------------------------------------- 档案标签

/** 「12天6板」这类标签和连板数说的不是一回事：标签不是「N板」时把连板数补在后面，免得两个数并排没人解释 */
export function boardText(day: { label: string | null; boards: number | null }): string {
  const label = day.label ?? (day.boards ? `${day.boards}板` : "涨停");
  return day.boards && day.boards > 1 && label !== `${day.boards}板` ? `${label}（连 ${day.boards} 板）` : label;
}

/** 涨停原因拆成一个个词（源站用 + 连）；给的 tags 有就用 tags */
export function reasonTags(day: { reason: string | null; tags: string[] } | null | undefined): string[] {
  if (!day) return [];
  const tags = day.tags.length ? day.tags : (day.reason ?? "").split("+");
  return [...new Set(tags.map((t) => t.trim()).filter(Boolean))];
}

/** 题材当天的最高板：只有一只涨停的题材谈不上谁最高，另写「只有它涨停」 */
export const topOfTheme = (t: { is_top: boolean; limit_up: number }): boolean => t.is_top && t.limit_up > 1;

/** 同一位游资有几个席位上榜时合成一条净额（一个席位买、另一个卖，看的是他合起来进出多少），从大到小 */
export function seatNets(seats: readonly { name: string; net: number | null }[]): { name: string; net: number }[] {
  const by = new Map<string, number>();
  for (const s of seats) by.set(s.name, (by.get(s.name) ?? 0) + (s.net ?? 0));
  return [...by].map(([name, net]) => ({ name, net })).sort((a, b) => Math.abs(b.net) - Math.abs(a.net));
}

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
  if (t) out.push({ text: `${d.theme_date && d.theme_date !== d.date ? `${d.theme_date.slice(5)} ` : ""}${t.tag} · ${t.rank == null ? `涨停 ${t.limit_up}` : `第 ${t.rank}`}${topOfTheme(t) ? " · 最高板" : ""}`, tone: "plain", to: `/shortline/themes?theme=${encodeURIComponent(t.tag)}&date=${d.theme_date ?? d.date}` });
  const dragon = d.dragon[0];
  if (dragon) out.push({ text: `${dragon.date.slice(5)} 龙虎榜`, tone: "plain" });
  return out;
}

/** 价格写几位小数：至少两位（1531 → 1531.00），场内基金有三位的照写三位 */
export const priceDigits = (price: number | null | undefined): 2 | 3 =>
  price != null && Math.abs(price * 100 - Math.round(price * 100)) > 1e-6 ? 3 : 2;

// ---------------------------------------------------------------- 消息：异动 + 快讯 + 公告

export interface StockNewsRow {
  /** 「YYYY-MM-DD HH:MM」；公告只有日子，记成 00:00 */
  at: string;
  kind: "异动" | "快讯" | "公告";
  text: string;
  url: string | null;
  /** 同一天的急拉急跌收成的一行：里面逐条，新的在前 */
  more?: StockNewsRow[];
}

/** 档案最多带 50 条异动、新的在前（orchestrator stock_dossier.ts 的 ALERTS_MAX）：装满了，最早那天就可能不全 */
const ALERTS_FULL = 50;
/**
 * 同一天的急拉急跌收成一行。活跃票一天能有十几条，逐条列会把快讯、公告和封板开板挤到看不见（60 条里占了 50 条）；
 * 只有一两条的日子照旧逐条写。
 */
function foldSurges(alerts: DossierAlert[]): StockNewsRow[] {
  const row = (a: DossierAlert): StockNewsRow => ({ at: `${a.date} ${a.ts.slice(0, 5)}`, kind: "异动", text: zhText(a.msg || a.kind), url: null });
  const surge = (a: DossierAlert) => a.kind === "急拉" || a.kind === "急跌";
  const byDay = new Map<string, DossierAlert[]>();
  for (const a of alerts) if (surge(a)) byDay.set(a.date, [...(byDay.get(a.date) ?? []), a]);
  const out = alerts.filter((a) => !surge(a) || byDay.get(a.date)!.length < 3).map(row);
  const cutDay = alerts.length >= ALERTS_FULL ? alerts.map((a) => a.date).sort()[0]! : null;
  for (const [date, day] of byDay) {
    if (day.length < 3) continue;
    const more = [...day].sort((a, b) => b.ts.localeCompare(a.ts)).map(row);
    const count = (kind: string) => day.filter((a) => a.kind === kind).length;
    const said = date === cutDay ? `急拉急跌至少 ${day.length} 次`
      : ["急拉", "急跌"].filter(count).map((k) => `${k} ${count(k)} 次`).join("、");
    out.push({ ...more[0]!, text: `${said}，最近一次 ${more[0]!.text}`, more });
  }
  return out;
}

/** 三样合成一条流，新的在前，去重；只要 since 以后的（含当天的公告） */
export function stockNews(input: {
  alerts: DossierAlert[];
  flashes: { time: string; title: string; url: string }[];
  filings: { date: string; title: string; url: string }[];
  since?: string; limit?: number;
}): StockNewsRow[] {
  const rows: StockNewsRow[] = [
    ...foldSurges(input.alerts),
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
