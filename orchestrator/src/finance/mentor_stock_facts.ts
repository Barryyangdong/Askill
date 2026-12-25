// 给人物看的「一只票的资料」：日 K 逐日、均线与位置、分时、涨停与龙虎榜、题材、当天盘面。
// 全是公开行情，数字由程序算好写成句子；自己的持仓、成交不进这里。取不到的写明缺什么，不写成 0。
import { localClock } from "../notify.ts";
import { fetchEndpoint,ServiceError,type ServiceContext } from "../service.ts";
import { barMarks,boardShape,dayBars,limitPctOf,quoteFacts,type QuoteFacts } from "./debate_shortline.ts";
import type { DailyBar,StockDaily,StockDossier,StockMinute,StockThemes } from "./contract/stock.ts";
import { stockDaily,stockMinute,stockShortline } from "./shortline/stock_dossier.ts";
import { stockThemes } from "./shortline/stock_themes.ts";
import { readMentorViewFrames } from "./mentor_view_frames.ts";

export interface StockFacts {
  symbol: string; name: string;
  /** 资料的交易日与说法：「2026-12-17 盘中 14:01」「2026-12-17 收盘」 */
  date: string; slot: string; asOf: string;
  /** 一节一节的文字，直接进提示词 */
  sections: { title: string; lines: string[] }[];
  /** 近 60 根日 K，页面画图和核对标注日期用 */
  bars: DailyBar[];
  /** 龙虎榜里出现过的席位（近 20 个交易日） */
  seats: { date: string; seat: string; name: string; net: number | null }[];
  gaps: string[];
}
export interface StockFactsDeps {
  daily?: typeof stockDaily; minute?: typeof stockMinute; dossier?: typeof stockShortline; themes?: typeof stockThemes;
  fetch?: typeof fetchEndpoint; readFrames?: typeof readMentorViewFrames; now?: Date;
  /** 报价和档案都没给名字时的兜底（调用方手上往往已经有名字：焦点票名单、用户搜到的那一行） */
  nameOf?: (symbol: string) => string | undefined;
}

/** 每一路资料最多等多久。短线档案第一次要翻近 20 天的涨停池，给得最长 */
export const stockFactLimits = { quick: 15_000, dossier: 45_000, market: 25_000 };
/**
 * 个股抽屉那几路为了秒开，会先回今天早些时候存下的一份、后台补新的；抽屉过一两秒会再要，看票只取一次，拿到旧的就照旧的写了
 * （2026-12-23 广东鸿图：17:12 写「收盘」用的是开盘前存下的日 K，把 2 板说成首板，那天大厅也因此少了一只焦点票）。
 * 所以日 K、分时这里只要此刻的；涨停档案拿到旧的就等后台补完再要，等这几次还是旧的就当这一路没取到。
 */
export const staleDossier = { tries: 3, gapMs: 2_500 };
const sleep = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => { const t = setTimeout(done, ms); function done() { clearTimeout(t); signal.removeEventListener("abort", done); resolve(); } signal.addEventListener("abort", done, { once: true }); });
async function settledDossier(get: () => Promise<StockDossier>, signal: AbortSignal): Promise<StockDossier> {
  let got = await get();
  for (let i = 0; got.stale && i < staleDossier.tries && !signal.aborted; i++) { await sleep(staleDossier.gapMs, signal); got = await get(); }
  if (got.stale) throw new Error("只有今天早些时候的一份，新的还没取到");
  return got;
}
const LISTED_BARS = 25, KEPT_BARS = 60;

const signed = (v: number, digits = 1) => (v > 0 ? "+" : "") + v.toFixed(digits) + "%";
const yi = (v: number) => (v / 1e8).toFixed(2) + " 亿";
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const change = (bars: DailyBar[], i: number) => i > 0 ? (bars[i]!.close / bars[i - 1]!.close - 1) * 100 : null;

/** 最后一根日 K 往前，连着几天收在涨停价（最后一天没涨停就是 0） */
export function limitStreak(bars: readonly DailyBar[], symbol: string): number {
  const limit = limitPctOf(symbol);
  if (limit === null) return 0;
  let n = 0;
  for (let i = bars.length - 1; i > 0; i--) {
    const b = bars[i]!, prev = bars[i - 1]!.close;
    if ((b.close / prev - 1) * 100 >= limit - 0.3 && b.close === b.high) n++; else break;
  }
  return n;
}

