/**
 * 专属盯盘只用同一轮全市场扫描。没取到的报价不能算作没涨或没涨停。
 * 已确认的只数达到阈值时可以确认满足，连没取到的全算上也不够时才确认不满足。
 *
 * 一只票「此刻的价」以这一轮扫描为准：扫描本身够新，取回来的就是此刻最新的一笔，
 * 哪怕这只票几分钟没成交（封死的涨停板、冷门票常这样）。原来按报价自带的时间戳算 90 秒，
 * 会把封得最死的板和午后刚开盘的票当成没报价。
 */
import type { PersonalWatchBar, PersonalWatchDay, PersonalWatchPlan, PersonalWatchSnapshot, PersonalWatchStock } from "../contract/personal_watch.ts";
import type { MarketQuote } from "./market_scan.ts";
import { beijingMs } from "./settle_clock.ts";
import { symbolOf } from "./theme_calc.ts";
import type { Universe } from "./theme_universe.ts";
import { clockOf } from "./intraday.ts";

const FRESH_MS = 90_000;
const GAP_MS = 120_000;
/** 竞价结果从这一刻起核对（09:25 撮合），到 09:30 开盘为止 */
export const AUCTION_FROM = "09:25";
export const AUCTION_TO = "09:30";
/**
 * 扫描完成在这一刻之后，才把「没有成交迹象」的票认成竞价没成交：
 * 一轮扫描最多半分钟，09:26 之后扫完的一定是 09:25 撮合之后才开始取的；再早的那几轮只认已经带着成交的报价。
 */
const AUCTION_SURE = "09:26";
/** 这一刻是不是该核对竞价结果 */
export const inAuctionCheck = (hm: string) => hm >= AUCTION_FROM && hm < AUCTION_TO;
/** 题材成分表最多用到几天前的：成分几天内变化很小，晚一两天比整天没读数好；再旧就不用了 */
const UNIVERSE_MAX_AGE_DAYS = 7;

export interface WatchRound {
  now: Date;
  close: boolean;
  /**
   * 09:25–09:30 之间核对竞价结果的那一轮：只认 09:25 撮合之后、带着成交的报价（之前的是虚拟匹配价，随时会变），
   * 这时的价就是开盘价，在涨停价上 = 竞价涨停。页面现算（reference）不用给：按扫描完成的时刻自己判断。
   */
  auction?: boolean;
  scannedAt: string | null;
  quotes: readonly MarketQuote[];
  universe: Universe | null;
  previousDay: string;
  /**
   * 参考读数（页面打开、新建时现算）：按最近一轮扫描算，不要求扫描在当前时段里，也不看规则是哪一刻建的。
   * 后台留存和提醒不用这个模式。
   */
  reference?: boolean;
}

/** 北京时间上午和下午分别看，午间、收盘定稿等待时间和建立之前不算覆盖缺口。 */
export function missingSpans(date: string, from: string, to: string): PersonalWatchDay["gaps"] {
  return [["09:30","11:30"], ["13:00","15:00"]].flatMap(([start,end]) => {
    const a = Math.max(Date.parse(from), beijingMs(date, start!));
    const b = Math.min(Date.parse(to), beijingMs(date, end!));
    return b - a > GAP_MS ? [{ from: new Date(a).toISOString(), to: new Date(b).toISOString(), reason: "超过两分钟没读到行情，这段时间的变化不清楚" }] : [];
  });
}

function threshold(hit: number | null, missing: number, target: number): boolean | null {
  if (hit === null) return null;
  if (hit >= target) return true;
  return hit + missing < target ? false : null;
}

const positive = (n: number | null | undefined): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
/** 有涨停价 = 正数；取数层明确给了非正数（无涨跌幅限制的新股给 -1）= 今天没有涨停价；没给 = 不知道 */
const limitOf = (q: MarketQuote): number | false | null => typeof q.limit_up !== "number" || !Number.isFinite(q.limit_up) ? null : q.limit_up > 0 ? q.limit_up : false;

export const WATCH_BARS: readonly PersonalWatchBar[] = ["up", "pct3", "pct5", "sealed"];
/** 写进提醒和说明里的说法 */
export const BAR_TEXT: Record<PersonalWatchBar, string> = { up: "高于昨收", pct3: "涨 3% 以上", pct5: "涨 5% 以上", sealed: "涨停" };
const BAR_PCT: Partial<Record<PersonalWatchBar, number>> = { pct3: 3, pct5: 5 };
/** 这只票算不算数。涨幅按两位小数的百分数比，和行情软件上看到的一致；没有涨停价可比时不知道 */
function meets(bar: PersonalWatchBar, price: number, lastClose: number, limit: number | false | null): boolean | null {
  if (bar === "sealed") return limit === null ? null : limit !== false && price >= limit - 1e-6;
  const need = BAR_PCT[bar];
  return need === undefined ? price > lastClose : Math.round((price / lastClose - 1) * 10000) / 100 >= need;
}

