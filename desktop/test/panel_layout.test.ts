import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { textOf, withRenderer } from "./helpers/render.ts";
import { FEED_UNITS, REVIEW_SECTION_META } from "../src/verticals/finance/review/panelRegistry.ts";
import { STATS_PANELS } from "../src/verticals/finance/shortline/statsBoard.ts";
import { THEME_CHAPTERS } from "../src/verticals/finance/shortline/themeBoard.ts";
import { moveTo } from "../src/verticals/finance/shortline/customize/arrange.ts";
import {
  compactFeed, feedRows, fullFeed, marketGroups, readFeed, type FeedLayout,
} from "../src/verticals/finance/shortline/customize/feedLayout.ts";

const kinds = ["market", "stats", "theme"] as const;

test("复盘默认布局沿用正文的阅读顺序；指标带与随行情出现的入口不重复进面板库", () => {
  const { order } = fullFeed("market");
  assert.deepEqual(new Set(order), new Set(FEED_UNITS.filter(u => !u.aux && u.place !== "hero").map(u => u.id)));
  assert.equal(new Set(order).size, order.length);
  assert.deepEqual(marketGroups(order).map(g => g.anchor), REVIEW_SECTION_META.map(c => c.id));
  assert.deepEqual(feedRows("market", order, id => id), [
    ["market.charts", "market.indices"], ["market.breadth", "market.exchanges"],
    ["emotion.rhythm", "emotion.cycle", "emotion.matrix"], ["emotion.money", "emotion.premium", "emotion.loss"],
    ["relay.ladder", "relay.metrics"], ["relay.seal", "relay.system"], ["relay.firstboard", "relay.lianban", "relay.broken"],
    ["themes.tree", "themes.timing"], ["themes.tiers", "themes.news"], ["themes.funds", "themes.dragon"],
    ["risk.alerts", "risk.events", "risk.check"], ["background.charts"], ["background.global"],
  ]);
  assert.deepEqual(fullFeed("stats").order, STATS_PANELS.map(p => p.id));
  assert.deepEqual(fullFeed("theme").order, THEME_CHAPTERS.map(c => c.id));
});

test("偏好缺失、损坏、全部已下线或误用了另一页的布局时恢复整页默认值", () => {
  for (const kind of kinds) {
    const other = fullFeed(kind === "market" ? "theme" : "market");
    for (const raw of [undefined, null, false, "{}", {}, [], { order: "heat" }, { order: [] }, other,
      { order: [null, "__proto__", "constructor", 3, "removed"], overview: false, band: false }]) {
      assert.deepEqual(readFeed(kind, raw), fullFeed(kind));
    }
  }
});

test("部分偏好仍可用时保留第一次出现的位置和隐藏状态，剔除无效、重复及已隐藏面板的宽度", () => {
  const saved = readFeed("market", {
    order: ["risk.events", null, "market.notices", "heat", "market.breadth", "risk.events", "market.band"],
    wide: ["risk.events", "risk.events", "unknown", "market.exchanges"], overview: false, band: false,
  });
  assert.deepEqual(saved, { order: ["risk.events", "market.breadth"], wide: ["risk.events"], overview: false, band: false });
  assert.deepEqual(readFeed("market", saved), saved);
  assert.deepEqual(readFeed("theme", { order: ["members"], wide: "bad" }),
    { order: ["members"], wide: [], overview: true, band: true });
});

test("一键精简保留三个页面各自的核心读数，保存重载后不补回隐藏面板，恢复默认不受影响", () => {
  const orders = {
    market: ["market.breadth", "emotion.rhythm", "emotion.money", "relay.ladder", "themes.tree", "risk.alerts"],
    stats: ["heat", "position", "trends", "seal", "shift"],
    theme: ["trend", "members", "drivers"],
  };
  for (const kind of kinds) {
    const original = fullFeed(kind);
    const preset = compactFeed(kind);
    assert.deepEqual(preset.order, orders[kind]);
    assert.equal(preset.overview, false);
    assert.deepEqual(readFeed(kind, JSON.parse(JSON.stringify(preset))), preset);
    assert.deepEqual(fullFeed(kind), original);
    assert.ok(original.overview && original.band && original.order.length > preset.order.length);
  }
});

test("跨屏置顶、指定中间位置与置底只移动选中项，保留上一版供撤销", () => {
  const order = Object.freeze(fullFeed("market").order);
  const last = order.at(-1)!;
  const pinned = moveTo(order, order.length - 1, 0);
  assert.deepEqual(pinned, [last, ...order.slice(0, -1)]);
  const moved = moveTo(pinned, 0, 9);
  assert.deepEqual(moved, [...order.slice(0, 9), last, ...order.slice(9, -1)]);
  assert.deepEqual(moveTo(moved, 9, moved.length - 1), order);
  assert.deepEqual(moveTo(pinned, -1, 2), pinned);
  assert.equal(pinned[0], last);
});

