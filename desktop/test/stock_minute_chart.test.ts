import assert from "node:assert/strict";
import test from "node:test";

import type { StockMinute } from "../../orchestrator/src/finance/contract/stock.ts";
import type { MinuteChartTokens } from "../src/verticals/finance/components/StockMinuteChart.tsx";
import { withRenderer } from "./helpers/render.ts";

// .tsx 经 vite 加载；纯函数直接调，组件用 SSR 渲染看空数据时什么都不出
const mod = await withRenderer(async (r) => {
  const m = await r.load("/src/verticals/finance/components/StockMinuteChart.tsx");
  const empty = r.html(m.StockMinuteChart, { data: { symbol: "600519", date: null, prev_close: null, points: [], source: "", gaps: [], fetched_at: null } });
  return { ...m, empty };
});
const { minuteOption, sessionMinutes } = mod as { minuteOption: (d: StockMinute, t: MinuteChartTokens) => Obj | null; sessionMinutes: () => string[] };

type Obj = Record<string, any>;
const T: MinuteChartTokens = {
  text1: "T1", text2: "T2", text3: "T3", text4: "T4", line: "L", lineStrong: "LS", grid: "G",
  bg2: "BG", up: "RED", down: "GREEN", warn: "AMBER", accent: "AC", flat: "F",
};

const minute = (points: StockMinute["points"], prev_close: number | null = 10): StockMinute => ({
  symbol: "600519", date: "2026-12-04", prev_close, points, source: "测试", gaps: [], fetched_at: null,
});

test("交易时段刻度：241 个，09:30 起 15:00 止，午休跳过", () => {
  const s = sessionMinutes();
  assert.equal(s.length, 241);
  assert.equal(s[0], "09:30");
  assert.equal(s.at(-1), "15:00");
  assert.equal(s[120], "11:30");
  assert.equal(s[121], "13:01");
  for (const t of ["11:31", "12:00", "12:59"]) assert.equal(s.includes(t), false, t);
  assert.equal(new Set(s).size, 241);
});

test("分时点按时间落位，缺的分钟留空，虚线是昨收", () => {
  const o = minuteOption(minute([
    { time: "09:30", price: 10.1, avg: 10.05, main_net: 5e6 },
    { time: "10:00", price: 10.3, avg: 10.2, main_net: -2e7 },
    { time: "14:59", price: 9.8, avg: 10.0, main_net: null },
  ]), T) as Obj;
  const s = sessionMinutes();
  const [price, avg, net] = o.series;
  assert.equal(price.data.length, 241);
  assert.equal(price.data[0], 10.1);
  assert.equal(price.data[s.indexOf("10:00")], 10.3);
  assert.equal(price.data[s.indexOf("14:59")], 9.8);
  assert.equal(price.data[1], null, "没有的分钟不补");
  assert.equal(price.data[s.indexOf("15:00")], null, "盘中没到的时间留空");
  assert.equal(avg.data[s.indexOf("10:00")], 10.2);
  assert.equal(price.markLine.data[0].yAxis, 10);
  // 价格轴以昨收为中线对称，右侧涨跌幅轴跟着
  const [py, pct] = o.yAxis;
  assert.ok(Math.abs((py.min + py.max) / 2 - 10) < 1e-9);
  assert.ok(Math.abs(pct.min + pct.max) < 1e-9);
  // 主力净流入：正红负绿，没取到的是空
  assert.equal(net.type, "bar");
  assert.equal(net.data[0].itemStyle.color, "RED");
  assert.equal(net.data[s.indexOf("10:00")].itemStyle.color, "GREEN");
  assert.equal(net.data[s.indexOf("14:59")], "-");
  const html = o.tooltip.formatter([{ dataIndex: s.indexOf("10:00") }]) as string;
  for (const w of ["10:00", "价", "均价", "涨跌幅", "+3.00%", "主力净流入", "-2,000万"]) assert.ok(html.includes(w), w);
  assert.equal(o.tooltip.formatter([{ dataIndex: 5 }]), "");
});

test("没有分时点不出图；没有昨收就不画中线和涨跌幅轴；没有资金就不画下半", () => {
  assert.equal(minuteOption(minute([]), T), null);
  assert.equal(mod.empty, "", "空分时不渲染任何东西，空状态由调用方写");
  const o = minuteOption(minute([{ time: "13:00", price: 10, avg: null, main_net: null }], null), T) as Obj;
  assert.equal(o.series.length, 2);
  assert.equal(o.series[0].markLine, undefined);
  assert.equal(o.yAxis.length, 1);
  assert.equal(o.grid.length, 1);
  assert.equal(o.series[0].data[sessionMinutes().indexOf("11:30")], 10, "13:00 并到 11:30");
});

test("纵轴半幅取整到常用涨跌幅档：涨停票是 ±12%，左右刻度和网格对齐", () => {
  const o = minuteOption(minute([
    { time: "09:30", price: 10.2, avg: 10.1, main_net: null },
    { time: "10:00", price: 11, avg: 10.6, main_net: null },
  ]), T) as Obj;
  const [py, pct] = o.yAxis;
  assert.ok(Math.abs(pct.max - 0.12) < 1e-9 && Math.abs(pct.min + 0.12) < 1e-9);
  assert.ok(Math.abs(py.max - 11.2) < 1e-9 && Math.abs(py.min - 8.8) < 1e-9);
  assert.ok(Math.abs(py.interval - 0.6) < 1e-9, "价格轴 4 格");
  assert.ok(Math.abs(pct.interval - 0.06) < 1e-9, "涨跌幅轴 4 格，和价格轴同一组网格");
  assert.deepEqual([-0.12, -1e-17, 1e-17, 0.12].map(pct.axisLabel.formatter), ["-12.00%", "0.00%", "0.00%", "+12.00%"], "昨收那条线不写正负号");
});
