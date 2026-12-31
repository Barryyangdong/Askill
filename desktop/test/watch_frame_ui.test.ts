import test from "node:test";
import assert from "node:assert/strict";
import { createElement, type ReactNode } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import { TODAY_PANELS, TODAY_SCENES } from "../src/verticals/finance/shortline/todayBoard.ts";
import { addPanel, defaultItems, defaultTemplate } from "../src/verticals/finance/shortline/watch/templates.ts";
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

test("只有内置看板时页头不重复显示名称，更多菜单也能打开模板管理", async () => {
  await app(async ({ wrap, load }) => {
    const { TemplateBar, TemplatePicker } = await load(`${DIR}/WatchBoardView.tsx`);
    const html = wrap(createElement(TemplatePicker, { onOpenChange: noop }));
    assert.equal(textOf(html), "自定义面板");
    assert.match(html, /role="group" aria-label="看板模板"/);
    assert.doesNotMatch(html, /<select|当前模版/);
    assert.match(html, /aria-label="管理模板" aria-haspopup="dialog"/);
    const T = await load(`${DIR}/Toolbar.tsx`);
    const { useTemplateActions } = await load(`${DIR}/WatchBoardView.tsx`);
    const Menu = () => createElement(T.WatchMoreMenu, { onCollapse: noop, capture: { target: { current: null }, parts: [] }, extra: useTemplateActions(noop), defaultOpen: true });
    assert.match(textOf(wrap(createElement(Menu, {}))), /^管理模板 切换、新建或整理盯盘模板 折叠导航/);
    assert.doesNotMatch(textOf(wrap(createElement(TemplateBar, {}))), /添加面板|完成/, "不在编辑态时不出编辑工具");
  });
});

test("模板菜单区分正在用和默认打开，保留旧版副本并解释差异", async () => {
  await app(async ({ wrap, load }) => {
    const { TemplateManager, TemplateButton } = await load(`${DIR}/TemplateManager.tsx`);
    const { useBoardStore } = await load(`${DIR}/stores.ts`);
    const builtin = { ...defaultTemplate("t"), id: "builtin", builtin: true, deck: true };
    const mine = { ...defaultTemplate("t"), id: "mine", name: "默认模版 副本", deck: true };
    // 服务端渲染通过 Zustand 的初始快照读取状态。
    const snapshot = useBoardStore.getInitialState();
    const backup = { ...snapshot };
    const render = (t: typeof mine) => {
      Object.assign(snapshot, { doc: { version: 1, templates: [builtin, t], defaultId: mine.id }, activeId: builtin.id, sync: "server" });
      return wrap(createElement(TemplateManager, { anchor: { current: null }, close: noop }));
    };
    try {
      const html = render(mine);
      assert.doesNotMatch(html, /<select/);
      assert.match(html, /aria-current="true" aria-label="切换到完整看板"/);
      assert.match(html, /aria-current="false" aria-label="切换到默认模版 副本"/);
      assert.match(textOf(html), /完整看板 内置.*默认模版 副本 默认.*旧版编辑或调整联动时可能自动生成.*配置与内置相同.*新建模板/);
      assert.match(textOf(render({ ...mine, deck: false })), /未显示首屏速览/);
      assert.match(textOf(render({ ...mine, items: [] })), /配置与内置不同/);
      assert.equal(textOf(wrap(createElement(TemplateButton, { open: false, onOpenChange: noop }))), "完整看板");
      assert.doesNotMatch(textOf(render({ ...mine, name: "竞价跟踪" })), /可能自动生成/);
    } finally { Object.assign(snapshot, backup); }
  });
});

