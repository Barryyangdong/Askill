import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { ServiceError, type ServiceContext } from "../src/service.ts";
import type { MarketQuote } from "../src/finance/shortline/market_scan.ts";
import {
  PROJECT_MIN_PROGRESS, ROLE_EARLY, ROLE_TOP, breadthBins, progressAt, rankLists, resetWatchBoard, settleWatchBoard, shortlineWatchBoard,
  shortlineWatchBoardAct, speedBase, themeColumns, vanePicks, vaneThemes, volumeRead, type LadderLevelIn, type LadderStockIn, type MinutePoint,
} from "../src/finance/shortline/watch_board.ts";
import type { WQuote } from "../src/finance/shortline/watch.ts";
import { listViews } from "../src/views.ts";

const DAY = "2026-10-12";   // 周一
const PREV = "2026-10-09";
const sh = (hms: string, day = DAY) => new Date(`${day}T${hms.length === 5 ? `${hms}:00` : hms}+08:00`);
const signal = new AbortController().signal;
const tmpCtx = (): ServiceContext => ({ repoRoot: process.cwd(), dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "vra-board-")), python: "python3", node: process.execPath });
const clean = (ctx: ServiceContext) => { fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); resetWatchBoard(); };

// ---------------------------------------------------------------- 涨跌分布与量能

const BUCKETS = Array.from({ length: 23 }, (_, i) => ({ key: 11 - i, count: (i + 1) * 10 }));   // 11→10, 10→20, … -11→230

test("涨跌分布：东财 23 档并成 11 档，上涨 / 平 / 下跌按分布自己加总；档位不全不出分布", () => {
  const d = breadthBins(BUCKETS)!;
  assert.deepEqual(d.bins.map((b) => [b.label, b.count]), [
    ["涨停", 10], ["7%以上", 20 + 30 + 40], ["5~7%", 50 + 60], ["2~5%", 70 + 80 + 90], ["0~2%", 100 + 110], ["平", 120],
    ["-2~0%", 130 + 140], ["-5~-2%", 150 + 160 + 170], ["-7~-5%", 180 + 190], ["-7%以下", 200 + 210 + 220], ["跌停", 230],
  ]);
  assert.deepEqual([d.up, d.flat, d.down, d.total], [660, 120, 1980, 2760]);
  assert.deepEqual(d.bins.filter((b) => b.limit).map((b) => b.key), ["limit_up", "limit_down"]);
  assert.equal(breadthBins(BUCKETS.filter((b) => b.key !== -3)), null, "少一档就不画，不把缺的当 0");
  assert.equal(breadthBins([]), null);
});

/** 240 根 + 15:00 一根：上午每分钟 3，下午每分钟 1，15:00 收盘竞价 0 → 全天 121*3 + 120 = 483 */
const MINUTES: MinutePoint[] = [
  ...Array.from({ length: 121 }, (_, i) => ({ time: `${String(Math.floor((570 + i) / 60)).padStart(2, "0")}:${String((570 + i) % 60).padStart(2, "0")}`, amount: 3 })),
  ...Array.from({ length: 121 }, (_, i) => ({ time: `${String(Math.floor((780 + i) / 60)).padStart(2, "0")}:${String((780 + i) % 60).padStart(2, "0")}`, amount: i === 0 ? 0 : 1 })),
];

test("昨日成交进度：没走完的那一分钟按秒折算，午休按 11:30，收盘后是 1，开盘前和分时不全不给", () => {
  const total = 121 * 3 + 120;
  assert.equal(progressAt(MINUTES, "09:29:59"), null);
  assert.deepEqual(progressAt(MINUTES, "09:30:00"), { ratio: 3 / total, clock: "09:30" });
  assert.deepEqual(progressAt(MINUTES, "10:00:30"), { ratio: (31 * 3 + 1.5) / total, clock: "10:00" });
  assert.deepEqual(progressAt(MINUTES, "12:10:00"), { ratio: 363 / total, clock: "11:30" });
  assert.deepEqual(progressAt(MINUTES, "13:30:00"), { ratio: (363 + 30) / total, clock: "13:30" });
  assert.deepEqual(progressAt(MINUTES, "15:20:00"), { ratio: 1, clock: "15:00" });
  assert.equal(progressAt(MINUTES.slice(0, 200), "10:00:00"), null, "分时不全不拿来推算");
  assert.equal(progressAt(MINUTES.map((p) => ({ ...p, amount: 0 })), "10:00:00"), null);
});

