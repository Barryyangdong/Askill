/**
 * 模式报告的纯函数：资金格、仓位影响、对比上一次。数字全部来自报告，这里只排版。
 * 样本明细的筛选、排序、分页和 CSV 在服务端（orchestrator/src/finance/tactic_samples.ts）。
 */
import { fmtMoney, fmtPct, rangeLabel, toneOf, type DividendEntry, type ModePreviousReport, type ModeReport, type ModeRunRecord, type ModeRunSummary } from "../lib/tactics";
import { deltaOf, type Delta } from "./compare";
import { reportOrigin, tacticDetailHref } from "./reportModel";

export interface ReportCell {
  key: string; label: string; text: string; tone?: string; sub?: string; hint?: string;
  /** 对比上一次时：上一次的显示文字和差值 */
  prevText?: string; delta?: Delta;
}

const absOrNull = (v: number | null | undefined) => (v === null || v === undefined ? null : Math.abs(v));

/** 资金各格怎么算（和计算程序的口径一致：契约第 7 节） */
export const CAPITAL_HINTS = {
  total_return: "区间最后一天的总资产 ÷ 初始资金 − 1，已扣费用和滑点。总资产 = 现金 + 持仓按当日收盘价的市值，所以含还没卖的持仓的浮动盈亏",
  max_drawdown: "按每天收盘的总资产算：从之前的最高点跌到之后最低点的最大幅度",
  realized: "已经卖出的各笔盈亏相加",
  float: "还没卖的持仓按最后一天收盘价算的盈亏",
  flat: "收盘时一只股票都没持有的交易日",
} as const;

/**
 * 资金这一排：初始、期末、累计收益、最大回撤、已了结盈亏、持仓浮动盈亏、空仓日。
 * prev = 上一次回测的摘要（对比时给）；prevFull = 上一次那份报告里的资金块（已了结、浮动、空仓日要它，读不到就这三格没法比）。
 */
export function capitalCells(report: Pick<ModeReport, "capital" | "stats">, prev?: ModeRunSummary["capital"] | null, prevFull?: ModePreviousReport["capital"] | null): ReportCell[] {
  const c = report.capital, d = c.max_drawdown;
  // 已了结、浮动和样本是记到区间后跟踪那天的（契约第 13 节）：格子下面写明记到哪天
  const through = c.tracked?.through && c.tracked.days > 0 ? `记到 ${c.tracked.through}` : null;
  const cmp = (now: number | null | undefined, was: number | null | undefined, unit: "money" | "pp" | "int", text: (v: number) => string): Pick<ReportCell, "prevText" | "delta"> =>
    (prev ? { prevText: was === null || was === undefined ? "没有数" : text(was), delta: deltaOf(now, was, unit, was === null || was === undefined ? undefined : text(was)) } : {});
  return [
    { key: "initial", label: "初始资金", text: fmtMoney(c.initial), ...cmp(c.initial, prev?.initial, "money", (v) => fmtMoney(v)) },
    { key: "final", label: "期末资金", text: fmtMoney(c.final), ...cmp(c.final, prev?.final, "money", (v) => fmtMoney(v)) },
    { key: "total_return", label: "累计收益", text: fmtPct(c.total_return_pct, 2, true), tone: toneOf(c.total_return_pct), sub: `盈亏 ${fmtMoney(c.pnl, 0, true)}`, hint: CAPITAL_HINTS.total_return, ...cmp(c.total_return_pct, prev?.total_return_pct, "pp", (v) => fmtPct(v, 2, true)) },
    // 回撤按幅度比：↑ 是回撤变深
    { key: "max_drawdown", label: "最大回撤", text: d.pct ? `-${fmtPct(Math.abs(d.pct))}` : fmtPct(d.pct ?? 0), tone: d.pct ? "text-down" : undefined, sub: d.amount ? `${fmtMoney(d.amount)} 元` : undefined, hint: CAPITAL_HINTS.max_drawdown, ...cmp(absOrNull(d.pct ?? 0), absOrNull(prev?.max_drawdown_pct), "pp", (v) => (v ? `-${fmtPct(v)}` : fmtPct(0))) },
    { key: "realized", label: "已了结盈亏", text: fmtMoney(c.realized_pnl, 0, true), tone: toneOf(c.realized_pnl), hint: CAPITAL_HINTS.realized, ...(through ? { sub: through } : {}), ...cmp(c.realized_pnl, prevFull?.realized_pnl, "money", (v) => fmtMoney(v, 0, true)) },
    { key: "float", label: "持仓浮动盈亏", text: fmtMoney(c.float_pnl, 0, true), tone: toneOf(c.float_pnl), hint: CAPITAL_HINTS.float, sub: `还在持有 ${report.stats.holding ?? 0} 笔${through ? `，${through}` : ""}`, ...cmp(c.float_pnl, prevFull?.float_pnl, "money", (v) => fmtMoney(v, 0, true)) },
    { key: "dividends", label: "现金分红", text: c.dividends === undefined ? "没有数" : fmtMoney(c.dividends), sub: c.dividends === undefined ? "这份报告是旧口径，没有单独记分红" : `${c.dividend_log?.length ?? 0} 笔，已记进现金，不扣红利税`, ...cmp(c.dividends, prevFull?.dividends, "money", (v) => fmtMoney(v)) },
    { key: "flat", label: "空仓日", text: `${c.flat_days} 天`, sub: `占 ${fmtPct(c.flat_days_pct, 1)}`, hint: CAPITAL_HINTS.flat, ...cmp(c.flat_days, prevFull?.flat_days, "int", (v) => `${v} 天`) },
  ];
}

