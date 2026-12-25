import assert from "node:assert/strict";
import { test } from "node:test";

import type { MarketQuote } from "../src/finance/shortline/market_scan.ts";
import { bandOf, gateRead, healthRead, scaleScore, type GateReadings } from "../src/finance/shortline/open_gate.ts";
import {
  aggregateThemes, divergenceOf, divergentThemes, gradeOf, limitRate, limitStateOf, mainThemeOf, mainlineOf, marketBreadth, mergeSameBatch, quoteMap, rolesOf, strongestThemes,
  themeDayCount, themeHistory, themeMembers, todays, vwapOf, withGrades, type DayRow, type LadderInfo, type PanelDay, type ThemeStat,
} from "../src/finance/shortline/theme_calc.ts";
import { assembleUniverse, assignParent, conceptExcluded, type RankBoardRow, type Universe } from "../src/finance/shortline/theme_universe.ts";
import { DEFAULT_WATCH_CONFIG as CFG, mergeConfig } from "../src/finance/shortline/watch_config.ts";

const DAY = "2026-10-12";
const YMD = "20261012";
/** 昨收 10 元的票：pct 给几就是涨几个点 */
const q = (symbol: string, pct: number, o: Partial<MarketQuote> = {}): MarketQuote => {
  const price = Math.round(10 * (1 + pct / 100) * 100) / 100;
  return { symbol, name: symbol, price, pct, open: 10, last_close: 10, high: Math.max(price, 10), low: Math.min(price, 10), amount: 1000, limit_up: 11, limit_down: 9,
    float_cap: 10, volume: 10_000_000 / (price * 100), quote_time: `${YMD}100000`, source: "腾讯", ...o };
};
const board = (code: string, name: string, kind: RankBoardRow["kind"], members: number | null = 10): RankBoardRow =>
  ({ code, name, kind, pct: 0, speed_pct: 0, amount_wan: 0, float_cap_yi: 0, total_cap_yi: 0, main_net_wan: 0, main_in_wan: 0, main_out_wan: 0, up: 0, members, leader: null });
const m = (symbol: string, cap = 10) => ({ symbol, name: `名${symbol.slice(-2)}`, price: 10, pct: 0, float_cap_yi: cap, total_cap_yi: cap * 2, amount_wan: 0 });

function universe(): Universe {
  const boards = [board("pt01801001", "甲行业", "industry1"), board("pt01801002", "乙行业", "industry1"), board("pt02GN0001", "热题材", "concept"),
    board("pt02GN0002", "冷题材", "concept"), board("pt02GN0003", "融资融券", "concept"), board("pt02GN0004", "太宽", "concept", 900), board("pt02GN0005", "没取到", "concept")];
  const by = new Map([
    ["pt01801001", ["sz000001", "sz000002", "sz000003", "sz000004", "sz000005"].map((s) => m(s))],
    ["pt01801002", ["sh600001", "sh600002", "sh600003", "sh600004"].map((s) => m(s, 100))],
    ["pt02GN0001", ["sz000001", "sz000002", "sz000003", "sz000004", "sh600001"].map((s) => m(s))],
    ["pt02GN0002", ["sh600001", "sh600002", "sh600003", "sh600004", "sz000005"].map((s) => m(s))],
  ]);
  return assembleUniverse(DAY, "2026-10-12T08:00:00.000Z", boards, by, new Map([["pt02GN0005", "超时"]]), CFG.universe);
}