test("量能：盘中按昨日同刻进度推算全天；进度太小、昨日数缺、已收盘各有各的说法，不硬算", () => {
  const base = { amount: 4000e8, bj: 50e8, prevDate: PREV, prevFull: 16000e8, progressReason: null };
  const mid = volumeRead({ ...base, progress: { ratio: 0.2, clock: "10:00" }, closed: false });
  assert.deepEqual([mid.projected_yuan, mid.prev_same_time_yuan, mid.change_pct, mid.progress, mid.progress_clock, mid.reason], [20000e8, 3200e8, 25, 0.2, "10:00", null]);
  const early = volumeRead({ ...base, progress: { ratio: PROJECT_MIN_PROGRESS - 0.01, clock: "09:33" }, closed: false });
  assert.equal(early.projected_yuan, null);
  assert.equal(early.change_pct, null);
  assert.match(early.reason!, /昨日这时只成交了全天的 4\.0%.*先不推算/);
  assert.equal(early.prev_same_time_yuan, 640e8, "昨日同刻照给");
  const noPrev = volumeRead({ ...base, prevFull: null, progress: { ratio: 0.5, clock: "11:30" }, closed: false });
  assert.deepEqual([noPrev.projected_yuan, noPrev.change_pct, noPrev.prev_same_time_yuan], [8000e8, null, null]);
  assert.match(noPrev.reason!, /昨日全天成交额没取到/);
  const noMinutes = volumeRead({ ...base, progress: null, progressReason: "昨日分时正在取", closed: false });
  assert.deepEqual([noMinutes.projected_yuan, noMinutes.reason], [null, "昨日分时正在取"]);
  const closed = volumeRead({ ...base, amount: 17600e8, progress: null, closed: true });
  assert.deepEqual([closed.projected_yuan, closed.change_pct, closed.prev_same_time_yuan], [null, 10, null]);
  assert.match(closed.reason!, /已收盘/);
  assert.match(volumeRead({ ...base, amount: null, progress: null, closed: false }).reason!, /两市成交额没取到/);
});

// ---------------------------------------------------------------- 题材涨停

const stock = (code: string, boards: number, first: string | null, tags: string[], name = `票${code}`): LadderStockIn => ({ code, name, board: "10cm", boards, label: `${boards}板`, first_seal: first, broken_times: 0, tags });
const LEVELS: LadderLevelIn[] = [
  { boards: 3, stocks: [stock("600003", 3, "093500", ["算力", "机器人"])], fell: [{ code: "600090", outcome: "跌停" }, { code: "600091", outcome: "炸板" }] },
  { boards: 2, stocks: [stock("000002", 2, "092500", ["算力"])], fell: [{ code: "600092", outcome: "跌停" }] },
  { boards: 1, stocks: [stock("300001", 1, "100000", ["算力"]), stock("600004", 1, "094000", ["机器人"]), stock("600005", 1, null, ["固态电池"])] },
];

