// 全屏看板在各种屏上都看得全：放不下的行写明并能点开；手机一个场景一列、退出按钮常在。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement, type ComponentType } from "react";
import { textOf, withRenderer, type Renderer } from "./helpers/render.ts";

const views = JSON.parse(readFileSync(new URL("./fixtures/shortline-views-2026-10-09.json", import.meta.url), "utf8"));
const done = (data: unknown) => ({ state: "done", data });
const desk = {
  day: "2026-10-09", weekly: done(views.weekly), history: done(views.history), samples: done(views.samples), structure: done(views.structure),
  reloadStructure: () => {}, days: 30, setDays: () => {},
  data: { weekly: views.weekly, history: views.history, samples: views.samples, structure: views.structure },
};

async function routed(r: Renderer) {
  const { MemoryRouter } = await r.load("react-router-dom");
  return <P extends object>(component: ComponentType<P>, props: P) => r.html(() => createElement(MemoryRouter, {}, createElement(component, props)), {});
}
const rowsOf = (html: string) => html.match(/<tbody>.*?<\/tbody>/s)?.[0].match(/<tr/g)?.length ?? 0;

test("放得下几行：放得下就把行撑匀（有上限），放不下留出「还有 N 行」那一条，再矮也画一行", async () => {
  await withRenderer(async r => {
    const { fitRowCount, MORE_HEIGHT } = await r.load("/src/verticals/finance/immersive/fitRows.tsx");
    const opts = { head: 28, row: 30, max: 44 };
    assert.deepEqual(fitRowCount({ total: 5, height: 28 + 5 * 30, ...opts }), { count: 5, rowHeight: 30 }, "刚好放下");
    assert.deepEqual(fitRowCount({ total: 5, height: 28 + 5 * 36, ...opts }), { count: 5, rowHeight: 36 });
    assert.deepEqual(fitRowCount({ total: 5, height: 800, ...opts }), { count: 5, rowHeight: 44 }, "不拉成大空行");
    for (const height of [60, 100, 177, 250, 400]) {
      const fit = fitRowCount({ total: 40, height, ...opts });
      assert.ok(fit.count >= 1 && fit.count < 40);
      if (height >= 100) assert.ok(28 + fit.count * fit.rowHeight + MORE_HEIGHT <= height, `${height} 高时画的行加提示不超出格子`);
    }
    assert.equal(fitRowCount({ total: 5, height: 0, ...opts }).count, 5, "还没量到高度先全画");
  });
});

test("手机上太长的逐日表只画前 12 行，写明还有几天并能点开；放大不了的格子只写文字", async () => {
  await withRenderer(async r => {
    const { TileFitContext } = await r.load("/src/verticals/finance/immersive/fitRows.tsx");
    const { SeriesTile } = await r.load("/src/verticals/finance/immersive/statsTiles.tsx");
    const html = await routed(r);
    const base = views.history.series.find((x: any) => x.status === "ok");
    const series = Array.from({ length: 30 }, (_, i) => ({ ...base, date: `2026-09-${String(i + 1).padStart(2, "0")}` }));
    const at = (value: object) => html(() => createElement(TileFitContext.Provider, { value }, createElement(SeriesTile, { r: { ...views.history, series } })), {});
    const phone = at({ phone: true, onMore: () => {} });
    assert.equal(rowsOf(phone), 12);
    assert.match(phone, /<button[^>]*>还有 18 天，点开看全<\/button>/);
    assert.match(at({ phone: true }), /<p[^>]*>还有 18 天<\/p>/);
    assert.equal(rowsOf(at({ phone: false })), 30);
    // 连着没取到、原因相同的日子并成一行，剩下的按天数算，不按行数
    const gaps = series.map((x, i) => i < 10 ? { ...x, status: "missing", note: "没留存" } : x);
    const merged = html(() => createElement(TileFitContext.Provider, { value: { phone: true } }, createElement(SeriesTile, { r: { ...views.history, series: gaps } })), {});
    assert.match(textOf(merged), /还有 18 天/);
  });
});

test("统计看板的格子：每一项读数都在，摘要写明「等几只」，没算出来的写原因不写 0", async () => {
  await withRenderer(async r => {
    const { STATS_TILES } = await r.load("/src/verticals/finance/immersive/statsTiles.tsx");
    const html = await routed(r);
    const tile = (id: string, rich = false, d: object = desk) => textOf(html(() => STATS_TILES[id](d, rich), {}));
    for (const item of views.history.context.items) assert.ok(tile("position").includes(item.label), item.label);
    for (const c of views.history.diff.changes) assert.ok(tile("diff").includes(c.label), c.label);
    for (const s of views.samples.strategies) assert.ok(tile("strategies").includes(s.name), s.name);
    for (const m of views.history.readings) assert.ok(tile("trends").includes(m.label), m.label);
    assert.match(tile("shift"), /没算出来：.*每个窗口至少要 5 天/);

    const day = views.weekly.days.at(-1);
    const two = { ...day, limit_up: null, leaders: [{ ...day.leaders[0], name: "甲股" }, { ...day.leaders[0], name: "乙股" }], leader_total: 3 };
    const weekly = { ...desk, weekly: done({ ...views.weekly, days: [two] }) };
    assert.match(tile("heat", false, weekly), /没取到.*甲股 等 3 只/);
    assert.match(tile("heat", true, weekly), /甲股.*乙股.*等 3 只/);
    assert.match(tile("heat", false, { ...desk, weekly: { state: "failed", why: "超时" } }), /这次没取到：超时/);
  });
});

