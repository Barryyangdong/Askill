// 观察点回看：一场辩论写下的「接下来盯什么」，下一个交易日由程序拿公开读数逐条核对。
// 这里先测算法（纯函数，时刻、读数、读数是什么时候取的都传进去），再测页面上看得到的样子。
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { textOf, withRenderer } from "./helpers/render.ts";
import { dailyPoll, dataDayOf, followupBehind, followupDay, followupNeeds, followupSummary, followupTicks, isLiveDay, livePoll, outcomeLabel, outcomesFor, parseWatch, quotePoll, quoteReaches } from "../src/verticals/finance/lib/debateFollowup.ts";

const W = (metric: string, threshold: string, favors: "pro" | "con" | "neutral" = "pro", what = "观察点") => ({ what, metric, threshold, favors, ev: [] as string[] });
/** 六根日线：前五根量都是 100 手、收 10 元；最后一根是核对日 */
const bar = (date: string, close: number, volume: number, high = close, low = close, open = close) => ({ date, open, high, low, close, volume });
const BARS = [
  bar("2026-11-04", 10, 100), bar("2026-11-05", 10, 100), bar("2026-11-06", 10, 100), bar("2026-11-09", 10, 100), bar("2026-11-10", 10, 100),
  bar("2026-11-11", 10.5, 250, 10.8, 10.1),
];
/** 核对日收在涨停价（主板 +10%） */
const AT_LIMIT = [...BARS.slice(0, 5), bar("2026-11-11", 11, 250)];
const T = (iso: string) => Date.parse(iso);
const AFTER_CLOSE = new Date("2026-11-11T10:30:00Z"); // 北京 18:30：收盘且已定稿
const TAKEN = T("2026-11-11T10:00:00Z");              // 北京 18:00 取的：收盘后、定稿后
const SETTLED = "2026-11-11T10:00:00.000Z";
/** 短线档案里的涨停池是什么时候存下的（题材涨停家数也从这份名单里数） */
const pools = (ladder: string | null) => ({ pools_at: { ladder } });
const day = (date: string, limit_up: boolean, extra: Record<string, unknown> = {}) => ({ date, limit_up, boards: limit_up ? 1 : null, label: limit_up ? "首板" : null, first_seal: null, last_seal: null, broken_times: limit_up ? 2 : null, seal_fund: null, reason: null, tags: [], missing: null, ...extra });
const THEME = (tag: string, limit_up: number) => ({ tag, limit_up, rank: 1, of: 30, highest: 3, state: null, member: null, is_top: false });
/** 核对日的短线档案：涨停池是 18:00 存下的（定稿后） */
const dossier = (limit_up: boolean, extra: Record<string, unknown> = {}) => ({
  symbol: "600410", name: "", date: "2026-11-11", window: ["2026-11-10", "2026-11-11"], days: [day("2026-11-10", false), day("2026-11-11", limit_up)], limit_up_count: limit_up ? 1 : 0, last_limit_up: null, streak: null,
  themes: [THEME("人形机器人", 12)], theme_date: "2026-11-11", dragon: [], alerts: [], sentence: "", gaps: [], generated_at: SETTLED, ...pools(SETTLED), ...extra,
});
/** 情绪历史里的两天：数据日和核对日（核对日那一行是 18:00 取的） */
const market = (values: Record<string, number | null>, extra: Record<string, unknown> = {}) => [
  { date: "2026-11-10", values: {}, settled: true, fetched_at: "2026-11-10T10:00:00.000Z" }, { date: "2026-11-11", values, settled: true, fetched_at: SETTLED, ...extra }];
/** 默认：数据日 11-10（当时价位 10 元），日线是收盘后取的，现在 18:30 */
const run = (watch: ReturnType<typeof W>[], extra: Record<string, unknown> = {}) =>
  outcomesFor({ symbol: "600410", asOf: "2026-11-10", refPrice: 10, watch, bars: BARS, barsAt: TAKEN, now: AFTER_CLOSE, ...extra } as never);
const NONE = { bars: false, dossier: false, market: false, quote: false };

test("认得出的写法：指标名单里的名字 + 比较词 数值 单位；老场次的常见写法也认；一条里写两个条件的不拆", () => {
  assert.deepEqual(parseWatch(W("换手率", "低于 10.95%")), { metric: "turnover", op: "lt", value: 10.95 });
  assert.deepEqual(parseWatch(W("涨跌幅", "不低于 -2.5%")), { metric: "pct", op: "gte", value: -2.5 });
  assert.deepEqual(parseWatch(W("收盘价", "不高于 15.90 元")), { metric: "close", op: "lte", value: 15.9 });
  assert.deepEqual(parseWatch(W("量比", "高于 1 倍")), { metric: "volume_ratio", op: "gt", value: 1 });
  assert.deepEqual(parseWatch(W("是否涨停", "涨停")), { metric: "limit_up", want: true });
  assert.deepEqual(parseWatch(W("是否涨停", "未涨停")), { metric: "limit_up", want: false });
  assert.deepEqual(parseWatch(W("涨停家数", "高于 32 家")), { metric: "market_limit_up", op: "gt", value: 32 });
  assert.deepEqual(parseWatch(W("炸板率", "不高于 27.06%")), { metric: "broken_rate", op: "lte", value: 27.06 });
  assert.deepEqual(parseWatch(W("题材涨停家数", "不低于 10 家")), { metric: "theme_limit_up", op: "gte", value: 10 });
  // 老场次里的写法（真实出现过的）
  assert.deepEqual(parseWatch(W("全市场涨停家数", "达到 50 家及以上")), { metric: "market_limit_up", op: "gte", value: 50 });
  assert.deepEqual(parseWatch(W("1进2晋级率", "低于 23.8%")), { metric: "promotion_1to2", op: "lt", value: 23.8 });
  assert.deepEqual(parseWatch(W("人形机器人涨停家数", "不少于 10 家")), { metric: "theme_limit_up", op: "gte", value: 10, theme: "人形机器人" });
  assert.deepEqual(parseWatch(W("题材涨停家数", "3 家以上")), { metric: "theme_limit_up", op: "gte", value: 3 });
  assert.deepEqual(parseWatch(W("题材涨停家数", "仍为0家")), { metric: "theme_limit_up", op: "eq", value: 0 });
  assert.deepEqual(parseWatch(W("所属题材涨停家数", "不少于 1 家")), { metric: "theme_limit_up", op: "gte", value: 1 });
  assert.deepEqual(parseWatch(W("开板次数", "0 次")), { metric: "broken_times", op: "eq", value: 0 });
  assert.deepEqual(parseWatch(W("涨停池状态", "在涨停池内")), { metric: "limit_up", want: true });
  assert.deepEqual(parseWatch(W("涨停池", "当日进池")), { metric: "limit_up", want: true });
  assert.deepEqual(parseWatch(W("是否在涨停池", "不在涨停池")), { metric: "limit_up", want: false });
  assert.deepEqual(parseWatch(W("最高连板", "4板")), { metric: "highest_board", op: "eq", value: 4 });
  assert.deepEqual(parseWatch(W("量比", "升破 1 倍")), { metric: "volume_ratio", op: "gt", value: 1 });
  assert.deepEqual(parseWatch(W("次日换手率", "高于 1.73%")), { metric: "turnover", op: "gt", value: 1.73 });
  assert.deepEqual(parseWatch(W("涨停家数（全市场）", "不少于 50 家")), { metric: "market_limit_up", op: "gte", value: 50 });
  assert.deepEqual(parseWatch(W("两市涨停家数", "不少于 50 家")), { metric: "market_limit_up", op: "gte", value: 50 }, "不当成叫「两市」的题材");
  assert.deepEqual(parseWatch(W("市场炸板率", "低于 30%")), { metric: "broken_rate", op: "lt", value: 30 });
  // 「大于等于」「小于等于」「几连板」、句末带了标点的
  assert.deepEqual(parseWatch(W("换手率", "大于等于 5%")), { metric: "turnover", op: "gte", value: 5 });
  assert.deepEqual(parseWatch(W("换手率", "小于或等于 5%")), { metric: "turnover", op: "lte", value: 5 });
  assert.deepEqual(parseWatch(W("涨跌幅", "高于或等于 3%")), { metric: "pct", op: "gte", value: 3 });
  assert.deepEqual(parseWatch(W("最高连板", "不低于 5 连板")), { metric: "highest_board", op: "gte", value: 5 });
  assert.deepEqual(parseWatch(W("涨停家数", "不低于 60 家。")), { metric: "market_limit_up", op: "gte", value: 60 });
  // 认不出的留给人看：别的指标、单位对不上、一条里两个条件、没有可用的线
  // 成交量不直接比（日线里的量各市场单位不一样）：只用它算量比和换手
  for (const w of [W("收盘封单额", "低于 3.72 亿元"), W("日成交量", "超过 179475 手"), W("换手率", "低于 3.72 亿元"), W("收盘价", "不低于 44.56 元且换手不低于 5% 支持多方"), W("涨停池状态", "资料里没有可用阈值"),
    W("题材涨停家数", "任一题材不少于 1 家"), W("异动公告", "新公告出现"), W("其他", "高于 3"), W("换手率", "5%~8%")]) assert.equal(parseWatch(w), null, `${w.metric} ${w.threshold}`);
  assert.deepEqual(followupNeeds([W("换手率", "低于 10%"), W("是否涨停", "涨停"), W("涨停家数", "高于 32 家")]), { any: true, bars: true, dossier: true, broken: false, market: true, quote: true });
  assert.deepEqual(followupNeeds([W("收盘价", "高于 10 元"), W("其他", "看公告")]), { any: true, bars: true, dossier: false, broken: false, market: false, quote: false });
  assert.deepEqual(followupNeeds([W("炸板率", "高于 30%")]), { any: true, bars: false, dossier: false, broken: false, market: true, quote: false });
  // 题材涨停家数：点了名才核对得了；没点名的那条不为它去取档案
  assert.deepEqual(followupNeeds([W("题材涨停家数", "不低于 6 家", "pro", "次日「人形机器人」涨停家数是否守住")]), { any: true, bars: false, dossier: true, broken: false, market: false, quote: false });
  assert.deepEqual(followupNeeds([W("开板次数", "不高于 1 次")]), { any: true, bars: false, dossier: true, broken: true, market: false, quote: false }, "开板次数盘中也给数，档案要跟着换新");
  assert.equal(followupNeeds([W("题材涨停家数", "不低于 6 家")]).dossier, false);
  assert.equal(followupNeeds([W("其他", "看公告")]).any, false);
});

