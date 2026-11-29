import { useEffect, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { finiteNum, formatNum, TONE_TEXT, toneOf, type NumScale, type NumTone } from "./numFormat";

export interface NumProps {
  value: number | null | undefined;
  /** 小数位，默认 2 */
  digits?: number;
  /** 正数带「+」号 */
  signed?: boolean;
  /** 单位后缀，如 "%"、"板"；量级「亿 / 万」由 scale 自动加 */
  unit?: string;
  /** 量级：auto（≥1 亿 → 亿，≥1 万 → 万）、yi、wan、none（默认） */
  scale?: NumScale;
  /**
   * 着色：sign = 按正负（相对 base）红涨绿跌；up / down = 固定方向（如涨停家数、跌停家数）；
   * none = 不着色（默认）
   */
  colorBy?: "sign" | "up" | "down" | "none";
  /** colorBy="sign" 时的比较基准（如昨收）。默认 0 */
  base?: number;
  /** 数值变化时背景闪一下（涨色 / 跌色 14%，600ms 淡出） */
  flash?: boolean;
  /** 千分位，默认开 */
  grouping?: boolean;
  /** 没有数时显示的占位，默认「—」 */
  fallback?: string;
  /** 前缀（如 ¥），不参与着色判断 */
  prefix?: ReactNode;
  className?: string;
  title?: string;
}

/**
 * 全站数字的唯一出口：Inter + tabular-nums、千分位、亿 / 万、正负号、涨跌色、变化闪烁。
 * 例：<Num value={pct} unit="%" signed colorBy="sign" />、<Num value={amount} scale="auto" digits={2} />
 */
export function Num({
  value, digits = 2, signed, unit, scale, colorBy = "none", base = 0, flash, grouping, fallback, prefix, className, title,
}: NumProps) {
  const n = finiteNum(value);
  const tone: NumTone = colorBy === "sign" ? toneOf(n, base, digits) : colorBy === "up" ? "up" : colorBy === "down" ? "down" : "none";
  const flashClass = useFlash(flash ? n : null);
  return (
    <span className={cn("num", n == null ? "text-flat" : TONE_TEXT[tone], flashClass, className)} title={title}>
      {n != null && prefix}{formatNum(n, { digits, signed, unit, scale, grouping, fallback })}
    </span>
  );
}

/** 数值变化时返回一次性的闪烁 class；第一次渲染不闪 */
function useFlash(value: number | null): string {
  const prev = useRef<number | null>(value);
  const [cls, setCls] = useState("");
  useEffect(() => {
    const before = prev.current;
    prev.current = value;
    if (value == null || before == null || value === before) return;
    setCls(value > before ? "num-flash-up" : "num-flash-down");
    const timer = window.setTimeout(() => setCls(""), 600);
    return () => window.clearTimeout(timer);
  }, [value]);
  return cls;
}
