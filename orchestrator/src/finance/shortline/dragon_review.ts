/**
 * 龙虎榜收盘详榜与 15 日趋势。逐日披露经 day_inputs.ts:往日那天定稿(18:30 以后取全、两市都有)的那份算出的一天
 * 存成小文件、以后直接读;今天的常备一轮里同一份今天的龙虎榜只取一次。半张榜、没取到的日子照原来那样取。
 */
import { localClock } from "../../notify.ts";
import { ServiceError, type FetchResult, type ServiceContext } from "../../service.ts";
import { noteStaleServed, outsideReadScope, staleAllowed } from "../../snapshot.ts";
import { pool, SCHEDULE_TZ } from "../schedule.ts";
import { dayFetch, settledRow } from "./day_inputs.ts";
import { tradeWindow, validDate } from "./history.ts";
import { backgroundLane, refreshInBackground } from "./stale_refresh.ts";

const SOURCE = "东方财富龙虎榜公开披露 · 游资、量化、拉萨天团按营业部席位对照表认，是市场俗称，不是交易所披露的身份";
/** 东财没取到、用了交易所原文的那天(取数层 cn_review_dragon 的 extra.via = exchange) */
const EXCHANGE_SOURCE = "东财没取到，用的深交所、上交所交易公开信息（深交所成交额只公布到 0.01 亿元）";
/**
 * 取数层行格式的版本(dragon_seats.py 的 SEATS_VERSION):旧版本的快照按新版本重取。3 = 行里有个股成交额 amount;
 * 4 = 席位分成游资、量化、拉萨天团、机构、北向、其他营业部六类(原来的「游资」里混着量化和拉萨),每行带全部买卖前五,
 *     明细齐不齐按金额和汇总对账(原来按「买卖各满五家」)。
 */
export const LABELS_VERSION = 4;
const DAYS = 15;
/** 净买入 / 净卖出居前各列几只 */
const TOP = 8;
/** 较前一交易日的百分比:基数(前一交易日那个数的绝对值)不到 1 亿元不给,几千万的底数随便一动就是几倍 */
const PCT_MIN_BASE = 1e8;
const NET_NOTE = "各项净额和成交额只加单日上榜的，不含三日累计等多日榜。";
/** 按席位分的几类(取数层 dragon_seats.py 的 GROUPS 里要汇总的那几类;other 是没有标签的营业部,不单独汇总) */
const SEAT_GROUPS = ["hot", "institution", "northbound", "quant", "retail"] as const;
type SeatGroup = (typeof SEAT_GROUPS)[number];
const TREND_GROUPS = ["total", ...SEAT_GROUPS] as const;
type TrendGroup = (typeof TREND_GROUPS)[number];
/** 较前一交易日只比这几项(量化、拉萨天团只在当天读数里列出) */
const CHANGE_GROUPS = ["total", "hot", "institution", "northbound"] as const;

type Amounts = { buy: number | null; sell: number | null; net: number | null; turnover: number | null };
/** side:这家出现在买方前五、卖方前五,还是两边都有;code 是东财的营业部编号 */
type Seat = Amounts & { name: string; seat: string; code?: string; side?: "buy" | "sell" | "both" };
type Group = Amounts & { seats: Seat[] };
/**
 * hot 只有对照表里的知名游资席位;量化(quant)、拉萨天团(retail)、北向(northbound)、没有标签的营业部(other)各自一组。
 * seat_state:ok 明细和汇总对得上 / incomplete 对不上(各类合计不算) / by_investor 这条按投资者类别披露、没有营业部 / none 没有明细。
 * 新加的几组在旧版本的行里没有(读的时候按缺处理)。
 */
export type DragonRow = { symbol: string; name: string; board: string; pct: number | null; span: number | null; seat_complete?: boolean;
  seat_state?: "ok" | "incomplete" | "by_investor" | "none";
  reason?: string; amount?: number | null; total: Amounts; hot: Group; institution: Group;
  northbound?: Group; quant?: Group; retail?: Group; other?: Group };
