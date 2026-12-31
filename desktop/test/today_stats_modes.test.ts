import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import { STATS_CHAPTERS, STATS_PANELS, STATS_SCENES, statsBoardIssues } from "../src/verticals/finance/shortline/statsBoard.ts";
import { statsConclusion, statsCore, statsReadouts } from "../src/verticals/finance/shortline/statsReadings.ts";
import { TODAY_PANELS, TODAY_SCENES, todayBoardIssues } from "../src/verticals/finance/shortline/todayBoard.ts";
import { nowReading, sessionSlots, stageOf, todayChapterReadout, todayConclusion, todayCore } from "../src/verticals/finance/shortline/todayReadings.ts";

const views = JSON.parse(readFileSync(new URL("./fixtures/shortline-views-2026-10-09.json", import.meta.url), "utf8"));
const statsData = { weekly: views.weekly, history: views.history, samples: views.samples, structure: views.structure };
const EMPTY_STATS = { weekly: null, history: null, samples: null, structure: null };

test("历史与统计自定义：跨章排序保留每段目录和独立跳转，能把半宽面板设为整行，旧地址能临时查看隐藏章节", async () => {
  await withRenderer(async r => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
    const { StatsFeed } = await r.load("/src/verticals/finance/shortline/StatsFeed.tsx");
    const render = (panelLayout?: { order: string[]; wide: string[]; overview: boolean }) =>
      r.html(() => createElement(MemoryRouter, {}, createElement(AiPageProvider, {}, createElement(StatsFeed, {
        day: "2026-10-09", chapter: "samples", panelLayout,
      }))), {});
    const panels = (html: string) => [...html.matchAll(/data-panel="stats:([^"]+)"/g)].map(m => m[1]);
    const normal = render();
    assert.match(normal, /aria-label="统计结论"/);
    assert.deepEqual(panels(normal), STATS_PANELS.map(p => p.id));
    const order = ["diff", "position", "heat", "series"];
    const custom = render({ order: [...order, "heat", "removed"], overview: false, wide: ["position"] });
    assert.deepEqual(panels(custom), order);
    assert.match(textOf(custom), /「涨停样本」已在当前布局中隐藏 临时查看/);
    assert.match(textOf(custom), /情绪历史.*近 5 天.*情绪历史 · 2/);
    assert.doesNotMatch(custom, /aria-label="统计结论"|data-nav="samples"|data-nav="structure"|class="flow-cols"/);
    const nav = [...custom.matchAll(/data-nav="([^"]+)"/g)].map(m => m[1]);
    assert.equal(nav.length, 3);
    assert.equal(new Set(nav).size, 3);
    assert.deepEqual([...custom.matchAll(/data-chapter="([^"]+)"/g)].map(m => m[1]), nav);
    for (const id of nav) assert.equal(custom.split(`id="review-${id}"`).length, 2);
    assert.match(render({ order, overview: false, wide: [] }), /class="flow-cols"/);
  });
});

