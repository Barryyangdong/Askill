/**
 * 盘面面板注册表（纯数据，不引组件）：盘面页的每一个面板登记一条。
 * 信息流（shortline/ReviewBoard.tsx 的 6 章）、市场快照的 6 段（review/sections.tsx）和沉浸式看板（immersive/ 的 7 个场景）
 * 都从这里派生，所以「沉浸式不做取舍」是结构保证的：面板只要登记了，就一定落在 1–6 某个场景的某个格子里。
 * 三样东西只在这里有一份：
 *   · 优先级 priority（PANEL_META）：信息流的排布和沉浸式小屏分页都读它；
 *   · 信息流的版面 FEED_UNITS：哪几个面板排成一块、放哪一列、默认折不折（不写 = 按优先级，明细默认折叠）；
 *   · 章节读数 REVIEW_SECTION_META.readout：信息流每章的一句话和沉浸式顶栏每个场景的关键读数是同一条规则。
 * 组件和面板自己的一句话读数在 review/panels.tsx 里按 id 接上。
 */
import { CHAPTER_READOUTS, CHAPTER_RULES, panelChanges, type ChangeKey, type ChapterReadout, type ChapterRule, type FeedReadings, type FeedSectionId } from "./readingRules.ts";

export type ReviewSectionId = FeedSectionId;
/** 沉浸式场景：0 总览（摘要视图，可以重复），1–6 覆盖全部面板 */
export type SceneId = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export type PanelSceneId = Exclude<SceneId, 0>;
/** 1 核心 / 2 重要 / 3 明细 */
export type PanelPriority = 1 | 2 | 3;

/** 场景内 12 列栅格的位置与跨度（列、行都从 1 数） */
export interface PanelGrid { col: number; row: number; colSpan: number; rowSpan: number }

export interface PanelMeta {
  id: string;
  title: string;
  section: ReviewSectionId;
  scene: PanelSceneId;
  grid: PanelGrid;
  priority: PanelPriority;
  /** 信息流里和谁排在同一块（同一个键的相邻面板合成一块渲染） */
  feedBlock: string;
  /** 看板格里不画 36px 面板头（指标带这类自带标签的条） */
  bare?: boolean;
  /** 看板格正文贴边（表格、指标带） */
  flush?: boolean;
  /** 有图表的面板：格子高度里留给图表以外内容的像素，和图表的最小高度 */
  chart?: { reserve: number; min?: number };
}

export const GRID_COLUMNS = 12;

export interface SectionMeta {
  id: ReviewSectionId;
  title: string;
  /** 这一章的读数：一句话 + 导航上的短读数 + 2–4 个关键读数（规则在 readingRules.ts） */
  readout: ChapterRule;
  /** 上面那条规则的原文（章节标题旁 ⓘ 里原样展示） */
  rule: string;
}
const section = (id: ReviewSectionId, title: string): SectionMeta => ({ id, title, readout: CHAPTER_READOUTS[id], rule: CHAPTER_RULES[id] });
export const REVIEW_SECTION_META: SectionMeta[] = [
  section("market", "市场全景"),
  section("emotion", "短线情绪"),
  section("relay", "涨停与接力"),
  section("themes", "题材与资金"),
  section("risk", "风险与验证"),
  section("background", "市场背景"),
];
export const sectionMeta = (id: ReviewSectionId): SectionMeta => REVIEW_SECTION_META.find(s => s.id === id)!;
/** 章节读数的唯一入口：信息流的章节头、吸顶条导航、沉浸式顶栏的场景读数都从这里取 */
export const sectionReadout = (id: ReviewSectionId, r: FeedReadings): ChapterReadout => sectionMeta(id).readout(r);

export interface SceneMeta {
  id: SceneId;
  title: string;
  /** 顶栏导航上的短名 */
  short: string;
  /** 对应信息流的哪一段（总览没有） */
  section: ReviewSectionId | null;
  /** grid-template-rows（按 1920×1080 设计，1440×900 同一套比例） */
  rows: string;
  /** 行数（校验用） */
  rowCount: number;
}

