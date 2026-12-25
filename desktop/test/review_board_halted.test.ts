// 打板指标：前一交易日涨停 / 炸板、当天停牌的票没有涨跌幅，不算进溢价的名单，面板写明几只不计。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement, type ComponentType } from "react";
import { textOf, withRenderer } from "./helpers/render.ts";

const F = "/src/verticals/finance";
const DAY = "2026-12-22";

test("打板指标：当天停牌的写「N 只停牌不计」，不当成样本没取全", async () => {
  await withRenderer(async r => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { ReviewBoardMetrics, dayQuery } = await r.load(`${F}/components/ReviewBoardMetrics.tsx`);
    const ladder = Array.from({ length: 6 }, (_, i) => ({ count: 6 - i, promotion: i ? 30 : null }));
    const metrics = (up: object, broken: object) => ({ highest: 3, up: 31, broken: 12, failure_rate: 27.9, drawdown: -3.1, drawdown_sample: 12, up_premium: up, broken_premium: broken, ladder });
    const render = (up: object, broken: object) => {
      const client = r.queryClient();
      const values = Object.fromEntries(["main", "all"].flatMap(b => ["all", "first", "chain"].map(s => [`${b}:${s}`, metrics(up, broken)])));
      client.setQueryData(dayQuery.key(DAY), { date: DAY, series: [{ date: DAY, values, complete: true }] });
      return textOf(r.html(() => createElement(MemoryRouter, null, createElement(ReviewBoardMetrics as ComponentType<{ day: string }>, { day: DAY })), {}, { client }));
    };

    const halted = render({ value: -0.22, sample: 72, total: 72, suspended: 1 }, { value: -3.2, sample: 31, total: 31, suspended: 0 });
    assert.match(halted, /昨日涨停溢价\s*-0\.22%\s*1 只停牌不计/);
    assert.doesNotMatch(halted, /样本 72 \/ 72/, "停牌的不算缺样本");
    assert.equal(halted.match(/只停牌不计/g)!.length, 1, "没有停牌的那一项不写");

    // 既有停牌、又有没取到涨跌幅的：两句都写
    const both = render({ value: 1.5, sample: 70, total: 72, suspended: 2 }, { value: -3.2, sample: 31, total: 31 });
    assert.match(both, /昨日涨停溢价\s*\+1\.50%\s*样本 70 \/ 72\s*2 只停牌不计/);
  });
});