test("重排后仅相邻且原本可并排的面板同排，独占一行会切开两侧，不打乱视觉顺序", () => {
  const panels = ["emotion.matrix", "emotion.cycle", "emotion.rhythm", "emotion.money", "emotion.loss"];
  assert.deepEqual(feedRows("market", panels, id => id, ["emotion.cycle"]), [
    ["emotion.matrix"], ["emotion.cycle"], ["emotion.rhythm"], ["emotion.money", "emotion.loss"],
  ]);
  const stats = ["diff", "position", "shift", "drift", "trends"];
  assert.deepEqual(feedRows("stats", stats, id => id, ["shift"]), [["diff", "position"], ["shift"], ["drift"], ["trends"]]);
  assert.deepEqual(feedRows("theme", ["members", "news"], id => id), [["members"], ["news"]]);
});

test("市场复盘跨章穿插后，同章相邻面板合并，重复出现的章节在目录和正文中逐一对应", () => withRenderer(async r => {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/shortline-2026-10-09.json", import.meta.url), "utf8"));
  const panels = Object.fromEntries(["emotion", "facts", "themes", "firstboard", "cycle", "ladder"]
    .map(key => [key, { state: "done", result: fixture[key] }]));
  const { ReviewBoard } = await r.load("/src/verticals/finance/shortline/ReviewBoard.tsx");
  const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
  const { MemoryRouter } = await r.load("react-router-dom");
  const render = (panelLayout: FeedLayout) => r.html(() => createElement(MemoryRouter, {}, createElement(AiPageProvider, {},
    createElement(ReviewBoard, { day: fixture.date, date: fixture.date, recentDay: fixture.date, panels,
      panelLayout, onThemes() {}, onVerify() {} }))), {});
  const order = ["emotion.money", "emotion.loss", "relay.ladder", "emotion.matrix", "risk.events", "emotion.premium"];
  const shown = render({ order, overview: false, band: false, wide: [] });
  const anchors = ["emotion", "relay", "emotion-matrix", "risk", "emotion-premium"];
  assert.deepEqual(Array.from(shown.matchAll(/<a[^>]+href="#review-([^"]+)"[^>]+data-nav=/g), m => m[1]), anchors);
  assert.deepEqual(Array.from(shown.matchAll(/<section id="review-([^"]+)"[^>]+aria-labelledby="review-heading-\1"/g), m => m[1]), anchors);
  assert.deepEqual(Array.from(shown.matchAll(/data-panel="([^"]+)"/g), m => m[1]), order);
  assert.match(textOf(shown), /短线情绪 · 2.*短线情绪 · 3/);
  assert.doesNotMatch(shown, /aria-label="收盘指标带"|完整天梯/);
  const restored = render({ order, overview: true, band: true, wide: ["emotion.money"] });
  assert.match(restored, /aria-label="收盘指标带"/);
  assert.match(textOf(restored), /完整天梯/);
  assert.equal(restored.match(/id="review-ladder"/g)?.length, 1);
  const rows = (html: string) => html.match(/class="feed-depth-row"/g)?.length ?? 0;
  assert.equal(rows(restored), rows(shown) + 1, "独占一行将原本同行的两个情绪面板分开");
  const noLadder = render({ order: ["emotion.money"], overview: true, band: true, wide: [] });
  assert.match(textOf(noLadder), /最高连板/);
  assert.match(textOf(noLadder), /连板梯队/);
  assert.doesNotMatch(noLadder, /href="#review-ladder"|id="review-ladder"|完整天梯/);
}));

test("市场复盘还不知道看哪一天时，图表区先占住位置，章节不会先露出来再被顶下去", () => withRenderer(async r => {
  const { ReviewBoard } = await r.load("/src/verticals/finance/shortline/ReviewBoard.tsx");
  const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
  const { MemoryRouter } = await r.load("react-router-dom");
  const panels = Object.fromEntries(["emotion", "facts", "themes", "firstboard", "cycle", "ladder"].map(key => [key, { state: "loading" }]));
  const render = (day: string | null, overview = true) => r.html(() => createElement(MemoryRouter, {}, createElement(AiPageProvider, {},
    createElement(ReviewBoard, { day, recentDay: day, panels, panelLayout: { order: ["emotion.money"], overview, band: true, wide: [] }, onThemes() {}, onVerify() {} }))), {});
  const waiting = render(null);
  assert.ok(waiting.indexOf("mo-hold") > 0 && waiting.indexOf("mo-hold") < waiting.indexOf('id="review-emotion"'), "占位在章节前面");
  assert.doesNotMatch(render("2026-10-09"), /mo-hold/);
  assert.doesNotMatch(render(null, false), /mo-hold/, "自己收起了总览的不占位");
}));