/** 日 K → 一天一行：涨跌、开盘高低、最高最低、量能比、当天的身份（涨停、一字、跌停、冲板回落、新高）；连着两天以上涨停收盘的，末尾再明说一句 */
export function barLines(bars: DailyBar[], symbol: string, limitUp: StockDossier["days"] = []): string[] {
  const limit = limitPctOf(symbol) ?? 10;
  const pools = new Map(limitUp.filter(d => d.limit_up).map(d => [d.date, d]));
  const { down, touched } = barMarks(bars, bars.map(b => b.date), new Set(pools.keys()), limit);
  const from = Math.max(1, bars.length - LISTED_BARS), out: string[] = [];
  for (let i = from; i < bars.length; i++) {
    const b = bars[i]!, prev = bars[i - 1]!.close, pct = (v: number) => signed((v / prev - 1) * 100);
    const before = bars.slice(Math.max(0, i - 5), i).flatMap(x => x.volume ? [x.volume] : []);
    const ratio = b.volume && before.length === 5 ? b.volume / mean(before) : null;
    const tags: string[] = [], pool = pools.get(b.date);
    const flat = b.high === b.low;
    if (pool) tags.push(`涨停${pool.label ? "（" + pool.label + "）" : ""}` + (flat ? "一字" : pool.first_seal ? ` ${pool.first_seal.slice(0, 5)} 首封${pool.broken_times ? `、开板 ${pool.broken_times} 次` : ""}` : ""));
    else if ((b.close / prev - 1) * 100 >= limit - 0.3 && b.close === b.high) tags.push(flat ? "一字涨停" : "涨停价收盘");
    if (down.includes(b.date)) tags.push(flat ? "一字跌停" : "跌停");
    if (touched.includes(b.date)) tags.push("冲到涨停附近没封住");
    const earlier = bars.slice(Math.max(0, i - 60), i);
    if (earlier.length >= 30 && b.close > Math.max(...earlier.map(x => x.close))) tags.push(`近 ${earlier.length} 日收盘新高`);
    out.push(`${b.date}｜收 ${b.close}（${pct(b.close)}）｜开 ${pct(b.open)} 高 ${pct(b.high)} 低 ${pct(b.low)}` +
      (ratio ? `｜量是前 5 日均量的 ${ratio.toFixed(1)} 倍` : "") + (tags.length ? "｜" + tags.join("、") : ""));
  }
  // 真模型小测里一只连着两天一字板的票被叫成「首板」：逐日那几行都标着涨停，它没数。数好了直接告诉它
  const streak = limitStreak(bars, symbol);
  if (streak >= 2 && out.length) out.push(`连板：到 ${bars.at(-1)!.date} 已经连着 ${streak} 天收在涨停价，不是首板`);
  return out;
}

/** 位置与趋势：离均线多远、这一波涨了多少、离高点多远 */
export function positionLines(bars: DailyBar[]): string[] {
  const last = bars.at(-1);
  if (!last || bars.length < 10) return [];
  const out: string[] = [], close = last.close;
  const mas = [5, 10, 20, 60].flatMap(n => bars.length >= n ? [{ n, v: mean(bars.slice(-n).map(b => b.close)) }] : []);
  out.push("均线：" + mas.map(m => `${m.n} 日线 ${m.v.toFixed(2)}（现价${close >= m.v ? "在上方" : "在下方"} ${Math.abs((close / m.v - 1) * 100).toFixed(1)}%）`).join("，"));
  for (const n of [5, 10, 20, 60]) if (bars.length > n) out.push(`近 ${n} 个交易日累计 ${signed((close / bars[bars.length - 1 - n]!.close - 1) * 100)}`);
  const window = bars.slice(-KEPT_BARS);
  const top = window.reduce((a, b) => b.high > a.high ? b : a), low = window.reduce((a, b) => b.low < a.low ? b : a);
  out.push(`近 ${window.length} 日最高 ${top.high}（${top.date}），现价比它低 ${((1 - close / top.high) * 100).toFixed(1)}%`,
    `近 ${window.length} 日最低 ${low.low}（${low.date}），现价比它高 ${((close / low.low - 1) * 100).toFixed(1)}%`);
  let run = 0;
  for (let i = bars.length - 1; i > 0; i--) { const c = change(bars, i)!, dir = Math.sign(run || c); if (!c || Math.sign(c) !== dir) break; run += dir; }
  if (Math.abs(run) >= 2) out.push(`已经连续${run > 0 ? "收涨" : "收跌"} ${Math.abs(run)} 天`);
  return out;
}

