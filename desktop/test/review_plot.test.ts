import assert from "node:assert/strict";
import test from "node:test";
import { textOf, withRenderer } from "./helpers/render.ts";

test("复盘图表展示最近交易日并区分零值和缺测，分时按分钟定位", async () => {
  await withRenderer(async r => {
    const { ReviewPlot } = await r.load("/src/verticals/finance/components/ReviewPlot.tsx");
    const props = {
      option: {}, label: "涨跌停家数", dates: ["2026-12-09", "2026-12-10"],
      read: (index: number) => "跌停 " + [11, 0][index] + " 家",
    };
    const html = r.html(ReviewPlot, props);
    assert.match(textOf(html), /12-10 跌停 0 家/);
    assert.match(html, /aria-label="涨跌停家数固定读数"/);
    assert.match(textOf(r.html(ReviewPlot, { ...props, dates: [] })), /该日缺测/);
    const minute = r.html(ReviewPlot, { ...props, dates: ["09:30", "09:31"], initial: 0, intraday: true });
    assert.match(textOf(minute), /09:30 跌停 11 家/);
    assert.match(minute, /aria-label="涨跌停家数下一分钟"/);
  });
});