test("写法拿不准的不猜：跌幅和涨跌幅方向相反；前后说反、没说方向、百分比没写 %、括号里改了口径，都留给人看", () => {
  // 跌幅：不低于 5% = 涨跌幅不高于 -5%
  assert.deepEqual(parseWatch(W("跌幅", "不低于 5%")), { metric: "pct", op: "lte", value: -5 });
  assert.deepEqual(parseWatch(W("跌幅", "低于 3%")), { metric: "pct", op: "gt", value: -3 });
  assert.deepEqual(parseWatch(W("跌幅", "不超过 0%")), { metric: "pct", op: "gte", value: 0 });
  assert.equal(parseWatch(W("跌幅", "超过 -5%")), null);
  assert.deepEqual(parseWatch(W("涨幅", "低于 -3%")), { metric: "pct", op: "lt", value: -3 });
  // 说大小的词配负数，说不清往哪边：「超过 -5%」是跌得比 5% 多，还是比 -5% 高
  for (const w of [W("涨跌幅", "超过 -5%"), W("涨跌幅", "不超过 -3%"), W("涨跌幅", "不足 -2%"), W("涨跌幅", "达到 -5%"), W("涨跌幅", "至少 -3%")]) assert.equal(parseWatch(w), null, `${w.metric} ${w.threshold}`);
  // 比较词后面的「以上 / 以下」算数：「回到 40 元以下」是不高于 40，不是不低于 40
  assert.deepEqual(parseWatch(W("收盘价", "回到 40 元以下")), { metric: "close", op: "lte", value: 40 });
  assert.deepEqual(parseWatch(W("收盘价", "回到 40 元以上")), { metric: "close", op: "gte", value: 40 });
  assert.deepEqual(parseWatch(W("换手率", "维持在 5% 以上")), { metric: "turnover", op: "gte", value: 5 });
  assert.deepEqual(parseWatch(W("换手率", "5% 以内")), { metric: "turnover", op: "lte", value: 5 });
  assert.deepEqual(parseWatch(W("换手率", "不低于 5% 以上")), { metric: "turnover", op: "gte", value: 5 });
  assert.equal(parseWatch(W("收盘价", "不低于 40 元以下")), null, "前后说反");
  assert.equal(parseWatch(W("收盘价", "回到 40 元")), null, "没说往哪边");
  // 只写一个数：板数、开板次数按「正好是」；百分比、价格、家数说不清，不认
  for (const w of [W("涨跌幅", "5%"), W("收盘价", "44.56 元"), W("涨停家数", "50 家"), W("换手率", "等于 5%"), W("收盘价", "维持在 40 元")]) assert.equal(parseWatch(w), null, `${w.metric} ${w.threshold}`);
  assert.deepEqual(parseWatch(W("涨停家数", "仍为 50 家")), { metric: "market_limit_up", op: "eq", value: 50 });
  // 百分比必须写出 %（「不高于 0.3」说的可能是三成）；量比、价格、家数可以不带单位
  for (const w of [W("炸板率", "不高于 0.3"), W("换手率", "高于 5"), W("涨跌幅", "不低于 3")]) assert.equal(parseWatch(w), null, `${w.metric} ${w.threshold}`);
  assert.deepEqual(parseWatch(W("量比", "高于 1.5")), { metric: "volume_ratio", op: "gt", value: 1.5 });
  assert.deepEqual(parseWatch(W("收盘价", "不低于 44.56")), { metric: "close", op: "gte", value: 44.56 });
  // 家数、次数、板数是整数、不能是负数
  for (const w of [W("涨停家数", "高于 32.5 家"), W("开板次数", "不超过 -1 次")]) assert.equal(parseWatch(w), null, `${w.metric} ${w.threshold}`);
  // 括号里的限定改了口径的不认（原来会把括号整个删掉，当成全市场的数）
  for (const w of [W("涨停家数（机器人题材）", "不少于 5 家"), W("涨跌幅（近5日）", "高于 10%"), W("换手率(5日均)", "高于 5%")]) assert.equal(parseWatch(w), null, `${w.metric} ${w.threshold}`);
  assert.deepEqual(parseWatch(W("换手率（%）", "高于 5%")), { metric: "turnover", op: "gt", value: 5 });
});

test("指标名一样、口径不一样的不核对：看这句话说的是不是「这只票（或全市场）那一天全天」的读数", () => {
  const ok = (metric: string, threshold: string, what: string) => assert.notEqual(parseWatch(W(metric, threshold, "pro", what)), null, what);
  const no = (metric: string, threshold: string, what: string) => assert.equal(parseWatch(W(metric, threshold, "pro", what)), null, what);
  // 说的就是次一交易日全天：带日期、带「次日」「全天」「收盘」都不算改了口径
  ok("涨跌幅", "不低于 3%", "次一交易日（2026-12-25）涨跌幅是否转正并超过 3%");
  ok("换手率", "低于 12%", "次日全天换手率是否回落");
  ok("收盘价", "不低于 44.56 元", "12月25日收盘价能否站稳");
  ok("量比", "高于 2 倍", "次日成交量是否放大到前 5 日均量的 2 倍");
  ok("是否涨停", "涨停", "次一交易日是否封板进入涨停池");
  // 几天累计、均值、盘中某一段：不是那一天全天的读数
  no("涨跌幅", "高于 10%", "三日累计涨幅是否超过 10%");
  no("涨跌幅", "高于 10%", "本周涨幅能否超过 10%");
  no("换手率", "高于 5%", "开盘半小时换手率是否超过 5%");
  no("换手率", "高于 5%", "近 5 日平均换手率");
  no("涨跌幅", "不低于 3%", "次日竞价涨幅");
  no("涨跌幅", "不低于 3%", "午后涨幅能否扩大");
  no("收盘价", "不低于 44.56 元", "盘中最高价能否触及 44.56 元");
  no("量比", "高于 2 倍", "早盘量比是否放大");
  // 说的不是这只票自己：题材龙头、指数、板块
  no("是否涨停", "涨停", "题材龙头次日是否涨停");
  no("涨跌幅", "不低于 1%", "创业板指数次日涨跌幅");
  no("涨跌幅", "不低于 2%", "所属板块次日涨跌幅是否转正");
  no("开板次数", "0 次", "同行对标股的开板次数");
  // 全市场那几个指标下面点了题材：说的是题材里的数，不是全市场的
  no("最高连板", "4板", "「机器人」题材最高板能否到 4 板");
  no("涨停家数", "不低于 10 家", "机器人方向涨停家数是否扩散");
  no("炸板率", "低于 30%", "所在题材炸板率");
  ok("涨停家数", "高于 50 家", "全市场涨停家数是否回升");
  ok("全市场涨停家数", "高于 50 家", "题材之外，市场整体涨停家数是否回升");
  ok("炸板率", "低于 30%", "次日炸板率是否回落");
  // 题材涨停家数：只认这句话里用引号标出的那一个题材；没标、标了不止一个 = 不知道是哪个（不猜）
  assert.deepEqual(parseWatch(W("题材涨停家数", "不低于 6 家", "pro", "次日「人形机器人」涨停家数是否守住")), { metric: "theme_limit_up", op: "gte", value: 6, theme: "人形机器人" });
  assert.deepEqual(parseWatch(W("题材涨停家数", "不低于 6 家", "pro", "次日“算力租赁”概念是否扩散")), { metric: "theme_limit_up", op: "gte", value: 6, theme: "算力租赁" });
  assert.deepEqual(parseWatch(W("题材涨停家数", "不低于 6 家", "pro", "次日「人形机器人题材」是否守住")), { metric: "theme_limit_up", op: "gte", value: 6, theme: "人形机器人" });
  assert.deepEqual(parseWatch(W("题材涨停家数", "不低于 6 家", "pro", "次日人形机器人题材是否仍强")), { metric: "theme_limit_up", op: "gte", value: 6 });
  assert.deepEqual(parseWatch(W("题材涨停家数", "不低于 6 家", "pro", "「算力」和「人形机器人」是否扩散")), { metric: "theme_limit_up", op: "gte", value: 6 });
  // 指标名里点了名的照旧用它
  assert.deepEqual(parseWatch(W("人形机器人涨停家数", "不少于 10 家", "pro", "次日「机器人」方向是否扩散")), { metric: "theme_limit_up", op: "gte", value: 10, theme: "人形机器人" });
});