type Seen =
  | { kind: "live"; q: MarketQuote }
  /**
   * 这一轮取到了，但没有今天的成交价：最新一笔不是今天的（多半停牌），或竞价结果出来了而这只没撮合成交。
   * 这样的票不会高于昨收、也不会在涨停价上。`why` 是写给用户看的原因。
   */
  | { kind: "idle"; q: MarketQuote; why: string }
  | { kind: "none"; reason: string };

export const NO_QUOTE_TODAY = "今日无报价";
export const NO_AUCTION_TRADE = "竞价没成交";

/** 每轮只建一份行情索引，所有计划共用。名单与题材分别计数，固定名单的股票无需属于该题材。 */
export function personalWatchReadings(round: WatchRound) {
  const { now, close, scannedAt, quotes, universe, previousDay, reference = false } = round;
  const scan = scannedAt ? Date.parse(scannedAt) : NaN;
  const { day, hm } = clockOf(reference && Number.isFinite(scan) ? new Date(scan) : now);
  // 后台留存：调用方说这一轮是不是核对竞价；页面现算：看这一轮扫描本身是不是落在 09:25–09:30
  const auction = !close && (reference ? Number.isFinite(scan) && inAuctionCheck(hm) : round.auction === true);
  const ymd = day.replaceAll("-", "");
  const at = now.toISOString();
  const sessionStart = beijingMs(day, close ? "15:00" : auction ? AUCTION_FROM : hm >= "13:00" ? "13:00" : "09:30");
  const closeMark = ymd + "150000";
  const auctionMark = ymd + "092500";
  const auctionSure = auction && scan >= beijingMs(day, AUCTION_SURE);
  const today = (q: MarketQuote) => q.quote_time?.startsWith(ymd) === true;
  let validScan = Number.isFinite(scan) && (reference || (scan >= sessionStart && scan <= now.getTime() && (close || now.getTime() - scan <= FRESH_MS)));
  // 整份行情都还停在别的日子（源站没更新）：不能把全市场都当成「今天没报价」
  if (validScan && quotes.length && quotes.filter(today).length * 2 < quotes.length) validScan = false;
  const bySymbol = new Map(quotes.map(q => [q.symbol, q]));
  const byTheme = new Map(universe?.themes.map(t => [t.code, t]));
  const universeAge = universe ? (Date.parse(previousDay) - Date.parse(universe.date)) / 86_400_000 : NaN;

  const seen = (sym: string): Seen => {
    const q = bySymbol.get(sym);
    if (!validScan) return { kind: "none", reason: close ? "还没拿到收盘行情" : auction ? "还没拿到竞价结果" : "行情还没更新" };
    if (!q) return { kind: "none", reason: "没取到报价" };
    if (!q.quote_time || q.quote_time.length < 14) return { kind: "none", reason: "报价没带时间" };
    if (!today(q)) return q.quote_time < ymd ? { kind: "idle", q, why: NO_QUOTE_TODAY } : { kind: "none", reason: "报价日期不对" };
    if (auction) {
      // 撮合出来的报价：时间在 09:25 之后、有价、有成交。成交额是 0 时再看成交量 —— 主源的成交额按万元取整，
      // 竞价只成交了几千元的票会显示成 0，它是撮合了的。两样都没有（备源不给）时只看时间和价。
      // 撮合前的虚拟匹配价不算数，它随时会变。
      if (q.quote_time >= auctionMark && positive(q.price) && (q.amount !== 0 || positive(q.volume))) return { kind: "live", q };
      // 没有成交迹象：这一轮确定是撮合之后才取的，就是这只在竞价里没成交（开盘后才有第一笔）；否则再等一轮
      return auctionSure ? { kind: "idle", q, why: NO_AUCTION_TRADE } : { kind: "none", reason: "竞价结果还没出" };
    }
    if (!positive(q.price)) return { kind: "none", reason: "没有现价" };
    if (close && !reference && q.quote_time < closeMark) return { kind: "none", reason: "还没拿到收盘价" };
    return { kind: "live", q };
  };

  return (plan: PersonalWatchPlan): PersonalWatchSnapshot => {
    // 只记规则建好之后的行情：扫描在建立之前完成的那一轮不算
    const early = !reference && validScan && scan < Date.parse(plan.created_at);
    const look = (sym: string): Seen => early ? { kind: "none", reason: "这一轮行情早于规则建立" } : seen(sym);
    const bar = plan.bar ?? "up";
    const reasons: string[] = [];
    if (!validScan) reasons.push(close ? "还没拿到收盘行情" : auction ? "还没拿到竞价结果" : "行情还没更新到这个时段");
    const stocks = plan.codes.map((code): PersonalWatchStock => {
      const sym = symbolOf(code)!;
      const s = look(sym);
      const name = bySymbol.get(sym)?.name || universe?.stocks[sym]?.[0] || code;
      if (s.kind === "none") return { code, name, price: null, last_close: null, up: null, sealed: null, time: null, source: null, reason: s.reason };
      const { q } = s;
      if (s.kind === "idle") return { code, name, price: null, last_close: positive(q.last_close) ? q.last_close : null, up: false, sealed: false, time: null, source: q.source ?? null, reason: s.why };
      if (!positive(q.last_close)) return { code, name, price: q.price, last_close: null, up: null, sealed: null, time: null, source: q.source ?? null, reason: "没有昨收价" };
      const limit = limitOf(q);
      const hit = meets(bar, q.price!, q.last_close, limit);
      return { code, name, price: q.price, last_close: q.last_close, up: hit,
        sealed: limit === null ? null : limit !== false && q.price! >= limit - 1e-6,
        time: q.quote_time.slice(8).replace(/(..)(..)(..)/, "$1:$2:$3"), source: q.source ?? null, reason: hit === null ? "没取到涨停价" : null };
    });
    const stockMissing = stocks.filter(s => s.up === null).length;
    if (stockMissing && validScan && !early) reasons.push(auction ? `名单里 ${stockMissing} 只还没等到竞价结果` : `名单里 ${stockMissing} 只没取到报价${bar === "sealed" ? "或涨停价" : ""}`);
    if (early) reasons.push("这一轮行情早于规则建立");
    const up = stockMissing === stocks.length ? null : stocks.filter(s => s.up).length;
    const theme = byTheme.get(plan.theme);
    const members = new Set(theme?.members);
    const sealed_codes: string[] = [];
    let theme_valid = 0;
    if (!plan.theme) { /* 试算时还没选题材：只看名单 */ }
    else if (!universe) reasons.push("题材名单还没准备好");
    else if (!reference && !(universeAge >= 0 && universeAge <= UNIVERSE_MAX_AGE_DAYS)) reasons.push(universeAge < 0 ? "题材名单的日期不对" : "题材名单超过一周没更新");
    else if (!theme || !members.size || theme.name !== plan.theme_name) reasons.push("这个题材已改名或没有成分股了，请重新选题材");
    else {
      for (const sym of members) {
        const s = look(sym);
        if (s.kind === "none") continue;
        if (s.kind === "idle") { theme_valid++; continue; }
        const limit = limitOf(s.q);
        if (limit === null) continue;
        theme_valid++;
        if (limit !== false && s.q.price! >= limit - 1e-6) sealed_codes.push(sym.slice(2));
      }
      if (theme_valid < members.size && validScan && !early) reasons.push(`题材里 ${members.size - theme_valid} 只${auction ? "还没等到竞价结果" : "没取到报价或涨停价"}`);
    }
    const sealed = theme_valid ? sealed_codes.length : null;
    const a = threshold(sealed, members.size - theme_valid, plan.min_sealed);
    const b = threshold(up, stockMissing, plan.min_up);
    // 任一项完全无读数或不能确定时不报失效，避免把中断误判为条件转弱。
    const met = a === null || b === null ? null : a && b;
    return { at, scanned_at: scannedAt, universe_date: universe?.date ?? null, met, sealed, sealed_codes,
      theme_total: members.size || null, theme_valid, up, stocks, reason: reasons.join("；") || null, ...(auction ? { auction: true } : {}) };
  };
}

