/**
 * 差值单元格：箭头加数字，变大用涨色、变小用跌色，只改文字颜色，不铺底色。
 * 「没法比」「持平」用灰字。悬停写上一次的值。
 */
import { cn } from "@/lib/utils";
import type { Delta } from "./compare";

const TONE: Record<Delta["dir"], string> = { up: "text-up", down: "text-down", flat: "text-3", none: "text-3" };

export function DeltaText({ delta, className }: { delta: Delta; className?: string }) {
  return <span className={cn("num whitespace-nowrap", TONE[delta.dir], className)} title={delta.title} data-delta={delta.dir}>{delta.text}</span>;
}

/** 表里紧跟在数值列后面的那一列 */
export function DeltaTd({ delta, className }: { delta: Delta; className?: string }) {
  return <td className={cn("py-1.5 pl-0 pr-2 text-right text-micro", className)}><DeltaText delta={delta} /></td>;
}

export function DeltaTh({ className }: { className?: string }) {
  return <th className={cn("whitespace-nowrap py-1.5 pl-0 pr-2 text-right text-micro font-normal text-3", className)} title="这次减上一次">较上次</th>;
}
