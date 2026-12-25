import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { textOf, withRenderer } from "./helpers/render.ts";
import {
  EMPTY_READINGS, changedStats, coreReadings, moodOf, panelChanges, readingChange, type FeedReadings,
} from "../src/verticals/finance/review/readingRules.ts";
import {
  FEED_PANELS, FEED_UNITS, PANEL_META, REVIEW_SECTION_META, defaultOpen, feedIssues, feedUnitsOf, foldSummary, panelVisible, sectionMeta, sectionReadout,
  type FeedUnit,
} from "../src/verticals/finance/review/panelRegistry.ts";

const chapterReadout = sectionReadout;
const FEED_SECTION_ORDER = REVIEW_SECTION_META.map(s => s.id);
import { CLIP_GAP, CLIP_MAIN, CLIP_TIP, clipOutliers, clipSegments } from "../src/verticals/finance/review/outlier.ts";
import { reviewSession, isModeRejected, resolveTense, supportsLive } from "../src/verticals/finance/review/tense.ts";
import { activeChapter, scrollProgress, stepChapter } from "../src/verticals/finance/review/feed/nav.ts";
import { collectReadings } from "../src/verticals/finance/review/feed/readings.ts";
import { overviewOf, partsOf, type GroupResult, type OverviewParts } from "../src/verticals/finance/lib/dailyMarketOverview.ts";
import type { PageResult } from "../src/verticals/finance/lib/backend.ts";

/** 一个普涨放量日：涨停 146（前一日 28）、最高 5 板、1进2 32%（前一日 21%）、炸板率 14%（前一日 31%） */
const hot: FeedReadings = {
  ...EMPTY_READINGS, day: "2026-11-23",
  up: 4658, down: 783, upShare: 4658 / (4658 + 783), breadthLabel: "普涨",
  amount: 1.56397e12, amountCmp: 1.55288e12, amountPrev: 1.2103e12, indexName: "上证指数", indexPct: 0.15,
  limitUp: 146, limitUpPrev: 28, limitDown: 3, limitDownPrev: 58,
  moneyMedian: 3.2, moneyMedianPrev: -1.8, moneyRedRate: 0.71, premiumMedian: 5.86, cycleDay: 7, cycleRising: true, deepLoss: 12, deepLossPrev: 45,
  highest: 5, highestPrev: 4, highestName: "好上好", consecCount: 14, firstCount: 132,
  promotion12: 0.32, promotion12Prev: 0.21, promotion12Base: 25, promotion12Promoted: 8,
  brokenRate: 0.14, brokenRatePrev: 0.31, sealRate: 0.859, brokenCount: 24,
  topTheme: "人形机器人", topThemeCount: 39, themeCount: 98, themeConcentration: 0.27, turnoverTopName: "宁德时代", turnoverTopAmount: 1.2e10,
  eventsLoss: 4, eventsSplit: 3, eventsGain: 3, yztLimitDown: 1,
  volVsMa20: 23.7, aboveMa20: 4, aboveMa60: 4, aboveMa250: 4, indexTotal: 4, indexR20: 2.3,
};

