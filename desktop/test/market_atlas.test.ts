import { createElement as h } from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { withRenderer, textOf } from "./helpers/render.ts";
import { focusContext, linkTopics, topicRows } from "../src/verticals/finance/atlas/model.ts";
import { ATLAS_SKIP, watchMarket } from "../src/verticals/finance/atlas/watch.ts";
import { TODAY_PANELS } from "../src/verticals/finance/shortline/todayBoard.ts";
import { cyclePoints } from "../src/verticals/finance/atlas/review.ts";
import type { WatchData } from "../src/verticals/finance/shortline/watch/WatchData.tsx";

const day = "2026-12-10";
const stock = { code: "000111", name: "公开样本" };
const topics = ["甲", "乙"].map((name) => ({ name, count: 1, detail: "首板", members: [stock] }));

test("地图只标出当前选择，成分联动允许股票同时归属多个题材", async () => {
  const picked = linkTopics(topics, { stock });
  assert.deepEqual([...picked.names], ["甲", "乙"]);
  assert.ok(picked.match({ label: "首板", value: "1", members: [stock] }));
  await withRenderer(async (r) => {
    const { TopicGrid } = await r.load("/src/verticals/finance/atlas/TopicGrid.tsx");
    const html = r.html(TopicGrid, { rows: topicRows(topics), selected: "甲", match: picked.match, select() {} });
    assert.match(textOf(html), /甲.*首板.*乙/);
    assert.equal(html.match(/aria-pressed="true"/g)?.length, 1);
  });
});

test("全屏保留每个盯盘面板，持仓、自选触发的异动及私有面板均不提供给 AI", () => {
  const privateStock = { code: "000999", name: "私有样本" };
  const quote = {
    date: day,
    quote_day: day,
    clock: "10:00",
    holdings: [privateStock],
    watchlist: [privateStock],
    alerts: [
      { ...privateStock, ts: "10:00", sources: ["持仓"] },
      { ...privateStock, ts: "10:00", sources: ["自选"] },
      { ...stock, ts: "10:00", sources: ["昨日梯队"], kind: "急拉", pct: 4 },
    ],
    events: [
      { title: "私有事件", kind: "position" },
      { title: "私有提醒", personal: true },
    ],
  };
  const data = { poll: { data: quote }, board: { view: null }, themes: { view: null } } as unknown as WatchData;
  const m = watchMarket(data);
  for (const p of TODAY_PANELS.filter((p) => p.id !== "band" && !ATLAS_SKIP.has(p.id)))
    assert.equal(m.panels.filter((t) => t.id === p.id).length, 1, p.id);
  const personal = m.panels.findIndex((p) => p.id === "positions");
  m.panels[personal]!.rows.push({ label: "私有数据", value: "不外传" });
  const ctx = focusContext(m, null, null);
  assert.match(ctx!.context, /公开样本/);
  assert.doesNotMatch(ctx!.context, /私有|000999|不外传/);
  assert.equal(focusContext(m, personal, null), null);
  assert.equal(focusContext({ ...m, replay: true }, null, null), null);
  const other = watchMarket({
    ...data,
    board: {
      view: { quote_day: "2026-12-11", breadth: {}, themes: {}, ranks: {}, vane: {} },
    } as unknown as WatchData["board"],
  });
  assert.doesNotMatch(JSON.stringify(other), /公开样本/);
  assert.equal(other.metrics.find((q) => q.label === "异动")?.text, "—");
});

test("复盘曲线严格截止在所选交易日，缺失值和零不同", () => {
  const series = [
    { date: day, score: 0 },
    { date: "2026-12-11", score: 5 },
  ];
  const result = cyclePoints({ available: true, series } as Parameters<typeof cyclePoints>[0], day);
  assert.deepEqual(
    result.map((p) => p.y),
    [0],
  );
});

test("全部盯盘格在场，聚焦时原位保留其他标题，只有选中的格子加载明细", async () => {
  await withRenderer(async (r) => {
    const { Atlas } = await r.load("/src/verticals/finance/atlas/Atlas.tsx");
    const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
    const { EMPTY_WATCH } = await r.load("/src/verticals/finance/shortline/watch/WatchData.tsx");
    const market = watchMarket(EMPTY_WATCH);
    for (const focus of [null, 0, 17, 35]) {
      const opened: string[] = [];
      const html = r.html(
        () =>
          h(
            AiPageProvider,
            {},
            h(Atlas, {
              market,
              active: true,
              focus,
              onFocus() {},
              detail: (id: string) => {
                opened.push(id);
                return h("p", {}, "明细已打开");
              },
            }),
          ),
        {},
      );
      assert.equal((html.match(/aria-expanded="(?:true|false)"/g) ?? []).length, 36, "6 × 6 正好一屏");
      assert.match(textOf(html), /主要指数/);
      assert.match(textOf(html), /持仓管理/);
      assert.match(textOf(html), /昨日涨停 · 分板位反馈/);
      assert.doesNotMatch(textOf(html), /语音盯盘/);
      assert.deepEqual(opened, focus == null ? [] : [market.panels[focus]!.id]);
      assert.equal(textOf(html).includes("恢复全局"), focus != null);
    }
  });
});

test("回放报价快照与分档保留各自的家数，零和缺数不互相覆盖", async () => {
  const m = watchMarket({
    replay: { date: day, clock: "10:20" },
    frame: { t: "10:20", breadth: { up: 8, down: 0, flat: 2, limit_up: 1, limit_down: 0, amount_yuan: null } },
    poll: { data: null }, themes: { view: null },
    board: { view: { quote_day: day, themes: {}, ranks: {}, vane: {}, breadth: { data: {
      date: day, volume: { amount_yuan: 1e8 }, dist: { up: 6, down: 1, bins: [
        {label:"上涨", count:6, side:"up"}, {label:"下跌", count:1, side:"down"},
      ] },
    } } } },
  } as unknown as WatchData);
  await withRenderer(async (r) => {
    const { Atlas } = await r.load("/src/verticals/finance/atlas/Atlas.tsx");
    const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
    const html = r.html(() => h(AiPageProvider, {}, h(Atlas, {
      market:m, focus:null, active:true, onFocus() {},
    })), {});
    const text = textOf(html);
    assert.match(text, /快照上涨\s*8\s*快照下跌\s*0\s*平盘\s*2/);
    assert.match(text, /成交额\s*—/);
    assert.match(text, /分档\s*涨 6\s*跌 1/);
  });
});

test("聚焦曲线缺测断开，负值柱从零向下画", async () => {
  await withRenderer(async (r) => {
    const { Plot } = await r.load("/src/verticals/finance/atlas/Plot.tsx");
    const points = [2,0,null,-2,1].map((y,i) => ({ label:String(i), y }));
    const line = r.html(Plot, { points, label:"变化" });
    assert.equal(line.match(/fill="url\(#/g)?.length, 2);
    const bars = r.html(Plot, { points, label:"变化", bars:true });
    assert.equal(bars.match(/<rect /g)?.length, 4);
    assert.match(bars, /y="52" height="44"/);
    assert.match(bars, /y="8" height="44"/);
  });
});
