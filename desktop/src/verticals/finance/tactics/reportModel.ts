/**
 * 回测报告页的纯函数：统计格怎么写、对比上一次的差值、样本去向的占比、样本明细的筛选排序分页、CSV。
 * 数字都来自 Python 的报告，这里只管怎么摆，不重算统计。
 */
import { LOW_SAMPLE_N, rangeLabel, type RunRecord, type RunSummary, type SampleStatus, type TacticFunnel, type TacticSample, type TacticStats } from "../lib/tactics.ts";
import { sortRows, type SortState, type SortValue } from "../lib/tableSort.ts";

// ------------------------------------------------------------------ 统计格

export type StatKey =
  | "win_rate" | "profit_loss_ratio" | "n" | "avg_return" | "median_return" | "avg_excess"
  | "max_gain" | "max_loss" | "max_consecutive_losses" | "covered_days";

export interface StatCell {
  key: StatKey;
  label: string;
  /** 显示的文字；取不到时是原因，不是 0 */
  text: string;
  /** 数值（用来上色和算差值）；取不到是 null */
  value: number | null;
  /** 按正负上涨跌色 */
  signed: boolean;
  /** 格子下面的小字（90% 区间、口径） */
  sub?: string;
  /** 标签悬停的口径 */
  hint?: string;
  /** text 是「样本不足」一类的原因 */
  missing: boolean;
}

const pct = (v: number, signed: boolean) => `${signed && v > 0 ? "+" : ""}${v.toFixed(2)}%`;

/** 没有数时写什么：没有样本 / 样本不足 20 笔 / 没算出来。盈亏比另有自己的原因（没有亏损的样本就没有分母），见 statCells */
export function missingText(stats: TacticStats, meanLike: boolean): string {
  if (stats.n === 0) return "没有样本";
  if (meanLike && (stats.low_sample || stats.n < LOW_SAMPLE_N)) return `样本不足 ${LOW_SAMPLE_N} 笔`;
  return "没算出来";
}

/** 单个读数的显示文字（档位表、样本内外表共用） */
export function statText(stats: TacticStats, key: StatKey): string {
  return statCells(stats).find((c) => c.key === key)!.text;
}

/** 盈亏比没有数、而报告给了原因（没有亏损的样本，盈亏比没有分母……）：写原因，不写成「没算出来」 */
function ratioCell(stats: TacticStats, c: StatCell): StatCell {
  return c.missing && stats.n > 0 && stats.profit_loss_ratio_reason ? { ...c, text: stats.profit_loss_ratio_reason } : c;
}

export function statCells(stats: TacticStats): StatCell[] {
  const cell = (key: StatKey, label: string, v: number | null, fmt: (v: number) => string, o: { signed?: boolean; meanLike?: boolean; sub?: string; hint?: string } = {}): StatCell => {
    const ok = v !== null && v !== undefined && Number.isFinite(v);
    return { key, label, value: ok ? v : null, text: ok ? fmt(v) : missingText(stats, !!o.meanLike), signed: !!o.signed, sub: ok ? o.sub : undefined, hint: o.hint, missing: !ok };
  };
  const ci = stats.avg_return_ci90;
  const covered = stats.covered_days !== null && stats.total_days !== null;
  return [
    cell("win_rate", "胜率", stats.win_rate, (v) => pct(v, false), { hint: "盈利笔数 ÷ 计入笔数，持平不算盈利" }),
    ratioCell(stats, cell("profit_loss_ratio", "盈亏比", stats.profit_loss_ratio, (v) => v.toFixed(2), { meanLike: true, hint: "盈利样本的平均收益 ÷ 亏损样本平均收益的绝对值" })),
    { key: "n", label: "笔数", value: stats.n, text: String(stats.n), signed: false, missing: false, hint: "计入统计的笔数（已了结）" },
    cell("avg_return", "平均收益", stats.avg_return, (v) => pct(v, true), {
      signed: true, meanLike: true, hint: "每笔等权，已扣佣金、印花税、过户费和滑点",
      sub: ci ? `90% 区间 ${pct(ci[0], true)} ~ ${pct(ci[1], true)}（正态近似，偏窄）` : undefined,
    }),
    cell("median_return", "中位收益", stats.median_return, (v) => pct(v, true), { signed: true }),
    cell("avg_excess", "平均超额", stats.avg_excess, (v) => pct(v, true), { signed: true, meanLike: true, sub: "相对同期上证指数", hint: "每笔净收益 − 同一买卖时点的上证指数涨跌幅" }),
    cell("max_gain", "最大单笔盈利", stats.max_gain, (v) => pct(v, true), { signed: true }),
    cell("max_loss", "最大单笔亏损", stats.max_loss, (v) => pct(v, true), { signed: true }),
    cell("max_consecutive_losses", "最长连亏", stats.max_consecutive_losses, (v) => `${v} 笔`),
    covered
      ? { key: "covered_days", label: "覆盖交易日", value: stats.covered_days, text: `${stats.covered_days} / ${stats.total_days}`, signed: false, missing: false, hint: "有样本计入的交易日 ÷ 区间交易日" }
      : { key: "covered_days", label: "覆盖交易日", value: null, text: missingText(stats, false), signed: false, missing: true },
  ];
}

