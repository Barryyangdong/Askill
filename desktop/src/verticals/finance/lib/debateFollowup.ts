/**
 * 观察点回看：一场辩论最后写下的「接下来盯什么」，到了下一个交易日，程序拿公开读数逐条对一遍，告诉你到没到。
 *
 * - 只算、不判断：读数出自全站公用的几份公开数据（个股日线、个股短线档案、情绪历史、最新报价）；不调模型，不读持仓和成交。
 * - 对的是辩论数据日之后的第一个交易日（观察点写的都是「次一交易日」），而且只对「那一天全天」的读数：
 *   这句话要是说的几天累计、盘中某一段、别的票、题材里的数，指标名一样口径不一样，不核对。
 * - 读数是什么时候取的也要看：收盘前取的不当成收盘读数；17:00 定稿前取的涨停池和全市场读数标明定稿后可能有出入。
 * - 认不出的写法、没取到的读数、程序拿不准的情况（之后除过权、流通股本变过、名单和收盘价对不上、题材对不上）
 *   一律写明「要自己看」「没取到」，不猜、不当成 0。
 */
import type { DailyBar, StockDossier } from "../../../../../orchestrator/src/finance/contract/stock.ts";
import { beijingText } from "../../../core/lib/beijingTime.ts";
import { limitPctOf } from "../shortline/liveLadder.ts";
import type { Side, VerdictWatch } from "./debateModel.ts";
import { isAnyMarketTrading } from "./marketSymbol.ts";
import { addDays } from "./tradingCalendar.ts";

export type Compare = "gt" | "gte" | "lt" | "lte" | "eq";
export type WatchMetric =
  | "pct" | "turnover" | "volume_ratio" | "amplitude" | "close"
  | "limit_up" | "broken_times" | "theme_limit_up"
  | "market_limit_up" | "broken_rate" | "promotion_1to2" | "highest_board";
type Numeric = Exclude<WatchMetric, "limit_up">;

/** 程序认得出的一条观察点 */
export type WatchCheck =
  | { metric: "limit_up"; want: boolean }
  | { metric: Numeric; op: Compare; value: number; theme?: string };

// ── 认写法 ───────────────────────────────────────────────────────────────

/** 「跌幅」单列：它和涨跌幅方向相反（跌幅不低于 5% = 涨跌幅不高于 -5%） */
const METRICS: [RegExp, Exclude<WatchMetric, "theme_limit_up"> | "drop"][] = [
  [/^(?:涨跌幅|涨幅)$/, "pct"],
  [/^跌幅$/, "drop"],
  [/^换手率?$/, "turnover"],
  [/^量比$/, "volume_ratio"],
  [/^振幅$/, "amplitude"],
  [/^(?:收盘价|现价|股价|最新价)$/, "close"],
  [/^(?:是否涨停|是否在涨停池|涨停池状态|涨停池|涨停状态)$/, "limit_up"],
  [/^开板次数$/, "broken_times"],
  [/^(?:全市场|两市|沪深两市|市场)?涨停家数$/, "market_limit_up"],
  [/^(?:全市场|两市|沪深两市|市场)?炸板率$/, "broken_rate"],
  [/^(?:全市场|两市|沪深两市|市场)?1进2晋级率$/, "promotion_1to2"],
  [/^(?:全市场|两市|沪深两市|市场)?最高连?板数?$/, "highest_board"],
];
/** 括号里只是补一句口径、不改变看的是什么的说法；别的限定（「机器人题材」「近 5 日」）改了口径，整条不认 */
const PLAIN_NOTE = /^(?:%|全市场|当日|当天|次日|次一交易日|下一个?交易日|收盘|收盘口径|东财口径)$/;
const LEAD = /^(?:次日|次一交易日|下一个?交易日|当日|当天)/;
/** 「所属题材涨停家数」这类没点名是哪个题材 */
const VAGUE_THEME = /^(?:所属|所在|相关|对应|本|该|其|它的?|这只的?)?$/;
/** 每个指标能带的单位（阈值带了别的单位就不认，免得把「3.72 亿元」当成百分比） */
const UNITS: Record<Numeric, readonly string[]> = {
  pct: ["%"], turnover: ["%"], amplitude: ["%"], broken_rate: ["%"], promotion_1to2: ["%"],
  volume_ratio: ["倍"], close: ["元"],
  broken_times: ["次"], theme_limit_up: ["家", "只"], market_limit_up: ["家", "只"], highest_board: ["板"],
};
/** 百分比类必须写出 %：「炸板率 不高于 0.3」说的可能是三成 */
const NEEDS_UNIT: ReadonlySet<Numeric> = new Set<Numeric>(["pct", "turnover", "amplitude", "broken_rate", "promotion_1to2"]);
/** 家数、次数、板数是整数：比较和显示都按整数；「正好等于」也只有这几样谈得上 */
const WHOLE: ReadonlySet<WatchMetric> = new Set<WatchMetric>(["broken_times", "theme_limit_up", "market_limit_up", "highest_board"]);
/** 只写一个数、没有比较词时按「正好是」算的：板数、开板次数（「4 板」「0 次」）；家数几十上百，单写一个数说不清是不是「正好」 */
const BARE_EXACT: ReadonlySet<WatchMetric> = new Set<WatchMetric>(["highest_board", "broken_times"]);
/** 说的是这只票自己的（别的是全市场、题材里的数） */
const OWN: ReadonlySet<WatchMetric> = new Set<WatchMetric>(["pct", "turnover", "volume_ratio", "amplitude", "close", "limit_up", "broken_times"]);