test("章节读数：按固定规则拼一句话和 2–4 个关键读数，缺数的段省略", () => {
  const market = chapterReadout("market", hot);
  assert.equal(market.sentence, "普涨，4658 家上涨、783 家下跌，成交 15,639.7 亿（放量 28.3%），上证指数 +0.15%");
  assert.deepEqual(market.stats.map(s => [s.label, s.text]), [["上涨占比", "85.6%"], ["成交额", "15,639.7 亿"], ["涨停", "146"], ["跌停", "3"]]);
  assert.equal(market.short, "普涨 86%");
  assert.equal(chapterReadout("emotion", hot).sentence, "昨日涨停今日中位 +3.20%，接力有溢价，红盘 71%，涨停池周期第 7 天（走强）");
  assert.equal(chapterReadout("relay", hot).sentence, "最高 5 板（好上好），连板 14 只，1进2 32%（8/25） ↑，炸板率 14.0% ↓");
  assert.equal(chapterReadout("themes", hot).sentence, "人形机器人 39 只涨停居首，头部题材占全市场涨停 27%，成交额 宁德时代 居首");
  assert.equal(chapterReadout("risk", hot).sentence, "炸板 24 只，跌停 3 只，昨日涨停今天跌超 5% 的 12 只，跌停 1 只，挑出 10 条看点");
  assert.equal(chapterReadout("background", hot).sentence, "4 条主要指数站上 20 / 60 / 250 日线的有 4 / 4 / 4 条，沪深两市成交额比 20 日均量高 23.7%");
  // 成交额停在前一天：不给量比，写截到哪天
  const late = { ...hot, amountDate: "2026-11-20", volVsMa20: null };
  assert.match(chapterReadout("background", late).sentence, /沪深两市成交额截到 11-20，当天的还没取到$/);
  assert.equal(chapterReadout("background", late).short, "成交额到 11-20");
  assert.ok(!chapterReadout("background", late).stats.some(s => s.label.includes("量比")));
  assert.ok(foldSummary(FEED_PANELS["background.charts"]!, late).endsWith("沪深两市成交额截到 11-20，当天的还没取到"));
  // 当天有涨停的题材数有了就用它；没有时写明总数含昨日的
  assert.deepEqual(chapterReadout("themes", hot).stats.at(-1), { label: "题材数（含昨日）", text: "98" });
  assert.deepEqual(chapterReadout("themes", { ...hot, themeCountToday: 61 }).stats.at(-1), { label: "有涨停的题材", text: "61 个" });
  for (const id of FEED_SECTION_ORDER) {
    const { stats } = chapterReadout(id, hot);
    assert.ok(stats.length >= 2 && stats.length <= 4, `${id} 给 2–4 个关键读数`);
  }
  // 成交额变化不到 10% 不写放量 / 缩量；接力亏钱；晋级率变化不到 5 个点不标箭头
  const calm = { ...hot, amountPrev: 1.5e12, moneyMedian: -1.2, promotion12Prev: 0.3, brokenRatePrev: 0.16 };
  assert.match(chapterReadout("market", calm).sentence, /成交 15,639\.7 亿，上证指数/);
  assert.match(chapterReadout("emotion", calm).sentence, /中位 -1\.20%，接力亏钱/);
  assert.equal(chapterReadout("relay", calm).sentence, "最高 5 板（好上好），连板 14 只，1进2 32%（8/25），炸板率 14.0%");
  // 全缺：空串、没有读数（界面写「没取到」或骨架，不用 0 顶上）
  for (const id of FEED_SECTION_ORDER) {
    const empty = chapterReadout(id, EMPTY_READINGS);
    assert.equal(empty.sentence, "", id);
    assert.deepEqual(empty.stats, [], id);
  }
  // 只有一部分：有什么写什么
  assert.equal(chapterReadout("relay", { ...EMPTY_READINGS, highest: 3 }).sentence, "最高 3 板");
  assert.equal(chapterReadout("risk", { ...EMPTY_READINGS, eventsLoss: 0, eventsSplit: 0, eventsGain: 0 }).sentence, "没有挑出看点");
});

