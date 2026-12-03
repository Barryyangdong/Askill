/**
 * 模式报告的纯函数：资金格、仓位影响、对比上一次、样本筛选排序和 CSV。数字全部来自报告，这里只排版。
 */
import { sortRows, type SortState, type SortValue } from "../lib/tableSort";
import { fmtMoney, fmtPct, rangeLabel, toneOf, type ModeReport, type ModeRunRecord, type ModeRunSummary, type ModeSample } from "../lib/tactics";
import { csvField } from "./reportModel";

export interface ReportCell { key: string; label: string; text: string; tone?: string; sub?: string; hint?: string }

/** 资金这一排：初始、期末、累计收益、最大回撤、已了结盈亏、持仓浮动盈亏、空仓日。prev = 上一次回测（对比时用） */
export function capitalCells(report: Pick<ModeReport, "capital" | "stats">, prev?: ModeRunSummary["capital"] | null): ReportCell[] {
  const c = report.capital, d = c.max_drawdown;
  const delta = (now: number | null, was: number | null | undefined, unit: string) => {
    if (was === null || was === undefined || now === null) return undefined;
    const diff = Math.round((now - was) * 100) / 100;
    return `上次 ${unit === "%" ? fmtPct(was, 2, true) : fmtMoney(was)}，${diff === 0 ? "没变" : `${diff > 0 ? "多" : "少"} ${unit === "%" ? `${Math.abs(diff).toFixed(2)} 个百分点` : fmtMoney(Math.abs(diff))}`}`;
  };
  return [
    { key: "initial", label: "初始资金", text: fmtMoney(c.initial), sub: prev && prev.initial !== null && prev.initial !== c.initial ? `上次 ${fmtMoney(prev.initial)}` : undefined },
    { key: "final", label: "期末资金", text: fmtMoney(c.final), sub: prev ? delta(c.final, prev.final, "元") : undefined },
    { key: "total_return", label: "累计收益", text: fmtPct(c.total_return_pct, 2, true), tone: toneOf(c.total_return_pct), sub: prev ? delta(c.total_return_pct, prev.total_return_pct, "%") : `盈亏 ${fmtMoney(c.pnl, 0, true)}`, hint: c.note },
    { key: "max_drawdown", label: "最大回撤", text: d.pct ? `-${fmtPct(Math.abs(d.pct))}` : fmtPct(d.pct ?? 0), tone: d.pct ? "text-down" : undefined, sub: prev ? (prev.max_drawdown_pct === null ? undefined : `上次 -${fmtPct(Math.abs(prev.max_drawdown_pct))}`) : d.amount ? `${fmtMoney(d.amount)} 元` : undefined },
    { key: "realized", label: "已了结盈亏", text: fmtMoney(c.realized_pnl, 0, true), tone: toneOf(c.realized_pnl) },
    { key: "float", label: "持仓浮动盈亏", text: fmtMoney(c.float_pnl, 0, true), tone: toneOf(c.float_pnl), sub: `还在持有 ${report.stats.holding ?? 0} 笔` },
    { key: "flat", label: "空仓日", text: `${c.flat_days} 天`, sub: `占 ${fmtPct(c.flat_days_pct, 1)}` },
  ];
}

/** 最大回撤的起止和修复日，一句话 */
export function drawdownText(d: ModeReport["capital"]["max_drawdown"]): string {
  if (!d.pct || !d.peak_date || !d.trough_date) return "区间里总资产没有回撤过。";
  const fix = d.recovered_date ? `${d.recovered_date} 回到回撤前的高点` : (d.note ?? "到区间结束还没有回到回撤前的高点");
  return `最大回撤 ${d.pct.toFixed(2)}%：${d.peak_date}（总资产 ${fmtMoney(d.peak_equity)}）到 ${d.trough_date}（${fmtMoney(d.trough_equity)}），${fix}。`;
}

/** 仓位影响：名额、额度、空仓和风控各挡掉了多少笔信号 */
export function impactCells(p: ModeReport["position_impact"]): ReportCell[] {
  return [
    { key: "no_open", label: "空仓未买", text: String(p.no_open), hint: "仓位档位为 0，或风控禁止开新仓" },
    { key: "no_quota", label: "额度不足未买", text: String(p.no_quota), hint: "仓位上限、预留、单票上限或现金不够买一手" },
    { key: "slot_full", label: "名额已满未买", text: String(p.slot_full) },
    { key: "crowded", label: "同刻被挤掉", text: String(p.crowded), hint: "同一时刻候选多于空余名额" },
    { key: "theme_full", label: "同题材已满未买", text: String(p.theme_full) },
    { key: "already_held", label: "已持有不重复买", text: String(p.already_held) },
    { key: "risk", label: "风控触发", text: `${p.risk_triggered} 次` },
    { key: "flat", label: "空仓日占比", text: fmtPct(p.flat_days_pct, 1) },
  ];
}

const sameSettings = (a: ModeRunSummary["settings"], b: ModeRunSummary["settings"]) =>
  a.commission_bps === b.commission_bps && a.slippage_pct === b.slippage_pct && a.oos_ratio === b.oos_ratio;

