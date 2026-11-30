/**
 * 盘面「信息流」（非全屏模式）的元数据与规则，全部是纯函数、不引 React。
 *
 * 这份文件是给面板注册表（review/panels.tsx）合并用的：
 *   · FEED_PANELS：每个面板的优先级、列、默认折叠、折叠摘要、关注的读数（「较昨日」标记与「只看变化」用）、ⓘ 文案。
 *     键 = `${章节 id}.${面板键}`。面板键沿用 review/sections.tsx 里 block 的 key；
 *     一个 block 里装了几块的（今日情绪那几块插槽），拆成几条，键是这里起的（如 emotion.money）。
 *   · FEED_CHAPTERS：每章的一句话读数与 2–4 个关键读数（程序按固定规则拼，规则见各函数注释与 CHAPTER_RULES）。
 *   · readingChange / panelChanged：和前一交易日比是否「显著变化」的判定。
 *
 * 规则沿用 conclusion.ts 的做法：只陈述读数，不判断、不预测；缺数的段整段省略，不用 0 顶上。
 */
import { CONCLUSION_EPS, breadthLabelOf } from "./conclusion.ts";

export type FeedSectionId = "market" | "emotion" | "relay" | "themes" | "risk" | "background";
export const FEED_SECTION_ORDER: FeedSectionId[] = ["market", "emotion", "relay", "themes", "risk", "background"];

/** 1 核心（整行大卡）/ 2 重要（两列并排）/ 3 明细（默认折成一行摘要） */
export type FeedPriority = 1 | 2 | 3;
/**
 * 面板放哪：
 *   hero = 页头（结论区下面，不属于任何章节的栅格）
 *   full = 章节内整行
 *   main = 主列整行；half = 主列里两列并排；side = 窄侧列（小读数面板；窄屏排到主列后面）
 */
export type FeedPlace = "hero" | "full" | "main" | "half" | "side";

/** 信息流用到的全部读数（一份扁平的数；缺的为 null） */
export interface FeedReadings {
  day: string | null;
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
  consecCount: number | null; firstCount: number | null;
  promotion12: number | null; promotion12Prev: number | null;
  promotion12Base: number | null; promotion12Promoted: number | null;
  brokenRate: number | null; brokenRatePrev: number | null;
  sealRate: number | null; brokenCount: number | null;
  /* 题材与资金 */
  topTheme: string | null; topThemeCount: number | null; themeCount: number | null;
  /** 头部题材占全市场涨停的比例 0~1 */
  themeConcentration: number | null;
  turnoverTopName: string | null; turnoverTopAmount: number | null;
  /* 风险与验证 */
  eventsLoss: number | null; eventsSplit: number | null; eventsGain: number | null;
  /** 昨日涨停今天跌停的只数 */
  yztLimitDown: number | null;
  /* 市场背景 */
  volVsMa20: number | null;
  aboveMa20: number | null; aboveMa60: number | null; aboveMa250: number | null; indexTotal: number | null;
  indexR20: number | null;
}