/** 比较词。same = 「仍为 / 维持在」；back = 「回到」（往哪边要看后面的「以上 / 以下」） */
const WORDS: [RegExp, Compare | "same" | "back"][] = [
  [/^(?:不低于|不少于|不小于|至少|大于等于|大于或等于|高于或等于|>=|≥)/, "gte"],
  [/^(?:不高于|不超过|不多于|不大于|至多|最多|小于等于|小于或等于|低于或等于|<=|≤)/, "lte"],
  [/^(?:高于|大于|超过|多于|突破|升破|涨破|>)/, "gt"],
  [/^(?:低于|小于|少于|不足|跌破|<)/, "lt"],
  [/^(?:达到|站上|升至|升到|增至|增到|放大到|放大至|回升到|回升至)/, "gte"],
  [/^(?:降至|降到|回落到|回落至|缩到|缩至|跌至|跌到|减至|减到)/, "lte"],
  [/^(?:等于|仍为|仍是|维持在?|保持在?|=)/, "same"],
  [/^回到/, "back"],
];
/** 说大小的词配上负数，说不清是哪个方向（「超过 -5%」是跌得比 5% 多，还是比 -5% 高？） */
const SIZE_WORD = /^(?:超过|不超过|不足|达到|至少|至多|最多|多于|少于|不多于|不少于|突破)/;
const IN_POOL = /^(?:涨停|封板|收盘涨停|在涨停池内?|进入涨停池|回到涨停池|重回涨停池|当日进池|进池|是)$/;
const OUT_POOL = /^(?:未涨停|没涨停|不涨停|没有涨停|不在涨停池内?|未进涨停池|否)$/;

/** 这些说法不改变口径（说的就是次一交易日全天），先从这句话里拿掉再看别的 */
const SAME_DAY = /次一个?交易日|下一个?交易日|次日|明日|明天|第二天|隔日|当日|当天|全天|\d{4}-\d{1,2}-\d{1,2}|\d{1,2}月\d{1,2}[日号]|\d{1,2}-\d{1,2}(?!\d)/g;
/** 量比本来就是和前 5 日的平均成交量比：这句不算换了口径 */
const FIVE_DAY_AVG = /(?:前|近|过去)?[5五]个?(?:交易)?[日天]的?(?:平均|均)(?:成交)?量/g;
/** 说的不是那一天全天的读数：几天累计、盘中某一段、均线 */
const OTHER_SPAN = /累计|合计|平均|均值|日均|均价|均线|[\d一二两三四五六七八九十]+个?(?:交易)?[日天周月]|本周|下周|本月|周内|月内|年内|周线|月线|开盘|早盘|午盘|午前|午后|尾盘|盘中|竞价|半小时|分钟|小时|分时|最高价|最低价/;
/** 说的不是这只票自己：别的票、指数、板块 */
const OTHER_SUBJECT = /龙头|指数|大盘|同行|对标|中军|板块/;
/** 点了题材的说法：出现在全市场那几个指标下面，说的多半是题材里的数 */
const THEME_WORDS = /题材|概念|板块|方向|主线|[「『“"]/;
const WHOLE_MARKET = /全市场|两市|沪深|市场/;
const QUOTED = /[「『“"]([^「」『』“”"\n]{1,20})[」』”"]/g;

const plainTheme = (s: string) => s.replace(/\s+/g, "").replace(/(?:题材|概念|板块|方向)$/, "");

function metricOf(raw: string): { metric: WatchMetric; theme?: string; drop?: true } | null {
  const notes: string[] = [];
  const key = raw.replace(/\s+/g, "").replace(/％/g, "%")
    .replace(/[（(]([^（()）]*)[)）]/g, (_all, inner: string) => { notes.push(inner); return ""; })
    .replace(LEAD, "");
  if (notes.some(n => n !== "" && !PLAIN_NOTE.test(n))) return null;
  for (const [re, metric] of METRICS) if (re.test(key)) return metric === "drop" ? { metric: "pct", drop: true } : { metric };
  // 「题材涨停家数」「人形机器人涨停家数」「算力租赁题材涨停家数」
  const m = /^(.*?)(?:题材|概念|板块)?涨停家数$/.exec(key);
  if (!m) return null;
  return VAGUE_THEME.test(m[1]!) ? { metric: "theme_limit_up" } : { metric: "theme_limit_up", theme: m[1]! };
}

/**
 * 指标名对上了，这句话说的口径也得对上。「三日累计涨幅」「开盘半小时换手率」「题材龙头是否涨停」「某题材的最高板」
 * 用的还是名单里的指标名，说的却不是这只票（或全市场）那一天全天的读数：不核对，留给人看。
 */
function sameScope(metric: WatchMetric, rawMetric: string, what: string): boolean {
  let text = what.replace(/\s+/g, "").replace(SAME_DAY, "");
  if (metric === "volume_ratio") text = text.replace(FIVE_DAY_AVG, "");
  if (OTHER_SPAN.test(text)) return false;
  if (OWN.has(metric)) return !OTHER_SUBJECT.test(text);
  if (metric === "theme_limit_up") return true;
  return WHOLE_MARKET.test(rawMetric) || WHOLE_MARKET.test(text) || !THEME_WORDS.test(text);
}

/** 这句话里用引号点了名的那一个题材；没点、点了不止一个 = 不知道说的是哪个 */
function quotedTheme(what: string): string | undefined {
  const names = [...new Set([...what.matchAll(QUOTED)].map(m => plainTheme(m[1]!)).filter(Boolean))];
  return names.length === 1 ? names[0] : undefined;
}

/** 一条观察点 → 程序能核对的条件；认不出 = null（留给人看） */
export function parseWatch(w: Pick<VerdictWatch, "metric" | "threshold"> & { what?: string }): WatchCheck | null {
  const rawMetric = String(w.metric ?? ""), what = String(w.what ?? "");
  const found = metricOf(rawMetric);
  if (!found || !sameScope(found.metric, rawMetric, what)) return null;
  const t = String(w.threshold ?? "").trim().replace(/％/g, "%").replace(/[−－]/g, "-").replace(/[。．.；;！!\s]+$/, "");
  if (found.metric === "limit_up") return IN_POOL.test(t) ? { metric: "limit_up", want: true } : OUT_POOL.test(t) ? { metric: "limit_up", want: false } : null;
  const metric: Numeric = found.metric;
  // 一条里写了两个条件、两个方向、一个区间的不拆（「不低于 44.56 元且换手不低于 5%」「5%~8%」）
  if (/且|或(?!等于)|并|，|,|；|;|、|~|～|—|支持|任一/.test(t)) return null;
  const word = WORDS.find(([re]) => re.test(t));
  const rest = word ? t.replace(word[0], "") : t;
  const m = /^\s*([+-]?\d+(?:\.\d+)?)\s*(%|元|家|只|次|连板|板|倍)?\s*(及以上|以上|及以下|以下|以内)?$/.exec(rest);
  if (!m) return null;
  const unit = m[2] === "连板" ? "板" : m[2] ?? "";
  if (unit ? !UNITS[metric].includes(unit) : NEEDS_UNIT.has(metric)) return null;
  const value = Number(m[1]);
  if (!Number.isFinite(value)) return null;
  if (WHOLE.has(metric) && (value < 0 || !Number.isInteger(value))) return null;
  if (value < 0 && SIZE_WORD.test(t)) return null;
  const tail = m[3] ? (m[3].endsWith("以上") ? "up" : "down") : null;
  const kind = word?.[1];
  let op: Compare;
  if (kind === "gte" || kind === "gt" || kind === "lte" || kind === "lt") {
    // 「不低于 40 元以下」前后说反了：不认
    if (tail && tail !== (kind === "gte" || kind === "gt" ? "up" : "down")) return null;
    op = kind;
  } else if (tail) op = tail === "up" ? "gte" : "lte"; // 「回到 40 元以下」「维持在 5% 以上」「50 家以上」
  else if (kind === "same" || (!kind && BARE_EXACT.has(metric))) op = "eq"; // 「仍为 0 家」「4 板」
  else return null; // 「回到 40 元」「5%」：没说往哪边
  // 涨跌幅、价格这类连续的数谈不上「正好等于」
  if (op === "eq" && !WHOLE.has(metric)) return null;
  if (found.drop) {
    // 「跌幅 超过 -5%」说不清是哪个方向
    if (value < 0 || op === "eq") return null;
    const mirror = { gte: "lte", gt: "lt", lte: "gte", lt: "gt" } as const;
    return { metric: "pct", op: mirror[op], value: -value || 0 };
  }
  // 题材涨停家数：指标名里点了名的用它；没点的看这句话里用引号标出的那一个
  const theme = metric === "theme_limit_up" ? found.theme ?? quotedTheme(what) : undefined;
  return { metric, op, value, ...(theme ? { theme } : {}) };
}

const holds = (op: Compare, got: number, want: number) =>
  op === "gt" ? got > want : op === "gte" ? got >= want : op === "lt" ? got < want : op === "lte" ? got <= want : Math.abs(got - want) < 1e-9;

// ── 哪一天、什么时候取的 ─────────────────────────────────────────────────

/** 辩论数据日之后的第一个交易日（日线里第一根晚于它的）；还没有 = null */
export function followupDay(bars: readonly DailyBar[], asOf: string): string | null {
  if (!covers(bars, asOf)) return null;
  return bars.find(b => b.date > asOf)?.date ?? null;
}
/** 日线只有最近一百来根：数据日比第一根还早，它的下一个交易日就不在手上（不能拿窗口里的第一根顶替） */
const covers = (bars: readonly DailyBar[], asOf: string) => bars.length > 0 && bars[0]!.date <= asOf;

/**
 * 一场辩论用的是哪一天的数据。新记录自己存着；老记录没存，按保存时刻推：
 * 开盘集合竞价（09:15）之前辩的，行情还是前一个交易日的，数据日往前挪一天（挪到非交易日也没关系，只拿它找「之后的第一个交易日」）。
 */
export function dataDayOf(asOf: string | undefined, savedAt: number): string {
  if (asOf) return asOf;
  const day = beijingText(savedAt, "date");
  return beijingText(savedAt, "time") < "09:15" ? addDays(day, -1) : day;
}

const at = (day: string, hm: string) => Date.parse(`${day}T${hm}:00+08:00`);
const CLOSE_HM = "15:00";
const SETTLE_HM = "17:00";
/** 刚收盘那一小会儿，源站的收盘价、涨停池还没换成最终那一份：这段时间里取的仍按收盘前算 */
const CLOSE_GRACE_MS = 2 * 60_000;
/** 短线档案写的是涨停池存下的时刻：读数本身最多比它早这么久（服务端盘中「一分钟内的算新」） */
const POOL_LAG_MS = 60_000;

/** 文本时刻 / 毫秒 → 毫秒；认不出 = null */
export function stampOf(v: string | number | null | undefined): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? v : null;
  const t = v ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
}
const clock = (t: number | null) => (t ? beijingText(t, "time") : "");