const SIX = "repeat(6, minmax(0, 1fr))";
export const SCENES: SceneMeta[] = [
  { id: 0, title: "总览", short: "总览", section: null, rows: "124px minmax(0, 1.55fr) minmax(0, 1fr)", rowCount: 3 },
  { id: 1, title: "市场全景", short: "市场", section: "market", rows: "auto auto minmax(0, 1fr)", rowCount: 3 },
  { id: 2, title: "短线情绪", short: "情绪", section: "emotion", rows: SIX, rowCount: 6 },
  { id: 3, title: "涨停与接力", short: "接力", section: "relay", rows: SIX, rowCount: 6 },
  { id: 4, title: "题材与资金", short: "题材", section: "themes", rows: SIX, rowCount: 6 },
  { id: 5, title: "风险与验证", short: "风险", section: "risk", rows: SIX, rowCount: 6 },
  { id: 6, title: "市场背景", short: "背景", section: "background", rows: SIX, rowCount: 6 },
];
export const SCENE_COUNT = SCENES.length;

const g = (col: number, row: number, colSpan: number, rowSpan: number): PanelGrid => ({ col, row, colSpan, rowSpan });

/** 顺序 = 信息流里的顺序；同一段内相邻且 feedBlock 相同的面板在信息流里合成一块 */
export const PANEL_META: PanelMeta[] = [
  // 1 市场全景
  { id: "band", title: "收盘指标带", section: "market", scene: 1, grid: g(1, 1, 12, 1), priority: 1, feedBlock: "band", bare: true, flush: true },
  { id: "intraday", title: "上证指数分时", section: "market", scene: 1, grid: g(1, 3, 5, 1), priority: 1, feedBlock: "charts", chart: { reserve: 58, min: 180 } },
  { id: "limits", title: "涨跌停家数", section: "market", scene: 1, grid: g(10, 3, 3, 1), priority: 1, feedBlock: "charts", chart: { reserve: 40, min: 180 } },
  { id: "indices", title: "主要指数", section: "market", scene: 1, grid: g(1, 2, 12, 1), priority: 2, feedBlock: "indices", bare: true, flush: true },
  { id: "breadth", title: "个股涨跌分布", section: "market", scene: 1, grid: g(6, 3, 4, 1), priority: 1, feedBlock: "breadth", chart: { reserve: 208, min: 150 } },
  // 2 短线情绪
  { id: "rhythm", title: "市场情绪节奏", section: "emotion", scene: 2, grid: g(1, 1, 5, 4), priority: 1, feedBlock: "rhythm", chart: { reserve: 64, min: 160 } },
  { id: "cycle", title: "涨停池周期位置", section: "emotion", scene: 2, grid: g(6, 1, 3, 4), priority: 2, feedBlock: "rhythm" },
  { id: "moneyEffect", title: "昨日涨停股表现", section: "emotion", scene: 2, grid: g(1, 5, 4, 2), priority: 1, feedBlock: "today-emotion" },
  { id: "consecPremium", title: "连板溢价", section: "emotion", scene: 2, grid: g(5, 5, 4, 2), priority: 2, feedBlock: "today-emotion" },
  { id: "feedback", title: "昨日强势股分板位反馈", section: "emotion", scene: 2, grid: g(9, 1, 4, 4), priority: 3, feedBlock: "today-emotion" },
  { id: "lossEffect", title: "昨日涨停股亏损分布", section: "emotion", scene: 2, grid: g(9, 5, 4, 2), priority: 2, feedBlock: "today-emotion" },
  // 3 涨停与接力
  { id: "ladder", title: "连板天梯", section: "relay", scene: 3, grid: g(1, 1, 8, 4), priority: 1, feedBlock: "ladder", flush: true },
  { id: "firstboard", title: "首板明细", section: "relay", scene: 3, grid: g(1, 5, 3, 2), priority: 3, feedBlock: "ladder" },
  { id: "boardMetrics", title: "打板指标", section: "relay", scene: 3, grid: g(9, 1, 4, 4), priority: 2, feedBlock: "metrics", chart: { reserve: 330, min: 200 } },
  { id: "lianban", title: "连板股成交明细", section: "relay", scene: 3, grid: g(7, 5, 2, 2), priority: 3, feedBlock: "lianban" },
  { id: "seal", title: "封板质量", section: "relay", scene: 3, grid: g(9, 5, 2, 2), priority: 2, feedBlock: "seal" },
  { id: "boardSystem", title: "不同涨跌幅制度表现", section: "relay", scene: 3, grid: g(11, 5, 2, 2), priority: 3, feedBlock: "seal" },
  { id: "brokenPool", title: "炸板池", section: "relay", scene: 3, grid: g(4, 5, 3, 2), priority: 3, feedBlock: "broken" },
  // 4 题材与资金
  { id: "themeTree", title: "当日题材", section: "themes", scene: 4, grid: g(1, 1, 5, 3), priority: 1, feedBlock: "tree" },
  { id: "tiers", title: "涨停行业分布", section: "themes", scene: 4, grid: g(6, 1, 4, 3), priority: 3, feedBlock: "tiers" },
  { id: "timing", title: "首封时段与行业分布", section: "themes", scene: 4, grid: g(10, 1, 3, 3), priority: 3, feedBlock: "timing" },
  { id: "flow", title: "行业资金流向", section: "themes", scene: 4, grid: g(1, 4, 3, 3), priority: 2, feedBlock: "funds" },
  { id: "turnover", title: "个股成交额前 20", section: "themes", scene: 4, grid: g(4, 4, 3, 3), priority: 3, feedBlock: "funds" },
  { id: "dragonTrend", title: "龙虎榜成交趋势", section: "themes", scene: 4, grid: g(7, 4, 3, 3), priority: 2, feedBlock: "dragon", chart: { reserve: 210, min: 150 } },
  { id: "dragonSeats", title: "龙虎榜席位明细", section: "themes", scene: 4, grid: g(10, 4, 3, 3), priority: 3, feedBlock: "dragon" },
  // 5 风险与验证
  { id: "abnormalNear", title: "严重异动预警", section: "risk", scene: 5, grid: g(6, 1, 4, 3), priority: 1, feedBlock: "alerts" },
  { id: "abnormalDisclosures", title: "严重异动公告", section: "risk", scene: 5, grid: g(6, 4, 4, 3), priority: 2, feedBlock: "alerts" },
  { id: "abnormalMonitor", title: "严重异动监控中", section: "risk", scene: 5, grid: g(10, 1, 3, 3), priority: 2, feedBlock: "alerts" },
  { id: "events", title: "关键盘面事件", section: "risk", scene: 5, grid: g(1, 1, 5, 6), priority: 1, feedBlock: "today-risk" },
  { id: "checks", title: "昨日条件验证", section: "risk", scene: 5, grid: g(10, 4, 3, 3), priority: 2, feedBlock: "today-risk" },
  // 6 市场背景
  { id: "trendTable", title: "主要指数的中长期位置", section: "background", scene: 6, grid: g(1, 1, 8, 3), priority: 1, feedBlock: "charts" },
  { id: "amounts", title: "两市成交额趋势", section: "background", scene: 6, grid: g(1, 4, 8, 3), priority: 2, feedBlock: "charts", chart: { reserve: 40, min: 150 } },
  { id: "margin", title: "两融余额", section: "background", scene: 6, grid: g(9, 3, 4, 3), priority: 2, feedBlock: "charts", chart: { reserve: 130, min: 120 } },
  { id: "valuation", title: "沪深300 估值与国债收益率", section: "background", scene: 6, grid: g(9, 1, 4, 2), priority: 2, feedBlock: "charts" },
  { id: "global", title: "全球指数", section: "background", scene: 6, grid: g(9, 6, 4, 1), priority: 3, feedBlock: "global" },
];

