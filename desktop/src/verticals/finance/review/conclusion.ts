/**
 * 沉浸式总览的「今日结论」：程序按固定规则拼出来，不做判断、不预测。（信息流首屏那一句话在 dayLine.ts）
 * 例：「普涨 · 涨停 146 · 最高 5 板 · 1进2 32% ↑ · 炸板率 14.0% ↓」
 *
 * 规则（界面 ⓘ 里原样展示 CONCLUSION_RULES）：
 * 1. 涨跌面标签：沿用盘面的规则（上涨 ÷（上涨 + 下跌）：<30% 冰点 · <45% 偏弱 · <55% 中性 · <70% 偏强 · 其余普涨）。
 * 2. 涨停家数、最高连板：当日读数，缺数不写这一段。
 * 3. 1进2、炸板率：当日读数；有前一交易日读数时，变化超过阈值才加箭头（1进2 / 炸板率阈值 5 个百分点，涨停家数阈值 8 家），
 *    箭头只表示数值方向（↑ 变高、↓ 变低）；颜色按「转热红、转冷绿」：炸板率变低算转热。
 * 4. 缺数的段落整段省略，不用 0 顶上；全缺时返回空数组，由界面显示「还没有结论」。
 * 5. 炸板率写一位小数，和指标带同一个写法。
 */

export interface ConclusionInput {
  /** 涨跌面派生标签（普涨 / 偏强 …），没有时按 upShare 现算 */
  breadthLabel?: string | null;
  /** 上涨家数占比 0~1 */
  upShare?: number | null;
  limitUp?: number | null;
  limitUpPrev?: number | null;
  highest?: number | null;
  /** 1进2 晋级率 0~1 */
  promotion12?: number | null;
  promotion12Prev?: number | null;
  /** 炸板率 0~1 */
  brokenRate?: number | null;
  brokenRatePrev?: number | null;
}

export type Trend = "up" | "down" | null;
export interface ConclusionPart {
  key: "breadth" | "limitUp" | "highest" | "promotion12" | "brokenRate";
  text: string;
  /** 数值方向：↑ / ↓；没有前一日或变化不到阈值时为 null */
  trend: Trend;
  /** 情绪方向：true = 转热（红）、false = 转冷（绿）、null = 不着色 */
  hotter: boolean | null;
}

export const CONCLUSION_EPS = { limitUp: 8, promotion12: 0.05, brokenRate: 0.05 } as const;

export const CONCLUSION_RULES = [
  "按固定规则拼出来的一行，不是判断：",
  "涨跌面 = 上涨 ÷（上涨 + 下跌）：低于 30% 冰点 · 30–45% 偏弱 · 45–55% 中性 · 55–70% 偏强 · 70% 以上普涨；",
  "涨停、最高连板写当日读数；",
  `1进2、炸板率和前一交易日比，变化超过 ${CONCLUSION_EPS.promotion12 * 100} 个百分点才标 ↑ / ↓；涨停家数变化超过 ${CONCLUSION_EPS.limitUp} 家才标；`,
  "颜色：转热红、转冷绿（炸板率变低算转热）；缺数的段不写。",
].join("");

const finite = (v: number | null | undefined): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pct = (v: number) => `${Math.round(v * 100)}%`;

export function breadthLabelOf(upShare: number | null | undefined): string | null {
  const r = finite(upShare);
  if (r == null) return null;
  return r < 0.3 ? "冰点" : r < 0.45 ? "偏弱" : r < 0.55 ? "中性" : r < 0.7 ? "偏强" : "普涨";
}

/** 和前一日比的方向；任一边缺数或变化不到阈值 → null */
export function trendOf(cur: number | null | undefined, prev: number | null | undefined, eps: number): Trend {
  const a = finite(cur), b = finite(prev);
  if (a == null || b == null) return null;
  const d = a - b;
  if (Math.abs(d) < eps - 1e-12) return null;
  return d > 0 ? "up" : "down";
}

export function conclusionParts(input: ConclusionInput): ConclusionPart[] {
  const parts: ConclusionPart[] = [];
  const label = (input.breadthLabel && input.breadthLabel.trim()) || breadthLabelOf(input.upShare);
  if (label) parts.push({ key: "breadth", text: label, trend: null, hotter: null });
  const zt = finite(input.limitUp);
  if (zt != null) {
    const trend = trendOf(zt, input.limitUpPrev, CONCLUSION_EPS.limitUp);
    parts.push({ key: "limitUp", text: `涨停 ${zt}`, trend, hotter: trend == null ? null : trend === "up" });
  }
  const top = finite(input.highest);
  if (top != null) parts.push({ key: "highest", text: `最高 ${top} 板`, trend: null, hotter: null });
  const p12 = finite(input.promotion12);
  if (p12 != null) {
    const trend = trendOf(p12, input.promotion12Prev, CONCLUSION_EPS.promotion12);
    parts.push({ key: "promotion12", text: `1进2 ${pct(p12)}`, trend, hotter: trend == null ? null : trend === "up" });
  }
  const br = finite(input.brokenRate);
  if (br != null) {
    const trend = trendOf(br, input.brokenRatePrev, CONCLUSION_EPS.brokenRate);
    // 一位小数，和指标带同一个写法
    parts.push({ key: "brokenRate", text: `炸板率 ${(br * 100).toFixed(1)}%`, trend, hotter: trend == null ? null : trend === "down" });
  }
  return parts;
}

/** 纯文本版（给 AI 摘要、分享、测试用） */
export function conclusionText(input: ConclusionInput): string {
  return conclusionParts(input).map(p => p.text + (p.trend === "up" ? " ↑" : p.trend === "down" ? " ↓" : "")).join(" · ");
}