test("题材涨停：一只票多个原因各算一次；栏按涨停家数排，栏内按首封时间排；跌停只数用昨日原因归组，昨日原因缺时不给", () => {
  const prevTags = new Map([["600090", ["算力"]], ["600091", ["算力"]], ["600092", ["机器人", "没人涨停的题材"]]]);
  const cols = themeColumns(LEVELS, prevTags, new Map([["000002", 10.02]]));
  assert.deepEqual(cols.map((c) => [c.tag, c.limit_up, c.limit_down, c.highest]), [["算力", 3, 1, 3], ["机器人", 2, 1, 3], ["固态电池", 1, 0, 1]]);
  assert.deepEqual(cols[0]!.stocks.map((s) => [s.code, s.first_seal, s.pct]), [["000002", "092500", 10.02], ["600003", "093500", null], ["300001", "100000", null]]);
  assert.deepEqual(cols[2]!.stocks.map((s) => s.first_seal), [null]);
  assert.deepEqual(themeColumns(LEVELS, null, new Map()).map((c) => c.limit_down), [null, null, null], "昨日原因没取到：跌停只数是不知道，不是 0");
  assert.deepEqual(themeColumns(LEVELS, prevTags, new Map(), 2).map((c) => c.tag), ["算力", "机器人"]);
});

// ---------------------------------------------------------------- 综合排名

const mq = (symbol: string, pct: number | null, price: number | null, amountWan: number | null, time = "20261012100000"): MarketQuote =>
  ({ symbol, name: `股${symbol.slice(2)}`, price, pct, open: null, last_close: null, high: null, low: null, amount: amountWan, limit_up: null, quote_time: time });

test("综合排名：只算当天有价的票；分板块按号段；成交额万元换成元；没有涨速基准就不出涨速榜", () => {
  const quotes = [
    mq("sh600001", 5, 10, 100), mq("sz000002", -3, 10, 900), mq("sz300003", 12, 11, 50), mq("sh688004", -8, 9, null), mq("bj920005", 20, 12, 10),
    mq("sh600006", 9, 10, 5, "20261009150000"), mq("sh600007", null, 10, 5), mq("sh600008", 4, null, 5), mq("sh900901", 1, 1, 1),
  ];
  const r = rankLists(quotes, DAY, null, 3);
  assert.equal(r.sample, 6, "昨天的报价、缺价、缺涨跌幅的不算；B 股算进全部");
  assert.deepEqual(r.counts, { all: 6, main: 2, chinext: 1, star: 1, bse: 1 });
  assert.deepEqual(r.boards.all.gainers.map((x) => x.code), ["920005", "300003", "600001"]);
  assert.deepEqual(r.boards.all.losers.map((x) => x.code), ["688004", "000002", "900901"]);
  assert.deepEqual(r.boards.all.amount.map((x) => [x.code, x.amount_yuan]), [["000002", 900e4], ["600001", 100e4], ["300003", 50e4]]);
  assert.deepEqual(r.boards.main.gainers.map((x) => x.code), ["600001", "000002"]);
  assert.deepEqual(r.boards.star.amount, [], "成交额缺的不进成交额榜");
  assert.equal(r.boards.all.speed, null);
  const withBase = rankLists(quotes, DAY, new Map([["sh600001", 9.8], ["sz000002", 10.5], ["bj920005", 0]]), 3);
  assert.deepEqual(withBase.boards.all.speed!.map((x) => [x.code, x.speed_pct]), [["600001", 2.04], ["000002", -4.76]], "基准缺或为 0 的不进涨速榜");
});

test("涨速基准：挑离 3 分钟前最近的一轮，间隔不在 150–330 秒内的不用", () => {
  const f = (ago: number) => ({ t: 1_000_000 - ago * 1000, prices: new Map<string, number>() });
  assert.equal(speedBase([f(30), f(60), f(120)], 1_000_000), null);
  assert.equal(speedBase([f(400)], 1_000_000), null);
  assert.equal(speedBase([f(30), f(150), f(210), f(300)], 1_000_000)!.t, 1_000_000 - 150_000);
  assert.equal(speedBase([f(170), f(185), f(300)], 1_000_000)!.t, 1_000_000 - 185_000);
});

// ---------------------------------------------------------------- 昨日风向标