/** 对照表里的一项:哪一类、叫什么、认哪几个营业部、各自出自哪篇报道(basis 和 seats 一一对应;按规则认的写 rule) */
export type SeatCatalogItem = { kind: string; label: string; seats: string[]; basis?: string[]; rule?: string };
/**
 * via = exchange:东财没取到,这一天用的交易所原文(只有名单、原因和个股成交额,席位和买卖额是缺的)。
 * stale_labels:这一天手上只有旧版本的行(重取没成)。旧对照表分的席位已经去掉(见 withoutSeats),只剩总榜。
 * seats_missing:东财的席位表没取全(取数层两张都没用),也只剩总榜。
 */
export type Daily = { date: string; rows: DragonRow[]; gaps: string[]; fetched_at?: string; via?: "exchange"; stale_labels?: true; seats_missing?: true; catalog?: SeatCatalogItem[] };
type NetRow = Pick<DragonRow, "symbol" | "name" | "board" | "pct" | "span" | "reason"> & { net: number; span_label: string };
/** 净买入 / 净卖出居前只排单日榜;只在多日榜上榜的单列 multi_day,累计几天的数不和一天的数比名次 */
export type NetRank = { buy: NetRow[]; sell: NetRow[]; multi_day: NetRow[] };
type Change = { /** 差额,亿元 */ diff_yi: number | null; /** 百分比;前后不同号或基数不到 1 亿元 = null */ pct: number | null };
type GroupChange = { turnover: Change; net: Change };
export type DragonChange = { prev_date: string } & Record<(typeof CHANGE_GROUPS)[number], GroupChange>;
/** 一天的趋势点。uncounted:单日榜里有几只的席位明细和汇总对不上、没计入按席位分的几项(按投资者类别披露的不算在内) */
export type TrendPoint = { date: string; uncounted: number } & Record<TrendGroup, { turnover: number | null; net: number | null }>;

function queryDate(query: Record<string, string>) {
  const date = query.date ?? "";
  if (!validDate(date) || date > localClock(new Date(), SCHEDULE_TZ).day)
    throw new ServiceError("bad_query", "请指定有效的复盘日期。");
  if (query.refresh !== undefined && query.refresh !== "1") throw new ServiceError("bad_query", "refresh 只能是 1");
  return date;
}

/** 手上这份的席位能不能用:按现在的对照表分的,席位表也取到了。不能用的那天只给总榜,席位要重取 */
const seatsReady = (r: FetchResult) => {
  const extra = r.envelope.extra as { seat_labels_version?: number; seats_missing?: boolean } | undefined;
  return extra?.seat_labels_version === LABELS_VERSION && !extra.seats_missing;
};
const onlyTotals = (d: Daily) => Boolean(d.stale_labels || d.seats_missing);
const unverified = (date: string): Daily => ({ date, rows: [], gaps: [`${date} 暂未核验龙虎榜披露`] });

/** 旧对照表分的席位一个都不往外给:旧的「游资」里混着量化和拉萨,读的人(龙虎榜页、个股档案)分不出新旧。总榜的买卖额照留 */
const withoutSeats = (row: DragonRow): DragonRow => ({ ...row, seat_complete: false, seat_state: "none",
  ...Object.fromEntries([...SEAT_GROUPS, "other"].map((group) => [group, { buy: null, sell: null, net: null, turnover: null, seats: [] }])) });

/** 一份取数结果 → 那天的披露 */
function dailyOf(date: string, result: FetchResult): Daily {
  const { envelope, fetched_at } = result;
  const extra = envelope.extra as (Omit<Partial<Daily>, "seats_missing"> & { seat_labels_version?: number; seats_missing?: boolean; seat_catalog?: SeatCatalogItem[] }) | undefined;
  if ((envelope.status === "ok" || envelope.status === "partial") &&
      extra?.date === date && Array.isArray(extra.rows) && extra.rows.length) {
    const gaps = Array.isArray(extra.gaps) ? [...extra.gaps] : [];
    const stale = extra.seat_labels_version !== LABELS_VERSION;
    if (stale) gaps.push(`${date} 的席位还没按现在的对照表重新取到，这一天只有总榜。`);
    return { date, rows: stale ? extra.rows.map(withoutSeats) : extra.rows, gaps, fetched_at, ...(extra.via === "exchange" ? { via: "exchange" as const } : {}),
      ...(stale ? { stale_labels: true as const } : extra.seats_missing ? { seats_missing: true as const } : {}), ...(Array.isArray(extra.seat_catalog) ? { catalog: extra.seat_catalog } : {}) };
  }
  return unverified(date);
}

