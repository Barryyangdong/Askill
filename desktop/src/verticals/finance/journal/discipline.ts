/**
 * 守规矩了吗：本周小结和逐笔核对用的纯函数（单测可跑）。
 *
 * 每笔交易落在四组之一：
 * - 在规矩内 / 规矩外：挂了我的模式的由程序自动对账（行里的 mode_check），没挂的是自己标的；
 * - 没法判：挂了模式，但买入前一个交易日的计划缺失（或模式删了），原因在 mode_check.reason；
 * - 没标：没挂模式、也没自己标。
 * 🔴 金额只在页面上算、只在这里显示，不进 AI。
 */
import type { JournalRow } from "../lib/journal.ts";

export interface WeekBucket {
  count: number;
  /** 已实现盈亏合计（元，已扣费用）；这组一笔都还没卖是 null */
  net: number | null;
  /** 平均每笔（%）：已经有盈亏的那几笔的平均；没有是 null */
  avg_pct: number | null;
}
export interface WeekDiscipline {
  /** 那一周的周一 */
  from: string;
  /** 那一周的周五（只用来写「12-14 至 12-18」） */
  friday: string;
  total: number;
  planned: WeekBucket; unplanned: WeekBucket; unknown: WeekBucket; untagged: WeekBucket;
  /** 本周挂了模式的笔数（其余是自己标的或没标） */
  linked: number;
}

/** today 所在那一周的周一（YYYY-MM-DD） */
export function weekStart(today: string): string {
  const d = new Date(`${today}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return today;
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - back * 86_400_000).toISOString().slice(0, 10);
}

export type Group = "planned" | "unplanned" | "unknown" | "untagged";
export function groupOf(r: JournalRow): Group {
  if (r.mode_check?.verdict === "unknown") return "unknown";
  return r.as_planned === true ? "planned" : r.as_planned === false ? "unplanned" : "untagged";
}

const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** today 所在那一周（周一到 today）的小结 */
export function weekDiscipline(rows: readonly JournalRow[], today: string): WeekDiscipline {
  const from = weekStart(today);
  const empty = (): WeekBucket & { pcts: number[] } => ({ count: 0, net: null, avg_pct: null, pcts: [] });
  const b = { planned: empty(), unplanned: empty(), unknown: empty(), untagged: empty() };
  let total = 0, linked = 0;
  for (const r of rows) {
    if (r.date < from || r.date > today) continue;
    const x = b[groupOf(r)];
    x.count += 1;
    total += 1;
    if (r.mode_check) linked += 1;
    if (r.realized_pnl !== null) x.net = Math.round(((x.net ?? 0) + r.realized_pnl) * 100) / 100;
    if (r.pnl_pct !== null) x.pcts.push(r.pnl_pct);
  }
  const done = ({ pcts, ...x }: WeekBucket & { pcts: number[] }): WeekBucket =>
    ({ ...x, avg_pct: pcts.length ? Math.round(pcts.reduce((a, v) => a + v, 0) / pcts.length * 100) / 100 : null });
  return { from, friday: plusDays(from, 4), total, linked, planned: done(b.planned), unplanned: done(b.unplanned), unknown: done(b.unknown), untagged: done(b.untagged) };
}

/** 以前的手动执行复核（只读）的七种结果 */
export const executionLabels: Record<string, string> = { unreviewed: "待复核", stale: "条件已变更", not_triggered: "条件未发生", unexecuted: "发生但未执行", as_planned: "按规矩执行", deviation: "执行偏差", unknown: "证据不足" };

/** 本周没有买入时：最近一次有买入的那一周（没有任何买入记录是 null） */
export function latestBuyWeek(rows: readonly JournalRow[], today: string): WeekDiscipline | null {
  let last = "";
  for (const r of rows) if (r.date <= today && r.date > last) last = r.date;
  if (!last) return null;
  return weekDiscipline(rows, plusDays(weekStart(last), 6) < today ? plusDays(weekStart(last), 6) : today);
}

/** 「1 笔在规矩内，1 笔规矩外」：只写有的那几组 */
export function weekCountsText(w: WeekDiscipline): string {
  const parts = [[w.planned.count, "在规矩内"], [w.unplanned.count, "规矩外"], [w.unknown.count, "没法判"], [w.untagged.count, "没标"]] as const;
  return parts.filter(([n]) => n > 0).map(([n, k]) => `${n} 笔${k}`).join("，");
}
