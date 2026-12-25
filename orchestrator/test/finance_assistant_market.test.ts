import assert from "node:assert/strict";
import { test } from "node:test";

import "../src/finance/register.ts";
import { LOOKUP_MAX_CHARS, LOOKUP_SCHEMA, marketLookup, marketLookupTool, type LookupDeps, type LookupGot } from "../src/finance/assistant_market.ts";
import { createToolExecutor } from "../src/assistant_bridge.ts";
import type { ServiceContext } from "../src/service.ts";
import { ladderIn, linesOf } from "../src/finance/shortline/theme_line_day.ts";

/**
 * 盘面速查:模型点名要什么,只回相关的几行。全部用假数据,不联网。
 */

const DAY = "2026-12-18";
const AT = "2026-12-18T18:37:54+08:00";
const ok = (extra: Record<string, unknown>): LookupGot => ({ envelope: { status: "ok", used_sources: ["eastmoney", "ths"], extra: { date: DAY, settled: true, ...extra } }, fetched_at: AT });
const up = (code: string, name: string, reason: string, x: Record<string, unknown> = {}) => ({ code, name, boards: 1, label: "1板", first_seal: "095000", last_seal: "095000", broken_times: 0, reason, tags: reason.split("+"), ...x });
const robots = Array.from({ length: 20 }, (_, i) => up(`3000${String(i).padStart(2, "0")}`, `机器人${i}号`, i < 12 ? "人形机器人" : i < 19 ? "机器人零部件+减速器" : "具身智能"));
const fell = (code: string, name: string, outcome: string, ret: number, prev = 1) => ({ code, name, prev_boards: prev, prev_label: `${prev}板`, outcome, ret });
const LADDER = {
  available: true, total_limit_up: 67,
  levels: [
    { boards: 3, stocks: [up("002045", "国光电器", "AI智能硬件+端侧AI", { boards: 3, label: "9天5板", first_seal: "092500", last_seal: "092500" })], fell: [fell("600376", "首开股份", "炸板", 6.59, 4)] },
    { boards: 2, stocks: [up("000573", "粤宏远Ａ", "房地产+国资", { boards: 2, label: "2板", first_seal: "093003", last_seal: "093533", broken_times: 1 })], fell: [] },
    { boards: 1, stocks: [
      up("603690", "至纯科技", "半导体设备+湿法清洗+在手订单", { first_seal: "135200" }), up("002248", "华东数控", "半导体设备"), up("603316", "诚邦股份", "半导体存储", { label: "9天5板" }),
      up("000572", "海马汽车", "海南自贸港+氢能汽车", { label: "5天3板", first_seal: "095521" }), up("000955", "欣龙控股", "海南自贸港"),
      ...robots, ...Array.from({ length: 40 }, (_, i) => up(`60${String(1000 + i)}`, `填充股${i}`, `填充${String.fromCharCode(0x4e00 + i * 7)}`)),
    ], fell: [fell("300101", "昨日机器人甲", "炸板", 2), fell("300102", "昨日机器人乙", "没涨停", -3)] },
  ],
};
/** 前四天的涨停名单:机器人 12-17 有 3 只(1 只今天还在),半导体设备 12-14 至 12-16 各 1 只,芯片只有 12-14 有 */
const WINDOW = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", DAY];
const past = (...stocks: ReturnType<typeof up>[]) => ({ available: true, levels: [{ boards: 1, stocks }] });
const PAST = [
  past(up("688001", "芯片0", "芯片"), up("688002", "芯片1", "芯片"), up("002248", "华东数控", "半导体设备")), past(up("002248", "华东数控", "半导体设备")), past(up("002248", "华东数控", "半导体设备")),
  past(up("300000", "机器人0号", "人形机器人"), up("300101", "昨日机器人甲", "机器人概念"), up("300102", "昨日机器人乙", "人形机器人"), up("600376", "首开股份", "房地产", { boards: 4 })),
];
const ENDPOINTS: Record<string, LookupGot> = {
  cn_shortline_live: ok({ text: `[盘中情绪 ${DAY} 18:37｜已收盘] 涨停 50、炸板 17、跌停 12；最高 3 板、连板 10 只；封板率 75%` }),
  cn_shortline_emotion: ok({ text: `[派生情绪指标 ${DAY}｜对照前一交易日 2026-12-17]\n· 晋级率：1进2 8/40（20%）` }),
  cn_shortline_facts: ok({ text: "[盘面事实]\n· 封板质量：涨停 50 家，炸板率 25%\n· 亏钱效应：跌停 12 家\n· 题材：共 31 个方向" }),
  cn_shortline_board_ladder: ok({ text: `[连板天梯 ${DAY}｜涨停 50 只，最高 3 板]\n· 3板 1 只：国光电器\n· 2板 1 只：粤宏远Ａ`, result: { date: DAY, settled: true, ladder: LADDER } }),
};