// ------------------------------------------------------------------ 对比上一次

export interface StatDelta {
  key: StatKey;
  /** 上一次的显示文字 */
  prevText: string;
  /** 这次 − 上一次；任一边没有数就是 null */
  delta: number | null;
  deltaText: string;
}

const DELTA_UNIT: Record<StatKey, "pp" | "num" | "int"> = {
  win_rate: "pp", avg_return: "pp", median_return: "pp", avg_excess: "pp", max_gain: "pp", max_loss: "pp",
  profit_loss_ratio: "num", n: "int", max_consecutive_losses: "int", covered_days: "int",
};

export function statDeltas(now: TacticStats, prev: TacticStats): StatDelta[] {
  const a = statCells(now), b = statCells(prev);
  return a.map((cur, i) => {
    const old = b[i]!;
    if (cur.value === null || old.value === null) return { key: cur.key, prevText: old.text, delta: null, deltaText: "没法比" };
    const d = cur.value - old.value;
    const unit = DELTA_UNIT[cur.key];
    const sign = d > 0 ? "+" : d < 0 ? "−" : "";
    const abs = Math.abs(d);
    const body = unit === "pp" ? `${abs.toFixed(2)} 个点` : unit === "num" ? abs.toFixed(2) : String(Math.round(abs));
    return { key: cur.key, prevText: old.text, delta: d, deltaText: d === 0 ? "持平" : `${sign}${body}` };
  });
}

const sameSettings = (a: RunSummary["settings"], b: RunSummary["settings"]) =>
  a.commission_bps === b.commission_bps && a.slippage_pct === b.slippage_pct && a.oos_ratio === b.oos_ratio && (a.ex_right ?? "adjust") === (b.ex_right ?? "adjust");

/** 上一次是什么时候、哪个版本、什么区间；两次不可直接比的地方逐条写出来 */
export function compareNote(record: RunRecord): { available: boolean; reason: string; version: string; range: string; caveats: string[] } {
  const prev = record.previous;
  if (!prev) return { available: false, reason: "没有上一次", version: "", range: "", caveats: [] };
  if (!prev.stats) return { available: false, reason: "上一次没有跑出统计", version: "", range: "", caveats: [] };
  const caveats: string[] = [];
  const r1 = record.range, r2 = prev.range;
  if (!r1 || !r2 || r1.start !== r2.start || r1.end !== r2.end) caveats.push("两次区间不同，只能粗看");
  if (!sameSettings(record.settings, prev.settings)) caveats.push("两次的佣金、滑点或样本外比例不同");
  if (record.owner.kind === "tactic" && prev.owner.kind === "tactic" && record.owner.version !== prev.owner.version) caveats.push("两次不是同一个版本的规则");
  if (record.default_hold !== prev.default_hold) caveats.push("两次默认看的持有档不同");
  return {
    available: true, reason: "",
    version: prev.owner.kind === "tactic" ? `v${prev.owner.version}` : "预设",
    range: r2 ? `${r2.start} 至 ${r2.end}` : rangeLabel(prev.settings.range),
    caveats,
  };
}

// ------------------------------------------------------------------ 样本去向

export interface FunnelRow {
  id: string;
  label: string;
  count: number;
  /** 占选中的比例 0–1；选中为 0 时是 null */
  share: number | null;
  shareText: string;
  /** 计入统计的那一项 */
  counted: boolean;
}

export function funnelRows(funnel: Pick<TacticFunnel, "selected" | "items">): { selected: number; counted: number; dropped: FunnelRow[]; countedRow: FunnelRow | null; removed: number } {
  const total = funnel.selected;
  const row = (it: { id: string; label: string; count: number }): FunnelRow => {
    const share = total > 0 ? it.count / total : null;
    return { id: it.id, label: it.label, count: it.count, share, shareText: share === null ? "—" : sharePct(share), counted: it.id === "counted" };
  };
  const rows = funnel.items.map(row);
  const countedRow = rows.find((r) => r.counted) ?? null;
  const dropped = rows.filter((r) => !r.counted);
  return { selected: total, counted: countedRow?.count ?? 0, dropped, countedRow, removed: dropped.reduce((s, r) => s + r.count, 0) };
}

/** 占比：不是 0 却会四舍五入成 0.0% 的写「<0.1%」，免得看成没有 */
export function sharePct(share: number): string {
  if (share > 0 && share < 0.0005) return "<0.1%";
  return `${(share * 100).toFixed(1)}%`;
}

// ------------------------------------------------------------------ 样本明细

export const PAGE_SIZE = 50;

