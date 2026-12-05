/**
 * 观察条件的写法：自动盯的几种条件、条件写成人话、快捷复核日。
 * 观察条件 = 台账里的 criterion（判据）：写下在等什么、哪天回来判定；A 股可以让程序在盘中帮你盯行情读数。
 * 只记录你自己写的条件，不给买卖建议。
 */

export type RuleMetric = "price" | "pct" | "amount_yuan" | "limit_up" | "limit_down";
export interface ObservationRule { metric: RuleMetric; operator: "gte" | "lte"; value: number }

/** 新建时的快捷条件：选一个就填好指标和方向；涨停 / 跌停不用填数 */
export interface RuleTemplate {
  key: string;
  label: string;
  metric: RuleMetric | null;
  operator: "gte" | "lte";
  /** 要不要填数，填的是什么 */
  unit: string | null;
  /** 观察什么的示例写法 */
  hint: string;
}
export const RULE_TEMPLATES: RuleTemplate[] = [
  { key: "text", label: "只写文字", metric: null, operator: "gte", unit: null, hint: "例：题材第二天还有没有涨停梯队；竞价有没有超预期" },
  { key: "limit_up", label: "涨停了提醒我", metric: "limit_up", operator: "gte", unit: null, hint: "例：首板后能不能二板；回封了再看" },
  { key: "limit_down", label: "跌停了提醒我", metric: "limit_down", operator: "lte", unit: null, hint: "例：高位股会不会跌停兑现" },
  { key: "price_up", label: "涨到", metric: "price", operator: "gte", unit: "元", hint: "例：放量突破前高才算走出来" },
  { key: "price_down", label: "跌到", metric: "price", operator: "lte", unit: "元", hint: "例：回落到这里看承接" },
  { key: "pct_up", label: "涨幅超过", metric: "pct", operator: "gte", unit: "%", hint: "例：竞价之后能不能走强" },
  { key: "amount_up", label: "成交额超过", metric: "amount_yuan", operator: "gte", unit: "元", hint: "例：放量换手才算有分歧转一致" },
];
export const templateOf = (key: string) => RULE_TEMPLATES.find((t) => t.key === key) ?? RULE_TEMPLATES[0]!;

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4))));
/** 自动盯的条件写成人话；没有或认不出 = null */
export function ruleText(rule: unknown): string | null {
  const r = rule as Partial<ObservationRule> | null | undefined;
  if (!r || typeof r !== "object") return null;
  if (r.metric === "limit_up") return "触及涨停价";
  if (r.metric === "limit_down") return "触及跌停价";
  if (typeof r.value !== "number" || !Number.isFinite(r.value) || (r.operator !== "gte" && r.operator !== "lte")) return null;
  const up = r.operator === "gte";
  if (r.metric === "price") return `现价${up ? "涨到" : "跌到"} ${fmt(r.value)} 元`;
  if (r.metric === "pct") return `涨跌幅${up ? "≥" : "≤"} ${fmt(r.value)}%`;
  if (r.metric === "amount_yuan") return `成交额${up ? "≥" : "≤"} ${r.value >= 1e8 ? `${fmt(r.value / 1e8)} 亿` : r.value >= 1e4 ? `${fmt(r.value / 1e4)} 万` : `${fmt(r.value)} `}元`;
  return null;
}

/** 从 day 往后数 n 个工作日（跳过周六周日；节假日不知道，按钮旁边写明可以自己改） */
export function addWeekdays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  let left = n;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const w = d.getUTCDay();
    if (w !== 0 && w !== 6) left -= 1;
  }
  return d.toISOString().slice(0, 10);
}
export const DUE_PRESETS = [
  { label: "下个交易日", days: 1 },
  { label: "一周后", days: 5 },
  { label: "一个月后", days: 20 },
] as const;