test("复盘六章数据面板默认可见，仍保留手动折叠后的真实摘要", () => {
  const folded = Object.values(FEED_PANELS).filter(meta => !defaultOpen(meta));
  assert.deepEqual(folded.map(meta => meta.id), []);
  assert.ok(Object.values(FEED_PANELS).every(meta => meta.id.startsWith(`${meta.section}.`)), "键 = 章节.面板");
  assert.equal(foldSummary(FEED_PANELS["relay.firstboard"]!, { ...hot, firstCount: 388 }), "首板明细 · 388 只");
  assert.equal(foldSummary(FEED_PANELS["relay.firstboard"]!, EMPTY_READINGS), "首板明细", "缺数只写标题");
  assert.equal(foldSummary(FEED_PANELS["relay.broken"]!, hot), "炸板池 · 炸板 24 只 · 炸板率 14.0%");
  assert.equal(foldSummary(FEED_PANELS["relay.lianban"]!, hot), "连板股成交明细 · 14 只");
  assert.equal(foldSummary(FEED_PANELS["themes.funds"]!, hot), "行业资金与成交额前 20 · 成交额 宁德时代 120 亿居首");
  assert.equal(foldSummary(FEED_PANELS["background.charts"]!, hot), "指数位置 · 量能 · 两融 · 估值 · 沪深两市成交额比 20 日均量高 23.7%");
  // 优先级只有注册表一份：信息流的块不自己写，取成员面板里最高的那个
  const byId = new Map(PANEL_META.map(p => [p.id, p]));
  for (const unit of FEED_UNITS) {
    assert.ok(!("priority" in unit), `${unit.id} 不另写优先级`);
    const meta = FEED_PANELS[unit.id]!;
    assert.equal(meta.priority, unit.panels.length ? Math.min(...unit.panels.map(id => byId.get(id)!.priority)) : 3, unit.id);
    assert.equal(meta.title, unit.title ?? byId.get(unit.panels[0]!)!.title, `${unit.id} 的标题`);
    // 不写 fold 的块：明细（优先级 3）折叠，其余展开
    if (unit.fold === undefined) assert.equal(defaultOpen(meta), meta.priority < 3, unit.id);
  }
  // 核心面板整行或主列（局部视图除外），页头只有指标带
  assert.deepEqual(Object.values(FEED_PANELS).filter(meta => meta.place === "hero").map(meta => meta.id), ["market.band"]);
  assert.ok(Object.values(FEED_PANELS).filter(meta => meta.priority === 1 && !meta.part).every(meta => meta.place !== "side"));
});

test("信息流版面里没有注册表之外的面板，注册表的每个面板也都排进了信息流", () => {
  assert.deepEqual(feedIssues(), []);
  const ids = new Set(PANEL_META.map(p => p.id));
  const listed = FEED_UNITS.flatMap(u => u.panels);
  assert.deepEqual(listed.filter(id => !ids.has(id)), [], "信息流里的面板都在注册表里");
  assert.deepEqual([...ids].filter(id => !listed.includes(id)), [], "注册表的面板都排进了信息流");
  // 不是面板的块只有两条：数据不全的提示、看今日盘中的链接
  assert.deepEqual(FEED_UNITS.filter(u => u.panels.length === 0).map(u => u.id), ["market.notices", "market.live"]);
  // 每章的块和章节对得上，6 章都有内容
  for (const s of REVIEW_SECTION_META) {
    const units = feedUnitsOf(s.id);
    assert.ok(units.length >= 2, `${s.title} 有面板`);
    assert.ok(units.every(u => u.panels.every(id => PANEL_META.find(p => p.id === id)!.section === s.id)));
    assert.equal(typeof s.readout, "function");
    assert.ok(sectionMeta(s.id).rule.length > 0, `${s.title} 的读数规则有原文`);
  }
  // 自检拦得住：注册表之外的面板、跨章节、漏排、同一面板排两处
  const unit = (patch: Partial<FeedUnit>): FeedUnit => ({ id: "relay.x", panels: ["ladder"], place: "main", chrome: "own", ...patch });
  assert.match(feedIssues([...FEED_UNITS, unit({ panels: ["nope"] })]).join("；"), /nope 不在面板注册表里/);
  assert.match(feedIssues([...FEED_UNITS, unit({ id: "themes.x", part: true })]).join("；"), /ladder 属于 relay 段/);
  assert.match(feedIssues([...FEED_UNITS, unit({})]).join("；"), /ladder 同时排在 relay.ladder 和 relay.x/);
  assert.match(feedIssues(FEED_UNITS.filter(u => u.id !== "relay.seal")).join("；"), /面板 seal 没有排进信息流/);
  assert.match(feedIssues([...FEED_UNITS, unit({ panels: [] })]).join("；"), /没标 aux/);
});

