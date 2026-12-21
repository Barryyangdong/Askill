import { pyRound, sum } from "../../../../../orchestrator/src/finance/journal/num.ts";
import type { JournalRow } from "../lib/journal.ts";

type ClosedRow = JournalRow & { realized_pnl: number; pnl_pct: number };

function stats(rows: ClosedRow[]) {
  const wins = rows.filter(r => r.pnl_pct > 0).length;
  const losses = rows.filter(r => r.pnl_pct < 0).length;
  const decided = wins + losses;
  return {
    count: rows.length, wins, losses, flat: rows.length - decided,
    // 沿用整本日志按收益率区分胜负的口径，持平不进分母，净盈亏只加已扣费的金额。
    rate: decided ? pyRound(wins / decided, 3) : null,
    net: rows.length ? pyRound(sum(rows.map(r => r.realized_pnl)), 2) : null,
  };
}

function by(rows: ClosedRow[], group: (r: ClosedRow) => string) {
  const groups = new Map<string, ClosedRow[]>();
  for (const r of rows) {
    const key = group(r);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  }
  return [...groups].map(([label, items]) => ({ label, ...stats(items) }));
}

function period(r: ClosedRow) {
  const d = r.hold_days;
  return d == null ? "天数未知" : d === 1 ? "隔日" : d <= 3 ? "2–3 天" : "4 天及以上";
}

/** 只在当前抽屉中核对刚保存的流水编号。不拼入旧仓、补记或未清仓部分的收益。 */
export function importReview(rows: readonly JournalRow[], ids: readonly string[]) {
  const batch = new Set(ids);
  const unmatched = new Set(batch);
  const complete: ClosedRow[] = [];
  const excluded = { 未清仓: 0, 跨批次: 0, 期初持仓: 0, 底仓未核: 0, 明细不全: 0 };
  const matched = rows.filter(r => r.kind === "episode" && r.episode?.fills.some(f => batch.has(f.trade_id)));
  for (const r of matched) {
    const e = r.episode!;
    for (const id of e.trade_ids) unmatched.delete(id);
    if (!e.closed) excluded.未清仓++;
    // 现金分红可能在清仓后才到账。它不会改变净交易盈亏，旧的送转却会影响股数。
    else if (!e.fills.every(f => batch.has(f.trade_id))
      || ((e.has_split || !e.dividends) && !e.trade_ids.every(id => batch.has(id)))) excluded.跨批次++;
    else if (e.from_opening || e.fills.some(f => f.type === "opening")) excluded.期初持仓++;
    else if (e.settlement_warning || r.hold_days === 0) excluded.底仓未核++;
    else if (!e.last_sell || e.open_shares > 0 || !Number.isFinite(r.realized_pnl) || !Number.isFinite(r.pnl_pct)
      || !e.fills.some(f => f.type === "buy") || !e.fills.some(f => f.type === "sell")
      || !e.fills.every(f => e.trade_ids.includes(f.trade_id))) excluded.明细不全++;
    else complete.push(r as ClosedRow);
  }

  const largest = complete.reduce<ClosedRow | null>((best, r) =>
    Math.abs(r.realized_pnl) > Math.abs(best?.realized_pnl ?? 0) ? r : best, null);
  const periods = by(complete, period);
  const labels = ["隔日", "2–3 天", "4 天及以上", "天数未知"];
  periods.sort((a, b) => labels.indexOf(a.label) - labels.indexOf(b.label));
  return {
    matched, unmatched: unmatched.size, complete, excluded, ...stats(complete),
    gain: pyRound(sum(complete.map(r => Math.max(0, r.realized_pnl))), 2),
    loss: pyRound(sum(complete.map(r => Math.min(0, r.realized_pnl))), 2),
    estimated: complete.filter(r => r.episode!.fees_are_estimated).length,
    largest, withoutLargest: largest ? stats(complete.filter(r => r !== largest)).net : null,
    periods,
    playbooks: complete.some(r => r.playbook) ? by(complete, r => r.playbook || "未标注") : [],
    plans: complete.some(r => r.as_planned != null) ? by(complete, r =>
      r.as_planned == null ? "未标注" : r.as_planned ? "按规矩" : "规矩外") : [],
    pending: complete.filter(r => !r.playbook || r.as_planned == null),
  };
}

export type ImportReviewData = ReturnType<typeof importReview>;