test("题材名单：属性类和过宽的概念不当题材；二级归到重合只数最多的一级，重合不到三成标跨行业；没取到成分股的记在 failed", () => {
  assert.match(conceptExcluded("融资融券", 100, CFG.universe)!, /属性 \/ 风格类/);
  assert.match(conceptExcluded("人形机器人", 501, CFG.universe)!, /太宽/);
  assert.match(conceptExcluded("新题材", 3, CFG.universe)!, /少于 4/);
  assert.equal(conceptExcluded("人形机器人", 464, CFG.universe), null);
  assert.equal(conceptExcluded("成分数没给", null, CFG.universe), null);
  const l1 = [{ code: "b", set: new Set(["x", "y"]) }, { code: "a", set: new Set(["x", "y", "z"]) }];
  assert.deepEqual(assignParent(["x", "y", "q", "w"], l1), { parent: "a", overlap: 0.5 }, "并列取代码靠前的");
  assert.deepEqual(assignParent(["q"], l1), { parent: null, overlap: null });

  const u = universe();
  assert.deepEqual(u.counts, { level1: 2, level2: 2, industry2: 0, concept: 2, stocks: 9 });
  assert.deepEqual(u.themes.map((t) => [t.code, t.level, t.parent, t.parent_overlap, t.cross]), [
    ["pt01801001", 1, null, null, false], ["pt01801002", 1, null, null, false], ["pt02GN0001", 2, "pt01801001", 0.8, false], ["pt02GN0002", 2, "pt01801002", 0.8, false]]);
  assert.deepEqual(u.excluded.map((e) => e.code), ["pt02GN0003", "pt02GN0004"]);
  assert.deepEqual(u.failed, [{ code: "pt02GN0005", name: "没取到", why: "超时" }]);
  assert.deepEqual(u.stocks.sh600001, ["名01", 100, 200, 10], "一只票先出现在哪个板块就记哪份");
});

test("单只票：涨跌停按报价里的涨跌停价，没给就按板块涨跌幅限制推；分时均价换单位后还不在高低之间就不给", () => {
  assert.deepEqual([limitRate("000001", "甲"), limitRate("000001", "*ST甲"), limitRate("300001", "乙"), limitRate("688001", "丙"), limitRate("830001", "丁")], [0.1, 0.05, 0.2, 0.2, 0.3]);
  assert.equal(limitStateOf(q("sz000001", 10)), "up");
  assert.equal(limitStateOf(q("sz000001", -10)), "down");
  assert.equal(limitStateOf(q("sz000001", 9.9)), null);
  for (const pct of [186, -35]) assert.equal(limitStateOf(q("sh688001", pct, { limit_up: -1, limit_down: -1 })), null, "上市头几天没有涨跌幅限制（源站给 -1）：怎么涨跌都不算涨停、跌停");
  assert.equal(limitStateOf(q("sz300001", 20, { limit_up: null, limit_down: null })), "up", "创业板按 20% 推");
  assert.equal(limitStateOf(q("sz300001", 10, { limit_up: null, limit_down: null })), null);
  assert.equal(limitStateOf({ ...q("sz000001", 10), price: null }), null);
  assert.equal(vwapOf({ amount: 1000, volume: 10_000, high: 10.5, low: 9.5 }), 10, "手");
  assert.equal(vwapOf({ amount: 1000, volume: 1_000_000, high: 10.5, low: 9.5 }), 10, "科创板给的是股");
  assert.equal(vwapOf({ amount: 1000, volume: 123, high: 10.5, low: 9.5 }), null);
  assert.equal(vwapOf({ amount: null, volume: 1, high: 1, low: 1 }), null);
});

test("全市场广度：只算有当日报价的；上涨占比、涨跌停、均价上方、低于开盘、中位数", () => {
  const quotes = [q("sz000001", 10), q("sz000002", 2, { open: 10.5 }), q("sz000003", -10), q("sz000004", 0), q("sz000005", 5, { quote_time: "20261009150000" }), { ...q("sz000006", 1), price: null }];
  assert.equal(todays(quotes, DAY).length, 4);
  const b = marketBreadth(quotes, DAY);
  assert.deepEqual([b.priced, b.up, b.down, b.flat, b.up_ratio, b.limit_up, b.limit_down, b.median_pct], [4, 2, 1, 1, 50, 1, 1, 1]);
  assert.deepEqual([b.open_known, b.below_open, b.below_open_ratio], [4, 2, 50]);
  assert.equal(b.vwap_known, 4);
  assert.equal(b.amount_yuan, 4 * 1000 * 1e4);
  assert.equal(marketBreadth([], DAY).up_ratio, null, "一只都没有不出 0%");
});