test("昨日风向标：每个题材挑昨日最高板（至少 2 板）和首封最早的；角色只写事实；平均按全部成员里取到的算", () => {
  const picks = vanePicks(LEVELS, 2);
  assert.deepEqual(picks.map((p) => [p.tag, p.limit_up]), [["算力", 3], ["机器人", 2]]);
  assert.deepEqual(picks[0]!.picks.map((x) => [x.stock.code, x.roles]), [["600003", [ROLE_TOP, ROLE_EARLY]], ["000002", [ROLE_EARLY]]]);
  const allFirst = vanePicks([{ boards: 1, stocks: [stock("600010", 1, "093000", ["甲"]), stock("600011", 1, "092600", ["甲"]), stock("600012", 1, null, ["甲"])] }]);
  assert.deepEqual(allFirst[0]!.picks.map((x) => [x.stock.code, x.roles]), [["600011", [ROLE_EARLY]], ["600010", [ROLE_EARLY]]], "全是首板时不标最高板；没有首封时间的不算最早");
  for (const p of picks) for (const x of p.picks) for (const role of x.roles) assert.doesNotMatch(role, /龙/);

  const q = (price: number, pct: number, time = "20261012100000"): WQuote => ({ name: "", price, pct, amount_yuan: null, limit_up: null, limit_down: null, quote_time: time });
  const quotes = new Map([["600003", q(13.2, 10)], ["000002", q(9, -4)], ["300001", q(5, 3, "20261009150000")]]);
  const bars = new Map([
    ["600003", [{ date: "2026-10-07", close: 10 }, { date: "2026-10-08", close: 11 }, { date: PREV, close: 12 }, { date: DAY, close: 13.2 }]],
    ["000002", [{ date: "2026-10-07", close: 10 }, { date: "2026-10-08", close: 11 }]],
  ]);
  const themes = vaneThemes(picks, quotes, bars, PREV, DAY);
  assert.deepEqual([themes[0]!.avg_pct, themes[0]!.priced], [3, 2], "昨天的报价不算此刻；(10 − 4) ÷ 2");
  assert.deepEqual(themes[0]!.stocks.map((s) => [s.code, s.prev_pct, s.d3_pct, s.pct]), [
    ["600003", 9.09, 32, 10],       // 12/11−1；13.2/10−1（今天那根不算进基准）
    ["000002", null, null, -4],     // 日线没更新到昨天：两项都不给
  ]);
  assert.deepEqual([themes[1]!.avg_pct, themes[1]!.priced], [10, 1]);
});

// ---------------------------------------------------------------- 视图

const calEnv = (isToday = true) => ({
  status: "ok",
  evidence: Object.entries({ last_trading_day: isToday ? DAY : PREV, previous_trading_day: isToday ? PREV : "2026-10-08", is_today_trading_day: isToday, session_phase: "continuous" })
    .map(([field, value]) => ({ field, value, period: DAY })),
});
const breadthEnv = (date = DAY) => ({
  status: "partial", extra: { date },
  evidence: [
    ...BUCKETS.map((b) => ({ record_key: `dist|${b.key}`, field: "market_dist_count", value: b.count, period: date })),
    { record_key: "exchange|SH", field: "market_turnover_amount", value: 1800e8, period: date },
    { record_key: "exchange|SZ", field: "market_turnover_amount", value: 2200e8, period: date },
    { record_key: "exchange|BJ", field: "market_turnover_amount", value: 50e8, period: date },
  ],
});
const trendEnv = { status: "ok", evidence: [
  { record_key: `amount|${PREV}`, field: "market_amount_total", value: 16000e8, period: PREV },
  { record_key: `amount|${DAY}`, field: "market_amount_total", value: 4000e8, period: DAY },
] };
const minutesEnv = { status: "ok", extra: { date: PREV, complete: true }, evidence: MINUTES.map((p) => ({ record_key: `minute|${p.time}`, field: "index_minute_amount", value: p.amount, period: PREV })) };
const ladderEnv = (date: string, levels: LadderLevelIn[], settled: boolean, prev = PREV) => ({ status: settled ? "ok" : "partial", evidence: [], extra: { result: {
  date, prev_date: date === PREV ? "2026-10-08" : prev, settled,
  ladder: { available: true, levels, total_limit_up: levels.reduce((n, lv) => n + lv.stocks.length, 0), reason_available: true, reason_covered: 5, reason_note: "来源：测试" },
} } });
const PREV_LEVELS: LadderLevelIn[] = [
  { boards: 2, stocks: [stock("600090", 2, "093000", ["算力"]), stock("600092", 2, "094000", ["机器人"])] },
  { boards: 1, stocks: [stock("600091", 1, "092500", ["算力"])] },
];
const quoteEnv = (codes: string[], time = "20261012100000") => ({ status: "ok", evidence: codes.flatMap((c, i) => Object.entries({
  price: 10 + i, change_pct: i - 1, limit_up_price: 20, quote_time: time, security_name: `股${c}`, turnover_amount: 100,
}).map(([field, value]) => ({ record_key: c, field, value, period: DAY }))) });