/** 上一次是什么时候、哪个版本、什么区间；两次不可直接比的地方逐条写出来 */
export function modeCompareNote(record: Pick<ModeRunRecord, "previous" | "range" | "settings" | "mode_version">): { available: boolean; reason: string; version: string; range: string; caveats: string[] } {
  const prev = record.previous;
  if (!prev) return { available: false, reason: "没有上一次", version: "", range: "", caveats: [] };
  if (!prev.stats) return { available: false, reason: "上一次没有跑出统计", version: "", range: "", caveats: [] };
  const caveats: string[] = [];
  const r1 = record.range, r2 = prev.range;
  if (!r1 || !r2 || r1.start !== r2.start || r1.end !== r2.end) caveats.push("两次区间不同，只能粗看");
  if (!sameSettings(record.settings, prev.settings)) caveats.push("两次的佣金、滑点或样本外比例不同");
  if (record.settings.capital !== prev.settings.capital) caveats.push("两次的初始资金不同");
  if (record.mode_version !== prev.mode_version) caveats.push("两次不是同一个版本的模式");
  return { available: true, reason: "", version: `v${prev.mode_version}`, range: r2 ? `${r2.start} 至 ${r2.end}` : rangeLabel(prev.settings.range), caveats };
}

// ------------------------------------------------------------------ 样本明细

/** 去向筛选的选项：按样本去向的顺序，只列有样本的 */
export function modeStatusCounts(samples: readonly ModeSample[], order: readonly { id: string; label: string }[]): { key: string; label: string; count: number }[] {
  const counts = new Map<string, { label: string; count: number }>();
  for (const s of samples) {
    const have = counts.get(s.status);
    if (have) have.count += 1; else counts.set(s.status, { label: s.status_label, count: 1 });
  }
  const rank = (id: string) => (id === "counted" ? -2 : id === "holding" ? -1 : Math.max(0, order.findIndex((o) => o.id === id)));
  return [...counts.entries()].sort((a, b) => rank(a[0]) - rank(b[0])).map(([key, v]) => ({ key, label: shortStatus(v.label), count: v.count }));
}

/** 「额度不足未买（仓位上限、预留……）」→「额度不足未买」：筛选条上放不下括号里的解释 */
export function shortStatus(label: string): string {
  return label.replace(/（.*）$/, "").replace(/，.*$/, "");
}

export function modeShownReturn(s: ModeSample): { value: number | null; floating: boolean } {
  return s.holding ? { value: s.float_return_pct ?? null, floating: true } : { value: s.return_pct, floating: false };
}
export function modeShownPnl(s: ModeSample): number | null {
  return s.holding ? (s.float_pnl ?? null) : s.pnl;
}

export function modeSampleSortValue(s: ModeSample, key: string): SortValue {
  switch (key) {
    case "event_date": return s.event_date;
    case "code": return s.code;
    case "strategy": return s.strategy;
    case "status": return s.status_label;
    case "buy_date": return s.buy_date;
    case "sell_date": return s.sell_date;
    case "exit_reason": return s.exit_reason;
    case "position": return s.position_pct;
    case "return": return modeShownReturn(s).value;
    case "pnl": return modeShownPnl(s);
    default: return null;
  }
}

export function selectModeSamples(samples: readonly ModeSample[], filter: string, sort: SortState | null): ModeSample[] {
  return sortRows(filter === "all" ? samples : samples.filter((s) => s.status === filter), sort, modeSampleSortValue);
}

const CSV_HEAD = ["事件日", "代码", "名称", "战法", "战法版本", "去向", "战法内排名", "买入日", "买入价", "股数", "买入金额", "仓位%", "卖出日", "卖出价", "卖出原因", "持有天数", "收益%", "超额%", "盈亏", "浮动收益%", "浮动盈亏"];

/** 带 BOM、CRLF 换行：Excel 直接打开不乱码 */
export function modeSamplesCsv(samples: readonly ModeSample[]): string {
  const lines = [CSV_HEAD.join(",")];
  for (const s of samples) {
    lines.push([
      s.event_date, s.code, s.name, s.strategy_name, s.strategy_version === null ? (s.strategy_id?.startsWith("preset:") ? "预设" : null) : `v${s.strategy_version}`, s.status_label, s.rank_in_strategy,
      s.buy_date, s.buy_price, s.shares, s.amount, s.position_pct, s.sell_date, s.sell_price, s.exit_reason, s.hold_days,
      s.holding ? null : s.return_pct, s.excess_pct, s.holding ? null : s.pnl, s.holding ? (s.float_return_pct ?? null) : null, s.holding ? (s.float_pnl ?? null) : null,
    ].map(csvField).join(","));
  }
  return `﻿${lines.join("\r\n")}\r\n`;
}

export function modeCsvFileName(record: Pick<ModeRunRecord, "name" | "mode_version" | "run_id">): string {
  const name = record.name.replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 40) || "模式";
  return `${name}_v${record.mode_version}_${record.run_id}.csv`;
}

/** 各战法拆分那一行跳到哪份战法报告；那条战法没单独回测过就跳到战法库里的它 */
export function strategyHref(link: { kind: "tactic" | "preset"; id: string; run_id: string | null } | undefined): { to: string; report: boolean } | null {
  if (!link) return null;
  if (link.run_id) return { to: `/modes/report/${encodeURIComponent(link.run_id)}`, report: true };
  const id = encodeURIComponent(link.id);
  return { to: link.kind === "tactic" ? `/modes?view=tactics&tactic=${id}` : `/modes?view=tactics&preset=${id}`, report: false };
}
