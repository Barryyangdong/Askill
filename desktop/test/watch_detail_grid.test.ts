import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import { defaultItems, type BoardPanelItem } from "../src/verticals/finance/shortline/watch/templates.ts";

const DIR = "/src/verticals/finance/shortline/watch";

test("盯盘明细导航保留每个面板一次，回放无法提供的读数移至未留档", async () => {
  await withRenderer(async r => {
    const { DetailGrid } = await r.load(`${DIR}/DetailGrid.tsx`);
    const { WatchDataProvider, EMPTY_WATCH } = await r.load(`${DIR}/WatchData.tsx`);
    const items = defaultItems();
    const renderItem = (it: BoardPanelItem) => h("span", {}, it.panel);
    const view = (value: unknown) => r.html(() => h(WatchDataProvider, { value },
      h(DetailGrid, { items, renderItem, label: "看板" })), {});
    const live = view(EMPTY_WATCH);
    const replay = view({ ...EMPTY_WATCH, mode: "replay", replay: { channels: ["poll", "board", "themes", "intraday", "frame"] } });
    for (const html of [live, replay]) {
      const panels = Array.from(html.matchAll(/<span>(\w+)<\/span>/g), x => x[1]);
      assert.deepEqual(panels.sort(), items.map(x => x.panel).sort());
      assert.match(textOf(html), /盘中结构.*题材跟踪.*强弱对照.*自选监测.*竞价反馈.*计划验证/);
    }
    assert.doesNotMatch(textOf(live), /未留档/);
    assert.match(textOf(replay), /未留档/);
    assert.ok(replay.indexOf("<span>members</span>") > replay.indexOf("<span>kline</span>"));
  });
});

test("盘中回放不透露当天收盘日线，收盘后仅可见截至回放日的日线", async () => {
  await withRenderer(async r => {
    const { visibleBars } = await r.load(`${DIR}/ChartPanels.tsx`);
    const bars = ["2026-12-09", "2026-12-10", "2026-12-11"].map(date => ({ date }));
    assert.deepEqual(visibleBars(bars, "2026-12-10", "14:59"), bars.slice(0, 1));
    assert.deepEqual(visibleBars(bars, "2026-12-10", "15:00"), bars.slice(0, 2));
  });
});
