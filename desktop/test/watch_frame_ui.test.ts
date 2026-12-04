import test from "node:test";
import assert from "node:assert/strict";
import { createElement, type ReactNode } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import { TODAY_PANELS } from "../src/verticals/finance/shortline/todayBoard.ts";
import { defaultItems, defaultTemplate } from "../src/verticals/finance/shortline/watch/templates.ts";
import { selectStock, selectTheme } from "../src/verticals/finance/shortline/watch/link.ts";
import { snapshotSource } from "../src/verticals/finance/shortline/watch/replay.ts";

const DIR = "/src/verticals/finance/shortline/watch";
const noop = () => {};

async function app(run: (x: { wrap: (node: ReactNode) => string; text: (node: ReactNode) => string; load: (path: string) => Promise<any> }) => Promise<void>) {
  await withRenderer(async r => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { QueryClient, QueryClientProvider } = await r.load("@tanstack/react-query");
    const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
    const client = new QueryClient();
    const wrap = (node: ReactNode) => r.html(() => createElement(QueryClientProvider, { client }, createElement(MemoryRouter, {}, createElement(AiPageProvider, {}, node))), {});
    await run({ wrap, text: node => textOf(wrap(node)), load: p => r.load(p) });
  });
}

test("模版条：平时是模版下拉、编辑模版、新建模版，右侧放数据状态条", async () => {
  await app(async ({ wrap, load }) => {
    const { TemplateBar } = await load(`${DIR}/WatchBoardView.tsx`);
    const html = wrap(createElement(TemplateBar, { aside: createElement("span", {}, "上午连续竞价 10:31:07") }));
    const text = textOf(html);
    assert.match(text, /默认模版 编辑模版 新建模版 上午连续竞价 10:31:07/);
    assert.match(html, /aria-label="当前模版"/);
    assert.doesNotMatch(text, /添加面板|完成/, "不在编辑态时不出编辑工具");
  });
});

test("面板库：注册表里的面板全在，写说明和已添加几个；每套只放一个的加过了不能再加", async () => {
  await app(async ({ wrap, load }) => {
    const { PanelLibrary } = await load(`${DIR}/WatchBoardView.tsx`);
    const items = defaultItems().filter(it => it.panel !== "vane");
    const html = wrap(createElement(PanelLibrary, { items, onAdd: noop, onClose: noop }));
    const text = textOf(html);
    assert.match(text, new RegExp(`面板库 共 ${TODAY_PANELS.length} 个面板 · 这套模版里放了 ${items.length} 个`));
    for (const p of TODAY_PANELS) {
      assert.ok(text.includes(p.title), p.title);
      assert.ok(text.includes(p.desc), `${p.id} 的说明`);
    }
    assert.match(text, /昨日风向标 未添加/);
    assert.match(text, /综合排名 已添加 1 个/);
    const status = TODAY_PANELS.find(p => p.id === "status")!;
    assert.match(text, new RegExp(`${status.title} 已添加 1 个 · 每套一个`));
    assert.match(html, new RegExp(`<button[^>]*disabled=""[^>]*aria-label="添加${status.title}"|<button[^>]*aria-label="添加${status.title}"[^>]*disabled=""`));
    assert.doesNotMatch(html, /<button[^>]*disabled=""[^>]*aria-label="添加昨日风向标"/);
  });
});