test("题材榜：流通市值加权涨跌幅、涨跌停家数、上涨占比、最高连板；没报价的成分股不算；没有流通市值时退成等权", () => {
  const u = universe();
  const quotes = quoteMap([q("sz000001", 10, { float_cap: 30 }), q("sz000002", 10, { float_cap: 10 }), q("sz000003", -10, { float_cap: 10 }), q("sh600001", 2, { float_cap: 50 })], DAY);
  const ladder = new Map<string, LadderInfo>([["000001", { boards: 3, label: "3连板", first_seal: "093500" }], ["000002", { boards: 1, label: "首板", first_seal: "093000" }]]);
  const hot = aggregateThemes(u, quotes, ladder).find((t) => t.code === "pt02GN0001")!;
  assert.deepEqual([hot.members, hot.priced, hot.limit_up, hot.limit_down, hot.up, hot.down, hot.up_ratio, hot.highest], [5, 4, 2, 1, 3, 1, 75, 3]);
  assert.equal(hot.pct, 4, "(30×10 + 10×10 − 10×10 + 50×2) ÷ 100");
  assert.equal(hot.weighting, "float_cap");
  assert.deepEqual([hot.parent_name, hot.level, hot.amount_yuan], ["甲行业", 2, 4 * 1000 * 1e4]);
  const none = aggregateThemes(u, new Map(), null).find((t) => t.code === "pt02GN0001")!;
  assert.deepEqual([none.priced, none.pct, none.up_ratio, none.weighting], [0, null, null, null], "没有报价时涨跌幅是空，不是 0");
  const bare: Universe = { ...u, stocks: {} };
  const eq = aggregateThemes(bare, quoteMap([q("sz000001", 10, { float_cap: null }), q("sz000002", 2, { float_cap: null })], DAY), null).find((t) => t.code === "pt02GN0001")!;
  assert.deepEqual([eq.pct, eq.weighting], [6, "equal"]);
  const noLadder = aggregateThemes(u, quotes, null).find((t) => t.code === "pt02GN0001")!;
  assert.equal(noLadder.highest, 0, "涨停池没取到时最高连板是 0");
});

test("等级：涨停家数达标，并且最高连板或持续天数达标；逐日历史里持续天数连着数，断了归零；今日接着昨日数", () => {
  const g = (zt: number, hi: number, p: number) => gradeOf(zt, hi, p, CFG.grades).grade;
  assert.deepEqual([g(8, 3, 0), g(8, 1, 3), g(8, 2, 2), g(5, 1, 0), g(3, 1, 0), g(1, 1, 0), g(1, 0, 0), g(0, 0, 9)], [5, 5, 4, 3, 3, 2, 2, 1]);
  assert.equal(gradeOf(0, 0, 0, CFG.grades).label, "沉寂");

  const u = universe();
  const row = (zt: boolean, boards = zt ? 1 : 0, pct = zt ? 10 : 0): DayRow => ({ zt, dt: false, boards, pct, first_seal: zt ? "093000" : null });
  const day = (date: string, zts: Record<string, number>): PanelDay => ({ date, rows: new Map(Object.keys(u.stocks).map((s) => [s, row(s in zts, zts[s])])) });
  const days = [day("2026-10-07", { sz000001: 1, sz000002: 1 }), day("2026-10-08", { sz000001: 2, sz000002: 2, sz000003: 1 }), day("2026-10-09", { sz000001: 3 })];
  const h = themeHistory(u, days, CFG.grades).get("pt02GN0001")!;
  assert.deepEqual(h.map((d) => [d.limit_up, d.highest, d.persist, d.grade]), [[2, 1, 1, 2], [3, 2, 2, 3], [1, 3, 0, 2]]);
  assert.deepEqual(themeDayCount(u, ["sz000001", "sz000002", "sh600001"], days[1]!), { limit_up: 2, limit_down: 0, highest: 2, pct: 1.67, up: 2, down: 0, priced: 3 });

  const quotes = quoteMap([q("sz000001", 10), q("sz000002", 10), q("sz000003", 10)], DAY);
  const aggs = aggregateThemes(u, quotes, new Map([["000001", { boards: 4, label: "4连板", first_seal: "093000" }]]));
  const cont = withGrades(aggs, new Map([["pt02GN0001", { ...h[1]!, persist: 2 }]]), CFG.grades).find((s) => s.code === "pt02GN0001")!;
  assert.deepEqual([cont.limit_up, cont.persist, cont.grade, cont.grade_label, cont.prev_grade, cont.grade_change], [3, 3, 3, "活跃", 3, 0]);
  const fresh = withGrades(aggs, null, CFG.grades).find((s) => s.code === "pt02GN0001")!;
  assert.deepEqual([fresh.persist, fresh.prev_grade, fresh.grade_change], [1, null, null], "没有昨日历史时不编一个升降");
  const cold = withGrades(aggs, null, CFG.grades).find((s) => s.code === "pt02GN0002")!;
  assert.deepEqual([cold.limit_up, cold.persist, cold.grade], [0, 0, 1]);
  assert.deepEqual(mainlineOf(withGrades(aggs, null, CFG.grades), CFG.grades).map((s) => s.code), ["pt02GN0001"], "没有到主线档的：取有涨停的前几个");
});

