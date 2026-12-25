// 复盘信息流里往别处去的入口：句尾的 AI 解读、章末的去处、收尾的三格。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { dayLine } from "../src/verticals/finance/review/dayLine.ts";
import { EMPTY_READINGS } from "../src/verticals/finance/review/readingRules.ts";
import { textOf, withRenderer } from "./helpers/render.ts";

test("句尾有 AI 解读入口；没给去处就不画", () => withRenderer(async r => {
  const { DayLine } = await r.load("/src/verticals/finance/review/feed/DayLine.tsx");
  const parts = dayLine({ ...EMPTY_READINGS, breadthLabel: "偏强", topTheme: "人形机器人", topThemeCount: 19, themeConcentration: 0.31, highest: 3, highestName: "广东鸿图" });

  const live = r.html(DayLine, { parts, loading: false, onTheme: () => {}, onReview: () => {} });
  assert.match(live, /<button[^>]*class="day-line-more"[^>]*>.*AI 解读<\/button>/s);
  assert.ok(textOf(live).endsWith("AI 解读"), "入口跟在句子后面");

  assert.doesNotMatch(r.html(DayLine, { parts, loading: false, onTheme: () => {} }), /AI 解读/, "没给去处就不画入口");
}));

test("章末给往深处看的去处；没有去处的章不画", () => withRenderer(async r => {
  const { FeedChapter } = await r.load("/src/verticals/finance/review/feed/FeedChapter.tsx");
  const { FEED_PANELS } = await r.load("/src/verticals/finance/review/panelRegistry.ts");
  const items = [{ meta: FEED_PANELS["emotion.matrix"], node: createElement("p", null, "明细") }];
  const base = { index: 1, id: "emotion", title: "短线情绪", items, readings: EMPTY_READINGS, onlyChanges: false, pending: false };
  const more = { label: "情绪历史", hint: "六项读数的走势，和这一天在历史上的位置", onOpen: () => {} };

  const text = textOf(r.html(FeedChapter, { ...base, more }));
  assert.ok(text.includes("接着看 情绪历史 六项读数的走势，和这一天在历史上的位置"), text.slice(-80));
  assert.doesNotMatch(textOf(r.html(FeedChapter, base)), /接着看/, "没有去处的章不画");
}));

test("信息流收尾列出接着去哪，每一格说清去了能做什么", () => withRenderer(async r => {
  const { FeedNext } = await r.load("/src/verticals/finance/review/feed/FeedNext.tsx");
  const stops = [
    { key: "review", label: "AI 解读", hint: "让 AI 按情绪周期、主线、龙头、资金各讲一段，每个数字都和这一页核对", icon: null, onOpen: () => {} },
    { key: "verify", label: "明日验证", hint: "把明天要验证的判断写下来，到时候程序按收盘读数对账", icon: null, onOpen: () => {} },
    { key: "immersive", label: "沉浸式", hint: "全屏把这一天过一遍，一屏一个场景，点标题放大", icon: null, onOpen: () => {} },
  ];
  const html = r.html(FeedNext, { stops });
  assert.match(html, /<nav[^>]*aria-label="接着看"/);
  assert.equal((html.match(/<button/g) ?? []).length, 3);
  const text = textOf(html);
  for (const stop of stops) assert.ok(text.includes(stop.label) && text.includes(stop.hint), stop.label);
  assert.equal(r.html(FeedNext, { stops: [] }), "", "没有去处时整条不画");
}));