function world(over: Record<string, unknown> = {}) {
  const calls: { endpoint: string; args?: Record<string, unknown>; consistency?: unknown; symbol?: string }[] = [];
  const fetch = async (_ctx: ServiceContext, req: { endpoint: string; args?: Record<string, unknown>; consistency?: unknown; symbol?: string }) => {
    calls.push({ endpoint: req.endpoint, args: req.args, consistency: req.consistency, symbol: req.symbol });
    if (req.endpoint in over) {
      const v = over[req.endpoint];
      if (v instanceof Error) throw v;
      return { envelope: (typeof v === "function" ? (v as (r: typeof req) => unknown)(req) : v) as Record<string, unknown> };
    }
    if (req.endpoint === "fetch_trade_calendar") return { envelope: calEnv() };
    if (req.endpoint === "em_market_breadth") return { envelope: breadthEnv() };
    if (req.endpoint === "em_market_trend") return { envelope: trendEnv };
    if (req.endpoint === "cn_review_index_minutes") return { envelope: minutesEnv };
    if (req.endpoint === "cn_shortline_board_ladder") return { envelope: req.args!.date === DAY ? ladderEnv(DAY, LEVELS, false) : ladderEnv(String(req.args!.date), PREV_LEVELS, true) };
    if (req.endpoint === "tx_quotes_batch") return { envelope: quoteEnv(req.args!.codes as string[]) };
    if (req.endpoint === "tx_kline") return { envelope: { status: "ok", evidence: [], extra: { bars: [{ date: "2026-10-07", close: 10 }, { date: "2026-10-08", close: 10 }, { date: PREV, close: 11 }] } } };
    throw new Error(`没准备的端点 ${req.endpoint}`);
  };
  const scan = { quotes: [] as MarketQuote[], day: DAY, completed_at: null as string | null, expected: 5000 as number | null };
  let ticks = 0;
  const deps = (clock: Date) => ({
    fetch: fetch as never, clock: () => clock, scan: () => scan, tick: () => { ticks++; },
    bars: (_c: ServiceContext, r: { envelope: unknown }) => ((r.envelope as { extra?: { bars?: { date: string; close: number }[] } }).extra?.bars ?? []),
  });
  return { calls, deps, scan, ticks: () => ticks, count: (ep: string) => calls.filter((c) => c.endpoint === ep).length };
}
const wholeMarket = (time: string, bump = 0): MarketQuote[] => Array.from({ length: 1200 }, (_, i) => mq(`sh60${String(i).padStart(4, "0")}`, (i % 21) - 10, 10 + bump + i / 1000, 100 + i, time));

test("视图已注册；动作只认 poll", async () => {
  assert.ok(listViews().some((v) => v.id === "shortline_watch_board" && v.label === "盯盘 · 盘中面板"));
  const ctx = tmpCtx();
  try {
    await assert.rejects(shortlineWatchBoardAct(ctx, { action: "refresh" }, signal), (e: unknown) => e instanceof ServiceError && e.code === "bad_request");
  } finally { clean(ctx); }
});