test("地位：龙一 = 连板最高（并列首封早），龙二其次，领涨 = 涨幅第一且不是龙一；事实标签四条；成分股分有地位 / 其他两组", () => {
  const r = rolesOf([
    { code: "a", pct: 10, zt: true, boards: 3, first_seal: "100000", recent: 3, amount: 1 },
    { code: "b", pct: 10, zt: true, boards: 3, first_seal: "093000", recent: 1, amount: 1 },
    { code: "c", pct: 20, zt: true, boards: 1, first_seal: "092500", recent: 0, amount: 1 },
    { code: "d", pct: 3, zt: false, boards: 0, first_seal: null, recent: 3, amount: 1 },
    { code: "e", pct: null, zt: false, boards: 0, first_seal: null, recent: 0, amount: null },
  ], 10);
  assert.deepEqual(r.get("b"), { roles: ["龙一"], facts: ["题材内最高板（3 板）"] });
  assert.deepEqual(r.get("a"), { roles: ["龙二"], facts: ["题材内最高板（3 板）", "近 10 日涨停 3 次，题材内最多"] });
  assert.deepEqual(r.get("c"), { roles: ["领涨"], facts: ["今日首封最早（09:25:00）", "今日涨幅第一"] });
  assert.deepEqual(r.get("d"), { roles: [], facts: ["近 10 日涨停 3 次，题材内最多"] });
  assert.deepEqual(r.get("e"), { roles: [], facts: [] });
  const none = rolesOf([{ code: "x", pct: -1, zt: false, boards: 0, first_seal: null, recent: 0, amount: 1 }], 10);
  assert.deepEqual(none.get("x"), { roles: [], facts: [] }, "一只涨停都没有、还都在跌：没有龙一，也没有领涨");

  const u = universe();
  const quotes = quoteMap([q("sz000001", 10), q("sz000002", 10), q("sz000003", 4), q("sz000004", -2)], DAY);
  const ladder = new Map<string, LadderInfo>([["000001", { boards: 2, label: "2连板", first_seal: "094000" }], ["000002", { boards: 1, label: "首板", first_seal: "093100" }]]);
  const tm = themeMembers(u.themes.find((t) => t.code === "pt02GN0001")!, u, quotes, ladder, new Map([["000004", 2]]), 10);
  assert.deepEqual(tm.ranked.map((x) => [x.code, x.roles.join(), x.boards]), [["000001", "龙一", 2], ["000002", "龙二", 1], ["000004", "", 0]]);
  assert.deepEqual(tm.others.map((x) => [x.code, x.pct]), [["000003", 4], ["600001", null]], "没报价的排最后，涨跌幅是空");
  assert.deepEqual([tm.priced, tm.total], [4, 5]);
  assert.deepEqual([tm.ranked[0]!.float_cap_yuan, tm.ranked[0]!.total_cap_yuan, tm.ranked[0]!.first_seal], [10e8, 22e8, "094000"], "总市值按现价 ÷ 快照价折算");
});