// 盘中的一份行情池与时点快照（持仓里放一只名字独特、浮盈很大的票，用来确认它不会出现在任何读数里）
const cohort = (median: number, up_rate: number) => ({ expected: 60, sample: 58, coverage_rate: 0.97, avg: median, median, up_count: 30, down_count: 28, up_rate, deep_loss_5: 2 });
const snap = (slot: string, median: number, live: Record<string, number> | null) => ({
  schema: 1, date: "2026-12-03", slot, captured_at: "", clock: slot, drift_minutes: 0, basis: "latest", prev_date: "2026-12-02",
  cohort: cohort(median, 0.59), live, gaps: [],
});
const ladderRow = (code: string, pct: number | null, at_limit: boolean | null) => ({ code, name: `昨板${code}`, boards: 1, sector: "", pct, today: pct != null, at_limit });
const WATCH = {
  date: "2026-12-03", clock: "10:55:07", phase: "morning", phase_label: "上午连续竞价", trading_day: true, detecting: false, poll_ms: 3000, quote_day: "2026-12-03",
  holdings: [{ code: "600999", name: "私密持仓股", price: 10, pct: 9.9, pnl_pct: 88.8 }],
  watchlist: [],
  ladder: { sample_date: "2026-12-02", quote_date: "2026-12-03", highest: 6, rows: [ladderRow("000001", 3.2, true), ladderRow("000002", -1.1, false), ladderRow("000003", 0.5, false), ladderRow("000004", null, null)] },
  turnover: null, bigcap: null,
  alerts: [{ id: "a1" }, { id: "a2" }],
  notes: [], rules: { surge_pct: 1.5, window_min: 5, cooldown_min: 10 }, source: "",
} as any;
const INTRADAY = {
  date: "2026-12-03", today: true, trading_day: true,
  slots: [
    { slot: "09:35", window_end: "", state: "saved", reason: null, snapshot: snap("09:35", 1.2, { limit_up: 30, broken: 6, limit_down: 2, highest_board: 6, broken_rate: 0.17 }) },
    { slot: "10:00", window_end: "", state: "saved", reason: null, snapshot: snap("10:00", 2.1, { limit_up: 48, broken: 11, limit_down: 1, highest_board: 6, broken_rate: 0.19 }) },
    { slot: "11:30", window_end: "", state: "upcoming", reason: null, snapshot: null },
  ],
  auction: snap("09:25", 0.2, null), auction_reason: null,
  checks: { set_date: "2026-12-02", items: [] }, warnings: [], gaps: [], basis_labels: { open: "开盘价", latest: "最新价" }, source: "", generated_at: "",
} as any;

test("历史与统计、今日的面板注册表自检为空；每章都有面板、每个面板都有场景", () => {
  assert.deepEqual(statsBoardIssues(), []);
  assert.deepEqual(todayBoardIssues(), []);
  assert.deepEqual(STATS_SCENES.map(s => s.title), ["总览", "近 5 天", "情绪历史", "涨停样本", "结构变化"]);
  for (const c of STATS_CHAPTERS) assert.ok(STATS_PANELS.some(p => p.chapter === c.id), c.id);
  for (const p of TODAY_PANELS) assert.ok(p.scene >= 1 && p.scene < TODAY_SCENES.length, p.id);
});

test("两张看板的场景 = 注册表：1 号以后的场景把全部面板放下，一个不落", async () => {
  await withRenderer(async r => {
    const { STATS_SCENE_DEFS } = await r.load("/src/verticals/finance/immersive/StatsImmersive.tsx");
    const { TODAY_SCENE_DEFS } = await r.load("/src/verticals/finance/immersive/TodayImmersive.tsx");
    const keysOf = (defs: { id: number; tiles: { key: string }[] }[]) => defs.filter(s => s.id > 0).flatMap(s => s.tiles.map(t => t.key)).sort();
    assert.deepEqual(keysOf(STATS_SCENE_DEFS), STATS_PANELS.map(p => p.id).sort());
    assert.deepEqual(keysOf(TODAY_SCENE_DEFS), TODAY_PANELS.map(p => p.id).sort());
  });
});

test("历史与统计读数：四章一句话和结论按数据拼，缺章不写、不写成 0", () => {
  const ro = statsReadouts(statsData);
  assert.equal(ro.weekly.sentence, "近 5 个交易日涨停 33→69 家；最高 9 板（新华传媒）；龙头谱系 1 只，1 只在收盘价区间高点。");
  assert.match(ro.history.sentence, /最高连板偏热/);
  assert.match(ro.samples.sentence, /全体涨停次日均 \+1\.45%、收红 54%/);
  assert.equal(ro.structure.short, "不可比");
  const c = statsConclusion(statsData);
  assert.deepEqual(c.parts, ["近 5 天涨停 33→69", "1 项偏热", "全体涨停次日均 +1.45%", "结构暂不可比"]);
  assert.equal(c.mood, "hot");
  assert.deepEqual(statsCore(statsData).map(x => `${x.label} ${x.text}`), ["涨停 69", "最高 9 板", "两头 1 项", "基准次日 +1.45%"]);
  assert.deepEqual(statsConclusion(EMPTY_STATS), { parts: [], line: "", mood: null });
  assert.ok(statsCore(EMPTY_STATS).every(x => x.text === "—"), "没取到写 —，不写 0");
});

