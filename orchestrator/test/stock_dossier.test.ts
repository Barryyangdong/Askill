import assert from "node:assert/strict";
import { test } from "node:test";

import type { DragonRow } from "../src/finance/shortline/dragon_review.ts";
import {
  alertVisible, assembleDossier, dayMemo, ladderDay, resetDossierCache, dossierSentence, ladderDayOf, sealTime, stockMinute, stockShortline, stockDaily, settledDragon,
  type DossierInputs, type LadderDay, type LadderMore, type LadderRow,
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
/** n 只别的票,涨停原因一样 */
const crowd = (from: number, n: number, reason: string, boards = 1): LadderRow[] => Array.from({ length: n }, (_, i) =>
  row({ code: String(from + i), name: `票${from + i}`, boards, label: `${boards}板`, first_seal: "10:00:00", reason, tags: reason.split("+") }));
const ok = (stocks: LadderRow[], more: Partial<LadderMore> = {}): LadderDay => ({ ok: true, stocks, more: { total: stocks.length, reasons: true, unknown: [], prev: true, fell: [], ...more } });
/** 12-04 别的票:机器人 9 只(两种写法)、CPO 4 只、光模块 4 只(最高 4 板)、回购 7 只 */
const FIELD = [...crowd(600100, 5, "人形机器人"), ...crowd(600110, 4, "机器人零部件", 3), ...crowd(600120, 4, "CPO"), ...crowd(600130, 4, "光模块", 4), ...crowd(600140, 7, "回购")];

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
    ladders: [ok([other("600000")]), { ok: false, reason: "超时" }, ok([row({ boards: 1, label: "1板" })]), ok([row({ boards: 2, label: "2板", reason: "CPO+光模块+回购", tags: ["CPO", "光模块", "回购"] }), ...FIELD])],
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

test("assembleDossier:写明所看那天的涨停池是什么时候存下的;不知道写 null,没给就不写这一项", () => {
  const at = Date.parse("2026-12-10T17:30:00+08:00");
  assert.deepEqual(assembleDossier(inputs({ poolsAt: { ladder: at } })).pools_at, { ladder: "2026-12-10T09:30:00.000Z" });
  assert.deepEqual(assembleDossier(inputs({ poolsAt: { ladder: null } })).pools_at, { ladder: null });
  assert.equal("pools_at" in assembleDossier(inputs()), false, "复盘存档里合成的那种不是按天读数现拼的");
});

test("assembleDossier:首板不算连板;窗口里没有涨停", () => {
  const one = assembleDossier(inputs({ ladders: [ok([]), ok([]), ok([]), ok([row()])] }));
  assert.equal(one.streak, null);
  const none = assembleDossier(inputs({ ladders: [ok([]), ok([]), ok([]), ok([])] }));
  assert.equal(none.limit_up_count, 0);
  assert.equal(none.last_limit_up, null);
});

test("assembleDossier:题材按题材线数,名次一样的并列;回购这类公司自己的事不算题材,也不占名次", () => {
  const d = assembleDossier(inputs());
  assert.deepEqual(d.themes.map((t) => `${t.tag} ${t.limit_up} 只 ${t.rank}/${t.of} 最高${t.highest}`), ["CPO 5 只 2/3 最高2", "光模块 5 只 2/3 最高4"]);
  const [cpo, light] = d.themes;
  assert.deepEqual([cpo!.member, cpo!.is_top, light!.is_top], [{ boards: 2, label: "2板" }, true, false]);
  assert.equal(d.theme_date, "2026-12-04");
  // 只有公司自己的事:没有位置可说,不硬找一个
  assert.deepEqual(assembleDossier(inputs({ ladders: [ok([]), ok([]), ok([]), ok([row({ reason: "回购", tags: ["回购"] }), ...FIELD])] })).themes, []);
  // 涨停原因没取到:名单还在,题材排不出来,写进缺口
  const bare = assembleDossier(inputs({ ladders: [ok([]), ok([]), ok([]), ok([row({ reason: null, tags: [] })], { reasons: false })] }));
  assert.deepEqual([bare.limit_up_count, bare.themes], [1, []]);
  assert.ok(bare.gaps.includes("2026-12-04 的涨停原因没取到，它在哪条题材线里排不出来"), bare.gaps.join(" / "));
});

test("assembleDossier:原因写的是少见的叫法,也找得到它所在的线(2026-12-25 的全市场最高标,原来写着没有对应的题材)", () => {
  const mine = row({ boards: 4, label: "4板", reason: "机器人关节模组壳体+低空经济", tags: ["机器人关节模组壳体", "低空经济"] });
  const d = assembleDossier(inputs({ ladders: [ok([]), ok([]), ok([]), ok([mine, ...FIELD])] }));
  // 低空经济只有它一只,票全在「机器人」里:不另列一条
  assert.deepEqual(d.themes.map((t) => [t.tag, t.via, t.limit_up, t.rank, t.is_top]), [["机器人", ["机器人关节模组壳体"], 10, 1, true]]);
  // 它今天没涨停、同线的票今天全在更大的线里:不排名,写明在哪条线里
  const last = row({ reason: "减速器", tags: ["减速器"] });
  const nested = assembleDossier(inputs({ ladders: [ok([]), ok([]), ok([last]), ok([...crowd(600100, 6, "人形机器人"), ...crowd(600110, 3, "人形机器人+减速器")])] }));
  assert.deepEqual(nested.themes.map((t) => [t.tag, t.limit_up, t.rank, t.inside, t.member]), [["减速器", 3, null, "人形机器人", null]]);
  assert.match(nested.sentence, /所属「减速器」12-04 涨停 3 只，都在「人形机器人」里，题材最高 1 板/);
});

test("assembleDossier:那天和它同题材的一只涨停都没有,换成它最近一次涨停那天的位置,写明是哪天", () => {
  // 最近一次涨停是 12-03(1板);12-04 当天不在池里,也没有光模块的票
  const ladders = [ok([]), ok([]), ok([row({ boards: 1, label: "1板", reason: "光模块", tags: ["光模块"] }), ...crowd(600120, 8, "算力"), ...crowd(600130, 2, "光模块")]), ok(crowd(600100, 5, "人形机器人"))];
  const d = assembleDossier(inputs({ ladders }));
  assert.equal(d.theme_date, "2026-12-03");
  assert.deepEqual(d.themes.map((t) => `${t.tag} ${t.rank}/${t.of} ${t.member?.label ?? "-"}`), ["光模块 2/2 1板"]);
  assert.match(d.sentence, /所属「光模块」12-03 涨停 3 只，排第 2，题材最高 1 板（它最近一次涨停那天的位置）/);
  // 当天还有同题材的就用当天的,不换
  const same = assembleDossier(inputs({ ladders: [...ladders.slice(0, 3), ok(FIELD)] }));
  assert.equal(same.theme_date, "2026-12-04");
  assert.deepEqual(same.themes.map((t) => `${t.tag} ${t.limit_up} ${t.member}`), ["光模块 4 null"]);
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
    "12-04 涨停，2板（首封 09:42:10，开板 1 次，原因：CPO+光模块+回购）；近 4 个交易日涨停 2 次（另有 1 天涨停池没取到）；所属「CPO」12-04 涨停 5 只，排第 2，题材最高 2 板；12-03 上龙虎榜");
  noHalfWidth(d.sentence);
});

