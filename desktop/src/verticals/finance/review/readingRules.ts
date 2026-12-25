/**
 * 盘面读数的规则（纯函数、不引 React），信息流和沉浸式共用：
 *   · FeedReadings：这一屏的一份扁平读数（review/feed/readings.ts 的 collectReadings() 产出）。
 *   · readingChange / panelChanges：和前一交易日比是否「显著变化」的判定。
 *   · 每章的一句话读数与 2–4 个关键读数（程序按固定规则拼，规则原文见 CHAPTER_RULES）。
 *     这些规则挂在面板注册表的章节上（review/panelRegistry.ts 的 REVIEW_SECTION_META.readout），
 *     界面一律经注册表的 sectionReadout() 取，不直接引这里的规则表。
 *   · 吸顶条的 4 个核心读数、光晕强弱。
 * 面板的优先级、放哪一列、默认折不折，不在这里：在面板注册表（PANEL_META / FEED_UNITS）。
 *
 * 规则沿用 conclusion.ts 的做法：只陈述读数，不判断、不预测；缺数的段整段省略，不用 0 顶上。
 */
import { yiText } from "../lib/marketReview.ts";
import { CONCLUSION_EPS, breadthLabelOf } from "./conclusion.ts";

export type FeedSectionId = "market" | "emotion" | "relay" | "themes" | "risk" | "background";

/** 信息流用到的全部读数（一份扁平的数；缺的为 null） */
export interface FeedReadings {
  day: string | null;
  /** 来自按交易日排列的源数据；无日期时不从自然日推算。 */
  previousDay?: string | null;
  /* 市场全景 */
  up: number | null; down: number | null; upShare: number | null; breadthLabel: string | null;
  /** 成交额（元）与前一交易日（两市口径） */
  amount: number | null; amountCmp: number | null; amountPrev: number | null;
  indexName: string | null; indexPct: number | null;
  limitUp: number | null; limitUpPrev: number | null;
  limitDown: number | null; limitDownPrev: number | null;
  /* 短线情绪 */
  moneyMedian: number | null; moneyMedianPrev: number | null;
  /** 昨日涨停今日红盘比例 0~1 */
  moneyRedRate: number | null;
  premiumMedian: number | null;
  cycleDay: number | null; cycleRising: boolean | null;
  deepLoss: number | null; deepLossPrev: number | null;
  /* 涨停与接力 */
  highest: number | null; highestPrev: number | null; highestName: string | null;
  /** 最高板那一层有几只票（名字最多列两只） */
  highestCount: number | null;
  consecCount: number | null; firstCount: number | null;
  promotion12: number | null; promotion12Prev: number | null;
  promotion12Base: number | null; promotion12Promoted: number | null;
  brokenRate: number | null; brokenRatePrev: number | null;
  sealRate: number | null; brokenCount: number | null;
  /* 题材与资金 */
  topTheme: string | null; topThemeCount: number | null;
  /** 涨停最多的那个题材在题材树里的状态（今日新出现、扩散中、延续……） */
  topThemeState: string | null;
  /** 这个题材前一交易日的涨停家数 */
  topThemePrev: number | null;
  /** 题材数：含昨日有涨停、今天一只没有的 */
  themeCount: number | null;
  /** 其中当天有涨停的；后端没给（旧存档）时为空 */
  themeCountToday?: number | null;
  /** 头部题材占全市场涨停的比例 0~1 */
  themeConcentration: number | null;
  turnoverTopName: string | null; turnoverTopAmount: number | null;
  /* 风险与验证 */
  /** 看点名单各类的条数。名单每类有名额上限（炸板最多 6、跌停最多 5……），不是当天发生了几次：只能说「挑出 N 条」 */
  eventsLoss: number | null; eventsSplit: number | null; eventsGain: number | null;
  /** 昨日涨停今天跌停的只数 */
  yztLimitDown: number | null;
  /* 市场背景 */
  /** 沪深两市成交额比 20 日均量高低 %；成交额没到复盘日那天时为空 */
  volVsMa20: number | null;
  /** 沪深两市成交额的数据日 */
  amountDate?: string | null;
  aboveMa20: number | null; aboveMa60: number | null; aboveMa250: number | null; indexTotal: number | null;
  indexR20: number | null;
}

