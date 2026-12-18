import assert from "node:assert/strict";
import { test } from "node:test";

import "../src/finance/register.ts";
import { LOOKUP_MAX_CHARS, LOOKUP_SCHEMA, marketLookup, marketLookupTool, type LookupDeps, type LookupGot } from "../src/finance/assistant_market.ts";
import { createToolExecutor } from "../src/assistant_bridge.ts";
import { kinTheme } from "../src/finance/news/kin.ts";
import type { ServiceContext } from "../src/service.ts";

/**
 * 盘面速查:模型点名要什么,只回相关的几行。全部用假数据,不联网。
 */

const DAY = "2026-12-18";
const AT = "2026-12-18T18:37:54+08:00";
const ok = (extra: Record<string, unknown>): LookupGot => ({ envelope: { status: "ok", used_sources: ["eastmoney", "ths"], extra: { date: DAY, settled: true, ...extra } }, fetched_at: AT });
const member = (code: string, name: string, label = "1板", seal = "095000") => ({ code, name, boards: 1, label, first_seal: seal, broken_times: 0 });
const theme = (tag: string, n: number, members: ReturnType<typeof member>[], extra: Record<string, unknown> = {}) => ({
  tag, limit_up: n, first_boards: n, consec_boards: 0, highest: 1, broken: 0, members, first_seal: "093051", last_seal: "100824", state: "昨日覆盖样本未见", prev_members: 0, prev_still_up: 0, ...extra,
});
const robots = Array.from({ length: 20 }, (_, i) => member(`3000${String(i).padStart(2, "0")}`, `机器人${i}号`));
const THEMES = [
  theme("海南自贸港", 5, [member("000572", "海马汽车", "5天3板", "095521"), member("000955", "欣龙控股")]),
  theme("人形机器人", 20, robots, { consec_boards: 1, highest: 2, broken: 3, prev_members: 9, prev_still_up: 1, state: "分歧加大" }),
  theme("半导体设备", 3, [member("603690", "至纯科技", "1板", "135200"), member("002248", "华东数控")]),
  theme("半导体存储", 1, [member("603316", "诚邦股份", "9天5板")]),
  ...Array.from({ length: 40 }, (_, i) => theme(`填充题材${i}`, 1, [member(`60${String(1000 + i)}`, `填充股${i}`)])),
];
const LADDER = {
  available: true,
  levels: [
    { boards: 3, stocks: [{ code: "002045", name: "国光电器", boards: 3, label: "9天5板", first_seal: "092500", last_seal: "092500", broken_times: 0, reason: "AI智能硬件+端侧AI", tags: ["AI智能硬件", "端侧AI"] }],
      fell: [{ code: "600376", name: "首开股份", prev_boards: 4, prev_label: "4板", outcome: "炸板", ret: 6.59 }] },
    { boards: 2, stocks: [{ code: "000573", name: "粤宏远Ａ", boards: 2, label: "2板", first_seal: "093003", last_seal: "093533", broken_times: 1, reason: "房地产+国资", tags: ["房地产"] }], fell: [] },
    { boards: 1, stocks: [
      { code: "603690", name: "至纯科技", boards: 1, label: "1板", first_seal: "135200", last_seal: "135200", broken_times: 0, reason: "半导体设备+湿法清洗+在手订单", tags: ["半导体设备"] },
      { code: "000572", name: "海马汽车", boards: 1, label: "5天3板", first_seal: "095521", last_seal: "095521", broken_times: 0, reason: "海南自贸港+氢能汽车", tags: ["海南自贸港"] },
    ], fell: [] },
  ],
};
const ROTATION = {
  available: true, dates: ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", DAY],
  themes: [{ tag: "海南自贸港", series: [1, 1, 0, 0, 5], status: "隔 2 天回流" }, { tag: "半导体设备", series: [1, 1, 1, 0, 3], status: "隔 1 天回流" }, { tag: "芯片", series: [2, 0, 0, 0, 0], status: "今天没有涨停" }],
};
const ENDPOINTS: Record<string, LookupGot> = {
  cn_shortline_live: ok({ text: `[盘中情绪 ${DAY} 18:37｜已收盘] 涨停 50、炸板 17、跌停 12；最高 3 板、连板 10 只；封板率 75%` }),
  cn_shortline_emotion: ok({ text: `[派生情绪指标 ${DAY}｜对照前一交易日 2026-12-17]\n· 晋级率：1进2 8/40（20%）` }),
  cn_shortline_facts: ok({ text: "[盘面事实]\n· 封板质量：涨停 50 家，炸板率 25%\n· 亏钱效应：跌停 12 家\n· 题材：共 31 个方向" }),
  cn_shortline_themes: ok({ result: { date: DAY, settled: true, tree: { available: true, themes: THEMES } } }),
  cn_shortline_board_ladder: ok({ text: `[连板天梯 ${DAY}｜涨停 50 只，最高 3 板]\n· 3板 1 只：国光电器\n· 2板 1 只：粤宏远Ａ`, result: { date: DAY, settled: true, ladder: LADDER } }),
  cn_shortline_theme_rotation: ok({ text: "[题材轮动 5 个交易日]\n· 海南自贸港［隔 2 天回流］1 1 0 0 5", result: { date: DAY, settled: true, rotation: ROTATION } }),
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
  assert.match(r.text, /· 半导体设备 涨停3（首板3\/连板0）最高1板，首封09:30→末封10:08/);
  assert.match(r.text, /至纯科技\(603690\) 1板 首封13:52 半导体设备\+湿法清洗\+在手订单/);
  assert.match(r.text, /近5个交易日涨停只数（12-14～12-18）：1 1 1 0 3，隔 1 天回流/);
  assert.match(r.text, /板块「半导体」成分股 6 只平均涨跌 \+3\.33%/);
  assert.equal(r.text.match(/平均涨跌/g)?.length, 1, "按点名的名字算一次");
  assert.ok(!r.text.includes("海南自贸港") && !r.text.includes("人形机器人"), "只回点名的");
  // 一模一样的名字只对上它自己
  const exact = await marketLookup({ themes: ["海南自贸港"] }, fakeDeps(), signal);
  assert.ok(!/对上的题材/.test(exact.text));
  assert.match(exact.text, /海马汽车\(000572\) 5天3板 首封09:55 海南自贸港\+氢能汽车/);
  // 当天没有、近几日有过
  const past = await marketLookup({ themes: ["芯片"] }, fakeDeps(), signal);
  assert.match(past.text, /「芯片」：当天没有涨停股的涨停原因归到这个题材/);
  assert.match(past.text, /对上近几日的「芯片」：12-14～12-18 涨停只数 2 0 0 0 0，今天没有涨停/);
});

