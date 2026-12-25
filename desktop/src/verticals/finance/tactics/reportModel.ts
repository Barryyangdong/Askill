/**
 * 回测报告页的纯函数：统计格怎么写、对比上一次能不能比、样本去向的占比。
 * 数字都来自 Python 的报告，这里只管怎么摆，不重算统计。差值在 compare.ts；
 * 样本明细的筛选、排序、分页和 CSV 都在服务端（orchestrator/src/finance/tactic_samples.ts），页面不再算一遍。
 */
import { LOW_SAMPLE_N, rangeLabel, type RunRecord, type RunSummary, type TacticFunnel, type TacticStats } from "../lib/tactics.ts";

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

/** 平均超额要每一笔都有同一时点的指数价才算；盘中买入或盘中卖出的样本没有，这时写明缺的是基准，不写成「没算出来」 */
export const NO_BENCHMARK = "无可比基准";
const NO_BENCHMARK_HINT = "有样本是盘中买入或盘中卖出，没有同一时点的上证指数价，平均超额不硬算。其余读数不受影响";
function excessCell(stats: TacticStats, c: StatCell): StatCell {
  return c.missing && stats.n >= LOW_SAMPLE_N && !stats.low_sample ? { ...c, text: NO_BENCHMARK, sub: "盘中成交的样本没有同一时点的指数价", hint: NO_BENCHMARK_HINT } : c;
}

export function statCells(stats: TacticStats, clustered = false): StatCell[] {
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
    cell("avg_return", "单笔平均收益", stats.avg_return, (v) => pct(v, true), {
      signed: true, meanLike: true, hint: "每笔等权，已扣佣金、印花税、过户费和滑点",
      sub: ci ? `90% 区间 ${pct(ci[0], true)} ~ ${pct(ci[1], true)}${clustered ? "（按信号日分块）" : "（正态近似，偏窄）"}` : undefined,
    }),
    cell("median_return", "中位收益", stats.median_return, (v) => pct(v, true), { signed: true, hint: "把每笔净收益从小到大排，正中间的那一笔；不受个别大赚大亏的影响" }),
    excessCell(stats, cell("avg_excess", "平均超额", stats.avg_excess, (v) => pct(v, true), { signed: true, meanLike: true, sub: "相对同期上证指数", hint: "每笔净收益减去同期上证指数涨跌幅。盘中成交使用日线近似，非逐分钟对照" })),
    cell("max_gain", "最大单笔盈利", stats.max_gain, (v) => pct(v, true), { signed: true, hint: "净收益最高的那一笔" }),
    cell("max_loss", "最大单笔亏损", stats.max_loss, (v) => pct(v, true), { signed: true, hint: "净收益最低的那一笔" }),
    cell("max_consecutive_losses", "最长连亏", stats.max_consecutive_losses, (v) => `${v} 笔`, { hint: "按买入日先后排，连续亏损的最多笔数" }),
    covered
      ? { key: "covered_days", label: "覆盖交易日", value: stats.covered_days, text: `${stats.covered_days} / ${stats.total_days}`, signed: false, missing: false, hint: "有样本计入的交易日 ÷ 区间交易日" }
      : { key: "covered_days", label: "覆盖交易日", value: null, text: missingText(stats, false), signed: false, missing: true, hint: "有样本计入的交易日 ÷ 区间交易日" },
  ];
}

// ------------------------------------------------------------------ 对比上一次（差值在 compare.ts）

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

// ------------------------------------------------------------------ 头部

export function ownerLabel(record: Pick<RunRecord, "owner">): string {
  return record.owner.kind === "tactic" ? `v${record.owner.version}` : "预设";
}

/** 报告只带回工作区支持的字段。选中的战法与版本始终取自这份回测。 */
export function reportOrigin(search: string, modeId?: string) {
  const query = new URLSearchParams(search);
  const origin = new URLSearchParams();
  const id = modeId ?? query.get("m");
  const pane = query.get("pane");
  const date = query.get("date");
  if (id && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/.test(id)) origin.set("m", id);
  if (query.get("workspace") === "tactics") origin.set("workspace", "tactics");
  if (pane === "daily" || pane === "rules" || pane === "history" || pane === "combination" || pane === "solo" || pane === "live") origin.set("pane", pane);
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) origin.set("date", date);
  return origin;
}

export function tacticDetailHref(owner: { kind: "tactic" | "preset"; id: string; version?: number | null }, origin: URLSearchParams) {
  const query = new URLSearchParams(origin);
  query.set(owner.kind, owner.id);
  if (owner.kind === "tactic" && owner.version) query.set("version", String(owner.version));
  return "/modes?" + query;
}

/** 请求的区间被面板覆盖范围夹过 */
export function rangeClamped(range: { requested_start: string; requested_end: string; start: string; end: string }): boolean {
  return range.requested_start !== range.start || range.requested_end !== range.end;
}