export const EMPTY_READINGS: FeedReadings = {
  day: null, up: null, down: null, upShare: null, breadthLabel: null, amount: null, amountCmp: null, amountPrev: null,
  indexName: null, indexPct: null, limitUp: null, limitUpPrev: null, limitDown: null, limitDownPrev: null,
  moneyMedian: null, moneyMedianPrev: null, moneyRedRate: null, premiumMedian: null, cycleDay: null, cycleRising: null,
  deepLoss: null, deepLossPrev: null, highest: null, highestPrev: null, highestName: null, highestCount: null, consecCount: null, firstCount: null,
  promotion12: null, promotion12Prev: null, promotion12Base: null, promotion12Promoted: null,
  brokenRate: null, brokenRatePrev: null, sealRate: null, brokenCount: null,
  topTheme: null, topThemeCount: null, topThemeState: null, topThemePrev: null, themeCount: null, themeCountToday: null, themeConcentration: null, turnoverTopName: null, turnoverTopAmount: null,
  eventsLoss: null, eventsSplit: null, eventsGain: null, yztLimitDown: null,
  volVsMa20: null, amountDate: null, aboveMa20: null, aboveMa60: null, aboveMa250: null, indexTotal: null, indexR20: null,
};

/* ---------- 和前一交易日比：显著变化的判定 ---------- */

export type ChangeKey = "limitUp" | "limitDown" | "highest" | "brokenRate" | "promotion12" | "moneyMedian" | "amount" | "deepLoss";

interface ChangeDef {
  label: string;
  cur: (r: FeedReadings) => number | null;
  prev: (r: FeedReadings) => number | null;
  /** 变化到这个量才算「显著」（同单位；amount 是相对变化 0~1） */
  eps: number;
  kind: "count" | "rate" | "pct" | "relative";
  /** 数值变高算转热吗 */
  higherHotter: boolean;
}

/**
 * 阈值：涨停 8 家、1进2 / 炸板率 5 个百分点（同结论行）；跌停 5 家；最高板 1 板；
 * 昨涨停今中位 1 个百分点；成交额 10%；昨涨停跌超 5% 家数 8 家（同情绪历史的噪声门槛）。
 */
export const CHANGE_DEFS: Record<ChangeKey, ChangeDef> = {
  limitUp: { label: "涨停", cur: r => r.limitUp, prev: r => r.limitUpPrev, eps: CONCLUSION_EPS.limitUp, kind: "count", higherHotter: true },
  limitDown: { label: "跌停", cur: r => r.limitDown, prev: r => r.limitDownPrev, eps: 5, kind: "count", higherHotter: false },
  highest: { label: "最高板", cur: r => r.highest, prev: r => r.highestPrev, eps: 1, kind: "count", higherHotter: true },
  brokenRate: { label: "炸板率", cur: r => r.brokenRate, prev: r => r.brokenRatePrev, eps: CONCLUSION_EPS.brokenRate, kind: "rate", higherHotter: false },
  promotion12: { label: "1进2", cur: r => r.promotion12, prev: r => r.promotion12Prev, eps: CONCLUSION_EPS.promotion12, kind: "rate", higherHotter: true },
  moneyMedian: { label: "昨涨停中位", cur: r => r.moneyMedian, prev: r => r.moneyMedianPrev, eps: 1, kind: "pct", higherHotter: true },
  amount: { label: "成交额", cur: r => r.amountCmp, prev: r => r.amountPrev, eps: 0.1, kind: "relative", higherHotter: true },
  deepLoss: { label: "跌超 5%", cur: r => r.deepLoss, prev: r => r.deepLossPrev, eps: 8, kind: "count", higherHotter: false },
};