test("核对的是数据日之后的第一个交易日；那天还没有日线就等；老记录没存数据日的按保存时刻推", () => {
  assert.equal(followupDay(BARS, "2026-11-10"), "2026-11-11");
  assert.equal(followupDay(BARS, "2026-11-06"), "2026-11-09", "跨周末");
  assert.equal(followupDay(BARS, "2026-11-11"), null);
  assert.deepEqual(run([W("涨跌幅", "高于 4%"), W("其他", "看公告")], { asOf: "2026-11-11" }),
    [{ state: "waiting" }, { state: "manual", why: "这一条的写法程序核对不了，要自己看" }]);
  // 日线没取到：服务端取不到时回的是一份空的（不是报错），同样写没取到、让页面再取
  for (const bars of [null, []]) assert.deepEqual(run([W("涨跌幅", "高于 4%")], { bars }), [{ state: "manual", why: "这只票的日线没取到，暂时核对不了" }]);
  assert.deepEqual(followupBehind({ asOf: "2026-11-10", watch: [W("涨跌幅", "高于 4%")], bars: [], now: AFTER_CLOSE }), { ...NONE, bars: true });
  assert.deepEqual(followupBehind({ asOf: "2026-11-10", watch: [W("其他", "看公告")], bars: [], now: AFTER_CLOSE }), NONE, "没有程序核对得了的条目就不取");
  // 隔得久了：数据日比手上第一根日线还早，不拿窗口里的第一根顶替「下一个交易日」
  assert.equal(followupDay(BARS, "2026-10-30"), null);
  assert.deepEqual(run([W("涨跌幅", "高于 4%")], { asOf: "2026-10-30" }), [{ state: "manual", why: "这一场隔得久了，那一天的读数程序已经取不到，要自己看" }]);
  assert.equal(isLiveDay("2026-11-11", new Date("2026-11-11T06:59:00Z")), true, "北京 14:59 还在交易");
  assert.equal(isLiveDay("2026-11-11", new Date("2026-11-11T07:00:00Z")), false, "北京 15:00 收盘");
  assert.equal(isLiveDay("2026-11-11", new Date("2026-11-11T16:30:00Z")), false, "北京已经是第二天");
  // 记录里存了数据日就用它；没存的：开盘集合竞价（09:15）前辩的用的是前一天的行情，核对日就是保存那天
  assert.equal(dataDayOf("2026-11-10", T("2026-11-12T02:00:00Z")), "2026-11-10");
  assert.equal(dataDayOf(undefined, T("2026-11-11T00:05:00Z")), "2026-11-10", "北京 08:05：盘前");
  assert.equal(dataDayOf(undefined, T("2026-11-11T01:20:00Z")), "2026-11-11", "北京 09:20：集合竞价已开始");
  assert.equal(dataDayOf(undefined, T("2026-11-11T08:05:00Z")), "2026-11-11", "北京 16:05：收盘后");
  assert.equal(followupDay(BARS, dataDayOf(undefined, T("2026-11-11T00:05:00Z"))), "2026-11-11", "盘前辩的，当天就是核对日");
  assert.equal(followupDay(BARS, dataDayOf(undefined, T("2026-11-07T00:05:00Z"))), "2026-11-09", "周六一早辩的：数据日周五，核对日周一");
});

test("这只票自己的读数按日线算：涨跌幅、振幅、收盘价、量比（当天量 ÷ 前 5 日均量）", () => {
  const out = run([W("涨跌幅", "高于 4%"), W("涨跌幅", "高于 6%"), W("振幅", "不低于 7%"), W("收盘价", "不低于 10.50 元", "con"), W("量比", "高于 2 倍"), W("跌幅", "不低于 3%")]);
  assert.deepEqual(out, [
    { state: "met", day: "2026-11-11", reading: "+5%" },
    { state: "unmet", day: "2026-11-11", reading: "+5%" },
    { state: "met", day: "2026-11-11", reading: "7%" },
    { state: "met", day: "2026-11-11", reading: "10.50 元" },
    { state: "met", day: "2026-11-11", reading: "2.5 倍" },
    { state: "unmet", day: "2026-11-11", reading: "+5%" },
  ]);
  // 比较和显示同一个精度：算出来 4.996% 显示成 +5%，「不低于 5%」就按到了算；浮点误差不会把「高于 5%」判成到了
  const near = [...BARS.slice(0, 5), bar("2026-11-11", 10.4996, 100)];
  assert.deepEqual(run([W("涨跌幅", "不低于 5%"), W("涨跌幅", "高于 5%")], { bars: near }),
    [{ state: "met", day: "2026-11-11", reading: "+5%" }, { state: "unmet", day: "2026-11-11", reading: "+5%" }]);
  // 前面不足 5 根：量比不算，写没取到，不当成 0
  assert.deepEqual(run([W("量比", "高于 2 倍")], { bars: BARS.slice(2), refPrice: null }), [{ state: "missing", day: "2026-11-11", why: "这一天的量比没取到" }]);
});

test("读数是什么时候取的要看：收盘前取的日线不当成收盘读数（浏览器记着的上一份、页面开着跨过收盘留下的）", () => {
  const watch = [W("涨跌幅", "高于 4%"), W("收盘价", "不低于 10.50 元")];
  // 14:00 取的日线，现在 18:30：最后一根是盘中的价，不下「到了 / 没到」
  const stale = run(watch, { barsAt: T("2026-11-11T06:00:00Z") });
  assert.deepEqual(stale, [{ state: "missing", day: "2026-11-11", why: "收盘读数还没取到，稍后再看" }, { state: "missing", day: "2026-11-11", why: "收盘读数还没取到，稍后再看" }]);
  assert.deepEqual(stale.map(o => outcomeLabel(o, "pro")), ["等收盘读数", "等收盘读数"]);
  assert.equal(followupSummary(stale, watch), "2 条观察点：2 条等收盘读数");
  // 不知道什么时候取的、刚收盘那两分钟里取的，同样不当成收盘读数；15:02 之后取的才算
  assert.equal(run(watch, { barsAt: null })[0]!.state, "missing");
  assert.equal(run(watch, { barsAt: T("2026-11-11T07:01:00Z") })[0]!.state, "missing");
  assert.equal(run(watch, { barsAt: T("2026-11-11T07:02:00Z") })[0]!.state, "met");
  // 算法会说哪几份该换新的（页面据此再取）
  const input = { symbol: "600410", asOf: "2026-11-10", refPrice: 10, watch, bars: BARS, now: AFTER_CLOSE };
  assert.deepEqual(followupBehind({ ...input, barsAt: T("2026-11-11T06:00:00Z") }), { ...NONE, bars: true });
  assert.deepEqual(followupBehind({ ...input, barsAt: TAKEN }), NONE);
  // 盘中不催：那一天还没收盘，手上的就是盘中读数
  assert.deepEqual(followupBehind({ ...input, barsAt: T("2026-11-11T03:00:00Z"), now: new Date("2026-11-11T03:10:00Z") }), NONE);
  // 刚收盘那两分钟也不催：这时候取到的还算收盘前的，白取（原来在这两分钟里把重试次数用光，之后就一直停在「等收盘读数」）
  assert.deepEqual(followupBehind({ ...input, barsAt: T("2026-11-11T06:59:00Z"), now: new Date("2026-11-11T07:01:00Z") }), NONE);
  assert.deepEqual(followupBehind({ ...input, barsAt: T("2026-11-11T06:59:00Z"), now: new Date("2026-11-11T07:02:01Z") }), { ...NONE, bars: true });
  // 页面开着跨过这几个时点时自己重算：收盘、收盘读数落定、17:00 定稿后
  assert.deepEqual(followupTicks("2026-11-11").map(t => new Date(t).toISOString().slice(11, 19)), ["07:00:01", "07:02:05", "09:02:05"]);
  // 涨停池、全市场读数：收盘前存的要换；过了 17:00 手上还是定稿前的也要换
  const pool = { ...input, barsAt: TAKEN, watch: [W("是否涨停", "涨停"), W("涨停家数", "高于 32 家")] };
  assert.deepEqual(followupBehind({ ...pool, dossier: dossier(true, pools("2026-11-11T06:00:00Z")), market: market({ limit_up: 41 }, { fetched_at: "2026-11-11T06:00:00Z" }) } as never),
    { ...NONE, dossier: true, market: true });
  assert.deepEqual(followupBehind({ ...pool, dossier: dossier(true, pools("2026-11-11T07:30:00Z")), market: market({ limit_up: 41 }, { fetched_at: "2026-11-11T07:30:00Z" }) } as never),
    { ...NONE, dossier: true, market: true }, "18:30 了，手上还是 15:30 的");
  assert.deepEqual(followupBehind({ ...pool, dossier: dossier(true), market: market({ limit_up: 41 }) } as never), NONE);
  // 档案没写涨停池是什么时候存的（老格式、或那份不知道时刻）：按不知道算，再取
  assert.equal(followupBehind({ ...pool, dossier: dossier(true, { pools_at: undefined }), market: market({ limit_up: 41 }) } as never).dossier, true);
  assert.equal(followupBehind({ ...pool, dossier: dossier(true, pools(null)), market: market({ limit_up: 41 }) } as never).dossier, true);
  // 题材涨停家数从同一份名单里数，名单旧了一样要换；这一场用不到档案的不管它旧不旧
  assert.equal(followupBehind({ ...pool, watch: [W("人形机器人涨停家数", "不少于 10 家")], dossier: dossier(true, pools("2026-11-11T06:00:00Z")) } as never).dossier, true);
  assert.equal(followupBehind({ ...pool, watch: [W("收盘价", "高于 10 元")], dossier: dossier(true, pools("2026-11-11T06:00:00Z")) } as never).dossier, false);
  // 全市场那一行：行上「已定稿」的标记是收盘后 5 分钟就打上的，不拿它当 17:00 定稿；看行上写的取数时刻
  assert.equal(followupBehind({ ...pool, dossier: dossier(true), market: market({ limit_up: 41 }, { settled: true, fetched_at: "2026-11-11T07:10:00Z" }) } as never).market, true);
  // 往日的行没写时刻、标了定稿：按收盘后的算；今天的行没写时刻：不知道，再取
  const past = { ...pool, now: new Date("2026-11-12T02:00:00Z"), dossier: dossier(true) };
  assert.equal(followupBehind({ ...past, market: market({ limit_up: 41 }, { fetched_at: null }) } as never).market, false);
  assert.equal(followupBehind({ ...pool, dossier: dossier(true), market: market({ limit_up: 41 }, { fetched_at: null }) } as never).market, true);
});

