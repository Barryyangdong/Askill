// 复盘首屏那一句话（review/dayLine.ts）：规则是纯函数，画法用渲染出来的文字断言。
import assert from "node:assert/strict";
import test from "node:test";
import { DAY_LINE_RULES, dayLine, dayLineText, type DayLineInput } from "../src/verticals/finance/review/dayLine.ts";
import { EMPTY_READINGS } from "../src/verticals/finance/review/readingRules.ts";
import { textOf, withRenderer } from "./helpers/render.ts";

const NONE: DayLineInput = {
  breadthLabel: null, upShare: null, indexName: null, indexPct: null, volVsMa20: null,
  topTheme: null, topThemeCount: null, themeConcentration: null, highest: null, highestPrev: null, highestName: null,
  moneyMedian: null, moneyRedRate: null, limitDown: null, yztLimitDown: null,
};
/** 2026-12-24 的真实读数 */
const DAY: DayLineInput = {
  ...NONE,
  breadthLabel: "偏强", upShare: 0.553, indexName: "上证指数", indexPct: 0.14, volVsMa20: -18,
  topTheme: "人形机器人", topThemeCount: 19, themeConcentration: 0.306, topThemeState: "扩散中",
  highest: 3, highestPrev: 5, highestName: "广东鸿图", highestCount: 1,
  moneyMedian: 1.98, moneyRedRate: 0.59, limitDown: 14, yztLimitDown: 3,
};

test("一句话：大盘、主线、最高板、接力、亏钱面按固定顺序连成一行", () => {
  assert.equal(dayLineText(DAY),
    "偏强 上证指数 +0.14%，成交额比 20 日均量低 18.0% · 主线 人形机器人 19 家涨停，占全部涨停 31%，扩散中 · 最高 3 板 广东鸿图（昨 5 板） · 接力有溢价 昨涨停今中位 +1.98%，红盘 59% · 跌停 14 家 昨涨停 3 只跌停");
  assert.deepEqual(dayLine(DAY).map(p => [p.key, p.tone ?? null]), [["market", "up"], ["theme", null], ["height", null], ["relay", "up"], ["loss", "down"]]);
  assert.deepEqual(dayLine(DAY).map(p => p.short ?? null), ["偏强", "人形机器人 19 家", "最高 3 板", null, null], "吸顶条只用前三段的短写法");
  assert.equal(dayLine(DAY).find(p => p.key === "theme")?.theme, "人形机器人", "题材名单独带出来，界面上做成可点");
});

test("一句话：缺数的段整段省略，全缺就是空，不用 0 顶上", () => {
  assert.deepEqual(dayLine(NONE), []);
  assert.deepEqual(dayLine(EMPTY_READINGS), [], "整屏还没取到时不拼出半句话");
  assert.equal(dayLineText({ ...NONE, upShare: 0.25 }), "冰点", "没有标签时按上涨占比现算");
  assert.equal(dayLineText({ ...NONE, indexName: "上证指数", indexPct: -1.2 }), "大盘 上证指数 −1.20%", "涨跌面没取到时不编一个定性词");
  assert.equal(dayLineText({ ...DAY, indexPct: null, volVsMa20: null }).split(" · ")[0], "偏强");
  assert.equal(dayLineText({ ...NONE, limitDown: 0 }), "没有跌停");
  assert.equal(dayLineText({ ...NONE, yztLimitDown: 2 }), "昨涨停 2 只跌停", "全市场跌停没取到时只说取到的那一半");
  assert.equal(dayLineText({ ...NONE, yztLimitDown: 0 }), "昨涨停没有跌停");
  assert.equal(dayLineText({ ...NONE, limitDown: 5, yztLimitDown: 0 }), "跌停 5 家");
  assert.equal(dayLineText({ ...NONE, moneyMedian: Number.NaN, highest: Number.NaN }), "", "不是数的读数按缺数算");
});