const finite = (v: number | null | undefined): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const signed = (v: number, digits = 0) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(digits)}`;

export interface ReadingChange {
  key: ChangeKey; label: string;
  /** 两边都有数才有；同单位的差（relative 是相对变化） */
  delta: number | null;
  /** 变化达到阈值 */
  significant: boolean;
  /** true 转热 / false 转冷 / null 不着色（没变化或缺数） */
  hotter: boolean | null;
  /** 「+118」「−17.0点」「+28.3%」；缺数为空串 */
  text: string;
}

export function readingChange(key: ChangeKey, r: FeedReadings): ReadingChange {
  const def = CHANGE_DEFS[key];
  const cur = finite(def.cur(r)), prev = finite(def.prev(r));
  if (cur == null || prev == null || (def.kind === "relative" && prev === 0)) {
    return { key, label: def.label, delta: null, significant: false, hotter: null, text: "" };
  }
  const delta = def.kind === "relative" ? cur / prev - 1 : cur - prev;
  const significant = Math.abs(delta) >= def.eps - 1e-12;
  const text = def.kind === "rate" ? `${signed(delta * 100, 1)}点`
    : def.kind === "pct" ? `${signed(delta, 2)}点`
    : def.kind === "relative" ? `${signed(delta * 100, 1)}%`
    : signed(delta, Number.isInteger(delta) ? 0 : 1);
  return { key, label: def.label, delta, significant, hotter: Math.abs(delta) < 1e-12 ? null : (delta > 0) === def.higherHotter, text };
}

/** 面板关注的读数里，显著变化的那几项（「较昨日」标记写第一项） */
export function panelChanges(watch: readonly ChangeKey[] | undefined, r: FeedReadings): ReadingChange[] {
  return (watch ?? []).map(key => readingChange(key, r)).filter(c => c.significant);
}

/* ---------- 章节的一句话读数 ---------- */

export type Tone = "up" | "down" | "flat";
export interface ChapterStat {
  label: string; text: string; tone?: Tone;
  /** 这项读数对应的「较昨日」判定（有显著变化时带箭头；「只看变化」时只留这种） */
  change?: ChangeKey;
}
export interface ChapterReadout {
  /** 一句话（缺数的段省略；全缺为空串） */
  sentence: string;
  /** 导航里用的短读数（≤ 10 个字） */
  short: string;
  stats: ChapterStat[];
}

const pctOf = (v: number, digits = 0) => `${(v * 100).toFixed(digits)}%`;
const signedPct = (v: number, digits = 2) => `${v > 0 ? "+" : ""}${v.toFixed(digits)}%`;
const toneOfSign = (v: number | null): Tone | undefined => (v == null ? undefined : v > 0 ? "up" : v < 0 ? "down" : "flat");
const join = (parts: (string | null | false | undefined)[]) => parts.filter(Boolean).join("，");

export const CHAPTER_RULES: Record<FeedSectionId, string> = {
  market: "涨跌面标签按上涨 ÷（上涨 + 下跌）分档（同结论行）；成交额和前一交易日比（两市口径），差 10% 以上才写「放量 / 缩量」。",
  emotion: "昨日涨停今日中位数为正写「接力有溢价」，为负写「接力亏钱」；红盘比例、涨停池周期第几天照实写。",
  relay: "最高板、连板只数、1进2 晋级率、炸板率照实写；晋级率和炸板率比前一交易日变化 5 个百分点以上才标方向。",
  themes: "按涨停只数排第一的题材线和它的只数（同一条线的几种叫法并在一起数，和题材页同一份排行）；它占全市场涨停的比例。",
  risk: "炸板、跌停是当天全市场的只数（不含 ST）；后面是昨日涨停的票今天跌超 5% 和跌停的只数。看点名单每类有名额上限，条数不代表发生了几次。",
  background: "主要指数站上 20 / 60 / 250 日线的个数；沪深两市成交额比 20 日均量高低多少，成交额没到这一天时不比。",
};

export type ChapterRule = (r: FeedReadings) => ChapterReadout;
type Rule = ChapterRule;

const market: Rule = r => {
  const label = r.breadthLabel || breadthLabelOf(r.upShare);
  const vol = readingChange("amount", r);
  const volWord = vol.significant ? (vol.delta! > 0 ? "放量" : "缩量") : null;
  const sentence = join([
    label && (r.up != null && r.down != null ? `${label}，${r.up} 家上涨、${r.down} 家下跌` : label),
    r.amount != null && `成交 ${yiText(r.amount)}${volWord ? `（${volWord} ${vol.text.replace(/^[+−]/, "")}）` : ""}`,
    r.indexName && r.indexPct != null && `${r.indexName} ${signedPct(r.indexPct)}`,
  ]);
  const stats: ChapterStat[] = [];
  if (r.upShare != null) stats.push({ label: "上涨占比", text: pctOf(r.upShare, 1), tone: r.upShare >= 0.55 ? "up" : r.upShare < 0.45 ? "down" : "flat" });
  if (r.amount != null) stats.push({ label: "成交额", text: yiText(r.amount), change: "amount" });
  if (r.limitUp != null) stats.push({ label: "涨停", text: String(r.limitUp), tone: "up", change: "limitUp" });
  if (r.limitDown != null) stats.push({ label: "跌停", text: String(r.limitDown), tone: "down", change: "limitDown" });
  return { sentence, short: label && r.upShare != null ? `${label} ${pctOf(r.upShare)}` : label ?? "", stats };
};

const emotion: Rule = r => {
  const m = r.moneyMedian;
  const sentence = join([
    m != null && `昨日涨停今日中位 ${signedPct(m)}，${m > 0 ? "接力有溢价" : m < 0 ? "接力亏钱" : "接力持平"}`,
    r.moneyRedRate != null && `红盘 ${pctOf(r.moneyRedRate)}`,
    r.cycleDay != null && `涨停池周期第 ${r.cycleDay} 天${r.cycleRising == null ? "" : r.cycleRising ? "（走强）" : "（走弱）"}`,
  ]);
  const stats: ChapterStat[] = [];
  if (m != null) stats.push({ label: "昨涨停中位", text: signedPct(m), tone: toneOfSign(m), change: "moneyMedian" });
  if (r.moneyRedRate != null) stats.push({ label: "红盘比例", text: pctOf(r.moneyRedRate) });
  if (r.premiumMedian != null) stats.push({ label: "连板溢价", text: signedPct(r.premiumMedian), tone: toneOfSign(r.premiumMedian) });
  if (r.deepLoss != null) stats.push({ label: "跌超 5%", text: `${r.deepLoss} 家`, tone: r.deepLoss > 0 ? "down" : "flat", change: "deepLoss" });
  return { sentence, short: m == null ? "" : `中位 ${signedPct(m)}`, stats };
};

const relay: Rule = r => {
  const p12 = readingChange("promotion12", r), br = readingChange("brokenRate", r);
  const arrow = (c: ReadingChange) => (c.significant ? (c.delta! > 0 ? " ↑" : " ↓") : "");
  const sentence = join([
    r.highest != null && `最高 ${r.highest} 板${r.highestName ? `（${r.highestName}）` : ""}`,
    r.consecCount != null && `连板 ${r.consecCount} 只`,
    r.promotion12 != null && `1进2 ${pctOf(r.promotion12)}${r.promotion12Base ? `（${r.promotion12Promoted ?? "—"}/${r.promotion12Base}）` : ""}${arrow(p12)}`,
    r.brokenRate != null && `炸板率 ${pctOf(r.brokenRate, 1)}${arrow(br)}`,
  ]);
  const stats: ChapterStat[] = [];
  if (r.highest != null) stats.push({ label: "最高板", text: `${r.highest} 板`, change: "highest" });
  if (r.consecCount != null) stats.push({ label: "连板", text: `${r.consecCount} 只` });
  if (r.promotion12 != null) stats.push({ label: "1进2", text: pctOf(r.promotion12), change: "promotion12" });
  if (r.brokenRate != null) stats.push({ label: "炸板率", text: pctOf(r.brokenRate, 1), change: "brokenRate" });
  else if (r.sealRate != null) stats.push({ label: "封板率", text: pctOf(r.sealRate, 1) });
  return { sentence, short: r.highest == null ? "" : `最高 ${r.highest} 板`, stats };
};

const themes: Rule = r => {
  const sentence = join([
    r.topTheme && `${r.topTheme}${r.topThemeCount == null ? "" : ` ${r.topThemeCount} 只涨停`}居首`,
    r.themeConcentration != null && `头部题材占全市场涨停 ${pctOf(r.themeConcentration)}`,
    r.turnoverTopName && `成交额 ${r.turnoverTopName} 居首`,
  ]);
  const stats: ChapterStat[] = [];
  if (r.topTheme) stats.push({ label: "第一题材", text: r.topTheme });
  if (r.topThemeCount != null) stats.push({ label: "涨停只数", text: String(r.topThemeCount), tone: "up" });
  if (r.themeConcentration != null) stats.push({ label: "头部占比", text: pctOf(r.themeConcentration) });
  if (r.themeCountToday != null) stats.push({ label: "有涨停的题材", text: `${r.themeCountToday} 个` });
  else if (r.themeCount != null) stats.push({ label: "题材数（含昨日）", text: String(r.themeCount) });
  return { sentence, short: r.topTheme ? `${r.topTheme}${r.topThemeCount == null ? "" : ` ${r.topThemeCount}`}` : "", stats };
};

const risk: Rule = r => {
  const any = r.eventsLoss != null || r.eventsSplit != null || r.eventsGain != null;
  const picked = (r.eventsLoss ?? 0) + (r.eventsSplit ?? 0) + (r.eventsGain ?? 0);
  const yzt = join([
    r.deepLoss != null && `跌超 5% 的 ${r.deepLoss} 只`,
    r.yztLimitDown != null && `跌停 ${r.yztLimitDown} 只`,
  ]);
  const sentence = join([
    r.brokenCount != null && `炸板 ${r.brokenCount} 只`,
    r.limitDown != null && `跌停 ${r.limitDown} 只`,
    yzt && `昨日涨停今天${yzt}`,
    any && (picked === 0 ? "没有挑出看点" : `挑出 ${picked} 条看点`),
  ]);
  const stats: ChapterStat[] = [];
  if (r.brokenCount != null) stats.push({ label: "炸板", text: `${r.brokenCount} 只` });
  if (r.limitDown != null) stats.push({ label: "跌停", text: `${r.limitDown} 只`, tone: "down", change: "limitDown" });
  if (r.deepLoss != null) stats.push({ label: "昨涨停跌超 5%", text: `${r.deepLoss} 只`, tone: r.deepLoss > 0 ? "down" : "flat", change: "deepLoss" });
  if (r.yztLimitDown != null) stats.push({ label: "昨涨停跌停", text: `${r.yztLimitDown} 只`, tone: r.yztLimitDown > 0 ? "down" : "flat" });
  return { sentence, short: r.limitDown != null ? `跌停 ${r.limitDown} 只` : r.brokenCount != null ? `炸板 ${r.brokenCount} 只` : "", stats };
};

/** 题材数的写法：当天有涨停的单说，总数里还有昨日涨停、今天一只没有的 */
export function themeCountText(total: number | null | undefined, today: number | null | undefined): string {
  if (today != null) return `当天 ${today} 个题材有涨停${total == null ? "" : `，含昨日共 ${total} 个`}`;
  return `共 ${total ?? "—"} 个题材（含昨日有涨停的）`;
}

/** 沪深两市成交额停在复盘日之前的哪天（MM-DD）；就是当天的、或没有数，为空串 */
export const amountLag = (r: Pick<FeedReadings, "day" | "amountDate">): string =>
  r.day && r.amountDate && r.amountDate !== r.day ? r.amountDate.slice(5) : "";
/** 量能的一句话：当天的写比 20 日均量高低多少；停在前一天的写截到哪天，不给量比 */
export function amountPhrase(r: FeedReadings): string {
  const lag = amountLag(r);
  if (lag) return `沪深两市成交额截到 ${lag}，当天的还没取到`;
  return r.volVsMa20 == null ? "" : `沪深两市成交额比 20 日均量${r.volVsMa20 >= 0 ? "高" : "低"} ${Math.abs(r.volVsMa20).toFixed(1)}%`;
}

const background: Rule = r => {
  const n = r.indexTotal, lag = amountLag(r);
  const sentence = join([
    n != null && r.aboveMa20 != null && `${n} 条主要指数站上 20 / 60 / 250 日线的有 ${r.aboveMa20} / ${r.aboveMa60 ?? "—"} / ${r.aboveMa250 ?? "—"} 条`,
    amountPhrase(r),
  ]);
  const stats: ChapterStat[] = [];
  if (r.indexName && r.indexR20 != null) stats.push({ label: `${r.indexName} 20 日`, text: signedPct(r.indexR20, 1), tone: toneOfSign(r.indexR20) });
  if (n != null && r.aboveMa20 != null) stats.push({ label: "站上 20 日线", text: `${r.aboveMa20}/${n}` });
  if (n != null && r.aboveMa250 != null) stats.push({ label: "站上年线", text: `${r.aboveMa250}/${n}` });
  if (!lag && r.volVsMa20 != null) stats.push({ label: "沪深两市量比 20 日均", text: signedPct(r.volVsMa20, 1), tone: toneOfSign(r.volVsMa20) });
  return { sentence, short: lag ? `成交额到 ${lag}` : r.volVsMa20 == null ? "" : `量 ${signedPct(r.volVsMa20, 0)}`, stats };
};

/** 每章的读数规则；由面板注册表挂到章节上（REVIEW_SECTION_META.readout），界面经 sectionReadout() 取 */
export const CHAPTER_READOUTS: Record<FeedSectionId, Rule> = { market, emotion, relay, themes, risk, background };

/** 「只看变化」时章节读数只留有显著变化的那几项 */
export function changedStats(stats: ChapterStat[], r: FeedReadings): ChapterStat[] {
  return stats.filter(s => s.change && readingChange(s.change, r).significant);
}

/* ---------- 吸顶摘要条的 4 个核心读数 ---------- */

export interface CoreReading { key: string; label: string; text: string; tone?: Tone; change?: ReadingChange }

export function coreReadings(r: FeedReadings): CoreReading[] {
  const c = (key: ChangeKey) => readingChange(key, r);
  return [
    { key: "limitUp", label: "涨停", text: r.limitUp == null ? "—" : String(r.limitUp), tone: "up" as Tone, change: c("limitUp") },
    { key: "limitDown", label: "跌停", text: r.limitDown == null ? "—" : String(r.limitDown), tone: "down" as Tone, change: c("limitDown") },
    { key: "highest", label: "最高", text: r.highest == null ? "—" : `${r.highest} 板`, change: c("highest") },
    { key: "brokenRate", label: "炸板率", text: r.brokenRate == null ? "—" : pctOf(r.brokenRate, 1), change: c("brokenRate") },
  ];
}

/** 结论区光晕的强弱色：强 = 涨色、弱 = 跌色、其余中性（按上涨占比分档，同涨跌面标签） */
export function moodOf(r: FeedReadings): "hot" | "cold" | "neutral" {
  if (r.upShare == null) return "neutral";
  return r.upShare >= 0.55 ? "hot" : r.upShare < 0.45 ? "cold" : "neutral";
}