function fakeDeps(over: Partial<LookupDeps> & { failing?: Record<string, LookupGot | "throw"> } = {}): LookupDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    clock: () => ({ day: DAY, hm: "18:40" }),
    todayTrading: async () => true,
    fetch: async (endpoint, args) => {
      calls.push(`${endpoint}${JSON.stringify(args)}`);
      const f = over.failing?.[endpoint];
      if (f === "throw") throw new Error("socket hang up at push2ex.eastmoney.com");
      if (f) return f;
      const got = ENDPOINTS[endpoint];
      if (!got) throw new Error(`没准备 ${endpoint}`);
      return got;
    },
    lines: async (day, ladder) => linesOf([...WINDOW.slice(0, -1), day], [...PAST, ladderIn(ladder, day)]),
    pool: async (kind) => (kind === "zb" ? [{ code: "600376", name: "首开股份", boards: null, broken_times: 7 }] : [{ code: "600999", name: "跌停股份", boards: null, broken_times: null }]),
    quotes: () => new Map([["002045", { name: "国光电器", pct: 9.97 }], ["600519", { name: "贵州茅台", pct: -0.52 }], ["603690", { name: "至纯科技", pct: 10.01 }],
      ...["688001", "688002", "688003", "688004", "688005"].map((c, i) => [c, { name: `芯片${i}`, pct: i }] as [string, { name: string; pct: number }])]),
    universe: () => ({ themes: [{ name: "半导体", members: ["sh688001", "sh688002", "sh688003", "sh688004", "sh688005", "sh603690"] }], stocks: { "600519": "贵州茅台", "601988": "中国银行" } }),
    ...over,
  };
}
const signal = new AbortController().signal;

test("点名股票:只回点名的那几只;全角半角名字对得上;对不上的明说没找到,不编数据", async () => {
  const r = await marketLookup({ stocks: ["国光电器", "粤宏远A", "600376", "茅台", "不存在股份"] }, fakeDeps(), signal);
  assert.equal(r.status, "ok");
  assert.match(r.text, /国光电器\(002045\)：涨停，3板（9天5板），首封09:25；涨停原因 AI智能硬件\+端侧AI；涨跌幅 \+9\.97%；涨停原因里的题材：AI智能硬件、端侧AI/);
  assert.match(r.text, /粤宏远Ａ\(000573\)：涨停，2板，首封09:30、末封09:35，开板1次/);
  assert.match(r.text, /首开股份\(600376\)：炸板（冲过涨停没封住，开板7次）；前一交易日4板，今天炸板 \+6\.59%/);
  assert.match(r.text, /贵州茅台\(600519\)（按「茅台」对上「贵州茅台」）：没涨停、没炸板、没跌停；涨跌幅 -0\.52%/);
  assert.match(r.text, /「不存在股份」：没找到这只股票/);
  for (const other of ["至纯科技", "海马汽车", "海南自贸港", "机器人"]) assert.ok(!r.text.includes(other), `没点名的不给:${other}`);
  assert.ok(r.text.length < 1_200);
});

