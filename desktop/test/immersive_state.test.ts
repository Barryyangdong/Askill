import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { REVIEW_SECTION_META, SCENES, sectionReadout } from "../src/verticals/finance/review/panelRegistry.ts";
import { EMPTY_READINGS, type FeedReadings } from "../src/verticals/finance/review/readingRules.ts";
import {
  CRUISE_MS, canGoBack, escapeTarget, exitHref, immersiveHref, initialImmersive, layoutMode, marketTone, mountedScenes, pageTiles,
  reduceImmersive, sceneFromSearch, sceneOffset, searchWithScene, toScene, type ImmersiveAction, type ImmersiveState,
} from "../src/verticals/finance/immersive/sceneState.ts";

const run = (state: ImmersiveState, ...actions: ImmersiveAction[]) => actions.reduce(reduceImmersive, state);

test("场景导航：←/→ 环形切换，数字直达，非法场景不动；切场景收起放大的面板并回到第一屏", () => {
  const s0 = initialImmersive();
  assert.deepEqual(s0, { scene: 0, page: 0, focus: null, cruising: false });
  assert.equal(run(s0, { type: "next" }).scene, 1);
  assert.equal(run(s0, { type: "prev" }).scene, 6, "总览往前是最后一个场景");
  assert.equal(run(initialImmersive(6), { type: "next" }).scene, 0);
  assert.equal(run(s0, { type: "goto", scene: 4 }).scene, 4);
  for (const bad of [7, -1, 2.5, Number.NaN]) assert.equal(run(s0, { type: "goto", scene: bad }), s0);
  const busy: ImmersiveState = { scene: 2, page: 1, focus: "rhythm", cruising: true };
  assert.deepEqual(run(busy, { type: "next" }), { scene: 3, page: 0, focus: null, cruising: false });
  assert.deepEqual(run(busy, { type: "goto", scene: 2 }), { scene: 2, page: 0, focus: null, cruising: false });
  assert.deepEqual([toScene("3"), toScene("7"), toScene("x"), toScene(null), toScene(0), toScene("12")], [3, null, null, null, 0, null]);
});

test("场景内翻屏（小屏分页）：不越界，翻屏算手动操作会停巡航", () => {
  const s = initialImmersive(3);
  assert.equal(run(s, { type: "page", dir: 1, pages: 2 }).page, 1);
  assert.equal(run(s, { type: "page", dir: 1, pages: 2 }, { type: "page", dir: 1, pages: 2 }).page, 1);
  assert.equal(run(s, { type: "page", dir: -1, pages: 2 }), s);
  assert.equal(run(s, { type: "page", dir: 1, pages: 1 }), s, "大屏只有一屏");
  assert.equal(run({ ...s, cruising: true }, { type: "page", dir: 1, pages: 2 }).cruising, false);
});

test("面板放大与 Esc 分层：浮层 → 抽屉 → 收起面板 → 退出", () => {
  const s = run(initialImmersive(3), { type: "focus", id: "ladder" });
  assert.equal(s.focus, "ladder");
  assert.equal(run(s, { type: "blur" }).focus, null);
  assert.equal(run(initialImmersive(), { type: "blur" }).focus, null);
  assert.equal(escapeTarget({ overlayOpen: true, drawerOpen: true, focus: "ladder" }), "overlay");
  assert.equal(escapeTarget({ overlayOpen: false, drawerOpen: true, focus: "ladder" }), "drawer");
  assert.equal(escapeTarget({ overlayOpen: false, drawerOpen: false, focus: "ladder" }), "collapse");
  assert.equal(escapeTarget({ overlayOpen: false, drawerOpen: false, focus: null }), "exit");
});

test("自动巡航：空格开关，到点按场景轮播（末尾回到总览），任意按键暂停，放大面板时不走", () => {
  assert.equal(CRUISE_MS, 20_000);
  let s = run(initialImmersive(5), { type: "toggleCruise" });
  assert.equal(s.cruising, true);
  s = run(s, { type: "tick", pages: 1 });
  assert.deepEqual([s.scene, s.cruising], [6, true]);
  s = run(s, { type: "tick", pages: 1 });
  assert.deepEqual([s.scene, s.cruising], [0, true], "轮完回到总览，继续巡航");
  assert.equal(run(s, { type: "pause" }).cruising, false);
  assert.equal(run(s, { type: "toggleCruise" }).cruising, false);
  assert.equal(run(initialImmersive(), { type: "tick", pages: 1 }).scene, 0, "没在巡航时到点不动");
  // 放大面板会停巡航；开始巡航会收起放大的面板
  const focused = run(s, { type: "focus", id: "ladder" });
  assert.equal(focused.cruising, false);
  assert.deepEqual(run(focused, { type: "toggleCruise" }), { ...focused, focus: null, cruising: true });
  assert.equal(run({ ...s, focus: "ladder" }, { type: "tick", pages: 1 }).scene, s.scene);
  // 小屏：先翻完本场景的两屏，再进下一个场景
  let p = run(initialImmersive(2), { type: "toggleCruise" }, { type: "tick", pages: 2 });
  assert.deepEqual([p.scene, p.page], [2, 1]);
  p = run(p, { type: "tick", pages: 2 });
  assert.deepEqual([p.scene, p.page], [3, 0]);
});