/** 各题材此刻在涨停价上的家数（新建时挑题材用）。没取全的给已确认的下限，一只都没取到给 null。 */
export function themeSealedCounts(round: Pick<WatchRound, "quotes" | "universe" | "scannedAt">): Map<string, number | null> {
  const out = new Map<string, number | null>();
  const scan = round.scannedAt ? Date.parse(round.scannedAt) : NaN;
  if (!round.universe || !Number.isFinite(scan)) return out;
  const ymd = clockOf(new Date(scan)).day.replaceAll("-", "");
  const state = new Map<string, boolean>();
  for (const q of round.quotes) {
    if (!q.quote_time?.startsWith(ymd)) { if (q.quote_time && q.quote_time < ymd) state.set(q.symbol, false); continue; }
    const limit = limitOf(q);
    if (limit === null || !positive(q.price)) continue;
    state.set(q.symbol, limit !== false && q.price >= limit - 1e-6);
  }
  for (const t of round.universe.themes) {
    let known = 0, hit = 0;
    for (const sym of t.members) { const s = state.get(sym); if (s === undefined) continue; known++; if (s) hit++; }
    out.set(t.code, known ? hit : null);
  }
  return out;
}

export type WatchEvent = "first" | "lost" | "close";
export interface WatchRecord extends PersonalWatchDay {
  lastKnown: boolean | null;
  pending: WatchEvent[];
}