/**
 * 区间后跟踪的说明（契约第 7 节第 10 条、第 13 节）：区间最后一天之后不再选股，已经选出的候选和没卖掉的持仓接着记到全部了结或面板最后一天。
 * 已了结盈亏、浮动盈亏和样本记到那天；期末资金、累计收益、资金曲线、最大回撤只算区间内。和「已了结 + 浮动」对账用 tracked.pnl，不用期末 − 初始。
 */
export function trackedText(c: ModeReport["capital"], end: string): { title: string; lines: string[]; matches: boolean | null } | null {
  const t = c.tracked;
  if (!t || !t.through) return null;
  const sum = Math.round((c.realized_pnl + c.float_pnl) * 100) / 100;
  const matches = t.pnl === null ? null : Math.abs(sum - t.pnl) < 0.05;
  // 对得上但差几分钱：写明是逐笔四舍五入，不让两个数看着打架
  const cents = t.pnl === null ? 0 : Math.round(Math.abs(sum - t.pnl) * 100) / 100;
  const roundNote = matches && cents > 0 ? `，相差 ${cents.toFixed(2)} 元来自逐笔金额的四舍五入` : "";
  // 区间就结束在面板最后一天：没有往后的交易日可跟踪，两种口径是同一个数
  if (t.days <= 0) {
    return {
      title: "对账口径",
      lines: [
        `区间结束在 ${end}，面板上没有更晚的交易日，不往后跟踪${t.still_holding ? `；还有 ${t.still_holding} 只没卖，浮动盈亏按 ${end} 的收盘价算` : ""}。`,
        `已了结 ${fmtMoney(c.realized_pnl, 2, true)} 加浮动 ${fmtMoney(c.float_pnl, 2, true)} 等于 ${fmtMoney(sum, 2, true)}，就是期末资金减初始资金${t.pnl === null ? "" : `（${fmtMoney(t.pnl, 2, true)}）`}${roundNote}。`,
      ],
      matches,
    };
  }
  return {
    title: "区间后跟踪",
    lines: [
      `区间到 ${end} 为止；之后不再选股，已经选出的候选和没卖掉的持仓接着记到 ${t.through}（${t.days} 个交易日）${t.still_holding ? `，到那天还有 ${t.still_holding} 只没卖` : "，到那天全部了结"}。`,
      `记到 ${t.through} 的总盈亏 ${t.pnl === null ? "没有数" : fmtMoney(t.pnl, 2, true)}${t.total_return_pct === null ? "" : `（${fmtPct(t.total_return_pct, 2, true)}）`}；已了结 ${fmtMoney(c.realized_pnl, 2, true)} 加浮动 ${fmtMoney(c.float_pnl, 2, true)} 等于 ${fmtMoney(sum, 2, true)}${roundNote}，对账用这个数，不用期末资金减初始资金。`,
      `期末资金 ${fmtMoney(c.final)}、累计收益、资金曲线和最大回撤只算到 ${end}。`,
    ],
    matches,
  };
}