export const EMPTY_READINGS: FeedReadings = {
  day: null, up: null, down: null, upShare: null, breadthLabel: null, amount: null, amountCmp: null, amountPrev: null,
  indexName: null, indexPct: null, limitUp: null, limitUpPrev: null, limitDown: null, limitDownPrev: null,
  moneyMedian: null, moneyMedianPrev: null, moneyRedRate: null, premiumMedian: null, cycleDay: null, cycleRising: null,
  deepLoss: null, deepLossPrev: null, highest: null, highestPrev: null, highestName: null, consecCount: null, firstCount: null,
  promotion12: null, promotion12Prev: null, promotion12Base: null, promotion12Promoted: null,
  brokenRate: null, brokenRatePrev: null, sealRate: null, brokenCount: null,
  topTheme: null, topThemeCount: null, themeCount: null, themeConcentration: null, turnoverTopName: null, turnoverTopAmount: null,
  eventsLoss: null, eventsSplit: null, eventsGain: null, yztLimitDown: null,
  volVsMa20: null, aboveMa20: null, aboveMa60: null, aboveMa250: null, indexTotal: null, indexR20: null,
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
  if (cur == null || prev == null) return { key, label: def.label, delta: null, significant: false, hotter: null, text: "" };
  const delta = def.kind === "relative" ? (prev === 0 ? 0 : cur / prev - 1) : cur - prev;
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

/* ---------- 面板元数据 ---------- */

export interface FeedPanelMeta {
  /** `${章节}.${面板键}` */
  id: string;
  section: FeedSectionId;
  title: string;
  priority: FeedPriority;
  place: FeedPlace;
  /**
   * 外壳：
   *   own   = 信息流给面板画统一的头（标题 / ⓘ / 较昨日 / 折叠），组件自带的标题隐藏
   *   inner = 组件自己画头（一个 block 里有几块面板时用），信息流只管排布和折叠
   *   bare  = 不加任何外壳（指标带、提示条）
   */
  chrome: "own" | "inner" | "bare";
  /** 优先级 3 默认折叠；也可以单独指定 */
  defaultOpen?: boolean;
  /** 折叠成一行时写在标题后面的摘要；返回空串就只写标题 */
  summary?: (r: FeedReadings) => string;
  /** 这块面板反映哪几项读数（显著变化时标题旁标「较昨日」，「只看变化」时保留） */
  watch?: readonly ChangeKey[];
  /** 「只看变化」开着时也始终保留（核心面板） */
  keep?: boolean;
  /** 标题旁 ⓘ 的口径说明 */
  info?: string;
  /** 内容超过这个高度（px）先截住，给「展开全部」 */
  clamp?: number;
  /** 不在首屏时等滚到附近再挂载（挂载才发请求） */
  lazy?: boolean;
}

const count = (v: number | null, unit: string) => (v == null ? "" : `${v} ${unit}`);
const yi = (v: number | null) => (v == null ? null : v / 1e8);

const P = (m: FeedPanelMeta) => m;

export const FEED_PANELS: Record<string, FeedPanelMeta> = Object.fromEntries([
  /* 市场全景 */
  P({ id: "market.band", section: "market", title: "指标带", priority: 1, place: "hero", chrome: "bare", keep: true }),
  P({ id: "market.notices", section: "market", title: "数据提示", priority: 1, place: "full", chrome: "bare", keep: true }),
  P({ id: "market.charts", section: "market", title: "上证分时 · 涨跌停家数", priority: 1, place: "main", chrome: "inner", keep: true, watch: ["limitUp", "limitDown"] }),
  P({ id: "market.breadth", section: "market", title: "个股涨跌分布", priority: 2, place: "main", chrome: "own",
    info: "涨跌幅每 1% 一档，涨停、跌停单列。东财盘后归档口径；三所家数按通达信日行情统计（有成交且收盘、昨收有效的 A 股，剔除 B 股、基金和停牌），两种样本各自统计，家数可能不同。" }),
  P({ id: "market.indices", section: "market", title: "主要指数", priority: 2, place: "side", chrome: "own" }),
  P({ id: "market.exchanges", section: "market", title: "三所家数与成交额", priority: 2, place: "side", chrome: "own", watch: ["amount"] }),
  P({ id: "market.live", section: "market", title: "看今日盘中", priority: 3, place: "full", chrome: "bare", keep: true }),
  /* 短线情绪 */
  P({ id: "emotion.rhythm", section: "emotion", title: "市场情绪节奏", priority: 1, place: "main", chrome: "own", keep: true, lazy: true }),
  P({ id: "emotion.cycle", section: "emotion", title: "涨停池周期位置", priority: 2, place: "side", chrome: "own", lazy: true }),
  P({ id: "emotion.money", section: "emotion", title: "昨日涨停股表现", priority: 2, place: "half", chrome: "own", watch: ["moneyMedian"], lazy: true }),
  P({ id: "emotion.premium", section: "emotion", title: "昨日连板股溢价", priority: 2, place: "half", chrome: "own", lazy: true }),
  P({ id: "emotion.loss", section: "emotion", title: "昨日涨停股亏损分布", priority: 2, place: "side", chrome: "own", watch: ["deepLoss"], lazy: true }),
  P({ id: "emotion.matrix", section: "emotion", title: "昨日强势股分板位反馈", priority: 3, place: "full", chrome: "own", lazy: true,
    summary: r => r.yztLimitDown == null ? "各板位今天落到哪一档" : `各板位今天落到哪一档 · 跌停 ${r.yztLimitDown} 只` }),
  /* 涨停与接力 */
  P({ id: "relay.ladder", section: "relay", title: "连板天梯", priority: 1, place: "full", chrome: "inner", keep: true, watch: ["highest", "promotion12"], lazy: true }),
  P({ id: "relay.firstboard", section: "relay", title: "首板明细", priority: 3, place: "full", chrome: "own", lazy: true,
    summary: r => count(r.firstCount, "只") }),
  P({ id: "relay.metrics", section: "relay", title: "打板指标", priority: 2, place: "main", chrome: "own", watch: ["brokenRate"], lazy: true, clamp: 184 }),
  P({ id: "relay.seal", section: "relay", title: "封板质量", priority: 2, place: "side", chrome: "own", watch: ["brokenRate"], lazy: true }),
  P({ id: "relay.system", section: "relay", title: "不同涨跌幅制度表现", priority: 3, place: "full", chrome: "inner", lazy: true,
    summary: () => "10cm / 20cm / 北交所 / ST 分开看" }),
  P({ id: "relay.lianban", section: "relay", title: "连板股成交明细", priority: 3, place: "full", chrome: "own", lazy: true,
    summary: r => count(r.consecCount, "只") }),
  P({ id: "relay.broken", section: "relay", title: "炸板池", priority: 3, place: "full", chrome: "own", watch: ["brokenRate"], lazy: true,
    summary: r => [r.brokenCount == null ? "" : `炸板 ${r.brokenCount} 只`, r.brokenRate == null ? "" : `炸板率 ${Math.round(r.brokenRate * 100)}%`].filter(Boolean).join(" · ") }),
  /* 题材与资金 */
  P({ id: "themes.tree", section: "themes", title: "当日题材", priority: 1, place: "main", chrome: "own", keep: true, lazy: true, clamp: 244 }),
  P({ id: "themes.tiers", section: "themes", title: "涨停行业分布", priority: 3, place: "full", chrome: "own", lazy: true,
    summary: r => r.limitUp == null ? "按行业分档" : `涨停 ${r.limitUp} 只按行业分档`, info: "行业用东财涨停池自带的行业名；「连续集中」= 今天同一行业 ≥ 3 只涨停且前两个交易日每天也 ≥ 2 只。" }),
  P({ id: "themes.timing", section: "themes", title: "首封时段与行业分布", priority: 2, place: "side", chrome: "own", lazy: true }),
  P({ id: "themes.funds", section: "themes", title: "行业资金与成交额前 20", priority: 3, place: "full", chrome: "inner", lazy: true,
    summary: r => r.turnoverTopName ? `成交额 ${r.turnoverTopName}${r.turnoverTopAmount == null ? "" : ` ${Math.round(yi(r.turnoverTopAmount)!)} 亿`}居首` : "" }),
  P({ id: "themes.dragon", section: "themes", title: "龙虎榜", priority: 3, place: "full", chrome: "inner", lazy: true,
    summary: () => "成交趋势 · 席位明细" }),
  /* 风险与验证 */
  P({ id: "risk.alerts", section: "risk", title: "严重异动预警", priority: 1, place: "half", chrome: "own", keep: true, lazy: true, clamp: 248 }),
  P({ id: "risk.events", section: "risk", title: "关键盘面事件", priority: 2, place: "half", chrome: "own", lazy: true, clamp: 248 }),
  P({ id: "risk.check", section: "risk", title: "昨日条件验证", priority: 2, place: "side", chrome: "own", keep: true, lazy: true }),
  /* 市场背景 */
  P({ id: "background.charts", section: "background", title: "指数位置 · 量能 · 两融 · 估值", priority: 3, place: "full", chrome: "inner", lazy: true,
    summary: r => r.volVsMa20 == null ? "" : `成交额比 20 日均量${r.volVsMa20 >= 0 ? "高" : "低"} ${Math.abs(r.volVsMa20).toFixed(1)}%` }),
  P({ id: "background.global", section: "background", title: "全球市场快照", priority: 3, place: "full", chrome: "bare", lazy: true }),
].map(m => [m.id, m]));

/** 注册表里没有的面板（以后新加的 block）：按「重要、主列整行、自带外壳」处理，保证不会漏画 */
export function feedPanelMeta(id: string, section: FeedSectionId): FeedPanelMeta {
  return FEED_PANELS[id] ?? { id, section, title: id, priority: 2, place: "main", chrome: "inner", lazy: true };
}

/** 优先级 3 默认折叠，其余默认展开；meta.defaultOpen 可以单独改 */
export function defaultOpen(meta: FeedPanelMeta): boolean {
  return meta.defaultOpen ?? meta.priority < 3;
}

/** 折叠成一行时的文字：「首板明细 · 388 只」 */
export function foldSummary(meta: FeedPanelMeta, r: FeedReadings): string {
  const extra = meta.summary?.(r).trim() ?? "";
  return extra ? `${meta.title} · ${extra}` : meta.title;
}

/** 「只看变化」开着时这块面板留不留：核心面板始终留；其余要有关注的读数显著变化 */
export function panelVisible(meta: FeedPanelMeta, r: FeedReadings, onlyChanges: boolean): boolean {
  if (!onlyChanges) return true;
  return Boolean(meta.keep) || panelChanges(meta.watch, r).length > 0;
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
const yiText = (v: number) => {
  const n = v / 1e8;
  return n >= 10000 ? `${(n / 10000).toFixed(2)} 万亿` : `${Math.round(n).toLocaleString("en-US")} 亿`;
};
const join = (parts: (string | null | false | undefined)[]) => parts.filter(Boolean).join("，");

export const CHAPTER_RULES: Record<FeedSectionId, string> = {
  market: "涨跌面标签按上涨 ÷（上涨 + 下跌）分档（同结论行）；成交额和前一交易日比（两市口径），差 10% 以上才写「放量 / 缩量」。",
  emotion: "昨日涨停今日中位数为正写「接力有溢价」，为负写「接力亏钱」；红盘比例、涨停池周期第几天照实写。",
  relay: "最高板、连板只数、1进2 晋级率、炸板率照实写；晋级率和炸板率比前一交易日变化 5 个百分点以上才标方向。",
  themes: "按涨停只数排第一的题材和它的只数；头部题材占全市场涨停的比例。",
  risk: "关键盘面事件按亏钱 / 分歧 / 赚钱三类计数；昨日涨停今天跌停的只数。",
  background: "主要指数站上 20 / 60 / 250 日线的个数；成交额比 20 日均量高低多少。",
};

type Rule = (r: FeedReadings) => ChapterReadout;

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
    r.brokenRate != null && `炸板率 ${pctOf(r.brokenRate)}${arrow(br)}`,
  ]);
  const stats: ChapterStat[] = [];
  if (r.highest != null) stats.push({ label: "最高板", text: `${r.highest} 板`, change: "highest" });
  if (r.consecCount != null) stats.push({ label: "连板", text: `${r.consecCount} 只` });
  if (r.promotion12 != null) stats.push({ label: "1进2", text: pctOf(r.promotion12), change: "promotion12" });
  if (r.brokenRate != null) stats.push({ label: "炸板率", text: pctOf(r.brokenRate), change: "brokenRate" });
  else if (r.sealRate != null) stats.push({ label: "封板率", text: pctOf(r.sealRate) });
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
  if (r.themeCount != null) stats.push({ label: "题材数", text: String(r.themeCount) });
  return { sentence, short: r.topTheme ? `${r.topTheme}${r.topThemeCount == null ? "" : ` ${r.topThemeCount}`}` : "", stats };
};