/** live = 那一天还没收盘；behind = 已经收盘，手上这份却是收盘前取的；closed = 收盘后取的 */
type Phase = "live" | "behind" | "closed";
function phaseOf(day: string, takenAt: number | null, now: number, grace = CLOSE_GRACE_MS): Phase {
  const close = at(day, CLOSE_HM);
  if (now < close) return "live";
  return takenAt != null && takenAt >= close + grace ? "closed" : "behind";
}
/** 这份读数是 17:00 定稿前取的（或不知道什么时候取的） */
const beforeSettle = (day: string, takenAt: number | null) => !(takenAt != null && takenAt >= at(day, SETTLE_HM));

/** 这一天还没收盘：读数是盘中的 */
export function isLiveDay(day: string, now: Date = new Date()): boolean {
  return now.getTime() < at(day, CLOSE_HM) && beijingText(now, "date") === day;
}

/** 核对日当天，页面该自己再算一遍的几个时刻：收盘、收盘读数落定、17:00 定稿（各留一点余量） */
export function followupTicks(day: string): number[] {
  return [at(day, CLOSE_HM) + 1_000, at(day, CLOSE_HM) + CLOSE_GRACE_MS + 5_000, at(day, SETTLE_HM) + CLOSE_GRACE_MS + 5_000];
}

