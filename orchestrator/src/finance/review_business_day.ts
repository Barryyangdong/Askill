import type { PageBlockResult } from "../service.ts";

type Evidence = { field?: string; period?: string; record_key?: string };
const periodRange = /^(\d{4}-\d{2}-\d{2})(?:\.\.(\d{4}-\d{2}-\d{2}))?$/;

/** 证据里两市成交额最新到哪一天(只认不晚于 day 的);一条都没有给 undefined */
function newestAmountDay(rows: Evidence[], day: string): string | undefined {
  return rows.filter(row => row?.field === "market_amount_total" && row.record_key === `amount|${row.period}` &&
    /^\d{4}-\d{2}-\d{2}$/.test(row.period ?? "") && row.period! <= day)
    .map(row => row.period!).sort().at(-1);
}

/**
 * 存着的整屏结果里,指数标着「齐了」、两市成交额却停在前几天:核对加上这一条(2026-12-24)以前存的,
 * 量比、均值、最新成交都是旧的那天的数。这样的存档不能再用(见 review_archive.ts 的 readFile)。
 */
export function amountBehind(page: unknown, day: string): boolean {
  const blocks = (page as { blocks?: PageBlockResult[] } | null)?.blocks;
  return Array.isArray(blocks) && blocks.some(b => b?.id === "trend" && b.status === "ok" &&
    newestAmountDay(Array.isArray(b.envelope?.evidence) ? b.envelope.evidence as Evidence[] : [], day) !== day);
}

/**
 * 存着的近 5 天里,龙头谱系有一只没走到那天、又没写明为什么:那天的日 K 源站还没给就存下的(2026-12-28 的两只),
 * 累计涨跌其实是前一天的。不能再用。停牌的会写明,不算。
 */
export function lineageBehind(weekly: unknown): boolean {
  const w = weekly as { date?: unknown; lineage?: { series?: { date?: unknown }[]; series_warning?: unknown }[] } | null;
  return Array.isArray(w?.lineage) && w.lineage.some(l => {
    const last = Array.isArray(l?.series) ? l.series.at(-1)?.date : undefined;
    return last === undefined || last !== w.date && !l.series_warning;
  });
}

/** A fetch timestamp establishes when a snapshot could be final, never which session its values describe. */
export function closedReviewBlock(block: PageBlockResult, context: Record<string, unknown> | null): PageBlockResult {
  if (block.status !== "ok" && block.status !== "partial") return block;
  const envelope = block.envelope;
  const day = context?.review_date;
  const missing = (error: string): PageBlockResult => ({
    id: block.id, title: block.title, note: block.note, status: "missing", error,
  });
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !envelope || context?.live || context?.session_phase === "unknown")
    return missing("无法确认复盘交易日。");
  const cutoff = Date.parse(day + "T15:00:00+08:00");
  if (!(Date.parse(String(envelope.fetched_at ?? block.fetched_at ?? "")) >= cutoff))
    return missing(`${day} 的收盘快照尚未取得。`);

  const rows: Evidence[] = Array.isArray(envelope.evidence) ? envelope.evidence : [];
  const extra = (envelope.extra ?? {}) as { source_close_date?: string; distribution_date?: string; exchange_close_dates?: Record<string,string>; total?: number };
  if ((block.id === "board_flow" || block.id === "turnover") && extra.source_close_date !== day)
    return missing(`来源没有可核验的 ${day} 收盘榜单。`);
  if (block.id === "board_flow" && block.via_fallback && (
    typeof extra.total !== "number" || rows.filter(row => row.field === "board_main_net_today" && row.period === day).length !== extra.total
  )) return missing(`${day} 的备用行业收盘榜不完整。`);

  // These sources publish on their own schedules. Preserve their dated observations.
  const publishedIndicator = ["margin", "valuation", "bond"].includes(block.id);
  const periodEnd = (row: Evidence) => {
    const match = periodRange.exec(String(row?.period ?? ""));
    return match ? match[2] ?? match[1] : undefined;
  };
  const amountDay = newestAmountDay(rows, day);
  const accepted = rows.filter(row => {
    const end = periodEnd(row);
    if (!end || end > day) return false;
    if (publishedIndicator) return true;
    if (block.id === "trend" && row.field === "market_amount_total") return row.record_key === `amount|${row.period}`;
    if (block.id === "trend" && /^market_amount_ma(?:20|60)$/.test(row.field ?? "")) return end === amountDay;
    if (end !== day) return false;
    if (block.id !== "breadth") return true;
    if (row.record_key?.startsWith("dist|")) return extra.distribution_date === day;
    const exchange = /^exchange\|(SH|SZ|BJ)$/.exec(row.record_key ?? "");
    return !!exchange && extra.exchange_close_dates?.[exchange[1]!] === day;
  });
  const gaps = Array.isArray(envelope.missing) ? envelope.missing : [];
  if (publishedIndicator && rows.some(row => (periodEnd(row) ?? "") > day)) {
    // 两融是逐日一行的:回看时截到那天,就是那天公布的数。只有最新一天才给的几项(融资余额、融券余额、占流通市值)那天的已经没有了
    if (block.id === "margin" && accepted.some(row => row.record_key === `margin|${day}`))
      return { ...block, business_date: day, envelope: { ...envelope, evidence: accepted,
        missing: [...gaps, { reason: `融资余额、融券余额和占流通市值的比例只公布最新一天的，${day} 的没有存下。`, period: day }] } };
    // A rolled calculation with a later/latest session cannot be reconstructed by deleting its newer rows.
    return missing(`该指标包含 ${day} 之后的观测，无法核验本次复盘值。`);
  }
  const observationDay = publishedIndicator
    ? accepted.filter(row => row.field !== "series_points" && row.period === periodEnd(row))
      .map(row => row.period!).sort().at(-1)
    : accepted.some(row => periodEnd(row) === day) ? day : amountDay;
  if (!observationDay)
    return missing(`来源没有可核验的 ${day} 收盘数据。`);
  const reviewed = block.id === "breadth" ? { ...envelope, extra: {
    ...extra, date: day, ...(extra.distribution_date === day ? {} : { bucket_total: null }),
  } } : envelope;
  // 指数是当天的、成交额还停在前几天:指数照给,但这一块不算齐(不进数据仓,后台下一轮接着取)
  const amountLate = block.id === "trend" && observationDay === day && amountDay !== day;
  if (accepted.length === rows.length && observationDay === day && !amountLate)
    return { ...block, envelope: reviewed, business_date: day };

  const reason = amountLate
    ? `${day} 的两市成交额还没取到${amountDay ? `，成交额截到 ${amountDay}` : ""}；指数是当天收盘的。`
    : observationDay < day
    ? `${day} 暂未取得，已核验数据截至 ${observationDay}。`
    : `部分记录的日期与 ${day} 收盘口径不符，仅展示已核验的数据。`;
  return { ...block, business_date: observationDay, status: "partial", error: reason, envelope: {
    ...reviewed, evidence: accepted, missing: [...gaps, { reason, period: day }], status: "partial",
  } };
}