test("只看变化：和前一交易日比达到阈值才算显著；面板和读数只留变化的，核心面板始终保留", () => {
  const limitUp = readingChange("limitUp", hot);
  assert.deepEqual([limitUp.delta, limitUp.significant, limitUp.hotter, limitUp.text], [118, true, true, "+118"]);
  const broken = readingChange("brokenRate", hot);
  assert.deepEqual([broken.significant, broken.hotter, broken.text], [true, true, "−17.0点"], "炸板率变低 = 转热");
  assert.deepEqual([readingChange("limitDown", hot).hotter, readingChange("limitDown", hot).text], [true, "−55"], "跌停变少 = 转热");
  assert.equal(readingChange("amount", hot).text, "+28.3%");
  assert.equal(readingChange("moneyMedian", hot).text, "+5.00点");
  // 正好到阈值算变化；差一点不算；前一日缺数不算
  assert.equal(readingChange("limitUp", { ...hot, limitUp: 36 }).significant, true, "涨停差 8 家");
  assert.equal(readingChange("limitUp", { ...hot, limitUp: 35 }).significant, false, "涨停差 7 家");
  assert.equal(readingChange("promotion12", { ...hot, promotion12: 0.26 }).significant, true, "1进2 差 5 个点");
  assert.equal(readingChange("promotion12", { ...hot, promotion12: 0.25 }).significant, false);
  assert.equal(readingChange("amount", { ...hot, amountCmp: 1.3e12 }).significant, false, "成交额差 7%");
  const missing = readingChange("highest", { ...hot, highestPrev: null });
  assert.deepEqual([missing.delta, missing.significant, missing.text], [null, false, ""]);

  const quiet: FeedReadings = { ...hot, limitUpPrev: 142, limitDownPrev: 4, highestPrev: 5, brokenRatePrev: 0.15, promotion12Prev: 0.3, moneyMedianPrev: 3, amountPrev: 1.5e12, deepLossPrev: 10 };
  const metric = FEED_PANELS["relay.metrics"]!, ladder = FEED_PANELS["relay.ladder"]!, tiers = FEED_PANELS["themes.tiers"]!;
  assert.equal(panelVisible(metric, hot, false), true, "开关关着全部显示");
  assert.equal(panelVisible(metric, hot, true), true, "炸板率显著变化");
  assert.equal(panelVisible(metric, quiet, true), false, "没有显著变化就收起");
  assert.equal(panelVisible(ladder, quiet, true), true, "核心面板始终保留");
  assert.equal(panelVisible(tiers, hot, true), false, "没有关注读数的明细不算变化");
  assert.deepEqual(panelChanges(metric.watch, hot).map(c => c.key), ["brokenRate"]);
  assert.deepEqual(changedStats(chapterReadout("relay", hot).stats, hot).map(s => s.label), ["最高板", "1进2", "炸板率"]);
  assert.deepEqual(changedStats(chapterReadout("relay", quiet).stats, quiet), []);
  assert.deepEqual(coreReadings(hot).map(c => [c.label, c.text, c.change?.significant]),
    [["涨停", "146", true], ["跌停", "3", true], ["最高", "5 板", true], ["炸板率", "14.0%", true]]);
  assert.deepEqual(coreReadings(EMPTY_READINGS).map(c => c.text), ["—", "—", "—", "—"]);
  assert.deepEqual([moodOf(hot), moodOf({ ...hot, upShare: 0.3 }), moodOf({ ...hot, upShare: 0.5 }), moodOf(EMPTY_READINGS)], ["hot", "cold", "neutral", "neutral"]);
});

