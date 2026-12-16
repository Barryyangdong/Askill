import test from "node:test";
import assert from "node:assert/strict";
import { BOARD_COLS, TODAY_PANELS, todayBoardIssues } from "../src/verticals/finance/shortline/todayBoard.ts";
import {
  addItem, cellRect, clampItem, colWidthOf, collides, compact, gridHeight, layoutIssues, layoutRows, moveItem, nudgeItem, removeItem, resizeItem, snapCell, snapSize,
  type GridItem,
} from "../src/verticals/finance/shortline/watch/grid.ts";
import {
  EMPTY_SELECTION, clearGroup, cssAttr, linkCss, linkedOf, parseLinkState, selectStock, selectTheme, validGroup,
} from "../src/verticals/finance/shortline/watch/link.ts";
import {
  TEMPLATE_MAX, addPanel, canAddPanel, createTemplate, defaultDoc, defaultItems, deleteTemplate, panelCounts, parseItems, parseTemplateDoc, removePanel,
  saveTemplate, setDefaultTemplate, setPanelLink, setTemplateLinks, templateOf, layoutDocOf, templateOfLayout, LINK_OPT_IN,
} from "../src/verticals/finance/shortline/watch/templates.ts";
import {
  REPLAY_LENGTH, clockOf, cutIntraday, frameIndexAt, frameSource, initialReplay, minuteOf, minuteSource, minuteToPos, panelReplay, parseFrameTimes, parseFrameView, parseMinuteFrame, posToMinute, replayReducer,
  replayStage, snapshotSource,
} from "../src/verticals/finance/shortline/watch/replay.ts";
import {
  beijingStamp, configText, defaultLockConfig, legacyLockConfig, nextWindow, pageLocked, parseLockView, sameConfig, staleState, windowsIssue,
} from "../src/verticals/finance/shortline/watch/lockdown.ts";
import { CAPTURE_MASK, captureFileName, captureScale, maskSensitive, stampText } from "../src/verticals/finance/shortline/watch/capture.ts";
import { LOCAL_KEYS, SERVER_PATHS, WATCH_STORE_KIND, isConflict, layoutsRemote, localDocStore, lockRemote, readFlag, writeFlag } from "../src/verticals/finance/shortline/watch/storage.ts";
import { watchStatus } from "../src/verticals/finance/shortline/watch/status.ts";
import { createVoiceState, defaultVoiceSettings, ingestAlerts, voiceEventType, watchEvents, VOICE_EVENT_TYPES } from "../src/verticals/finance/shortline/voiceAlerts.ts";

const g = (i: string, x: number, y: number, w: number, h: number, extra: Partial<GridItem> = {}): GridItem => ({ i, x, y, w, h, ...extra });
const at = (items: GridItem[], i: string) => { const it = items.find(x => x.i === i)!; return [it.x, it.y, it.w, it.h]; };

// ---------------------------------------------------------------- 网格

test("网格：收进边界和最小尺寸；重叠判定；往上收紧", () => {
  assert.deepEqual(clampItem(g("a", 22, -3, 6, 0, { minW: 4, minH: 2 }), 24), { i: "a", x: 18, y: 0, w: 6, h: 2, minW: 4, minH: 2 });
  assert.equal(clampItem(g("a", 0, 0, 40, 3), 24).w, 24);
  assert.equal(collides(g("a", 0, 0, 4, 4), g("b", 3, 3, 4, 4)), true);
  assert.equal(collides(g("a", 0, 0, 4, 4), g("b", 4, 0, 4, 4)), false, "挨着不算重叠");
  assert.equal(collides(g("a", 0, 0, 4, 4), g("a", 0, 0, 4, 4)), false, "自己不算");
  const packed = compact([g("a", 0, 5, 12, 3), g("b", 12, 9, 12, 2), g("c", 0, 20, 24, 2)], 24);
  assert.deepEqual([at(packed, "a"), at(packed, "b"), at(packed, "c")], [[0, 0, 12, 3], [12, 0, 12, 2], [0, 3, 24, 2]]);
  assert.deepEqual(layoutIssues(packed, 24), []);
  assert.equal(layoutRows(packed), 5);
});

test("网格：拖到别的格子上，被压到的往下让，其余往上收紧；结果永远不重叠", () => {
  const start = [g("a", 0, 0, 12, 4), g("b", 12, 0, 12, 4), g("c", 0, 4, 24, 3)];
  const moved = moveItem(start, "c", 0, 0, 24);
  assert.deepEqual([at(moved, "c"), at(moved, "a"), at(moved, "b")], [[0, 0, 24, 3], [0, 3, 12, 4], [12, 3, 12, 4]]);
  assert.deepEqual(moved.map(it => it.i), ["a", "b", "c"], "数组顺序不变（拖动时面板不重挂）");
  // 越界收回
  assert.deepEqual(at(moveItem(start, "b", 99, 0, 24), "b"), [12, 0, 12, 4]);
  assert.deepEqual(at(moveItem(start, "a", -5, -5, 24), "a"), [0, 0, 12, 4]);
  // 随便挪一通也不重叠
  let items = defaultItems() as GridItem[];
  const ids = items.map(it => it.i);
  for (let k = 0; k < 60; k++) {
    const id = ids[(k * 7) % ids.length]!;
    items = k % 3 === 0 ? resizeItem(items, id, 3 + (k * 5) % 22, 2 + (k * 3) % 12, BOARD_COLS) : moveItem(items, id, (k * 11) % 24, (k * 13) % 70, BOARD_COLS);
    assert.deepEqual(layoutIssues(items, BOARD_COLS), [], `第 ${k} 步`);
  }
});