export const panelMeta = (id: string): PanelMeta | undefined => PANEL_META.find(p => p.id === id);
export const panelsOfScene = (scene: SceneId): PanelMeta[] => PANEL_META.filter(p => p.scene === scene);
export const panelsOfSection = (section: ReviewSectionId): PanelMeta[] => PANEL_META.filter(p => p.section === section);

/** 信息流的一块：同一段内相邻且 feedBlock 相同的面板 */
export interface FeedBlockMeta { key: string; panels: string[] }
export function feedBlocksOf(section: ReviewSectionId): FeedBlockMeta[] {
  const blocks: FeedBlockMeta[] = [];
  for (const p of panelsOfSection(section)) {
    const last = blocks.at(-1);
    if (last && last.key === p.feedBlock) last.panels.push(p.id);
    else blocks.push({ key: p.feedBlock, panels: [p.id] });
  }
  return blocks;
}

/** 注册表自检：重复 id、越界、同场景格子重叠、段和场景对不上。返回问题列表（空 = 没问题） */
export function registryIssues(panels: PanelMeta[] = PANEL_META, scenes: SceneMeta[] = SCENES): string[] {
  const issues: string[] = [];
  const seen = new Set<string>();
  for (const p of panels) {
    if (seen.has(p.id)) issues.push(`重复的面板 ${p.id}`);
    seen.add(p.id);
    const scene = scenes.find(s => s.id === p.scene);
    if (!scene || scene.id === 0) { issues.push(`${p.id} 不在 1–6 场景里`); continue; }
    if (scene.section !== p.section) issues.push(`${p.id} 的段 ${p.section} 和场景 ${scene.title} 对不上`);
    const { col, row, colSpan, rowSpan } = p.grid;
    if (col < 1 || colSpan < 1 || col + colSpan - 1 > GRID_COLUMNS) issues.push(`${p.id} 列越界`);
    if (row < 1 || rowSpan < 1 || row + rowSpan - 1 > scene.rowCount) issues.push(`${p.id} 行越界`);
  }
  for (const scene of scenes) {
    const cells = new Map<string, string>();
    for (const p of panels.filter(x => x.scene === scene.id)) {
      for (let c = p.grid.col; c < p.grid.col + p.grid.colSpan; c++) for (let r = p.grid.row; r < p.grid.row + p.grid.rowSpan; r++) {
        const key = `${c}:${r}`;
        const other = cells.get(key);
        if (other && other !== p.id) issues.push(`场景 ${scene.title}：${p.id} 和 ${other} 重叠在 ${key}`);
        cells.set(key, p.id);
      }
    }
  }
  for (const section of new Set(panels.map(p => p.section))) {
    const keys = feedBlocksOf(section).map(b => b.key);
    if (new Set(keys).size !== keys.length) issues.push(`${section} 段里同一个信息流块被别的面板隔开了`);
  }
  return issues;
}

