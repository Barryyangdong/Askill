/**
 * 「对比上一次」各表的差值（纯函数）：这次减上一次，写成箭头加数字。
 * 任一边没有数就写「没法比」，不当成 0；一样写「持平」。方向只说数字变大变小，不替用户判断好坏。
 */
import type { FunnelItem, TacticStats } from "../lib/tactics.ts";
import { statCells, type StatKey } from "./reportModel.ts";

/** pp = 百分比读数，差值是「个点」；num = 两位小数；int = 整数；money = 金额（元，千分位） */
export type DeltaUnit = "pp" | "num" | "int" | "money";
export interface Delta {
  /** up 变大、down 变小、flat 一样、none 没法比 */
  dir: "up" | "down" | "flat" | "none";
  /** 「↑0.52」「↓3」「持平」「没法比」 */
  text: string;
  /** 悬停：上次是多少、差多少 */
  title: string;
}

const NONE: Delta = { dir: "none", text: "没法比", title: "这次或上一次有一边没有数" };
const ok = (v: number | null | undefined): v is number => v !== null && v !== undefined && Number.isFinite(v);

function body(abs: number, unit: DeltaUnit): string {
  if (unit === "int") return String(Math.round(abs));
  if (unit === "money") return Math.round(abs).toLocaleString("zh-CN");
  return abs.toFixed(2);
}
const UNIT_WORD: Record<DeltaUnit, string> = { pp: " 个百分点", num: "", int: "", money: " 元" };

/** 这次减上一次。prevText = 上一次的显示文字（悬停里写）；不给就按单位写 */
export function deltaOf(now: number | null | undefined, prev: number | null | undefined, unit: DeltaUnit, prevText?: string): Delta {
  if (!ok(now) || !ok(prev)) return NONE;
  // 先按显示精度取整再判断方向：差 0.001 个点不该画成箭头
  const scale = unit === "int" || unit === "money" ? 1 : 100;
  const d = Math.round((now - prev) * scale) / scale;
  const was = prevText ?? (unit === "pp" ? `${prev.toFixed(2)}%` : body(prev, unit));
  if (d === 0) return { dir: "flat", text: "持平", title: `上次 ${was}，没变` };
  const abs = body(Math.abs(d), unit);
  return { dir: d > 0 ? "up" : "down", text: `${d > 0 ? "↑" : "↓"}${abs}`, title: `上次 ${was}，这次${d > 0 ? "多" : "少"} ${abs}${UNIT_WORD[unit]}` };
}

const STAT_UNIT: Record<StatKey, DeltaUnit> = {
  win_rate: "pp", avg_return: "pp", median_return: "pp", avg_excess: "pp", max_gain: "pp", max_loss: "pp",
  profit_loss_ratio: "num", n: "int", max_consecutive_losses: "int", covered_days: "int",
};

/** 统计块里某一项的差值；上一次没有这块统计（那一档、那条战法上次不存在）就是没法比 */
export function statDelta(now: TacticStats, prev: TacticStats | null | undefined, key: StatKey): Delta {
  if (!prev) return { ...NONE, title: "上一次没有这一行" };
  const a = statCells(now).find((c) => c.key === key)!, b = statCells(prev).find((c) => c.key === key)!;
  return deltaOf(a.value, b.value, STAT_UNIT[key], b.text);
}

/** 上一次里同一身份的那一行（持有天数、月份、去向 id、战法序号……） */
export function prevRow<T>(rows: readonly T[] | null | undefined, same: (row: T) => boolean): T | null {
  return rows?.find(same) ?? null;
}

/** 样本去向里某一项上一次的数；上一次没有这一项是 null */
export function prevFunnelCount(prev: { items: FunnelItem[] } | null | undefined, id: string): number | null {
  return prev?.items.find((i) => i.id === id)?.count ?? null;
}

export interface StatDelta { key: StatKey; /** 上一次的显示文字 */ prevText: string; delta: Delta }

/** 统计格逐格的差值 */
export function statDeltas(now: TacticStats, prev: TacticStats): StatDelta[] {
  const b = statCells(prev);
  return statCells(now).map((cur, i) => ({ key: cur.key, prevText: b[i]!.text, delta: deltaOf(cur.value, b[i]!.value, STAT_UNIT[cur.key], b[i]!.text) }));
}