test("最强题材按涨停家数名次 + 涨跌幅名次；分歧题材只在昨日最强里挑，分歧度不到阈值不列", () => {
  const s = (code: string, limit_up: number, pct: number | null, o = {}) => ({ code, level: 2, priced: 10, limit_up, pct, up: 5, down: 5, ...o });
  const top = strongestThemes([s("a", 5, 1), s("b", 3, 6), s("c", 5, 6), s("d", 0, 9), s("e", 9, 9, { priced: 3 }), s("f", 9, 9, { level: 1 }), s("g", 2, null)], 3);
  assert.deepEqual(top.map((x) => [x.theme.code, x.rank_limit_up, x.rank_pct, x.score]), [["c", 1, 1, 2], ["a", 1, 2, 3], ["b", 2, 1, 3]], "没涨停、太小、一级、没涨跌幅的不参加");
  const few = [s("a", 5, 1), s("one", 1, 9), s("two", 2, 3)];
  assert.deepEqual(strongestThemes(few, 3, 2).map((x) => [x.theme.code, x.rank_limit_up, x.rank_pct]), [["a", 1, 2], ["two", 2, 1]], "给人看的：只有一只涨停的不排，涨幅再高也不算最强");
  assert.deepEqual(strongestThemes(few, 3).map((x) => x.theme.code), ["a", "two", "one"], "开仓打分和回测那一份不传 min，照旧");
  assert.deepEqual(strongestThemes([s("one", 1, 9), s("uno", 1, 3)], 3, 2).map((x) => x.theme.code), ["one", "uno"], "刚开盘一个都不到 2 只：照旧全排");
  assert.equal(divergenceOf({ up: 6, down: 3, priced: 10 }), 0.3);
  assert.equal(divergenceOf({ up: 0, down: 0, priced: 0 }), null);
  const stats = [{ code: "a", up: 5, down: 5, priced: 10 }, { code: "b", up: 9, down: 1, priced: 10 }, { code: "c", up: 4, down: 6, priced: 10 }, { code: "z", up: 5, down: 5, priced: 10 }];
  assert.deepEqual(divergentThemes(["a", "b", "c", "缺"], stats, CFG.vane).map((x) => [x.theme.code, x.divergence]), [["a", 0.5], ["c", 0.4]]);
});

const READINGS: GateReadings = { zt_count: 60, zb_rate: 32.5, promote_rate: 30, zt_premium: 0.5, up_ratio: 47.5, dt_count: 16, sh_index_pct: 0.1,
  main_zt_count: 6.5, main_dt_count: 0, leader_dt_count: 0, prev_top_dt: false, sh_ma20_dist: 0 };

