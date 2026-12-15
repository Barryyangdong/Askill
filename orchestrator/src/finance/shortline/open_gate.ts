/**
 * 盯盘 · 开仓管理读数与持仓健康分的纯计算。
 *
 * **开仓管理读数和回测战法是同一套口径**：公式、锚点、权重、五档、多空判据、绝对规则、风险档都照 backtest/tactics/gate.py 的
 * `evaluate`（契约在 backtest/tactics/CONTRACT.md 第 9 节）逐条移过来，读数名也用同一套（zt_count、zb_rate、promote_rate……）。
 * 两边各有一条测试读同一份夹具 backtest/tests/fixtures/open_gate_parity.json，守住算出来的数一样。改这里要同时改那边。
 *
 * - **情绪指数（0–100）**：六项各自线性折成 0–100（lo 记 0 分、hi 记 100 分，lo 大于 hi 表示越小越好，两头截断）后按权重平均：
 *   涨停家数 20→100（权重 20）、炸板率 50→15（15）、连板晋级率 10→50（15）、昨日涨停溢价 −3→4（20）、上涨占比 20→75（15）、跌停家数 30→2（15）。
 *   取不到的项不参与；有数的分项权重不到一半就不出分。
 * - **五档**：分界 20 / 40 / 60 / 80：冰点、低迷、中性、活跃、高潮。
 * - **多空日**：五条判据（上证指数涨跌幅 ≥ 0%、上涨占比 ≥ 50%、昨日涨停溢价 ≥ 0%、炸板率 ≤ 35%、连板晋级率 ≥ 25%）。
 *   满足 ≥ long_min（4）条是多头日；满足的加上不知道的 ≤ short_max（1）条是空头日；缺的判据足以改变结论时不判定；其余中性日。
 * - **开仓打分（0–100）**：情绪指数 0→100（权重 40）、连板晋级率 10→50（15）、昨日涨停溢价 −3→4（15）、主线题材涨停家数 3→10（15）、上证距 20 日均线 −3→3（15）。
 * - **绝对规则**（任一触发即 blocked）：主线题材跌停家数 ≥ 2 家、龙头跌停只数 ≥ 2 只、昨日最高板今日跌停：是。
 * - **风险档**：绝对规则触发 = 高；否则打分 ≥ 65 低、≤ 35 高、其间中。
 * 这些是「把已经发生的读数按固定公式折成分数和档位」，不是操作建议，也不预测以后；阈值都能在 watch-config.json 里改。
 *
 * **持仓健康分（0–100）**：50 起步；+ 当日涨跌幅 × 3（±20 封顶）；现价在分时均价上方 +8、下方 -8；低于开盘价 -5；涨停 +10、跌停 -20；
 * +（所属题材等级 - 3）× 4；所属题材每只跌停 -5（最多 -15）；+ 所属题材加权涨跌幅 × 2（±10 封顶）；最后截到 0–100。
 */
import { roundTo } from "./history.ts";
import type { WatchConfig } from "./watch_config.ts";

/** 大盘层读数：读数名 → 数值（prev_top_dt 是布尔）；null = 没取到。名字和 backtest/tactics 面板里的大盘层指标同名 */
export type GateReadings = Record<string, number | boolean | null | undefined>;
export interface GateItem { id: string; label: string; raw: number | null; unit: string; lo: number; hi: number; weight: number; score: number | null; note: string | null }
/** value：数值读数原样；布尔读数是 1 / 0。threshold：阈值（布尔规则是 1 / 0） */
/** op：比较符（is 是布尔规则，value / threshold 是 1 / 0）；unit：读数单位，和 backtest/tactics/gate.py 的 UNITS 一致 */
export interface GateRule { id: string; label: string; op: string; unit: string; value: number | null; threshold: number; hit: boolean | null }
export interface GateCriterion { id: string; label: string; op: string; unit: string; raw: number | null; met: boolean | null }
export type GateDay = "long" | "short" | "neutral";
export type GateVerdict = GateDay | "blocked";
export type GateRisk = "low" | "mid" | "high";
export interface GateRead {
  /** 情绪指数（0–100）和它落在五档里的哪一档 */
  score: number | null; band: number | null; band_label: string | null;
  /** 绝对规则触发时是 blocked，否则同 day.verdict */
  verdict: GateVerdict | null; verdict_label: string;
  /** 情绪指数的打分明细 */
  items: GateItem[];
  rules: GateRule[];
  /** 情绪指数里能算的项的权重合计 ÷ 全部权重 */
  coverage: number;
  reason: string | null;
  /** 多空日判定：满足几条、几条不知道 */
  day: { verdict: GateDay | null; label: string | null; met: number; unknown: number; total: number; long_min: number; short_max: number; criteria: GateCriterion[] };
  /** 开仓打分和风险档 */
  open: { score: number | null; items: GateItem[]; coverage: number; risk: GateRisk | null; risk_label: string | null };
  blocked: boolean; blocked_text: string | null;
  statement: string;
}