test("一句话：量能只在偏离 20 日均量 10% 以上时写", () => {
  const market = (vol: number | null) => dayLine({ ...NONE, breadthLabel: "中性", volVsMa20: vol })[0]!.text;
  assert.deepEqual([9.9, -9.9, null].map(market), ["", "", ""]);
  assert.equal(market(10), "成交额比 20 日均量高 10.0%");
  assert.equal(market(-24.8), "成交额比 20 日均量低 24.8%");
  assert.equal(dayLine({ ...NONE, breadthLabel: "中性" })[0]!.tone, undefined, "中性不着色");
  assert.deepEqual(["普涨", "偏弱", "冰点"].map(label => dayLine({ ...NONE, breadthLabel: label })[0]!.tone), ["up", "down", "down"]);
});

test("一句话：主线和题材页同一条门槛，不到只写涨停最多，太少写题材分散", () => {
  const theme = (count: number, share: number | null, state?: string) =>
    dayLineText({ ...NONE, topTheme: "固态电池", topThemeCount: count, themeConcentration: share, topThemeState: state });
  assert.equal(theme(5, 0.08), "主线 固态电池 5 家涨停，占全部涨停 8%", "够 5 家就算主线，涨停很多的日子占比本来就低");
  assert.equal(theme(3, 0.1), "主线 固态电池 3 家涨停，占全部涨停 10%", "只有 3 家时要占到一成");
  assert.equal(theme(4, 0.09), "涨停最多 固态电池 4 家，占全部涨停 9%", "不到 5 家、也不到一成，不叫主线");
  assert.equal(theme(8, null), "主线 固态电池 8 家涨停", "占比没取到就不写占比");
  assert.equal(theme(4, null), "涨停最多 固态电池 4 家", "占比没取到、又不到 5 家，不叫主线");
  assert.equal(theme(2, 0.05), "题材分散 涨停最多的 固态电池 只有 2 家");
  assert.equal(theme(0, 0), "", "没有涨停的题材不写");
  // 和前一交易日家数不一样时括注
  const trend = (count: number, prev: number | null, state?: string) =>
    dayLineText({ ...NONE, topTheme: "人形机器人", topThemeCount: count, themeConcentration: 0.16, topThemeState: state, topThemePrev: prev });
  assert.equal(trend(19, 5, "扩散中"), "主线 人形机器人 19 家涨停（昨 5 家），占全部涨停 16%，扩散中");
  assert.equal(trend(5, 10, "分歧加大"), "主线 人形机器人 5 家涨停（昨 10 家），占全部涨停 16%，分歧加大", "别的状态照写");
  assert.equal(trend(5, 5, "延续"), "主线 人形机器人 5 家涨停，占全部涨停 16%，延续", "家数一样不括注");
  assert.equal(trend(5, 0, "今日新出现"), "主线 人形机器人 5 家涨停，占全部涨停 16%，今日新出现", "昨天没有的不写「昨 0 家」，状态词已经说了");
  assert.equal(trend(4, 0, "隔 2 天回流"), "主线 人形机器人 4 家涨停，占全部涨停 16%，隔 2 天回流", "断了几天又有的，写隔几天回流");
  assert.equal(trend(5, null, "扩散中"), "主线 人形机器人 5 家涨停，占全部涨停 16%，扩散中", "前一交易日家数没给就不括注");
  assert.equal(theme(6, 0.2, "分歧加大"), "主线 固态电池 6 家涨停，占全部涨停 20%，分歧加大");
  assert.equal(theme(6, 0.2, "维持"), "主线 固态电池 6 家涨停，占全部涨停 20%", "「维持」「无昨日题材数据」这类状态不写");
  assert.equal(theme(6, 0.2, "无昨日题材数据"), "主线 固态电池 6 家涨停，占全部涨停 20%");
});