test("面板外框：标题、联动编号下拉（不联动 / 1–9）、同编号选中的个股和题材；选中态的样式圈住这一格里对应的元素；编辑态多出删除", async () => {
  await app(async ({ wrap, load }) => {
    const { BoardPanel } = await load(`${DIR}/WatchBoardView.tsx`);
    const meta = TODAY_PANELS.find(p => p.id === "ranks")!;
    const item = defaultItems().find(it => it.panel === "ranks")!;
    const selection = selectTheme(selectStock({}, 1, { code: "600001", name: "甲股份" }), 1, "机器人")["1"]!;
    const link = { group: 1, selection, pickStock: noop, pickTheme: noop };
    const body = createElement("a", { "data-stock-link": "600001" }, "甲股份");
    const html = wrap(createElement(BoardPanel, { item, meta, editing: false, link, onLink: noop, onRemove: noop }, body));
    const text = textOf(html);
    assert.match(text, /综合排名 甲股份 · 机器人 不联动 1 2 3 4 5 6 7 8 9/);
    assert.match(html, /aria-label="综合排名的联动编号"/);
    assert.match(html, /<option value="1" selected="">1<\/option>/);
    assert.match(html, /\[data-watch-panel="ranks"\] \[data-stock-link="600001"\] \{/);
    assert.match(html, /\[data-watch-panel="ranks"\] \[data-theme-link="机器人"\] \{/);
    assert.doesNotMatch(html, /aria-label="删除综合排名"/);
    const editing = wrap(createElement(BoardPanel, { item, meta, editing: true, link, onLink: noop, onRemove: noop }, body));
    assert.match(editing, /aria-label="删除综合排名"/);
    assert.match(editing, /data-drag-handle="true"/);
    // 不联动：没有选中态，也不显示选中的东西
    const off = wrap(createElement(BoardPanel, { item: { ...item, link: 0 }, meta, editing: false, link: { ...link, group: 0 }, onLink: noop, onRemove: noop }, body));
    assert.doesNotMatch(off, /<style>/);
    assert.doesNotMatch(textOf(off), /甲股份 · 机器人/);
    assert.match(off, /<option value="0" selected="">不联动<\/option>/);
  });
});

test("题材名：所在面板有联动编号时是可点的按钮并带选中标记，没有联动时是普通文字", async () => {
  await app(async ({ wrap, load }) => {
    const { ThemeTag, WatchPanelLinkContext } = await load(`${DIR}/WatchData.tsx`);
    const selection = selectTheme({}, 2, "机器人")["2"]!;
    const on = wrap(createElement(WatchPanelLinkContext.Provider, { value: { group: 2, selection, pickStock: noop, pickTheme: noop } },
      createElement(ThemeTag, { tag: "机器人" }), createElement(ThemeTag, { tag: "固态电池" })));
    assert.match(on, /<button[^>]*data-theme-link="机器人"[^>]*aria-pressed="true"/);
    assert.match(on, /<button[^>]*data-theme-link="固态电池"[^>]*aria-pressed="false"/);
    const off = wrap(createElement(ThemeTag, { tag: "机器人" }));
    assert.doesNotMatch(off, /<button/);
    assert.equal(textOf(off), "机器人");
  });
});

test("看板：按模版把面板一格一格画出来；空模版写怎么加面板", async () => {
  await app(async ({ wrap, load }) => {
    const { WatchBoardView } = await load(`${DIR}/WatchBoardView.tsx`);
    const { WatchDataProvider, EMPTY_WATCH } = await load(`${DIR}/WatchData.tsx`);
    const t = defaultTemplate("t");
    const html = wrap(createElement(WatchDataProvider, { value: EMPTY_WATCH }, createElement(WatchBoardView, { template: t })));
    for (const p of TODAY_PANELS) assert.match(html, new RegExp(`data-panel="${p.id}"`), `${p.id} 画出来了`);
    assert.match(html, /aria-label="看板 · 默认模版"/);
    const text = textOf(html);
    for (const p of TODAY_PANELS.filter(x => !x.bare)) assert.ok(text.includes(p.title), `${p.title} 的面板头`);
    const empty = textOf(wrap(createElement(WatchDataProvider, { value: EMPTY_WATCH }, createElement(WatchBoardView, { template: { ...t, items: [] } }))));
    assert.match(empty, /这套模版里还没有面板。 点「编辑模版」添加面板。/);
  });
});

const slot = (s: string, saved: boolean) => ({ slot: s, window_end: s, state: saved ? "saved" : "missing", reason: null, snapshot: saved ? { slot: s } : null });
const INTRADAY = { date: "2026-12-02", today: false, trading_day: true, slots: [slot("09:35", true), slot("10:00", true), slot("15:00", false)], auction: null, auction_reason: null,
  checks: { set_date: null, items: [] }, warnings: [], gaps: [], basis_labels: {}, source: "", generated_at: "" } as any;

test("回放条：播放 / 暂停、回到开头、1× 2× 4×、当前回放时刻、时间轴、回放源、退出", async () => {
  await app(async ({ wrap, load }) => {
    const { ReplayBarView } = await load(`${DIR}/ReplayBar.tsx`);
    const replay = { date: "2026-12-02", minute: 635, clock: "10:35", source: snapshotSource(INTRADAY), channels: ["intraday"], pinned: false };
    const props = { replay, playing: false, speed: 2, pos: 70, onToggle: noop, onRestart: noop, onSpeed: noop, onSeek: noop, onExit: noop };
    const html = wrap(createElement(ReplayBarView, props));
    const text = textOf(html);
    assert.match(text, /回放 1× 2× 4× 12-02 10:35 09:25 10:30 11:30 14:00 15:00 2 个时点快照 退出回放/);
    assert.match(html, /aria-label="播放"/);
    assert.match(html, /aria-label="回到开头"/);
    assert.match(html, /type="range"[^>]*min="0"[^>]*max="245"[^>]*value="70"|type="range"[^>]*value="70"/);
    assert.match(html, /aria-valuetext="10:35"/);
    const playing = wrap(createElement(ReplayBarView, { ...props, playing: true, pos: 126, replay: { ...replay, pinned: true, source: null } }));
    assert.match(playing, /aria-label="暂停"/);
    assert.match(textOf(playing), /13:01/, "午休跳过：11:30 的下一分钟是 13:01");
    assert.match(textOf(playing), /正在取回放数据 回到今天/);
  });
});

test("回放不支持的面板：原地写「这块不支持回放」和原因；支持的照常画", async () => {
  await app(async ({ text, load }) => {
    const { WatchPanelView } = await load(`${DIR}/panelViews.tsx`);
    const { WatchDataProvider, EMPTY_WATCH } = await load(`${DIR}/WatchData.tsx`);
    const { PanelVariantContext } = await load("/src/verticals/finance/review/panelVariant.ts");
    const source = snapshotSource(INTRADAY);
    const frame = source.frameAt(635)!;
    const data = { ...EMPTY_WATCH, mode: "replay", r: frame.intraday, intraday: { state: "done", r: frame.intraday }, stage: "live",
      replay: { date: "2026-12-02", minute: 635, clock: "10:35", source, channels: source.channels, pinned: false } };
    const panel = (id: string, variant: "feed" | "board") => text(createElement(WatchDataProvider, { value: data },
      createElement(PanelVariantContext.Provider, { value: variant }, createElement(WatchPanelView, { id, variant }))));
    assert.equal(panel("ranks", "board"), "这块不支持回放 回放的记录里没有涨跌分布、题材和排名。");
    assert.equal(panel("alerts", "board"), "这块不支持回放 回放的记录里没有个股报价与异动。");
    assert.match(panel("ranks", "feed"), /^综合排名 这块不支持回放/, "信息流里自己带标题");
    assert.match(panel("close", "board"), /这块不支持回放 .+。/);
    assert.doesNotMatch(panel("plan", "board"), /不支持回放/, "只要时点快照的面板照常画");
  });
});

test("页头工具：形态切换、数据状态条、回放、折叠导航、全屏、分享截图都有可读的名字", async () => {
  await app(async ({ wrap, load }) => {
    const T = await load(`${DIR}/Toolbar.tsx`);
    const html = wrap(createElement("div", {},
      createElement(T.FormSwitch, { value: "board", onChange: noop }),
      createElement(T.DataStatus, { status: { kind: "live", text: "上午连续竞价 10:31:07" } }),
      createElement(T.ReplayButton, { on: false, onClick: noop }),
      createElement(T.CollapseButton, { on: false, onChange: noop }),
      createElement(T.FullscreenButton, {}),
      createElement(T.CaptureButton, { target: { current: null }, parts: ["盯盘"] })));
    const text = textOf(html);
    assert.match(text, /信息流 看板 上午连续竞价 10:31:07 回放/);
    for (const name of ["折叠导航", "全屏", "分享截图"]) assert.match(html, new RegExp(`(aria-label|title)="[^"]*${name}`), name);
  });
});

test("盯盘页：默认是信息流；指定看板形态时画模版条和看板；全屏看板的入口写 9 个场景", async () => {
  await app(async ({ wrap, load }) => {
    const { Watch } = await load("/src/verticals/finance/pages/Watch.tsx");
    const feed = textOf(wrap(createElement(Watch, { date: null, stage: "live", form: "feed" })));
    assert.match(feed, /盯盘 信息流 看板 回放/);
    assert.doesNotMatch(feed, /编辑模版/);
    const html = wrap(createElement(Watch, { date: null, stage: "live", form: "board" }));
    const board = textOf(html);
    assert.match(board, /默认模版 编辑模版 新建模版 正在取行情/);
    assert.match(html, /data-panel="liveLadder"/);
    assert.match(html, /9 个场景/);
  });
});
