import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import { THEME_CHAPTERS, THEME_OVERVIEW, THEME_PANELS, THEME_SCENES, themeBoardIssues } from "../src/verticals/finance/shortline/themeBoard.ts";
import { landscapeReadout, sealClock, strengthRows, themeChapterReadout } from "../src/verticals/finance/shortline/themeReadings.ts";
import { canGoBack, exitHref, immersiveHref, mountedScenes, sceneFromSearch, sceneOffset, sceneReducer, initialImmersive } from "../src/verticals/finance/immersive/sceneState.ts";
import { THEME_ROUTE } from "../src/verticals/finance/immersive/themeRoute.ts";

const data = JSON.parse(readFileSync(new URL("./fixtures/shortline-2026-10-09.json", import.meta.url), "utf8"));
const rows = data.rotation.rotation.themes;
const tree = data.themes.tree.themes;
const done = (result: unknown) => ({ state: "done", result, status: "ok", why: "" });

test("题材面板注册表：每个面板恰好落在 1–3 场景的一个格子里、排进信息流的一个位置，格子不重叠", () => {
  assert.deepEqual(themeBoardIssues(), []);
  assert.deepEqual(THEME_SCENES.map(s => s.title), ["总览", "题材轮动", "题材详情", "消息与预期"]);
  for (const p of THEME_PANELS) {
    assert.ok(p.scene >= 1 && p.scene <= 3, p.id);
    assert.ok(["hero", "rail", "chapter"].includes(p.feed.at), p.id);
  }
  // 右栏每一章都有面板；总览只是摘要视图，指向的都是注册表里的面板
  for (const c of THEME_CHAPTERS) assert.ok(THEME_PANELS.some(p => p.feed.at === "chapter" && p.feed.chapter === c.id), c.id);
  assert.ok(THEME_OVERVIEW.every(t => THEME_PANELS.some(p => p.id === t.panel)));
  // 自检真能发现问题
  const broken = [...THEME_PANELS, { ...THEME_PANELS[1]!, id: "dup", grid: { col: 1, row: 2, colSpan: 2, rowSpan: 1 } }];
  assert.match(themeBoardIssues(broken).join("\n"), /dup 和 rotation 重叠/);
});

test("题材看板的场景 = 注册表：1–3 场景的格子一个不落，总览格子都能放大到原面板", async () => {
  await withRenderer(async r => {
    const { THEME_SCENE_DEFS } = await r.load("/src/verticals/finance/immersive/ThemeImmersive.tsx");
    const keys = (THEME_SCENE_DEFS as { id: number; tiles: { key: string; focusId: string | null }[] }[]).filter(s => s.id > 0).flatMap(s => s.tiles.map(t => t.key)).sort();
    assert.deepEqual(keys, THEME_PANELS.map(p => p.id).sort());
    const overview = THEME_SCENE_DEFS[0].tiles as { key: string; focusId: string | null }[];
    assert.deepEqual(overview.map(t => t.key), THEME_OVERVIEW.map(t => t.key));
    assert.ok(overview.filter(t => t.key !== "ov-landscape").every(t => t.focusId));
  });
});

test("题材格局一句话：主线、次线、新出现、回流按轮动状态拼，缺数的段不写", () => {
  const r = landscapeReadout(rows, tree);
  assert.equal(r.sentence, "12 个题材有涨停；主线 固态电池 4 只（连续 4 天），次线 AI漫剧 4 只；新出现 微短剧；回流 7 个。");
  assert.equal(r.short, "固态电池 4");
  assert.deepEqual(r.stats.map(s => `${s.label} ${s.text}`), ["有涨停题材 12 个", "主线 固态电池 4", "最高板 4 板", "持续 ≥2 天 4 个"]);
  // 前一交易日有、当日没有 = 退下
  const fading = rows.map((t: { today: number; series: number[] }, i: number) => i === 0 ? { ...t, today: 0, series: [...t.series.slice(0, -1), 0] } : t);
  assert.match(landscapeReadout(fading, null).sentence, /退下 1 个/);
  // 只有事件树：用事件树的只数和状态
  assert.match(landscapeReadout(null, tree).sentence, /^6 个题材有涨停；主线 固态电池 4 只（延续）/);
  assert.deepEqual(landscapeReadout(null, null), { sentence: "", short: "", stats: [] }, "都没取到就什么都不写，不写成 0 个");
});