/** 分时 → 几句话：开在哪、最高最低几点、在均价线上还是下、尾段怎么走 */
export function minuteLines(m: StockMinute): string[] {
  const prev = m.prev_close, points = m.points.filter(p => p.price !== null) as (StockMinute["points"][number] & { price: number })[];
  if (!prev || points.length < 5) return [];
  const pct = (v: number) => signed((v / prev - 1) * 100), last = points.at(-1)!;
  const high = points.reduce((a, b) => b.price > a.price ? b : a), low = points.reduce((a, b) => b.price < a.price ? b : a);
  const withAvg = points.filter(p => p.avg !== null), above = withAvg.filter(p => p.price >= p.avg!).length;
  const at = (hm: string) => points.filter(p => p.time <= hm).at(-1);
  const trail = ["09:35", "10:00", "10:30", "11:30", "13:30", "14:00", "14:30", "14:50", "15:00"].flatMap(hm => {
    const p = at(hm); return p && p.time >= hm.slice(0, 3) && last.time >= hm ? [`${hm} ${pct(p.price)}`] : [];
  });
  return [`开盘 ${pct(points[0]!.price)}，最高 ${pct(high.price)}（${high.time}），最低 ${pct(low.price)}（${low.time}），最新 ${pct(last.price)}（${last.time}）`,
    ...(trail.length ? ["走势：" + trail.join(" → ")] : []),
    ...(withAvg.length ? [`全天 ${((above / withAvg.length) * 100).toFixed(0)}% 的时间在分时均价线上方，最新在均价线${last.avg !== null && last.price >= last.avg ? "上方" : "下方"}`] : []),
    ...(last.main_net !== null ? [`当日主力净流入 ${yi(last.main_net)}`] : [])];
}

/** 大盘：上证指数近几天的涨跌、量能和均线位置。看势的人先看这个 */
export function indexLines(bars: DailyBar[]): string[] {
  if (bars.length < 25) return [];
  const last = bars.length - 1, tail = bars.slice(-5).map((b, i) => `${b.date.slice(5)} ${signed(change(bars, last - 4 + i) ?? 0, 2)}`);
  const vol = (n: number, end = bars.length) => mean(bars.slice(end - n, end).flatMap(b => b.volume ? [b.volume] : [0]));
  return [`上证指数 ${bars[last]!.close}，最近五天 ${tail.join("、")}`, positionLines(bars)[0]!.replaceAll("现价", "指数"),
    ...(vol(5) && vol(20) ? [`近 5 日日均成交量是近 20 日的 ${(vol(5) / vol(20)).toFixed(2)} 倍`] : [])];
}

function quoteLines(q: QuoteFacts): string[] {
  const shape = boardShape(q);
  return [[q.price !== null ? `现价 ${q.price}` : "", q.change_pct !== null ? `涨跌 ${signed(q.change_pct, 2)}` : "", q.turnover_rate !== null ? `换手 ${q.turnover_rate}%` : "",
    q.amount_wan !== null ? `成交 ${(q.amount_wan / 1e4).toFixed(2)} 亿` : "", q.volume_ratio !== null ? `量比 ${q.volume_ratio}` : "", q.float_cap_yi !== null ? `流通市值 ${q.float_cap_yi} 亿` : ""].filter(Boolean).join("，"),
    ...(q.limit_up !== null && q.limit_down !== null ? [`涨停价 ${q.limit_up}，跌停价 ${q.limit_down}` + (q.price !== null && q.price <= q.limit_down ? "，现在在跌停价上" : q.price !== null && q.price >= q.limit_up ? "，现在在涨停价上" : "")] : []),
    ...(shape ? ["当日板型：" + shape] : [])].filter(Boolean);
}