test("一句话：最高板带上是谁、几只，和前一交易日不一样才括注", () => {
  const height = (patch: Partial<DayLineInput>) => dayLineText({ ...NONE, ...patch });
  assert.equal(height({ highest: 2, highestPrev: 2, highestName: "德豪润达、恒宝股份", highestCount: 7 }), "最高 2 板 德豪润达、恒宝股份 等 7 只", "同一层不止列出的两只时写清一共几只");
  assert.equal(height({ highest: 2, highestName: "德豪润达、恒宝股份", highestCount: 2 }), "最高 2 板 德豪润达、恒宝股份");
  assert.equal(height({ highest: 4, highestPrev: 3, highestName: null, highestCount: 2 }), "最高 4 板 2 只（昨 3 板）", "名字没取到时只写几只");
  assert.equal(height({ highest: 4, highestName: null }), "最高 4 板");
  assert.equal(height({ highest: 1, highestPrev: 3 }), "没有连板 全是首板（昨 3 板）");
  assert.equal(height({ highest: 1, highestPrev: 1 }), "没有连板 全是首板");
});

test("一句话：接力看昨日涨停今天的中位数，正负各有说法", () => {
  const relay = (m: number, red: number | null = null) => dayLine({ ...NONE, moneyMedian: m, moneyRedRate: red })[0]!;
  assert.deepEqual([relay(1.98, 0.59).lead, relay(1.98, 0.59).text, relay(1.98).tone], ["接力有溢价", "昨涨停今中位 +1.98%，红盘 59%", "up"]);
  assert.deepEqual([relay(-2.5).lead, relay(-2.5).text, relay(-2.5).tone], ["接力亏钱", "昨涨停今中位 −2.50%", "down"]);
  assert.deepEqual([relay(0).lead, relay(0).text, relay(0).tone], ["接力持平", "昨涨停今中位 0.00%", undefined]);
});

test("一句话：规则原文写明每一段怎么来的，不含预测和操作建议", () => {
  for (const word of ["涨跌面", "主线", "最高板", "接力", "跌停", "不含 ST", "缺数的段不写", "不是判断"]) assert.ok(DAY_LINE_RULES.includes(word), word);
  for (const part of dayLine(DAY)) assert.doesNotMatch(`${part.lead}${part.text}`, /明天|明日|建议|可以买|可以卖|关注|看好|看空|目标价/);
});

test("一句话的画法：首屏常显，不用点开；题材名可点，规则在说明按钮里", () => withRenderer(async r => {
  const { DayLine, DayLineShort } = await r.load("/src/verticals/finance/review/feed/DayLine.tsx");
  const { FeedHero } = await r.load("/src/verticals/finance/review/feed/FeedHero.tsx");
  const parts = dayLine(DAY);

  const html = r.html(DayLine, { parts, loading: false, onTheme: () => {} });
  const text = textOf(html);
  for (const seen of ["偏强", "上证指数 +0.14%", "主线", "人形机器人", "19 家涨停，占全部涨停 31%，扩散中", "最高 3 板", "广东鸿图（昨 5 板）", "接力有溢价", "红盘 59%", "跌停 14 家", "昨涨停 3 只跌停"]) {
    assert.ok(text.includes(seen), seen);
  }
  assert.match(html, /<button[^>]*title="看「人形机器人」这条线"[^>]*>人形机器人<\/button>/, "题材名是按钮，点了进题材页");
  assert.match(html, /aria-label="这句话的规则"/);
  assert.doesNotMatch(r.html(DayLine, { parts, loading: false }), /看「人形机器人」这条线/, "不给跳转时题材名就是普通文字");

  assert.equal(textOf(r.html(DayLine, { parts: [], loading: true })), "正在取数…");
  assert.equal(textOf(r.html(DayLine, { parts: [], loading: false })), "这一天还没有可以连成一句话的读数");

  assert.equal(textOf(r.html(DayLineShort, { parts })).replace(/\s+/g, " "), "偏强 · 人形机器人 19 家 · 最高 3 板");

  const hero = r.html(FeedHero, { readings: { ...EMPTY_READINGS, ...DAY }, loading: false, meta: "2026-12-24 周四" });
  assert.doesNotMatch(hero, /<details|收盘摘要/, "一句话不再收在折叠里");
  assert.ok(textOf(hero).includes("主线 人形机器人 19 家涨停"));
  assert.ok(textOf(hero).includes("2026-12-24 周四"));
}));
