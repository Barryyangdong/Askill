/**
 * 龙虎榜收盘详榜与 15 日趋势。逐日披露经 day_inputs.ts:往日那天定稿(18:30 以后取全、两市都有)的那份算出的一天
 * 存成小文件、以后直接读;今天的常备一轮里同一份今天的龙虎榜只取一次。半张榜、没取到的日子照原来那样取。
 */
import { localClock } from "../../notify.ts";
import { ServiceError, type FetchResult, type ServiceContext } from "../../service.ts";
import { pool, SCHEDULE_TZ } from "../schedule.ts";
import { dayFetch, settledRow } from "./day_inputs.ts";
import { tradeWindow, validDate } from "./history.ts";

const SOURCE = "东方财富龙虎榜公开披露 · 游资为 Tushare 公开示例的营业部标签样本";
/** 东财没取到、用了交易所原文的那天(取数层 cn_review_dragon 的 extra.via = exchange) */
const EXCHANGE_SOURCE = "东财没取到，用的深交所、上交所交易公开信息（深交所成交额只公布到 0.01 亿元）";
/** 取数层行格式的版本(review_dragon.py 的 LABELS_VERSION):旧版本的快照按新版本重取。3 = 行里有个股成交额 amount */
const LABELS_VERSION = 3;
const DAYS = 15;

type Amounts = { buy: number | null; sell: number | null; net: number | null; turnover: number | null };
type Seat = Amounts & { name: string; seat: string };
type Group = Amounts & { seats: Seat[] };
export type DragonRow = { symbol: string; name: string; board: string; pct: number | null; span: number | null; seat_complete?: boolean;
  reason?: string; amount?: number | null; total: Amounts; hot: Group; institution: Group };
/** via = exchange:东财没取到,这一天用的交易所原文(只有名单、原因和个股成交额,席位和买卖额是缺的) */
export type Daily = { date: string; rows: DragonRow[]; gaps: string[]; fetched_at?: string; via?: "exchange" };
function queryDate(query: Record<string, string>) {
  const date = query.date ?? "";
  if (!validDate(date) || date > localClock(new Date(), SCHEDULE_TZ).day)
    throw new ServiceError("bad_query", "请指定有效的复盘日期。");
  if (query.refresh !== undefined && query.refresh !== "1") throw new ServiceError("bad_query", "refresh 只能是 1");
  return date;
}

const labelsOf = (r: FetchResult) => (r.envelope.extra as { seat_labels_version?: number } | undefined)?.seat_labels_version;
const unverified = (date: string): Daily => ({ date, rows: [], gaps: [`${date} 暂未核验龙虎榜披露`] });

/** 一份取数结果 → 那天的披露 */
function dailyOf(date: string, result: FetchResult): Daily {
  const { envelope, fetched_at } = result;
  const extra = envelope.extra as (Partial<Daily> & { seat_labels_version?: number }) | undefined;
  if ((envelope.status === "ok" || envelope.status === "partial") &&
      extra?.date === date && Array.isArray(extra.rows) && extra.rows.length) {
    const gaps = Array.isArray(extra.gaps) ? [...extra.gaps] : [];
    if (extra.seat_labels_version !== LABELS_VERSION) gaps.push(`${date} 暂时使用上次的游资标签。`);
    return { date, rows: extra.rows, gaps, fetched_at, ...(extra.via === "exchange" ? { via: "exchange" as const } : {}) };
  }
  return unverified(date);
}

/** 某天的龙虎榜披露;没核验到 = rows 空、gaps 写明(个股档案也读这一份) */
export async function readDaily(ctx: ServiceContext, date: string, refresh: boolean, signal: AbortSignal): Promise<Daily> {
  // 那天定稿的那份算出的一天已经存着(往日读存档);旧标签的那份要按新标签重取,不直接用
  const kept = refresh ? undefined : settledRow(ctx, "cn_review_dragon", date, "dragon", (r) => (labelsOf(r) === LABELS_VERSION ? dailyOf(date, r) : null), import.meta.url, { day: date });
  if (kept) return kept;
  try {
    const request = { endpoint: "cn_review_dragon", args: { day: date }, refresh, signal, timeout_ms: 45_000 };
    let result = await dayFetch(ctx, request);
    if (result.cached && labelsOf(result) !== LABELS_VERSION) {
      try {
        const updated = await dayFetch(ctx, { ...request, refresh: true });
        if (updated.envelope.status === "ok" || updated.envelope.status === "partial") result = updated;
      } catch (error) {
        if (signal.aborted) throw error;
      }
    }
    return dailyOf(date, result);
  } catch (error) {
    if (signal.aborted) throw error;
  }
  return unverified(date);
}

