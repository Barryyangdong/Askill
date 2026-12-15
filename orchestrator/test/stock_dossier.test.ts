import assert from "node:assert/strict";
import { test } from "node:test";

import type { DragonRow } from "../src/finance/shortline/dragon_review.ts";
import {
  alertVisible, assembleDossier, dayMemo, ladderDay, resetDossierCache, dossierSentence, ladderDayOf, minutePoints, sealTime, stockMinute, stockShortline, themeTreeOf, dailyBars, stockDaily,
  type DossierInputs, type LadderDay, type LadderRow,
} from "../src/finance/shortline/stock_dossier.ts";
import type { ServiceContext } from "../src/service.ts";
import { listViews } from "../src/views.ts";
import "../src/finance/shortline/register.ts";

const SYM = "300308";
const WINDOW = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"];
const now = new Date("2026-12-05T02:00:00Z");

const row = (over: Partial<LadderRow> = {}): LadderRow => ({
  code: SYM, name: "中际旭创", boards: 1, label: "1板", first_seal: "09:42:10", last_seal: "10:01:00", broken_times: 1, seal_fund: 1e8,
  reason: "CPO+光模块", tags: ["CPO", "光模块"], ...over,
});
const other = (code: string): LadderRow => row({ code, name: "别的票" });
const ok = (stocks: LadderRow[]): LadderDay => ({ ok: true, stocks });

function dragonRow(over: Partial<DragonRow> = {}): DragonRow {
  const empty = { buy: null, sell: null, net: null, turnover: null };
  return {
    symbol: SYM, name: "中际旭创", board: "SZ", pct: 10, span: 1,
    total: { ...empty, net: 5e7 }, institution: { ...empty, net: 1e7, seats: [] },
    hot: { ...empty, net: 3e7, seats: [
      { name: "", seat: "某营业部", buy: 1, sell: 0, net: 9e9, turnover: null },
      { name: "甲", seat: "甲营业部", buy: 2e7, sell: 0, net: 2e7, turnover: null },
      { name: "乙", seat: "乙营业部", buy: 0, sell: 5e7, net: -5e7, turnover: null },
    ] },
    ...over,
  };
}

function inputs(over: Partial<DossierInputs> = {}): DossierInputs {
  return {
    symbol: SYM, date: "2026-12-04", window: WINDOW,
    ladders: [ok([other("600000")]), { ok: false, reason: "超时" }, ok([row({ boards: 1, label: "1板" })]), ok([row({ boards: 2, label: "2板", tags: [] })])],
    themes: { ok: true, themes: [
      { tag: "机器人", limit_up: 9, highest: 6, state: "扩散中", members: [] },
      { tag: "CPO", limit_up: 5, highest: 2, state: "分化", members: [{ code: SYM, name: "中际旭创", boards: 2, label: "2板" }] },
      { tag: "光模块", limit_up: 5, highest: 4, state: null, members: [] },
      { tag: "算力", limit_up: 3, highest: 3, state: null, members: [{ code: SYM, name: "中际旭创", boards: 2, label: "2板" }] },
    ] },
    dragon: [
      { date: "2026-12-02", rows: [], verified: false },
      { date: "2026-12-03", rows: [dragonRow(), { ...dragonRow(), symbol: "600000" }], verified: true },
    ],
    alerts: [
      { date: "2026-12-03", rows: [
        { ts: "10:00:00", code: SYM, name: "中际旭创", kind: "封板", pct: 20, msg: "触及涨停", sources: ["全市场", "腾讯"] },
        { ts: "10:00:00", code: SYM, name: "中际旭创", kind: "封板", pct: 20, msg: "触及涨停", sources: ["昨日1板"] },
        { ts: "11:00:00", code: SYM, name: "中际旭创", kind: "开板", pct: 15, msg: "只因持仓", sources: ["持仓"] },
        { ts: "11:05:00", code: SYM, name: "中际旭创", kind: "急跌", pct: 12, msg: "英文键持仓", sources: ["holdings"] },
        { ts: "13:00:00", code: SYM, name: "中际旭创", kind: "急拉", pct: 18, msg: "自选加持仓", sources: ["自选", "持仓"] },
        { ts: "13:30:00", code: "600000", name: "别的", kind: "急拉", pct: 1, msg: "", sources: ["全市场"] },
      ] },
      { date: "2026-12-04", rows: [{ ts: "09:31:00", code: SYM, name: "中际旭创", kind: "急拉", pct: 5, msg: "", sources: ["全市场", "腾讯"] }] },
    ],
    now,
    ...over,
  };
}