test("只挂载当前和相邻场景；相对位置按环形最短路", () => {
  assert.deepEqual(mountedScenes(3), [2, 3, 4]);
  assert.deepEqual(mountedScenes(0), [0, 1, 6]);
  assert.deepEqual(mountedScenes(6), [0, 5, 6]);
  assert.deepEqual(mountedScenes(4, 0), [0, 3, 4, 5], "切换动画期间上一个场景再留一会儿");
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map(i => sceneOffset(i, 0)), [0, 1, 2, 3, -3, -2, -1]);
  assert.equal(sceneOffset(0, 6), 1, "从最后一个场景往后是总览");
  assert.equal(sceneOffset(6, 0), -1);
});

test("地址同步：?scene= 可恢复，只动 scene；进出沉浸式带着 date / mode", () => {
  assert.equal(sceneFromSearch("?date=2026-11-20&scene=4"), 4);
  for (const bad of ["", "?scene=9", "?scene=abc", "?scene=-1", "?scene="]) assert.equal(sceneFromSearch(bad), 0, bad);
  assert.equal(searchWithScene("?date=2026-11-20&mode=close&scene=1", 5).toString(), "date=2026-11-20&mode=close&scene=5");
  assert.equal(searchWithScene(new URLSearchParams("date=2026-11-20"), 0).toString(), "date=2026-11-20&scene=0");
  assert.equal(immersiveHref("?date=2026-11-20&mode=intraday&reminder=premarket"), "/shortline/immersive?date=2026-11-20&mode=intraday&scene=0");
  assert.equal(immersiveHref(""), "/shortline/immersive?scene=0");
  assert.equal(immersiveHref("?date=2026-11-20", 3), "/shortline/immersive?date=2026-11-20&scene=3");
  assert.equal(exitHref("?date=2026-11-20&mode=close&scene=4"), "/shortline?date=2026-11-20&mode=close");
  assert.equal(exitHref("?scene=2"), "/shortline");
});

test("退出回原页面：来路是盘面且日期 / 时态没变才后退，否则回带新日期的盘面", () => {
  assert.equal(canGoBack({ from: "/shortline?date=2026-11-20" }, "?date=2026-11-20&scene=3"), true);
  assert.equal(canGoBack({ from: "/shortline" }, "?scene=0"), true);
  assert.equal(canGoBack({ from: "/shortline" }, "?date=2026-11-19&scene=0"), false, "在沉浸式里换过日子");
  assert.equal(canGoBack({ from: "/shortline?date=2026-11-20" }, "?date=2026-11-20&mode=intraday&scene=0"), false);
  assert.equal(canGoBack({ from: "/shortline/themes?date=2026-11-20" }, "?date=2026-11-20"), false);
  assert.equal(canGoBack(null, "?scene=0"), false, "直接打开的地址（分享、刷新）没有来路");
});

test("排布档位与小屏分页：不到 1280×720 每个场景分两屏，核心面板在第一屏，一格不丢", () => {
  assert.equal(layoutMode(1920, 1080), "grid");
  assert.equal(layoutMode(1440, 900), "grid");
  // 够宽但矮（不到 900 高）：另一档，通栏多的场景分两屏，其余照栅格（见下一条）
  assert.equal(layoutMode(1280, 720), "short");
  assert.equal(layoutMode(1280, 800), "short");
  assert.equal(layoutMode(1920, 899), "short");
  assert.equal(layoutMode(1279, 900), "paged");
  assert.equal(layoutMode(1440, 700), "paged");
  assert.equal(layoutMode(768, 1024), "paged", "平板分两屏");
  assert.equal(layoutMode(759, 1024), "phone");
  assert.equal(layoutMode(390, 844), "phone", "手机不分屏，一列往下滚");
  const tiles = [3, 1, 2, 1, 3, 2, 2].map((priority, i) => ({ key: `t${i}`, priority }));
  const pages = pageTiles(tiles);
  assert.equal(pages.length, 2);
  assert.deepEqual(pages[0]!.map(t => t.key), ["t1", "t3", "t2", "t5"]);
  assert.deepEqual(pages.flat().map(t => t.key).sort(), tiles.map(t => t.key).sort());
  assert.deepEqual(pageTiles(tiles.slice(0, 2)).length, 1, "两格以内不分页");
});

