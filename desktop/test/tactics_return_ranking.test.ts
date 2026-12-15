import test from "node:test";
import assert from "node:assert/strict";
import { withRenderer, textOf } from "./helpers/render.ts";
import type { ReturnTrade } from "../src/verticals/finance/tactics/returnPath.ts";

const path = "/src/verticals/finance/tactics/ReturnRanking.tsx";
const first: ReturnTrade = {
  code: "000001", name: "样例甲", theme: "储能", event_date: "2026-06-01",
  buy_date: "2026-06-02", buy_price: 10, buy_time: "09:32",
  sell_date: "2026-06-03", sell_price: 11, sell_time: null, exit_reason: "持有到期",
  weight_pct: 20, allocated: 0.2, return_pct: 10, contribution_pp: 2, marks: [0, 10],
};
const second = { ...first, code: "000002", name: "样例乙", weight_pct: 10, allocated: 0.1,
  return_pct: -5, sell_price: 9.5, contribution_pp: -0.5, marks: [0, -5] };
const open = { ...first, event_date: "2026-06-03", buy_date: "2026-06-04", theme: null,
  sell_date: null, sell_price: null, exit_reason: null, weight_pct: 24.63, allocated: 0.25,
  return_pct: -4, contribution_pp: -1, marks: [0, -4] };
const base = { trades: [first, second, open], asOf: "2026-06-05", filterCode: null,
  onCode() {}, onDate() {}, onTheme() {}, topic: null };

test("默认打开逐笔交易，按买入日倒序，分清开仓占比、单笔收益、贡献和期末浮动", async () => {
  await withRenderer(async r => {
    const { ReturnRanking } = await r.load(path);
    const html = r.html(ReturnRanking, base);
    const text = textOf(html);
    assert.match(text, /逐笔交易 个股贡献 题材贡献/);
    assert.match(text, /3 笔 · 合计贡献 \+0\.50 个百分点/);
    assert.match(text, /2026-06-04 09:32 10\.00 2026-06-05 期末持有 24\.63% -4\.00% 浮动 -1\.00/);
    assert.match(text, /2026-06-03 11\.00 持有到期 20\.00% \+10\.00% \+2\.00/);
    assert.ok(text.indexOf("2026-06-04") < text.indexOf("2026-06-02"));
    assert.match(html, /定位曲线至 样例甲 买入日 2026-06-02/);
    assert.match(html, /定位曲线至 样例甲 卖出日 2026-06-03/);
    assert.match(html, /定位曲线至 样例甲 期末日 2026-06-05/);

    const selected = textOf(r.html(ReturnRanking, { ...base, filterCode: "000001" }));
    assert.match(selected, /2 笔 · 合计贡献 \+1\.00 个百分点/);
    assert.match(selected, /持有到期/);
    assert.match(selected, /期末持有/);
    assert.doesNotMatch(selected, /样例乙/);
    const intraday = textOf(r.html(ReturnRanking, { ...base, trades: [
      { ...first, buy_time: "开盘" }, second, { ...first, buy_time: "收盘" },
    ] }));
    assert.ok(intraday.indexOf("收盘") < intraday.indexOf("09:32"));
    assert.ok(intraday.indexOf("09:32") < intraday.indexOf("开盘"));
  });
});

test("按代码或题材归集每笔贡献，保留未归类，点题材后的明细与汇总一致", async () => {
  await withRenderer(async r => {
    const { ReturnRows } = await r.load(path);
    const stock = textOf(r.html(ReturnRows, { ...base, view: "stock" }));
    assert.match(stock, /样例甲 000001 2 1 \/ 0 \/ 1 1 \+2\.00 -1\.00 \+1\.00/);
    assert.match(stock, /样例乙 000002 1 0 \/ 0 \/ 1 0 0\.00 -0\.50 -0\.50/);
    const theme = textOf(r.html(ReturnRows, { ...base, view: "theme", trades: [open, second, first] }));
    assert.match(theme, /储能 2 1 \/ 0 \/ 1 0 \+2\.00 -0\.50 \+1\.50 未归类 1 0 \/ 0 \/ 1 1 0\.00 -1\.00 -1\.00/);
    const drill = textOf(r.html(ReturnRows, { ...base, view: "trades", topic: "储能" }));
    assert.match(drill, /2 笔 · 合计贡献 \+1\.50 个百分点/);
    assert.doesNotMatch(drill, /期末持有/);
  });
});

test("空区间不显示零贡献，大量成交只渲染首屏但汇总覆盖全区间", async () => {
  await withRenderer(async r => {
    const { ReturnRanking } = await r.load(path);
    const empty = textOf(r.html(ReturnRanking, { ...base, trades: [] }));
    assert.match(empty, /区间内没有成交/);
    assert.doesNotMatch(empty, /合计贡献/);
    const trades = Array.from({ length: 101 }, (_, i) => ({ ...first, code: String(i), contribution_pp: 0.0001 }));
    const text = textOf(r.html(ReturnRanking, { ...base, trades }));
    assert.match(text, /101 笔 · 合计贡献 \+0\.01 个百分点 1 \/ 11/);
    assert.equal(text.match(/\+0\.0001/g)?.length, 10);
  });
});