test("点名题材:相近名字对上并写明对上的是哪个;列涨停股和原因、成分股平均涨跌、近几日轮动", async () => {
  const r = await marketLookup({ themes: ["半导体"] }, fakeDeps(), signal);
  assert.match(r.text, /「半导体」对上的题材：「半导体设备」、「半导体存储」/);
  assert.match(r.text, /· 半导体设备 涨停2（首板2\/连板0）最高1板，首封09:50→末封13:52/);
  assert.match(r.text, /至纯科技\(603690\) 1板 首封13:52 半导体设备\+湿法清洗\+在手订单/);
  assert.match(r.text, /近5个交易日涨停只数（12-14～12-18）：1 1 1 0 2，隔 1 天回流/);
  assert.match(r.text, /板块「半导体」成分股 6 只平均涨跌 \+3\.33%/);
  assert.equal(r.text.match(/平均涨跌/g)?.length, 1, "按点名的名字算一次");
  assert.ok(!r.text.includes("海南自贸港") && !r.text.includes("人形机器人"), "只回点名的");
  // 一模一样的名字只对上它自己
  const exact = await marketLookup({ themes: ["海南自贸港"] }, fakeDeps(), signal);
  assert.ok(!/对上的题材|一种写法/.test(exact.text));
  assert.match(exact.text, /海马汽车\(000572\) 5天3板 首封09:55 海南自贸港\+氢能汽车/);
  // 当天没有、近几日有过;窗口里从来没有的
  const gone = await marketLookup({ themes: ["芯片", "白酒"] }, fakeDeps(), signal);
  assert.match(gone.text, /· 芯片：今天没有涨停\n {2}近5个交易日涨停只数（12-14～12-18）：2 0 0 0 0，今天没有涨停/);
  assert.match(gone.text, /「白酒」：近 5 个交易日没有涨停股的涨停原因归到这个题材/);
});

test("题材按题材线说,和页面同一条:问的是线里的一种写法时,写清它自己几只、整条线几只;昨天的票今天去哪了、炸板的是谁都有", async () => {
  const r = await marketLookup({ themes: ["人形机器人"] }, fakeDeps(), signal);
  assert.match(r.text, /「人形机器人」是「机器人」这条线里的一种写法，它自己 12 只，下面是整条线的：/);
  assert.match(r.text, /· 机器人 涨停20（首板20\/连板0）最高1板，首封09:50，炸1，昨日这条线3只涨停、今日仍涨停1只，含「人形机器人」12、「机器人零部件」7、「具身智能」1［扩散中］/);
  assert.match(r.text, /昨天涨停、今天炸板的：昨日机器人甲\(300101\)/);
  assert.match(r.text, /近5个交易日涨停只数（12-14～12-18）：0 0 0 3 20，连续 2 天/);
  // 一条线今天的票全在另一条线里:说清楚,不当成另一条主线
  const inside = await marketLookup({ themes: ["减速器"] }, fakeDeps(), signal);
  assert.match(inside.text, /「减速器」这几只今天同时都在「机器人」这条线里/);
  const rotation = await marketLookup({ want: ["rotation"] }, fakeDeps(), signal);
  assert.match(rotation.text, /【近几日题材轮动（12-14～12-18 每条线每天的涨停只数，已收盘定稿）】\n· 机器人：0 0 0 3 20，连续 2 天/);
  assert.doesNotMatch(rotation.text, /· (人形机器人|机器人零部件|减速器)：/, "线里的写法不另列一行");
});

test("点名的几个在同一条线里:整条线只写一遍,后面的写明在哪条线、自己几只", async () => {
  const r = await marketLookup({ themes: ["人形机器人", "机器人零部件", "机器人"] }, fakeDeps(), signal);
  assert.equal(r.text.match(/· 机器人 涨停20/g)?.length, 1);
  assert.equal(r.text.match(/涨停股：机器人0号/g)?.length, 1);
  assert.match(r.text, /「机器人零部件」也是「机器人」这条线里的一种写法，它自己 7 只，整条线的上面写过了。/);
  assert.match(r.text, /「机器人」这条线上面写过了。/);
});

