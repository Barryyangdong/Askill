/**
 * 观察条件的条件和读数写成人话:页面、提醒、判定依据用同一份。
 * 页面直接引这个文件,这里别再引别的模块。
 */
const fmt = (n: number) => (Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4))));
const money = (n: number) => (n >= 1e8 ? `${fmt(n / 1e8)} 亿元` : n >= 1e4 ? `${fmt(n / 1e4)} 万元` : `${fmt(n)} 元`);

/** 自动盯的条件;没有或认不出 = null */
export function ruleText(rule: unknown): string | null {
  const r = rule as { metric?: unknown; operator?: unknown; value?: unknown } | null | undefined;
  if (!r || typeof r !== "object") return null;
  if (r.metric === "limit_up") return "触及涨停价";
  if (r.metric === "limit_down") return "触及跌停价";
  if (typeof r.value !== "number" || !Number.isFinite(r.value) || (r.operator !== "gte" && r.operator !== "lte")) return null;
  const up = r.operator === "gte";
  if (r.metric === "price") return `现价${up ? "涨到" : "跌到"} ${fmt(r.value)} 元`;
  if (r.metric === "pct") return `涨跌幅${up ? "≥" : "≤"} ${fmt(r.value)}%`;
  if (r.metric === "amount_yuan") return `成交额${up ? "≥" : "≤"} ${money(r.value)}`;
  return null;
}

/** 判定时读到的数;涨停价、跌停价的条件读的也是现价 */
export function readingText(metric: string, value: number): string {
  if (metric === "pct") return `涨跌幅 ${value > 0 ? "+" : ""}${fmt(value)}%`;
  if (metric === "amount_yuan") return `成交额 ${money(value)}`;
  return `现价 ${fmt(value)} 元`;
}