test("网格：缩放不小于最小尺寸、不出右边界，压到的往下让；增删后收紧", () => {
  const start = [g("a", 0, 0, 8, 4, { minW: 6, minH: 3 }), g("b", 8, 0, 8, 4), g("c", 0, 4, 8, 2)];
  const wide = resizeItem(start, "a", 12, 6, 24);
  assert.deepEqual([at(wide, "a"), at(wide, "b"), at(wide, "c")], [[0, 0, 12, 6], [8, 6, 8, 4], [0, 6, 8, 2]]);
  assert.deepEqual(at(resizeItem(start, "a", 1, 1, 24), "a"), [0, 0, 6, 3]);
  assert.equal(at(resizeItem(start, "b", 99, 4, 24), "b")[2], 16, "最宽到右边界");
  const added = addItem(start, g("d", 0, 0, 10, 3), 24);
  assert.deepEqual(layoutIssues(added, 24), []);
  assert.deepEqual(at(added, "d"), [8, 4, 10, 3], "新格子放进从上往下第一个放得下的空位");
  assert.deepEqual([at(added, "a"), at(added, "b"), at(added, "c")], [[0, 0, 8, 4], [8, 0, 8, 4], [0, 4, 8, 2]], "原来的格子不动");
  assert.deepEqual(at(removeItem(start, "a", 24), "c"), [0, 0, 8, 2]);
});

test("网格：像素和格子互换（吸附）；键盘挪动与缩放", () => {
  const m = { cols: 24, colWidth: colWidthOf(1432, 24, 8), rowHeight: 24, gap: 8 };
  assert.equal(m.colWidth, 52);
  assert.deepEqual(cellRect(g("a", 2, 3, 4, 2), m), { left: 120, top: 96, width: 232, height: 56 });
  assert.deepEqual(snapCell(125, 100, m), { x: 2, y: 3 });
  assert.deepEqual(snapCell(155, 113, m), { x: 3, y: 4 }, "过半格进到下一格");
  assert.deepEqual(snapSize(232, 56, m), { w: 4, h: 2 });
  assert.equal(gridHeight([g("a", 0, 0, 4, 2), g("b", 0, 2, 4, 3)], m), 5 * 24 + 4 * 8);
  const start = [g("a", 0, 0, 12, 4), g("b", 12, 0, 12, 4), g("c", 0, 4, 12, 3)];
  assert.deepEqual(at(nudgeItem(start, "b", "ArrowLeft", false, 24), "b"), [11, 0, 12, 4]);
  assert.deepEqual(at(nudgeItem(start, "a", "ArrowRight", true, 24), "a"), [0, 0, 13, 4]);
  assert.deepEqual(at(nudgeItem(start, "a", "ArrowDown", true, 24), "a"), [0, 0, 12, 5]);
  const up = nudgeItem(start, "c", "ArrowUp", false, 24);
  assert.deepEqual([at(up, "c"), at(up, "a")], [[0, 0, 12, 3], [0, 3, 12, 4]], "往上 = 和上面那格换位");
  const down = nudgeItem(start, "a", "ArrowDown", false, 24);
  assert.deepEqual([at(down, "c"), at(down, "a")], [[0, 0, 12, 3], [0, 3, 12, 4]]);
  assert.deepEqual(nudgeItem(start, "a", "ArrowUp", false, 24), start, "已经在最上面，不动");
});

// ---------------------------------------------------------------- 注册表与模版

test("注册表：每个面板都有说明、默认尺寸不小于最小尺寸、写了回放要哪几路数据", () => {
  assert.deepEqual(todayBoardIssues(), []);
  for (const p of TODAY_PANELS) {
    assert.ok(p.desc.length >= 6, p.id);
    assert.ok(p.size.w >= p.min.w && p.size.h >= p.min.h && p.size.w <= BOARD_COLS, p.id);
    assert.ok(p.needs.length > 0 || p.noReplay, `${p.id} 要么写 needs 要么写 noReplay`);
  }
});

test("默认模版：注册表里的面板一个不落（页头已有同一份内容的「交易阶段与报价」除外）、不重叠、不出界；默认都不联动", () => {
  const items = defaultItems();
  assert.deepEqual(items.map(it => it.panel).sort(), TODAY_PANELS.filter(p => !p.offDefault).map(p => p.id).sort());
  assert.deepEqual(TODAY_PANELS.filter(p => p.offDefault).map(p => p.id), ["status"], "状态在页头的状态标里，默认版面不再放一份；面板库里还能加");
  assert.deepEqual(layoutIssues(items, BOARD_COLS), []);
  for (const it of items) {
    const meta = TODAY_PANELS.find(p => p.id === it.panel)!;
    assert.ok(it.w >= meta.min.w && it.h >= meta.min.h, it.panel);
    assert.equal(it.link, 0, it.panel);
  }
  // 首屏：指标带通栏打头，连板天梯在左、涨跌分布在右
  const of = (id: string) => items.find(it => it.panel === id)!;
  assert.deepEqual([of("band").y, of("band").w], [0, 24]);
  assert.ok(of("liveLadder").x === 0 && of("breadth").x >= of("liveLadder").w);
  // 注册表里新加、没排进默认版面的面板：接在最下面
  const extra = { ...TODAY_PANELS[0]!, id: "新面板" };
  const more = defaultItems([...TODAY_PANELS, extra]);
  assert.equal(more.length, items.length + 1);
  assert.deepEqual(layoutIssues(more, BOARD_COLS), []);
});

