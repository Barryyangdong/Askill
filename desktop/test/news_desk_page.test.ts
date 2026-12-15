import assert from "node:assert/strict";
import test from "node:test";
import { createElement, type ComponentType } from "react";
import { textOf, withRenderer, type Renderer } from "./helpers/render.ts";

const item = (over: Record<string, unknown> = {}) => ({
  id: "cls-1", source: "财联社", also: [], time: "2026-12-04 09:41:00", title: "固态电池量产线投产", content: "固态电池量产线投产，首批产品下线。",
  url: "https://www.cls.cn/detail/1", important: false,
  themes: [{ name: "固态电池", via: "正文", limit_up: 3 }],
  stocks: [{ code: "300750", name: "宁德时代", via: "源站", pct: 4.21, limit_up: false, first_seal: null, seal_after_min: null }],
  ...over,
});
const desk = (items: unknown[], over: Record<string, unknown> = {}) => ({
  day: "2026-12-04", today: "2026-12-04", updated_at: "2026-12-04T02:00:00Z", coverage_from: "2026-12-04 06:00:00",
  sources_ok: ["财联社"], failures: [], items, hot_themes: [{ name: "固态电池", limit_up: 3 }], notes: [], ...over,
});
async function routedOf(r: Renderer) {
  const { MemoryRouter } = await r.load("react-router-dom");
  return (C: ComponentType<any>, props: object) => textOf(r.html(() => createElement(MemoryRouter, {}, createElement(C, props)), {}));
}

test("快讯一条：时间、标题、题材标签带涨停家数、点名个股带涨跌和封板间隔、来源和合流来源", async () => {
  await withRenderer(async (r) => {
    const routed = await routedOf(r);
    const { FlashItemRow } = await r.load("/src/verticals/finance/news/FlashItemRow.tsx");
    const text = routed(FlashItemRow, { it: item({ also: ["东方财富"], stocks: [{ code: "300750", name: "宁德时代", via: "源站", pct: 10.0, limit_up: true, first_seal: "09:52:10", seal_after_min: 11 }] }) });
    for (const s of ["09:41", "固态电池量产线投产", "固态电池 3 家涨停", "宁德时代", "+10.00%", "涨停 09:52", "消息后 11 分钟封板", "财联社 · 另有 东方财富", "原文"]) assert.ok(text.includes(s), s);
  });
});

test("快讯栏：筛选、今日涨停题材、新到提示；没有快讯和筛完为空分开说", async () => {
  await withRenderer(async (r) => {
    const routed = await routedOf(r);
    const { NewsFlashView } = await r.load("/src/verticals/finance/news/NewsFlash.tsx");
    const base = { mode: "all", setMode: () => {}, theme: null, setTheme: () => {}, q: "", setQ: () => {}, mine: new Set<string>(), onSeeAll: () => {} };
    const items = [item({ id: "a", time: "2026-12-04 10:05:00", title: "新一条" }), item({ id: "b" })];
    const text = routed(NewsFlashView, { ...base, desk: desk(items), seen: "2026-12-04 10:00:00" });
    for (const s of ["全部", "重要", "和我的票有关", "今日强势题材", "今日涨停题材", "新到 1 条", "新一条"]) assert.ok(text.includes(s), s);
    assert.match(routed(NewsFlashView, { ...base, desk: desk([]), seen: null }), /还没有快讯/);
    assert.match(routed(NewsFlashView, { ...base, mode: "mine", desk: desk(items), seen: null }), /自选和持仓里还没有股票/);
    assert.match(routed(NewsFlashView, { ...base, q: "找不到的词", desk: desk(items), seen: null }), /没有符合筛选的快讯/);
  });
});

