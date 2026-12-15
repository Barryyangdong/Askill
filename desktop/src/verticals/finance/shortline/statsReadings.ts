/**
 * 历史与统计的读数规则（纯函数，有单测）：页头结论、每章开头的一句话和关键读数、吸顶条的核心读数、看板顶栏每个场景的短读数。
 * 都是按固定规则拼出来的事实描述，不是判断，也不是策略；缺数的段不写，不把缺数写成 0。
 */
import type { StatsChapterId } from "./statsBoard.ts";
import type { HistoryResult, SamplesResult, StrategyResult, StructureResult, WeeklyResult } from "./viewTypes.ts";

export interface StatsStat { label: string; text: string; tone?: "up" | "down"; title?: string }
export interface StatsReadout { sentence: string; short: string; stats: StatsStat[] }
const EMPTY: StatsReadout = { sentence: "", short: "", stats: [] };

/** 「全体涨停」是样本统计的基准线 */
export const SAMPLE_BASELINE = "全体涨停";
/** 少于这么多只次的打法不拿来比「比基准多赚」（和涨停样本页的「样本偏小」同一条线） */
export const SAMPLE_MIN = 60;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pct = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)}%`);
const sgn = (v: number | null, digits = 2) => (v == null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(digits)}%`);
const tone = (v: number | null): "up" | "down" | undefined => (v == null || v === 0 ? undefined : v > 0 ? "up" : "down");

export const STATS_RULES: Record<StatsChapterId, string> = {
  weekly: "涨停家数取近 5 个交易日的第一天和最后一天；最高板写最后一天的连板数和当日并列最高标；龙头谱系里「在高点」= 收盘价就在登顶以来的区间高点。",
  history: "偏热 / 偏冷 = 复盘日读数在之前样本日里的分位到了两头（≥85% 或 ≤15%，炸板率这类越高越冷的已按方向判过）；显著变化 = 和前一交易日比超过噪声阈值。时间窗（近 10 / 20 / 30 / 60 个交易日）和涨停样本共用，记在本机。",
  samples: "基准 = 全体涨停（前一天收盘仍在涨停池的票）次日收盘的平均涨跌；比基准只比样本不少于 60 只次的打法。事后名单，不是成交模拟，不能推导交易收益。时间窗和情绪历史共用。",
  structure: "固定最近 10 个交易日对比之前 20 个：两个窗口各取逐日读数的中位数比，超过阈值记「明显移位」；字段变化按天比对数据源返回的字段清单；制度事件只认人工登记的。",
};
export const STATS_HERO_RULE = "四段分别取自近 5 天（涨停家数首尾）、情绪历史（几项到了历史两头）、涨停样本（全体涨停次日均）、结构变化（有没有明显移位）。哪一章还没取到就不写那一段。";

function validDays(r: WeeklyResult | null) {
  return (r?.days ?? []).filter(d => num(d.limit_up) != null || num(d.highest_board) != null);
}

export function weeklyReadout(r: WeeklyResult | null): StatsReadout {
  const days = validDays(r);
  if (!r || !days.length) return EMPTY;
  const withLu = days.filter(d => num(d.limit_up) != null);
  const first = withLu[0], last = withLu.at(-1);
  const top = days.at(-1)!;
  const lineage = r.lineage ?? [];
  const atPeak = lineage.filter(l => num(l.drawdown_from_peak) === 0).length;
  const parts: string[] = [];
  if (first && last) parts.push(first === last ? `涨停 ${last.limit_up} 家` : `近 ${days.length} 个交易日涨停 ${first.limit_up}→${last.limit_up} 家`);
  if (num(top.highest_board) != null) {
    const leader = top.leaders?.[0]?.name;
    parts.push(`最高 ${top.highest_board} 板${leader ? `（${leader}${(top.leader_total ?? 1) > 1 ? ` 等 ${top.leader_total} 只` : ""}）` : ""}`);
  }
  if (lineage.length) parts.push(`龙头谱系 ${lineage.length} 只，${atPeak ? `${atPeak} 只在收盘价区间高点` : "都已离开区间高点"}`);
  return {
    sentence: parts.join("；") + "。",
    short: last ? `涨停 ${last.limit_up}` : `${top.highest_board} 板`,
    stats: [
      ...(last ? [{ label: "涨停", text: `${last.limit_up}`, tone: "up" as const, title: `${last.date} 涨停家数` }] : []),
      ...(num(top.highest_board) != null ? [{ label: "最高板", text: `${top.highest_board} 板` }] : []),
      ...(num(top.broken_rate) != null ? [{ label: "炸板率", text: pct(top.broken_rate) }] : []),
      { label: "谱系", text: `${lineage.length} 只` },
    ],
  };
}