test("assembleDossier:涨停、连板、没取到的那天不算没涨停", () => {
  const d = assembleDossier(inputs());
  assert.equal(d.name, "中际旭创");
  assert.deepEqual(d.window, WINDOW);
  assert.equal(d.days.length, 4);
  assert.equal(d.days[0]!.limit_up, false);
  assert.equal(d.days[0]!.missing, null);
  assert.equal(d.days[1]!.limit_up, false);
  assert.equal(d.days[1]!.missing, "2026-12-02 涨停池没取到");
  assert.equal(d.limit_up_count, 2);
  assert.equal(d.last_limit_up?.date, "2026-12-04");
  assert.equal(d.streak, 2);
  assert.ok(d.gaps.some((g) => g.includes("涨停池有 1 天没取到")));
  assert.ok(d.gaps.some((g) => g.includes("龙虎榜有 1 天没核验")));
});

test("assembleDossier:首板不算连板;窗口里没有涨停", () => {
  const one = assembleDossier(inputs({ ladders: [ok([]), ok([]), ok([]), ok([row()])] }));
  assert.equal(one.streak, null);
  const none = assembleDossier(inputs({ ladders: [ok([]), ok([]), ok([]), ok([])] }));
  assert.equal(none.limit_up_count, 0);
  assert.equal(none.last_limit_up, null);
});

test("assembleDossier:题材排名、成员先列、最高板;标签没进树的跳过", () => {
  // 最近一次涨停 tags 为空 → 用 reason 拆:CPO、光模块
  const d = assembleDossier(inputs());
  assert.deepEqual(d.themes.map((t) => t.tag), ["CPO", "算力", "光模块"]);
  const cpo = d.themes[0]!;
  assert.equal(cpo.rank, 2);
  assert.equal(cpo.of, 4);
  assert.deepEqual(cpo.member, { boards: 2, label: "2板" });
  assert.equal(cpo.is_top, true);
  const light = d.themes.find((t) => t.tag === "光模块")!;
  assert.equal(light.rank, 3); // 和 CPO 同 5 只,按树里顺序排在后面
  assert.equal(light.member, null);
  assert.equal(light.is_top, false);
  const calc = d.themes.find((t) => t.tag === "算力")!;
  assert.equal(calc.is_top, false);
  const missingTree = assembleDossier(inputs({ themes: { ok: false, reason: "超时" } }));
  assert.deepEqual(missingTree.themes, []);
  assert.ok(missingTree.gaps.some((g) => g.includes("题材树没取到")));
});

test("assembleDossier:当天树里已经没有它的题材,换成最近一次涨停那天的位置,写明是哪天", () => {
  // 最近一次涨停是 12-03(1板);12-04 当天不在池里、树里也没有它的题材
  const ladders = [ok([]), ok([]), ok([row({ boards: 1, label: "1板", tags: ["光模块"] })]), ok([])];
  const faded = { ok: true as const, themes: [{ tag: "机器人", limit_up: 9, highest: 6, state: "扩散中", members: [] }] };
  const before = { ok: true as const, themes: [
    { tag: "算力", limit_up: 8, highest: 3, state: null, members: [] },
    { tag: "光模块", limit_up: 3, highest: 1, state: "分化", members: [{ code: SYM, name: "中际旭创", boards: 1, label: "1板" }] },
  ] };
  const d = assembleDossier(inputs({ ladders, themes: faded, lastThemes: before }));
  assert.equal(d.theme_date, "2026-12-03");
  assert.deepEqual(d.themes.map((t) => `${t.tag} ${t.rank}/${t.of} ${t.member?.label ?? "-"}`), ["光模块 2/2 1板"]);
  assert.match(d.sentence, /所属「光模块」12-03 涨停 3 只，排第 2，题材最高 1 板（12-04 的题材树里已经没有它的题材）/);
  // 当天树里有就用当天的,不换
  const same = assembleDossier(inputs());
  assert.equal(same.theme_date, "2026-12-04");
  // 那天的树没取到:写进缺口,题材留空
  const miss = assembleDossier(inputs({ ladders, themes: faded, lastThemes: { ok: false, reason: "超时" } }));
  assert.deepEqual(miss.themes, []);
  assert.ok(miss.gaps.some((g) => g.startsWith("2026-12-03 题材树没取到")));
});

