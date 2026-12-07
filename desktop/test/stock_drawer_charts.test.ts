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