/** 核对日盘中一分钟换一次；午间、还在等下一个交易日的五分钟看一次 */
const POLL_MS = 60_000, IDLE_POLL_MS = 5 * 60_000;
/** 核对日还没收盘时，读数隔多久换一次新的（不换会一直停在打开页面那一刻，和页头的报价对不上）；收盘后要不要再取由 followupBehind 决定 */
export function livePoll(day: string, symbol: string, now: Date = new Date()): number | false {
  if (!isLiveDay(day, now)) return false;
  return isAnyMarketTrading([symbol], now) ? POLL_MS : IDLE_POLL_MS;
}
/** 日线：核对日盘中同上；下一个交易日还没来的也隔一会儿看看，开盘前就开着的页面能自己接上。隔得太久、手上已经没有那一天的不再取 */
export function dailyPoll(bars: readonly DailyBar[] | null | undefined, asOf: string, symbol: string, now: Date = new Date()): number | false {
  if (!bars?.length) return IDLE_POLL_MS;
  if (!covers(bars, asOf)) return false;
  const day = followupDay(bars, asOf);
  return day ? livePoll(day, symbol, now) : IDLE_POLL_MS;
}
/**
 * 报价：盘中同上。这一下没拿到（源站忙、请求没成）的 3 秒后再要，再要两次还没有就按平常的节奏来。
 * fetched = 已经取过几次，成没成都算（0 = 第一次还没回来，不催）。
 */
export function quotePoll(day: string, symbol: string, quote: FollowupQuote | null | undefined, fetched: number, now: Date = new Date()): number | false {
  const base = livePoll(day, symbol, now);
  return base === POLL_MS && quoteStamp(quote) == null && fetched >= 1 && fetched <= 2 ? 3_000 : base;
}
/** 手上这份报价够不够得着核对日（记着的上一份可能是前一天的） */
export const quoteReaches = (day: string, quote: FollowupQuote | null | undefined): boolean => (quoteDay(quote) ?? "") >= day;

/**
 * 短线档案里那一天的涨停池是什么时候的：档案自己写着它存下的时刻（pools_at），题材涨停家数也是从这份名单里数的。
 * 拼档案的时刻（generated_at）不能当它用：往日的档案是拿当时存下的读数拼的，存的那份可能是盘中的。
 * 没写、不知道 = null（按「不能确认是收盘后的」处理）。
 */
function poolStamp(dossier: StockDossier | null | undefined): number | null {
  const saved = stampOf(dossier?.pools_at?.ladder);
  return saved == null ? null : saved - POOL_LAG_MS;
}

const PROVISIONAL = "这份读数是 17:00 定稿前取的，定稿后可能有出入";
const NOT_SETTLED = "收盘读数 17:00 定稿，之后再来看";
const BEHIND = "收盘读数还没取到，稍后再看";
/** 盘中没有数可给的几种，各说各的原因（标签已经写了「收盘后定」，这里不再说一遍） */
const LIVE_CLOSE_ONLY = "这一条看的是收盘读数，盘中先不给数";
const LIVE_VOLUME = "盘中的量比按时间折算，和收盘的算法不一样，收盘后再比";
const LIVE_NOT_YET = "盘中读数还没取到";
const EX_PRICE = "这只票在那之后除过权，复权后的价位和当时写下的条件对不上，要自己看";
const EX_VOLUME = "这只票在那前后除过权，成交量前后可能不是一个口径，要自己看";
const NO_SHARES = "这一场没记下当时的流通股本，过了核对日换手率程序算不准，要自己看";
const SHARES_MOVED = "这只票的流通股本在那之后变过（解禁、增发或送转），换手率程序算不准，要自己看";

