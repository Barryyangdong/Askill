/**
 * 盯盘 · 开仓管理读数与持仓健康分的纯计算（盯盘实时版；回测那边 backtest/tactics 另有自己的 open_gate，公式写在 worklog 里对齐）。
 *
 * **情绪指数（0–100）**：七项各自把原始值线性映射到 0–100（lo 记 0、hi 记 100，超出截断），按权重加权平均；
 * 取不到的项不参与、其余项的权重按比例放大；能算的项权重合计不到一半时不出分数。
 *
 * | 项 | 原始值 | 默认 lo → hi | 权重 |
 * |---|---|---|---|
 * | up_ratio | 全市场上涨家数占比 % | 20 → 80 | 20 |
 * | limit_balance | 涨停 ÷（涨停 + 跌停）% | 30 → 95 | 15 |
 * | above_vwap | 现价在分时均价上方的家数占比 % | 25 → 75 | 15 |
 * | not_below_open | 现价不低于开盘价的家数占比 % | 25 → 75 | 10 |
 * | prev_limit_up_avg | 昨日涨停股今日平均涨跌幅 % | -3 → 4 | 15 |
 * | mainline | 今日最强题材的涨停家数 | 0 → 12 | 15 |
 * | index_pct | 上证指数涨跌幅 % | -1.5 → 1.5 | 10 |
 *
 * **五档**：<20 冰点、20–40 低迷、40–60 中性、60–80 活跃、≥80 高潮。
 * **多空日判定**（10:30 和 14:30 各定格一次）：命中任一条绝对规则 → 「不满足」；否则分数 ≥ long_min → 「多」，≤ short_max → 「空」，其余「震荡」。
 * **绝对规则**：今日最强题材跌停 ≥ 2 只；全市场跌停 ≥ 30 只；昨日涨停股今日平均涨跌幅 ≤ -3%；全市场上涨占比 < 20%。
 * 这些是「按这套规则的判定」，写的是读数落在哪一档，不是操作建议；阈值都能在 watch-config.json 里改。
 *
 * **持仓健康分（0–100）**：50 起步；+ 当日涨跌幅 × 3（±20 封顶）；现价在分时均价上方 +8、下方 -8；低于开盘价 -5；涨停 +10、跌停 -20；
 * +（所属题材等级 - 3）× 4；所属题材每只跌停 -5（最多 -15）；+ 所属题材加权涨跌幅 × 2（±10 封顶）；最后截到 0–100。
 */
import { roundTo } from "./history.ts";
import type { WatchConfig } from "./watch_config.ts";

export interface GateInputs {
  up_ratio: number | null; limit_up: number | null; limit_down: number | null;
  above_vwap_ratio: number | null; below_open_ratio: number | null;
  prev_limit_up_avg_pct: number | null;
  /** 今日最强题材的涨停家数 / 跌停家数 */
  strongest_limit_up: number | null; strongest_limit_down: number | null;
  index_pct: number | null;
}
export interface GateItem { id: string; label: string; raw: number | null; unit: string; lo: number; hi: number; weight: number; score: number | null; note: string | null }
export interface GateRule { id: string; label: string; value: number | null; threshold: number; hit: boolean | null }
export type GateVerdict = "long" | "short" | "neutral" | "blocked";
export interface GateRead {
  score: number | null; band: number | null; band_label: string | null;
  verdict: GateVerdict | null; verdict_label: string;
  items: GateItem[]; rules: GateRule[];
  /** 能算的项的权重合计 ÷ 全部权重 */
  coverage: number;
  reason: string | null;
}

const ITEM_LABELS: Record<string, [string, string]> = {
  up_ratio: ["全市场上涨家数占比", "%"], limit_balance: ["涨停 ÷（涨停 + 跌停）", "%"], above_vwap: ["现价在分时均价上方的家数占比", "%"],
  not_below_open: ["现价不低于开盘价的家数占比", "%"], prev_limit_up_avg: ["昨日涨停股今日平均涨跌幅", "%"], mainline: ["今日最强题材涨停家数", "只"], index_pct: ["上证指数涨跌幅", "%"],
};
export const VERDICT_LABELS: Record<GateVerdict, string> = { long: "多（按规则）", short: "空（按规则）", neutral: "震荡（按规则）", blocked: "不满足（命中绝对规则）" };

export function gateRaw(i: GateInputs): Record<string, number | null> {
  const lims = i.limit_up !== null && i.limit_down !== null ? i.limit_up + i.limit_down : null;
  return {
    up_ratio: i.up_ratio, limit_balance: lims !== null && lims > 0 ? roundTo((i.limit_up! / lims) * 100, 2) : null, above_vwap: i.above_vwap_ratio,
    not_below_open: i.below_open_ratio === null ? null : roundTo(100 - i.below_open_ratio, 2), prev_limit_up_avg: i.prev_limit_up_avg_pct,
    mainline: i.strongest_limit_up, index_pct: i.index_pct,
  };
}

export function bandOf(score: number, cfg: WatchConfig["gate"]): { band: number; label: string } {
  let band = 1;
  for (const b of cfg.bands) if (score >= b) band++;
  return { band, label: cfg.band_labels[band - 1] ?? `${band} 档` };
}