test("今日读数：阶段、此刻结论、各章读数都取全市场和昨日涨停股，不碰持仓", () => {
  assert.equal(stageOf("pre_open", true), "pre");
  assert.equal(stageOf("auction", true), "auction");
  assert.equal(stageOf("closed", true), "closed");
  assert.equal(stageOf("morning" as any, false), "closed", "休市日按收盘后看");
  const c = todayConclusion("live", WATCH, INTRADAY);
  assert.deepEqual(c.parts, ["盘中 10:55", "10:00 快照：涨停 48、炸板 11、跌停 1，最高 6 板", "昨涨停中位 +0.50%，红盘 67%"], "手上只有 10:00 的，就写明是 10:00 的");
  assert.equal(c.mood, "hot");
  assert.deepEqual(todayCore(WATCH, INTRADAY).map(x => `${x.label} ${x.text}`), ["涨停 48", "跌停 1", "昨涨停中位 +0.50%", "昨涨停红/绿 2/1"]);
  assert.equal(todayChapterReadout("market", WATCH, INTRADAY).sentence, "昨日涨停股取到今天行情 3/4 只：上涨 2、下跌 1、封住 1；今天记下异动 2 条。");
  assert.equal(todayChapterReadout("path", WATCH, INTRADAY).sentence, "已存 2 个时点快照，最新 10:00；昨晚没写验证条件。");
  // 盘前没有快照：写前一个交易日和验证条件数
  assert.deepEqual(todayConclusion("pre", WATCH, INTRADAY).parts, ["盘前 10:55", "前一个交易日 2026-12-02", "昨晚没写验证条件"]);
  // 都没取到：不写成 0
  assert.ok(todayCore(null, null).every(x => x.text === "—"));
  const all = JSON.stringify([c, todayCore(WATCH, INTRADAY), ...(["yesterday", "plan", "auction", "band", "close", "path", "market", "themes"] as const).map(id => todayChapterReadout(id, WATCH, INTRADAY))]);
  assert.doesNotMatch(all, /私密持仓股|600999|88\.8/);
});