export function dossierLines(d: StockDossier): string[] {
  const out = [d.sentence];
  const last = d.last_limit_up;
  if (last) out.push(`最近一次涨停 ${last.date}${last.label ? "，" + last.label : ""}${last.seal_fund ? "，封单 " + yi(last.seal_fund) : ""}${last.reason ? "，涨停原因：" + last.reason : ""}`);
  for (const t of d.themes.slice(0, 3)) out.push(`题材「${t.tag}」（${d.theme_date}）：涨停 ${t.limit_up} 家，${t.rank === null ? `都同时在「${t.inside}」里` : `当天题材里排第 ${t.rank}`}，最高 ${t.highest} 板${t.state ? "，" + t.state : ""}${t.is_top ? "，这只是题材里的最高板" : ""}${t.via ? `；它的涨停原因里写的是${t.via.map(v => `「${v}」`).join("")}` : ""}`);
  for (const g of d.dragon.slice(0, 4)) out.push(`龙虎榜 ${g.date}（${g.board}）：净额 ${g.total_net === null ? "缺" : yi(g.total_net)}` +
    (g.institution_net ? `，机构 ${yi(g.institution_net)}` : "") + (g.hot.length ? "，认得出的席位：" + g.hot.slice(0, 4).map(h => `${h.name} ${h.net === null ? "" : yi(h.net)}`).join("、") : ""));
  return out.filter(Boolean);
}

/** 限时取一路；不成写进缺口，不拖垮整包 */
async function within<T>(label: string, ms: number, outer: AbortSignal, gaps: string[], run: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
  const signal = AbortSignal.any([outer, AbortSignal.timeout(ms)]);
  try {
    return await new Promise<T>((resolve, reject) => {
      const off = () => reject(new Error("没在时限内取到"));
      if (signal.aborted) return off();
      signal.addEventListener("abort", off, { once: true });
      run(signal).then(resolve, reject).finally(() => signal.removeEventListener("abort", off));
    });
  } catch (e) {
    if (e instanceof ServiceError && /symbol/.test(e.message)) throw e;
    gaps.push(`${label}没取到（${e instanceof Error && e.message ? e.message.slice(0, 50) : "没取到"}）`);
    return undefined;
  }
}