test("开仓读数：情绪指数六项线性打分（lo 大于 hi 是越小越好）按权重加权成 0–100，五档；多空日按满足几条判据；开仓打分与风险档；命中任一条绝对规则是 blocked", () => {
  assert.deepEqual([scaleScore(60, 20, 100), scaleScore(32.5, 50, 15), scaleScore(0, 30, 2), scaleScore(99, 30, 2), scaleScore(null, 0, 1), scaleScore(5, 3, 3)], [50, 50, 100, 0, null, null]);
  const r = gateRead(READINGS, CFG.gate);
  assert.deepEqual(r.items.map((i) => [i.id, i.score]), [["zt_count", 50], ["zb_rate", 50], ["promote_rate", 50], ["zt_premium", 50], ["up_ratio", 50], ["dt_count", 50]]);
  assert.deepEqual([r.score, r.band, r.band_label, r.coverage, r.reason], [50, 3, "中性", 1, null]);
  assert.deepEqual([r.day.verdict, r.day.met, r.day.unknown, r.day.total, r.day.criteria.map((c) => [c.id, c.met])], ["long", 4, 0, 5, [["sh_index_pct", true], ["up_ratio", false], ["zt_premium", true], ["zb_rate", true], ["promote_rate", true]]]);
  assert.deepEqual([r.verdict, r.verdict_label, r.blocked, r.blocked_text], ["long", "多头日", false, null]);
  assert.deepEqual(r.open.items.map((i) => [i.id, i.raw, i.score]), [["emotion_index", 50, 50], ["promote_rate", 30, 50], ["zt_premium", 0.5, 50], ["main_zt_count", 6.5, 50], ["sh_ma20_dist", 0, 50]]);
  assert.deepEqual([r.open.score, r.open.risk, r.open.risk_label], [50, "mid", "中"]);
  assert.deepEqual([bandOf(0, CFG.gate).label, bandOf(20, CFG.gate).label, bandOf(59.9, CFG.gate).label, bandOf(60, CFG.gate).label, bandOf(100, CFG.gate).label], ["冰点", "低迷", "中性", "活跃", "高潮"]);

  const hot = gateRead({ ...READINGS, zt_count: 120, zb_rate: 10, promote_rate: 60, zt_premium: 5, up_ratio: 90, dt_count: 1, main_zt_count: 12, sh_ma20_dist: 3 }, CFG.gate);
  assert.deepEqual([hot.score, hot.band_label, hot.verdict, hot.open.score, hot.open.risk], [100, "高潮", "long", 100, "low"]);
  const cold = gateRead({ ...READINGS, zt_count: 15, zb_rate: 60, promote_rate: 5, zt_premium: -4, up_ratio: 15, dt_count: 40, sh_index_pct: -1.2, main_zt_count: 1, sh_ma20_dist: -4 }, CFG.gate);
  assert.deepEqual([cold.score, cold.band_label, cold.verdict, cold.verdict_label, cold.open.risk], [0, "冰点", "short", "空头日", "high"]);
  const mid = gateRead({ ...READINGS, zb_rate: 40, promote_rate: 20 }, CFG.gate);
  assert.deepEqual([mid.day.met, mid.verdict, mid.verdict_label], [2, "neutral", "中性日"]);
  for (const [over, id, text] of [[{ main_dt_count: 2 }, "main_dt_count", "主线题材跌停家数 ≥ 2 家"], [{ leader_dt_count: 3 }, "leader_dt_count", "龙头跌停只数 ≥ 2 只"], [{ prev_top_dt: true }, "prev_top_dt", "昨日最高板今日跌停：是"]] as const) {
    const b = gateRead({ ...READINGS, ...over }, CFG.gate);
    assert.deepEqual([b.verdict, b.verdict_label, b.blocked, b.open.risk, b.blocked_text], ["blocked", "绝对规则触发", true, "high", `绝对规则触发：${text}`], id);
    assert.deepEqual(b.rules.filter((x) => x.hit).map((x) => x.id), [id]);
    assert.deepEqual([b.score, b.day.verdict], [50, "long"], "分数和多空日照出，只是判定换成 blocked");
  }
  assert.deepEqual(r.rules.map((x) => [x.id, x.value, x.threshold, x.hit]), [["main_dt_count", 0, 2, false], ["leader_dt_count", 0, 2, false], ["prev_top_dt", 0, 1, false]], "布尔读数记成 1 / 0");
  assert.match(r.statement, /不构成投资建议/);
  for (const label of [...r.items, ...r.open.items].map((i) => i.label).concat(r.rules.map((x) => x.label), r.day.criteria.map((x) => x.label), [r.verdict_label, cold.verdict_label, mid.verdict_label, "绝对规则触发"]))
    assert.doesNotMatch(label, /建议|可以买|应该|买入|卖出|加仓|减仓|开仓吧|机会/, `不带劝诱措辞：${label}`);
});