/** 重取了、席位还是没有的那天:隔这么久再试 */
const SEATS_RETRY_MS = 5 * 60_000;
const seatsMiss = new Map<string, number>();
/** 后台补席位同时最多两天:取数的时限从排队起算,一口气排十几天,后面的会排到超时 */
const seatsLane = backgroundLane(2);

/** 重取一天的席位(换了对照表,或上次席位表没取全);源站没取到 = null */
async function refetchSeats(ctx: ServiceContext, date: string, signal: AbortSignal, timeout_ms: number): Promise<FetchResult | null> {
  const key = `${ctx.dataRoot}|${date}`;
  let got: FetchResult | null = null;
  try {
    const r = await dayFetch(ctx, { endpoint: "cn_review_dragon", args: { day: date }, refresh: true, signal, timeout_ms });
    if (r.envelope.status === "ok" || r.envelope.status === "partial") got = r;
  } catch (error) {
    if (signal.aborted) throw error;
  }
  if (got && seatsReady(got)) seatsMiss.delete(key); else seatsMiss.set(key, Date.now());
  return got;
}

/** 后台补那一天的席位:正在补就给这次的结果标 stale,页面过几秒再要一次就有。asked = 正看着的那天,不排后台的队 */
function seatsBehind(ctx: ServiceContext, date: string, asked: boolean): void {
  const key = `${ctx.dataRoot}|${date}`;
  if (Date.now() - (seatsMiss.get(key) ?? 0) < SEATS_RETRY_MS) return;
  const run = () => refetchSeats(ctx, date, new AbortController().signal, 120_000);
  if (refreshInBackground(`dragon-seats|${key}`, () => outsideReadScope(asked ? run : () => seatsLane(run)))) noteStaleServed();
}

/**
 * 某天的龙虎榜披露;没核验到 = rows 空、gaps 写明(个股档案也读这一份)。
 * 手上那份的席位不能用(seatsReady):`quick`(页面在等的那两块)先只给总榜,后台补席位;别的(后台补数、个股档案)等到取完。
 */