test("页面开着时读数自己换新：核对日盘中一分钟一次，午间慢一些，收盘后不按时间换；还在等下一个交易日的隔一会儿看看，老场次不再取", () => {
  const now = (hm: string, day = "2026-11-11") => new Date(`${day}T${hm}:00+08:00`);
  // 别的读数（报价、开板次数）：只在核对日盘中
  assert.equal(livePoll("2026-11-11", "600410", now("10:00")), 60_000);
  assert.equal(livePoll("2026-11-11", "600410", now("12:10")), 300_000, "午间");
  assert.equal(livePoll("2026-11-11", "600410", now("15:00")), false, "收盘后由「该换新的」那一套管");
  assert.equal(livePoll("2026-11-10", "600410", now("10:00")), false, "核对日早过去了");
  // 日线：手上有核对日那一根的同上；还没有的五分钟看一次；数据日比手上第一根还早的，取多少次也没有
  assert.equal(dailyPoll(BARS, "2026-11-10", "600410", now("10:00")), 60_000);
  assert.equal(dailyPoll(BARS, "2026-11-10", "600410", now("15:30")), false);
  assert.equal(dailyPoll(BARS, "2026-11-11", "600410", now("09:20", "2026-11-12")), 300_000, "开盘前就开着：等那一天的日线");
  assert.equal(dailyPoll([], "2026-11-10", "600410", now("10:00")), 300_000, "日线没取到");
  assert.equal(dailyPoll(BARS, "2025-01-02", "600410", now("10:00")), false);
  // 报价：盘中一分钟要一次最新的。这一下没取到（源站忙、请求没成）几秒后再要两次，不让「还没取到」挂满一分钟；第一次还没回来时不催
  const quote = { turnover_pct: 13, quote_time: "20261111102200" };
  assert.equal(quotePoll("2026-11-11", "600410", quote, 1, now("10:32")), 60_000, "停牌的一直是旧的，不追");
  assert.equal(quotePoll("2026-11-11", "600410", null, 0, now("10:32")), 60_000);
  assert.equal(quotePoll("2026-11-11", "600410", null, 1, now("10:32")), 3_000);
  assert.equal(quotePoll("2026-11-11", "600410", undefined, 2, now("10:32")), 3_000);
  assert.equal(quotePoll("2026-11-11", "600410", undefined, 3, now("10:32")), 60_000, "一直不通就按平常的节奏");
  assert.equal(quotePoll("2026-11-11", "600410", null, 1, now("12:10")), 300_000, "午间");
  assert.equal(quotePoll("2026-11-11", "600410", quote, 1, now("15:30")), false);
  // 浏览器记着的上一份是前一天的：够不着核对日，等新的回来再说
  assert.equal(quoteReaches("2026-11-11", quote), true);
  assert.equal(quoteReaches("2026-11-12", quote), false);
  assert.equal(quoteReaches("2026-11-11", null), false);
});

test("换手率：最新报价就是那一天收盘后的直接用；是之后某天的，流通股本和辩论当时对得上才按成交量估算，贴着条件线的不下结论", () => {
  const same = run([W("换手率", "低于 10.95%", "con")], { quote: { turnover_pct: 8.31, quote_time: "20261111150003" } });
  assert.deepEqual(same, [{ state: "met", day: "2026-11-11", reading: "8.31%" }]);
  // 报价是当天 14:30 的、现在已经收盘：那是盘中的换手，不拿来下结论，等新的
  const early = { turnover_pct: 6.2, quote_time: "20261111143000" };
  assert.deepEqual(run([W("换手率", "低于 10.95%")], { quote: early }), [{ state: "missing", day: "2026-11-11", why: "收盘读数还没取到，稍后再看" }]);
  assert.equal(followupBehind({ symbol: "600410", asOf: "2026-11-10", watch: [W("换手率", "低于 10.95%")], bars: BARS, barsAt: TAKEN, quote: early, now: AFTER_CLOSE }).quote, true);
  // 报价是 11-12 的：流通股本 = 流通市值 ÷ 现价 = 25 万股，辩论当时（0.025 亿元 ÷ 10 元）也是 25 万股：没变过。11-11 成交 250 手 → 10%
  const bars = [...BARS, bar("2026-11-12", 10.6, 500)];
  const next = { now: new Date("2026-11-12T10:30:00Z"), barsAt: T("2026-11-12T10:00:00Z"), bars, refFloatCap: 0.025 };
  const closed = { turnover_pct: 20, quote_time: "20261112150003", price: 10.6, float_mcap_yi: 0.0265 };
  const est = run([W("换手率", "低于 12%", "con"), W("换手率", "低于 10.1%")], { ...next, quote: closed });
  assert.deepEqual(est[0], { state: "met", day: "2026-11-11", reading: "约 10%", note: "按成交量和流通股本算" });
  assert.deepEqual(est[1], { state: "manual", why: "这一天的换手率按成交量和流通股本算约 10%，和条件太接近，要自己看" });
  // 第二天盘中也能算：报价 10:30 的换手 4%，日线里当天那根也是差不多那时候的量
  const midday = { ...next, now: new Date("2026-11-12T02:40:00Z"), barsAt: T("2026-11-12T02:39:00Z"), bars: [...BARS, bar("2026-11-12", 10.6, 110)] };
  assert.deepEqual(run([W("换手率", "低于 12%")], { ...midday, quote: { turnover_pct: 4, quote_time: "20261112103000", price: 10.6, float_mcap_yi: 0.0265 } }),
    [{ state: "met", day: "2026-11-11", reading: "约 10%", note: "按成交量和流通股本算" }]);
  // 成交量按股记的市场（科创板）：单位由报价当天那根和报价自己的换手率对出来，结果一样
  const inShares = [...BARS.slice(0, 5).map(b => ({ ...b, volume: 10000 })), bar("2026-11-11", 10.5, 25000, 10.8, 10.1), bar("2026-11-12", 10.6, 50000)];
  assert.deepEqual(run([W("换手率", "低于 12%")], { ...next, bars: inShares, quote: closed }), [{ state: "met", day: "2026-11-11", reading: "约 10%", note: "按成交量和流通股本算" }]);
  // 流通股本变过（11-12 解禁，流通市值多了两成）：拿新的股本去除旧的成交量会算偏，不算
  assert.deepEqual(run([W("换手率", "低于 12%")], { ...next, quote: { ...closed, float_mcap_yi: 0.0318 } }),
    [{ state: "manual", why: "这只票的流通股本在那之后变过（解禁、增发或送转），换手率程序算不准，要自己看" }]);
  // 老记录没记当时的流通市值：过了核对日认不出股本变没变，不算
  assert.deepEqual(run([W("换手率", "低于 12%")], { ...next, refFloatCap: null, quote: closed }),
    [{ state: "manual", why: "这一场没记下当时的流通股本，过了核对日换手率程序算不准，要自己看" }]);
  assert.deepEqual(run([W("换手率", "低于 12%")], { ...next, refPrice: null, quote: closed }).map(o => o.state), ["manual"]);
  // 对不上量级（日线是一早取的、报价是下午的）、报价里缺流通市值：不算，写没取到
  assert.deepEqual(run([W("换手率", "低于 12%")], { ...next, bars: [...BARS, bar("2026-11-12", 10.6, 5)], quote: closed }), [{ state: "missing", day: "2026-11-11", why: "这一天的换手率没取到" }]);
  assert.deepEqual(run([W("换手率", "低于 12%")], { ...next, quote: { turnover_pct: 20, quote_time: "20261112150003" } }), [{ state: "missing", day: "2026-11-11", why: "这一天的换手率没取到" }]);
  assert.deepEqual(run([W("换手率", "低于 10%")], { quote: null }), [{ state: "missing", day: "2026-11-11", why: "这一天的换手率没取到" }]);
  // 报价已经是 11-12 的、日线里还没有 11-12 那一根：日线是旧的，再取
  assert.equal(followupBehind({ symbol: "600410", asOf: "2026-11-10", watch: [W("换手率", "低于 12%")], bars: BARS, barsAt: TAKEN, quote: closed, now: next.now }).bars, true);
  // 报价还是更早一天的：等新的
  assert.deepEqual(run([W("换手率", "低于 10%")], { quote: { turnover_pct: 3, quote_time: "20261110150003" } }), [{ state: "missing", day: "2026-11-11", why: "收盘读数还没取到，稍后再看" }]);
});

