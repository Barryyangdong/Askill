import { createElement as h } from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { withRenderer, textOf } from "./helpers/render.ts";
import { focusContext, linkTopics, topicRows } from "../src/verticals/finance/atlas/model.ts";
import { ATLAS_SKIP, watchMarket, watchStockRows } from "../src/verticals/finance/atlas/watch.ts";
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
  const early = watchMarket({ ...data, themes: { view: { quote_day: day, vane: { data: { market: { indices: [], indices_reason: "09:25 集合竞价撮合后才有今天的指数", weights: [] } } } } } } as unknown as WatchData);
  assert.deepEqual([early.panels[0]!.title, early.panels[0]!.rows, early.panels[0]!.empty], ["主要指数", [], "09:25 集合竞价撮合后才有今天的指数"]);
  // 顶上一排：涨停、炸板、跌停、最高板挨着放；不再有只是在数名单条数的「异动」
  assert.deepEqual(other.metrics.map((q) => q.label), ["分档上涨", "分档下跌", "涨停", "炸板", "跌停", "最高板", "昨涨停中位", "昨涨停红盘率", "成交额"]);
  assert.equal(other.metrics.find((q) => q.label === "炸板")?.text, "—", "没取到写「—」，不写 0");
});

test("全屏的市场异动写清是哪个题材、哪个指数变成什么样，不是一排一样的「题材等级升档」", () => {
  const event = (ts: string, kind: string, title: string, msg: string, extra = {}) => ({ id: ts, ts, at: "", kind, title, msg, ...extra });
  const quote = {
    date: day, quote_day: day, clock: "10:50", holdings: [], watchlist: [],
    alerts: [{ ...stock, ts: "10:40:00", sources: ["昨日梯队"], kind: "急拉", pct: 4 }],
    events: [
      event("10:41:53", "grade", "题材等级升档", "题材「数字经济」升到主线（5 档）", { theme: "a" }),
      event("10:45:14", "market", "跌停家数增加", "跌停家数 166 秒内增加 5 家，现在 26 家"),
      event("10:46:50", "grade", "题材等级升档", "「粤港澳自贸区」「无人机」 2 个题材升到强势（4 档），合起来 8 只涨停股", { theme: "b" }),
      event("10:47:20", "market", "科创50急跌", "科创50 3 分钟内急跌 -0.45%"),
      event("10:48:00", "position", "持仓状态变化", "持仓 私有样本：跌破均价线", { personal: true }),
    ],
  };
  const m = watchMarket({ poll: { data: quote }, board: { view: null }, themes: { view: null } } as unknown as WatchData);
  const rows = m.panels.find((p) => p.id === "alerts")!.rows;
  assert.deepEqual(rows.map((x) => [x.label, x.value]), [
    ["科创50急跌 -0.45%", "10:47"],
    ["「粤港澳自贸区」「无人机」 2 个题材升到强势，合起来 8 只涨停股", "10:46"],
    ["跌停家数增加 5 家，现在 26 家", "10:45"],
    ["「数字经济」升到主线", "10:41"],
    ["公开样本 急拉", "10:40"],
  ]);
  assert.deepEqual([rows.at(-1)!.note, rows.at(-1)!.tone], ["今天 +4.00%", "up"]);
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

test("全屏「全部题材」一格只放得下六个：按地区、政策圈的大名单排到真正的热点后面", () => {
  const row = (name: string, limit_up: number, wide?: true) => ({ code: name, name, level: 2, limit_up, pct: -0.5, ...(wide ? { wide } : {}) });
  const m = watchMarket({
    replay: null, frame: null, poll: { data: null }, board: { view: { quote_day: day, themes: {}, ranks: {}, vane: {}, breadth: {} } },
    themes: { view: { quote_day: day, themes: { data: { date: day, level2: [row("数字经济", 9, true), row("数据要素", 8), row("粤港澳自贸区", 7, true), row("无人机", 6)] } } } },
  } as unknown as WatchData);
  assert.deepEqual(m.panels.find((p) => p.title === "全部题材")!.rows.map((x) => [x.label, x.value]), [["数据要素", "8"], ["无人机", "6"], ["数字经济", "9"], ["粤港澳自贸区", "7"]]);
});

test("全屏「涨跌分布」：撮合前写几点才有，不写成 0 家涨 0 家跌", () => {
  const m = watchMarket({
    replay: null, frame: null, poll: { data: null }, themes: { view: null },
    board: { view: { quote_day: day, themes: {}, ranks: {}, vane: {}, breadth: { data: null, reason: "09:25 集合竞价撮合后才有今天的涨跌分布" } } },
  } as unknown as WatchData);
  const panel = m.panels.find((p) => p.title === "涨跌分布")!;
  assert.deepEqual([panel.rows, panel.distribution, panel.empty], [[], undefined, "09:25 集合竞价撮合后才有今天的涨跌分布"]);
});

test("全屏「情绪路径」：一个时点都还没存上时摆此刻的读数，不拿昨涨停的个股凑；存上以后按时点列", () => {
  const rows = [9, 3, -2].map((pct, i) => ({ code: "60000" + i, name: "昨涨停" + i, pct, price: 10, today: true, boards: 1, at_limit: false, limit: null }));
  const path = (slots: unknown[], ladder: unknown = { sample_date: "2026-12-11", quote_date: day, highest: 1, rows }) => watchMarket({
    replay: null, frame: null, themes: { view: null }, board: { view: null }, r: { date: day, checks: { set_date: null, items: [] }, slots },
    poll: { data: { date: day, quote_day: day, clock: "09:31:00", phase: "morning", holdings: [], watchlist: [], alerts: [], events: [], ladder,
      live_now: { counts: { limit_up: 12, broken: 1, limit_down: 2, highest_board: 3 }, at: day + "T01:31:00Z" } } },
  } as unknown as WatchData).panels.find((p) => p.title === "情绪路径")!;
  assert.deepEqual(path([]).rows, [{ label: "此刻", note: "涨停 12", value: "+3.00%", tone: "up" }]);
  assert.deepEqual(path([], null).rows, []);
  assert.equal(path([], null).empty, "09:35 起每个时点存一次");
  const saved = path([{ slot: "09:35", state: "saved", snapshot: { slot: "09:35", captured_at: day + "T01:35:10Z", cohort: { median: -1.5 }, live: { limit_up: 20 } } }]);
  assert.deepEqual(saved.rows, [{ label: "09:35", note: "涨停 20", value: "-1.50%", tone: "down" }]);
});

test("全屏「收盘定稿」和三格验证：盘中还没到点、昨晚没写都照实写，不写成没保存、没取到", () => {
  const read = (state: string, items: unknown[]) => {
    const m = watchMarket({
      replay: null, frame: null, themes: { view: null }, board: { view: null },
      r: { date: day, checks: { set_date: null, items }, slots: [{ slot: "15:00", state, snapshot: null }] },
      poll: { data: { date: day, quote_day: day, clock: "14:00", phase: "afternoon", holdings: [], watchlist: [], alerts: [], events: [] } },
    } as unknown as WatchData);
    return (id: string) => { const p = m.panels.find((x) => x.id === id)!; return p.rows.length ? p.rows.map((x) => x.label + " " + x.value).join(" | ") : p.empty; };
  };
  const before = read("upcoming", []);
  assert.equal(before("close"), "收盘快照 15:00 后存");
  assert.equal(before("status"), day + " 14:00 | 行情 正常");
  for (const id of ["plan", "checks", "planLive"]) assert.equal(before(id), "没写验证条件", id);
  const point = (value: number | null) => ({ points: [{ slot: "10:00", value }] });
  const after = read("failed", [point(1), point(null)]);
  assert.equal(after("close"), "收盘快照 没存上");
  assert.equal(after("plan"), "共 2 条");
  assert.equal(after("checks"), "已有读数 1 / 2 条");
  assert.equal(after("planLive"), "按时点对照 2 条");
});

test("全屏「连板天梯」：强的排前；午休、竞价没有封单时按涨停价数，不写「— / 3」；「自选股」列出动得最大的几只", () => {
  const row = (name: string, pct: number, more: object) => ({ code: "60000" + pct, name, pct, price: 10, today: true, boards: 1, ...more });
  const ladder = (rows: unknown[]) => watchMarket({
    replay: null, frame: null, themes: { view: null }, board: { view: null }, r: null,
    poll: { data: { date: day, quote_day: day, clock: "11:32:00", phase: "lunch", holdings: [], watchlist: [], alerts: [], events: [], ladder: { sample_date: "2026-12-09", quote_date: day, highest: 1, rows } } },
  } as unknown as WatchData).panels.find((p) => p.title === "实时连板天梯")!.rows[0]!;
  const lunch = ladder([row("跌的", -3, { at_limit: null, limit: null }), row("封着的", 10, { at_limit: null, limit: "up" }), row("红的", 2, { at_limit: null, limit: null })]);
  assert.equal(lunch.value, "1 / 3");
  assert.deepEqual(lunch.members!.map((m) => m.name), ["封着的", "红的", "跌的"]);
  assert.equal(ladder([row("开了板", 9, { at_limit: false, limit: null }), row("封着的", 10, { at_limit: true, limit: "up" })]).value, "1 / 2");
  assert.equal(ladder([row("老回放帧", 9, { at_limit: null })]).value, "— / 1");
  const mine = watchStockRows([row("小动", 1, {}), row("大跌", -8, {}), row("没取到", 0, { pct: null }), row("停牌", 3, { today: false }), row("大涨", 5, {})] as never);
  assert.deepEqual(mine.map((r) => [r.label, r.value, r.tone]), [["大跌", "-8.00%", "down"], ["大涨", "+5.00%", "up"], ["小动", "+1.00%", "up"]]);
});

test("全屏看板的读数条：成交额过万亿写成万亿，和盯盘页一个写法", () => {
  const big = watchMarket({
    replay: null, frame: null, poll: { data: null }, themes: { view: null },
    r: { date: day, checks: { set_date: null, items: [] }, slots: [{ slot: "15:00", state: "saved", snapshot: { slot: "15:00", captured_at: day + "T07:00:40Z", cohort: {}, live: { limit_up: 62, broken: 23, limit_down: 14, highest_board: 3 } } }] },
    board: { view: { quote_day: day, themes: {}, ranks: {}, vane: {}, breadth: { data: { date: day, volume: { amount_yuan: 1.183345e12 }, dist: { up: 2869, down: 2294, bins: [] } } } } },
  } as unknown as WatchData).metrics.map(m => `${m.label} ${m.text}`).join(" ");
  assert.match(big, /涨停 62 炸板 23 跌停 14 最高板 3 板 .*成交额 1\.18 万亿$/);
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

test("休市日打开全屏：昨日梯队、连板天梯、行情池这几格是上一个交易日收盘的，不空着", () => {
  const row = (code: string, boards: number, pct: number, limit: string | null, stamp = "20261210150003") =>
    ({ code, name: `样本${code}`, boards, label: "", sector: "", price: 10, pct, quote_time: stamp, today: false, at_limit: null, limit });
  const rows = [row("600001", 2, 10, "up"), row("600002", 1, 9.9, "up"), row("600003", 1, -3, null), row("600004", 1, 5, null, "20261209150003")];
  const quote = { date: "2026-12-12", clock: "09:20:00", phase: "weekend", trading_day: false, quote_day: day, holdings: [], watchlist: [], alerts: [], events: [], notes: [],
    ladder: { sample_date: "2026-12-09", quote_date: day, highest: 2, rows } };
  const market = (over: object = {}) => watchMarket({ poll: { data: { ...quote, ...over } }, board: { view: null }, themes: { view: null } } as unknown as WatchData);
  const cells = (m: ReturnType<typeof market>, id: string) => m.panels.find((p) => p.id === id)!;
  const shut = market();
  assert.deepEqual(cells(shut, "ladderNames").rows.map((x) => `${x.label} ${x.value}`), ["样本600001 +10.00%", "样本600002 +9.90%", "样本600003 -3.00%"], "那天没有报价的不列");
  assert.deepEqual(cells(shut, "liveLadder").rows.map((x) => `${x.label} ${x.value}`), ["昨 2 板 1 / 1", "昨 1 板 1 / 2"]);
  assert.deepEqual(cells(shut, "pool").rows.map((x) => `${x.label} ${x.value}`), ["有报价 3", "红盘 2", "绿盘 1"]);
  // 各时点快照也看那一天的；还在取就写等着，不拿今天空的那份顶
  const slot = { slot: "15:00", state: "saved", snapshot: { slot: "15:00", captured_at: day + "T07:00:40Z", cohort: { median: -1.88 }, live: { limit_up: 24 } } };
  const saved = (session: unknown) => watchMarket({ poll: { data: quote }, board: { view: null }, themes: { view: null }, r: { date: "2026-12-12", checks: null, slots: [] }, session } as unknown as WatchData);
  assert.deepEqual(cells(saved({ date: day, slots: [slot] }), "slots").rows.map((x) => `${x.label} ${x.value} ${x.note}`), ["15:00 -1.88% 涨停 24"]);
  assert.deepEqual(cells(saved({ date: day, slots: [slot] }), "close").rows.map((x) => `${x.label} ${x.value}`), ["收盘快照 已保存"]);
  const auction = { cohort: { median: 1.98, up_rate: 0.69, by_tier: {} } };
  assert.deepEqual(cells(saved({ date: day, slots: [slot], auction, checks: { set_date: "2026-12-09", items: [{ points: [{ value: 1 }] }, { points: [] }] } }), "auction").rows.map((x) => `${x.label} ${x.value}`), ["昨板中位 +1.98%", "高开占比 69%"]);
  assert.deepEqual([cells(saved(null), "slots").rows.length, cells(saved(null), "close").empty], [0, "等待对应交易日行情"]);
  assert.equal(market({ ladder: null }).panels.find((x) => x.id === "ladderNames")!.empty, "等待对应交易日行情", "还没到手的不说成没有");
  assert.equal(shut.stamp, "今天休市", "不写成「12-10 09:20」");
  // 交易日里还没有今天的报价：照旧等，不拿旧的充数
  const open = market({ date: day, phase: "morning", trading_day: true });
  assert.deepEqual([cells(open, "ladderNames").rows.length, cells(open, "close").empty, open.stamp], [0, "等待对应交易日行情", "12-10 09:20:00"]);
});
