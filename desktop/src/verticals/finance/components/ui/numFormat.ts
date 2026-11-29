/**
 * 全站唯一的数值格式化与涨跌着色规则（<Num> / <Delta> 共用，纯函数，可在 Node 测试里直接调）。
 *
 * - null / undefined / NaN / Infinity 一律显示占位「—」，颜色 = 平盘色，不猜方向
 * - 0 显示为平盘色；+0.00 这种四舍五入后为 0 的也按平盘处理，不出现「+0.00%」红字
 * - 千分位用 zh-CN 习惯（12,345.67）；scale="auto" 时 ≥1 亿显示「亿」、≥1 万显示「万」
 * - 正负号用真正的减号「−」(U+2212) 太宽，仍用 ASCII「-」，配 tnum 对齐
 */
export type NumScale = "none" | "auto" | "yi" | "wan";
export type NumTone = "up" | "down" | "flat" | "none";

export interface NumFormat {
  /** 小数位，默认 2 */
  digits?: number;
  /** 正数前加「+」 */
  signed?: boolean;
  /** 单位后缀（"%"、"板"、"只"…）；scale 产生的「亿 / 万」会排在它前面 */
  unit?: string;
  /** 量级换算：auto 按大小自动换成亿 / 万；yi / wan 强制 */
  scale?: NumScale;
  /** 千分位，默认开 */
  grouping?: boolean;
  /** 没有数时的占位 */
  fallback?: string;
}

export function finiteNum(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function scaled(n: number, scale: NumScale): { n: number; mag: string } {
  const abs = Math.abs(n);
  if (scale === "yi" || (scale === "auto" && abs >= 1e8)) return { n: n / 1e8, mag: "亿" };
  if (scale === "wan" || (scale === "auto" && abs >= 1e4)) return { n: n / 1e4, mag: "万" };
  return { n, mag: "" };
}

/** 数值 → 文本。没有数返回 fallback（默认「—」） */
export function formatNum(value: number | null | undefined, opt: NumFormat = {}): string {
  const raw = finiteNum(value);
  const { digits = 2, signed = false, unit = "", scale = "none", grouping = true, fallback = "—" } = opt;
  if (raw == null) return fallback;
  const { n, mag } = scaled(raw, scale);
  const rounded = Number(n.toFixed(digits));
  const body = Math.abs(rounded).toLocaleString("zh-CN", {
    minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: grouping,
  });
  const sign = rounded < 0 ? "-" : signed && rounded > 0 ? "+" : "";
  return `${sign}${body}${mag}${unit}`;
}

/** 方向：value 相对 base（默认 0）。给了 digits 时按显示精度四舍五入后判断（+0.00 算平）；不给就按原值 */
export function toneOf(value: number | null | undefined, base = 0, digits?: number): NumTone {
  const n = finiteNum(value);
  if (n == null) return "flat";
  const d = digits == null ? n - base : Number((n - base).toFixed(Math.max(digits, 0)));
  return d > 0 ? "up" : d < 0 ? "down" : "flat";
}

/** 方向 → Tailwind 文字色 class */
export const TONE_TEXT: Record<NumTone, string> = {
  up: "text-up",
  down: "text-down",
  flat: "text-flat",
  none: "",
};

/** 一步到位：给涨跌幅、盈亏这类数取颜色 class（替代各页面自写的 signColor / pctColor 三元式） */
export function signClass(value: number | null | undefined, base = 0, digits?: number): string {
  return TONE_TEXT[toneOf(value, base, digits)];
}