test("快讯筛选在本机做：重要 = 源站标重或多源同发；我的票按代码比对；强势题材看题材有没有涨停", async () => {
  await withRenderer(async (r) => {
    const { filterFlash, newerThan, annCategory } = await r.load("/src/verticals/finance/lib/newsDesk/filters.ts");
    const a = item({ id: "a", important: true }), b = item({ id: "b", also: ["东方财富"] }), c = item({ id: "c", themes: [{ name: "机器人", via: "源站", limit_up: 0 }], stocks: [] });
    const ids = (xs: { id: string }[]) => xs.map((x) => x.id);
    assert.deepEqual(ids(filterFlash([a, b, c], { mode: "important" })), ["a", "b"]);
    assert.deepEqual(ids(filterFlash([a, b, c], { mode: "mine", mine: new Set(["300750"]) })), ["a", "b"]);
    assert.deepEqual(ids(filterFlash([a, b, c], { mode: "hot" })), ["a", "b"]);
    assert.deepEqual(ids(filterFlash([a, b, c], { mode: "all", theme: "机器人" })), ["c"]);
    assert.deepEqual(ids(filterFlash([a, b, c], { mode: "all", q: "宁德" })), ["a", "b"]);
    assert.equal(newerThan([a, item({ time: "2026-12-04 11:00:00" })], "2026-12-04 10:00:00"), 1);
    assert.equal(newerThan([a], null), 0);
    assert.equal(annCategory("关于股票交易异常波动的公告"), "风险提示");
    assert.equal(annCategory("关于股票停牌的公告，涉及重大资产重组"), "停复牌");
    assert.equal(annCategory("2026 年三季度报告"), "业绩");
    assert.equal(annCategory("关于控股股东减持股份的预披露公告"), "增减持");
    assert.equal(annCategory("关于选举职工代表监事的公告"), "其他");
  });
});

test("政策与外围：新闻联播、外围快讯从信封里读；事件概率只留三类未结算合约，取不到 / 没取全 / 真没有分开写", async () => {
  await withRenderer(async (r) => {
    const routed = await routedOf(r);
    const { cctvLines, wscnLines, EventsSection } = await r.load("/src/verticals/finance/news/OutsidePanel.tsx");
    const cctv = cctvLines({ evidence: [{ field: "cctv_news_title", value: "国务院常务会议", period: "2026-12-03", note: "url=https://tv.cctv.com/1" }] });
    assert.deepEqual(cctv, { day: "2026-12-03", lines: [{ time: "", title: "国务院常务会议", url: "https://tv.cctv.com/1", important: false }] });
    const w = wscnLines({ evidence: [{ field: "market_news_title", value: "美股收涨", note: "time=2026-12-04 05:00;url=https://wallstreetcn.com/1;importance=2" }] });
    assert.equal(w[0].important, true); assert.equal(w[0].time, "2026-12-04 05:00");

    const ev = (data: unknown, err: string | null = null) => ({ data, err, loading: false, refreshing: false, staleNote: null, refresh: () => {} });
    const items = [
      { topic: "货币政策", title: "12 月议息降息 25 基点", prob: 0.62, settle: "2026-12-17", volume: 1000 },
      { topic: "宏观经济", title: "11 月失业率", prob: 0.99, settle: "2026-12-04", volume: 10 },
      { topic: "政治选举", title: "某选举", prob: 0.5, settle: "2027-01-01", volume: 5 },
    ];
    const text = routed(EventsSection, { today: "2026-12-04", ev: ev({ items, how_to_read: ["**概率**不是预测"], updated: "2026-12-04T08:00", partial: false }) });
    for (const s of ["12 月议息降息 25 基点", "62.0%", "已到结算日的 1 份不列", "其他类 1 份不列", "概率不是预测"]) assert.ok(text.includes(s), s);
    assert.ok(!text.includes("11 月失业率") && !text.includes("某选举"));
    assert.match(routed(EventsSection, { today: "2026-12-04", ev: ev(null, "离线") }), /离线/);
    assert.match(routed(EventsSection, { today: "2026-12-04", ev: ev({ items: [], how_to_read: [], updated: "t", partial: true }) }), /没取全，不能确定没有相关合约/);
    assert.match(routed(EventsSection, { today: "2026-12-04", ev: ev({ items: [], how_to_read: [], updated: "t", partial: false }) }), /目前没有未到结算日的合约/);
  });
});