test("编辑器展示全部已选面板、直接移位和撤销，清空后提供面板库与来源说明", async () => {
  await app(async ({ wrap, load }) => {
    const { WatchStudio } = await load(`${DIR}/WatchStudio.tsx`);
    const draft = defaultTemplate();
    const html = wrap(createElement(WatchStudio, { draft }));
    for (const meta of TODAY_PANELS.filter(p => !p.offDefault)) assert.ok(textOf(html).includes(meta.title), meta.id);
    for (const name of ["移到第几位", "置顶", "置底", "撤销", "重做", "一键精简", "保存为模板", "面板库", "显示首屏速览"]) assert.ok(html.includes(name), name);
    const empty = wrap(createElement(WatchStudio, { draft: { ...draft, items: [] } }));
    for (const meta of TODAY_PANELS) {
      assert.ok(textOf(empty).includes(meta.desc), meta.id);
      assert.ok(empty.includes('aria-label="添加' + meta.title + '"'), meta.title);
    }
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
    const base = defaultTemplate("t");
    // 默认版面不放「交易阶段与报价」（页头状态标里已有）；自己存过的模版里有它的照旧画出来
    assert.doesNotMatch(wrap(createElement(WatchDataProvider, { value: EMPTY_WATCH }, createElement(WatchBoardView, { template: base }))), /data-panel="status"/);
    const t = { ...base, items: addPanel(base.items, "status") };
    const html = wrap(createElement(WatchDataProvider, { value: EMPTY_WATCH }, createElement(WatchBoardView, { template: t })));
    for (const p of TODAY_PANELS) assert.match(html, new RegExp(`data-panel="${p.id}"`), `${p.id} 画出来了`);
    assert.match(html, /aria-label="看板 · 默认模版"/);
    const text = textOf(html);
    for (const p of TODAY_PANELS.filter(x => !x.bare)) assert.ok(text.includes(p.title), `${p.title} 的面板头`);
    const empty = textOf(wrap(createElement(WatchDataProvider, { value: EMPTY_WATCH }, createElement(WatchBoardView, { template: { ...t, items: [] } }))));
    assert.match(empty, /这套模版里还没有面板。 点「自定义面板」从面板库添加。/);
  });
});

const slot = (s: string, saved: boolean) => ({ slot: s, window_end: s, state: saved ? "saved" : "missing", reason: null, snapshot: saved ? { slot: s, date:"2026-12-02", captured_at:`2026-12-02T${s}:00+08:00` } : null });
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
      createElement(PanelVariantContext.Provider, { value: variant }, createElement(WatchPanelView, { id }))));
    assert.equal(panel("ranks", "board"), "这块不支持回放 回放的记录里没有涨跌分布、题材和排名。");
    assert.equal(panel("alerts", "board"), "这块不支持回放 回放的记录里没有个股报价与异动。");
    assert.match(panel("close", "board"), /这块不支持回放 .+。/);
    assert.doesNotMatch(panel("plan", "board"), /不支持回放/, "只要时点快照的面板照常画");
  });
});

test("页头工具：状态芯片、数据入口、回放、折叠导航、全屏、分享截图都有可读的名字；低频的三个也在「更多」菜单里", async () => {
  await app(async ({ wrap, load }) => {
    const T = await load(`${DIR}/Toolbar.tsx`);
    const html = wrap(createElement("div", {},
      createElement(T.WatchStatusChip, { chip: { tone: "live", text: "上午连续竞价 10:31:07" }, detail: createElement("p", {}, "每 3 秒刷新") }),
      createElement(T.DataInfoButton, { notes: 2, stale: 5, onClick: noop }),
      createElement(T.ReplayButton, { on: false, onClick: noop }),
      createElement(T.CollapseButton, { on: false, onChange: noop }),
      createElement(T.FullscreenButton, {}),
      createElement(T.CaptureButton, { target: { current: null }, parts: ["盯盘"] })));
    const text = textOf(html);
    assert.equal(text, "上午连续竞价 10:31:07 回放", "栏上只有一句状态和带字的主操作；详情、快捷键、说明都不常驻");
    assert.match(html, /aria-label="数据与口径，2 条提示"/);
    for (const name of ["折叠导航", "全屏", "分享截图"]) assert.match(html, new RegExp(`aria-label="[^"]*${name}`), name);
    // 状态详情点开才有
    assert.match(textOf(wrap(createElement(T.WatchStatusChip, { chip: { tone: "live", text: "上午连续竞价 10:31:07" }, detail: createElement("p", {}, "每 3 秒刷新"), defaultOpen: true }))), /上午连续竞价 10:31:07 每 3 秒刷新/);
    const menu = textOf(wrap(createElement(T.WatchMoreMenu, { onCollapse: noop, capture: { target: { current: null }, parts: ["盯盘"] }, defaultOpen: true })));
    assert.equal(menu, "折叠导航 藏起侧栏和页头，只留内容 Esc 展开 浏览器全屏 分享截图 存成 PNG，自动遮掉持仓金额、股数和盈亏");
  });
});

