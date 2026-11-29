import { cn } from "@/lib/utils";
import { finiteNum, formatNum, TONE_TEXT, toneOf } from "./numFormat";

export interface DeltaProps {
  /** 变化量。传 base 时 value 是当前值，显示 value − base */
  value: number | null | undefined;
  /** 基准；给了就显示相对它的变化 */
  base?: number | null;
  /** 显示成百分比：传 base 时按 (value − base) / base × 100 */
  percent?: boolean;
  /** 单位后缀，默认 percent ? "%" : "" */
  unit?: string;
  digits?: number;
  /** 显示 ▲ / ▼ 箭头，默认开 */
  arrow?: boolean;
  /** 尾注，如「较昨日」，次文字色 */
  suffix?: string;
  className?: string;
}

/** 变化量：「+12.30% ▲ 较昨日」。符号、颜色、箭头一致来自 numFormat，0 和缺数都是平盘色 */
export function Delta({ value, base, percent, unit, digits = 2, arrow = true, suffix, className }: DeltaProps) {
  const v = finiteNum(value);
  const b = base == null ? null : finiteNum(base);
  let d: number | null = v;
  if (base !== undefined) d = v == null || b == null ? null : percent ? (b === 0 ? null : ((v - b) / Math.abs(b)) * 100) : v - b;
  const tone = toneOf(d, 0, digits);
  const mark = !arrow || d == null ? "" : tone === "up" ? " ▲" : tone === "down" ? " ▼" : "";
  return (
    <span className={cn("num whitespace-nowrap", TONE_TEXT[tone], className)}>
      {formatNum(d, { digits, signed: true, unit: unit ?? (percent ? "%" : "") })}{mark}
      {suffix && <span className="ml-1 text-2">{suffix}</span>}
    </span>
  );
}
