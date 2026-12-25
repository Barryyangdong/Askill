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

test("盯盘首屏先看涨停、炸板、跌停那一排：指标带排在资讯条和总览卡之前，分组目录在它们之后", async () => {
  await withRenderer(async r => {
    const { DetailGrid } = await r.load(`${DIR}/DetailGrid.tsx`);
    const { WatchDataProvider, EMPTY_WATCH } = await r.load(`${DIR}/WatchData.tsx`);
    const renderItem = (it: BoardPanelItem) => h("span", {}, it.panel);
    const html = r.html(() => h(WatchDataProvider, { value: EMPTY_WATCH },
      h(DetailGrid, { items: defaultItems(), renderItem, label: "看板", lead: h("p", {}, "资讯条和总览卡") })), {});
    const at = (x: string) => { const i = html.indexOf(x); assert.ok(i >= 0, x); return i; };
    assert.ok(at("<span>band</span>") < at("资讯条和总览卡") && at("资讯条和总览卡") < at("盘中结构"));
    const none = r.html(() => h(WatchDataProvider, { value: EMPTY_WATCH }, h(DetailGrid, { items: defaultItems(), renderItem, label: "看板" })), {});
    assert.doesNotMatch(none, /wd-lead/, "没有资讯条和总览卡时不留空位");
  });
});

test("交易日开盘前：上一交易日的复盘、梯队、风向标和自己的计划排到最前，面板一个不少；开盘后回到平时的顺序", async () => {
  await withRenderer(async r => {
    const { DetailGrid } = await r.load(`${DIR}/DetailGrid.tsx`);
    const { WatchDataProvider, EMPTY_WATCH } = await r.load(`${DIR}/WatchData.tsx`);
    const items = defaultItems();
    const renderItem = (it: BoardPanelItem) => h("span", {}, it.panel);
    const view = (v: unknown, extra: object = {}) => r.html(() => h(WatchDataProvider, { value: { ...EMPTY_WATCH, poll: { ...EMPTY_WATCH.poll, data: v }, ...extra } },
      h(DetailGrid, { items, renderItem, label: "看板" })), {});
    const panels = (html: string) => Array.from(html.matchAll(/<span>(\w+)<\/span>/g), x => x[1]);
    const pre = view({ phase: "pre_open", trading_day: true });
    assert.match(textOf(pre), /盘前准备.*盘中结构.*题材跟踪.*强弱对照.*自选监测.*竞价反馈.*计划验证/);
    assert.deepEqual(panels(pre).slice(0, 6), ["yesterday", "ladderNames", "vane", "plan", "watchStocks", "voice"]);
    assert.deepEqual(panels(pre).sort(), items.map(x => x.panel).filter(x => x !== "band").sort(), "盘前只少一条空的指标带，其余面板都在、各一次");
    for (const v of [{ phase: "auction", trading_day: true }, { phase: "morning", trading_day: true }, { phase: "pre_open", trading_day: false }, { phase: "weekend", trading_day: false }]) {
      const html = view(v);
      assert.doesNotMatch(textOf(html), /盘前准备/, JSON.stringify(v));
      assert.equal(panels(html)[0], "band");
    }
    const replay = view({ phase: "pre_open", trading_day: true }, { mode: "replay", replay: { channels: ["poll", "board", "themes", "intraday", "frame"] } });
    assert.doesNotMatch(textOf(replay), /盘前准备/, "回放时按回放的那天排，不按此刻的时段");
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
