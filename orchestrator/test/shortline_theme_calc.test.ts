import assert from "node:assert/strict";
import { test } from "node:test";

import type { MarketQuote } from "../src/finance/shortline/market_scan.ts";
import { bandOf, gateRaw, gateRead, healthRead, type GateInputs } from "../src/finance/shortline/open_gate.ts";
import {
  aggregateThemes, divergenceOf, divergentThemes, gradeOf, limitRate, limitStateOf, mainlineOf, marketBreadth, quoteMap, rolesOf, strongestThemes,
  themeDayCount, themeHistory, themeMembers, todays, vwapOf, withGrades, type DayRow, type LadderInfo, type PanelDay,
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
  assert.equal(divergenceOf({ up: 6, down: 3, priced: 10 }), 0.3);
  assert.equal(divergenceOf({ up: 0, down: 0, priced: 0 }), null);
  const stats = [{ code: "a", up: 5, down: 5, priced: 10 }, { code: "b", up: 9, down: 1, priced: 10 }, { code: "c", up: 4, down: 6, priced: 10 }, { code: "z", up: 5, down: 5, priced: 10 }];
  assert.deepEqual(divergentThemes(["a", "b", "c", "缺"], stats, CFG.vane).map((x) => [x.theme.code, x.divergence]), [["a", 0.5], ["c", 0.4]]);
});

const INPUTS: GateInputs = { up_ratio: 50, limit_up: 60, limit_down: 20, above_vwap_ratio: 50, below_open_ratio: 50, prev_limit_up_avg_pct: 0.5, strongest_limit_up: 6, strongest_limit_down: 0, index_pct: 0 };

test("开仓读数：七项线性打分按权重加权成 0–100，五档；多 / 空 / 震荡按分数，命中任一条绝对规则直接是不满足", () => {
  assert.deepEqual(gateRaw(INPUTS), { up_ratio: 50, limit_balance: 75, above_vwap: 50, not_below_open: 50, prev_limit_up_avg: 0.5, mainline: 6, index_pct: 0 });
  const r = gateRead(INPUTS, CFG.gate);
  assert.deepEqual(r.items.map((i) => [i.id, i.score]), [["up_ratio", 50], ["limit_balance", 69.2], ["above_vwap", 50], ["not_below_open", 50], ["prev_limit_up_avg", 50], ["mainline", 50], ["index_pct", 50]]);
  assert.equal(r.score, 52.9, "(20×50 + 15×69.2 + 15×50 + 10×50 + 15×50 + 15×50 + 10×50) ÷ 100");
  assert.deepEqual([r.band, r.band_label, r.verdict, r.coverage, r.reason], [3, "中性", "neutral", 1, null]);
  assert.deepEqual([bandOf(0, CFG.gate).label, bandOf(20, CFG.gate).label, bandOf(59.9, CFG.gate).label, bandOf(60, CFG.gate).label, bandOf(100, CFG.gate).label], ["冰点", "低迷", "中性", "活跃", "高潮"]);

  const hot = gateRead({ ...INPUTS, up_ratio: 90, above_vwap_ratio: 90, below_open_ratio: 5, prev_limit_up_avg_pct: 5, strongest_limit_up: 15, index_pct: 2 }, CFG.gate);
  assert.deepEqual([hot.verdict, hot.verdict_label, hot.band_label], ["long", "多（按规则）", "高潮"]);
  const cold = gateRead({ ...INPUTS, up_ratio: 25, limit_up: 10, limit_down: 25, above_vwap_ratio: 20, below_open_ratio: 80, prev_limit_up_avg_pct: -2, strongest_limit_up: 1, index_pct: -1.2 }, CFG.gate);
  assert.deepEqual([cold.verdict, cold.score !== null && cold.score <= 40], ["short", true]);
  for (const [over, id] of [[{ strongest_limit_down: 2 }, "strongest_limit_down"], [{ limit_down: 30 }, "market_limit_down"], [{ prev_limit_up_avg_pct: -3 }, "prev_limit_up_avg"], [{ up_ratio: 19.9 }, "up_ratio"]] as const) {
    const b = gateRead({ ...INPUTS, up_ratio: 90, ...over }, CFG.gate);
    assert.equal(b.verdict, "blocked", id);
    assert.deepEqual(b.rules.filter((x) => x.hit).map((x) => x.id), [id]);
    assert.ok(b.score !== null, "分数照出，判定是不满足");
  }
  for (const label of [...r.items.map((i) => i.label), ...r.rules.map((x) => x.label), r.verdict_label, hot.verdict_label, cold.verdict_label])
    assert.doesNotMatch(label, /建议|可以买|应该|买入|卖出|加仓|减仓|开仓吧|机会/, `不带劝诱措辞：${label}`);
});

test("开仓读数：取不到的项不参与打分、不当 0；能算的权重不到一半就不出分数也不判定", () => {
  const part = gateRead({ ...INPUTS, index_pct: null, prev_limit_up_avg_pct: null }, CFG.gate);
  assert.deepEqual(part.items.filter((i) => i.score === null).map((i) => [i.id, i.note]), [["prev_limit_up_avg", "没取到，不参与打分"], ["index_pct", "没取到，不参与打分"]]);
  assert.equal(part.coverage, 0.75);
  assert.equal(part.score, 53.8, "只在取到的 75 份权重里平均");
  assert.equal(part.rules.find((x) => x.id === "prev_limit_up_avg")!.hit, null, "取不到的规则是「不知道」，不是没命中");
  const thin = gateRead({ up_ratio: 50, limit_up: null, limit_down: null, above_vwap_ratio: null, below_open_ratio: null, prev_limit_up_avg_pct: null, strongest_limit_up: null, strongest_limit_down: null, index_pct: 0 }, CFG.gate);
  assert.deepEqual([thin.score, thin.band, thin.verdict, thin.verdict_label], [null, null, null, "读数不够，不判定"]);
  assert.match(thin.reason!, /只占 30%/);
  const zero = gateRead({ ...INPUTS, limit_up: 0, limit_down: 0 }, CFG.gate);
  assert.equal(zero.items.find((i) => i.id === "limit_balance")!.score, null, "涨停跌停都是 0 时比值算不出");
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
  const c = mergeConfig(CFG, { gate: { long_min: 70, short_max: "30", bands: [10, 20, 30], extra: 1, items: { up_ratio: { weight: 40 } } }, universe: { concept_name_deny: ["甲", "乙"], concept_max_members: Number.NaN },
    grades: { rules: [{ grade: 3, label: "热", min_limit_up: 2 }] }, 不认识: true });
  assert.deepEqual([c.gate.long_min, c.gate.short_max, c.gate.bands, c.gate.items.up_ratio], [70, 40, [20, 40, 60, 80], { weight: 40, lo: 20, hi: 80 }]);
  assert.deepEqual([c.universe.concept_name_deny, c.universe.concept_max_members], [["甲", "乙"], 500]);
  assert.deepEqual(c.grades.rules, [{ grade: 3, label: "热", min_limit_up: 2, min_highest: 3, min_persist: 3 }], "数组里的对象按第一条默认值补齐");
  assert.ok(!("不认识" in c) && !("extra" in c.gate));
  assert.deepEqual(mergeConfig(CFG, null), CFG);
  assert.deepEqual(mergeConfig(CFG, []), CFG);
});