test("超预算截断并写总数:一条线的涨停股最多详列 12 只,其余只列名字,放不下的写明还有几只;整个返回不超过 4 千字", async () => {
  const r = await marketLookup({ themes: ["机器人"] }, fakeDeps(), signal);
  assert.match(r.text, /机器人11号\(300011\) 1板 首封09:50 人形机器人；其余只列名字：机器人12号\(300012\)、/);
  assert.match(r.text, /机器人19号\(300019\)/);
  assert.doesNotMatch(r.text, /机器人12号\(300012\) 1板/, "第 13 只起不带板数和首封");
  assert.doesNotMatch(r.text, /只没列/, "20 只都列出来了,不写还有没列的");
  // 一次问五个:每个分到的字数少,列不全的写明少了几只
  const five = await marketLookup({ themes: ["机器人", "半导体", "海南自贸港", "房地产", "芯片"] }, fakeDeps(), signal);
  const line = five.text.split("\n").find((x) => x.startsWith("  涨停股：机器人0号"))!, listed = line.match(/机器人\d+号\(\d{6}\)/g)!.length;
  assert.match(line, new RegExp(`；还有 ${20 - listed} 只没列$`));
  const all = await marketLookup({ want: ["overview", "themes", "ladder", "rotation"], themes: ["人形机器人", "半导体", "海南自贸港", "房地产", "芯片"], stocks: ["国光电器", "粤宏远A", "首开股份", "茅台", "至纯科技", "海马汽车", "中国银行", "欣龙控股"] }, fakeDeps(), signal);
  assert.ok(all.text.length <= LOOKUP_MAX_CHARS, `${all.text.length}`);
  const overview = await marketLookup({ want: ["overview"] }, fakeDeps(), signal);
  assert.match(overview.text, /涨停最多的题材线（前 10 条，共 \d+ 条有涨停，已收盘定稿；一只票可以在几条线里）：\n· 机器人 涨停20/);
  assert.match(overview.text, /涨停 50、炸板 17、跌停 12/);
  assert.match(overview.text, /1进2 8\/40（20%）/);
  assert.equal(overview.text.match(/^· .+ 涨停\d+（首板/gm)!.length, 10, "只给前 10");
});

test("取不到写人话:不带报错原文和数据源代号;不是交易日的说明白", async () => {
  const failed = (error: string, extra: Record<string, unknown> = {}): LookupGot => ({ envelope: { status: "failed", errors: [{ source: "eastmoney", error }], extra }, fetched_at: AT });
  const r = await marketLookup({ want: ["ladder", "rotation"] }, fakeDeps({ failing: { cn_shortline_board_ladder: "throw" } }), signal);
  assert.equal(r.status, "failed");
  assert.match(r.text, /连板天梯这次没取到（数据源暂时连不上），可以稍后再问/);
  assert.match(r.text, /题材涨停归因这次没取到（数据源暂时连不上），可以稍后再问/);
  const down = await marketLookup({ want: ["overview"] }, fakeDeps({ failing: { cn_shortline_emotion: failed("HTTPError 502 at push2ex") } }), signal);
  assert.match(down.text, /情绪读数|涨停最多的题材线/);
  assert.ok(!down.text.includes("push2ex"));
  // 名单有、线排不出来(前几天是哪几天列不出来):照实说原因,不拿单个标签顶上
  const noLines = await marketLookup({ themes: ["机器人"] }, fakeDeps({ lines: async () => ({ why: "列不出前几个交易日" }) }), signal);
  assert.equal(noLines.status, "failed");
  assert.match(noLines.text, /题材涨停归因这次没排出来（列不出前几个交易日）/);
  for (const leak of ["push2ex", "502", "HTTPError", "socket", "cn_shortline", "eastmoney"]) assert.ok(!r.text.includes(leak), leak);
  const partial = await marketLookup({ want: ["overview", "ladder"] }, fakeDeps({ failing: { cn_shortline_board_ladder: "throw" } }), signal);
  assert.equal(partial.status, "partial");
  const holiday = await marketLookup({ day: "2026-10-05", want: ["ladder"] }, fakeDeps({ failing: { cn_shortline_board_ladder: failed("DataNotAvailable: 2026-10-05 不是交易日", { fail_kind: "not_available" }) } }), signal);
  assert.match(holiday.text, /2026-10-05不是交易日，没有连板天梯/);
  assert.ok(!/0 家涨停|涨停 0/.test(holiday.text));
});