test("柱图异常值截断：涨停 417 家对平时 30–60 家时截断那一根，其余按自己的刻度；领先不多、样本太少、普遍偏高都不截", () => {
  const extreme = [48, 61, 54, 32, 44, 53, 58, 37, 37, 32, 37, 41, 33, 65, 417];
  const clip = clipOutliers(extreme);
  assert.deepEqual(clip.clipped, [14]);
  assert.equal(clip.restMax, 65);
  assert.equal(clip.bound, 80, "刻度按其余日子的最大值 × 1.15 取 20 的整数倍");
  // 平常的一天：最高柱只是领先，不截；刻度和原来一样
  const normal = [48, 118, 84, 32, 54, 93, 85, 37, 37, 32, 37, 41, 23, 28, 146];
  assert.deepEqual(clipOutliers(normal), { clipped: [], restMax: 146, bound: 180 });
  assert.deepEqual(clipOutliers([17, 10, 0, 15, 1, 0, 0, 5, 33, 60, 67, 40, 68, 58, 3]).clipped, [], "跌停没有异常值");
  assert.deepEqual(clipOutliers([0, 0, 0, 0, 0, 0, 3]).clipped, [], "都很小：不到下限的 2 倍不截");
  assert.deepEqual(clipOutliers([30, 40, 400]).clipped, [], "不到 5 个读数不判定");
  assert.deepEqual(clipOutliers([30, 400, 35, 380, 32, 410, 33, 390]).clipped, [], "一半都很高是分布本身，不截");
  assert.deepEqual(clipOutliers([30, null, 35, 32, undefined, 33, 31, 300]).clipped, [7], "缺值不参与");
  assert.deepEqual(clipOutliers([]), { clipped: [], restMax: 10, bound: 20 });
  // 截断的柱子：主体 + 断口 + 柱头，总高低于刻度上限、高于其余任何一根
  const seg = clipSegments(417, true, clip.bound);
  assert.deepEqual(seg, { main: 80 * CLIP_MAIN, gap: 80 * CLIP_GAP, tip: 80 * CLIP_TIP });
  const drawn = seg.main! + seg.gap! + seg.tip!;
  assert.ok(drawn < clip.bound && drawn > clip.restMax);
  assert.deepEqual(clipSegments(65, false, 80), { main: 65, gap: null, tip: null });
  assert.deepEqual(clipSegments(null, true, 80), { main: null, gap: null, tip: null });
});

test("盘中时态回落：复盘页只有收盘口径，要「盘中」时回落到收盘并标记；快照页照常认 live", () => {
  assert.deepEqual(resolveTense("overview", "live"), { mode: "close", fellBack: true });
  assert.deepEqual(resolveTense("report", "live"), { mode: "close", fellBack: true });
  assert.deepEqual(resolveTense("overview", "close"), { mode: "close", fellBack: false });
  assert.deepEqual(resolveTense("overview", undefined), { mode: "close", fellBack: false });
  assert.deepEqual(resolveTense("snapshot", "live"), { mode: "live", fellBack: false });
  assert.deepEqual(resolveTense("snapshot", undefined), { mode: "live", fellBack: false }, "快照页默认盘中");
  assert.deepEqual([supportsLive("snapshot"), supportsLive("overview"), supportsLive("report")], [true, false, false]);
  assert.equal(isModeRejected('这一页不支持看法 "live"(可选:无)'), true);
  assert.equal(isModeRejected("涨跌停与连板：这一页不支持看法 \"live\"(可选:无)"), true);
  assert.equal(isModeRejected("取数进程超时(180 秒)已终止"), false);
  assert.equal(isModeRejected(null), false);
  const prev = "2026-11-20", today = "2026-11-23";
  const ctx = { session_phase: "trading", last_trading_day: today, previous_trading_day: prev, is_today_trading_day: true, review_date: prev };
  assert.equal(reviewSession(ctx, prev, false, true).pulse, true);
  assert.equal(reviewSession(ctx, prev, false, false).pulse, false, "主动看收盘不混入盘中行情");
  assert.equal(reviewSession(ctx, prev, true, true).pulse, false, "手动选日不跟随最新");
  assert.equal(reviewSession(ctx, today, false, true).warning, true, "上下文异日不可用作实时口径");
  assert.equal(reviewSession({ ...ctx, session_phase: "pre_open" }, prev, false, true).pulse, false);
  assert.equal(reviewSession({ ...ctx, session_phase: "closed", review_date: today }, today, false, true).note, "");
  assert.match(reviewSession({ ...ctx, session_phase: "non_trading_day", review_date: today, is_today_trading_day: false }, today, false, true).note, /休市/);
});