test("模版文档读回来：坏的回默认；不认识的面板丢掉、重叠的重新放、只放一个的不重复；默认指向不存在的回第一套", () => {
  for (const bad of [null, "x", [], {}, { version: 99, templates: [] }, { version: 1, templates: [] }]) {
    const doc = parseTemplateDoc(bad, "t");
    assert.deepEqual(doc, defaultDoc("t"));
  }
  const doc = parseTemplateDoc({
    version: 1, defaultId: "没有这套",
    templates: [{ id: "a", name: "  我的   盘中  ", links: { 1: { stock: { code: "600001", name: "甲" }, theme: null, last: "stock" }, 12: { theme: "x" } },
      items: [
        { i: "ranks", panel: "ranks", x: 0, y: 0, w: 12, h: 10, link: 3 },
        { i: "ranks", panel: "ranks", x: 0, y: 0, w: 12, h: 10, link: 77 },
        { i: "gone", panel: "已经下线的面板", x: 0, y: 0, w: 4, h: 4 },
        { i: "status", panel: "status", x: 0, y: 0, w: 1, h: 1, link: 2 },
        { i: "status-b", panel: "status", x: 0, y: 30, w: 24, h: 2 },
      ] }, "坏的", { id: "a", name: "", items: [] }],
  }, "t");
  assert.equal(doc.defaultId, "a");
  assert.deepEqual(doc.templates.map(t => [t.id, t.name]), [["a", "我的 盘中"], ["a-2", "模版 2"]]);
  const items = doc.templates[0]!.items;
  assert.deepEqual(items.map(it => it.i), ["ranks", "ranks-2", "status"], "重号重编；状态行只放一个");
  assert.deepEqual(items.map(it => it.link), [3, 0, 0], "编号只认 1–9；不联动的面板没有编号");
  assert.deepEqual(layoutIssues(items, BOARD_COLS), []);
  const status = items.find(it => it.panel === "status")!;
  const meta = TODAY_PANELS.find(p => p.id === "status")!;
  assert.ok(status.w >= meta.min.w && status.h >= meta.min.h);
  assert.deepEqual(Object.keys(doc.templates[0]!.links), ["1"]);
});

test("模版：新建、改名保存、设默认、删除；面板库的计数和「只放一个」", () => {
  let doc = defaultDoc("t0");
  const made = createTemplate(doc, "竞价", undefined, "t1")!;
  doc = made.doc;
  assert.deepEqual(doc.templates.map(t => t.name), ["默认模版", "竞价"]);
  assert.equal(createTemplate(doc, "竞价")!.doc.templates[2]!.name, "竞价 2", "重名加序号");
  const t = templateOf(doc, made.id);
  doc = saveTemplate(doc, { ...t, name: "   ", items: removePanel(t.items, "vane") }, "t2");
  assert.equal(templateOf(doc, made.id).name, "竞价", "空名字保留原名");
  assert.equal(templateOf(doc, made.id).items.some(it => it.panel === "vane"), false);
  assert.equal(templateOf(doc, "default").items.some(it => it.panel === "vane"), true, "别的模版不受影响");
  doc = setDefaultTemplate(doc, made.id);
  assert.equal(templateOf(doc, null).id, made.id);
  doc = setTemplateLinks(doc, made.id, selectTheme({}, 2, "机器人"));
  assert.equal(templateOf(doc, made.id).links["2"]!.theme, "机器人");
  doc = deleteTemplate(doc, made.id);
  assert.deepEqual([doc.templates.length, doc.defaultId], [1, "default"]);
  assert.equal(deleteTemplate(doc, "default"), doc, "最后一套不能删");
  let full = defaultDoc();
  for (let k = 0; k < TEMPLATE_MAX + 3; k++) full = createTemplate(full)?.doc ?? full;
  assert.equal(full.templates.length, TEMPLATE_MAX);
  assert.equal(createTemplate(full), null);

  assert.equal(canAddPanel(defaultItems(), "status"), true, "默认版面里没有状态行，面板库里能加");
  const items = addPanel(defaultItems(), "status");
  assert.equal(canAddPanel(items, "status"), false);
  assert.equal(addPanel(items, "status").length, items.length);
  const twice = addPanel(items, "ranks");
  assert.equal(panelCounts(twice).ranks, 2);
  assert.ok(twice.some(it => it.i === "ranks-2"));
  assert.deepEqual(layoutIssues(twice, BOARD_COLS), []);
  assert.equal(setPanelLink(items, "ranks", 4).find(it => it.i === "ranks")!.link, 4);
  assert.equal(setPanelLink(items, "status", 4).find(it => it.i === "status")!.link, 0);
  assert.deepEqual(parseItems(items), items, "存了再读回来不变");
});

// ---------------------------------------------------------------- 联动

test("联动：同编号共用选中的个股和题材；不同编号互不影响；编号 0 不联动", () => {
  let s = selectStock({}, 1, { code: "600001", name: "甲股份" });
  s = selectTheme(s, 1, "机器人");
  s = selectStock(s, 2, { code: "000002", name: "" });
  assert.deepEqual(linkedOf(s, 1), { stock: { code: "600001", name: "甲股份" }, theme: "机器人", last: "theme" });
  assert.deepEqual(linkedOf(s, 2), { stock: { code: "000002", name: "000002" }, theme: null, last: "stock" });
  assert.equal(linkedOf(s, 3), EMPTY_SELECTION);
  assert.equal(selectStock(s, 0, { code: "600009", name: "x" }), s);
  assert.equal(selectTheme(s, 1, "机器人"), s, "选同一个不产生新状态");
  assert.equal(linkedOf(selectTheme(s, 1, null), 1).last, "stock", "清掉题材后最近选的回到个股");
  assert.deepEqual(clearGroup(s, 1), { 2: linkedOf(s, 2) });
  assert.deepEqual([validGroup(9), validGroup(10), validGroup("1"), validGroup(1.5)], [9, 0, 0, 0]);
  assert.deepEqual(parseLinkState({ 1: { stock: { code: " 600001 " }, last: "theme" }, 0: { theme: "x" }, 3: "坏的", 4: {} }), { 1: { stock: { code: "600001", name: "600001" }, theme: null, last: "stock" } });
});