test("收盘消息复盘：题材、涨停数、首封、最早一条对应消息和提前多久；找不到、在首封之后分开写", async () => {
  await withRenderer(async (r) => {
    const routed = await routedOf(r);
    const { NewsReviewView } = await r.load("/src/verticals/finance/news/NewsReviewPanel.tsx");
    const news = (time: string) => [{ id: "n", time, title: "固态电池量产线投产", source: "财联社", url: "https://x/1", via: "题材" }];
    const review = {
      day: "2026-12-04", window: { from: "2026-12-03 15:00", to: "2026-12-04 15:00" }, coverage_from: "2026-12-03 15:02:00", matched: 2,
      themes: [
        { name: "固态电池", limit_up: 5, first_seal: "09:45:00", members: [], news: news("2026-12-04 08:30:00"), earliest: "2026-12-04 08:30:00", lead_min: 75 },
        { name: "机器人", limit_up: 3, first_seal: "09:31:00", members: [], news: news("2026-12-04 10:00:00"), earliest: "2026-12-04 10:00:00", lead_min: null },
        { name: "军工", limit_up: 2, first_seal: "10:02:00", members: [], news: [], earliest: null, lead_min: null },
      ],
      notes: ["存档从 12-03 15:02 起"],
    };
    const text = routed(NewsReviewView, { r: review });
    for (const s of ["3 个涨停题材里 2 个", "固态电池", "09:45", "08:30", "早 1 小时 15 分", "消息在首板之后", "未找到对应消息", "存档从 12-03 15:02 起", "不代表是它带动的"]) assert.ok(text.includes(s), s);
    assert.match(routed(NewsReviewView, { r: { ...review, themes: [], matched: 0 } }), /没有可配对的涨停题材/);
  });
});

test("收盘消息复盘登记进复盘面板注册表：信息流和沉浸式都有，格子不重叠", async () => {
  await withRenderer(async (r) => {
    const { PANEL_META, FEED_UNITS, registryIssues, feedIssues } = await r.load("/src/verticals/finance/review/panelRegistry.ts");
    const p = PANEL_META.find((x: { id: string }) => x.id === "newsPairing");
    assert.equal(p?.section, "themes"); assert.equal(p?.scene, 4);
    assert.ok(FEED_UNITS.some((u: { panels: string[] }) => u.panels.includes("newsPairing")));
    assert.deepEqual(registryIssues(), []); assert.deepEqual(feedIssues(), []);
  });
});

test("收盘消息复盘的缓存：服务器标了定稿（进了复盘数据仓）就长期有效，当天没定稿的 1 分钟后重取", async (t) => {
  await withRenderer(async (r) => {
    const { newsReviewQuery } = await r.load("/src/verticals/finance/news/NewsReviewPanel.tsx");
    const { backend } = await r.load("/src/verticals/finance/lib/backend.ts");
    let now = Date.parse("2026-12-09T15:40:00+08:00");
    t.mock.method(Date, "now", () => now);
    let final = false;
    const calls = t.mock.method(backend, "newsReview", async (day: string) => ({
      day, window: { from: "", to: "" }, coverage_from: null, themes: [], matched: 0, notes: [], ...(final ? { archive_final: true } : {}),
    }));
    await newsReviewQuery.read("2026-12-09");
    now += 61_000;
    await newsReviewQuery.read("2026-12-09");
    assert.equal(calls.mock.callCount(), 2, "当天没定稿：1 分钟后重取");
    final = true;
    now += 61_000;
    await newsReviewQuery.read("2026-12-09");
    now += 3 * 3_600_000;
    await newsReviewQuery.read("2026-12-09");
    assert.equal(calls.mock.callCount(), 3, "定稿了：几小时后照样用缓存");
  });
});