export function gateRead(i: GateInputs, cfg: WatchConfig["gate"]): GateRead {
  const raw = gateRaw(i);
  let wAll = 0, wOk = 0, sum = 0;
  const items: GateItem[] = Object.entries(cfg.items).map(([id, d]) => {
    const [label, unit] = ITEM_LABELS[id] ?? [id, ""];
    const v = raw[id] ?? null;
    wAll += d.weight;
    if (v === null || !(d.hi > d.lo)) return { id, label, raw: v, unit, lo: d.lo, hi: d.hi, weight: d.weight, score: null, note: v === null ? "没取到，不参与打分" : "配置的 lo / hi 不对，不参与打分" };
    const score = roundTo(Math.min(100, Math.max(0, ((v - d.lo) / (d.hi - d.lo)) * 100)), 1);
    wOk += d.weight; sum += d.weight * score;
    return { id, label, raw: v, unit, lo: d.lo, hi: d.hi, weight: d.weight, score, note: null };
  });
  const coverage = wAll > 0 ? roundTo(wOk / wAll, 4) : 0;
  const score = coverage >= 0.5 ? roundTo(sum / wOk, 1) : null;
  const rule = (id: string, label: string, value: number | null, threshold: number, hit: (v: number) => boolean): GateRule => ({ id, label, value, threshold, hit: value === null ? null : hit(value) });
  const rules = [
    rule("strongest_limit_down", `今日最强题材跌停 ≥ ${cfg.abs_strongest_limit_down} 只`, i.strongest_limit_down, cfg.abs_strongest_limit_down, (v) => v >= cfg.abs_strongest_limit_down),
    rule("market_limit_down", `全市场跌停 ≥ ${cfg.abs_market_limit_down} 只`, i.limit_down, cfg.abs_market_limit_down, (v) => v >= cfg.abs_market_limit_down),
    rule("prev_limit_up_avg", `昨日涨停股今日平均涨跌幅 ≤ ${cfg.abs_prev_limit_up_avg_pct}%`, i.prev_limit_up_avg_pct, cfg.abs_prev_limit_up_avg_pct, (v) => v <= cfg.abs_prev_limit_up_avg_pct),
    rule("up_ratio", `全市场上涨家数占比 < ${cfg.abs_up_ratio_below}%`, i.up_ratio, cfg.abs_up_ratio_below, (v) => v < cfg.abs_up_ratio_below),
  ];
  const blocked = rules.some((r) => r.hit === true);
  const verdict: GateVerdict | null = blocked ? "blocked" : score === null ? null : score >= cfg.long_min ? "long" : score <= cfg.short_max ? "short" : "neutral";
  const band = score === null ? null : bandOf(score, cfg);
  return {
    score, band: band?.band ?? null, band_label: band?.label ?? null, verdict, verdict_label: verdict ? VERDICT_LABELS[verdict] : "读数不够，不判定",
    items, rules, coverage, reason: score === null ? `能算的打分项权重只占 ${(coverage * 100).toFixed(0)}%，不到一半，不出分数` : null,
  };
}

// ---------------------------------------------------------------- 持仓健康分

export interface HealthInputs {
  pct: number | null; price: number | null; open: number | null; vwap: number | null; limit: "up" | "down" | null;
  theme: { name: string; grade: number; grade_label: string; pct: number | null; limit_up: number; limit_down: number } | null;
}
export interface HealthRead { score: number | null; parts: { id: string; label: string; delta: number }[]; tags: string[] }
const clamp = (v: number, cap: number) => Math.max(-Math.abs(cap), Math.min(Math.abs(cap), v));

/** 健康分和状态标签。标签只陈述事实（「跌破分时均价」「所属题材今日跌停 2 只」），不写该怎么办 */
export function healthRead(i: HealthInputs, cfg: WatchConfig["health"]): HealthRead {
  if (i.pct === null || i.price === null) return { score: null, parts: [], tags: ["没有今日报价"] };
  const parts: HealthRead["parts"] = [{ id: "base", label: "起步分", delta: cfg.base }];
  const tags: string[] = [];
  const add = (id: string, label: string, delta: number) => { if (delta) parts.push({ id, label, delta: roundTo(delta, 1) }); };
  add("pct", `当日涨跌幅 ${i.pct > 0 ? "+" : ""}${i.pct.toFixed(2)}%`, clamp(i.pct * cfg.pct_weight, cfg.pct_cap));
  if (i.vwap !== null) {
    if (i.price > i.vwap) { add("vwap", "现价在分时均价上方", cfg.above_vwap); tags.push("站上分时均价"); }
    else if (i.price < i.vwap) { add("vwap", "现价在分时均价下方", cfg.below_vwap); tags.push("跌破分时均价"); }
  }
  if (i.open !== null && i.open > 0 && i.price < i.open) { add("open", "现价低于开盘价", cfg.below_open); tags.push("跌破开盘价"); }
  if (i.limit === "up") { add("limit", "此刻在涨停价", cfg.limit_up); tags.push("此刻在涨停价"); }
  if (i.limit === "down") { add("limit", "此刻在跌停价", cfg.limit_down); tags.push("此刻在跌停价"); }
  if (i.theme) {
    add("theme_grade", `所属题材「${i.theme.name}」${i.theme.grade} 档（${i.theme.grade_label}）`, (i.theme.grade - 3) * cfg.theme_grade_step);
    if (i.theme.limit_down > 0) { add("theme_limit_down", `所属题材今日跌停 ${i.theme.limit_down} 只`, Math.max(cfg.theme_limit_down_cap, i.theme.limit_down * cfg.theme_limit_down_each)); tags.push(`所属题材今日跌停 ${i.theme.limit_down} 只`); }
    if (i.theme.limit_up > 0) tags.push(`所属题材今日涨停 ${i.theme.limit_up} 只`);
    if (i.theme.pct !== null) add("theme_pct", `所属题材加权涨跌幅 ${i.theme.pct > 0 ? "+" : ""}${i.theme.pct.toFixed(2)}%`, clamp(i.theme.pct * cfg.theme_pct_weight, cfg.theme_pct_cap));
  } else tags.push("没有归到题材");
  const score = Math.max(0, Math.min(100, roundTo(parts.reduce((n, p) => n + p.delta, 0), 1)));
  return { score, parts, tags };
}