test("联动：选中态的样式只圈自己这一格里的那只票和那个题材；题材名里的引号转义", () => {
  const css = linkCss('[data-panel-item="ranks"]', { stock: { code: "600001", name: "甲" }, theme: '算力"租赁', last: "theme" });
  assert.match(css, /\[data-panel-item="ranks"\] \[data-stock-link="600001"\] \{/);
  assert.match(css, /\[data-theme-link="算力\\"租赁"\]/);
  assert.equal(linkCss("x", EMPTY_SELECTION), "");
  assert.equal(cssAttr('a\\b"\nc'), 'a\\\\b\\" c');
});

// ---------------------------------------------------------------- 回放

const slot = (s: string, saved: boolean) => ({ slot: s, window_end: s, state: saved ? "saved" : "missing", reason: saved ? null : "没存", snapshot: saved ? { slot: s, clock: s, date: "2026-12-02", captured_at: `2026-12-02T${s}:00+08:00` } : null });
const INTRADAY = {
  date: "2026-12-02", today: false, trading_day: true,
  slots: [slot("09:35", true), slot("10:00", true), slot("10:30", true), slot("11:30", false), slot("14:00", true), slot("15:00", true)],
  auction: { slot: "09:25", date: "2026-12-02", captured_at: "2026-12-02T09:25:00+08:00" }, auction_reason: null,
  checks: { set_date: "2026-12-01", items: [{ id: "c1", points: [{ slot: "09:35" }, { slot: "10:30" }, { slot: "15:00" }] }] },
  warnings: [], gaps: [], basis_labels: {}, source: "", generated_at: "",
} as any;

test("回放时钟：09:25–15:00 跳过午休共 245 分钟；位置和时刻互换", () => {
  assert.equal(REPLAY_LENGTH, 245);
  assert.deepEqual([0, 5, 125, 125.9, 126, 245, 999, -3].map(p => clockOf(posToMinute(p))), ["09:25", "09:30", "11:30", "11:30", "13:01", "15:00", "15:00", "09:25"]);
  assert.deepEqual(["09:25", "11:30", "12:10", "13:00", "14:00", "15:00", "08:00"].map(c => minuteToPos(minuteOf(c)!)), [0, 125, 125, 125, 185, 245, 0]);
  assert.deepEqual([minuteOf("9:5"), minuteOf("25:00"), minuteOf("10:30:59"), minuteOf(null)], [null, null, 630, null]);
  assert.deepEqual([replayStage(565), replayStage(570), replayStage(899), replayStage(900)], ["auction", "live", "live", "closed"]);
});

test("回放控制：进入、播放暂停、倍速、拖动、重来、走到 15:00 自动停、退出保留倍速", () => {
  let s = replayReducer(initialReplay(), { type: "tick", ms: 5000 });
  assert.deepEqual(s, initialReplay(), "没进回放不走");
  s = replayReducer(s, { type: "enter" });
  assert.deepEqual(s, { on: true, playing: false, speed: 1, pos: 0 });
  assert.equal(replayReducer(s, { type: "tick", ms: 5000 }).pos, 0, "暂停时不走");
  s = replayReducer(s, { type: "play" });
  s = replayReducer(s, { type: "tick", ms: 2500 });
  assert.equal(s.pos, 2.5, "1 倍：1 秒走 1 分钟");
  s = replayReducer(s, { type: "speed", speed: 4 });
  s = replayReducer(s, { type: "tick", ms: 1000 });
  assert.equal(s.pos, 6.5);
  assert.equal(replayReducer(s, { type: "speed", speed: 3 }).speed, 4, "只认 1、2、4 倍");
  s = replayReducer(s, { type: "seek", pos: 244 });
  s = replayReducer(s, { type: "tick", ms: 1000 });
  assert.deepEqual([s.pos, s.playing], [245, false]);
  s = replayReducer(s, { type: "play" });
  assert.deepEqual([s.pos, s.playing], [0, true], "播到头再播 = 从头");
  s = replayReducer(replayReducer(s, { type: "seek", pos: 100 }), { type: "restart" });
  assert.equal(s.pos, 0);
  s = replayReducer(s, { type: "toggle" });
  assert.equal(s.playing, false);
  assert.deepEqual(replayReducer(s, { type: "exit" }), { on: false, playing: false, speed: 4, pos: 0 });
});

test("回放帧：时点快照按时刻裁开，后面的时点改回待存、验证读数只留到这一刻；帧按「不晚于这一分钟的最后一帧」取", () => {
  const cut = cutIntraday(INTRADAY, 10 * 60 + 10);
  assert.deepEqual(cut.slots.map((s: { state: string }) => s.state), ["saved", "saved", "upcoming", "upcoming", "upcoming", "upcoming"]);
  assert.deepEqual(cut.checks.items, [], "没有版本的人工条件不进入回放");
  const delayed = structuredClone(INTRADAY);
  delayed.slots[0].snapshot.captured_at = "2026-12-02T09:38:23+08:00";
  assert.equal(cutIntraday(delayed, 576).slots[0]?.snapshot, null);
  assert.ok(cutIntraday(delayed, 578).slots[0]?.snapshot);
  assert.equal(cutIntraday(delayed, 578, Date.parse("2026-12-02T09:38:22+08:00")).slots[0]?.snapshot, null);
  assert.ok(cutIntraday(delayed, 578, Date.parse("2026-12-02T09:38:23+08:00")).slots[0]?.snapshot);
  assert.equal(snapshotSource(delayed).marks[0], 578);
  assert.ok(cut.auction);
  assert.equal(cutIntraday(INTRADAY, 9 * 60 + 20).auction, null);
  assert.equal(INTRADAY.slots[2].state, "saved", "不改原对象");

  const src = snapshotSource(INTRADAY);
  assert.deepEqual([src.kind, src.label, src.channels], ["snapshots", "5 个时点快照", ["intraday"]]);
  assert.deepEqual(src.marks.map(clockOf), ["09:35", "10:00", "10:30", "14:00", "15:00"]);
  assert.equal(src.frameAt(630)!.intraday!.slots.filter(s => s.snapshot).length, 3);

  assert.deepEqual([frameIndexAt([570, 600, 630], 569), frameIndexAt([570, 600, 630], 570), frameIndexAt([570, 600, 630], 629), frameIndexAt([570, 600, 630], 900), frameIndexAt([], 600)], [-1, 0, 1, 2, -1]);
  const frames = frameSource("2026-12-02", [{ minute: 600, poll: { clock: "10:00" } as any }, { minute: 571, board: { clock: "09:31" } as any }], INTRADAY);
  assert.deepEqual(frames.channels, ["intraday", "poll", "board"]);
  assert.equal(frames.frameAt(570)!.board, null, "第一帧之前没有");
  assert.equal(frames.frameAt(599)!.board!.clock, "09:31");
  assert.equal(frames.frameAt(700)!.poll!.clock, "10:00");
  assert.equal(frameSource("d", [], null).frameAt(600), null);
});

test("回放：面板支不支持按注册表的 needs 和回放源带的数据算，不支持的给原因", () => {
  assert.deepEqual(panelReplay({ needs: ["intraday"] }, ["intraday"]), { ok: true, reason: "" });
  assert.deepEqual(panelReplay({ needs: ["poll", "board"] }, ["intraday"]), { ok: false, reason: "回放的记录里没有个股报价与异动和涨跌分布、题材和排名" });
  assert.deepEqual(panelReplay({ needs: ["poll"], noReplay: "收盘定稿进度只对当天有意义" }, ["poll"]), { ok: false, reason: "收盘定稿进度只对当天有意义" });
  // 现在的回放源（时点快照）下：情绪路径、验证读数、时点快照这些能回放，行情池、异动、题材、排名不能
  const ok = (id: string) => panelReplay(TODAY_PANELS.find(p => p.id === id)!, ["intraday"]).ok;
  assert.deepEqual(["path", "checks", "slots", "auction", "plan"].map(ok), [true, true, true, true, true]);
  assert.deepEqual(["pool", "alerts", "themes", "ranks", "vane", "breadth", "liveLadder", "status"].map(ok), [false, false, false, false, false, false, false, false]);
});

test("回放 · 后端分钟帧的适配：时刻列表画刻度，帧一次取一分钟；比回放时刻晚的帧不拿来冒充", () => {
  assert.deepEqual(parseFrameTimes({ date: "2026-12-02", times: ["09:25", "09:26", "坏的", 3, "10:00"] }), ["09:25", "09:26", "10:00"]);
  assert.deepEqual(parseFrameTimes(null), []);
  assert.equal(parseMinuteFrame({ frame: { themes: [] } }), null, "没有时刻的帧不认");
  const raw = { date: "2026-12-02", time: "10:00", exact: true, frame: { t: "10:00", at: "2026-12-02T02:00:00.000Z", indices: null, breadth: null, themes: [], theme_limits: null, ranks: null, flow: null, gate: null, vane: null, dragon: null } };
  const frame = parseMinuteFrame(raw)!;
  assert.equal(frame.t, "10:00");
  const view = parseFrameView(raw)!;
  const src = minuteSource("2026-12-02", ["09:25", "10:00", "10:01"], INTRADAY, view);
  assert.deepEqual([src.kind, src.label, src.channels, src.marks.map(clockOf)], ["minutes", "3 帧分钟读数", ["intraday", "poll", "board", "themes", "frame"], ["09:25", "10:00", "10:01"]]);
  assert.equal(src.frameAt(601)!.digest, frame);
  assert.equal(src.frameAt(601)!.themes?.source, "回放帧", "帧拼回题材读数那一路");
  assert.equal(src.frameAt(590)!.digest, null);
  assert.deepEqual(panelReplay({ needs: ["frame"] }, src.channels), { ok: true, reason: "" });
  assert.equal(panelReplay({ needs: ["frame"] }, ["intraday"]).reason, "回放的记录里没有面板读数的分钟帧");
});

// ---------------------------------------------------------------- 封盘

const lockView = (state: Record<string, unknown> = {}, config: Record<string, unknown> = {}) => ({
  config: { ...defaultLockConfig(), ...config },
  state: { locked: false, source: null, until: null, until_hm: null, reason: "没有开启封盘", pages: { board: false, feed: false, immersive: false }, unlocked_until: null,
    trading_day: true, trading_day_basis: "calendar", trading_day_note: null, ...state },
  temp: null, records: [], unlock_phrase: "我确认解锁", unlock_reason_min: 4, now: "2026-12-03T02:05:00.000Z",
});

test("封盘：遮不遮只看服务端给的 state；还没有读数时不遮", () => {
  assert.equal(pageLocked(null, "board"), false);
  const view = parseLockView(lockView({ locked: true, source: "schedule", until: "2026-12-03T03:30:00.000Z", until_hm: "11:30", reason: "封盘中，到 11:30", pages: { board: true, feed: true, immersive: false } }))!;
  assert.deepEqual((["board", "feed", "immersive"] as const).map(p => pageLocked(view.state, p)), [true, true, false]);
  assert.equal(pageLocked(parseLockView(lockView())!.state, "board"), false);
  assert.equal(parseLockView(null), null);
  assert.equal(parseLockView({ config: {}, state: {} }), null, "认不出的读数不当成「没封」，当成没取到");
});

test("封盘：配置的一句话写法；时段的校验和服务端一致（最多 6 段、开始早于结束）；新加一段接在最后一段后面", () => {
  const c = defaultLockConfig();
  assert.equal(configText(c), "关闭");
  assert.equal(configText({ ...c, enabled: true, pages: { ...c.pages, immersive: false } }), "交易日 09:00–11:30、13:00–15:00，午休照封，遮：看板");
  assert.equal(configText({ ...c, enabled: true, trading_days_only: false, lunch_locked: false, windows: [{ start: "09:30", end: "10:30" }] }), "每天 09:30–10:30，午休不封，遮：看板、全屏看板");
  assert.equal(windowsIssue(c.windows), null);
  assert.equal(windowsIssue([{ start: "15:00", end: "09:00" }]), "第 1 段的结束时间要晚于开始时间。");
  assert.equal(windowsIssue([{ start: "09:00", end: "" }]), "第 1 段的时间没填全。");
  assert.equal(windowsIssue(Array.from({ length: 7 }, () => ({ start: "09:00", end: "10:00" }))), "时段最多 6 段。");
  assert.deepEqual(nextWindow(c.windows), { start: "15:00", end: "16:00" });
  assert.deepEqual(nextWindow([]), { start: "09:00", end: "11:30" });
  assert.equal(nextWindow(Array.from({ length: 6 }, () => ({ start: "09:00", end: "10:00" }))), null);
  assert.equal(sameConfig(c, { ...c, windows: [...c.windows].reverse() }), true, "时段顺序不算改动");
});

test("封盘：服务端取不到时拿上一次的读数顶着——那时封着且没到点照封，到点了或那时没封就不遮", () => {
  const locked = parseLockView(lockView({ locked: true, source: "schedule", until: "2026-12-03T03:30:00.000Z", until_hm: "11:30", reason: "封盘中，到 11:30", pages: { board: true, feed: true, immersive: true } }))!;
  assert.equal(staleState(locked, new Date("2026-12-03T03:00:00Z")).locked, true);
  const over = staleState(locked, new Date("2026-12-03T03:30:00Z"));
  assert.deepEqual([over.locked, over.pages.board, over.reason], [false, false, "上一次取到的那一段封盘已经到点"]);
  assert.equal(staleState(parseLockView(lockView())!, new Date("2026-12-03T03:00:00Z")).locked, false);
  assert.equal(beijingStamp("2026-12-03T02:05:00.000Z"), "12-03 10:05");
  assert.equal(beijingStamp("2026-12-03T16:05:00.000Z"), "12-04 00:05");
});

test("封盘：切服务端之前存在本机的配置换成新形状；没开、没改过的不用迁", () => {
  assert.equal(legacyLockConfig(null), null);
  assert.equal(legacyLockConfig({ version: 1, config: { enabled: false, start: 540, end: 900, lunch: true, pages: { board: true, feed: true, immersive: true } } }), null);
  assert.deepEqual(legacyLockConfig({ version: 1, config: { enabled: true, start: 555, end: 900, lunch: false, pages: { board: true, feed: true, immersive: false } } }),
    { enabled: true, windows: [{ start: "09:15", end: "15:00" }], lunch_locked: false, trading_days_only: true, pages: { board: true, feed: true, immersive: false } });
  assert.deepEqual(legacyLockConfig({ config: { enabled: true, start: 900, end: 540 } })!.windows, [{ start: "09:00", end: "15:00" }], "填反的回默认时段");
});

// ---------------------------------------------------------------- 截图、存储、状态条

test("分享截图：持仓金额股数那几处一律换成 ••••（不看隐私模式开没开）；落款带品牌、日期时间；很长的图降倍率", () => {
  const cell = (text: string) => { const attrs: Record<string, string> = { title: text }; return { textContent: text as string | null, attrs, removeAttribute(n: string) { delete attrs[n]; }, setAttribute(n: string, v: string) { attrs[n] = v; } }; };
  const cells = [cell("12,345.67"), cell("800 股"), cell(CAPTURE_MASK)];
  const asked: string[] = [];
  const n = maskSensitive({ querySelectorAll: sel => { asked.push(sel); return cells; } });
  assert.equal(n, 2, "已经遮过的不重复算");
  assert.deepEqual(cells.map(c => c.textContent), [CAPTURE_MASK, CAPTURE_MASK, CAPTURE_MASK]);
  assert.deepEqual([cells[0]!.attrs.title, cells[0]!.attrs["data-masked"]], [undefined, "true"], "悬停提示里的原文也去掉");
  assert.match(asked[0]!, /\[data-private\],\[data-sensitive\],table\[aria-label="持仓"\] \[data-col="pnl"\]/);
  const at = new Date("2026-12-03T02:31:00Z");
  assert.equal(stampText(at, ["盯盘", "看板 · 默认模版", null, " "]), "短线王 · 盯盘 · 看板 · 默认模版 · 2026-12-03 10:31");
  assert.equal(captureFileName(at), "短线王-盯盘-20261203-1031.png");
  assert.deepEqual([captureScale(1440, 900, 2), captureScale(1440, 900, 0), captureScale(1440, 900, 9)], [2, 1, 3]);
  assert.ok(captureScale(1920, 12000, 2) < 1.1 && captureScale(1920, 12000, 2) * captureScale(1920, 12000, 2) * 1920 * 12000 <= 24_000_001);
});

test("存储适配层：模版、封盘都走服务端的视图；本机只留缓存和「迁过了」的标记", async () => {
  assert.deepEqual(WATCH_STORE_KIND, { templates: "server", lockdown: "server" });
  assert.deepEqual(SERVER_PATHS, { templates: "/view/shortline_watch_layouts", lockdown: "/view/shortline_watch_lock" });
  const mem = new Map<string, string>();
  const kv = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); } };
  const local = localDocStore(LOCAL_KEYS.templates, kv);
  assert.equal(local.peek(), null);
  local.save({ a: 1 });
  assert.deepEqual([local.peek(), JSON.parse(mem.get(LOCAL_KEYS.templates)!)], [{ a: 1 }, { a: 1 }]);
  mem.set("坏", "{不是 json");
  assert.equal(localDocStore("坏", kv).peek(), null);
  assert.equal(localDocStore("x", null).peek(), null, "没有 localStorage 时不抛错");
  localDocStore("x", null).save({});
  assert.equal(readFlag(kv, LOCAL_KEYS.templatesMigrated), false);
  writeFlag(kv, LOCAL_KEYS.templatesMigrated);
  assert.equal(readFlag(kv, LOCAL_KEYS.templatesMigrated), true);

  const calls: [string, string, unknown][] = [];
  const call = async (path: string, init?: { method?: string; body?: string }) => { calls.push([path, init?.method ?? "GET", init?.body ? JSON.parse(init.body) : null]); return {}; };
  await layoutsRemote(call).list();
  await layoutsRemote(call).act({ action: "save", id: "a", name: "盘中", doc: { items: [] }, version: 3 });
  await lockRemote(call).read();
  await lockRemote(call).act({ action: "unlock", confirm: "我确认解锁", reason: "核对成交回报" });
  assert.deepEqual(calls, [
    ["/view/shortline_watch_layouts", "GET", null],
    ["/view/shortline_watch_layouts", "POST", { action: "save", id: "a", name: "盘中", doc: { items: [] }, version: 3 }],
    ["/view/shortline_watch_lock", "GET", null],
    ["/view/shortline_watch_lock", "POST", { action: "unlock", confirm: "我确认解锁", reason: "核对成交回报" }],
  ]);
  assert.deepEqual([isConflict(Object.assign(new Error("x"), { code: "conflict" })), isConflict(new Error("x")), isConflict(null)], [true, false, false]);
});