test("超预算截断并写总数:一个题材的涨停股最多列 12 只;整个返回不超过 4 千字", async () => {
  const r = await marketLookup({ themes: ["人形机器人"] }, fakeDeps(), signal);
  assert.match(r.text, /还有 8 只没列/);
  assert.ok(!r.text.includes("机器人12号"));
  const all = await marketLookup({ want: ["overview", "themes", "ladder", "rotation"], themes: ["人形机器人", "半导体", "海南自贸港", "填充题材", "芯片"], stocks: ["国光电器", "粤宏远A", "首开股份", "茅台", "至纯科技", "海马汽车", "中国银行", "欣龙控股"] }, fakeDeps(), signal);
  assert.ok(all.text.length <= LOOKUP_MAX_CHARS, `${all.text.length}`);
  const overview = await marketLookup({ want: ["overview"] }, fakeDeps(), signal);
  assert.match(overview.text, /涨停最多的题材（前 10 个，共 44 个题材有涨停，已收盘定稿）/);
  assert.match(overview.text, /涨停 50、炸板 17、跌停 12/);
  assert.match(overview.text, /1进2 8\/40（20%）/);
  assert.ok(!overview.text.includes("填充题材9"), "只给前 10");
});

test("取不到写人话:不带报错原文和数据源代号;不是交易日的说明白", async () => {
  const failed = (error: string, extra: Record<string, unknown> = {}): LookupGot => ({ envelope: { status: "failed", errors: [{ source: "eastmoney", error }], extra }, fetched_at: AT });
  const r = await marketLookup({ want: ["ladder", "rotation"] }, fakeDeps({ failing: { cn_shortline_board_ladder: "throw", cn_shortline_theme_rotation: failed("HTTPError 502 at push2ex") } }), signal);
  assert.equal(r.status, "failed");
  assert.match(r.text, /连板天梯这次没取到（数据源暂时连不上），可以稍后再问/);
  assert.match(r.text, /题材轮动这次没取到（数据源暂时取不到）/);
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

test("相近的题材名算同一条线:半导体和半导体设备、海南自贸港和海南自贸区;泛词只认一模一样", () => {
  for (const [x, y] of [["半导体", "半导体设备"], ["机器人", "人形机器人"], ["海南自贸", "海南自贸港"], ["海南自贸港", "海南自贸区"], ["存储芯片", "存储芯片"], ["芯片", "存储芯片"], ["液冷", "液冷服务器"], ["电力", "绿色电力"]] as const) {
    assert.equal(kinTheme(x, y), true, `${x} / ${y}`);
    assert.equal(kinTheme(y, x), true, `${y} / ${x}`);
  }
  for (const [x, y] of [["消费", "消费电子"], ["科技", "量子科技"], ["AI", "AI眼镜"], ["电力", "锂电力学"], ["上海自贸区", "海南自贸区"], ["AI智能体", "AI智能硬件"], ["存储芯片", "半导体"], ["跨境电商", "跨境支付"]] as const)
    assert.equal(kinTheme(x, y), false, `${x} / ${y}`);
});

test("点名题材:「炸 N」是哪几只照题材树给的名单列出来,和个数同一口径;旧存档没有名单就不写这一行", async () => {
  const withNames = THEMES.map((t) => (t.tag === "半导体设备" ? { ...t, broken: 2, broken_members: [{ code: "603051", name: "鹿山新材", broken_times: 2 }, { code: "688210", name: "统联精密", broken_times: null }] } : t));
  const got = ok({ result: { date: DAY, settled: true, tree: { available: true, themes: withNames } } });
  const r = await marketLookup({ themes: ["半导体设备"] }, fakeDeps({ failing: { cn_shortline_themes: got } }), signal);
  assert.match(r.text, /炸2/);
  assert.match(r.text, /炸板股：鹿山新材\(603051\) 开板2次；统联精密\(688210\)/);
  const old = await marketLookup({ themes: ["半导体设备"] }, fakeDeps(), signal);
  assert.doesNotMatch(old.text, /炸板股：/);
});