test("dossierSentence:最近一次在之前;没有涨停;原因里的半角逗号换掉", () => {
  const earlier = assembleDossier(inputs({ ladders: [ok([]), ok([]), ok([row({ boards: 2, label: "2板", reason: "CPO,光模块", broken_times: 0 })]), ok([...FIELD, ...crowd(600150, 1, "CPO", 2)])], dragon: [] }));
  assert.equal(earlier.sentence,
    "近 4 个交易日涨停 1 次，最近一次 12-03 2板（首封 09:42:10，没开板，原因：CPO，光模块）；所属「CPO」12-04 涨停 5 只，排第 2，题材最高 2 板");
  noHalfWidth(earlier.sentence);
  const none = assembleDossier(inputs({ ladders: [ok([]), ok([]), ok([]), ok([])], dragon: [] }));
  assert.equal(none.sentence, "近 4 个交易日没有涨停");
  const { sentence: _s, ...body } = none;
  assert.equal(dossierSentence({ ...body, days: body.days.map((x) => ({ ...x, missing: `${x.date} 涨停池没取到` })) }), "近 4 个交易日的涨停池都没取到");
});

test("ladderDayOf:解析信封,日期对不上算没取到", () => {
  const env = { status: "ok", extra: { result: { date: "2026-12-04", ladder: { available: true, total_limit_up: 3, reason_available: true, reason_missing: ["600000"], levels: [
    { boards: 2, fell: [{ code: "600001", name: "掉队", outcome: "炸板", ret: -3.2 }], stocks: [{ code: SYM, name: "中际旭创", boards: 2, label: "2板", first_seal: "093018", last_seal: "93500", broken_times: 0, seal_fund: 1, reason: "CPO", tags: ["CPO"] }] },
    { boards: 1, stocks: [{ code: "600000", name: "浦发银行", label: "1板", first_seal: "092500" }] },
  ] } } } };
  const l = ladderDayOf(env, "2026-12-04");
  assert.ok(l.ok);
  assert.equal(l.stocks.length, 2);
  assert.equal(l.stocks[0]!.first_seal, "09:30:18");
  assert.equal(l.stocks[0]!.last_seal, "09:35:00");
  assert.equal(l.stocks[1]!.boards, 1);
  assert.deepEqual(l.more, { total: 3, reasons: true, unknown: ["600000"], prev: true, fell: [{ code: "600001", name: "掉队", outcome: "炸板", ret: -3.2 }] });
  assert.equal(ladderDayOf(env, "2026-12-03").ok, false);
  assert.equal(ladderDayOf({ status: "failed" }, "2026-12-04").ok, false);
  assert.equal(sealTime("abc"), null);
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

test("龙虎榜:东财没取到、用交易所原文顶上的那天列得出上榜,但不当定稿存(东财恢复后换成带席位的那份)", () => {
  const rows = [{ symbol: "600001", name: "甲", board: "SH", pct: null, span: 1, total: { buy: null, sell: null, net: null, turnover: null },
    hot: { buy: null, sell: null, net: null, turnover: null, seats: [] }, institution: { buy: null, sell: null, net: null, turnover: null, seats: [] } }];
  assert.equal(settledDragon({ date: "2026-12-15", rows, verified: true, settled: false }), false);
  assert.equal(settledDragon({ date: "2026-12-15", rows, verified: true, settled: true }), true);
  assert.equal(settledDragon({ date: "2026-12-15", rows, verified: true }), true, "没写 settled 的跟 verified 一样");
  assert.equal(settledDragon({ date: "2026-12-15", rows: [], verified: false }), false);
});