test("数据状态条：写清此刻是实时、定格、回放还是没取到", () => {
  const v = { date: "2026-12-03", clock: "10:31:07", phase: "morning", phase_label: "上午连续竞价", trading_day: true, quote_day: "2026-12-03", detecting: true } as any;
  assert.deepEqual(watchStatus(v), { kind: "live", text: "上午连续竞价 10:31:07" });
  assert.deepEqual(watchStatus(v, { paused: true }), { kind: "idle", text: "上午连续竞价 10:31:07 · 页面在后台，已暂停刷新" });
  assert.deepEqual(watchStatus(v, { error: "超时" }), { kind: "error", text: "上午连续竞价 10:31:07 · 这次没取到，显示上一次的" });
  assert.deepEqual(watchStatus({ ...v, phase: "closed", detecting: false }), { kind: "settled", text: "最近交易日 2026-12-03 收盘定格" });
  assert.equal(watchStatus({ ...v, phase: "closed", detecting: false }, { error: "超时" }).kind, "error");
  assert.deepEqual(watchStatus({ ...v, trading_day: false, quote_day: "2026-12-04" }), { kind: "settled", text: "最近交易日 2026-12-04 收盘定格" });
  assert.deepEqual(watchStatus(null), { kind: "loading", text: "正在取行情" });
  assert.deepEqual(watchStatus(null, { error: "连不上" }), { kind: "error", text: "行情没取到：连不上" });
  assert.deepEqual(watchStatus(v, { replay: { date: "2026-12-02", clock: "10:05" } }), { kind: "replay", text: "回放 2026-12-02 10:05" });
});