test("未来日期、周末、今天开盘前直接说明,不去取数", async () => {
  const deps = fakeDeps();
  const future = await marketLookup({ day: "2026-12-21", want: ["overview"] }, deps, signal);
  assert.equal(future.status, "failed");
  assert.match(future.text, /2026-12-21 还没到，没有盘面数据/);
  const weekend = await marketLookup({ day: "2026-12-13", want: ["overview"] }, deps, signal);
  assert.match(weekend.text, /是周末，不是交易日/);
  assert.equal(deps.calls.length, 0, "一次都没取");
  const early = await marketLookup({ day: DAY, want: ["overview"] }, fakeDeps({ clock: () => ({ day: DAY, hm: "08:50" }) }), signal);
  assert.match(early.text, /还没开盘/);
  const closed = await marketLookup({ day: DAY, want: ["overview"] }, fakeDeps({ todayTrading: async () => false }), signal);
  assert.match(closed.text, /今天（2026-12-18）不是交易日/);
});

test("往日:日期交给取数,情绪用盘面事实的封板与亏钱两行,不给逐只涨跌幅", async () => {
  const deps = fakeDeps();
  const r = await marketLookup({ day: "2026-12-17", want: ["overview"], stocks: ["粤宏远A"] }, deps, signal);
  assert.ok(deps.calls.every((c) => c.includes('"date":"2026-12-17"')), deps.calls.join(" "));
  assert.ok(!deps.calls.some((c) => c.startsWith("cn_shortline_live")), "盘中情绪只有今天");
  assert.match(r.text, /封板质量：涨停 50 家/);
  assert.ok(!r.text.includes("题材：共 31 个方向"));
  assert.match(r.text, /往日没有逐只涨跌幅/);
  // 同一份读数一次调用里只取一次
  const once = fakeDeps();
  await marketLookup({ want: ["overview", "themes", "stocks", "ladder"], themes: ["半导体"], stocks: ["国光电器"] }, once, signal);
  assert.equal(new Set(once.calls).size, once.calls.length);
});

test("工具:参数按需、给模型的只有状态日期和文字、来源面板写盘面速查;返回文字里的数字是原值", async () => {
  assert.equal(LOOKUP_SCHEMA.safeParse({ want: ["overview"], extra: 1 }).success, false);
  assert.equal(LOOKUP_SCHEMA.safeParse({ day: "12-18" }).success, false);
  const tool = marketLookupTool({} as ServiceContext, fakeDeps());
  const ex = createToolExecutor([tool], signal, { maxResultChars: 12_000 });
  const out = await ex.call("market_lookup", { stocks: ["国光电器"] });
  assert.ok(out.kind === "result" && !out.isError);
  if (out.kind !== "result") return;
  const shown = JSON.parse(out.text) as Record<string, unknown>;
  assert.deepEqual(Object.keys(shown).sort(), ["day", "status", "text"]);
  assert.match(String(shown.text), /涨跌幅 \+9\.97%/);
  assert.equal(ex.texts[0], out.text, "数字核对拿模型实际看到的文本");
  const cite = ex.receipts[0]!.cite!;
  assert.equal(cite.label, "盘面速查");
  assert.equal(cite.target, "国光电器");
  assert.deepEqual(cite.sources, ["eastmoney", "ths"]);
  assert.equal(cite.as_of, AT);
});