const risk: Rule = r => {
  const any = r.eventsLoss != null || r.eventsSplit != null || r.eventsGain != null;
  const total = (r.eventsLoss ?? 0) + (r.eventsSplit ?? 0) + (r.eventsGain ?? 0);
  const sentence = join([
    any && (total === 0 ? "没有关键盘面事件" : `关键事件 ${total} 起：亏钱 ${r.eventsLoss ?? 0} · 分歧 ${r.eventsSplit ?? 0} · 赚钱 ${r.eventsGain ?? 0}`),
    r.yztLimitDown != null && (r.yztLimitDown > 0 ? `昨日涨停今天 ${r.yztLimitDown} 只跌停` : "昨日涨停今天没有跌停"),
    r.limitDown != null && `全市场跌停 ${r.limitDown} 家`,
  ]);
  const stats: ChapterStat[] = [];
  if (r.eventsLoss != null) stats.push({ label: "亏钱事件", text: String(r.eventsLoss), tone: r.eventsLoss > 0 ? "down" : "flat" });
  if (r.eventsSplit != null) stats.push({ label: "分歧", text: String(r.eventsSplit) });
  if (r.yztLimitDown != null) stats.push({ label: "昨涨停跌停", text: `${r.yztLimitDown} 只`, tone: r.yztLimitDown > 0 ? "down" : "flat" });
  if (r.limitDown != null) stats.push({ label: "跌停", text: String(r.limitDown), tone: "down", change: "limitDown" });
  return { sentence, short: any ? `事件 ${total} 起` : r.limitDown == null ? "" : `跌停 ${r.limitDown}`, stats };
};