/** 只量首段可核对的交易时间。午休、收盘补采等待、已出现失效后的轮次都不计入。 */
function firstSpan(date: string, first: PersonalWatchSnapshot | null, end: PersonalWatchSnapshot,
  prior: WatchRecord | undefined, gaps: PersonalWatchDay["gaps"]) {
  if (prior?.lost) return prior.first_span_seconds ?? null;
  if (!first || first.reason || end.reason || end.met === null ||
      (prior?.first && prior.first_span_seconds == null)) return null;
  const startAt = Date.parse(first.at), endAt = Date.parse(end.at);
  if (gaps.some(g => Date.parse(g.to) > startAt && Date.parse(g.from) < endAt)) return null;
  const span = (start: string, stop: string) => Math.max(0,
    Math.min(endAt, beijingMs(date, stop)) - Math.max(startAt, beijingMs(date, start)));
  return Math.floor((span("09:30", "11:30") + span("13:00", "15:00")) / 1000);
}

/**
 * 竞价结果留哪一份：09:25–09:30 每轮扫描都核对，留最早得出现在这个结论的那一份；
 * 还没有确定结论时留最新的（看得到缺什么）；先前的结论被后一轮更正了就换成新的。
 */
function auctionKept(prior: PersonalWatchSnapshot | null | undefined, s: PersonalWatchSnapshot): PersonalWatchSnapshot | null {
  if (!s.auction) return prior ?? null;
  if (!prior || prior.met === null) return s;
  return s.met === null || s.met === prior.met ? prior : s;
}

/**
 * 留存首次满足、首次失效、最后一次读数及收盘，之后的反复只记录变化不反复打扰。
 * 竞价结果那一轮（snapshot.auction）和盘中的轮次走同一套：竞价时两个数就同时达到，算首次满足；
 * 那一刻的读数另存在 auction 里，页面上「竞价结果」那一条看的就是它。
 */
export function recordPersonalWatch(
  plan: PersonalWatchPlan, date: string, snapshot: PersonalWatchSnapshot, close: boolean, prior?: WatchRecord,
): WatchRecord {
  if (prior && (prior.close || prior.latest.at >= snapshot.at ||
      (!close && snapshot.scanned_at && prior.latest.scanned_at && snapshot.scanned_at <= prior.latest.scanned_at))) return prior;
  const gaps = [...(prior?.gaps.map(g => ({ ...g })) ?? []), ...missingSpans(date, prior?.latest.at ?? plan.created_at, snapshot.at)];
  const lastKnown = prior?.lastKnown ?? null;
  const switched = snapshot.met !== null && lastKnown !== null && snapshot.met !== lastKnown;
  const first = prior?.first ?? (snapshot.met ? snapshot : null);
  // 09:25–09:30 价格不会动：竞价那几轮里即使读数被更正成不满足，也不发「不再满足」，留给 09:30 之后
  const lost = prior?.lost ?? (first && snapshot.met === false && !snapshot.auction ? snapshot : null);
  const pending = [...(prior?.pending ?? [])];
  if (close) pending.push("close");
  else if (first === snapshot) pending.push("first");
  else if (lost === snapshot) pending.push("lost");
  // 竞价那一轮读数不全不算盘中的缺口（那时还没开盘），页面在「竞价结果」那一条上写明
  if (snapshot.met === null && !snapshot.auction) {
    const reason = "读数不全，这段时间判断不了";
    const last = gaps.at(-1);
    const afternoon = beijingMs(date, "13:00");
    const crossedLunch = last && Date.parse(last.to) < afternoon && Date.parse(snapshot.at) >= afternoon;
    if (last?.reason === reason && prior?.latest.met === null && !crossedLunch) last.to = snapshot.at;
    else gaps.push({ from: snapshot.at, to: snapshot.at, reason });
  }
  const transitions = [...(prior?.transitions ?? [])];
  if (switched) transitions.push(snapshot);
  const auction = auctionKept(prior?.auction, snapshot);
  return {
    first_span_seconds: firstSpan(date, first, snapshot, prior, gaps),
    plan, date, latest: snapshot, first, lost, close: close ? snapshot : null, ...(auction ? { auction } : {}), gaps,
    lastKnown: snapshot.met ?? lastKnown, pending, samples: (prior?.samples ?? 0) + 1,
    changes: (prior?.changes ?? 0) + Number(switched), transitions: transitions.slice(-10),
  };
}