test("中途启动、当天一张时点快照都没有：全市场家数用此刻的盘中情绪，昨涨停中位按逐只报价现算", () => {
  const noSnap = { ...INTRADAY, slots: INTRADAY.slots.map((s: any) => ({ ...s, state: "missing", snapshot: null })) };
  const counts = { limit_up: 52, broken: 9, limit_down: 3, highest_board: 7, consec_count: 12, seal_rate: 0.85, broken_rate: 0.15, promotion_1to2: 0.31, promotion_all: 0.4 };
  const v = { ...WATCH, clock: "14:39:46", phase: "afternoon", live_now: { counts, at: "2026-12-03T06:39:30.000Z" } };
  const now = nowReading(v, noSnap);
  assert.equal(now.live?.limit_up, 52);
  assert.equal(now.label, "此刻 14:39");
  assert.equal(now.median, 0.5);
  assert.deepEqual(todayCore(v, noSnap).map(x => `${x.label} ${x.text}`), ["涨停 52", "跌停 3", "昨涨停中位 +0.50%", "昨涨停红/绿 2/1"]);
  assert.match(todayChapterReadout("band", v, noSnap).sentence, /^此刻 14:39：涨停 52、炸板 9、跌停 3，最高 7 板/);
  // 有比它新的时点快照就用快照；此刻读数更新就用此刻
  const snapAt = { ...INTRADAY, slots: INTRADAY.slots.map((s: any) => s.snapshot ? { ...s, snapshot: { ...s.snapshot, captured_at: "2026-12-03T06:40:00.000Z" } } : s) };
  assert.equal(nowReading(v, snapAt).live?.limit_up, 48);
  assert.equal(nowReading(v, snapAt).label, "10:00 快照");
  // 取不到时后端留着上一份：隔了几分钟还是它，不能再叫「此刻」；午休不算时间，下午刚开盘不误报
  assert.equal(nowReading({ ...v, clock: "14:42:31" }, noSnap).label, "停在 14:39，没更新上");
  assert.equal(nowReading({ ...v, clock: "13:01:10", live_now: { counts, at: "2026-12-03T03:31:05.000Z" } }, noSnap).label, "此刻 11:31");
  // 隔一阵再打开，先摆上次的、新的正在来：不说成没取到
  assert.equal(nowReading({ ...v, clock: "14:45:00", updating: true }, noSnap).label, "14:39 的，正在换新");
  assert.equal(nowReading({ ...v, clock: "14:45:00", live_now: { ...v.live_now!, waiting: true } }, noSnap).label, "14:39 的，正在换新");
  assert.equal(nowReading({ ...v, clock: "14:45:00", updating: true }, noSnap).stale, true, "写成一句话时照样带上是几点的");
  // 收盘后还是 14:39 那份：也是停住了；14:57 起家数不再取，收盘头一两分钟手上是 14:56 的，不算停住
  assert.equal(nowReading({ ...v, clock: "15:20:00", phase: "closed" }, noSnap).label, "停在 14:39，没更新上");
  assert.equal(nowReading({ ...v, clock: "15:01:00", phase: "closed", live_now: { counts, at: "2026-12-03T06:56:40.000Z" } }, noSnap).label, "此刻 14:56");
  // 收盘后到 17:00 名单还会变，写几点取的；17:00 定稿以后不再取，夜里看也不写成「此刻 17:04」
  assert.equal(nowReading({ ...v, clock: "15:20:00", phase: "closed", live_now: { counts, at: "2026-12-03T07:19:00.000Z" } }, noSnap).label, "此刻 15:19");
  const night = { ...v, clock: "21:30:00", phase: "closed", live_now: { counts, at: "2026-12-03T09:04:00.000Z" } };
  assert.deepEqual([nowReading(night, noSnap).label, nowReading(night, noSnap).stale], ["收盘", false]);
  assert.match(todayChapterReadout("band", night, noSnap).sentence, /^收盘：涨停 52、炸板 9、跌停 3/);
  // 停住的数写成一句话时带上是几点的；手上只有更早的时点快照也一样
  const held = todayConclusion("live", { ...v, clock: "14:45:00" }, noSnap).parts;
  assert.deepEqual([held[0], held[1]!.startsWith("停在 14:39，没更新上：涨停 52、炸板 9")], ["盘中 14:45", true]);
  assert.match(todayChapterReadout("band", { ...v, clock: "14:45:00" }, noSnap).sentence, /^停在 14:39，没更新上：涨停 52/);
  assert.match(todayConclusion("live", { ...v, live_now: null }, INTRADAY).parts[1]!, /^10:00 快照：涨停 48/);
  assert.equal(todayConclusion("live", v, noSnap).parts[1]!.startsWith("涨停 52"), true, "就是此刻的不多写");
  // 盘前、取数还没回来：写原因，不写成 0
  assert.equal(nowReading({ ...WATCH, phase: "pre_open", ladder: null }, noSnap).label, "开盘后出数");
  assert.equal(nowReading({ ...WATCH, live_now: { counts: null, at: null, reason: "盘中情绪没取到(超时)" } }, noSnap).label, "盘中情绪没取到(超时)");
  assert.equal(nowReading({ ...WATCH, live_now: null }, noSnap).live, null);
  // 「头一次还在取」：盘中、收盘后手上一份都没有、也没报过没取到。昨日复盘那一格等它先出（panelViews.tsx），盘前和没取到都不等；休市日等的是上一个交易日收盘的
  const pending = (extra: object, r: any = noSnap) => nowReading({ ...WATCH, live_now: null, ...extra } as any, r).pending;
  assert.equal(pending({}), true);
  assert.equal(pending({ phase: "closed" }), true);
  assert.deepEqual([pending({ trading_day: false, quote_day: "2026-12-03" }), pending({ trading_day: false, quote_day: null })], [true, false]);
  assert.deepEqual([pending({ phase: "pre_open" }), pending({ phase: "auction" }), pending({ live_now: { counts: null, at: null, reason: "超时" } }), pending({}, INTRADAY),
    nowReading(v, noSnap).pending, nowReading(null, null).pending], [false, false, false, false, false, false]);
});

