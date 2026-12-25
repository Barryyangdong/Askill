// 龙虎榜面板：东财没取到、这一天用的交易所公开信息时，面板写明用的交易所、在哪里看、缺什么；东财取到的不出这句。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement, type ComponentType } from "react";
import { textOf, withRenderer, type Renderer } from "./helpers/render.ts";

const F = "/src/verticals/finance";
const DAY = "2026-12-15";
const missing = { buy: null, sell: null, net: null, turnover: null };
const row = { symbol: "600839", name: "四川长虹", board: "SH", pct: null, span: 3, reason: "非S证券连续三个交易日内收盘价格跌幅偏离值累计达到20%的证券",
  amount: 13992448526, seat_complete: false, total: missing, hot: { ...missing, seats: [] }, institution: { ...missing, seats: [] } };

async function render(r: Renderer, data: object) {
  const { ReviewDragon, dragonQuery } = await r.load(`${F}/components/ReviewDragon.tsx`);
  const { MemoryRouter } = await r.load("react-router-dom");
  const client = r.queryClient();
  client.setQueryData(dragonQuery.key(DAY), data);
  return textOf(r.html(() => createElement(MemoryRouter, null, createElement(ReviewDragon as ComponentType<any>, { day: DAY, only: "seats" })), {}, { client }));
}

test("东财没取到用了交易所：写明来源、直接列总榜、席位和买卖额缺；东财的照旧不出这句", async () => {
  await withRenderer(async r => {
    const backup = await render(r, { date: DAY, rows: [row], estimates: [], via: "exchange",
      gaps: [`${DAY} 东财龙虎榜没取到，用的深交所、上交所交易公开信息：只有上榜名单、原因和成交额，席位明细、买卖额和涨跌幅缺`, "交易所公开信息不含北交所"],
      source: "东财没取到，用的深交所、上交所交易公开信息（深交所成交额只公布到 0.01 亿元）",
      fallback_notes: [`${DAY} 龙虎榜：东财没取到：超时，用的深交所、上交所交易公开信息（只有上榜名单、原因和成交额，不含北交所）`] });
    assert.match(backup, /东财龙虎榜没取到，这一天用的是深交所、上交所的交易公开信息/);
    assert.match(backup, /用了候补/, "和别的候补一样在更新时间那里写「用了候补」");
    assert.match(backup, /席位路径 总榜/, "没有席位明细，只留总榜和席位路径");
    assert.match(backup, /四川长虹 600839/, "直接就是总榜，不用再点一下");
    assert.doesNotMatch(backup, /游机合力榜|没有游资/);
    assert.match(backup, /来源 东财没取到，用的深交所、上交所交易公开信息/);
    const normal = await render(r, { date: DAY, rows: [{ ...row, seat_complete: true }], estimates: [], gaps: [], source: "东方财富龙虎榜公开披露" });
    assert.doesNotMatch(normal, /东财龙虎榜没取到|用了候补/);
    assert.match(normal, /来源 东方财富龙虎榜公开披露/);
  });
});