test("assembleDossier:龙虎榜只留这只,席位按净额绝对值排,无名席位不列", () => {
  const d = assembleDossier(inputs());
  assert.equal(d.dragon.length, 1);
  const g = d.dragon[0]!;
  assert.equal(g.date, "2026-12-03");
  assert.deepEqual(g.hot.map((s) => s.name), ["乙", "甲"]);
  assert.equal(g.total_net, 5e7);
  assert.equal(g.hot_net, 3e7);
  assert.equal(g.institution_net, 1e7);
});

test("assembleDossier:只因持仓的异动不收,自选+持仓的收;同一时刻去重;新的在前", () => {
  const d = assembleDossier(inputs());
  assert.deepEqual(d.alerts.map((a) => `${a.date} ${a.ts} ${a.kind}`), [
    "2026-12-04 09:31:00 急拉", "2026-12-03 13:00:00 急拉", "2026-12-03 10:00:00 封板",
  ]);
  assert.ok(!d.alerts.some((a) => a.msg.includes("只因持仓") || a.msg.includes("英文键持仓")));
  assert.equal(alertVisible(["持仓"]), false);
  assert.equal(alertVisible(["持仓", "腾讯"]), false);
  assert.equal(alertVisible(["positions"]), false);
  assert.equal(alertVisible(["自选", "持仓"]), true);
  assert.equal(alertVisible(["昨日3板"]), true);
});

const noHalfWidth = (s: string) => {
  assert.ok(!s.includes(","), s);
  assert.ok(!s.includes(";"), s);
  assert.equal(s.replace(/\d{2}:\d{2}:\d{2}/g, "").includes(":"), false, s);
};

test("dossierSentence:当天涨停开头、带题材和龙虎榜,全角标点", () => {
  const d = assembleDossier(inputs());
  assert.equal(d.sentence,
    "12-04 涨停，2板（首封 09:42:10，开板 1 次，原因：CPO+光模块）；近 4 个交易日涨停 2 次（另有 1 天涨停池没取到）；所属「CPO」12-04 涨停 5 只，排第 2，题材最高 2 板；12-03 上龙虎榜");
  noHalfWidth(d.sentence);
});

test("dossierSentence:最近一次在之前;没有涨停;原因里的半角逗号换掉", () => {
  const earlier = assembleDossier(inputs({ ladders: [ok([]), ok([]), ok([row({ boards: 2, label: "2板", reason: "CPO,光模块", broken_times: 0 })]), ok([])], dragon: [] }));
  assert.equal(earlier.sentence,
    "近 4 个交易日涨停 1 次，最近一次 12-03 2板（首封 09:42:10，没开板，原因：CPO，光模块）；所属「CPO」12-04 涨停 5 只，排第 2，题材最高 2 板");
  noHalfWidth(earlier.sentence);
  const none = assembleDossier(inputs({ ladders: [ok([]), ok([]), ok([]), ok([])], themes: { ok: true, themes: [] }, dragon: [] }));
  assert.equal(none.sentence, "近 4 个交易日没有涨停");
  const { sentence: _s, ...body } = none;
  assert.equal(dossierSentence({ ...body, days: body.days.map((x) => ({ ...x, missing: `${x.date} 涨停池没取到` })) }), "近 4 个交易日的涨停池都没取到");
});

test("ladderDayOf / themeTreeOf:解析信封,日期对不上算没取到", () => {
  const env = { status: "ok", extra: { result: { date: "2026-12-04", ladder: { available: true, levels: [
    { boards: 2, stocks: [{ code: SYM, name: "中际旭创", boards: 2, label: "2板", first_seal: "093018", last_seal: "93500", broken_times: 0, seal_fund: 1, reason: "CPO", tags: ["CPO"] }] },
    { boards: 1, stocks: [{ code: "600000", name: "浦发银行", label: "1板", first_seal: "092500" }] },
  ] } } } };
  const l = ladderDayOf(env, "2026-12-04");
  assert.ok(l.ok);
  assert.equal(l.stocks.length, 2);
  assert.equal(l.stocks[0]!.first_seal, "09:30:18");
  assert.equal(l.stocks[0]!.last_seal, "09:35:00");
  assert.equal(l.stocks[1]!.boards, 1);
  assert.equal(ladderDayOf(env, "2026-12-03").ok, false);
  assert.equal(ladderDayOf({ status: "failed" }, "2026-12-04").ok, false);
  assert.equal(sealTime("abc"), null);
  const t = themeTreeOf({ status: "ok", extra: { result: { date: "2026-12-04", tree: { available: true, themes: [
    { tag: "CPO", limit_up: 5, highest: 2, state: "分化", members: [{ code: SYM, name: "中际旭创", boards: 2, label: "2板" }] },
  ] } } } }, "2026-12-04");
  assert.ok(t.ok);
  assert.equal(t.themes[0]!.members[0]!.code, SYM);
});