export function historyReadout(r: HistoryResult | null): StatsReadout {
  if (!r) return EMPTY;
  const c = r.context, d = r.diff;
  const parts: string[] = [];
  const stats: StatsStat[] = [];
  let short = "";
  if (c.available) {
    const items = (c.items ?? []).filter(it => num(it.value) != null && it.percentile != null);
    const hot = items.filter(it => it.extreme === "偏热");
    const cold = items.filter(it => it.extreme === "偏冷");
    if (items.length) {
      parts.push(hot.length || cold.length
        ? `对比之前 ${c.sample_days} 个交易日，${[hot.length ? `${hot.map(i => i.label).join("、")}偏热` : "", cold.length ? `${cold.map(i => i.label).join("、")}偏冷` : ""].filter(Boolean).join("，")}`
        : `对比之前 ${c.sample_days} 个交易日，${items.length} 项都不在两头`);
      short = hot.length ? `偏热 ${hot.length}` : cold.length ? `偏冷 ${cold.length}` : "居中";
      stats.push({ label: "样本", text: `${c.sample_days} 天` }, { label: "偏热", text: `${hot.length} 项`, tone: hot.length ? "up" : undefined },
        { label: "偏冷", text: `${cold.length} 项`, tone: cold.length ? "down" : undefined });
    } else parts.push(`样本只有 ${c.sample_days} 天，暂不给分位`);
  }
  if (d.available) {
    const ch = d.changes ?? [];
    const hotter = ch.filter(x => x.hotter).length;
    parts.push(ch.length ? `较 ${d.prev_date} ${ch.length} 项显著变化（${hotter} 项转热、${ch.length - hotter} 项转冷）` : `较 ${d.prev_date} 没有超过阈值的变化`);
    stats.push({ label: "较前日", text: `${ch.length} 项变化` });
    if (!short) short = `${ch.length} 项变化`;
  }
  return parts.length ? { sentence: parts.join("；") + "。", short, stats } : EMPTY;
}

/** 比基准多赚最多的打法（样本够的才算）；没有就 null */
export function bestStrategy(strategies: readonly StrategyResult[], base: number | null): { s: StrategyResult; excess: number } | null {
  if (base == null) return null;
  let best: { s: StrategyResult; excess: number } | null = null;
  for (const s of strategies) {
    const avg = num(s.overall?.avg);
    if (s.name === SAMPLE_BASELINE || avg == null || (s.overall?.sample ?? 0) < SAMPLE_MIN) continue;
    const excess = avg - base;
    if (!best || excess > best.excess) best = { s, excess };
  }
  return best;
}

export function samplesReadout(r: SamplesResult | null): StatsReadout {
  if (!r || !r.available) return EMPTY;
  const base = (r.strategies ?? []).find(s => s.name === SAMPLE_BASELINE)?.overall;
  const avg = num(base?.avg);
  const parts: string[] = [];
  if (base && base.sample) parts.push(`近 ${r.days_used} 个交易日全体涨停次日均 ${sgn(avg)}、收红 ${pct(base.win_rate)}`);
  const best = bestStrategy(r.strategies ?? [], avg);
  if (best) parts.push(`${best.s.name}比基准 ${sgn(best.excess)}（${best.s.overall.sample} 只次）`);
  const buckets = (r.seal_curve ?? []).filter(b => b.sample > 0 && num(b.avg) != null);
  if (buckets.length >= 2) {
    const hi = buckets.reduce((a, b) => (b.avg! > a.avg! ? b : a));
    const lo = buckets.reduce((a, b) => (b.avg! < a.avg! ? b : a));
    parts.push(`首板 ${hi.bucket} 封住的次日均最高（${sgn(hi.avg)}），${lo.bucket} 最低（${sgn(lo.avg)}）`);
  }
  if (!parts.length) return EMPTY;
  return {
    sentence: parts.join("；") + "。",
    short: avg != null ? `均 ${sgn(avg)}` : `${r.days_used} 天`,
    stats: [
      { label: "基准次日均", text: sgn(avg), tone: tone(avg) },
      { label: "收红", text: pct(base?.win_rate ?? null) },
      { label: "再涨停", text: pct(base?.limit_up_rate ?? null) },
      { label: "可用", text: `${r.days_used} 天` },
    ],
  };
}

