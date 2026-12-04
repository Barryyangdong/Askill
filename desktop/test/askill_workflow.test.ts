import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";

test("历史趋势缺口断线，零值有效，未收盘标识和无数据状态可见", async () => {
  await withRenderer(async r => {
    const { HistoryTrends, trendSegments } = await r.load("/src/verticals/finance/shortline/HistoryTrends.tsx");
    const metric = { key: "count", label: "涨停家数", unit: "家", kind: "count" };
    const rows = [
      { date: "2026-11-09", values: { count: 0 }, status: "ok", settled: true },
      { date: "2026-11-10", values: { count: 99 }, status: "missing", settled: null },
      { date: "2026-11-11", values: { count: 10 }, status: "partial", settled: false },
    ];
    const t = trendSegments(rows, metric);
    assert.equal(t.count, 2);
    assert.equal(t.min, 0);
    assert.equal(t.max, 10);
    assert.equal(t.segments.length, 2);
    assert.equal(t.points[1], null);
    const html = r.html(HistoryTrends, { r: { readings: [metric], series: rows } });
    assert.match(textOf(html), /未收盘/);
    assert.match(textOf(html), /2\/3 日/);
    const missing = r.html(HistoryTrends, { r: { readings: [metric], series: [rows[1]] } });
    assert.match(textOf(missing), /没有可画的读数/);
    assert.doesNotMatch(missing, /<polyline/);
  });
});

test("工作场景首屏：盘前、盘中、盘后三组去处；盘中直达我的模式", async () => {
  await withRenderer(async r => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { WorkspaceFocus } = await r.load("/src/verticals/finance/components/WorkspaceFocus.tsx");
    const html = r.html(() => createElement(MemoryRouter, null, createElement(WorkspaceFocus)), {});
    assert.match(textOf(html), /盘前.*盘中.*盘后/);
    assert.match(html, /href="\/watch"/);
    assert.match(html, /href="\/modes"/);
    assert.doesNotMatch(html, /\/candidates/, "条件筛选页删了");
  });
});