test("minutePoints:按时间对齐,均价 = 成交额 ÷ (手数 × 100)", () => {
  const r = minutePoints({
    code: "sz300308",
    minute: { date: "2026-12-04", prev_close: 494.61, points: [
      { time: "09:30", price: 489.2, volume_cum: 3264, amount_cum: 159674880 },
      { time: "09:31", price: 493.13, volume_cum: 11083, amount_cum: 543557577.01 },
      { time: "09:32", price: 493, volume_cum: 12000 },
    ] },
    fund: { date: "2026-12-04", points: [{ time: "09:30", main_net_yuan: 100 }, { time: "09:31", main_net_yuan: -50 }] },
    errors: {},
  });
  assert.equal(r.date, "2026-12-04");
  assert.equal(r.prev_close, 494.61);
  assert.deepEqual(r.points[0], { time: "09:30", price: 489.2, avg: 489.2, main_net: 100 });
  assert.equal(r.points[1]!.avg, 490.443);
  assert.equal(r.points[1]!.main_net, -50);
  assert.deepEqual(r.points[2], { time: "09:32", price: 493, avg: null, main_net: null });
  assert.deepEqual(r.gaps, []);
  const noFund = minutePoints({ minute: { date: "2026-12-04", points: [{ time: "09:30", price: 1, volume_cum: 1, amount_cum: 100 }] }, errors: { fund: "ValueError: 空的" } });
  assert.equal(noFund.points[0]!.main_net, null);
  assert.equal(noFund.gaps.length, 1);
  assert.match(noFund.gaps[0]!, /主力净流入没取到/);
  const stale = minutePoints({ minute: { date: "2026-12-04", points: [{ time: "09:30", price: 1 }] }, fund: { date: "2026-12-03", points: [{ time: "09:30", main_net_yuan: 1 }] } });
  assert.equal(stale.points[0]!.main_net, null);
  assert.deepEqual(stale.gaps, ["主力净流入是 2026-12-03 的，和分时（2026-12-04）不是同一天，没对上", "均价没画：源站分时没给成交额"]);
});

test("minutePoints:科创板成交量是股,均价不再小 100 倍;北交所没有成交额就不画均价", () => {
  // 688981 2026-12-15 实测数字:按手算均价是 1.21,现价 121
  const star = minutePoints({
    code: "sh688981",
    minute: { date: "2026-12-15", prev_close: 119.3, points: [
      { time: "09:30", price: 119.2, volume_cum: 1_000_000, amount_cum: 119_200_000 },
      { time: "15:00", price: 121.16, volume_cum: 28_501_431, amount_cum: 3_458_524_706.92 },
    ] },
    errors: { fund: "ValueError: 空的" },
  });
  assert.equal(star.points[0]!.avg, 119.2);
  assert.equal(star.points[1]!.avg, 121.346);
  assert.ok(!star.gaps.some((g) => g.startsWith("均价")));
  const bse = minutePoints({
    code: "bj920118",
    minute: { date: "2026-12-15", prev_close: 15.9, points: [{ time: "09:30", price: 15.95, volume_cum: 100 }, { time: "15:00", price: 15.92, volume_cum: 2198 }] },
    errors: { fund: "ValueError: 空的" },
  });
  assert.deepEqual(bse.points.map((p) => p.avg), [null, null]);
  assert.ok(bse.gaps.includes("均价没画：源站分时没给成交额"));
  const odd = minutePoints({ minute: { date: "2026-12-15", points: [{ time: "09:30", price: 10, volume_cum: 10, amount_cum: 5 }] }, errors: {} });
  assert.equal(odd.points[0]!.avg, null);
  assert.ok(odd.gaps.some((g) => g.includes("按手、按股算都不在")));
});