test("题材强度与章节读数：事件树优先，没有就用矩阵；首封写成 hh:mm；没写预期明说", () => {
  assert.deepEqual(strengthRows(rows, tree, 2).map(s => `${s.tag} ${s.count} ${s.note}`), ["固态电池 4 延续 · 最高 4 板", tree[1].tag + " " + tree[1].limit_up + " " + strengthRows(rows, tree, 2)[1]!.note]);
  assert.equal(strengthRows(rows, null, 3).map(s => s.note).join("|"), "连续 4 天|隔 1 天回流|连续 3 天");
  assert.equal(sealClock("092500"), "09:25");
  assert.equal(sealClock(null), null);
  const node = tree[0];
  const input = { node, count: null, highest: null, status: "连续 4 天", members: node.members, reasons: 2, expectation: null };
  assert.equal(themeChapterReadout("trend", input).sentence, "涨停 4 只（首板 1、连板 3），最高 4 板，连续 4 天。");
  assert.deepEqual(themeChapterReadout("trend", input).stats.map(s => s.label), ["涨停", "最高板", "炸板", "延续率"]);
  assert.equal(themeChapterReadout("members", input).sentence, `${node.members.length} 只涨停样本，最高 4 板 ${node.members[0].name}，最早首封 09:25。`);
  assert.equal(themeChapterReadout("drivers", input).sentence, `${node.members.length} 只里 2 只写了涨停原因。`);
  assert.equal(themeChapterReadout("outlook", input).short, "未写");
  assert.equal(themeChapterReadout("outlook", { ...input, expectation: "看分歧转一致" }).short, "已写");
  assert.deepEqual(themeChapterReadout("trend", { ...input, node: null }), { sentence: "", short: "", stats: [] }, "没有只数不编");
});

test("题材看板的地址：带着题材进出，在看板里换了题材退出就回题材页的那个题材；场景数按 4 个算", () => {
  assert.equal(immersiveHref("?date=2026-10-09&theme=固态电池&x=1", 0, THEME_ROUTE), "/shortline/themes/immersive?date=2026-10-09&theme=%E5%9B%BA%E6%80%81%E7%94%B5%E6%B1%A0&scene=0");
  assert.equal(exitHref("?theme=AI漫剧&scene=2", THEME_ROUTE), "/shortline/themes?theme=AI%E6%BC%AB%E5%89%A7");
  assert.equal(canGoBack({ from: "/shortline/themes?theme=固态电池" }, "?theme=固态电池&scene=1", THEME_ROUTE), true);
  assert.equal(canGoBack({ from: "/shortline/themes?theme=固态电池" }, "?theme=AI漫剧&scene=1", THEME_ROUTE), false);
  assert.equal(canGoBack({ from: "/shortline" }, "?scene=1", THEME_ROUTE), false, "从别的页面进来的不后退");
  const reduce = sceneReducer(4);
  assert.equal(reduce(initialImmersive(0), { type: "prev" }).scene, 3);
  assert.equal(reduce(initialImmersive(3), { type: "next" }).scene, 0);
  assert.equal(reduce(initialImmersive(0), { type: "goto", scene: 5 }).scene, 0, "题材看板没有场景 5");
  assert.equal(sceneFromSearch("?scene=5", 4), 0);
  assert.deepEqual(mountedScenes(0, null, 4), [0, 1, 3]);
  assert.equal(sceneOffset(3, 0, 4), -1);
});

test("格局条和强度条画出事实读数，点题材名切换；驱动线索先列 8 条再展开", async () => {
  await withRenderer(async r => {
    const { LandscapeBand, StrengthBars, DriversList } = await r.load("/src/verticals/finance/shortline/themeBoardPanels.tsx");
    const { MemoryRouter } = await r.load("react-router-dom");
    const routed = (props: object) => r.html(() => createElement(MemoryRouter, null, createElement(DriversList, props)), {});
    const readout = landscapeReadout(rows, tree);
    const band = textOf(r.html(LandscapeBand, { readout, loading: false, strength: strengthRows(rows, tree), selected: "固态电池" }));
    assert.match(band, /题材格局 12 个题材有涨停；主线 固态电池 4 只/);
    assert.match(band, /固态电池 4 AI漫剧 4/, "信息流格局条右侧列前几名题材");
    const board = textOf(r.html(LandscapeBand, { readout, loading: false, variant: "board" }));
    assert.match(board, /有涨停题材 12 个 主线 固态电池 4 最高板 4 板/, "看板里读数单列");
    const empty = textOf(r.html(LandscapeBand, { readout: landscapeReadout(null, null), loading: false }));
    assert.match(empty, /题材格局没取到/);
    const bars = r.html(StrengthBars, { rows: strengthRows(rows, tree), selected: "固态电池", loading: false });
    assert.match(bars, /aria-pressed="true"[^>]*>.*?固态电池/);
    const members = Array.from({ length: 10 }, (_, i) => ({ code: `60000${i}`, name: `样本${i}`, boards: 10 - i, first_seal: null }));
    const desk = { detail: { members, reasons: new Map(members.map(m => [m.code, `原因${m.code}`])) }, name: "测试题材", date: data.date, ladder: done({}) };
    const list = textOf(routed({ desk }));
    assert.match(list, /样本0 10板 原因600000/);
    assert.doesNotMatch(list, /样本9/);
    assert.match(list, /展开全部 10 条/);
    assert.match(textOf(routed({ desk, variant: "board" })), /样本9/, "看板格里全部摊开（格子自己滚）");
  });
});
