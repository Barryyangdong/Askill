/**
 * GET /view/journal_entry。只给本机交易日志页，忽略请求参数，绝不提供给 AI 或 MCP。
 * 前序特征严格截止到买入前一交易日收盘。入场当日仅提供开盘和两项价格基准供事后比对。
 */
import { localClock } from "../../notify.ts";
import type { ServiceContext } from "../../service.ts";
import { SCHEDULE_TZ } from "../schedule.ts";
import { entryPanel, quote, type EntryDays } from "./entry_panel.ts";
import { pyRound } from "./num.ts";
import type { JournalRow } from "./rows.ts";
import { computeJournal, loadJournalData } from "./view.ts";

const LIMIT = 366;
const NOTE = `取最近 ${LIMIT} 个实际买入日，按每轮首笔买入匹配战法日线。情绪采用战法默认口径（0–100 分），走势截至前一交易日收盘，涨跌幅和比率用百分数。入场日开盘价、前收参考价和涨停价（元）只供事后核对。缺数不补零。`;
const MOODS = ["ice", "cold", "neutral", "warm", "hot"] as const;
type Mood = typeof MOODS[number];

export interface EntryRow {
  key: string; date: string; prev_date: string | null;
  prev_mood: Mood | null; prev_emotion_index: number | null;
  prev_pct: number | null; prev_5d_pct: number | null;
  prev_lb: number | null; prev_zt: boolean | null; prev_zb: boolean | null;
  prev_zt_count: number | null; prev_max_lb: number | null;
  prev_zb_rate: number | null; prev_up_ratio: number | null;
  first_open: number | null; first_prev_close: number | null; first_limit_up: number | null;
  gap: string | null;
}

const count = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
const percent = (v: unknown) => typeof v === "number" && v >= 0 && v <= 100 ? pyRound(v, 2) : null;

function match(row: JournalRow, panel: EntryDays | null): EntryRow {
  const first = panel && quote(panel.day, row.symbol);
  const prev = panel?.past[0];
  const market = prev?.market ?? {};
  const index = percent(market.emotion_index);
  const mood = MOODS.find(m => m === market.market_mood) ?? null;
  // 战法默认档位的切点为 20/40/60/80（gate.py）。冲突时两项都不展示，缺项不自行重算。
  const conflict = mood !== null && index !== null && MOODS[Math.min(4, Math.floor(index / 20))] !== mood;
  const quotes = panel?.past.map(d => quote(d, row.symbol)) ?? [];
  const last = quotes[0];
  const one = last?.pc && last.c ? pyRound((last.c / last.pc - 1) * 100, 2) : null;
  // 用每天的除权参考价连乘，不拿除权前的旧收盘价当分母，也不跨停牌补足五天。
  const five = quotes.length === 5 && quotes.every(q => q?.pc && q.c)
    ? pyRound((quotes.reduce((v, q) => v * (q!.c! / q!.pc!), 1) - 1) * 100, 2) : null;
  const up = first?.up;
  // 页面会核对首日所有分笔。任一分笔超过理论上限，就不把这一天的成交归成涨停价成交。
  const limit = up && !row.episode!.fills.some(f => f.date === row.date && f.type === "buy" && f.price > up + 1e-6) ? up : null;
  const gaps: string[] = [];
  if (!panel) gaps.push("入场日行情未覆盖或正在更新");
  else {
    if (!first?.o || !first.pc) gaps.push("入场日开盘价或参考价缺失");
    else if (limit === null) gaps.push("入场日无可靠涨停价");
    if (!prev) gaps.push("前一交易日行情缺失或日期不连续");
    else {
      if (!mood || index === null || conflict) gaps.push("前日情绪数据不全或冲突");
      if (count(market.zt_count) === null || count(market.max_lb) === null || percent(market.zb_rate) === null || percent(market.up_ratio) === null)
        gaps.push("前日部分市场统计缺失");
      if (one === null) gaps.push("前日个股停牌或行情缺失");
      else {
        if (last?.lb == null || last.zt === null || last.zb === null) gaps.push("前日板位信息不全");
        if (five === null) gaps.push("入场前不足五个连续交易日行情");
      }
    }
  }
  return {
    key: row.key, date: row.date, prev_date: prev?.date ?? null,
    prev_mood: conflict ? null : mood, prev_emotion_index: conflict ? null : index,
    prev_pct: one, prev_5d_pct: five, prev_lb: last?.lb ?? null, prev_zt: last?.zt ?? null, prev_zb: last?.zb ?? null,
    prev_zt_count: count(market.zt_count), prev_max_lb: count(market.max_lb),
    prev_zb_rate: percent(market.zb_rate), prev_up_ratio: percent(market.up_ratio),
    first_open: first?.o ?? null, first_prev_close: first?.pc ?? null, first_limit_up: limit,
    gap: gaps.join("，") || null,
  };
}

export async function journalEntry(ctx: ServiceContext, _query: Record<string, string>, signal: AbortSignal, now = new Date()) {
  const unavailable = (reason: string) => ({ available: false as const, reason, note: NOTE, rows: [] as EntryRow[] });
  signal.throwIfAborted();
  const data = await loadJournalData(ctx);
  if (!data.settings.fees) return unavailable(data.settings.problem ?? "交易日志设置有问题");
  const today = localClock(now, SCHEDULE_TZ).day;
  const byDate = new Map<string, JournalRow[]>();
  // 交易日志按入场日倒序排列。同日多笔交易共享一份日线，不因流水多就截断某一天。
  for (const row of computeJournal(data, data.settings.fees).rows) {
    if (!row.episode || row.episode.from_opening || row.date > today) continue;
    if (!byDate.has(row.date)) {
      if (byDate.size === LIMIT) break;
      byDate.set(row.date, []);
    }
    byDate.get(row.date)!.push(row);
  }
  if (!byDate.size) return unavailable("还没有可核对入场日的买入成交，期初持仓和补记不参与");
  const read = await entryPanel(ctx, signal);
  if (!read) return unavailable("战法日线暂未就绪，无法匹配入场前行情");
  const rows: EntryRow[] = [];
  for (const [date, group] of byDate) {
    const days = await read(date);
    for (const row of group) rows.push(match(row, days));
  }
  return { available: true as const, rows, note: NOTE };
}