/* ---------- 信息流的版面：注册表里的面板在信息流里怎么排 ---------- */

/**
 * 面板放哪：
 *   hero = 页头（结论区下面，不属于任何章节的栅格）
 *   full = 章节内整行
 *   main = 主列整行；half = 主列里两列并排；side = 窄侧列（小读数面板；窄屏排到主列后面）
 */
export type FeedPlace = "hero" | "full" | "main" | "half" | "side";
/**
 * 外壳：
 *   own   = 信息流给面板画统一的头（标题 / ⓘ / 较昨日 / 折叠），组件自带的标题隐藏
 *   inner = 组件自己画头（一块里有几个面板时用），信息流只管排布和折叠
 *   bare  = 不加任何外壳（指标带、提示条）
 */
export type FeedChrome = "own" | "inner" | "bare";

/** 信息流的一块：一个或几个注册表面板排在一起。优先级不在这里写，取自成员面板 */
export interface FeedUnit {
  /** `${章节}.${键}` */
  id: string;
  /** 这一块画的是注册表里的哪几个面板；提示条、链接这类不是面板的为空（aux） */
  panels: string[];
  /** 只画了某个面板的一部分（该面板的主体在别的块里）：如三所家数是「个股涨跌分布」的下半 */
  part?: boolean;
  /** 不是面板（数据提示、看今日盘中） */
  aux?: boolean;
  /** 标题：单个面板不写 = 用注册表里的标题 */
  title?: string;
  place: FeedPlace;
  chrome: FeedChrome;
  /** 默认折成一行摘要、排在章节末尾。不写 = 按优先级（明细折叠，其余展开） */
  fold?: boolean;
  /** 折叠成一行时写在标题后面的摘要；返回空串就只写标题 */
  summary?: (r: FeedReadings) => string;
  /** 这一块反映哪几项读数（显著变化时标题旁标「较昨日」，「只看变化」时保留） */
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

/** 顺序 = 信息流里的顺序（同一列里谁在前） */
export const FEED_UNITS: FeedUnit[] = [
  /* 市场全景 */
  { id: "market.band", panels: ["band"], title: "指标带", place: "hero", chrome: "bare", keep: true },
  { id: "market.notices", panels: [], aux: true, title: "数据提示", place: "full", chrome: "bare", fold: false, keep: true },
  { id: "market.charts", panels: ["intraday", "limits"], title: "上证分时 · 涨跌停家数", place: "main", chrome: "inner", keep: true, watch: ["limitUp", "limitDown"] },
  { id: "market.indices", panels: ["indices"], place: "side", chrome: "own" },
  { id: "market.breadth", panels: ["breadth"], place: "main", chrome: "own",
    info: "涨跌幅每 1% 一档，涨停、跌停单列。东财盘后归档口径；三所家数按通达信日行情统计（有成交且收盘、昨收有效的 A 股，剔除 B 股、基金和停牌），两种样本各自统计，家数可能不同。" },
  { id: "market.exchanges", panels: ["breadth"], part: true, title: "三所家数与成交额", place: "side", chrome: "own", watch: ["amount"] },
  { id: "market.live", panels: [], aux: true, title: "看今日盘中", place: "full", chrome: "bare", fold: true, keep: true },
  /* 短线情绪 */
  { id: "emotion.rhythm", panels: ["rhythm"], place: "main", chrome: "own", keep: true, lazy: true },
  { id: "emotion.cycle", panels: ["cycle"], place: "side", chrome: "own", lazy: true },
  { id: "emotion.money", panels: ["moneyEffect"], place: "half", chrome: "own", watch: ["moneyMedian"], lazy: true },
  { id: "emotion.premium", panels: ["consecPremium"], title: "昨日连板股溢价", place: "half", chrome: "own", lazy: true },
  { id: "emotion.matrix", panels: ["feedback"], place: "full", chrome: "own", lazy: true,
    summary: r => r.yztLimitDown == null ? "各板位今天落到哪一档" : `各板位今天落到哪一档 · 跌停 ${r.yztLimitDown} 只` },
  { id: "emotion.loss", panels: ["lossEffect"], place: "side", chrome: "own", watch: ["deepLoss"], lazy: true },
  /* 涨停与接力 */
  { id: "relay.ladder", panels: ["ladder"], place: "full", chrome: "inner", keep: true, watch: ["highest", "promotion12"], lazy: true },
  { id: "relay.firstboard", panels: ["firstboard"], place: "full", chrome: "own", lazy: true, summary: r => count(r.firstCount, "只") },
  { id: "relay.metrics", panels: ["boardMetrics"], place: "main", chrome: "own", watch: ["brokenRate"], lazy: true, clamp: 172 },
  { id: "relay.lianban", panels: ["lianban"], place: "full", chrome: "own", lazy: true, summary: r => count(r.consecCount, "只") },
  { id: "relay.seal", panels: ["seal"], place: "side", chrome: "own", watch: ["brokenRate"], lazy: true },
  { id: "relay.system", panels: ["boardSystem"], place: "full", chrome: "inner", lazy: true, summary: () => "10cm / 20cm / 北交所 / ST 分开看" },
  { id: "relay.broken", panels: ["brokenPool"], place: "full", chrome: "own", watch: ["brokenRate"], lazy: true,
    summary: r => [r.brokenCount == null ? "" : `炸板 ${r.brokenCount} 只`, r.brokenRate == null ? "" : `炸板率 ${Math.round(r.brokenRate * 100)}%`].filter(Boolean).join(" · ") },
  /* 题材与资金 */
  { id: "themes.tree", panels: ["themeTree"], place: "main", chrome: "own", keep: true, lazy: true, clamp: 244 },
  { id: "themes.tiers", panels: ["tiers"], place: "full", chrome: "own", lazy: true,
    summary: r => r.limitUp == null ? "按行业分档" : `涨停 ${r.limitUp} 只按行业分档`, info: "行业用东财涨停池自带的行业名；「连续集中」= 今天同一行业 ≥ 3 只涨停且前两个交易日每天也 ≥ 2 只。" },
  { id: "themes.timing", panels: ["timing"], place: "full", chrome: "own", lazy: true,
    summary: r => r.limitUp == null ? "按首封时间分段" : `涨停 ${r.limitUp} 只按首封时间分段` },
  { id: "themes.funds", panels: ["flow", "turnover"], title: "行业资金与成交额前 20", place: "full", chrome: "inner", fold: true, lazy: true,
    summary: r => r.turnoverTopName ? `成交额 ${r.turnoverTopName}${r.turnoverTopAmount == null ? "" : ` ${Math.round(r.turnoverTopAmount / 1e8)} 亿`}居首` : "" },
  { id: "themes.dragon", panels: ["dragonTrend", "dragonSeats"], title: "龙虎榜", place: "full", chrome: "inner", fold: true, lazy: true, summary: () => "成交趋势 · 席位明细" },
  /* 风险与验证 */
  { id: "risk.alerts", panels: ["abnormalNear", "abnormalDisclosures", "abnormalMonitor"], title: "严重异动预警", place: "half", chrome: "own", keep: true, lazy: true, clamp: 248 },
  { id: "risk.events", panels: ["events"], place: "half", chrome: "own", lazy: true, clamp: 248 },
  { id: "risk.check", panels: ["checks"], place: "side", chrome: "own", keep: true, lazy: true },
  /* 市场背景 */
  { id: "background.charts", panels: ["trendTable", "amounts", "margin", "valuation"], title: "指数位置 · 量能 · 两融 · 估值", place: "full", chrome: "inner", fold: true, lazy: true,
    summary: r => r.volVsMa20 == null ? "" : `成交额比 20 日均量${r.volVsMa20 >= 0 ? "高" : "低"} ${Math.abs(r.volVsMa20).toFixed(1)}%` },
  { id: "background.global", panels: ["global"], title: "全球市场快照", place: "full", chrome: "bare", lazy: true },
];

/** 信息流渲染一块要用的全部元数据：FEED_UNITS 的一条 + 从成员面板取来的标题和优先级 */
export interface FeedPanelMeta extends Omit<FeedUnit, "title" | "fold"> {
  section: ReviewSectionId;
  title: string;
  /** 成员面板里最高的优先级（数字最小的）；不是面板的块记 3 */
  priority: PanelPriority;
  /** 默认折成一行摘要、排在章节末尾 */
  fold: boolean;
}

function resolveUnit(unit: FeedUnit): FeedPanelMeta {
  const members = unit.panels.map(id => panelMeta(id)).filter((p): p is PanelMeta => Boolean(p));
  const priority = (members.length ? Math.min(...members.map(p => p.priority)) : 3) as PanelPriority;
  return {
    ...unit,
    section: unit.id.slice(0, unit.id.indexOf(".")) as ReviewSectionId,
    title: unit.title ?? members[0]?.title ?? unit.id,
    priority,
    fold: unit.fold ?? priority === 3,
  };
}

export const FEED_PANELS: Record<string, FeedPanelMeta> = Object.fromEntries(FEED_UNITS.map(u => [u.id, resolveUnit(u)]));
export const feedUnitsOf = (section: ReviewSectionId): FeedPanelMeta[] => Object.values(FEED_PANELS).filter(m => m.section === section);

/** 默认展开吗：明细（优先级 3）和写明 fold 的默认折叠 */
export const defaultOpen = (meta: FeedPanelMeta): boolean => !meta.fold;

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

/** 信息流版面自检：块里的面板都在注册表里、和章节对得上，注册表的每个面板都排进了某一块。返回问题列表（空 = 没问题） */
export function feedIssues(units: FeedUnit[] = FEED_UNITS, panels: PanelMeta[] = PANEL_META): string[] {
  const issues: string[] = [];
  const sections = new Set(REVIEW_SECTION_META.map(s => s.id as string));
  const seen = new Set<string>();
  const owner = new Map<string, string>();
  for (const u of units) {
    if (seen.has(u.id)) issues.push(`重复的信息流块 ${u.id}`);
    seen.add(u.id);
    const sectionId = u.id.slice(0, Math.max(0, u.id.indexOf(".")));
    if (!sections.has(sectionId)) issues.push(`${u.id} 不属于任何章节`);
    if (Boolean(u.aux) !== (u.panels.length === 0)) issues.push(`${u.id} 没有面板却没标 aux（或标了 aux 却带着面板）`);
    for (const id of u.panels) {
      const p = panels.find(x => x.id === id);
      if (!p) { issues.push(`${u.id} 里的 ${id} 不在面板注册表里`); continue; }
      if (p.section !== sectionId) issues.push(`${u.id} 里的 ${id} 属于 ${p.section} 段`);
      if (u.part) continue;
      const other = owner.get(id);
      if (other) issues.push(`${id} 同时排在 ${other} 和 ${u.id}`);
      owner.set(id, u.id);
    }
    if (u.part && !u.panels.every(id => units.some(o => !o.part && o.panels.includes(id)))) issues.push(`${u.id} 是局部视图，但它的面板没有主体块`);
  }
  for (const p of panels) if (!owner.has(p.id)) issues.push(`面板 ${p.id} 没有排进信息流`);
  return issues;
}
