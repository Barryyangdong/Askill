import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { withRenderer } from "./helpers/render.ts";
import {
  GRID_COLUMNS, PANEL_META, REVIEW_SECTION_META, SCENES, feedUnitsOf, panelsOfScene, registryIssues, type PanelMeta,
} from "../src/verticals/finance/review/panelRegistry.ts";

const read = (path: string) => fs.readFileSync(new URL(`../src/verticals/finance/${path}`, import.meta.url), "utf8");

test("面板注册表：每个面板恰好属于 1–6 场景之一，格子不重叠、不越界，段和场景对得上", () => {
  assert.deepEqual(registryIssues(), []);
  assert.equal(new Set(PANEL_META.map(p => p.id)).size, PANEL_META.length, "id 不重复");
  for (const p of PANEL_META) {
    assert.ok([1, 2, 3, 4, 5, 6].includes(p.scene), `${p.id} 在 1–6 场景里`);
    assert.ok([1, 2, 3].includes(p.priority), `${p.id} 有优先级`);
    assert.ok(p.title.trim(), `${p.id} 有标题`);
  }
  // 1–6 的并集 = 全部面板（没有取舍），且没有面板同时出现在两个场景
  const covered = [1, 2, 3, 4, 5, 6].flatMap(scene => panelsOfScene(scene as 1).map(p => p.id));
  assert.deepEqual([...covered].sort(), PANEL_META.map(p => p.id).sort());
  assert.equal(panelsOfScene(0).length, 0, "总览只放摘要视图，不占注册表里的面板");
  // 每个场景都有内容，12 列栅格
  for (const scene of SCENES.filter(s => s.id !== 0)) {
    const panels = panelsOfScene(scene.id);
    assert.ok(panels.length >= 5, `${scene.title} 至少 5 个面板`);
    assert.ok(panels.some(p => p.priority === 1), `${scene.title} 有核心面板`);
    assert.ok(panels.every(p => p.grid.col + p.grid.colSpan - 1 <= GRID_COLUMNS));
    assert.equal(REVIEW_SECTION_META.find(s => s.id === scene.section)?.title, scene.title, "场景和信息流的段同名");
  }
  assert.deepEqual(SCENES.map(s => s.title), ["总览", "市场全景", "短线情绪", "涨停与接力", "题材与资金", "风险与验证", "市场背景"]);
});

test("面板注册表：自检能发现重叠、越界和落在总览的面板", () => {
  const base = PANEL_META.filter(p => p.scene === 6);
  const clone = (patch: Partial<PanelMeta>): PanelMeta => ({ ...base[0]!, id: "x", ...patch });
  assert.match(registryIssues([...base, clone({ grid: base[1]!.grid })]).join("；"), /重叠/);
  assert.match(registryIssues([...base, clone({ grid: { col: 11, row: 1, colSpan: 4, rowSpan: 1 } })]).join("；"), /列越界/);
  assert.match(registryIssues([...base, clone({ grid: { col: 1, row: 6, colSpan: 1, rowSpan: 3 } })]).join("；"), /行越界/);
  assert.match(registryIssues([clone({ scene: 0 as never })]).join("；"), /不在 1–6 场景里/);
  assert.match(registryIssues([...base, { ...base[0]! }]).join("；"), /重复的面板/);
});