test("视图登记;代码不对直接拒绝", async () => {
  const ids = listViews().map((v) => v.id);
  assert.ok(ids.includes("stock_shortline"));
  assert.ok(ids.includes("stock_minute"));
  assert.ok(ids.includes("stock_daily"));
  const ctx: ServiceContext = { repoRoot: "", dataRoot: "/nonexistent", python: "", node: "" };
  const signal = new AbortController().signal;
  await assert.rejects(stockShortline(ctx, { symbol: "30030" }, signal), { code: "bad_query" });
  await assert.rejects(stockShortline(ctx, { symbol: "510300" }, signal), { code: "bad_query" });
  await assert.rejects(stockShortline(ctx, { symbol: SYM, date: "2099-01-01" }, signal), { code: "bad_query" });
  await assert.rejects(stockMinute(ctx, { symbol: "abc" }, signal), { code: "bad_query" });
  await assert.rejects(stockDaily(ctx, { symbol: "abc" }, signal), { code: "bad_query" });
});

test("dailyBars:日期升序去重，开高低收缺一样或不是正数的整根丢掉，成交量缺了记 null", () => {
  const bars = dailyBars({ kline: { bars: [
    { date: "2026-12-04", open: 10, close: 10.5, high: 10.8, low: 9.9, volume: 1200 },
    { date: "2026-12-03", open: 9.8, close: 10, high: 10.1, low: 9.7, volume: 900 },
    { date: "2026-12-04", open: 10, close: 10.6, high: 10.8, low: 9.9, volume: 1300 },
    { date: "2026-12-05", open: 0, close: 10, high: 10.1, low: 9.7, volume: 1 },
    { date: "坏日期", open: 1, close: 1, high: 1, low: 1, volume: 1 },
    { date: "2026-12-07", open: 10.6, close: 11, high: 11.2, low: 10.5, volume: null },
  ] } });
  assert.deepEqual(bars.map((b) => b.date), ["2026-12-03", "2026-12-04", "2026-12-07"]);
  assert.equal(bars[1]!.close, 10.6, "同一天后来的那根为准");
  assert.equal(bars[2]!.volume, null);
  assert.deepEqual(dailyBars({}), []);
});

test("ladderDay:过去的日子没取到记 30 分钟不重取;今天没取到每次都重取;取到了就清掉记录", async () => {
  resetDossierCache();
  const signal = new AbortController().signal;
  let calls = 0;
  const empty = async () => { calls++; return { status: "failed", extra: {} }; };
  const t0 = new Date("2026-12-05T02:00:00Z");
  assert.equal((await ladderDay("/r", "2026-11-10", "2026-12-05", t0, signal, empty)).ok, false);
  assert.equal((await ladderDay("/r", "2026-11-10", "2026-12-05", new Date(t0.getTime() + 60_000), signal, empty)).ok, false);
  assert.equal(calls, 1, "30 分钟内不再去源站");
  await ladderDay("/r", "2026-11-10", "2026-12-05", new Date(t0.getTime() + 31 * 60_000), signal, empty);
  assert.equal(calls, 2, "过了 30 分钟再试一次");
  await ladderDay("/r", "2026-12-05", "2026-12-05", t0, signal, empty);
  await ladderDay("/r", "2026-12-05", "2026-12-05", t0, signal, empty);
  assert.equal(calls, 4, "今天的不记");
  await ladderDay("/other", "2026-11-10", "2026-12-05", t0, signal, empty);
  assert.equal(calls, 5, "按数据目录分开记");
  resetDossierCache();
});

test("dayMemo:过去的日子记 30 分钟,今天的每次都取", async () => {
  const memo = new Map<string, { at: number; value: number }>();
  let calls = 0;
  const load = async () => ++calls;
  const t0 = new Date("2026-12-05T02:00:00Z");
  assert.equal(await dayMemo(memo, "/r", "2026-11-30", "2026-12-05", t0, load), 1);
  assert.equal(await dayMemo(memo, "/r", "2026-11-30", "2026-12-05", new Date(t0.getTime() + 60_000), load), 1);
  assert.equal(await dayMemo(memo, "/r", "2026-11-30", "2026-12-05", new Date(t0.getTime() + 31 * 60_000), load), 2);
  await dayMemo(memo, "/r", "2026-12-05", "2026-12-05", t0, load);
  assert.equal(await dayMemo(memo, "/r", "2026-12-05", "2026-12-05", t0, load), 4);
});