export function structureReadout(r: StructureResult | null): StatsReadout {
  if (!r) return EMPTY;
  const st = r.structure;
  const shifted = st.available ? (st.shifted ?? []) : [];
  const fields = r.field_changed ?? [];
  const events = r.regime_events ?? [];
  const parts = [
    st.available ? (shifted.length ? `${shifted.length} 项读数明显移位（${shifted.map(m => m.label).join("、")}）` : `${(st.metrics ?? []).length} 项读数都稳定`) : "结构比较暂不可用",
    fields.length ? `数据源字段变过 ${fields.length} 处` : "数据源字段没变",
    events.length ? `登记了 ${events.length} 条制度事件` : "制度事件还没登记",
  ];
  return {
    sentence: parts.join("；") + "。",
    short: st.available ? (shifted.length ? `移位 ${shifted.length}` : "稳定") : "不可比",
    stats: [
      { label: "明显移位", text: st.available ? `${shifted.length} 项` : "—" },
      { label: "字段变化", text: `${fields.length} 处` },
      { label: "制度事件", text: `${events.length} 条` },
    ],
  };
}

export interface StatsData { weekly: WeeklyResult | null; history: HistoryResult | null; samples: SamplesResult | null; structure: StructureResult | null }

export function statsReadouts(d: StatsData): Record<StatsChapterId, StatsReadout> {
  return { weekly: weeklyReadout(d.weekly), history: historyReadout(d.history), samples: samplesReadout(d.samples), structure: structureReadout(d.structure) };
}

/** 页头结论（四段，缺哪章不写哪段）和光晕：涨停家数近 5 天升了 = 偏暖、降了 = 偏冷 */
export function statsConclusion(d: StatsData): { parts: string[]; line: string; mood: "hot" | "cold" | null } {
  const parts: string[] = [];
  const days = validDays(d.weekly).filter(x => num(x.limit_up) != null);
  const first = days[0], last = days.at(-1);
  if (first && last) parts.push(first === last ? `涨停 ${last.limit_up} 家` : `近 5 天涨停 ${first.limit_up}→${last.limit_up}`);
  const c = d.history?.context;
  if (c?.available) {
    const items = (c.items ?? []).filter(it => it.percentile != null && num(it.value) != null);
    const hot = items.filter(it => it.extreme === "偏热").length, cold = items.filter(it => it.extreme === "偏冷").length;
    if (items.length) parts.push(hot || cold ? [hot ? `${hot} 项偏热` : "", cold ? `${cold} 项偏冷` : ""].filter(Boolean).join(" ") : "情绪读数居中");
  }
  const base = d.samples?.available ? d.samples.strategies?.find(s => s.name === SAMPLE_BASELINE)?.overall : null;
  if (base?.sample && num(base.avg) != null) parts.push(`全体涨停次日均 ${sgn(base.avg)}`);
  if (d.structure) parts.push(structureReadout(d.structure).short === "稳定" ? "结构稳定" : d.structure.structure.available ? `结构${structureReadout(d.structure).short}` : "结构暂不可比");
  const mood = first && last && first !== last ? (last.limit_up! > first.limit_up! ? "hot" : last.limit_up! < first.limit_up! ? "cold" : null) : null;
  return { parts, line: parts.join(" · "), mood };
}

/** 吸顶条的核心读数（4 个） */
export function statsCore(d: StatsData): { key: string; label: string; text: string; tone?: "up" | "down" }[] {
  const days = validDays(d.weekly);
  const last = days.at(-1);
  const c = d.history?.context;
  const items = c?.available ? (c.items ?? []).filter(it => num(it.value) != null && num(it.percentile) != null) : [];
  const base = d.samples?.available ? d.samples.strategies?.find(s => s.name === SAMPLE_BASELINE)?.overall : null;
  const avg = num(base?.avg);
  return [
    { key: "limitUp", label: "涨停", text: last && num(last.limit_up) != null ? String(last.limit_up) : "—", tone: "up" },
    { key: "highest", label: "最高", text: last && num(last.highest_board) != null ? `${last.highest_board} 板` : "—" },
    { key: "extreme", label: "两头", text: items.length ? `${items.filter(it => it.extreme).length} 项` : "—" },
    { key: "base", label: "基准次日", text: sgn(avg), tone: tone(avg) },
  ];
}