test("开仓读数：取不到的项不参与打分、不当 0；能算的权重不到一半就不出分数；缺的判据足以改变结论时不判定", () => {
  const part = gateRead({ ...READINGS, zt_premium: null, dt_count: undefined }, CFG.gate);
  assert.deepEqual(part.items.filter((i) => i.score === null).map((i) => [i.id, i.note]), [["zt_premium", "没取到，不参与打分"], ["dt_count", "没取到，不参与打分"]]);
  assert.deepEqual([part.coverage, part.score], [0.65, 50], "只在取到的 65 份权重里平均");
  assert.deepEqual([part.day.met, part.day.unknown, part.day.verdict, part.verdict, part.verdict_label], [3, 1, null, null, "读数不够，不判定"], "已满足 3 条，缺的那条满足了就是多头日：不判定");
  const unknownRule = gateRead({ ...READINGS, prev_top_dt: null, main_dt_count: null }, CFG.gate);
  assert.deepEqual(unknownRule.rules.map((x) => x.hit), [null, false, null], "取不到的规则是「不知道」，不是没命中");
  assert.equal(unknownRule.blocked, false);
  const thin = gateRead({ zt_count: 60, sh_index_pct: 0 }, CFG.gate);
  assert.deepEqual([thin.score, thin.band, thin.open.score, thin.open.risk, thin.verdict], [null, null, null, null, null]);
  assert.match(thin.reason!, /只占 20%/);
  const empty = gateRead({}, CFG.gate);
  assert.deepEqual([empty.score, empty.coverage, empty.day.unknown, empty.blocked, empty.verdict_label], [null, 0, 5, false, "读数不够，不判定"]);
});

test("持仓健康分：起步分加减各项，封在 0–100；标签只陈述事实；没有报价不出分", () => {
  const theme = { name: "热题材", grade: 5, grade_label: "主线", pct: 3, limit_up: 8, limit_down: 2 };
  const h = healthRead({ pct: 4, price: 10.4, open: 10.5, vwap: 10.2, limit: null, theme }, CFG.health);
  assert.deepEqual(h.parts.map((p) => [p.id, p.delta]), [["base", 50], ["pct", 12], ["vwap", 8], ["open", -5], ["theme_grade", 8], ["theme_limit_down", -10], ["theme_pct", 6]]);
  assert.equal(h.score, 69);
  assert.deepEqual(h.tags, ["站上分时均价", "跌破开盘价", "所属题材今日跌停 2 只", "所属题材今日涨停 8 只"]);
  const bad = healthRead({ pct: -10, price: 9, open: 10, vwap: 9.5, limit: "down", theme: { ...theme, grade: 1, pct: -8, limit_down: 9 } }, CFG.health);
  assert.equal(bad.score, 0, "50 − 20 − 8 − 5 − 20 − 8 − 15 − 10 封在 0");
  assert.ok(bad.tags.includes("此刻在跌停价") && bad.tags.includes("跌破分时均价"));
  assert.deepEqual(healthRead({ pct: null, price: null, open: null, vwap: null, limit: null, theme: null }, CFG.health), { score: null, parts: [], tags: ["没有今日报价"] });
  assert.ok(healthRead({ pct: 0, price: 10, open: 10, vwap: null, limit: null, theme: null }, CFG.health).tags.includes("没有归到题材"));
  for (const t of [...h.tags, ...bad.tags, ...h.parts.map((p) => p.label)]) assert.doesNotMatch(t, /建议|应该|止损|止盈|卖出|买入|减仓|加仓/, t);
});