test("章节导航：滚动联动取已过吸顶线的最后一章，J/K 到头不循环", () => {
  const boxes = [{ id: "market", top: -900, height: 800 }, { id: "emotion", top: -100, height: 600 }, { id: "relay", top: 500, height: 900 }];
  const now = activeChapter(boxes, 120);
  assert.deepEqual([now.id, now.index], ["emotion", 1]);
  assert.ok(Math.abs(now.progress - 220 / 600) < 1e-9, "章内阅读进度");
  assert.deepEqual(activeChapter(boxes.map(b => ({ ...b, top: b.top + 2000 })), 120), { id: "market", index: 0, progress: 0 }, "还没滚到第一章");
  assert.deepEqual(activeChapter(boxes, 120, true), { id: "relay", index: 2, progress: 1 }, "滚到底算最后一章");
  assert.deepEqual(activeChapter([], 120), { id: null, index: -1, progress: 0 });
  assert.equal(stepChapter(FEED_SECTION_ORDER, "market", 1), "emotion");
  assert.equal(stepChapter(FEED_SECTION_ORDER, "market", -1), null);
  assert.equal(stepChapter(FEED_SECTION_ORDER, "background", 1), null);
  assert.equal(stepChapter(FEED_SECTION_ORDER, null, 1), "market");
  assert.deepEqual([scrollProgress(0, 4000, 900), scrollProgress(1550, 4000, 900), scrollProgress(9999, 4000, 900), scrollProgress(0, 800, 900)], [0, 0.5, 1, 0]);
});

test("读数归一：同一项读数谁先到用谁（整屏 → 今日情绪 → 情绪历史 → 涨跌停序列），缺的留空", () => {
  const empty = { breadth: null, short: null, trend: null, margin: null, valuation: null, flow: null, turnover: null };
  const none = collectReadings({ day: "2026-11-23", R: empty, breadth: null, history: null, limits: null });
  assert.deepEqual(none, { ...EMPTY_READINGS, day: "2026-11-23" });
  // 整屏和 20 日历史都没回来：今日情绪那几块先给出当日值
  const early = collectReadings({ day: "2026-11-23", R: empty, breadth: null, history: null, limits: null,
    emotion: { date: "2026-11-23", money_effect: { available: true, median: 3.2, positive_rate: 0.71 },
      promotion: { available: true, limit_up_count: 146, prev_limit_up_count: 28, tiers: { "1进2": { base: 25, promoted: 8, rate: 0.32 } } },
      ladder_gap: { available: true, highest: 5 } } as never,
    facts: { date: "2026-11-23", seal_quality: { available: true, broken_rate: 0.17, broken_pool: 14 },
      events: { available: true, loss_events: [{}, {}], split_events: [{}], gain_events: [] } } as never });
  assert.deepEqual([early.limitUp, early.limitUpPrev, early.highest, early.moneyMedian, early.moneyRedRate, early.promotion12, early.promotion12Base, early.brokenRate],
    [146, 28, 5, 3.2, 0.71, 0.32, 25, 0.17]);
  assert.deepEqual([early.eventsLoss, early.eventsSplit, early.eventsGain], [2, 1, 0]);
  // 情绪历史回来以后：当日值和前一日都用历史的（同一口径才好比）
  const history = { series: [
    { date: "2026-11-20", values: { limit_up: 28, broken_rate: 0.31, promotion_1to2: 0.21, money_effect: -1.8, highest_board: 4, deep_loss: 45 } },
    { date: "2026-11-23", values: { limit_up: 146, broken_rate: 0.14, promotion_1to2: 0.32, money_effect: 3.2, highest_board: 5, deep_loss: 12 } },
  ], context: { available: false as const } };
  const later = collectReadings({ day: "2026-11-23", R: empty, breadth: null, history: history as never,
    limits: [{ date: "2026-11-20", up: 28, down: 58 }, { date: "2026-11-23", up: 146, down: 3 }],
    facts: { date: "2026-11-23", seal_quality: { available: true, broken_rate: 0.17 } } as never });
  assert.deepEqual([later.brokenRate, later.brokenRatePrev, later.limitDown, later.limitDownPrev, later.highestPrev, later.deepLoss, later.deepLossPrev],
    [0.14, 0.31, 3, 58, 4, 12, 45]);
  assert.equal(readingChange("limitDown", later).text, "−55");
});