/** 只累加逐日可核实的营业部披露。同标签可能覆盖多家营业部，保留逐笔明细供核对。 */
export function disclosurePaths(days: Daily[]) {
  const series = [...days].sort((a, b) => a.date.localeCompare(b.date)).map(day => ({
    ...day, byStock: new Map(day.rows.map(row => [row.symbol, row])),
  }));
  const pairs = new Map<string, {name:string;symbol:string;stock:string;board:string}>();
  for (const day of series) for (const row of day.rows) for (const seat of row.hot.seats) {
    pairs.set(seat.name + ":" + row.symbol, { name: seat.name, symbol: row.symbol, stock: row.name, board: row.board });
  }
  return [...pairs.values()].map(pair => {
    const path = series.map(day => {
      const row = day.byStock.get(pair.symbol);
      const seats = row?.hot.seats.filter(s => s.name === pair.name) ?? [];
      const status = !day.rows.length ? "未采集" : !row ? "股票未上榜" :
        row.seat_complete === false ? "席位不全" : !seats.length ? "该标签未披露" :
        seats.some(s => !Number.isFinite(s.net)) ? "净额缺失" : "已披露";
      const net = status === "已披露" ? Math.round(seats.reduce((sum,s) => sum+s.net!,0)*100)/100 : null;
      return {date:day.date, span:row?.span ?? null, status, net, seats};
    });
    const shown = path.filter(d => d.seats.length);
    const single = shown.filter(d => d.span === 1);
    const net = single.length && single.every(d => d.net !== null)
      ? Math.round(single.reduce((sum,d) => sum+d.net!,0)*100)/100 : null;
    return {...pair, net, days:single.length, last_date:shown.at(-1)!.date, path};
  }).sort((a,b) => Math.abs(b.net ?? 0)-Math.abs(a.net ?? 0) || b.last_date.localeCompare(a.last_date));
}

function dailyTrend({ date, rows }: Daily) {
  const singleDay = rows.filter(row => row.span === 1);
  const sum = (group: "total" | "hot" | "institution", field: "turnover" | "net") => {
    if (!singleDay.length || singleDay.some(row => row[group][field] === null)) return null;
    return Math.round(singleDay.reduce((acc, row) => acc + row[group][field]!, 0) * 100) / 100;
  };
  const amounts = (group: "total" | "hot" | "institution") => ({ turnover: sum(group, "turnover"), net: sum(group, "net") });
  return { date, total: amounts("total"), hot: amounts("hot"), institution: amounts("institution") };
}

export async function reviewDragon(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal) {
  const date = queryDate(query);
  const data = await readDaily(ctx, date, query.refresh === "1", signal);
  return { ...data, source: data.via === "exchange" ? EXCHANGE_SOURCE : SOURCE, estimates: disclosurePaths([data]) };
}

export async function reviewDragonTrend(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal) {
  const date = queryDate(query);
  const { window, gap, targetPresent } = await tradeWindow(ctx, date, DAYS, signal);
  if (!targetPresent) return { date, series: [], estimates: [], gaps: [gap ?? "所选日期未在交易日窗口中。"], source: SOURCE };
  const days = await pool(window, 3, day => readDaily(ctx, day, day === date && query.refresh === "1", signal));
  const gaps = [...(gap ? [gap] : []), ...days.flatMap(day => day.gaps)];
  return { date, series: days.map(dailyTrend), estimates: disclosurePaths(days), gaps: [...new Set(gaps)], source: SOURCE };
}
