import assert from "node:assert/strict";
import { test } from "node:test";
import * as echarts from "echarts";
import { withRenderer } from "./helpers/render.ts";

/**
 * 上下两块的图（价格在上、量或资金在下）要左右对齐：同一根 K 线、同一分钟在两块里是同一个横坐标。
 * 用真的 ECharts 配上全站主题排一次版再量，不比对配置文字。
 */
type Obj = Record<string, any>;
const spans = (option: Obj, theme: Obj, width: number) => {
  const chart = echarts.init(null, theme, { renderer: "svg", ssr: true, width, height: 260 });
  chart.setOption(option);
  const last = option.xAxis[0].data.length - 1;
  const out = option.xAxis.map((_: unknown, xAxisIndex: number) => [last - 30, last].map(i => Math.round(chart.convertToPixel({ xAxisIndex }, i) as number)));
  chart.dispose();
  return out as number[][];
};

test("分时、日 K、整页 K 线、模式资金曲线：上下两块左右对齐，窄屏也对齐", async () => {
  await withRenderer(async r => {
    const { buildEchartsTheme, chartTokens } = await r.load("/src/verticals/finance/components/ui/echartsTheme.ts");
    const { minuteOption } = await r.load("/src/verticals/finance/components/StockMinuteChart.tsx");
    const { drawerKlineOption } = await r.load("/src/verticals/finance/components/StockDrawerCharts.tsx");
    const { klineOption, parseKline } = await r.load("/src/verticals/finance/lib/klineView.ts");
    const { equityOption } = await r.load("/src/verticals/finance/tactics/ModeCharts.tsx");
    const t = chartTokens(), theme = buildEchartsTheme(t);
    const day = (i: number) => new Date(Date.UTC(2026, 6, 1 + i)).toISOString().slice(0, 10);
    // 价格四位数、资金上千万：两块的刻度字宽差得最多
    const minute = { symbol: "600519", date: "2026-12-25", prev_close: 1500, points: [
      { time: "09:30", price: 1510, avg: 1508, main_net: -30_000_000 }, { time: "10:30", price: 1620, avg: 1580, main_net: -28_000_000 }] };
    const bars = Array.from({ length: 80 }, (_, i) => ({ date: day(i), open: 20 + i / 10, close: 20.2 + i / 10, high: 20.5 + i / 10, low: 19.8 + i / 10, volume: 1.2e8 + i }));
    const kline = (n: number, date: (i: number) => string, period = "day") => {
      const nums = (from: number) => Array.from({ length: n }, (_, i) => from + i / 10);
      const v = parseKline({ ok: true, result: { symbol: "600519.SH", market: "a_share", period, adjust: "qfq", volume_unit: "股",
        ui_only: { series: { dates: Array.from({ length: n }, (_, i) => date(i)), open: nums(20), close: nums(20.2), high: nums(20.5), low: nums(19.8), volume: nums(1.2e8), change: nums(0), ma: {} } } } });
      assert.ok(v.ok);
      return klineOption(v.view, palette);
    };
    const palette: Obj = { rise: t.up, fall: t.down, neutral: t.flat, text: t.text3, grid: t.grid, axis: t.line, strong: t.text1, primary: t.accent, benchmark: t.warn, tooltipBg: t.bg2, tooltipText: t.text1 };
    const equity = Array.from({ length: 80 }, (_, i) => ({ date: day(i), equity: 1_005_000 + i * 3000, day_return_pct: 0.3, drawdown_pct: 0, position_pct: 60, holdings: 2 }));
    const options: [string, Obj | null][] = [
      ["模式资金曲线", equityOption(equity, null, 1_000_000, 240, palette)],
      ["分时（抽屉）", minuteOption(minute, t, { compact: true })],
      ["分时（整页）", minuteOption(minute, t)],
      ["日 K（抽屉）", drawerKlineOption(bars, null, t)],
      ["K 线（整页）", kline(80, day)],
      // 根数多于一屏时，最左边的日期会落在不同位置：逐个量，哪一种都不许把下面那块往里推
      ...Array.from({ length: 24 }, (_, i): [string, Obj] => [`K 线 ${121 + i} 根`, kline(121 + i, day)]),
      ["5 分钟线", kline(200, i => `2026-12-25 ${String(9 + Math.floor(i / 12)).padStart(2, "0")}:${String((i % 12) * 5).padStart(2, "0")}`.slice(0, 16), "m5")],
    ];
    for (const [name, option] of options) {
      assert.ok(option, name);
      assert.equal(option.xAxis.length, 2, `${name} 有上下两块`);
      for (const width of [342, 900]) {
        const [top, bottom] = spans(option, theme, width);
        assert.deepEqual(bottom, top, `${name} ${width}px`);
      }
    }
  });
});