test("场景大格子写明这一章有几条数据缺口", async () => {
  await withRenderer(async r => {
    const { TileGaps } = await r.load("/src/verticals/finance/immersive/statsTiles.tsx");
    const html = await routed(r);
    assert.match(textOf(html(TileGaps, { desk, id: "strategies" })), /数据缺口 2 条/);
    assert.equal(html(TileGaps, { desk, id: "lineage" }), "", "没有缺口不占地方");
    // 结构变化的缺口说的是窗口里哪几天不算在内：挂在用这个窗口算的那一格，不挂在自己登记、不取数的制度事件上
    const gone = "11 月 23 日以前的涨停结构已经取不到了,当时也没存下:窗口里最早的 6 个交易日不算在内";
    const short = { ...desk, data: { ...desk.data, structure: { ...views.structure, gaps: [gone] } } };
    assert.match(textOf(html(TileGaps, { desk: short, id: "shift" })), /数据缺口 1 条/);
    assert.equal(html(TileGaps, { desk: short, id: "regime" }), "", "制度事件那一格不带这一章的缺口");
  });
});

const TOP = {
  td: null, status: null, scene: 0, items: [], cruising: false, cruiseKey: "", fullscreen: false, pages: 1, page: 0,
  onScene: () => {}, onCruise: () => {}, onFullscreen: () => {}, onExit: () => {},
};
const labels = (html: string) => [...html.matchAll(/aria-label="([^"]+)"/g)].map(m => m[1]!);

test("手机顶栏：巡航、全屏收进「更多」，不放键盘快捷键；退出和全部场景都在", async () => {
  await withRenderer(async r => {
    const { ImmersiveTopBar } = await r.load("/src/verticals/finance/immersive/TopBar.tsx");
    const { STATS_SCENES } = await r.load("/src/verticals/finance/shortline/statsBoard.ts");
    const html = await routed(r);
    const phone = html(ImmersiveTopBar, { ...TOP, scenes: STATS_SCENES, compact: true });
    const wide = html(ImmersiveTopBar, { ...TOP, scenes: STATS_SCENES });
    assert.ok(labels(phone).includes("退出看板") && labels(phone).includes("更多"));
    for (const name of ["自动巡航", "浏览器全屏", "快捷键"]) {
      assert.ok(!labels(phone).includes(name), name);
      assert.ok(labels(wide).includes(name), name);
    }
    for (const s of STATS_SCENES) assert.ok(textOf(phone).includes(s.short), s.short);
    // 盘面大屏没有场景，也就没有巡航：全屏一个按钮不值得再收一层
    const atlas = labels(html(ImmersiveTopBar, { ...TOP, scenes: [], compact: true }));
    assert.ok(atlas.includes("浏览器全屏") && atlas.includes("退出看板") && !atlas.includes("更多"));
  });
});

test("平板分两屏时，页码是能点的按钮；一屏放完就没有页码", async () => {
  await withRenderer(async r => {
    const { ImmersiveTopBar } = await r.load("/src/verticals/finance/immersive/TopBar.tsx");
    const html = await routed(r);
    assert.match(html(ImmersiveTopBar, { ...TOP, pages: 2, onPage: () => {} }), /<button[^>]*aria-label="第 1 屏，共 2 屏，点一下翻屏"[^>]*>1\/2<\/button>/);
    assert.doesNotMatch(html(ImmersiveTopBar, TOP), /点一下翻屏/);
  });
});

test("手机上每个场景的格子一次放完，一格不丢；平板照旧分两屏", async () => {
  await withRenderer(async r => {
    const { STATS_SCENE_DEFS } = await r.load("/src/verticals/finance/immersive/StatsImmersive.tsx");
    const { THEME_SCENE_DEFS } = await r.load("/src/verticals/finance/immersive/ThemeImmersive.tsx");
    const { scenePages } = await r.load("/src/verticals/finance/immersive/SceneGrid.tsx");
    for (const scene of [...STATS_SCENE_DEFS, ...THEME_SCENE_DEFS]) {
      const phone = scenePages(scene, "phone");
      assert.equal(phone.length, 1);
      assert.equal(phone[0].length, scene.tiles.length);
      assert.equal(scenePages(scene, "paged").flat().length, scene.tiles.length);
    }
  });
});
