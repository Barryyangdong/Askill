/**
 * 回测报告里最大的一块——样本明细——在服务端筛选、排序、分页，CSV 也在这里一次生成；
 * 另外给出「对比上一次」要用的那几块（不带样本和曲线）。战法报告和模式报告共用，各给一份 SampleSpec。
 *
 * 页面首屏只取统计、曲线和各表（`run_get` / `mode_run_get` 带 `samples: false`），明细一页一页另取：
 * 一份模式报告有几 MB，绝大部分是样本。
 *
 * 🔴 取不到的值（null、NaN、空串）不论升序降序都排最后；值一样的按原来的先后（和页面别处的表格排序同一套规矩）。
 * 🔴 CSV 里 = + - @ 开头的文字前面加单引号，电子表格不把它当公式算。
 */
import { ServiceError } from "../service.ts";

type Row = Record<string, unknown>;
export type SortValue = number | string | null | undefined;
export interface SampleQuery { filter: string; sort: { key: string; dir: "asc" | "desc" } | null; page: number; size: number }
export interface StatusCount { key: string; label: string; count: number }
export interface SamplePage {
  /** 不筛选时一共多少条 */
  total_all: number;
  counts: StatusCount[];
  /** 当前筛选下多少条 */
  total: number;
  page: number; pages: number; size: number;
  /** 这一页是第几条到第几条（从 1 数）；没有行时都是 0 */
  from: number; to: number;
  rows: Row[];
}
export interface SampleSpec {
  sortKeys: readonly string[];
  value(row: Row, key: string): SortValue;
  counts(rows: readonly Row[], report: Row): StatusCount[];
  csvHead(report: Row): string[];
  csvRow(row: Row, report: Row): (string | number | null | undefined)[];
  /** 给页面的那一页补上显示文字（买入时刻、触发的买点组、题材）；原字段不动 */
  decorate(row: Row, report: Row): Row;
}

export const PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const isObj = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);
const bad = (message: string): never => { throw new ServiceError("bad_request", message); };

export function samplesOf(report: Row | null): Row[] {
  return report && Array.isArray(report.samples) ? (report.samples as unknown[]).filter(isObj) : [];
}

/** 页面交来的筛选、排序、页码：不认识的排序列、离谱的页码直接拒绝，不悄悄换成默认 */
export function parseQuery(body: Row, spec: SampleSpec): SampleQuery {
  const filter = body.filter === undefined || body.filter === null ? "all" : body.filter;
  if (typeof filter !== "string" || !/^[A-Za-z0-9_:-]{1,64}$/.test(filter)) bad("去向筛选无效");
  let sort: SampleQuery["sort"] = null;
  if (body.sort !== undefined && body.sort !== null) {
    const s = isObj(body.sort) ? body.sort : bad("排序无效");
    if (typeof s.key !== "string" || !spec.sortKeys.includes(s.key)) bad("这一列不能排序");
    if (s.dir !== "asc" && s.dir !== "desc") bad("排序方向只能是 asc 或 desc");
    sort = { key: s.key as string, dir: s.dir as "asc" | "desc" };
  }
  const int = (v: unknown, lo: number, hi: number, fallback: number, what: string): number => {
    if (v === undefined || v === null) return fallback;
    if (!Number.isInteger(v) || (v as number) < lo || (v as number) > hi) bad(`${what}要在 ${lo} 到 ${hi} 之间`);
    return v as number;
  };
  return { filter: filter as string, sort, page: int(body.page, 1, 1_000_000, 1, "页码"), size: int(body.size, 10, MAX_PAGE_SIZE, PAGE_SIZE, "每页条数") };
}

const missing = (v: SortValue) => v == null || v === "" || (typeof v === "number" && !Number.isFinite(v));

export function sortRows<T>(rows: readonly T[], sort: SampleQuery["sort"], value: (row: T, key: string) => SortValue): T[] {
  if (!sort) return [...rows];
  const sign = sort.dir === "asc" ? 1 : -1;
  return rows
    .map((row, i) => ({ row, i, v: value(row, sort.key) }))
    .sort((a, b) => {
      const am = missing(a.v), bm = missing(b.v);
      if (am || bm) return am && bm ? a.i - b.i : am ? 1 : -1;
      const c = typeof a.v === "number" && typeof b.v === "number" ? a.v - b.v : String(a.v).localeCompare(String(b.v), "zh-CN");
      return c ? c * sign : a.i - b.i;
    })
    .map((x) => x.row);
}