test("规则配置：只认默认值里有的键和对得上的类型，写错的原样忽略", () => {
  const c = mergeConfig(CFG, { gate: { long_min: 5, short_max: "0", bands: [10, 20, 30], extra: 1, items: { up_ratio: { weight: 40 } }, rules: [{ ind: "main_dt_count", value: 3 }, { ind: "dt_count", op: ">=", value: "多" }] }, universe: { concept_name_deny: ["甲", "乙"], concept_max_members: Number.NaN },
    grades: { rules: [{ grade: 3, label: "热", min_limit_up: 2 }] }, 不认识: true });
  assert.deepEqual([c.gate.long_min, c.gate.short_max, c.gate.bands, c.gate.items.up_ratio], [5, 1, [20, 40, 60, 80], { weight: 40, lo: 20, hi: 75 }]);
  assert.deepEqual(c.gate.rules, [{ ind: "main_dt_count", op: ">=", value: 3 }, { ind: "dt_count", op: ">=", value: 2 }], "绝对规则可以改、可以增减；写错的字段按第一条默认值补");
  assert.deepEqual([c.universe.concept_name_deny, c.universe.concept_max_members], [["甲", "乙"], 500]);
  assert.deepEqual(c.grades.rules, [{ grade: 3, label: "热", min_limit_up: 2, min_highest: 3, min_persist: 3 }], "数组里的对象按第一条默认值补齐");
  assert.ok(!("不认识" in c) && !("extra" in c.gate));
  assert.deepEqual(mergeConfig(CFG, null), CFG);
  assert.deepEqual(mergeConfig(CFG, []), CFG);
});

test("一只票的所属题材：二级题材里等级最高的，并列看涨停家数、再看加权涨幅；没有二级用一级；名单里没有的代码跳过", () => {
  const st = (code: string, level: 1 | 2, grade: number, limit_up: number, pct: number | null) => ({ code, level, grade, limit_up, pct }) as unknown as ThemeStat;
  const by = new Map([st("L1", 1, 5, 9, 3), st("A", 2, 3, 2, 1), st("B", 2, 3, 4, 0), st("C", 2, 3, 4, 2), st("D", 2, 4, 0, null)].map((s) => [s.code, s]));
  const pick = (codes: string[]) => { const r = mainThemeOf(codes, by); return [r.main?.code ?? null, r.others.map((s) => s.code)]; };
  assert.deepEqual(pick(["L1", "A", "B", "C", "D", "没有"]), ["D", ["C", "B", "A", "L1"]], "一级等级再高也排在二级后面");
  assert.deepEqual(pick(["A", "B", "C"]), ["C", ["B", "A"]]);
  assert.deepEqual(pick(["L1"]), ["L1", []]);
  assert.deepEqual(pick([]), [null, []]);
  assert.deepEqual(pick(["没有"]), [null, []]);
  const area = { ...st("AREA", 2, 5, 9, 3), wide: true } as ThemeStat;
  const withArea = new Map([...by, ["AREA", area] as const]);
  assert.equal(mainThemeOf(["AREA", "A"], withArea).main?.code, "A", "按地区、政策圈的大名单等级再高也排最后");
  assert.equal(mainThemeOf(["AREA", "L1"], withArea).main?.code, "AREA", "二级题材里只剩它时还是用它");
});

test("同一批涨停股挂在几个题材下面：按先后并成一个，名字留着；大半不重合的各算各的；一只涨停都没有的不并", () => {
  const up: Record<string, string[]> = { 甲: ["1", "2", "3", "4"], 乙: ["1", "2", "3"], 丙: ["1", "5", "6"], 丁: ["5", "6"], 戊: ["7"], 己: [] };
  const merge = (top: number) => mergeSameBatch(Object.keys(up).map((name) => ({ name })), (t) => up[t.name]!, top).map((x) => [x.theme.name, x.same]);
  assert.deepEqual(merge(5), [["甲", ["乙"]], ["丙", ["丁"]], ["戊", []], ["己", []]]);
  assert.deepEqual(merge(2), [["甲", ["乙"]], ["丙", ["丁"]]], "名额满了，后面同一批的照样并进来");
});