test("之后除过权的不硬算：前复权的日线只要之后除过权就不落在整分上，小额分红也认得出；涨跌幅、振幅不受影响", () => {
  const watch = [W("收盘价", "不低于 10.50 元"), W("涨跌幅", "高于 4%"), W("量比", "高于 2 倍")];
  // 没除过权（每一根都是整分）：照常核对
  assert.deepEqual(run(watch).map(o => o.state), ["met", "met", "met"]);
  // 老记录没记当时的价位：照样看得出没除过权，收盘价照常核对（原来一律留给人看）
  assert.deepEqual(run(watch, { refPrice: null }).map(o => o.state), ["met", "met", "met"]);
  // 11-12 除权（每股分红 5 分，约 0.5%）：之前每一根的价都被除以同一个系数，不再是整分。
  // 当时记下的 10.00 元还落在数据日那根的最高最低之间（原来靠这个认，认不出小额分红），条件线「10.50 元」是按除权前的价写的，对不上了
  const f = 1.005;
  const adj = (b: ReturnType<typeof bar>) => ({ ...b, open: +(b.open / f).toFixed(4), high: +(b.high / f).toFixed(4), low: +(b.low / f).toFixed(4), close: +(b.close / f).toFixed(4) });
  const wide = [...BARS.slice(0, 4), bar("2026-11-10", 10, 100, 10.2, 9.9), BARS[5]!];
  const dividend = [...wide.map(adj), bar("2026-11-12", 10.4, 120)];
  const later = { bars: dividend, barsAt: T("2026-11-12T10:00:00Z"), now: new Date("2026-11-12T10:30:00Z") };
  assert.deepEqual(run(watch, later), [
    { state: "manual", why: "这只票在那之后除过权，复权后的价位和当时写下的条件对不上，要自己看" },
    { state: "met", day: "2026-11-11", reading: "+5%" },
    { state: "manual", why: "这只票在那前后除过权，成交量前后可能不是一个口径，要自己看" }]);
  assert.equal(run(watch, { ...later, refPrice: null })[0]!.state, "manual", "不靠当时的价位也认得出");
  // 除权在数据日之前（10-30 之前的几根不是整分，数据日起都是整分）：和这一场没关系，照常核对
  const before = [adj(bar("2026-10-29", 10, 100)), adj(bar("2026-10-30", 10, 100)), ...BARS];
  assert.deepEqual(run([W("收盘价", "不低于 10.50 元")], { bars: before }), [{ state: "met", day: "2026-11-11", reading: "10.50 元" }]);
  // 量比要用核对日前 5 根的量：除权落在这 6 根里就不算；更早的不影响
  assert.equal(run([W("量比", "高于 2 倍")], { bars: before })[0]!.state, "met");
  const inside = [adj(BARS[0]!), adj(BARS[1]!), ...BARS.slice(2)];
  assert.deepEqual(run([W("量比", "高于 2 倍"), W("收盘价", "不低于 10.50 元")], { bars: inside }).map(o => o.state), ["manual", "met"]);
  // 送转的系数是整数时除完碰巧还是整分：再拿当时记下的价位对一下（20 元对 10 元，不在那根的最高最低之间）
  assert.deepEqual(run(watch, { refPrice: 20 }).map(o => o.state), ["manual", "met", "manual"]);
  // 盘中辩的：当时的价位在那天最高最低之间就算没动过
  assert.equal(run([W("收盘价", "不低于 10.50 元")], { bars: wide, refPrice: 10.18 })[0]!.state, "met");
  // 场内基金按厘报价：10.123 是正常的价，不算除过权
  const fund = BARS.map(b => ({ ...b, open: b.open + 0.003, high: b.high + 0.003, low: b.low + 0.003, close: b.close + 0.003 }));
  assert.equal(run([W("收盘价", "不低于 10.50 元")], { symbol: "510300", bars: fund, refPrice: null })[0]!.state, "met");
  assert.equal(run([W("收盘价", "不低于 10.50 元")], { symbol: "600410", bars: fund, refPrice: null })[0]!.state, "manual");
});

test("是否涨停：涨停池名单和收盘涨幅两头对，对不上的不下结论；涨停池是什么时候存下的也要看", () => {
  // 名单里没有、收盘 +5%：没涨停
  assert.deepEqual(run([W("是否涨停", "涨停"), W("是否涨停", "未涨停", "con")], { dossier: dossier(false) }), [
    { state: "unmet", day: "2026-11-11", reading: "未涨停，+5%" }, { state: "met", day: "2026-11-11", reading: "未涨停，+5%" }]);
  // 名单里有、收在涨停价：涨停
  assert.deepEqual(run([W("是否涨停", "涨停"), W("开板次数", "0 次"), W("开板次数", "不高于 2 次")], { bars: AT_LIMIT, dossier: dossier(true) }), [
    { state: "met", day: "2026-11-11", reading: "涨停（首板）" }, { state: "unmet", day: "2026-11-11", reading: "2 次" }, { state: "met", day: "2026-11-11", reading: "2 次" }]);
  // 名单里有、收盘却只有 +5%（名单是它封着板的时候存下的，尾盘炸了）：不说成涨停
  assert.deepEqual(run([W("是否涨停", "涨停"), W("是否涨停", "未涨停")], { dossier: dossier(true) }),
    Array.from({ length: 2 }, () => ({ state: "manual", why: "涨停池名单里有它，这一天收盘却是 +5%，没收在涨停价，要自己看" })));
  // 主板收 +10%、名单里没有：不说成没涨停
  assert.deepEqual(run([W("是否涨停", "涨停"), W("是否涨停", "未涨停")], { bars: AT_LIMIT, dossier: dossier(false) }),
    Array.from({ length: 2 }, () => ({ state: "manual", why: "这一天收在涨停价附近（+10%），涨停池名单里却没有它，要自己看" })));
  // 创业板涨停是 20%：+10% 离得远，照常算没涨停；北交所 30%：+29.9% 不下结论
  assert.equal(run([W("是否涨停", "未涨停")], { symbol: "300750", bars: AT_LIMIT, dossier: dossier(false, { symbol: "300750" }) })[0]!.state, "met");
  const bse = [...BARS.slice(0, 5), bar("2026-11-11", 12.99, 250)];
  assert.equal(run([W("是否涨停", "未涨停")], { symbol: "920819", bars: bse, dossier: dossier(false, { symbol: "920819" }) })[0]!.state, "manual");
  // 涨停池没取到写没取到，不当成没涨停
  const lost = dossier(false, { days: [day("2026-11-11", false, { missing: "涨停池没取到" })], ...pools(null) });
  assert.deepEqual(run([W("是否涨停", "涨停")], { dossier: lost }), [{ state: "missing", day: "2026-11-11", why: "这一天的涨停池没取到" }]);
  assert.deepEqual(run([W("是否涨停", "涨停")]), [{ state: "missing", day: "2026-11-11", why: "这一天的涨停池没取到" }]);
  // 涨停池是 14:00 存下的、现在已经收盘：那是盘中的名单，不拿来下结论。档案是几点拼的不算数（往日的档案是拿当时存下的名单拼的）
  const midday = dossier(true, { generated_at: SETTLED, ...pools("2026-11-11T06:00:00Z") });
  assert.deepEqual(run([W("是否涨停", "涨停"), W("开板次数", "0 次")], { bars: AT_LIMIT, dossier: midday }),
    Array.from({ length: 2 }, () => ({ state: "missing", day: "2026-11-11", why: "收盘读数还没取到，稍后再看" })));
  // 没写是什么时候存的（老格式的档案、或今天第一次拿到的那份不知道时刻）：同样不下结论
  assert.equal(run([W("是否涨停", "涨停")], { bars: AT_LIMIT, dossier: dossier(true, { pools_at: undefined }) })[0]!.state, "missing");
  assert.equal(run([W("是否涨停", "涨停")], { bars: AT_LIMIT, dossier: dossier(true, pools(null)) })[0]!.state, "missing");
  // 过了几天再看，手上还是那天盘中存下的名单：服务端正在后台换定稿的（档案标着更新中）就等；没在换 = 定稿的没取到
  const days = { bars: [...AT_LIMIT, bar("2026-11-12", 11, 100), bar("2026-11-13", 11, 100)], barsAt: T("2026-11-13T10:00:00Z"), now: new Date("2026-11-13T10:30:00Z") };
  assert.deepEqual(run([W("是否涨停", "涨停")], { ...days, dossier: { ...midday, stale: true } }), [{ state: "missing", day: "2026-11-11", why: "收盘读数还没取到，稍后再看" }]);
  assert.deepEqual(run([W("是否涨停", "涨停"), W("人形机器人涨停家数", "不少于 10 家")], { ...days, dossier: midday }), [
    { state: "missing", day: "2026-11-11", why: "这一天收盘后的涨停池没取到，手上只有盘中存下的那一份" },
    { state: "missing", day: "2026-11-11", why: "这一天收盘后的题材读数没取到，手上只有盘中存下的那一份" }]);
  // 名单里没有、日线又是收盘前取的：涨幅对不了，同样等
  assert.deepEqual(run([W("是否涨停", "未涨停")], { dossier: dossier(false), barsAt: T("2026-11-11T06:00:00Z") }), [{ state: "missing", day: "2026-11-11", why: "收盘读数还没取到，稍后再看" }]);
  // 收盘不在涨停池：可能封过又打开了（那种在炸板池），开板次数程序没有，不说成「当天没有封板」
  assert.deepEqual(run([W("开板次数", "0 次")], { dossier: dossier(false) }), [{ state: "manual", why: "这一天收盘不在涨停池，开板次数程序没有，要自己看" }]);
});