test("休市日：家数和昨涨停都是上一个交易日收盘的，写明是哪天，不说成此刻", () => {
  const counts = { limit_up: 24, broken: 15, limit_down: 66, highest_board: 4, consec_count: 7, seal_rate: 0.62, broken_rate: 0.38, promotion_1to2: 0.07, promotion_all: 0.11 };
  const rows = WATCH.ladder.rows.map((x: any, i: number) => ({ ...x, today: false, at_limit: null, quote_time: i === 3 ? null : "20261203150003" }));
  const v = { ...WATCH, date: "2026-12-05", clock: "10:20:00", phase: "weekend", trading_day: false, quote_day: "2026-12-03", ladder: { ...WATCH.ladder, sample_date: "2026-12-02", quote_date: "2026-12-03", rows },
    live_now: { counts, at: "2026-12-03T07:00:00.000Z" } } as any;
  const now = nowReading(v, null);
  assert.deepEqual([now.label, now.live?.limit_up, now.median, now.at], ["12-03 收盘", 24, 0.5, "15:00"]);
  assert.deepEqual(todayCore(v, null).map(x => `${x.label} ${x.text}`), ["涨停 24", "跌停 66", "昨涨停中位 +0.50%", "昨涨停红/绿 2/1"]);
  assert.match(todayConclusion("closed", v, null).parts[1]!, /^12-03 收盘：涨停 24、炸板 15、跌停 66/, "写成一句话时带上是哪天的");
  // 家数没取到：昨涨停照出；那天没有报价的不算
  const bare = nowReading({ ...v, live_now: null }, null);
  assert.deepEqual([bare.label, bare.live, bare.median], ["取数中", null, 0.5], "正在取那天收盘的，不写成休市没有");
  assert.equal(nowReading({ ...v, live_now: { counts: null, at: null, reason: "盘中情绪没取到(超时)" } }, null).label, "盘中情绪没取到(超时)");
  assert.equal(nowReading({ ...v, live_now: null, quote_day: null }, null).label, "今天休市", "连上一个交易日是哪天都不知道，没得取");
  // 报价和梯队对不上那一天：不拿来充数
  assert.equal(nowReading({ ...v, quote_day: "2026-12-04" }, null).median, null);
  // 交易日照旧只认今天的报价
  assert.equal(nowReading({ ...v, date: "2026-12-04", clock: "09:40:00", phase: "morning", trading_day: true, live_now: null }, null).median, null);
  // 时点快照：休市日用上一个交易日那份，还在取时不拿今天空的那份顶；平时就是今天的
  const today = { date: "2026-12-05" } as any, last = { date: "2026-12-03" } as any;
  assert.deepEqual([sessionSlots({ r: today }), sessionSlots({ r: today, session: null }), sessionSlots({ r: today, session: last })], [today, null, last]);
});