test("首屏三组查询各自上报进度：先回来的先标完成，超时的标超时并让这一轮结束，晚到的结果照常补上", () => {
  const day = "2026-12-01";
  const page = (query: string, ids: string[]) => ({
    query, title: query, intent: "", context: { review_date: day, session_phase: "post_close", live: false },
    blocks: ids.map(id => ({ id, title: id, note: null, status: "ok", envelope: {}, fetched_at: day + "T16:00:00Z" })),
    oldest_fetched_at: null, mixed_ages: false,
  }) as unknown as PageResult;
  // 三组的顺序：涨停、涨跌面、走势（useMarketOverview 用 useQueries 并发取，每次结果变化重算一遍）
  const seen: { blocks: string[]; error: string | null; parts: OverviewParts; done: boolean }[] = [];
  const view = (results: GroupResult[]) => {
    const o = overviewOf(results, day, 40_000);
    seen.push({ blocks: o.page?.blocks.map(block => block.id) ?? [], error: o.error, parts: o.parts, done: o.done });
  };
  const limits = { data: page("review_limits", ["sentiment", "zt_pool"]) };
  view([limits, {}, {}]);
  assert.deepEqual(seen.at(-1)!.parts, { limits: { state: "done" }, breadth: { state: "loading" }, trend: { state: "loading" } });
  assert.equal(seen.at(-1)!.done, false);
  view([limits, { timedOut: true }, { error: new Error("取数进程超时(180 秒)已终止") }]);
  const afterTimeout = seen.at(-1)!;
  assert.equal(afterTimeout.done, true, "超时的组让这一轮结束");
  assert.equal(afterTimeout.parts.breadth.state, "timeout", "涨跌面超过上限没回：标超时，这一轮结束");
  assert.match(afterTimeout.parts.breadth.error!, /还没返回/);
  assert.deepEqual(afterTimeout.parts.trend, { state: "error", error: "取数进程超时(180 秒)已终止" });
  assert.deepEqual(afterTimeout.blocks, ["sentiment", "zt_pool"]);
  assert.match(afterTimeout.error!, /涨跌面：超过/);
  // 晚到的那一组照常补上，超时的说法撤掉
  view([limits, { data: page("review_breadth", ["breadth"]) }, { error: new Error("取数进程超时(180 秒)已终止") }]);
  const late = seen.at(-1)!;
  assert.deepEqual(late.parts.breadth, { state: "done" });
  assert.deepEqual(late.blocks.sort(), ["breadth", "sentiment", "zt_pool"]);
  assert.doesNotMatch(late.error ?? "", /涨跌面/);
  assert.deepEqual(partsOf("done"), { limits: { state: "done" }, breadth: { state: "done" }, trend: { state: "done" } });
});


test("逐章渲染明细，变化筛选只收起注册表允许的内容", () => withRenderer(async r => {
  const { FeedChapter } = await r.load("/src/verticals/finance/review/feed/FeedChapter.tsx");
  for (const [index, id] of FEED_SECTION_ORDER.entries()) {
    const title = sectionMeta(id).title;
    const items = feedUnitsOf(id).filter(meta => meta.place !== "hero").map(meta => ({
      meta, node: createElement("p", null, "明细·" + meta.id),
    }));
    for (const onlyChanges of [false, true]) {
      const text = textOf(r.html(FeedChapter, { index, id, title, items, readings: hot, onlyChanges, pending: false }));
      assert.ok(text.includes(title));
      for (const { meta } of items) {
        assert.equal(text.includes("明细·" + meta.id), panelVisible(meta, hot, onlyChanges), meta.title);
      }
    }
  }
}));

test("首屏读数：最高板那层有几只票、涨停最多的题材是什么状态，都从同一份天梯和题材树来", () => {
  const R = { breadth: null, short: null, trend: null, margin: null, valuation: null, flow: null, turnover: null };
  const data = collectReadings({ day: "2026-11-23", R, breadth: null, history: null, limits: null,
    ladder: { date: "2026-11-23", ladder: { available: true, highest: 5, levels: [{ boards: 5, stocks: [{ name: "甲" }, { name: "乙" }, { name: "丙" }] }] } },
    themes: { tree: { available: true, theme_count_today: 61, tag_count: 98, themes: [{ tag: "固态电池", state: "扩散中", limit_up: 12 }] } } } as never);
  assert.deepEqual([data.highestCount, data.topThemeState, data.themeCountToday, data.themeCount], [3, "扩散中", 61, 98]);
  assert.deepEqual([EMPTY_READINGS.highestCount, EMPTY_READINGS.topThemeState], [null, null]);
});