test("题材涨停家数：点了名、名字和题材排行里的一样才算数；没点名、对不上、原因没取到、那天没有同题材的涨停，各写各的原因", () => {
  const two = dossier(false, { themes: [THEME("机器人", 20), THEME("人形机器人", 12)] });
  // 指标名里点了名的：名字一样（「题材」「概念」这类后缀不算）才对得上；「机器人」不等于「人形机器人」
  assert.deepEqual(run([W("人形机器人涨停家数", "不少于 10 家"), W("人形机器人题材涨停家数", "不少于 10 家"), W("机器人涨停家数", "不少于 15 家")], { dossier: two }), [
    { state: "met", day: "2026-11-11", reading: "12 家", note: "人形机器人" }, { state: "met", day: "2026-11-11", reading: "12 家", note: "人形机器人" }, { state: "met", day: "2026-11-11", reading: "20 家", note: "机器人" }]);
  assert.deepEqual(run([W("机器人涨停家数", "不少于 10 家")], { dossier: dossier(false) }), [{ state: "manual", why: "这一天它所在的题材里没有叫「机器人」的，要自己看" }]);
  assert.deepEqual(run([W("算力租赁涨停家数", "不少于 1 家")], { dossier: dossier(false) }), [{ state: "manual", why: "这一天它所在的题材里没有叫「算力租赁」的，要自己看" }]);
  // 这句话里用「」标出的那一个
  assert.deepEqual(run([W("题材涨停家数", "高于 12 家", "pro", "次日「人形机器人」题材是否仍强")], { dossier: two }), [{ state: "unmet", day: "2026-11-11", reading: "12 家", note: "人形机器人" }]);
  assert.deepEqual(run([W("题材涨停家数", "高于 12 家", "pro", "次日「机器人」题材是否仍强")], { dossier: two }), [{ state: "met", day: "2026-11-11", reading: "20 家", note: "机器人" }]);
  // 没用引号标出来的不猜：「机器人」两个字既在「机器人」里也在「人形机器人」里，「AI 应用」和「AI」同理（原来按这句话里出现过哪个题材名来猜）
  const NOT_NAMED = { state: "manual", why: "这一条没点名是哪个题材，要自己看" };
  assert.deepEqual(run([W("题材涨停家数", "高于 12 家", "pro", "次日人形机器人题材是否仍强")], { dossier: two }), [NOT_NAMED]);
  assert.deepEqual(run([W("题材涨停家数", "不低于 12 家")], { dossier: dossier(false) }), [NOT_NAMED]);
  assert.deepEqual(run([W("题材涨停家数", "仍为0家", "con", "次日两题材涨停家数是否仍为0家")], { dossier: two }), [NOT_NAMED]);
  assert.deepEqual(run([W("题材涨停家数", "不低于 5 家", "pro", "「算力」和「人形机器人」是否扩散")], { dossier: two }), [NOT_NAMED]);
  // 涨停原因没取到：写没取到；取到了、那天一只同题材的涨停都没有（档案给的是它上次涨停那天的位置）：要自己看
  const noReason = dossier(false, { themes: [], gaps: ["2026-11-11 的涨停原因没取到，它在哪条题材线里排不出来"] });
  assert.deepEqual(run([W("人形机器人涨停家数", "不少于 1 家")], { dossier: noReason }), [{ state: "missing", day: "2026-11-11", why: "这一天的涨停原因没取到" }]);
  assert.deepEqual(run([W("人形机器人涨停家数", "不少于 1 家")], { dossier: dossier(false, { theme_date: "2026-11-05" }) }), [{ state: "manual", why: "这一天没有和它同题材的涨停，要自己看" }]);
  assert.deepEqual(run([W("人形机器人涨停家数", "不少于 1 家")], { dossier: dossier(false, { themes: [] }) }), [{ state: "manual", why: "这一天没有和它同题材的涨停，要自己看" }]);
  // 手上的档案还是别的日子的：写没取到，不拿别的日子的家数顶替
  assert.deepEqual(run([W("人形机器人涨停家数", "不少于 1 家")], { dossier: dossier(false, { date: "2026-11-10" }) }), [{ state: "missing", day: "2026-11-11", why: "这一天的题材读数没取到" }]);
  // 涨停池是 15:30 存下的：给结果，注明定稿后可能有出入；14:00 存下的不给
  assert.deepEqual(run([W("人形机器人涨停家数", "不少于 10 家")], { dossier: dossier(false, pools("2026-11-11T07:30:00Z")) }),
    [{ state: "met", day: "2026-11-11", reading: "12 家", note: "人形机器人 · 这份读数是 17:00 定稿前取的，定稿后可能有出入" }]);
  assert.equal(run([W("人形机器人涨停家数", "不少于 10 家")], { dossier: dossier(false, pools("2026-11-11T06:00:00Z")) })[0]!.state, "missing");
});

test("全市场读数看情绪历史里数据日之后的第一个交易日：这只票停牌时不拿复牌那天的全市场读数顶替；那一行是什么时候取的也要看", () => {
  const values = { limit_up: 41, broken_rate: 0.2706, promotion_1to2: 0.118, highest_board: 4, money_effect: null };
  assert.deepEqual(run([W("涨停家数", "高于 32 家"), W("炸板率", "不高于 27.06%"), W("1进2晋级率", "低于 11.8%", "con"), W("最高连板", "4板", "con")], { market: market(values) }), [
    { state: "met", day: "2026-11-11", reading: "41 家" }, { state: "met", day: "2026-11-11", reading: "27.06%" },
    { state: "unmet", day: "2026-11-11", reading: "11.8%" }, { state: "met", day: "2026-11-11", reading: "4 板" }]);
  assert.deepEqual(run([W("涨停家数", "高于 32 家")], { market: market({ limit_up: null }) }), [{ state: "missing", day: "2026-11-11", why: "这一天的涨停家数没取到" }]);
  assert.deepEqual(run([W("炸板率", "高于 30%")]), [{ state: "missing", day: "2026-11-11", why: "这一天的炸板率没取到" }]);
  // 这只票 11-07 到 11-10 没有日线（停牌），数据日 11-06、它自己的核对日 11-11；全市场读数要看 11-09 那一行
  const halted = BARS.filter(b => b.date !== "2026-11-09" && b.date !== "2026-11-10");
  const row = (date: string, limit_up: number | null) => ({ date, values: { limit_up }, settled: true, fetched_at: `${date}T10:00:00.000Z` });
  const rows = [row("2026-11-06", null), row("2026-11-09", 20), row("2026-11-10", 30), row("2026-11-11", 41)];
  assert.deepEqual(run([W("涨停家数", "高于 32 家"), W("涨跌幅", "高于 4%")], { asOf: "2026-11-06", bars: halted, market: rows, refPrice: null }), [
    { state: "unmet", day: "2026-11-09", reading: "20 家" }, { state: "met", day: "2026-11-11", reading: "+5%" }]);
  // 复牌当天盘中：全市场那一条对的是早就收盘的 11-09，照常给结果；它自己的读数还在盘中
  assert.deepEqual(run([W("涨停家数", "高于 32 家"), W("涨跌幅", "高于 4%")], { asOf: "2026-11-06", bars: halted, market: rows.slice(0, 3), refPrice: null, barsAt: T("2026-11-11T03:05:00Z"), now: new Date("2026-11-11T03:10:00Z") }), [
    { state: "unmet", day: "2026-11-09", reading: "20 家" }, { state: "live", day: "2026-11-11", reading: "11:05 +5%" }]);
  // 停得久了，手上的几天够不到数据日：对不上是哪一天，不猜
  assert.deepEqual(run([W("涨停家数", "高于 32 家")], { asOf: "2026-11-04", bars: [BARS[0]!, BARS[5]!], market: rows.slice(1), refPrice: null }),
    [{ state: "manual", why: "这只票中间好几个交易日没有日线（多半是停牌），全市场读数对不上是哪一天，要自己看" }]);
  // 那一行是收盘前取的（复盘页当天盘中留下的）：不拿来下结论
  assert.deepEqual(run([W("涨停家数", "高于 32 家")], { market: market({ limit_up: 18 }, { settled: null, fetched_at: "2026-11-11T06:00:00Z" }) }), [{ state: "missing", day: "2026-11-11", why: "收盘读数还没取到，稍后再看" }]);
  // 15:30 取的：给结果，注明定稿后可能有出入。行上「已定稿」的标记收盘后 5 分钟就有，不拿它当 17:00 定稿（原来看这个标记，注明就没了）
  for (const settled of [false, true]) assert.deepEqual(run([W("涨停家数", "高于 32 家")], { market: market({ limit_up: 41 }, { settled, fetched_at: "2026-11-11T07:30:00Z" }) }),
    [{ state: "met", day: "2026-11-11", reading: "41 家", note: "这份读数是 17:00 定稿前取的，定稿后可能有出入" }]);
  // 今天的行没写是什么时候取的：不知道，不下结论；往日的行没写时刻、标了定稿的：按收盘后的算
  assert.deepEqual(run([W("涨停家数", "高于 32 家")], { market: market({ limit_up: 41 }, { fetched_at: null }) }), [{ state: "missing", day: "2026-11-11", why: "收盘读数还没取到，稍后再看" }]);
  assert.deepEqual(run([W("涨停家数", "高于 32 家")], { market: market({ limit_up: 41 }, { fetched_at: null }), now: new Date("2026-11-12T02:00:00Z") }), [{ state: "met", day: "2026-11-11", reading: "41 家" }]);
  assert.equal(run([W("涨停家数", "高于 32 家")], { market: market({ limit_up: 41 }, { fetched_at: null, settled: false }), now: new Date("2026-11-12T02:00:00Z") })[0]!.state, "missing");
});

