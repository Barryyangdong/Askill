import test from "node:test";
import assert from "node:assert/strict";
import { withRenderer, textOf } from "./helpers/render.ts";
import type { ReturnPoint } from "../src/verticals/finance/tactics/returnPath.ts";

const chart = "/src/verticals/finance/tactics/ReturnChart.tsx";
const props = { index: 0, onPreview: () => {}, onPick: () => {} };
const point = (date: string, ret = 0, drawdown = 0): ReturnPoint => ({
  date, nav: 1 + ret / 100, return_pct: ret, day_pct: ret, drawdown_pct: drawdown,
  cash_pct: 100, buys: 0, sells: 0, holdings: 0,
});

test("收益概览区分区间平均仓位和期末仓位，旧报告缺项与真实零仓位分开显示", async () => {
  await withRenderer(async r => {
    const { ReturnOverview } = await r.load("/src/verticals/finance/tactics/ReturnOverview.tsx");
    const view = (fields: { avg_position_pct?: number | null }, cash = 60) => {
      const nav = {
        available: true, hold_days: 5, trades: [], skipped: 0, closed: 0, return_pct: 0,
        max_drawdown_pct: 0, win_rate: null, avg_return_pct: null, ...fields,
        points: [point("2026-01-05"), { ...point("2026-01-06"), cash_pct: cash }],
      };
      return textOf(r.html(ReturnOverview, { record: { report: { nav } } }));
    };
    assert.match(view({ avg_position_pct: 20 }), /平均仓位 20\.0% 期末仓位 40\.0%/);
    assert.match(view({ avg_position_pct: 0 }, 100), /平均仓位 0\.0% 期末仓位 0\.0%/);
    for (const fields of [{}, { avg_position_pct: null }]) {
      assert.match(view(fields), /平均仓位 — 期末仓位 40\.0%.*这份报告未记录平均仓位/);
    }
  });
});

test("累计曲线按选中交易日联动回撤、买卖与个股成交，跨年坐标带年份", async () => {
  await withRenderer(async r => {
    const { ReturnChart } = await r.load(chart);
    const points = [
      point("2025-12-30"),
      { ...point("2025-12-31", -2.25, -2.25), buys: 2, sells: 1 },
      point("2026-01-05", 3.21),
    ];
    const html = r.html(ReturnChart, { ...props, points, index: 1, focusCodeDates: ["2025-12-31"] });
    assert.match(textOf(html), /回撤 -2.25% 买 2 卖 1 个股成交.*25\/12\/30.*26\/01\/05/);
    assert.match(html, /aria-valuetext="2025-12-31，累计收益 -2.25%，回撤 -2.25%，买入 2，卖出 1"/);
    assert.match(html, /aria-valuenow="2"/);
    assert.match(textOf(html), /-2%.*0%.*\+2%/);
    assert.doesNotMatch(textOf(html), /20日/);
    const last = r.html(ReturnChart, { ...props, points, index: 2 });
    assert.match(last, /累计收益 \+3.21%/);
    assert.doesNotMatch(textOf(last), /个股成交/);
  });
});

test("缺数据不填零，单日持平也可读，长路径允许放大且保持原累计口径", async () => {
  await withRenderer(async r => {
    const { ReturnChart } = await r.load(chart);
    const empty = r.html(ReturnChart, { ...props, points: [] });
    assert.match(textOf(empty), /暂无可绘制的回测路径/);
    assert.doesNotMatch(empty, /%|slider/);
    const flat = r.html(ReturnChart, { ...props, points: [point("2026-01-05")] });
    assert.match(textOf(flat), /回撤 0.00%.*01\/05/);
    assert.doesNotMatch(flat, /NaN|Infinity/);
    const small = r.html(ReturnChart, { ...props, points: [point("2026-01-05", -.0026, -.0026)] });
    assert.match(textOf(small), /回撤 -0\.0026%/);
    assert.doesNotMatch(small, /NaN|Infinity/);
    const points = Array.from({ length: 65 }, (_, i) =>
      point(new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10), i / 100));
    const long = r.html(ReturnChart, { ...props, points, index: 64 });
    assert.match(textOf(long), /全部 60日 20日/);
    assert.match(long, /累计收益 \+0.64%/);
    assert.match(long, /累计收益仍从回测起点计算/);
    assert.doesNotMatch(long, /NaN|Infinity/);
  });
});