test("盘中：第一拍不等取数（各块写「正在取」、2 秒后再问），回来以后四块都有读数", async () => {
  const ctx = tmpCtx();
  const w = world();
  try {
    const at = sh("10:00:30");
    w.scan.quotes = wholeMarket("20261012100020");
    w.scan.completed_at = at.toISOString();
    const first = await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, w.deps(at));
    assert.deepEqual([first.updating, first.poll_ms, first.session, first.quote_day], [true, 2000, true, DAY]);
    assert.deepEqual([first.breadth.data, first.breadth.reason, first.themes.reason, first.vane.reason], [null, "正在取", "正在取", "正在取"]);
    assert.ok(first.ranks.data, "排名直接读扫描结果，不用等");
    await settleWatchBoard(ctx);
    const v = await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, w.deps(at));
    assert.deepEqual([v.updating, v.poll_ms], [false, 15_000]);

    const b = v.breadth.data!;
    assert.deepEqual([b.date, b.dist!.up, b.dist!.flat, b.dist!.down], [DAY, 660, 120, 1980]);
    const ratio = (31 * 3 + 1.5) / 483;
    assert.deepEqual([b.volume.amount_yuan, b.volume.bj_amount_yuan, b.volume.prev_date, b.volume.prev_full_yuan, b.volume.closed], [4000e8, 50e8, PREV, 16000e8, false]);
    assert.equal(b.volume.projected_yuan, Math.round(4000e8 / ratio));
    assert.equal(b.volume.change_pct, Number(((4000e8 / ratio / 16000e8 - 1) * 100).toFixed(1)));
    assert.equal(b.volume.progress_clock, "10:00");

    const t = v.themes.data!;
    assert.deepEqual([t.date, t.settled, t.total_limit_up, t.reason_note], [DAY, false, 5, "来源：测试"]);
    assert.deepEqual(t.themes.map((c) => [c.tag, c.limit_up, c.limit_down]), [["算力", 3, 1], ["机器人", 2, 1], ["固态电池", 1, 0]]);

    const r = v.ranks.data!;
    assert.deepEqual([r.date, r.sample, r.boards.all.gainers.length, r.boards.all.speed, r.speed_window_sec], [DAY, 1200, 20, null, null]);
    assert.match(r.speed_reason!, /只攒了 0 秒/);

    const vane = v.vane.data!;
    assert.deepEqual([vane.sample_date, vane.quote_date], [PREV, DAY]);
    assert.deepEqual(vane.themes.map((x) => [x.tag, x.limit_up, x.priced]), [["算力", 2, 2], ["机器人", 1, 1]]);
    assert.deepEqual(vane.themes[0]!.stocks.map((s) => [s.code, s.roles, s.prev_pct]), [["600090", [ROLE_TOP, ROLE_EARLY], 10], ["600091", [ROLE_EARLY], 10]]);

    // 今天的涨跌分布、涨停池每次真取；昨日的天梯、成交额、分时一天只取一次
    assert.deepEqual(w.calls.find((c) => c.endpoint === "em_market_breadth")!.consistency, { mode: "fresh" });
    assert.deepEqual([w.count("em_market_breadth"), w.count("em_market_trend"), w.count("cn_review_index_minutes")], [1, 1, 1]);
    assert.deepEqual(w.calls.filter((c) => c.endpoint === "cn_shortline_board_ladder").map((c) => c.args!.date).sort(), [PREV, DAY]);
    assert.equal(w.count("tx_kline"), 3, "只给列出来的三只取日线");
  } finally { clean(ctx); }
});