// ---------------------------------------------------------------- 语音事件类型注册表

test("语音注册表：预留的五类都登记了名称、默认开关、默认冷却和文案拼法；持仓那类标了只在本机", () => {
  assert.deepEqual(VOICE_EVENT_TYPES.slice(4).map(t => [t.key, t.name, t.defaultOn, t.defaultCooldownMin]), [
    ["vane_limit", "风向标涨跌停", true, 5], ["market_monitor", "大盘监控", true, 10], ["theme_level", "题材等级升降", true, 10],
    ["theme_new", "新题材", true, 30], ["holding_state", "持仓状态变化", true, 5],
  ]);
  assert.equal(voiceEventType("holding_state")!.personal, true);
  const line = (type: string, e: Record<string, unknown>) => voiceEventType(type)!.line({ type, ts: "10:00:00", ...e } as any, { windowMin: 3 });
  assert.deepEqual(line("vane_limit", { code: "600001", name: "甲 股份", direction: "up" }), { speech: "风向标甲股份，涨停", text: "风向标 甲股份 涨停" });
  assert.deepEqual(line("theme_level", { tag: "机器人", from: 2, to: 3 }), { speech: "题材机器人，升到三级", text: "题材 机器人 升到 3 级" });
  assert.deepEqual(line("theme_new", { tag: "固态电池", count: 4 }), { speech: "新题材，固态电池，涨停四只", text: "新题材 固态电池 涨停 4 只" });
  assert.deepEqual(line("market_monitor", { name: "上证指数", state: "急跌", change_pct: -0.6 }), { speech: "上证指数，急跌百分之零点六", text: "上证指数 急跌 0.6%" });
  assert.deepEqual(line("holding_state", { code: "600999", name: "某持仓", state: "开板" }), { speech: "持仓某持仓，开板", text: "持仓 某持仓 开板" });
  // 持仓文案不带金额、股数；任何一类都不念买卖措辞
  assert.equal(line("holding_state", { code: "600999", name: "某持仓", state: "浮盈3万元" }), null);
  assert.equal(line("holding_state", { code: "600999", msg: "某持仓 跌破成本，持有 800 股" }), null);
  assert.equal(line("market_monitor", { msg: "建议减仓" }), null);
  assert.equal(line("vane_limit", {}), null, "缺字段拼不出来就不播");
});