function selected(report: Row, spec: SampleSpec, q: Pick<SampleQuery, "filter" | "sort">): { all: Row[]; rows: Row[] } {
  const all = samplesOf(report);
  const kept = q.filter === "all" ? all : all.filter((s) => s.status === q.filter);
  return { all, rows: sortRows(kept, q.sort, spec.value) };
}

/** 一页样本。页码超出范围时落到最后一页（筛选一换，行数就变了） */
export function pageSamples(report: Row, spec: SampleSpec, q: SampleQuery): SamplePage {
  const { all, rows } = selected(report, spec, q);
  const pages = Math.max(1, Math.ceil(rows.length / q.size));
  const page = Math.min(q.page, pages);
  const start = (page - 1) * q.size;
  const slice = rows.slice(start, start + q.size);
  return {
    total_all: all.length, counts: spec.counts(all, report), total: rows.length, page, pages, size: q.size,
    from: slice.length ? start + 1 : 0, to: start + slice.length, rows: slice.map((r) => spec.decorate(r, report)),
  };
}

/** 含逗号、引号、换行的字段加引号，引号写两遍；= + - @ 开头的文字前面加单引号 */
export function csvField(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** 按当前筛选和排序的全部行。带 BOM、CRLF 换行：Excel 直接打开不乱码 */
export function samplesCsv(report: Row, spec: SampleSpec, q: Pick<SampleQuery, "filter" | "sort">): { csv: string; rows: number } {
  const { rows } = selected(report, spec, q);
  const lines = [spec.csvHead(report).map(csvField).join(",")];
  for (const r of rows) lines.push(spec.csvRow(r, report).map(csvField).join(","));
  return { csv: `﻿${lines.join("\r\n")}\r\n`, rows: rows.length };
}

/** 文件名里不能有的字符换成下划线 */
export const CSV_NAME_RE = /[\\/:*?"<>|\s]+/g;

// ---------------------------------------------------------------- 战法报告的样本

const TACTIC_ORDER = ["counted", "holding", "limit_open", "no_trigger", "no_minute", "halted", "no_buy_data", "ex_right"];

/** 买入时刻：契约里是 HHMM 的整数（932），写成 09:32；开盘 / 收盘买的没有 */
export function hhmm(v: unknown): string | null {
  const n = num(v);
  if (n === null || n < 0) return null;
  const t = String(Math.trunc(n)).padStart(4, "0");
  return `${t.slice(0, 2)}:${t.slice(2)}`;
}

/** 触发的是第几组买点（从 0 数）→「第 2 组「均价线上放量走强」」；组名取自那条战法的 buy_groups */
export function buyGroupLabel(index: unknown, tactic: unknown): string | null {
  const i = num(index);
  if (i === null) return null;
  const groups = isObj(tactic) && Array.isArray(tactic.buy_groups) ? (tactic.buy_groups as unknown[]) : [];
  const g = groups[i];
  const name = isObj(g) && typeof g.name === "string" && g.name ? `「${g.name}」` : "";
  return `第 ${i + 1} 组${name}`;
}
const themeOf = (s: Row): string | null => str(s.theme) ?? (Array.isArray(s.themes) && s.themes.length ? (s.themes as unknown[]).map(String).join("、") : null);
const TIER_STATUS: Record<string, string> = { done: "已了结", holding: "还在持有", ex_right: "除权剔除" };
const holdsOf = (report: Row): number[] =>
  (Array.isArray(report.tiers) ? (report.tiers as unknown[]) : []).map((t) => (isObj(t) ? num(t.hold_days) : null)).filter((x): x is number => x !== null);

/** 收益列显示的数：已了结用净收益，还在持有用浮动收益 */
const shownReturn = (s: Row): number | null => (s.holding === true ? num(s.float_return_pct) : num(s.return_pct));

/** 某一档自己的结果写成一格：已了结给净收益，还在持有、除权剔除写状态；没买进的样本这一档是空的 */
function tierCell(s: Row, hold: number): string | number | null {
  const t = isObj(s.tiers) ? s.tiers[String(hold)] : null;
  if (!isObj(t)) return null;
  if (t.status === "done") return num(t.return_pct);
  return TIER_STATUS[String(t.status)] ?? String(t.status);
}

export const tacticSampleSpec: SampleSpec = {
  sortKeys: ["event_date", "code", "status", "theme", "buy_date", "buy_time", "buy_group", "sell_date", "exit_reason", "return", "excess"],
  value(s, key) {
    switch (key) {
      case "event_date": return str(s.event_date);
      case "code": return str(s.code);
      case "status": return str(s.status_label);
      case "theme": return themeOf(s);
      case "buy_date": return str(s.buy_date);
      case "buy_time": return num(s.buy_time);
      case "buy_group": return num(s.buy_group);
      case "sell_date": return str(s.sell_date);
      case "exit_reason": return str(s.exit_reason);
      case "return": return shownReturn(s);
      case "excess": return num(s.excess_pct);
      default: return null;
    }
  },
  counts(rows) {
    const by = new Map<string, { label: string; count: number }>();
    for (const s of rows) {
      const key = String(s.status ?? "");
      const cur = by.get(key) ?? { label: str(s.status_label) ?? key, count: 0 };
      cur.count += 1;
      by.set(key, cur);
    }
    const known = TACTIC_ORDER.filter((k) => by.has(k));
    const rest = [...by.keys()].filter((k) => !TACTIC_ORDER.includes(k));
    return [...known, ...rest].map((key) => ({ key, ...by.get(key)! }));
  },
  // 前面几列是默认档；后面每个持有档一列，是那一档自己的结果
  decorate: (s, report) => ({ ...s, theme_text: themeOf(s), buy_time_text: hhmm(s.buy_time), buy_group_text: buyGroupLabel(s.buy_group, report.tactic) }),
  csvHead: (report) => ["事件日", "代码", "名称", "题材", "去向", "买入日", "买入时间", "触发的买点组", "买入价", "卖出日", "卖出价", "卖出原因", "收益%", "超额%", "浮动收益%", ...holdsOf(report).map((h) => `${h} 日档收益%`)],
  csvRow: (s, report) => [
    str(s.event_date), str(s.code), str(s.name), themeOf(s), str(s.status_label), str(s.buy_date), hhmm(s.buy_time), buyGroupLabel(s.buy_group, report.tactic), num(s.buy_price), str(s.sell_date), num(s.sell_price), str(s.exit_reason),
    s.holding === true ? null : num(s.return_pct), num(s.excess_pct), s.holding === true ? num(s.float_return_pct) : null,
    ...holdsOf(report).map((h) => tierCell(s, h)),
  ],
};

// ---------------------------------------------------------------- 模式报告的样本

/** 「额度不足未买（仓位上限、预留……）」→「额度不足未买」：筛选条上放不下括号里的解释 */
export function shortStatus(label: string): string {
  return label.replace(/（.*）$/, "").replace(/，.*$/, "");
}

const modeReturn = (s: Row): number | null => (s.holding === true ? num(s.float_return_pct) : num(s.return_pct));
const modePnl = (s: Row): number | null => (s.holding === true ? num(s.float_pnl) : num(s.pnl));

export const modeSampleSpec: SampleSpec = {
  sortKeys: ["event_date", "code", "strategy", "status", "theme", "buy_date", "buy_time", "sell_date", "exit_reason", "position", "return", "pnl", "dividends"],
  value(s, key) {
    switch (key) {
      case "event_date": return str(s.event_date);
      case "code": return str(s.code);
      case "strategy": return num(s.strategy);
      case "status": return str(s.status_label);
      case "theme": return themeOf(s);
      case "buy_date": return str(s.buy_date);
      case "buy_time": return num(s.buy_time);
      case "dividends": return num(s.dividends);
      case "sell_date": return str(s.sell_date);
      case "exit_reason": return str(s.exit_reason);
      case "position": return num(s.position_pct);
      case "return": return modeReturn(s);
      case "pnl": return modePnl(s);
      default: return null;
    }
  },
  // 去向筛选的选项：按样本去向的顺序，只列有样本的
  counts(rows, report) {
    const funnel = isObj(report.funnel) && Array.isArray(report.funnel.items) ? (report.funnel.items as unknown[]).filter(isObj) : [];
    const counts = new Map<string, { label: string; count: number }>();
    for (const s of rows) {
      const key = String(s.status ?? "");
      const have = counts.get(key);
      if (have) have.count += 1; else counts.set(key, { label: str(s.status_label) ?? key, count: 1 });
    }
    const rank = (id: string) => (id === "counted" ? -2 : id === "holding" ? -1 : Math.max(0, funnel.findIndex((o) => o.id === id)));
    return [...counts.entries()].sort((a, b) => rank(a[0]) - rank(b[0])).map(([key, v]) => ({ key, label: shortStatus(v.label), count: v.count }));
  },
  decorate: (s, report) => {
    const strategies = isObj(report.mode) && Array.isArray(report.mode.strategies) ? (report.mode.strategies as unknown[]) : [];
    const mine = strategies[num(s.strategy) ?? -1];
    return { ...s, theme_text: themeOf(s), buy_time_text: hhmm(s.buy_time), buy_group_text: buyGroupLabel(s.buy_group, isObj(mine) ? mine.tactic : null) };
  },
  csvHead: () => ["事件日", "代码", "名称", "题材", "战法", "战法版本", "去向", "战法内排名", "买入日", "买入时间", "触发的买点组", "买入价", "股数", "买入金额", "买入佣金", "仓位%", "卖出日", "卖出价", "卖出股数", "卖出佣金", "卖出原因", "持有天数", "持有期现金分红", "收益%", "超额%", "盈亏", "浮动收益%", "浮动盈亏"],
  csvRow: (s, report) => {
    const holding = s.holding === true;
    const version = num(s.strategy_version);
    const strategies = isObj(report.mode) && Array.isArray(report.mode.strategies) ? (report.mode.strategies as unknown[]) : [];
    const mine = strategies[num(s.strategy) ?? -1];
    return [
      str(s.event_date), str(s.code), str(s.name), themeOf(s), str(s.strategy_name),
      version === null ? (str(s.strategy_id)?.startsWith("preset:") ? "预设" : null) : `v${version}`, str(s.status_label), num(s.rank_in_strategy),
      str(s.buy_date), hhmm(s.buy_time), buyGroupLabel(s.buy_group, isObj(mine) ? mine.tactic : null), num(s.buy_price), num(s.shares), num(s.amount), num(s.buy_commission), num(s.position_pct),
      str(s.sell_date), num(s.sell_price), num(s.shares_sold), num(s.sell_commission), str(s.exit_reason), num(s.hold_days), num(s.dividends),
      holding ? null : num(s.return_pct), num(s.excess_pct), holding ? null : num(s.pnl), holding ? num(s.float_return_pct) : null, holding ? num(s.float_pnl) : null,
    ];
  },
};

// ---------------------------------------------------------------- 对比上一次要用的那几块

const pick = (o: unknown, keys: readonly string[]): Row | null => {
  if (!isObj(o)) return null;
  const out: Row = {};
  for (const k of keys) if (o[k] !== undefined) out[k] = o[k];
  return out;
};
const list = (v: unknown): Row[] => (Array.isArray(v) ? (v as unknown[]).filter(isObj) : []);

/**
 * 上一次那份报告里逐表对比要用的块：档位、按月、样本内外、样本去向（模式另有资金、按月资金、各战法、仓位影响）。
 * 不带样本明细和资金曲线；字段原样取，页面按行的身份（持有天数、月份、去向 id、战法序号）对上再算差值。
 */
export function digestOf(report: Row | null, kind: "tactic" | "mode"): Row | null {
  if (!report) return null;
  const base: Row = {
    stats: isObj(report.stats) ? report.stats : null,
    monthly: list(report.monthly),
    split: isObj(report.split) ? report.split : null,
    funnel: pick(report.funnel, ["selected", "items", "sum", "passed_before_rank", "timing_blocked_days", "timing_missing_days"]),
  };
  if (kind === "tactic") return { ...base, default_hold: num(report.default_hold), tiers: list(report.tiers) };
  return {
    ...base,
    capital: (() => {
      const cap = pick(report.capital, ["initial", "final", "total_return_pct", "pnl", "realized_pnl", "float_pnl", "max_drawdown", "flat_days", "flat_days_pct", "dividends"]);
      // 区间后跟踪只带对账用的几个数，不带那段曲线
      const tracked = isObj(report.capital) ? pick(report.capital.tracked, ["through", "days", "final", "pnl", "total_return_pct", "still_holding"]) : null;
      return cap ? { ...cap, tracked } : null;
    })(),
    position_impact: isObj(report.position_impact) ? report.position_impact : null,
    monthly_equity: list(report.monthly_equity),
    strategies: list(report.strategies).map((s) => pick(s, ["index", "name", "id", "version", "n", "win_rate", "profit_loss_ratio", "avg_return", "stats", "selected", "top_ranked", "bought", "holding", "pnl"])!),
  };
}