test("各块按自己的间隔取：15 秒后只重取风向标的报价，20 秒到题材，30 秒到分布；昨日数据不重取", async () => {
  const ctx = tmpCtx();
  const w = world();
  try {
    const step = async (hms: string) => { const v = await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, w.deps(sh(hms))); await settleWatchBoard(ctx); return v; };
    await step("10:00:00");
    const counts = () => [w.count("em_market_breadth"), w.calls.filter((c) => c.endpoint === "cn_shortline_board_ladder" && c.args!.date === DAY).length, w.count("tx_quotes_batch")];
    assert.deepEqual(counts(), [1, 1, 1]);
    await step("10:00:10");
    assert.deepEqual(counts(), [1, 1, 1]);
    await step("10:00:16");
    assert.deepEqual(counts(), [1, 1, 2]);
    await step("10:00:22");
    assert.deepEqual(counts(), [1, 2, 2]);
    await step("10:00:31");
    assert.deepEqual(counts(), [2, 2, 3]);
    assert.deepEqual([w.count("em_market_trend"), w.count("cn_review_index_minutes"), w.count("tx_kline"),
      w.calls.filter((c) => c.endpoint === "cn_shortline_board_ladder" && c.args!.date === PREV).length], [1, 1, 3, 1]);
    // 午休 5 分钟一次
    await step("11:40:00");
    await step("11:42:00");
    assert.deepEqual(counts(), [3, 3, 4]);
  } finally { clean(ctx); }
});

test("取不到：旧数据留着并标原因；从没取到过就只写原因，不出 0", async () => {
  const ctx = tmpCtx();
  let broken = false;
  const w = world({ em_market_breadth: () => { if (broken) throw new Error("RuntimeError: 东财涨跌分布超时"); return breadthEnv(); }, cn_shortline_board_ladder: { status: "failed", errors: [{ source: "eastmoney", error: "connection reset" }] } });
  try {
    const step = async (hms: string) => { await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, w.deps(sh(hms))); await settleWatchBoard(ctx); return shortlineWatchBoard(ctx, false, signal, w.deps(sh(hms))); };
    const a = await step("10:00:00");
    assert.ok(a.breadth.data && !a.breadth.stale);
    assert.deepEqual([a.themes.data, a.themes.stale], [null, false]);
    assert.match(a.themes.reason!, /这次没取到：eastmoney 连不上/);
    assert.match(a.vane.reason!, /这次没取到/);
    broken = true;
    const b = await step("10:00:40");
    assert.ok(b.breadth.data, "上一次的分布留着");
    assert.deepEqual([b.breadth.stale, b.breadth.reason], [true, "这次没取到：东财涨跌分布超时"]);
  } finally { clean(ctx); }
});