export async function gatherStockFacts(ctx: ServiceContext, symbol: string, deps: StockFactsDeps = {}, outer: AbortSignal = AbortSignal.timeout(90_000)): Promise<StockFacts> {
  if (!/^\d{6}$/.test(symbol) || limitPctOf(symbol) === null) throw new ServiceError("bad_request", "请选一只 A 股股票（6 位代码）。");
  const now = deps.now ?? new Date(), clock = localClock(now, "Asia/Shanghai"), gaps: string[] = [], q = { symbol };
  const fetch = deps.fetch ?? fetchEndpoint;
  const [daily, minute, dossier, themes, quote, frames, index] = await Promise.all([
    within<StockDaily>("日 K", stockFactLimits.quick, outer, gaps, s => (deps.daily ?? stockDaily)(ctx, q, s, now, { wait: true })),
    within<StockMinute>("分时", stockFactLimits.quick, outer, gaps, s => (deps.minute ?? stockMinute)(ctx, q, s, now, undefined, { wait: true })),
    within<StockDossier>("涨停和龙虎榜记录", stockFactLimits.dossier, outer, gaps, s => settledDossier(() => (deps.dossier ?? stockShortline)(ctx, q, s, now, { wait: true }), s)),
    within<StockThemes>("所属题材", stockFactLimits.quick, outer, gaps, () => (deps.themes ?? stockThemes)(ctx, ctx.dataRoot, q)),
    within("报价", stockFactLimits.quick, outer, gaps, async s => quoteFacts((await fetch(ctx, { endpoint: "tx_quote", symbol, consistency: { mode: "prefer_cache", max_age_ms: 30_000 }, signal: s })).envelope as never, symbol)),
    within("当天盘面", stockFactLimits.market, outer, gaps, s => (deps.readFrames ?? readMentorViewFrames)(ctx, {}, s, deps.now ? { now: deps.now } : {})),
    within("上证指数", stockFactLimits.quick, outer, gaps, async s => { const r = await fetch(ctx, { endpoint: "tx_kline", symbol: "sh000001", args: { count: 60 }, consistency: { mode: "prefer_cache", max_age_ms: 60_000 }, signal: s }); return dayBars(ctx, r.envelope, r.out_dir); }),
  ]);
  const bars = daily?.bars ?? [];
  if (bars.length < 10) throw new ServiceError("mentor_stock_no_data", "这只票的日 K 没取到，他没法看。过一会儿再试。");
  const last = bars.at(-1)!, live = last.date === clock.day && clock.hm < "15:00";
  // 报价已经是新一天、当天有成交，日 K 却还停在前一天：行情源还没跟上，按旧的写会把今天整天漏掉，不写
  if (quote && quote.period > last.date && (quote.amount_wan ?? 0) > 0) throw new ServiceError("mentor_stock_no_data", "这只票今天的日 K 还没更新出来，他没法看。过一会儿再试。");
  const name = quote?.name || dossier?.name || deps.nameOf?.(symbol) || symbol;
  const slot = live ? "盘中 " + clock.hm : "收盘";
  const sections: StockFacts["sections"] = [];
  const add = (title: string, lines: string[]) => { if (lines.length) sections.push({ title, lines }); };
  if (quote && quote.period === last.date) add(live ? "此刻报价（还没收盘）" : "当日报价", quoteLines(quote));
  add("日 K（旧的在前，百分比都是相对前一日收盘）" + (live ? "；最后一行是盘中，还没收盘" : ""), barLines(bars, symbol, dossier?.days));
  add("位置", positionLines(bars));
  if (minute) { if (minute.date === last.date) add("当日分时", minuteLines(minute)); else gaps.push("分时不是这个交易日的"); }
  if (dossier) { add("涨停、题材和龙虎榜（近 20 个交易日）", dossierLines(dossier)); gaps.push(...dossier.gaps); }
  if (themes?.themes.length) add("所属题材", [themes.themes.slice(0, 12).map(t => t.name).join("、")]);
  if (index) add("大盘", indexLines(index));
  const frame = frames?.selected;
  if (frame?.facts.length) add(`${frame.date} ${frame.slot} 的大盘和情绪`, frame.facts.map(f => f.label + "：" + f.text));
  else if (frames) gaps.push("当天盘面没取到");
  return {
    symbol, name, date: last.date, slot, asOf: now.toISOString(), sections, bars: bars.slice(-KEPT_BARS),
    seats: (dossier?.dragon ?? []).flatMap(g => g.hot.map(h => ({ date: g.date, seat: h.seat, name: h.name, net: h.net }))),
    gaps: [...new Set(gaps)],
  };
}

export const stockFactsText = (f: StockFacts): string =>
  [`＝＝ ${f.name} ${f.symbol}｜${f.date} ${f.slot} ＝＝`, ...f.sections.flatMap(s => ["", "【" + s.title + "】", ...s.lines.map(l => "· " + l)]),
    ...(f.gaps.length ? ["", "【没取到的】" + f.gaps.join("；")] : [])].join("\n");

// 几个人接着看同一只票、聊天里连着问同一只，不必每次重取
const kept = new Map<string, { at: number; facts: Promise<StockFacts> }>();
const KEEP_MS = 90_000, KEEP_MAX = 24;
export function stockFactsFor(ctx: ServiceContext, symbol: string, deps: StockFactsDeps = {}): Promise<StockFacts> {
  const key = ctx.dataRoot + "|" + symbol, hit = kept.get(key), now = Date.now();
  if (hit && now - hit.at < KEEP_MS) return hit.facts;
  const facts = gatherStockFacts(ctx, symbol, deps);
  kept.set(key, { at: now, facts });
  facts.catch(() => { if (kept.get(key)?.facts === facts) kept.delete(key); });
  if (kept.size > KEEP_MAX) kept.delete(kept.keys().next().value!);
  return facts;
}