const background: Rule = r => {
  const n = r.indexTotal;
  const sentence = join([
    n != null && r.aboveMa20 != null && `${n} 条主要指数站上 20 / 60 / 250 日线的有 ${r.aboveMa20} / ${r.aboveMa60 ?? "—"} / ${r.aboveMa250 ?? "—"} 条`,
    r.volVsMa20 != null && `成交额比 20 日均量${r.volVsMa20 >= 0 ? "高" : "低"} ${Math.abs(r.volVsMa20).toFixed(1)}%`,
  ]);
  const stats: ChapterStat[] = [];
  if (r.indexName && r.indexR20 != null) stats.push({ label: `${r.indexName} 20 日`, text: signedPct(r.indexR20, 1), tone: toneOfSign(r.indexR20) });
  if (n != null && r.aboveMa20 != null) stats.push({ label: "站上 20 日线", text: `${r.aboveMa20}/${n}` });
  if (n != null && r.aboveMa250 != null) stats.push({ label: "站上年线", text: `${r.aboveMa250}/${n}` });
  if (r.volVsMa20 != null) stats.push({ label: "量比 20 日均", text: signedPct(r.volVsMa20, 1), tone: toneOfSign(r.volVsMa20) });
  return { sentence, short: r.volVsMa20 == null ? "" : `量 ${signedPct(r.volVsMa20, 0)}`, stats };
};