export const STATUS_ORDER: SampleStatus[] = ["counted", "holding", "limit_open", "halted", "no_buy_data", "ex_right"];

export function statusCounts(samples: readonly TacticSample[]): { key: SampleStatus; label: string; count: number }[] {
  const by = new Map<SampleStatus, { label: string; count: number }>();
  for (const s of samples) {
    const cur = by.get(s.status) ?? { label: s.status_label, count: 0 };
    cur.count += 1;
    by.set(s.status, cur);
  }
  const known = STATUS_ORDER.filter((k) => by.has(k));
  const rest = [...by.keys()].filter((k) => !STATUS_ORDER.includes(k));
  return [...known, ...rest].map((key) => ({ key, ...by.get(key)! }));
}

/** 收益列显示的数：已了结用净收益，还在持有用浮动收益 */
export function shownReturn(s: TacticSample): { value: number | null; floating: boolean } {
  if (s.holding) return { value: s.float_return_pct, floating: true };
  return { value: s.return_pct, floating: false };
}

export function sampleSortValue(s: TacticSample, key: string): SortValue {
  switch (key) {
    case "event_date": return s.event_date;
    case "code": return s.code;
    case "status": return s.status_label;
    case "buy_date": return s.buy_date;
    case "sell_date": return s.sell_date;
    case "exit_reason": return s.exit_reason;
    case "return": return shownReturn(s).value;
    case "excess": return s.excess_pct;
    default: return null;
  }
}

export function selectSamples(samples: readonly TacticSample[], filter: SampleStatus | "all", sort: SortState | null): TacticSample[] {
  const kept = filter === "all" ? samples : samples.filter((s) => s.status === filter);
  return sortRows(kept, sort, sampleSortValue);
}

export function pageOf<T>(rows: readonly T[], page: number, size = PAGE_SIZE): { rows: T[]; page: number; pages: number; from: number; to: number; total: number } {
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const p = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  const from = (p - 1) * size;
  const slice = rows.slice(from, from + size);
  return { rows: slice, page: p, pages, from: slice.length ? from + 1 : 0, to: from + slice.length, total: rows.length };
}

// ------------------------------------------------------------------ CSV

const CSV_HEAD = ["事件日", "代码", "名称", "去向", "买入日", "买入价", "卖出日", "卖出价", "卖出原因", "收益%", "超额%", "浮动收益%"];

const TIER_STATUS: Record<string, string> = { done: "已了结", holding: "还在持有", ex_right: "除权剔除" };
/** 某一档自己的结果写成一格：已了结给净收益，还在持有、除权剔除写状态；没买进的样本这一档是空的 */
export function tierCell(s: TacticSample, hold: number): string | number | null {
  const t = s.tiers?.[String(hold)];
  if (!t) return null;
  if (t.status === "done") return t.return_pct;
  return TIER_STATUS[t.status] ?? t.status;
}

/** 含逗号、引号、换行的字段加引号，引号写两遍；= + - @ 开头的文字前面加单引号，Excel 不当公式算 */
export function csvField(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** 带 BOM、CRLF 换行：Excel 直接打开不乱码。代码写成 ="600000" 的话别的工具读不了，这里保持原文 */
export function samplesCsv(samples: readonly TacticSample[], holds: readonly number[] = []): string {
  // 前面几列是默认档；后面每个持有档一列，是那一档自己的结果
  const lines = [[...CSV_HEAD, ...holds.map((h) => `${h} 日档收益%`)].join(",")];
  for (const s of samples) {
    lines.push([
      s.event_date, s.code, s.name, s.status_label, s.buy_date, s.buy_price, s.sell_date, s.sell_price, s.exit_reason,
      s.holding ? null : s.return_pct, s.excess_pct, s.holding ? s.float_return_pct : null,
      ...holds.map((h) => tierCell(s, h)),
    ].map(csvField).join(","));
  }
  return `﻿${lines.join("\r\n")}\r\n`;
}

export function csvFileName(record: Pick<RunRecord, "name" | "owner" | "run_id">): string {
  const name = record.name.replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 40) || "战法";
  const ver = record.owner.kind === "tactic" ? `v${record.owner.version}` : "预设";
  return `${name}_${ver}_${record.run_id}.csv`;
}

// ------------------------------------------------------------------ 头部

export function ownerLabel(record: Pick<RunRecord, "owner">): string {
  return record.owner.kind === "tactic" ? `v${record.owner.version}` : "预设";
}

export function backHref(record: Pick<RunRecord, "owner">): string {
  const id = encodeURIComponent(record.owner.id);
  return record.owner.kind === "tactic" ? `/modes?view=tactics&tactic=${id}` : `/modes?view=tactics&preset=${id}`;
}

/** 请求的区间被面板覆盖范围夹过 */
export function rangeClamped(range: { requested_start: string; requested_end: string; start: string; end: string }): boolean {
  return range.requested_start !== range.start || range.requested_end !== range.end;
}