test("看板总览和信息流章节画出来的是读数本身；持仓不出现在今日看板总览里", async () => {
  await withRenderer(async r => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { AiPageProvider } = await r.load("/src/core/ai/pageContext.tsx");
    const { TODAY_SCENE_DEFS } = await r.load("/src/verticals/finance/immersive/TodayImmersive.tsx");
    const { STATS_SCENE_DEFS } = await r.load("/src/verticals/finance/immersive/StatsImmersive.tsx");
    const { FlowChapter } = await r.load("/src/verticals/finance/review/feed/Flow.tsx");
    const wrap = (node: ReactNode) => textOf(r.html(() => createElement(MemoryRouter, {}, createElement(AiPageProvider, {}, node)), {}));

    const poll = { data: WATCH, live: true, error: null, refresh() {} };
    const tctx = { mode: "live", poll, r: INTRADAY, intraday: { state: "done", r: INTRADAY }, board: { view: null, error: null }, frame: null, replay: null, stage: "live" };
    const ov = TODAY_SCENE_DEFS[0].tiles as { key: string; render: (c: unknown) => ReactNode }[];
    const hero = wrap(ov.find(t => t.key === "ov-hero")!.render(tctx));
    assert.match(hero, /盘中 10:55/);
    assert.match(hero, /涨停 48、炸板 11、跌停 1，最高 6 板/);
    const band = wrap(ov.find(t => t.key === "ov-band")!.render(tctx));
    assert.match(band, /涨停 48/);
    assert.match(band, /异动 2 条/);
    assert.doesNotMatch(hero + band, /私密持仓股|88\.8/);
    // 回放：时点快照里没有逐分钟的异动，原地写不支持，不拿今天的行情冒充
    const tiles = TODAY_SCENE_DEFS.flatMap((s: { tiles: { key: string; render: (c: unknown) => ReactNode }[] }) => s.tiles);
    const replay = wrap(tiles.find((t: { key: string }) => t.key === "alerts")!.render({ ...tctx, mode: "replay", replay: { date: "2026-11-28", minute: 630, clock: "10:30", source: null, channels: ["intraday"], pinned: true } }));
    assert.match(replay, /这块不支持回放 回放的记录里没有个股报价与异动。/);

    const done = (data: unknown) => ({ state: "done", data });
    const desk = { day: "2026-10-09", weekly: done(views.weekly), history: done(views.history), samples: done(views.samples), structure: done(views.structure),
      reloadStructure() {}, days: 30, setDays() {}, data: statsData };
    const sctx = { desk, readouts: statsReadouts(statsData), conclusion: statsConclusion(statsData) };
    const sov = STATS_SCENE_DEFS[0].tiles as { key: string; render: (c: unknown) => ReactNode }[];
    assert.match(wrap(sov.find(t => t.key === "ov-hero")!.render(sctx)), /近 5 天涨停 33→69 · 1 项偏热/);
    const heat = wrap((STATS_SCENE_DEFS[1].tiles as { key: string; render: (c: unknown) => ReactNode }[]).find(t => t.key === "heat")!.render(sctx));
    assert.match(heat, /10-09 69 9板/);

    const chapter = wrap(createElement(FlowChapter, { id: "samples", index: 3, title: "涨停样本", readout: sctx.readouts.samples, rule: "规则", pending: false }, "正文"));
    assert.match(chapter, /涨停样本/);
    assert.match(chapter, /全体涨停次日均 \+1\.45%/);
    assert.match(chapter, /基准次日均 \+1\.45%/);
  });
});

test("退出历史与统计看板：停在哪章回哪章，总览回进来时那章", async () => {
  await withRenderer(async r => {
    const { statsExitPage } = await r.load("/src/verticals/finance/immersive/StatsImmersive.tsx");
    assert.equal(statsExitPage(1, null), "/shortline/weekly");
    assert.equal(statsExitPage(3, "/shortline/weekly"), "/shortline/samples");
    assert.equal(statsExitPage(0, "/shortline/structure?date=2026-10-09"), "/shortline/structure");
    assert.equal(statsExitPage(0, "/shortline/review"), "/shortline/weekly", "报告页不是统计章节，回默认章");
    assert.equal(statsExitPage(0, null), "/shortline/weekly");
  });
});