export interface FollowupQuote { turnover_pct: number | null; quote_time?: string | null; price?: number | null; float_mcap_yi?: number | null }
/** 腾讯成交时间（20261009110653，交易所当地时间）→ 2026-10-09 */
const quoteDay = (q: FollowupQuote | null | undefined) => {
  const m = /^(\d{4})[-/]?(\d{2})[-/]?(\d{2})/.exec(String(q?.quote_time ?? ""));
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
};
const quoteStamp = (q: FollowupQuote | null | undefined): number | null => {
  const m = /^(\d{4})[-/]?(\d{2})[-/]?(\d{2})\s*(\d{2}):?(\d{2}):?(\d{2})?/.exec(String(q?.quote_time ?? ""));
  return m ? stampOf(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? "00"}+08:00`) : null;
};
/** 情绪历史里的一天 */
export interface MarketDay { date: string; values: Record<string, number | null>; settled?: boolean | null; fetched_at?: string | null }

export interface FollowupInput {
  /** 股票代码（认涨跌停幅度、最小报价单位用） */
  symbol?: string;
  /** 股票名（认 ST 用）；不给就用短线档案里的 */
  name?: string;
  asOf: string;
  /** 辩论当时那份行情快照的价位：拿它认这只票之后除过权没有；老记录没有 */
  refPrice?: number | null;
  /** 辩论当时那份行情快照的流通市值（亿元）：和价位一起算出当时的流通股本；老记录没有 */
  refFloatCap?: number | null;
  watch: readonly VerdictWatch[];
  /** 个股日线（前复权，升序）；没取到 = null 或空 */
  bars: readonly DailyBar[] | null;
  /** 日线是什么时候取的（毫秒）；不知道 = null，按「不能确认是收盘后的」处理 */
  barsAt?: number | null;
  /** 核对日的个股短线档案（涨停池、开板次数、题材位置） */
  dossier?: StockDossier | null;
  /** 情绪历史里截到核对日的那几天；每一行带自己的取数时刻 */
  market?: readonly MarketDay[] | null;
  /** 最新报价：换手率用 */
  quote?: FollowupQuote | null;
  now?: Date;
}

export type Outcome =
  /** 下一个交易日的读数还没有 */
  | { state: "waiting" }
  /** 那一天还没收盘：只给取到那一刻的读数；给不出数的写明为什么 */
  | { state: "live"; day: string; reading: string }
  | { state: "live"; day: string; reading: null; why: string }
  | { state: "met" | "unmet"; day: string; reading: string; note?: string }
  /** 程序核对不了：写法认不出，或这类读数程序没有、拿不准 */
  | { state: "manual"; why: string }
  /** 该有读数但没取到（或还没到能取的时候） */
  | { state: "missing"; day: string; why: string };

const fix = (n: number, d = 2) => String(Number(n.toFixed(d)));
const signed = (n: number) => `${n > 0 ? "+" : ""}${fix(n)}%`;
const READING: Record<Numeric, (v: number) => string> = {
  pct: signed, turnover: v => `${fix(v)}%`, amplitude: v => `${fix(v)}%`, broken_rate: v => `${fix(v)}%`, promotion_1to2: v => `${fix(v)}%`,
  volume_ratio: v => `${fix(v)} 倍`, close: v => `${v.toFixed(2)} 元`,
  broken_times: v => `${v} 次`, theme_limit_up: v => `${v} 家`, market_limit_up: v => `${v} 家`, highest_board: v => `${v} 板`,
};
const NAME: Record<WatchMetric, string> = {
  pct: "涨跌幅", turnover: "换手率", amplitude: "振幅", broken_rate: "炸板率", promotion_1to2: "1 进 2 晋级率", volume_ratio: "量比", close: "收盘价",
  limit_up: "是否涨停", broken_times: "开板次数", theme_limit_up: "题材涨停家数", market_limit_up: "涨停家数", highest_board: "最高连板",
};
/** 比较和显示用同一个精度（公开读数都是两位小数；家数、次数、板数是整数），免得「显示 5%、却判没到 5%」 */
const settle = (metric: WatchMetric, v: number) => Number(v.toFixed(WHOLE.has(metric) ? 0 : 2));
const MARKET_KEY: Partial<Record<WatchMetric, string>> = { market_limit_up: "limit_up", broken_rate: "broken_rate", promotion_1to2: "promotion_1to2", highest_board: "highest_board" };
/** 要用到日线的几类（别的只看涨停池、题材、全市场读数） */
const BAR_BASED: ReadonlySet<WatchMetric> = new Set<WatchMetric>(["pct", "amplitude", "close", "volume_ratio", "turnover", "limit_up"]);

// ── 读数 ─────────────────────────────────────────────────────────────────

/**
 * 那一天这只票自己的读数（按日线算）。成交量只拿来算比值（量比），不直接和「多少手」比：
 * 日线里的量各市场单位不一样（科创板按股、别的按手）。
 */
function barValue(metric: "pct" | "amplitude" | "close" | "volume_ratio", bars: readonly DailyBar[], i: number): number | null {
  const b = bars[i]!, prev = bars[i - 1];
  if (metric === "close") return b.close;
  if (!prev || !(prev.close > 0)) return null;
  if (metric === "pct") return (b.close / prev.close - 1) * 100;
  if (metric === "amplitude") return (b.high - b.low) / prev.close * 100;
  // 量比（收盘口径）：当天成交量 ÷ 前 5 个交易日的平均成交量
  const past = bars.slice(Math.max(0, i - 5), i).map(x => x.volume);
  if (past.length < 5 || b.volume == null || past.some(v => v == null || !(v > 0))) return null;
  return b.volume / (past.reduce<number>((s, v) => s + (v as number), 0) / 5);
}

/** 最小报价单位：沪深京股票 1 分；场内基金、可转债这些是 1 厘 */
const tickOf = (symbol: string | undefined) => (!symbol || /^(?:60|68|00|30|43|83|87|88|92)/.test(symbol) ? 0.01 : 0.001);
/**
 * 这一根之后除过权没有。日线是前复权的：一根之后只要除过权（分红、送转），它的开高低收就被除以一个系数、留四位小数，
 * 不再落在最小报价单位上（2026-12 拿 6 只票的真实日线对过：最近一次除权日之前的每一根都是这样，之后的每一根都是整分）。
 * 小额分红也认得出，不用知道当时的价位。
 */
const offTick = (b: DailyBar, tick: number) => [b.open, b.high, b.low, b.close].some(v => Math.abs(v / tick - Math.round(v / tick)) > 1e-4);
/**
 * 再拿辩论当时记下的价位对一下（送转的系数是整的时候，除完碰巧还是整分）：它要是不在数据日那根的最高最低之间，也是除过权。
 * 老记录没记价位，只看上面那一条。
 */
function movedSince(bar: DailyBar, ref: number | null | undefined): boolean {
  if (ref == null || !(ref > 0)) return false;
  const slack = 0.011 + ref * 0.001;
  return ref > bar.high + slack || ref < bar.low - slack;
}

/** 流通股本（股）= 流通市值 ÷ 价位（同一份报价里的两个数） */
const sharesOf = (capYi: number | null | undefined, price: number | null | undefined) =>
  capYi != null && capYi > 0 && price != null && price > 0 ? capYi * 1e8 / price : null;
/** 两个时刻的流通股本差到这个比例以内算没变（市值、价位各有两位小数的舍入） */
const SHARES_SLACK = 0.015;

/**
 * 报价是之后某一天的：核对日的换手率 = 那天成交量 ÷ 流通股本。日线成交量的单位各市场不一样（手 / 股），
 * 拿报价当天那根和报价自己的换手率对一下量级来定；对不上（两份不是差不多同时取的）就不算。
 */
function turnoverFromVolume(bars: readonly DailyBar[], i: number, q: FollowupQuote, quoteOn: string, shares: number): number | null {
  const rate = q.turnover_pct;
  if (rate == null || !(rate > 0)) return null;
  const ref = bars.find(b => b.date === quoteOn)?.volume, vol = bars[i]!.volume;
  if (ref == null || !(ref > 0) || vol == null) return null;
  const unit = [100, 1].find(f => { const r = ref * f / shares * 100 / rate; return r > 0.2 && r < 5; });
  return unit ? vol * unit / shares * 100 : null;
}

/** 点了名的题材要和那一天题材排行里的名字一样（「题材」「概念」这类后缀不算）；对不上、对上不止一个都不猜 */
function themeOf(named: string, list: StockDossier["themes"]): StockDossier["themes"][number] | null {
  const hit = list.filter(t => plainTheme(t.tag) === plainTheme(named));
  return hit.length === 1 ? hit[0]! : null;
}

/** 全市场读数对的是哪一天：数据日之后市场的第一个交易日（这只票停牌的话，和它自己的核对日不是同一天） */
function marketRow(rows: readonly MarketDay[] | null | undefined, asOf: string): MarketDay | "uncovered" | null {
  if (!rows?.length) return null;
  const sorted = [...rows].sort((a, b) => a.date.localeCompare(b.date));
  if (sorted[0]!.date > asOf) return sorted.length > 1 ? "uncovered" : null;
  return sorted.find(r => r.date > asOf) ?? null;
}
/**
 * 全市场那一行是什么时候取的。行上的「已定稿」标记是收盘后 5 分钟就打上的，不是 17:00 定稿，不拿它当定稿；
 * 只有往日的行没写取数时刻时，才拿这个标记当「是收盘后的」（settled = 往日、标了定稿、没写时刻）。
 */
function rowStamp(row: MarketDay, today: string): { at: number | null; settled: boolean } {
  const taken = stampOf(row.fetched_at);
  return { at: taken, settled: taken == null && row.date < today && row.settled === true };
}

/** 逐条核对。和 `watch` 一一对应 */
export function outcomesFor(input: FollowupInput): Outcome[] {
  const { asOf, watch } = input;
  const bars = input.bars?.length ? input.bars : null;
  const now = (input.now ?? new Date()).getTime();
  const today = beijingText(now, "date");
  const day = bars ? followupDay(bars, asOf) : null;
  const i = day && bars ? bars.findIndex(b => b.date === day) : -1;
  const barsAt = input.barsAt ?? null;
  const dossier = input.dossier ?? null;
  const poolAt = poolStamp(dossier);
  const tick = tickOf(input.symbol ?? dossier?.symbol);
  const manual = (why: string): Outcome => ({ state: "manual", why });
  /** 从第 from 根起到最新一根，有没有哪一根之后除过权 */
  const exSince = (from: number) => !!bars && bars.slice(Math.max(0, from)).some(b => offTick(b, tick));
  // 数据日那根（数据日不是交易日的老记录：它之前最近的一根）；当时记下的价位不在它的最高最低之间，也是之后除过权
  const k = bars ? bars.reduce((last, b, j) => (b.date <= asOf ? j : last), -1) : -1;
  const movedK = !!bars && k >= 0 && movedSince(bars[k]!, input.refPrice);
  return watch.map((w): Outcome => {
    const check = parseWatch(w);
    if (!check) return manual("这一条的写法程序核对不了，要自己看");
    if (!bars) return manual("这只票的日线没取到，暂时核对不了");
    if (!covers(bars, asOf)) return manual("这一场隔得久了，那一天的读数程序已经取不到，要自己看");
    if (!day || i < 0) return { state: "waiting" };
    const isLive = now < at(day, CLOSE_HM);
    const barPhase = phaseOf(day, barsAt, now);
    /** 涨停池看它存下的时刻：收盘前存的不当收盘读数；17:00 定稿前存的标一句 */
    const poolPhase = phaseOf(day, poolAt, now), poolSoft = beforeSettle(day, poolAt) ? PROVISIONAL : undefined;
    const live = (reading: string | null, why = LIVE_NOT_YET): Outcome => (reading ? { state: "live", day, reading } : { state: "live", day, reading: null, why });
    const behind = (on = day): Outcome => ({ state: "missing", day: on, why: BEHIND });
    const lost = (why: string, on = day): Outcome => ({ state: "missing", day: on, why });
    /**
     * 涨停池手上只有收盘前存下的那一份：当天的等一等就有；往日的，服务端正在后台取定稿的（档案标着「更新中」）也等一等，
     * 没在取就是定稿的没取到（源站只留最近三周左右）
     */
    const poolBehind = (what: string): Outcome => (day < today && !dossier?.stale ? lost(`这一天收盘后的${what}没取到，手上只有盘中存下的那一份`) : behind());
    /** 涨停池、题材、全市场这几类读数 17:00 才定稿：定稿前没有的，写明什么时候再看 */
    const notYet = (why: string, on = day): Outcome => lost(now < at(on, SETTLE_HM) ? NOT_SETTLED : why, on);
    const judged = (ok: boolean, reading: string, note?: string, on = day): Outcome => ({ state: ok ? "met" : "unmet", day: on, reading, ...(note ? { note } : {}) });
    const pctNow = () => { const v = barValue("pct", bars, i); return v == null ? null : settle("pct", v); };

    if (check.metric === "limit_up") {
      const pct = pctNow();
      // 问的是涨没涨停，盘中能给的是涨跌幅：写明是什么数，光一个「0%」看不懂
      if (isLive) return live(pct == null ? null : [clock(barsAt), `涨跌幅 ${signed(pct)}`].filter(Boolean).join(" "));
      if (!dossier) return notYet("这一天的涨停池没取到");
      const d = dossier.days.find(x => x.date === day);
      if (!d || d.missing) return notYet("这一天的涨停池没取到");
      if (poolPhase === "behind") return poolBehind("涨停池");
      // 涨停池名单和收盘涨幅两头对一下，对不上的不下结论：
      // 名单里有、收盘却没收在涨停价（名单是盘中存下的那一份）；名单里没有、却收在涨停价（名单不收 ST，候补来源不收北交所）
      if (barPhase === "behind") return behind();
      const prev = bars[i - 1]?.close;
      const limit = limitPctOf(input.symbol ?? dossier.symbol, input.name ?? dossier.name ?? "", day);
      const atLimit = pct == null || prev == null || !(prev > 0) ? null : pct >= limit - (0.1 + 1 / prev);
      if (d.limit_up) {
        if (atLimit === false) return manual(`涨停池名单里有它，这一天收盘却是 ${signed(pct!)}，没收在涨停价，要自己看`);
        return judged(check.want, d.label ? `涨停（${d.label}）` : "涨停", poolSoft);
      }
      if (atLimit == null) return manual("这一天不在涨停池名单里，涨幅没取到，是不是涨停要自己看");
      if (atLimit) return manual(`这一天收在涨停价附近（${signed(pct!)}），涨停池名单里却没有它，要自己看`);
      return judged(!check.want, `未涨停，${signed(pct!)}`, poolSoft);
    }

    if (check.metric === "broken_times") {
      const d = dossier?.days.find(x => x.date === day);
      const seen = stampOf(dossier?.pools_at?.ladder);
      if (isLive) return live(seen != null && d?.limit_up && d.broken_times != null ? `${clock(seen)} 开板 ${d.broken_times} 次` : null, LIVE_CLOSE_ONLY);
      if (!dossier) return notYet("这一天的涨停池没取到");
      if (!d || d.missing) return notYet("这一天的涨停池没取到");
      if (poolPhase === "behind") return poolBehind("涨停池");
      // 收盘不在涨停池：可能没碰过涨停，也可能封过又打开了（那种在炸板池），这里分不出来
      if (!d.limit_up) return manual("这一天收盘不在涨停池，开板次数程序没有，要自己看");
      if (d.broken_times == null) return lost("这一天的开板次数没取到");
      return judged(holds(check.op, d.broken_times, check.value), READING.broken_times(d.broken_times), poolSoft);
    }

    if (check.metric === "theme_limit_up") {
      if (!check.theme) return manual("这一条没点名是哪个题材，要自己看");
      if (isLive) return live(null, LIVE_CLOSE_ONLY);
      if (!dossier) return notYet("这一天的题材读数没取到");
      // 档案还是别的日子的（当天的还没出）
      if (dossier.date !== day) return notYet("这一天的题材读数没取到");
      if ((dossier.gaps ?? []).some(g => g.startsWith(`${day} 的涨停原因没取到`))) return notYet("这一天的涨停原因没取到");
      if (poolPhase === "behind") return poolBehind("题材读数");
      // 这一天和它同题材的一只涨停都没有（题材退了，档案给的是它上次涨停那天的位置）
      if (dossier.theme_date !== day || !dossier.themes.length) return manual("这一天没有和它同题材的涨停，要自己看");
      const theme = themeOf(check.theme, dossier.themes);
      if (!theme) return manual(`这一天它所在的题材里没有叫「${check.theme}」的，要自己看`);
      return judged(holds(check.op, theme.limit_up, check.value), READING.theme_limit_up(theme.limit_up), [theme.tag, poolSoft].filter(Boolean).join(" · "));
    }

    if (MARKET_KEY[check.metric]) {
      const row = marketRow(input.market, asOf);
      if (row === "uncovered") return manual("这只票中间好几个交易日没有日线（多半是停牌），全市场读数对不上是哪一天，要自己看");
      // 盘中、手上没有那一行：当天的全市场读数收盘后才有
      if (!row) return isLive ? live(null, LIVE_CLOSE_ONLY) : notYet(`这一天的${NAME[check.metric]}没取到`);
      const taken = rowStamp(row, today);
      const phase = taken.settled ? "closed" : phaseOf(row.date, taken.at, now);
      if (phase === "live") return { state: "live", day: row.date, reading: null, why: LIVE_CLOSE_ONLY };
      if (phase === "behind") return behind(row.date);
      const raw = row.values[MARKET_KEY[check.metric]!];
      if (raw == null || !Number.isFinite(raw)) return notYet(`这一天的${NAME[check.metric]}没取到`, row.date);
      const got = settle(check.metric, check.metric === "broken_rate" || check.metric === "promotion_1to2" ? raw * 100 : raw);
      const soft = !taken.settled && beforeSettle(row.date, taken.at) ? PROVISIONAL : undefined;
      return judged(holds(check.op, got, check.value), READING[check.metric](got), soft, row.date);
    }

    if (check.metric === "turnover") {
      const q = input.quote ?? null, on = quoteDay(q);
      if (!q || !on) return isLive ? live(null) : lost("这一天的换手率没取到");
      // 报价还是更早一天的：等新的
      if (on < day) return isLive ? live(null) : behind();
      if (on === day) {
        const taken = quoteStamp(q), phase = phaseOf(day, taken, now, 0), rate = q.turnover_pct;
        if (phase === "behind") return behind();
        if (rate == null || !Number.isFinite(rate)) return phase === "live" ? live(null) : lost("这一天的换手率没取到");
        const got = settle("turnover", rate);
        return phase === "live" ? live([clock(taken), READING.turnover(got)].filter(Boolean).join(" ")) : judged(holds(check.op, got, check.value), READING.turnover(got));
      }
      // 过了核对日：只剩「那天成交量 ÷ 流通股本」这一条路，手上的流通股本却是最新的。
      // 辩论当时的和现在的一样，中间就没变过（解禁、增发、送转都会让它变）；不一样、或当时没记下，不算
      if (barPhase !== "closed") return behind();
      const then = sharesOf(input.refFloatCap, input.refPrice), shares = sharesOf(q.float_mcap_yi, q.price);
      if (then == null) return manual(NO_SHARES);
      if (shares == null) return lost("这一天的换手率没取到");
      if (Math.abs(shares / then - 1) > SHARES_SLACK) return manual(SHARES_MOVED);
      const t = turnoverFromVolume(bars, i, q, on, shares);
      if (t == null || !Number.isFinite(t)) return lost("这一天的换手率没取到");
      // 算出来的值贴着条件线时不下结论：两头的流通股本都有舍入，差一点点就会判反
      if (Math.abs(t - check.value) <= Math.max(0.05, check.value * 0.03)) return manual(`这一天的换手率按成交量和流通股本算约 ${fix(t)}%，和条件太接近，要自己看`);
      const got = settle("turnover", t);
      return judged(holds(check.op, got, check.value), `约 ${READING.turnover(got)}`, "按成交量和流通股本算");
    }

    const metric = check.metric as "pct" | "amplitude" | "close" | "volume_ratio";
    // 收盘价：条件是按当时的价位写的，之后除过权，复权后的日线就和它对不上了
    if (metric === "close" && (k < 0 || exSince(k) || movedK)) return manual(EX_PRICE);
    // 量比拿那天的量和前 5 天比：这 6 根里、或之后除过权，程序分不出是分红还是送转（送转前后的量不可比）
    if (metric === "volume_ratio" && (exSince(i - 5) || movedK)) return manual(EX_VOLUME);
    if (barPhase === "behind") return behind();
    // 量比盘中按时间折算，收盘口径的算法这时候算出来偏小：等收盘
    if (isLive && metric === "volume_ratio") return live(null, LIVE_VOLUME);
    const value = barValue(metric, bars, i);
    if (value == null || !Number.isFinite(value)) return isLive ? live(null) : lost(`这一天的${NAME[metric]}没取到`);
    const got = settle(metric, value);
    return isLive ? live([clock(barsAt), READING[metric](got)].filter(Boolean).join(" ")) : judged(holds(check.op, got, check.value), READING[metric](got));
  });
}

/** 这几条观察点要用到哪几份数据（决定要不要去取） */
export function followupNeeds(watch: readonly VerdictWatch[]): { bars: boolean; dossier: boolean; broken: boolean; market: boolean; quote: boolean; any: boolean } {
  const checks = watch.map(parseWatch).filter((c): c is WatchCheck => !!c);
  // 短线档案里用到的：是否涨停、开板次数、题材涨停家数，都从涨停池来
  const dossier = checks.some(c => c.metric === "limit_up" || c.metric === "broken_times" || (c.metric === "theme_limit_up" && !!c.theme));
  return {
    any: checks.length > 0,
    bars: checks.some(c => BAR_BASED.has(c.metric)),
    dossier,
    // 涨停池里只有开板次数盘中也给数（是否涨停盘中看涨幅）
    broken: checks.some(c => c.metric === "broken_times"),
    market: checks.some(c => !!MARKET_KEY[c.metric]),
    quote: checks.some(c => c.metric === "turnover"),
  };
}

export interface Behind { bars: boolean; dossier: boolean; market: boolean; quote: boolean }
/**
 * 哪几份读数该换新的了：日线没取到；核对日已经收盘，手上那份却是收盘前取的；过了 17:00，手上的涨停池、全市场读数还是定稿前的。
 * 页面据此再取一次（见 useWatchOutcomes）。刚收盘那两分钟里取到的还算收盘前的，这时候不催，过了再取。
 */
export function followupBehind(input: FollowupInput): Behind {
  const none: Behind = { bars: false, dossier: false, market: false, quote: false };
  const { asOf } = input;
  const needs = followupNeeds(input.watch);
  const bars = input.bars?.length ? input.bars : null;
  // 日线没取到（服务端这次回的是空的）：再取
  if (!bars) return { ...none, bars: needs.any };
  const now = (input.now ?? new Date()).getTime();
  const today = beijingText(now, "date");
  const day = followupDay(bars, asOf);
  if (!day || now < at(day, CLOSE_HM) + CLOSE_GRACE_MS) return none;
  /** 收盘前取的；或者定稿后该有定稿那一份了，手上还是定稿前的 */
  const old = (on: string, takenAt: number | null, settles: boolean) =>
    phaseOf(on, takenAt, now) === "behind" || (settles && now >= at(on, SETTLE_HM) + CLOSE_GRACE_MS && beforeSettle(on, takenAt));
  const row = marketRow(input.market, asOf);
  const taken = row && row !== "uncovered" ? rowStamp(row, today) : null;
  const q = input.quote ?? null, on = quoteDay(q);
  return {
    // 报价已经是更新的一天、日线里还没有那一根：日线也是旧的
    bars: (needs.bars && old(day, input.barsAt ?? null, false)) || (needs.quote && !!on && on > bars[bars.length - 1]!.date),
    dossier: !!input.dossier && needs.dossier && old(day, poolStamp(input.dossier), true),
    market: needs.market && !!row && row !== "uncovered" && !!taken && !taken.settled && old(row.date, taken.at, true),
    quote: needs.quote && !!q && !!on && (on < day || (on === day && phaseOf(day, quoteStamp(q), now, 0) === "behind")),
  };
}

const SIDE: Record<Side, string> = { pro: "多方", con: "空方" };
/** 一条的结果写成一个短标签 */
export function outcomeLabel(o: Outcome, favors: VerdictWatch["favors"]): string {
  if (o.state === "met") return favors === "neutral" ? "到了" : `到了，支持${SIDE[favors]}`;
  if (o.state === "unmet") return "没到";
  if (o.state === "live") return "盘中，收盘后定";
  if (o.state === "waiting") return "等下一个交易日";
  if (o.state === "missing") return o.why === NOT_SETTLED ? "等定稿" : o.why === BEHIND ? "等收盘读数" : "没取到";
  return "要自己看";
}

/** 汇总一句：几条到了、各支持哪方、几条没到；别的各是什么情况（和每条的标签同一套说法） */
export function followupSummary(outcomes: readonly Outcome[], watch: readonly VerdictWatch[]): string {
  if (!outcomes.length) return "";
  if (outcomes.some(o => o.state === "waiting")) return "下一个交易日的读数出来后，这里会逐条标出到没到";
  const met = outcomes.map((o, i) => (o.state === "met" ? watch[i]!.favors : null)).filter((x): x is VerdictWatch["favors"] => x !== null);
  const count = (s: Outcome["state"]) => outcomes.filter(o => o.state === s).length;
  const why = (text: string) => outcomes.filter(o => o.state === "missing" && o.why === text).length;
  const unsettled = why(NOT_SETTLED), late = why(BEHIND);
  const lost = count("missing") - unsettled - late;
  const pro = met.filter(f => f === "pro").length, con = met.filter(f => f === "con").length;
  const parts = [
    met.length ? `${met.length} 条到了${pro || con ? `（${[pro && `支持多方 ${pro} 条`, con && `支持空方 ${con} 条`].filter(Boolean).join("、")}）` : ""}` : "",
    count("unmet") ? `${count("unmet")} 条没到` : "",
    count("live") ? `${count("live")} 条盘中、收盘后定` : "",
    unsettled ? `${unsettled} 条等 17:00 定稿` : "",
    late ? `${late} 条等收盘读数` : "",
    lost ? `${lost} 条没取到` : "",
    count("manual") ? `${count("manual")} 条要自己看` : "",
  ].filter(Boolean);
  return `${outcomes.length} 条观察点：${parts.join("，")}`;
}