/** 最大回撤的起止和修复日，一句话 */
export function drawdownText(d: ModeReport["capital"]["max_drawdown"]): string {
  if (!d.pct || !d.peak_date || !d.trough_date) return "区间里总资产没有回撤过。";
  const fix = d.recovered_date ? `${d.recovered_date} 回到回撤前的高点` : (d.note ?? "到区间结束还没有回到回撤前的高点");
  return `最大回撤 ${d.pct.toFixed(2)}%：${d.peak_date}（总资产 ${fmtMoney(d.peak_equity)}）到 ${d.trough_date}（${fmtMoney(d.trough_equity)}），${fix}。`;
}

/** 仓位影响：名额、额度、空仓和风控各挡掉了多少笔信号。prev = 上一次的仓位影响（对比时给；null = 上一次没有这块） */
export function impactCells(p: ModeReport["position_impact"], prev?: ModePreviousReport["position_impact"]): ReportCell[] {
  const cmp = (now: number, was: number | null | undefined, unit: "int" | "pp" = "int"): Pick<ReportCell, "prevText" | "delta"> =>
    (prev === undefined ? {} : { prevText: was === null || was === undefined ? "没有数" : unit === "pp" ? fmtPct(was, 1) : String(was), delta: deltaOf(now, was, unit) });
  return [
    { key: "no_open", label: "空仓未买", text: String(p.no_open), hint: "仓位档位为 0，或风控禁止开新仓", ...cmp(p.no_open, prev?.no_open) },
    { key: "no_quota", label: "额度不足未买", text: String(p.no_quota), hint: "仓位上限、预留、单票上限或现金不够买一手", ...cmp(p.no_quota, prev?.no_quota) },
    { key: "slot_full", label: "名额已满未买", text: String(p.slot_full), ...cmp(p.slot_full, prev?.slot_full) },
    { key: "crowded", label: "同刻被挤掉", text: String(p.crowded), hint: "同一时刻候选多于空余名额", ...cmp(p.crowded, prev?.crowded) },
    { key: "theme_full", label: "同题材已满未买", text: String(p.theme_full), ...cmp(p.theme_full, prev?.theme_full) },
    { key: "already_held", label: "已持有不重复买", text: String(p.already_held), ...cmp(p.already_held, prev?.already_held) },
    { key: "risk", label: "风控触发", text: `${p.risk_triggered} 次`, ...cmp(p.risk_triggered, prev?.risk_triggered) },
    { key: "flat", label: "空仓日占比", text: fmtPct(p.flat_days_pct, 1), ...cmp(p.flat_days_pct, prev?.flat_days_pct, "pp") },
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

/** 有同口径的单战法报告时带入来源报告，否则在当前模式直接打开对应版本的详情。 */
export function strategyHref(link: { kind: "tactic" | "preset"; id: string; run_id: string | null } | undefined,
  version?: number | null, source?: Pick<ModeRunRecord, "mode_id" | "run_id">): { to: string; report: boolean } | null {
  if (!link) return null;
  const origin = reportOrigin("", source?.mode_id);
  if (!link.run_id) return { to: tacticDetailHref({ ...link, version }, origin), report: false };
  if (source) origin.set("sourceRun", source.run_id);
  return { to: "/modes/report/" + encodeURIComponent(link.run_id) + (origin.size ? "?" + origin : ""), report: true };
}

/** 一笔分红送转写成一句：「每 10 股派 3 元，记进现金 1,200 元；送转 400 股」 */
export function dividendText(d: DividendEntry): string {
  const parts: string[] = [];
  if (d.per10_cash) parts.push(`每 10 股派 ${d.per10_cash} 元`);
  if (d.cash) parts.push(`记进现金 ${fmtMoney(d.cash, 2)} 元`);
  if (d.bonus_shares) parts.push(`${d.per10_shares ? `每 10 股送转 ${d.per10_shares} 股，` : ""}加 ${d.bonus_shares} 股`);
  return parts.join("；") || "没有派现和送转";
}