test("那一天还没收盘：只给取到那一刻的读数（带时刻），不下到没到；收盘后 17:00 定稿前，涨停池和全市场读数注明定稿后可能有出入", () => {
  const noon = new Date("2026-11-11T03:10:00Z"); // 北京 11:10
  const fetched = T("2026-11-11T03:05:00Z");     // 11:05 取的
  const live = run([W("涨跌幅", "高于 4%"), W("是否涨停", "涨停"), W("量比", "高于 2 倍"), W("涨停家数", "高于 32 家"), W("换手率", "低于 12%")], {
    barsAt: fetched, dossier: dossier(false, pools("2026-11-11T03:05:00Z")), market: market({ limit_up: 20 }, { settled: null, fetched_at: "2026-11-11T03:05:00Z" }), quote: { turnover_pct: 3.2, quote_time: "20261111110400" }, now: noon });
  assert.deepEqual(live, [
    { state: "live", day: "2026-11-11", reading: "11:05 +5%" }, { state: "live", day: "2026-11-11", reading: "11:05 涨跌幅 +5%" },
    // 盘中给不出数的写明为什么，不只说一句「收盘后核对」（标签上已经写着）
    { state: "live", day: "2026-11-11", reading: null, why: "盘中的量比按时间折算，和收盘的算法不一样，收盘后再比" },
    { state: "live", day: "2026-11-11", reading: null, why: "这一条看的是收盘读数，盘中先不给数" },
    { state: "live", day: "2026-11-11", reading: "11:04 3.2%" }]);
  assert.equal(outcomeLabel(live[0]!, "pro"), "盘中，收盘后定");
  // 盘中本来就还没有的收盘读数（全市场那一行、涨停池）：不写成没取到
  const early = run([W("涨停家数", "高于 32 家"), W("人形机器人涨停家数", "不少于 10 家"), W("开板次数", "0 次"), W("换手率", "低于 12%")], {
    barsAt: fetched, dossier: dossier(false, { date: "2026-11-10", days: [day("2026-11-10", false)], ...pools("2026-11-11T03:05:00Z") }), market: null, now: noon });
  const none = (why: string) => ({ state: "live", day: "2026-11-11", reading: null, why });
  const closeOnly = none("这一条看的是收盘读数，盘中先不给数");
  // 换手率盘中本来有数，只是这一刻报价还没回来
  assert.deepEqual(early, [closeOnly, closeOnly, closeOnly, none("盘中读数还没取到")]);
  assert.equal(followupSummary(early, [W("a", "b"), W("a", "b"), W("a", "b"), W("a", "b")]), "4 条观察点：4 条盘中、收盘后定");
  // 盘中封着板：带上涨停池存下的时刻
  assert.deepEqual(run([W("开板次数", "0 次")], { barsAt: fetched, bars: AT_LIMIT, dossier: dossier(true, pools("2026-11-11T03:05:00Z")), now: noon }),
    [{ state: "live", day: "2026-11-11", reading: "11:05 开板 2 次" }]);
  // 15:30：读数都是 15:20 取的
  const soft = run([W("是否涨停", "涨停"), W("涨停家数", "高于 32 家"), W("涨跌幅", "高于 4%")], {
    bars: AT_LIMIT, barsAt: T("2026-11-11T07:20:00Z"), dossier: dossier(true, pools("2026-11-11T07:20:00Z")), market: market({ limit_up: 41 }, { fetched_at: "2026-11-11T07:20:00Z" }), now: new Date("2026-11-11T07:30:00Z") });
  assert.deepEqual(soft, [
    { state: "met", day: "2026-11-11", reading: "涨停（首板）", note: "这份读数是 17:00 定稿前取的，定稿后可能有出入" },
    { state: "met", day: "2026-11-11", reading: "41 家", note: "这份读数是 17:00 定稿前取的，定稿后可能有出入" },
    { state: "met", day: "2026-11-11", reading: "+10%" }]);
  // 定稿前还没有的：写明 17:00 之后再看；定稿后还没有才算没取到
  const gap = (now: Date) => run([W("涨停家数", "高于 32 家"), W("人形机器人涨停家数", "不少于 10 家"), W("是否涨停", "涨停")], {
    barsAt: now.getTime() - 60_000, dossier: dossier(false, { date: "2026-11-10", days: [day("2026-11-10", false)], ...pools(new Date(now.getTime() - 60_000).toISOString()) }), market: null, now });
  assert.deepEqual(gap(new Date("2026-11-11T07:30:00Z")), Array.from({ length: 3 }, () => ({ state: "missing", day: "2026-11-11", why: "收盘读数 17:00 定稿，之后再来看" })));
  assert.deepEqual(gap(AFTER_CLOSE).map(o => (o as { why: string }).why), ["这一天的涨停家数没取到", "这一天的题材读数没取到", "这一天的涨停池没取到"]);
  const early3 = [W("a", "b"), W("a", "b"), W("a", "b")];
  assert.deepEqual(gap(new Date("2026-11-11T07:30:00Z")).map(o => outcomeLabel(o, "pro")), ["等定稿", "等定稿", "等定稿"]);
  assert.equal(followupSummary(gap(new Date("2026-11-11T07:30:00Z")), early3), "3 条观察点：3 条等 17:00 定稿");
  assert.deepEqual(gap(AFTER_CLOSE).map(o => outcomeLabel(o, "pro")), ["没取到", "没取到", "没取到"]);
  // 「没取到」和「要自己看」分开说：没取到的过一会儿可能就有了，要自己看的程序核对不了
  assert.equal(followupSummary(gap(AFTER_CLOSE), early3), "3 条观察点：3 条没取到");
});

test("汇总一句和每条的标签：到了的写支持哪一方；没到核对日只说等读数", () => {
  const watch = [W("涨跌幅", "高于 4%", "pro"), W("换手率", "低于 12%", "con"), W("收盘价", "高于 11 元", "pro"), W("其他", "看公告", "neutral")];
  const out = run(watch, { quote: { turnover_pct: 8, quote_time: "20261111150003" } });
  assert.deepEqual(out.map((o, i) => outcomeLabel(o, watch[i]!.favors)), ["到了，支持多方", "到了，支持空方", "没到", "要自己看"]);
  assert.equal(followupSummary(out, watch), "4 条观察点：2 条到了（支持多方 1 条、支持空方 1 条），1 条没到，1 条要自己看");
  assert.equal(outcomeLabel({ state: "met", day: "2026-11-11", reading: "x" }, "neutral"), "到了");
  const waiting = run(watch, { asOf: "2026-11-11" });
  assert.equal(followupSummary(waiting, watch), "下一个交易日的读数出来后，这里会逐条标出到没到");
  assert.deepEqual(waiting.map((o, i) => outcomeLabel(o, watch[i]!.favors)), ["等下一个交易日", "等下一个交易日", "等下一个交易日", "要自己看"]);
  // 没取到的、要自己看的各数各的
  const mixed = run([W("涨跌幅", "高于 4%"), W("换手率", "低于 12%"), W("其他", "看公告")], { quote: null });
  assert.equal(followupSummary(mixed, watch), "3 条观察点：1 条到了（支持多方 1 条），1 条没取到，1 条要自己看");
});

/** 一份带结构化结论的归档（数据日 2026-11-10），和一个放好读数的查询客户端 */
const WATCH = [W("是否涨停", "涨停", "pro", "次一交易日是否封板进入涨停池"), W("换手率", "低于 12%", "con", "次一交易日换手率是否回落"), W("涨停家数", "高于 50 家", "pro", "次一交易日涨停家数是否多于当日"), W("异动公告", "新公告出现", "con", "是否出现新异动公告")];
const archive = (id: string, lean: string) => `# 多空辩论 · 600410\n\n## 综合判断\n\n倾向：偏空。\n\n---\n\n<!-- debate-data:${JSON.stringify({ version: 1, outcome: "completed", as_of: "2026-11-10", verdict: { lean, confidence: "medium", headline: "空方论据更站得住，缩量下行", holds_if: [], breaks_if: [], pro: [], con: [], agreed: [], numbers: [], watch: WATCH, gaps: [] }, verdict_notes: [], evidence: {}, stages: [] })} -->\n<!-- run:${id} -->`;
async function seeded(r: { load(p: string): Promise<Record<string, any>>; queryClient(): any }) {
  const { dailyQuery } = await r.load("/src/verticals/finance/lib/stockCharts.ts");
  const { dossierQuery, quoteQuery } = await r.load("/src/verticals/finance/lib/stockQueries.ts");
  const { shortlineViewQuery } = await r.load("/src/verticals/finance/shortline/useView.ts");
  const { ledgerQuery } = await r.load("/src/verticals/finance/lib/query/personal.ts");
  const client = r.queryClient();
  client.setQueryData(dailyQuery("600410").queryKey, { symbol: "600410", bars: BARS, source: "腾讯", gaps: [], fetched_at: new Date().toISOString() });
  client.setQueryData(dossierQuery.options({ symbol: "600410", date: "2026-11-11" }).queryKey, dossier(false));
  client.setQueryData(shortlineViewQuery.options({ id: "shortline_history", day: "2026-11-11", days: 5 }).queryKey, { date: "2026-11-11", days: 5, readings: [], series: [
    { date: "2026-11-10", values: { limit_up: 30 }, status: "ok", settled: true, note: "", cached: true, fetched_at: null },
    { date: "2026-11-11", values: { limit_up: 41 }, status: "ok", settled: true, note: "", cached: true, fetched_at: null }], gaps: [], source: "", generated_at: "2026-11-11T10:00:00.000Z" });
  client.setQueryData(quoteQuery.options("600410").queryKey, { name: "华胜天成", turnover_pct: 8.31, quote_time: "20261111150003" });
  client.setQueryData(ledgerQuery.queryKey, { records: { criterion: [{ id: "c1", symbol: "600410", status: "pending", type: "decision_point", created_at: "2026-11-10T08:00:00Z", debate_source: { session: "d1", point: 1 } }] } });
  return client;
}

