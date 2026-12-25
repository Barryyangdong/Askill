// 个股抽屉的走势：盯盘回放时分时只画到回放的那一分钟。
import test from "node:test";
import assert from "node:assert/strict";
import { withRenderer } from "./helpers/render.ts";

test("回放时抽屉里的分时截到回放那一分钟；不在回放时整条都画", async () => {
  await withRenderer(async (r) => {
    const { cutMinute } = await r.load("/src/verticals/finance/components/StockDrawerCharts.tsx");
    const pts = ["09:30", "10:00", "11:30", "13:00", "13:01", "14:59"].map(time => ({ time: `${time}:00` }));
    assert.deepEqual(cutMinute(pts, "11:30").map((p: { time: string }) => p.time.slice(0, 5)), ["09:30", "10:00", "11:30"]);
    assert.deepEqual(cutMinute(pts, "13:01").map((p: { time: string }) => p.time.slice(0, 5)), ["09:30", "10:00", "11:30", "13:00", "13:01"]);
    assert.equal(cutMinute(pts, null).length, pts.length);
  });
});

test("日 K 上的最高价、最低价标在真正那一根上；最高价落在最左边那几根时字往右排，不会被切掉一半", async () => {
  await withRenderer(async (r) => {
    const { drawerKlineOption } = await r.load("/src/verticals/finance/components/StockDrawerCharts.tsx");
    const { chartTokens } = await r.load("/src/verticals/finance/components/ui/echartsTheme.ts");
    const bars = Array.from({ length: 60 }, (_, i) => ({ date: `2026-10-${i}`, open: 20, close: 20, high: 21, low: 19, volume: 1 }));
    bars[0]!.high = 29.95; bars[40]!.low = 13.07;
    const marks = (list: typeof bars) => (drawerKlineOption(list, null, chartTokens())!.series[0] as any).markPoint.data;
    assert.deepEqual(marks(bars).map((m: any) => [m.coord, m.value, m.label.position, m.label.align]), [[[0, 29.95], 29.95, "top", "left"], [[40, 13.07], 13.07, "bottom", "center"]]);
    const right = bars.map((b, i) => ({ ...b, high: i === 59 ? 33 : 21 }));
    assert.equal(marks(right)[0].label.align, "center");
    assert.deepEqual(marks(bars.map((b) => ({ ...b, high: null, low: null })) as any), [], "没有高低价就不标");
  });
});