test("时段：开盘前不取今天的池子并写明几点有；已收盘不推算量能；休市看上一个交易日", async () => {
  const ctx = tmpCtx();
  const w = world();
  try {
    const pre = await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, w.deps(sh("09:00")));
    await settleWatchBoard(ctx);
    assert.match(pre.breadth.reason!, /09:15 集合竞价开始后/);
    assert.match(pre.themes.reason!, /09:25 集合竞价撮合后/);
    assert.match(pre.ranks.reason!, /09:15.*报价.*排名/);
    assert.equal(pre.ranks.data, null);
    assert.deepEqual([w.count("em_market_breadth"), w.calls.filter((c) => c.endpoint === "cn_shortline_board_ladder" && c.args!.date === DAY).length], [0, 0]);
    assert.equal(pre.poll_ms, 2000, "风向标（昨日名单 + 报价）开盘前就取");
    const auction = await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, w.deps(sh("09:20")));
    assert.match(auction.themes.reason!, /09:25/);
    assert.equal(auction.session, true);

    await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, w.deps(sh("15:30")));
    await settleWatchBoard(ctx);
    const closed = await shortlineWatchBoard(ctx, false, signal, w.deps(sh("15:30")));
    assert.deepEqual([closed.session, closed.poll_ms, closed.breadth.data!.volume.closed, closed.breadth.data!.volume.projected_yuan, closed.breadth.data!.volume.change_pct], [false, 120_000, true, null, -75]);
    assert.match(closed.ranks.data ? "" : closed.ranks.reason!, /全市场扫描还没有 2026-10-12 的报价/);
  } finally { clean(ctx); }

  const rest = tmpCtx();
  const w2 = world({ fetch_trade_calendar: calEnv(false), em_market_breadth: breadthEnv(PREV), cn_shortline_board_ladder: (r: { args: { date: string } }) => ladderEnv(r.args.date, PREV_LEVELS, true, "2026-10-08") });
  try {
    const at = sh("10:00", "2026-10-11");   // 周日
    const cal = { ...calEnv(false), evidence: calEnv(false).evidence.map((e) => ({ ...e, period: "2026-10-11" })) };
    const deps = { ...w2.deps(at), fetch: (async (c: ServiceContext, r: { endpoint: string }) => r.endpoint === "fetch_trade_calendar" ? { envelope: cal } : (w2.deps(at).fetch as (c: ServiceContext, r: unknown) => Promise<unknown>)(c, r)) as never };
    await shortlineWatchBoardAct(rest, { action: "poll" }, signal, deps);
    await settleWatchBoard(rest);
    await shortlineWatchBoardAct(rest, { action: "poll" }, signal, deps);
    await settleWatchBoard(rest);
    const v = await shortlineWatchBoard(rest, false, signal, deps);
    assert.deepEqual([v.trading_day, v.quote_day, v.session, v.breadth.data!.date, v.themes.data!.date, v.breadth.data!.volume.closed], [false, PREV, false, PREV, PREV, true]);
    assert.deepEqual([v.vane.data?.sample_date, v.vane.data?.quote_date], ["2026-10-08", PREV], "休市：风向标的昨日是上一个交易日的前一天");
    assert.equal(w2.count("cn_review_index_minutes"), 0, "收完盘的日子不需要昨日分时");
  } finally { clean(rest); }
});

test("综合排名：页面带动扫描（别的进程在扫就不带）；涨速攒够 3 分钟才出；只读请求不带动任何取数", async () => {
  const ctx = tmpCtx();
  const w = world();
  try {
    const idle = await shortlineWatchBoard(ctx, false, signal, w.deps(sh("10:00:00")));
    assert.deepEqual([w.calls.length, w.ticks()], [0, 0], "GET 只读手上的");
    assert.equal(idle.ranks.data, null);

    const poll = async (hms: string, bump: number) => {
      const at = sh(hms);
      w.scan.quotes = wholeMarket(`20261012${hms.replaceAll(":", "")}`, bump);
      w.scan.completed_at = at.toISOString();
      return shortlineWatchBoardAct(ctx, { action: "poll" }, signal, w.deps(at));
    };
    const a = await poll("10:00:00", 0);
    assert.equal(a.ranks.data!.boards.all.speed, null);
    await poll("10:01:00", 0.1);
    const c = await poll("10:03:00", 0.5);
    assert.equal(c.ranks.data!.speed_window_sec, 180);
    const top = c.ranks.data!.boards.all.speed![0]!;
    assert.equal(top.speed_pct, Number(((10.5 / 10 - 1) * 100).toFixed(2)), "和 3 分钟前那一轮比");
    assert.equal(c.ranks.data!.speed_reason, null);
    // 扫描停了两分钟以上：标出来
    const late = await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, w.deps(sh("10:06:00")));
    assert.deepEqual([late.ranks.stale, late.ranks.reason], [true, "全市场扫描已经 3 分钟没更新"]);
    assert.ok(w.ticks() >= 1, "扫描过了 30 秒就由页面带动再扫");
    // 收盘后涨速不算
    const closed = await poll("15:10:00", 0.5);
    assert.deepEqual([closed.ranks.data!.boards.all.speed, closed.ranks.data!.speed_reason], [null, "涨速只在连续竞价时段算"]);
  } finally { clean(ctx); }
});