test("盘面页渲染的面板集合 == 注册表：6 段版面从注册表派生，每个面板都接了组件", async () => {
  await withRenderer(async r => {
    const { REVIEW_SECTIONS, sectionIssues, COVERED } = await r.load("/src/verticals/finance/review/sections.tsx");
    const { REVIEW_PANELS, ORPHAN_VIEWS } = await r.load("/src/verticals/finance/review/panels.tsx");
    const { SCENE_DEFS } = await r.load("/src/verticals/finance/immersive/scenes.tsx");
    type Block = { key: string; panels: string[]; render: unknown };
    type Section = { id: string; title: string; blocks: Block[] };
    const sections = REVIEW_SECTIONS as Section[];
    // 信息流：段的顺序、每段画的面板（按块合并后）和注册表一致
    assert.deepEqual(sections.map(s => s.id), REVIEW_SECTION_META.map(s => s.id));
    const rendered = sections.flatMap(s => s.blocks.flatMap(b => b.panels));
    assert.deepEqual(rendered, PANEL_META.map(p => p.id), "信息流画的面板 = 注册表（顺序也一致）");
    for (const s of sections) {
      // 分块只有一份：6 段的块 = 信息流版面 FEED_UNITS 的块（局部视图由主体面板画，不单列）
      assert.deepEqual(s.blocks.map(b => `${s.id}.${b.key}`), feedUnitsOf(s.id as "market").filter(u => !u.part).map(u => u.id));
      for (const b of s.blocks) assert.equal(typeof b.render, "function");
    }
    assert.deepEqual(sectionIssues(), [], "合成版式和插槽覆盖的键都在 FEED_UNITS 里");
    assert.deepEqual(Object.keys(COVERED as object).sort(), ["emotion.cycle", "emotion.loss", "emotion.matrix", "emotion.premium", "relay.firstboard", "relay.system", "risk.check"]);
    // 不是面板的块只有两条：数据不全的提示、看今日盘中的链接
    assert.deepEqual(sections.flatMap(s => s.blocks.filter(b => b.panels.length === 0).map(b => `${s.id}.${b.key}`)), ["market.notices", "market.live"]);
    // 组件表和注册表一一对应
    assert.deepEqual((REVIEW_PANELS as { id: string }[]).map(p => p.id), PANEL_META.map(p => p.id));
    assert.deepEqual(ORPHAN_VIEWS, []);
    for (const p of REVIEW_PANELS as { id: string; component: unknown }[]) assert.equal(typeof p.component, "function", `${p.id} 有组件`);
    // 沉浸式：1–6 场景的格子就是注册表里的面板；总览的每个摘要格都指回注册表里的某个面板
    type Tile = { key: string; focusId: string | null };
    const scenes = SCENE_DEFS as { id: number; tiles: Tile[] }[];
    assert.equal(scenes.length, 7);
    assert.deepEqual(scenes.filter(s => s.id > 0).flatMap(s => s.tiles.map(t => t.key)).sort(), PANEL_META.map(p => p.id).sort());
    const ids = new Set(PANEL_META.map(p => p.id));
    for (const t of scenes[0]!.tiles) assert.ok(t.focusId === null || ids.has(t.focusId), `总览 ${t.key} 指向注册表里的面板`);
    assert.deepEqual(scenes[0]!.tiles.map(t => t.key), ["ov-conclusion", "ov-band", "ov-intraday", "ov-ladder", "ov-themes", "ov-funnel", "ov-events", "ov-feedback"]);
  });
});

test("版面文件不再各自列面板：sections 只从注册表拿，盘面页的块组件都登记在 panels.tsx", () => {
  const sections = read("review/sections.tsx");
  assert.match(sections, /feedUnitsOf\(id\)/);
  assert.doesNotMatch(read("review/panelRegistry.ts"), /feedBlock/, "注册表不再另记一套信息流分组");
  assert.match(sections, /REVIEW_SECTION_META\.map/);
  // 信息流和沉浸式也都读注册表：信息流按 FEED_UNITS 排、章节读数走 sectionReadout；沉浸式顶栏的场景读数同一条规则
  const board = read("shortline/ReviewBoard.tsx");
  assert.match(board, /feedUnitsOf\(section\)/);
  assert.match(board, /sectionReadout\(id, readings\)/);
  assert.match(read("immersive/ImmersiveReview.tsx"), /sectionReadout\(s\.section, readings\)/);
  assert.ok(!fs.existsSync(new URL("../src/verticals/finance/review/feedMeta.ts", import.meta.url)), "信息流不再有自己的一份面板元数据");
  const panels = read("review/panels.tsx");
  // 盘面页用到的每个面板组件，注册表的组件表里都有
  for (const name of ["MetricBand", "ReviewIndexIntraday", "ReviewLimitTrend", "IndexQuotes", "BreadthCard", "ReviewSentimentRhythm", "CycleCard",
    "MoneyEffectCard", "ConsecPremiumCard", "Matrix", "LossEffectSection", "LadderBoard", "FirstBoardPanel", "ReviewBoardMetrics", "LianbanTable",
    "SealQualitySection", "BoardSystemSection", "ReviewBrokenPool", "ThemeTreeView", "tiersCard", "Themes", "fundsCards", "ReviewDragon",
    "ReviewAbnormalAlerts", "Ledger", "ReviewCheckSummary", "BackgroundCharts", "GlobalSnapshot"]) {
    assert.ok(panels.includes(name), `panels.tsx 登记了 ${name}`);
  }
  // 复盘页塞进各段的今日情绪块（TodayTab 的各 section）用到的组件也都在
  const today = read("shortline/TodayTab.tsx");
  for (const [, name] of today.matchAll(/<(CycleCard|MoneyEffectCard|ConsecPremiumCard|Matrix|LossEffectSection|SealQualitySection|BoardSystemSection|ThemeTreeView|Themes|Ledger)\b/g)) {
    assert.ok(panels.includes(name!), `今日情绪里的 ${name} 在注册表里`);
  }
});