test("个股辩论页最上面：上一场的观察点逐条写明到没到、当天读数是多少，汇总成一句；不出现「采纳」「核验」这些内部说法", async () => {
  await withRenderer(async r => {
    const { MemoryRouter } = await r.load("react-router-dom");
    const { DebateFollowup, priorDebate } = await r.load("/src/verticals/finance/components/debate/DebateFollowup.tsx");
    const client = await seeded(r);
    const note = { id: "n1", kind: "多空辩论", title: "多空辩论 · 600410", ts: Date.parse("2026-11-10T08:05:00Z"), symbol: "600410", content: archive("d1", "con") };
    const html = r.html(() => createElement(MemoryRouter, null, createElement(DebateFollowup, { symbol: "600410", notes: [note] })), {}, { client });
    const text = textOf(html);
    assert.match(text, /上一场的观察点\s*11-10 16:05 辩的，当时偏空\s*看那一场/);
    assert.match(text, /4 条观察点：1 条到了（支持空方 1 条），2 条没到，1 条要自己看/);
    assert.match(text, /次一交易日是否封板进入涨停池\s*是否涨停 涨停\s*达到则支持多方\s*没到\s*11-11 收盘 未涨停，\+5%/);
    assert.match(text, /次一交易日换手率是否回落\s*换手率 低于 12%\s*达到则支持空方\s*已加进观察条件 · [^\s]+\s*到了，支持空方\s*11-11 收盘 8.31%/);
    assert.match(text, /涨停家数 高于 50 家\s*达到则支持多方\s*没到\s*11-11 收盘 41 家/);
    assert.match(text, /是否出现新异动公告[\s\S]*要自己看\s*这一条的写法程序核对不了，要自己看/);
    assert.match(text, /程序按 11-11 的公开读数核对，只说条件到没到，不是买卖建议。/);
    assert.match(html, /class="dbt-fu-chip" data-state="con">到了，支持空方</);
    assert.doesNotMatch(text, /采纳|完成核验|同口径|买入|卖出/);
    // 正在看的就是最新那一场：往前找更早的一场；没有更早的就不显示
    const newer = { ...note, id: "n2", ts: note.ts + 86_400_000, content: archive("d2", "con") };
    // 还在等下一个交易日：汇总一句说了，逐条不再重复「等」；认不出的那条照样标「要自己看」
    const { FollowupList } = await r.load("/src/verticals/finance/components/debate/DebateFollowup.tsx");
    const idle = textOf(r.html(FollowupList, { watch: WATCH, outcomes: [{ state: "waiting" }, { state: "waiting" }, { state: "waiting" }, { state: "manual", why: "这一条的写法程序核对不了，要自己看" }] }));
    assert.doesNotMatch(idle, /等下一个交易日|读数还没出来/);
    assert.match(idle, /是否出现新异动公告[\s\S]*要自己看/);
    // 盘中：有读数的带上时刻；给不出数的写明为什么，不把标签上的「收盘后定」再说一遍
    const intraday = textOf(r.html(FollowupList, { watch: WATCH.slice(0, 3), outcomes: [
      { state: "live", day: "2026-11-11", reading: "11:05 +5%" }, { state: "live", day: "2026-11-11", reading: "11:04 3.2%" },
      { state: "live", day: "2026-11-11", reading: null, why: "这一条看的是收盘读数，盘中先不给数" }] }));
    assert.match(intraday, /盘中，收盘后定\s*11-11 盘中 11:05 \+5%[\s\S]*盘中，收盘后定\s*11-11 盘中 11:04 3.2%[\s\S]*盘中，收盘后定\s*这一条看的是收盘读数，盘中先不给数/);
    assert.doesNotMatch(intraday, /收盘后核对/);
    // 整场都是程序认不出的老写法：只说一句，不逐条刷「要自己看」，也不写「程序按…核对」
    const loose = { ...note, id: "n0", content: archive("d0", "con").replace(JSON.stringify(WATCH), JSON.stringify([W("收盘价", "不低于 44.56 元且换手不低于 5% 支持多方", "pro", "次日收盘位置"), W("板块涨跌", "跌幅收窄至正数", "pro", "所属板块是否止跌")])) };
    const old = textOf(r.html(() => createElement(MemoryRouter, null, createElement(DebateFollowup, { symbol: "600410", notes: [loose] })), {}, { client }));
    assert.match(old, /上一场的观察点[\s\S]*这 2 条的写法程序核对不了，要自己对着盘面看\s*次日收盘位置[\s\S]*所属板块是否止跌/);
    assert.doesNotMatch(old, /要自己看|程序按/);
    assert.equal(priorDebate([note, newer], "600410", "d2")?.note.id, "n1");
    assert.equal(priorDebate([note, newer], "600410")?.note.id, "n2");
    assert.equal(priorDebate([note], "600410", "d1"), undefined);
    assert.equal(r.html(() => createElement(MemoryRouter, null, createElement(DebateFollowup, { symbol: "600410", notes: [note], current: { session: "d1" } })), {}, { client }), "");
    assert.equal(r.html(() => createElement(MemoryRouter, null, createElement(DebateFollowup, { symbol: "000001", notes: [note] })), {}, { client }), "", "别的股票的记录不算");
    client.clear();
  });
});

test("结果页「接下来盯什么」：核对日有读数的逐条带结果；还没到的只在标题下说一句，条目不加标签", async () => {
  await withRenderer(async r => {
    const { buildDebateView, snapshotFromArchive } = await r.load("/src/verticals/finance/lib/debateModel.ts");
    const { DebateResult } = await r.load("/src/verticals/finance/components/debate/DebateResult.tsx");
    const { dailyQuery } = await r.load("/src/verticals/finance/lib/stockCharts.ts");
    const client = await seeded(r);
    const { MemoryRouter } = await r.load("react-router-dom");
    const view = buildDebateView(snapshotFromArchive("600410", archive("d1", "con")));
    const page = () => textOf(r.html(() => createElement(MemoryRouter, null, createElement(DebateResult, { view, name: "华胜天成" })), {}, { client }));
    const text = page();
    assert.match(text, /接下来盯什么\s*程序已按 11-11 的公开读数逐条核对，只说条件到没到/);
    assert.match(text, /次一交易日换手率是否回落[\s\S]*到了，支持空方\s*11-11 收盘 8.31%/);
    assert.match(text, /次一交易日是否封板进入涨停池[\s\S]*没到\s*11-11 收盘 未涨停，\+5%/);
    // 已经加进观察条件的那一条：按钮写「再加一版」（再存是新版本，旧的留着），不再让人以为没加上；别的三条照旧
    assert.match(text, /次一交易日换手率是否回落[\s\S]*?再加一版\s*已加进观察条件 · /);
    assert.equal((text.match(/再加一版/g) ?? []).length, 1);
    assert.equal((text.match(/(?<!已)加进观察条件/g) ?? []).length, 3);
    // 同一行里「达到则支持空方」和「到了，支持空方」是一套说法
    assert.match(text, /换手率 低于 12%\s*达到则支持空方\s*到了，支持空方/);
    assert.doesNotMatch(text.slice(text.indexOf("接下来盯什么")), /利[多空]方/);
    // 标题下那一句跟着状态走：核对日还没收盘时不说「已逐条核对」；正在取读数时照实说
    const { watchHint } = await r.load("/src/verticals/finance/components/debate/DebateResult.tsx");
    assert.equal(watchHint("2026-11-11", [{ state: "live", day: "2026-11-11", reading: "11:05 +5%" }, { state: "manual", why: "x" }], false), "11-11 还没收盘：下面是盘中读数，收盘后才说到没到");
    assert.equal(watchHint("2026-11-11", null, true), "正在拿 11-11 的公开读数核对…");
    assert.equal(watchHint("2026-11-11", [{ state: "missing", day: "2026-11-11", why: "收盘读数还没取到，稍后再看" }, { state: "manual", why: "x" }], false), "11-11 的读数还没取齐，取到后这里会逐条标出到没到");
    assert.equal(watchHint("2026-11-11", [{ state: "missing", day: "2026-11-11", why: "这一天的换手率没取到" }, { state: "unmet", day: "2026-11-11", reading: "+5%" }], false), "程序已按 11-11 的公开读数逐条核对，只说条件到没到");
    assert.equal(watchHint(null, null, true), "正在拿读数核对…");
    assert.equal(watchHint(null, null, false), "每条都写了看哪个读数、到什么数算数");
    // 数据日就是最新一根日线：等下一个交易日
    client.setQueryData(dailyQuery("600410").queryKey, { symbol: "600410", bars: BARS.slice(0, 5), source: "腾讯", gaps: [], fetched_at: new Date().toISOString() });
    const waiting = page();
    assert.match(waiting, /接下来盯什么\s*下一个交易日收盘后回到这一页，程序会逐条标出到没到/);
    assert.doesNotMatch(waiting, /等下一个交易日|到了，支持/);
    client.clear();
  });
});