export const FEED_CHAPTERS: Record<FeedSectionId, Rule> = { market, emotion, relay, themes, risk, background };

export function chapterReadout(section: FeedSectionId, r: FeedReadings): ChapterReadout {
  return FEED_CHAPTERS[section](r);
}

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
    { key: "brokenRate", label: "炸板率", text: r.brokenRate == null ? "—" : pctOf(r.brokenRate), change: c("brokenRate") },
  ];
}

/**
 * 结论区的副句：把「较昨日」里显著的变化挑出来说一句（最多三项），没有显著变化就说没有。
 * 例：「较昨日：涨停 +118，炸板率 −17.0点，1进2 +11.0点。」
 */
export function changeSentence(r: FeedReadings): string {
  const keys: ChangeKey[] = ["limitUp", "limitDown", "brokenRate", "promotion12", "moneyMedian", "highest", "amount"];
  const all = keys.map(k => readingChange(k, r));
  if (all.every(c => c.delta == null)) return "";
  const hit = all.filter(c => c.significant).slice(0, 3);
  return hit.length ? `较昨日：${hit.map(c => `${c.label} ${c.text}`).join("，")}。` : "较昨日各项读数没有显著变化。";
}

/** 结论区光晕的强弱色：强 = 涨色、弱 = 跌色、其余中性（按上涨占比分档，同涨跌面标签） */
export function moodOf(r: FeedReadings): "hot" | "cold" | "neutral" {
  if (r.upShare == null) return "neutral";
  return r.upShare >= 0.55 ? "hot" : r.upShare < 0.45 ? "cold" : "neutral";
}