test("顶栏读数与结论光晕：场景读数就是信息流同一章的短读数；强 = 涨色、弱 = 跌色、震荡 = 中性", () => {
  // 沉浸式顶栏每个场景的读数和信息流章节导航上的短读数是注册表里的同一条规则
  const r: FeedReadings = { ...EMPTY_READINGS, upShare: 0.856, breadthLabel: "普涨", moneyMedian: 3.2, highest: 5, topTheme: "人形机器人", topThemeCount: 39 };
  assert.deepEqual(SCENES.filter(s => s.section).map(s => sectionReadout(s.section!, r).short),
    ["普涨 86%", "中位 +3.20%", "最高 5 板", "人形机器人 39", "", ""]);
  assert.deepEqual(SCENES.filter(s => s.section).map(s => s.section), REVIEW_SECTION_META.map(s => s.id), "场景 1–6 和信息流 6 章一一对应");
  assert.deepEqual([0.86, 0.55, 0.5, 0.45, 0.44, 0.1].map(v => marketTone(v)), ["strong", "strong", "neutral", "neutral", "weak", "weak"]);
  assert.deepEqual([marketTone(null, "普涨"), marketTone(null, "冰点"), marketTone(null, "中性"), marketTone(undefined)], ["strong", "weak", "neutral", "neutral"]);
});

test("总览摘要格的版式：晋级漏斗行高固定、靠上排；首封时段分布用低饱和强调色的细柱，不用近白色大色块", () => {
  const css = fs.readFileSync(new URL("../src/verticals/finance/immersive/immersive.css", import.meta.url), "utf8");
  const rule = (selector: string) => css.match(new RegExp(`\\${selector} \\{([^}]*)\\}`))?.[1] ?? "";
  assert.match(rule(".imm-funnel"), /justify-content: flex-start/);
  assert.doesNotMatch(rule(".imm-funnel"), /space-between/);
  assert.match(rule(".imm-funnel-row"), /flex: none; height: 32px/);
  assert.match(rule(".imm-slot-bar"), /background: hsl\(var\(--accent\) \/ \.3\)/);
  assert.match(rule(".imm-slot-bar"), /max-width: 28px/);
  assert.doesNotMatch(rule(".imm-slot-bar"), /--text-1/);
  assert.match(rule(".imm-slots"), /max-height: 132px/, "柱子高度封顶，不随面板拉高");
  const overview = fs.readFileSync(new URL("../src/verticals/finance/immersive/overview.tsx", import.meta.url), "utf8");
  assert.match(overview, /className="imm-funnel"/);
});

test("矮屏（1280×720 这类）：两条通栏加两行等分的场景分两屏，格子不被压到一百多像素；别的场景照栅格排", async () => {
  const { sceneMode } = await import("../src/verticals/finance/immersive/sceneState.ts");
  const fr = "minmax(0, 1fr)";
  const pagesOf = (rows: string, mode: "grid" | "short" | "paged") => (sceneMode({ rows }, mode) === "grid" ? 1 : pageTiles([1, 1, 1, 1, 1, 2].map((priority, i) => ({ key: `t${i}`, priority }))).length);
  const cramped = `auto auto ${fr} ${fr}`;
  assert.equal(sceneMode({ rows: cramped }, "short"), "paged");
  assert.equal(sceneMode({ rows: cramped }, "grid"), "grid", "屏够高时不分");
  assert.equal(sceneMode({ rows: cramped }, "paged"), "paged");
  for (const rows of [`${fr} ${fr}`, `auto ${fr}`, `auto ${fr} ${fr}`, `auto auto ${fr}`]) {
    assert.equal(sceneMode({ rows }, "short"), "grid", rows);
    assert.equal(pagesOf(rows, "short"), 1);
    assert.equal(pagesOf(rows, "paged"), 2);
  }
  assert.equal(pagesOf(cramped, "short"), 2);
  assert.equal(pagesOf(cramped, "grid"), 1);
});

test("今日看板的 9 个场景在矮屏上：只有「盘中读数」（两条通栏）分两屏", async () => {
  const { sceneMode } = await import("../src/verticals/finance/immersive/sceneState.ts");
  const { TODAY_SCENES } = await import("../src/verticals/finance/shortline/todayBoard.ts");
  assert.deepEqual(TODAY_SCENES.filter(s => sceneMode(s, "short") === "paged").map(s => s.title), ["盘中读数"]);
  assert.ok(TODAY_SCENES.every(s => sceneMode(s, "grid") === "grid"));
});