export const GATE_STATEMENT = "这是按固定公式把当日读数折算成的分数和档位，只描述已经发生的盘面，不构成投资建议，也不预测以后";
/** [名称, 单位]，名称和单位逐项同 backtest/tactics/gate.py 的 LABELS、UNITS（一致性测试读那份源码比对） */
export const READING_LABELS: Record<string, [string, string]> = {
  zt_count: ["涨停家数", "家"], zb_rate: ["炸板率", "%"], promote_rate: ["连板晋级率", "%"], zt_premium: ["昨日涨停溢价", "%"],
  up_ratio: ["上涨占比", "%"], dt_count: ["跌停家数", "家"], sh_index_pct: ["上证指数涨跌幅", "%"], emotion_index: ["情绪指数", "分"],
  main_zt_count: ["主线题材涨停家数", "家"], main_dt_count: ["主线题材跌停家数", "家"], sh_ma20_dist: ["上证收盘距 20 日均线", "%"],
  leader_dt_count: ["龙头跌停只数", "只"], prev_top_dt: ["昨日最高板今日跌停", ""], zb_premium: ["昨日炸板溢价", "%"],
  max_lb: ["最高连板", "板"], amount_chg_pct: ["成交额较前一日变化", "%"], bull_bear_strength: ["多空强度", ""], above_vwap_ratio: ["均价之上占比", "%"],
};
export const DAY_LABELS: Record<GateDay, string> = { long: "多头日", short: "空头日", neutral: "中性日" };
export const RISK_LABELS: Record<GateRisk, string> = { low: "低", mid: "中", high: "高" };
export const BLOCKED_LABEL = "绝对规则触发";
/** 有数的分项权重不到这个比例就不出分 */
export const MIN_WEIGHT_SHARE = 0.5;

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 1e12;
/** 四舍六入五成双到一位小数（和 Python 的 round 一致：只有恰好落在 .x5 上才看奇偶） */
export function round1(x: number): number {
  // toFixed 按这个浮点数的精确值取最近的一位小数，只有恰好在正中间时往大的取；那种情况改成取偶数
  const frac = Math.abs(x).toFixed(60).split(".")[1]!;
  if (/^\d50*$/.test(frac)) { const lo = Math.floor(x * 10 + 1e-9); return (lo % 2 === 0 ? lo : lo + 1) / 10; }
  return roundTo(x, 1);
}
/** 读数线性折成 0–100 分：lo 是 0 分、hi 是 100 分（lo 大于 hi 表示越小越好），两头截断 */
export function scaleScore(value: unknown, lo: number, hi: number): number | null {
  if (!isNum(value) || lo === hi) return null;
  return Math.max(0, Math.min(100, ((value - lo) / (hi - lo)) * 100));
}

function weighted(items: Record<string, { weight: number; lo: number; hi: number }>, readings: GateReadings): { score: number | null; items: GateItem[]; coverage: number } {
  let total = 0, have = 0, acc = 0;
  const out: GateItem[] = Object.entries(items).map(([id, d]) => {
    const [label, unit] = READING_LABELS[id] ?? [id, ""];
    const v = readings[id];
    const raw = isNum(v) ? v : null;
    const score = d.weight > 0 ? scaleScore(raw, d.lo, d.hi) : null;
    if (d.weight > 0) total += d.weight;
    if (score !== null) { have += d.weight; acc += score * d.weight; }
    return { id, label, raw, unit, lo: d.lo, hi: d.hi, weight: d.weight, score: score === null ? null : round1(score),
      note: score !== null ? null : raw === null ? "没取到，不参与打分" : "配置的 lo / hi / 权重不对，不参与打分" };
  });
  const coverage = total > 0 ? roundTo(have / total, 4) : 0;
  return { score: total <= 0 || have / total < MIN_WEIGHT_SHARE ? null : round1(acc / have), items: out, coverage };
}