export async function readDaily(ctx: ServiceContext, date: string, refresh: boolean, signal: AbortSignal, quick?: "asked" | "window"): Promise<Daily> {
  // 那天定稿的那份算出的一天已经存着(往日读存档);旧标签的那份要按新标签重取,不直接用
  const kept = refresh ? undefined : settledRow(ctx, "cn_review_dragon", date, "dragon", (r) => (seatsReady(r) ? dailyOf(date, r) : null), import.meta.url, { day: date });
  if (kept) return kept;
  try {
    const result = await dayFetch(ctx, { endpoint: "cn_review_dragon", args: { day: date }, refresh, signal, timeout_ms: 45_000 });
    if (!result.cached || seatsReady(result)) return dailyOf(date, result);
    if (!quick || !staleAllowed()) return dailyOf(date, (await refetchSeats(ctx, date, signal, 45_000)) ?? result);
    seatsBehind(ctx, date, quick === "asked");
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
        row.seat_state === "by_investor" ? "按投资者类别披露" : row.seat_complete === false ? "明细不全" : !seats.length ? "该标签未披露" :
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

/**
 * 一天的合计,只加单日榜。总榜用汇总表的买卖额;按席位分的几项只加「明细和汇总对得上」的股票:
 * 对不上的(当天还没补齐、源站明细有毛病)跳过并数进 uncounted,不再因为一只票把整天清空;按投资者类别披露的没有营业部,不算漏。
 * 一只对得上的都没有(席位表没取到、用的交易所原文、手上只有旧分类)= 这几项没有数。
 */
export function dailyTrend(day: Daily): TrendPoint {
  const { date, rows } = day, bare = onlyTotals(day);
  const singleDay = rows.filter(row => row.span === 1);
  const round = (n: number) => Math.round(n * 100) / 100;
  const totalOf = (field: "turnover" | "net") =>
    !singleDay.length || singleDay.some(row => row.total[field] === null) ? null : round(singleDay.reduce((acc, row) => acc + row.total[field]!, 0));
  const counted = bare ? [] : singleDay.filter(row => row.seat_complete === true);
  const seatsOf = (group: SeatGroup, field: "turnover" | "net") => {
    if (!counted.length || counted.some(row => typeof row[group]?.[field] !== "number")) return null;
    return round(counted.reduce((acc, row) => acc + row[group]![field]!, 0));
  };
  const groups = Object.fromEntries(SEAT_GROUPS.map(group => [group, { turnover: seatsOf(group, "turnover"), net: seatsOf(group, "net") }])) as Record<SeatGroup, { turnover: number | null; net: number | null }>;
  const uncounted = bare ? 0 : singleDay.filter(row => row.seat_complete !== true && row.seat_state !== "by_investor").length;
  return { date, uncounted, total: { turnover: totalOf("turnover"), net: totalOf("net") }, ...groups };
}

const spanLabel = (span: number | null) => span === 1 ? "单日" : span === 3 ? "三日累计" : "多日累计";

export function netRank(rows: DragonRow[]): NetRank {
  const known = rows.flatMap(({ symbol, name, board, pct, span, reason, total }): NetRow[] =>
    total.net === null ? [] : [{ symbol, name, board, pct, span, reason, net: total.net, span_label: spanLabel(span) }]);
  const single = known.filter(row => row.span === 1);
  return {
    buy: single.filter(row => row.net > 0).sort((a, b) => b.net - a.net).slice(0, TOP),
    sell: single.filter(row => row.net < 0).sort((a, b) => a.net - b.net).slice(0, TOP),
    multi_day: known.filter(row => row.span !== 1).sort((a, b) => Math.abs(b.net) - Math.abs(a.net)),
  };
}

function changeOf(now: number | null, prev: number | null): Change {
  if (now === null || prev === null) return { diff_yi: null, pct: null };
  const comparable = Math.sign(now) === Math.sign(prev) && Math.abs(prev) >= PCT_MIN_BASE;
  return { diff_yi: Math.round((now - prev) / 1e6) / 100, pct: comparable ? Math.round((now - prev) / Math.abs(prev) * 1e4) / 100 : null };
}

/** 复盘日比前一交易日;窗口里没有前一天 = null */
export function dragonChange(series: TrendPoint[], date: string): DragonChange | null {
  const at = series.findIndex(point => point.date === date);
  if (at < 1) return null;
  const now = series[at]!, prev = series[at - 1]!;
  // 按席位分的几项:哪一天有没计入的股票,两天就不是同一个范围,不比
  const partial = now.uncounted > 0 || prev.uncounted > 0;
  const group = (id: (typeof CHANGE_GROUPS)[number]): GroupChange => id !== "total" && partial
    ? { turnover: changeOf(null, null), net: changeOf(null, null) }
    : { turnover: changeOf(now[id].turnover, prev[id].turnover), net: changeOf(now[id].net, prev[id].net) };
  return { prev_date: prev.date, ...Object.fromEntries(CHANGE_GROUPS.map(id => [id, group(id)])) } as DragonChange;
}

export async function reviewDragon(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal) {
  const date = queryDate(query);
  const data = await readDaily(ctx, date, query.refresh === "1", signal, "asked");
  return { ...data, source: data.via === "exchange" ? EXCHANGE_SOURCE : SOURCE, net_rank: netRank(data.rows), estimates: disclosurePaths(onlyTotals(data) ? [] : [data]) };
}

export async function reviewDragonTrend(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal) {
  const date = queryDate(query);
  const { window, gap, targetPresent } = await tradeWindow(ctx, date, DAYS, signal);
  if (!targetPresent) return { date, series: [], change: null, notes: [NET_NOTE], estimates: [], gaps: [gap ?? "所选日期未在交易日窗口中。"], source: SOURCE };
  const days = await pool(window, 3, day => readDaily(ctx, day, day === date && query.refresh === "1", signal, day === date ? "asked" : "window"));
  const gaps = [...(gap ? [gap] : []), ...days.flatMap(day => day.gaps)];
  const series = days.map(dailyTrend);
  // 只有总榜的那几天(旧分类的「游资」里混着量化和拉萨,或席位表没取全)在席位路径里记「未采集」,不悄悄略过
  const usable = days.map(day => (onlyTotals(day) ? { ...day, rows: [] } : day));
  return { date, series, change: dragonChange(series, date), notes: [NET_NOTE], estimates: disclosurePaths(usable), gaps: [...new Set(gaps)], source: SOURCE };
}