test("盯盘页：只有看板（信息流已去掉），打开就画模版条和看板；全屏看板的入口写 9 个场景", async () => {
  await app(async ({ wrap, load }) => {
    const { Watch } = await load("/src/verticals/finance/pages/Watch.tsx");
    const html = wrap(createElement(Watch, { date: null, stage: "live" }));
    assert.doesNotMatch(textOf(html), /信息流/);
    assert.match(textOf(html), /^盯盘 正在取行情 自定义面板 十分钟变化 回放 封盘 沉浸式/);
    assert.equal((html.match(/data-primary="true"/g) ?? []).length, 1, "页头只有一个主按钮");
    for (const name of ["数据与口径", "沉浸式", "更多", "刷新"]) assert.match(html, new RegExp(`aria-label="${name}"`), name);
    assert.match(html, /aria-label="语音：已关"|aria-label="语音（浏览器不支持语音）"/);
    assert.match(html, /role="toolbar" aria-label="盯盘工具"/);
    assert.doesNotMatch(textOf(html), /⇧F|Shift ?\+? ?F/, "快捷键不常驻在栏上");
    assert.match(html, /data-panel="liveLadder"/);
    // 全屏看板有几个场景写在沉浸式按钮的悬停提示里（平时不在页面上）
    assert.equal(TODAY_SCENES.length, 9);
  });
});

test("默认盯盘首屏在回填帧使用该帧的公开摘要，分档样本独立统计，无数据时让出空间", async () => {
  await app(async ({ text, load }) => {
    const { MarketDeck } = await load(`${DIR}/MarketDeck.tsx`);
    const { EMPTY_WATCH } = await load(`${DIR}/WatchData.tsx`);
    const data = { ...EMPTY_WATCH, mode: "replay", frame: null };
    assert.equal(text(createElement(MarketDeck, { data })), "");
    const frame = { rebuilt: true, breadth: { up: 888, down: 999, bins: [["up0", 30], ["flat", 2], ["down2", 14]] },
      themes: [{ level: 2, code: "sample", name: "样本题材", limit_up: null, pct: -1.27 }] };
    const reading = text(createElement(MarketDeck, { data: { ...data, frame } }));
    assert.match(reading, /分档 46 家/);
    assert.match(reading, /涨 30 平 2 跌 14/);
    assert.match(reading, /样本题材.*-1.27%.*—/);
    assert.doesNotMatch(reading, /888|999/);
    // 只有几只写了涨停原因：交代其余几只。一条都没有时这一格让给「指数强弱」，为什么没有写在下面「题材涨停」里
    const pool = (over: object) => text(createElement(MarketDeck, { data: { ...EMPTY_WATCH, board: { view: { themes: { data: { settled: false, total_limit_up: 14, reason_covered: 0, reason_note: "", themes: [], solo: [], ...over } }, breadth: {}, ranks: {}, vane: {} } } } }));
    assert.doesNotMatch(pool({ no_reason: "同花顺还没写今天的涨停原因，一般 9:40 前后有第一批，写出来自动补上。" }), /涨停归因/);
    assert.match(pool({ reason_covered: 2, themes: [{ tag: "算力", limit_up: 2, highest: 3, stocks: [] }] }), /算力\s*2\s*3板\s*另有 12 只还没写涨停原因/);
    assert.doesNotMatch(pool({ settled: true, reason_covered: 2, themes: [{ tag: "算力", limit_up: 2, highest: 3, stocks: [] }] }), /还没写/);
  });
});

test("无自选股的自建模板可查看我的股票和主动添加，回放不显示，浏览不改模板", async () => {
  await app(async ({ wrap, load }) => {
    const { TemplateBar } = await load(DIR + "/WatchBoardView.tsx");
    const { useBoardStore } = await load(DIR + "/stores.ts");
    const snapshot = useBoardStore.getState();
    const backup = { ...snapshot };
    const mine = { ...defaultTemplate("t"), id: "mine", builtin: false, items: defaultItems().filter(it => it.panel !== "watchStocks") };
    try {
      Object.assign(snapshot, {doc: {version: 1, templates: [mine], defaultId: mine.id}, activeId: mine.id, sync: "server"});
      const html = wrap(createElement(TemplateBar, {live: true}));
      assert.match(textOf(html), /当前模板未显示自选股.*我的股票.*添加自选股面板/);
      assert.ok(html.includes('href="/my-stocks?tab=watch"'));
      assert.doesNotMatch(textOf(wrap(createElement(TemplateBar, {live: false}))), /添加自选股面板/);
      assert.equal(snapshot.draft, null);
      assert.equal(mine.items.some(it => it.panel === "watchStocks"), false);
    } finally { Object.assign(snapshot, backup); }
  });
});