const OPS = [">=", "<=", ">", "<", "is"];
function testRule(raw: unknown, op: string, value: number): boolean | null {
  if (op === "is") return typeof raw === "boolean" ? raw === (value !== 0) : null;
  if (!isNum(raw)) return null;
  return op === ">=" ? raw >= value : op === "<=" ? raw <= value : op === ">" ? raw > value : op === "<" ? raw < value : null;
}
const num = (v: number) => String(Number(v.toPrecision(6)));
const unitOf = (ind: string) => READING_LABELS[ind]?.[1] ?? "";
/** 数值带单位：% 和空单位紧跟数字，其余隔一个空格（「35%」「2 家」），和 gate.py 的 _rule_text 一致 */
export const withUnit = (v: number, unit: string) => `${num(v)}${unit === "%" || unit === "" ? unit : ` ${unit}`}`;
/** 规则文字，和 gate.py 的 _rule_text 逐字一致：「炸板率 ≤ 35%」「主线题材跌停家数 ≥ 2 家」「昨日最高板今日跌停：是」 */
export function ruleText(r: { ind: string; op: string; value: number }): string {
  const label = READING_LABELS[r.ind]?.[0] ?? r.ind;
  if (r.op === "is") return `${label}：${r.value !== 0 ? "是" : "否"}`;
  return `${label} ${r.op === ">=" ? "≥" : r.op === "<=" ? "≤" : r.op} ${withUnit(r.value, unitOf(r.ind))}`;
}
const rawOf = (v: unknown): number | null => (isNum(v) ? v : typeof v === "boolean" ? (v ? 1 : 0) : null);

export function bandOf(score: number, cfg: WatchConfig["gate"]): { band: number; label: string } {
  let band = 1;
  for (const b of cfg.bands) if (score >= b) band++;
  return { band, label: cfg.band_labels[band - 1] ?? `${band} 档` };
}

export function gateRead(readings: GateReadings, cfg: WatchConfig["gate"]): GateRead {
  const emotion = weighted(cfg.items, readings);
  const band = emotion.score === null ? null : bandOf(emotion.score, cfg);

  let met = 0, unknown = 0;
  const criteria: GateCriterion[] = cfg.criteria.filter((r) => OPS.includes(r.op)).map((r) => {
    const hit = testRule(readings[r.ind], r.op, r.value);
    if (hit === true) met++; else if (hit === null) unknown++;
    return { id: r.ind, label: ruleText(r), op: r.op, unit: unitOf(r.ind), raw: rawOf(readings[r.ind]), met: hit };
  });
  // 缺的判据足以改变结论时不判定
  const day: GateDay | null = met >= cfg.long_min ? "long" : met + unknown <= cfg.short_max ? "short" : unknown && (met + unknown >= cfg.long_min || met <= cfg.short_max) ? null : "neutral";

  const open = weighted(cfg.score_items, { ...readings, emotion_index: emotion.score });
  const rules: GateRule[] = cfg.rules.filter((r) => OPS.includes(r.op)).map((r) => ({ id: r.ind, label: ruleText(r), op: r.op, unit: unitOf(r.ind), value: rawOf(readings[r.ind]), threshold: r.value, hit: testRule(readings[r.ind], r.op, r.value) }));
  const blocked = rules.some((r) => r.hit === true);
  const unresolved = rules.some(r => r.hit === null);
  if (unresolved) open.score = null;
  const risk: GateRisk | null = blocked ? "high" : open.score === null ? null : open.score >= cfg.risk_low_min ? "low" : open.score <= cfg.risk_high_max ? "high" : "mid";
  const verdict: GateVerdict | null = blocked ? "blocked" : unresolved ? null : day;
  return {
    score: emotion.score, band: band?.band ?? null, band_label: band?.label ?? null,
    verdict, verdict_label: blocked ? BLOCKED_LABEL : unresolved && day ? "绝对规则未核验" : day ? DAY_LABELS[day] : "读数不够，不判定",
    items: emotion.items, rules, coverage: emotion.coverage,
    reason: emotion.score === null ? `能算的打分项权重只占 ${(emotion.coverage * 100).toFixed(0)}%，不到一半，不出分数` : null,
    day: { verdict: day, label: day ? DAY_LABELS[day] : null, met, unknown, total: criteria.length, long_min: cfg.long_min, short_max: cfg.short_max, criteria },
    open: { score: open.score, items: open.items, coverage: open.coverage, risk, risk_label: risk ? RISK_LABELS[risk] : "未核验" },
    blocked, blocked_text: blocked ? `${BLOCKED_LABEL}：${rules.filter((r) => r.hit).map((r) => r.label).join("；")}` : unresolved ? "绝对规则缺数据，未核验" : null,
    statement: GATE_STATEMENT,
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