test("语音：后端 events 的形状（kind / msg / id）对到注册表；没给 events、给了不认识的类型都不报错也不播", () => {
  const events = watchEvents({ events: [
    { id: "market|index|sh000001|急跌|10:31", ts: "10:31:02", at: "", kind: "market", title: "上证指数急跌", msg: "上证指数 3 分钟内急跌 -0.45%", code: "sh000001" },
    { id: "grade|BK1|10:31", ts: "10:31:05", kind: "grade", title: "题材升级", msg: "机器人 升到 3 档", theme: "机器人" },
    { id: "x", ts: "坏时间", kind: "market", msg: "x" }, "坏的", { ts: "10:31:09", msg: "没有类型" },
    { id: "u|1", ts: "10:31:10", kind: "以后才有的类型", msg: "y" },
  ] });
  assert.deepEqual(events.map(e => [e.type, e.ts, e.msg]), [
    ["market_monitor", "10:31:02", "上证指数 3 分钟内急跌 -0.45%"], ["theme_level", "10:31:05", "机器人 升到 3 档"], ["以后才有的类型", "10:31:10", "y"],
  ]);
  assert.deepEqual(watchEvents({}), []);
  assert.deepEqual(watchEvents(null), []);

  const settings = { ...defaultVoiceSettings(), on: true };
  const state = createVoiceState();
  const view = (clock: string, list: unknown[]) => ({ date: "2026-12-03", clock, alerts: [], rules: { window_min: 3 }, events: list }) as any;
  assert.deepEqual(ingestAlerts(state, view("10:30:00", []), settings), [], "第一拍只记不播");
  const raw = [
    { id: "market|index|sh000001|急跌|10:31", ts: "10:31:02", kind: "market", msg: "上证指数 3 分钟内急跌 -0.45%" },
    { id: "u|1", ts: "10:31:10", kind: "以后才有的类型", msg: "y" },
  ];
  const out = ingestAlerts(state, view("10:31:12", raw), settings);
  assert.deepEqual(out.map(i => [i.text, i.speech]), [["上证指数 3 分钟内急跌 -0.45%", "上证指数 3 分钟内急跌 -0.45个点"]]);
  assert.deepEqual(ingestAlerts(state, view("10:31:15", raw), settings), [], "同一条不重复播");
  // 同一件事（去重键相同）冷却时间内不再播；关掉这一类也不播
  const again = [{ id: "market|index|sh000001|急跌|10:35", ts: "10:35:00", kind: "market", msg: "上证指数 3 分钟内急跌 -0.50%" }];
  assert.deepEqual(ingestAlerts(state, view("10:35:01", again), settings), []);
  const later = [{ id: "market|index|sh000001|急跌|10:45", ts: "10:45:00", kind: "market", msg: "上证指数 3 分钟内急跌 -0.60%" }];
  const off = { ...settings, rules: { ...settings.rules, market_monitor: { on: false, cooldownMin: 10 } } };
  assert.deepEqual(ingestAlerts(createVoiceState(), view("10:45:01", later), off), []);
  assert.equal(ingestAlerts(state, view("10:45:01", later), settings).length, 1);
});

test("联动默认不开：服务端旧模版（使用者没自己选过联动）读进来一律不联动；自己选过的存上标记，读回来照旧", () => {
  const linkedItems = defaultItems().map(it => ({ ...it, link: 1 }));
  const old = { id: "a", name: "盘中", version: 2, updated_at: null, builtin: false, doc: { items: linkedItems, links: { 1: { stock: "000521", theme: null, last: "stock" } } } } as any;
  const t = templateOfLayout(old);
  assert.ok(t.items.every(it => it.link === 0), "旧的联动 1 是原来默认给的，读进来去掉");
  assert.deepEqual(t.links, {});
  const pool = t.items.find(it => it.panel === "pool")!;
  const mine = setPanelLink(t.items, pool.i, 3);
  const doc = layoutDocOf({ items: mine, links: {} });
  assert.equal(doc.link_opt_in, LINK_OPT_IN);
  const back = templateOfLayout({ ...old, doc });
  assert.equal(back.items.find(it => it.i === pool.i)!.link, 3, "自己选的联动留着");
  assert.ok(back.items.filter(it => it.i !== pool.i).every(it => it.link === 0));
});
