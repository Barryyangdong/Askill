import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { ServiceError, type ServiceContext } from "../src/service.ts";
import type { MarketQuote } from "../src/finance/shortline/market_scan.ts";
import { linesOf, rankedLines } from "../src/finance/shortline/theme_line_day.ts";
import { boardLadders, boardLines, wantSettledLadder,
  PROJECT_MIN_PROGRESS, ROLE_EARLY, ROLE_TOP, breadthBins, progressAt, rankLists, resetWatchBoard, scanBins, settleWatchBoard, shortlineWatchBoard,
  shortlineWatchBoardAct, speedBase, themeColumns, themeLists, vanePicks, vaneThemes, volumeRead, type LadderDay, type LadderLevelIn, type LadderStockIn, type MinutePoint,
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
  assert.equal("prev_pending" in noPrev, false);
  const coming = volumeRead({ ...base, prevDate: null, prevFull: null, prevPending: true, progress: { ratio: 0.5, clock: "11:30" }, closed: false });
  assert.deepEqual([coming.prev_pending, coming.projected_yuan], [true, 8000e8]);
  assert.match(coming.reason!, /正在取/, "头一次还在取，不说成没取到");
  const noMinutes = volumeRead({ ...base, progress: null, progressReason: "昨日分时正在取", closed: false });
  assert.deepEqual([noMinutes.projected_yuan, noMinutes.reason], [null, "昨日分时正在取"]);
  const closed = volumeRead({ ...base, amount: 17600e8, progress: null, closed: true });
  assert.deepEqual([closed.projected_yuan, closed.change_pct, closed.prev_same_time_yuan], [null, 10, null]);
  assert.match(closed.reason!, /已收盘/);
  assert.match(volumeRead({ ...base, amount: null, progress: null, closed: false }).reason!, /两市成交额没取到/);
});

// ---------------------------------------------------------------- 题材涨停

const stock = (code: string, boards: number, first: string | null, tags: string[], name = `票${code}`): LadderStockIn => ({ code, name, board: "10cm", boards, label: `${boards}板`, first_seal: first, broken_times: 0, tags });
const dayOf = (levels: LadderLevelIn[], date = DAY, prev_date: string | null = PREV): LadderDay => {
  const total = levels.reduce((n, lv) => n + lv.stocks.length, 0);
  return { date, prev_date, settled: true, levels, total, covered: total, note: "", reasonOk: true };
};
const own = (levels: LadderLevelIn[]) => boardLines([dayOf(levels)]);
const LEVELS: LadderLevelIn[] = [
  { boards: 3, stocks: [stock("600003", 3, "093500", ["算力", "机器人"])], fell: [{ code: "600090", outcome: "跌停" }, { code: "600091", outcome: "炸板" }] },
  { boards: 2, stocks: [stock("000002", 2, "092500", ["算力"])], fell: [{ code: "600092", outcome: "跌停" }] },
  { boards: 1, stocks: [stock("300001", 1, "100000", ["算力"]), stock("600004", 1, "094000", ["机器人"]), stock("600005", 1, null, ["固态电池"])] },
];

test("题材涨停：一只票多个原因各算一次；栏按涨停家数排，栏内按首封时间排；跌停只数用昨日原因归组，昨日原因缺时不给", () => {
  const prevTags = new Map([["600090", ["算力"]], ["600091", ["算力"]], ["600092", ["机器人", "没人涨停的题材"]]]);
  const cols = themeColumns(LEVELS, own(LEVELS), prevTags, new Map([["000002", 10.02]]));
  assert.deepEqual(cols.map((c) => [c.tag, c.limit_up, c.limit_down, c.highest]), [["算力", 3, 1, 3], ["机器人", 2, 1, 3], ["固态电池", 1, 0, 1]]);
  assert.equal(cols.some((c) => "parts" in c), false, "只有一种写法的不带");
  assert.deepEqual(cols[0]!.stocks.map((s) => [s.code, s.first_seal, s.pct]), [["000002", "092500", 10.02], ["600003", "093500", null], ["300001", "100000", null]]);
  assert.deepEqual(cols[2]!.stocks.map((s) => s.first_seal), [null]);
  assert.deepEqual(themeColumns(LEVELS, own(LEVELS), null, new Map()).map((c) => c.limit_down), [null, null, null], "昨日原因没取到：跌停只数是不知道，不是 0");
  assert.deepEqual(themeColumns(LEVELS, own(LEVELS), prevTags, new Map(), 2).map((c) => c.tag), ["算力", "机器人"]);
});

// 2026-12-28 收盘的真实名单（只留用得上的）：收盘简报写机器人 7 家，盯盘原来按单个涨停原因分栏，写 4 家；光纤 5 家被拆成五个 1 家，看不出来
const REAL: LadderLevelIn[] = [
  { boards: 3, stocks: [stock("002439", 3, "093100", ["网络安全", "AI安全"], "天融信")], fell: [{ code: "600080", outcome: "跌停" }, { code: "600081", outcome: "跌停" }] },
  { boards: 2, stocks: [stock("000837", 2, "092500", ["机器人概念", "数控机床"], "秦川机床")] },
  { boards: 1, stocks: [
    stock("605566", 1, "093200", ["机器人皮肤", "染料"], "福莱蒽特"), stock("002520", 1, "093500", ["人形机器人"], "日发精机"), stock("002645", 1, "094500", ["机器人", "稀土回收"], "华宏科技"),
    stock("301053", 1, "100200", ["机器人"], "远信工业"), stock("603169", 1, "103000", ["机器人", "核电"], "兰石重装"), stock("003036", 1, "133000", ["机器人", "电子布织机"], "泰坦股份"),
    stock("000890", 1, "093300", ["光纤概念"], "法尔胜"), stock("002522", 1, "093400", ["参股光纤"], "浙江众成"), stock("002491", 1, "094000", ["光纤", "网络安全"], "通鼎互联"),
    stock("600105", 1, "095000", ["光纤光缆", "股权转让"], "永鼎股份"), stock("688143", 1, "101000", ["特种光纤"], "长进光子"),
    stock("000908", 1, "093000", ["股份回购"], "石药景峰"), stock("603976", 1, "093001", ["股份回购"], "正川股份"), stock("301190", 1, "093002", ["股份回购"], "善水科技"), stock("002102", 1, null, [], "没写原因的"),
  ] },
];

test("题材涨停按题材线分栏：一条线的几种写法并成一栏、一只票只算一次；收购、回购这类公司自己的事排在题材后面；和题材页、资讯是同一份只数", () => {
  const lines = own(REAL);
  const got = themeLists(REAL, lines, new Map([["600080", ["人形机器人", "机器人"]], ["600081", ["猪肉"]]]), new Map());
  const cols = got.themes.filter((c) => c.limit_up >= 2);
  assert.deepEqual(cols.map((c) => [c.tag, c.limit_up, c.limit_down, c.highest]), [["机器人", 7, 1, 2], ["光纤", 5, 0, 1], ["网络安全", 2, 0, 3], ["股份回购", 3, 0, 1]]);
  assert.deepEqual([cols[0]!.parts![0], new Set(cols[0]!.parts!.slice(1).map((p) => `${p.tag} ${p.count}`))], [{ tag: "机器人", count: 4 }, new Set(["机器人概念 1", "机器人皮肤 1", "人形机器人 1"])], "写得出 7 只是哪几种写法加起来的");
  assert.deepEqual(cols[0]!.stocks.map((s) => s.name), ["秦川机床", "福莱蒽特", "日发精机", "华宏科技", "远信工业", "兰石重装", "泰坦股份"], "栏内按首封时间");
  assert.deepEqual(got.solo.map((s) => [s.name, s.reason]), [["没写原因的", ""]]);
  const ranked = linesOf([DAY], [{ available: true, reason_available: true, total_limit_up: 16, levels: REAL.map(({ boards, stocks }) => ({ boards, stocks })) }]);
  assert.ok(!("why" in ranked));
  const events = new Set(lines.filter((l) => l.event).map((l) => l.tag));
  assert.deepEqual(themeColumns(REAL, lines, null, new Map(), Infinity).filter((c) => !events.has(c.tag)).map((c) => [c.tag, c.limit_up]), rankedLines(ranked).map((r) => [r.tag, r.today]), "和题材页的排行逐条一样");
});

test("昨日风向标也按题材线挑：同一条线不占两行，一只票在一条线里只出现一次", () => {
  const picks = vanePicks(REAL, own(REAL), 3);
  assert.deepEqual(picks.map((p) => [p.tag, p.limit_up, p.picks.map((x) => x.stock.name)]), [
    ["机器人", 7, ["秦川机床", "福莱蒽特"]], ["光纤", 5, ["法尔胜", "浙江众成"]], ["网络安全", 2, ["天融信", "通鼎互联"]],
  ]);
  assert.deepEqual(picks[0]!.picks[0]!.roles, [ROLE_TOP, ROLE_EARLY]);
  const shown = vaneThemes(picks, new Map(), new Map(), PREV, DAY);
  assert.deepEqual([shown[0]!.parts!.map((p) => p.count), shown[2]!.parts], [[4, 1, 1, 1], undefined], "页面上写得出这 7 只是哪几种写法");
});

test("题材涨停：凑不成两只的涨停股也都在：各带自己的原因，板数高的在前；没写原因的也列；写明凑成两只以上的题材一共几个", () => {
  const lone = [{ boards: 4, stocks: [stock("002101", 4, "092500", ["低空经济", "创新基金"])] }, ...LEVELS, { boards: 1, stocks: [stock("600868", 1, "093002", [])] }];
  const got = themeLists(lone, own(lone), null, new Map([["002101", 10.01]]));
  assert.deepEqual([got.groups, got.solo.map((s) => [s.code, s.boards, s.reason, s.pct])], [2, [["002101", 4, "低空经济、创新基金", 10.01], ["600868", 1, "", null], ["600005", 1, "固态电池", null]]]);
  const seen = new Set([...got.themes.filter((c) => c.limit_up >= 2).flatMap((c) => c.stocks.map((s) => s.code)), ...got.solo.map((s) => s.code)]);
  assert.equal(seen.size, lone.flatMap((lv) => lv.stocks).length, "写着涨停几只，就列得到几只");
  // 题材多的日子：排在第 11 个以后的题材没有栏，它的票也不能丢
  const names = ["光模块", "固态电池", "创新药", "商业航天", "低空经济", "猪肉", "稀土", "煤炭", "白酒", "铜箔", "玻纤", "军工"];
  const many = [{ boards: 1, stocks: Array.from({ length: 24 }, (_, i) => stock(`6010${String(i).padStart(2, "0")}`, 1, "100000", [names[i >> 1]!])) }];
  const hot = themeLists(many, own(many), null, new Map());
  assert.deepEqual([hot.themes.length, hot.groups, hot.solo.length], [10, 12, 4]);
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
  // 2026-12-31 线上 09:18：撮合前谁都没成交，全是 0，「成交活跃」就按代码列出平安银行、万科，写着 0.00 亿
  const early = rankLists([mq("sz000001", 1, 10, 0), mq("sz000002", 2, 10, 0)], DAY, null, 3);
  assert.deepEqual([early.boards.all.amount, early.boards.all.gainers.map((x) => x.code)], [[], ["000002", "000001"]], "还没成交的不进成交额榜，涨跌幅照排");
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
  const picks = vanePicks(LEVELS, own(LEVELS), 2);
  assert.deepEqual(picks.map((p) => [p.tag, p.limit_up]), [["算力", 3], ["机器人", 2]]);
  assert.deepEqual(picks[0]!.picks.map((x) => [x.stock.code, x.roles]), [["600003", [ROLE_TOP, ROLE_EARLY]], ["000002", [ROLE_EARLY]]]);
  const first = [{ boards: 1, stocks: [stock("600010", 1, "093000", ["猪肉"]), stock("600011", 1, "092600", ["猪肉"]), stock("600012", 1, null, ["猪肉"])] }];
  const allFirst = vanePicks(first, own(first));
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
/** 各个交易日的前一天 */
const TRADED = ["2026-09-29", "2026-09-30", "2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", PREV, DAY];
const ladderEnv = (date: string, levels: LadderLevelIn[], settled: boolean, prev: string | null = TRADED[TRADED.indexOf(date) - 1] ?? null) => ({ status: settled ? "ok" : "partial", evidence: [], extra: { result: {
  date, prev_date: prev, settled,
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
  const scan = { quotes: [] as MarketQuote[], day: DAY, completed_at: null as string | null, completed_from: null as string | null, expected: 5000 as number | null };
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
    await settleWatchBoard(ctx);
    assert.deepEqual(w.calls.filter((c) => c.endpoint === "cn_shortline_board_ladder").map((c) => c.args!.date).sort(), ["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", PREV, DAY], "并题材线要看的前几天，也是一天只取一次");
    assert.equal(w.count("tx_kline"), 3, "只给列出来的三只取日线");
  } finally { clean(ctx); }
});

test("题材线要看近几个交易日的名单：前几天的在后台补、每天只取一次，不拦着面板；补齐以后和题材页并得一样，昨日风向标半分钟后重挑；没取到的不跟着每一轮重取", async () => {
  const ctx = tmpCtx();
  const pairOf = (a: string, b: string): LadderLevelIn[] => [{ boards: 1, stocks: [stock("600301", 1, "093000", [a]), stock("600302", 1, "093100", [b])] }];
  // 单看今天（或昨天），「网络安全」「数据安全」是各一只的两条线；10-07 有两只两样都写了，才看得出是同一批票
  const both: LadderLevelIn[] = [{ boards: 1, stocks: [stock("600303", 1, "093000", ["网络安全", "数据安全"]), stock("600304", 1, "093100", ["网络安全", "数据安全"])] }];
  const w = world({ cn_shortline_board_ladder: (r: { args?: Record<string, unknown> }) => {
    const date = String(r.args!.date);
    if (date === "2026-10-05") throw new Error("RuntimeError: 超时");
    return ladderEnv(date, date === "2026-10-07" ? both : pairOf("网络安全", "数据安全"), date !== DAY);
  } });
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const poll = async (hms: string) => {
    const deps = w.deps(sh(hms)), fetch = deps.fetch as (c: ServiceContext, r: { endpoint: string; args?: Record<string, unknown> }) => Promise<unknown>;
    const v = await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, { ...deps, fetch: (async (c: ServiceContext, r: { endpoint: string; args?: Record<string, unknown> }) => {
      if (r.endpoint === "cn_shortline_board_ladder" && String(r.args!.date) < PREV) await gate;
      return fetch(c, r);
    }) as never });
    return { today: v.themes.data?.themes.map((c) => [c.tag, c.limit_up]), vane: v.vane.data?.themes.map((t) => [t.tag, t.limit_up]) };
  };
  const apart = [["网络安全", 1], ["数据安全", 1]], joined = [["网络安全", 2]];
  const sorted = (x: unknown[][] | undefined) => x && [...x].sort((a, b) => String(b[0]).localeCompare(String(a[0])));
  try {
    await poll("16:00:00");
    await settleWatchBoard(ctx);
    const early = await poll("16:00:02");
    assert.deepEqual([sorted(early.today), sorted(early.vane)], [sorted(apart), sorted(apart)], "前几天的还没到，先按手上的并");
    open();
    await settleWatchBoard(ctx);
    assert.deepEqual((await poll("16:00:05")).today, joined);
    await poll("16:00:33");
    await settleWatchBoard(ctx);
    const full = await poll("16:00:40");
    assert.deepEqual([full.today, full.vane], [joined, joined], "风向标不用等满 10 分钟");
    await settleWatchBoard(ctx);
    assert.deepEqual(w.calls.filter((c) => c.endpoint === "cn_shortline_board_ladder").map((c) => c.args!.date).sort(), ["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", PREV, DAY]);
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

test("涨跌分布：撮合那一下源站还回着 0、或整个是空的，成交额照样更新；同一天有过的先留着写明是几点的，没有过的写还没给出，不写 0", async () => {
  // 线上 2026-12-28：09:15–09:25 一直写着「上涨 0、平 0、下跌 0」；09:25:43、09:31:05 两次整块空掉
  const ctx = tmpCtx();
  const ok = breadthEnv();
  const amounts = ok.evidence.filter((e) => e.field === "market_turnover_amount");
  let env: { status: string; extra: { date: string }; evidence: { record_key: string; field: string; value: number; period: string }[] } = ok;
  const w = world({ em_market_breadth: () => env });
  try {
    const step = async (hms: string) => { await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, w.deps(sh(hms))); await settleWatchBoard(ctx); return (await shortlineWatchBoard(ctx, false, signal, w.deps(sh(hms)))).breadth; };
    env = { ...ok, evidence: ok.evidence.map((e) => (e.field === "market_dist_count" ? { ...e, value: 0 } : e)) };
    const zero = await step("09:25:05");
    assert.deepEqual([zero.data!.dist, zero.data!.dist_reason], [null, "东财还没给出涨跌家数"]);
    env = ok;
    const got = await step("09:25:40");
    assert.ok(got.data!.dist && got.data!.dist.total > 0);
    assert.equal(got.data!.dist_reason, null);
    // 开盘那一下整个是空的：分布先用上一份，成交额用新的
    env = { ...ok, evidence: amounts.map((e) => (e.record_key === "exchange|SH" ? { ...e, value: 1900e8 } : e)) };
    const kept = await step("09:30:45");
    assert.deepEqual([kept.data!.dist, kept.data!.dist_reason, kept.data!.volume.amount_yuan, kept.stale], [got.data!.dist, null, 4100e8, false]);
    assert.ok(kept.data!.notes.includes("涨跌分布最近一次没取到，先用 09:25:40 的"), kept.data!.notes.join("|"));
    // 连着两次没有：写的还是真正取到的那一刻
    assert.ok((await step("09:31:16")).data!.notes.includes("涨跌分布最近一次没取到，先用 09:25:40 的"));
    env = ok;
    assert.ok(!(await step("09:31:50")).data!.notes.some((n) => n.includes("最近一次没取到")), "取到了就不再写");
  } finally { clean(ctx); }
});

test("涨跌分布自己数：和东财同一个范围（不含 ST、今天没成交过的不算），边界归到绝对值大的一档；报价不到八成不出", () => {
  const q = (symbol: string, pct: number, o: Partial<MarketQuote> = {}): MarketQuote => ({ ...mq(symbol, pct, 10, 100), limit_up: 11, limit_down: 9, volume: 5, ...o });
  const quotes = [
    q("sh600001", 10, { price: 11 }), q("sz300001", 12), q("sh600002", 7), q("sh600003", 6.99), q("sh600004", 5), q("sh600005", 2), q("sh600006", 1.99), q("sh600007", 0.01),
    q("sh600008", 0), q("sh600009", -0.01), q("sh600010", -2), q("sh600011", -5), q("sh600012", -7), q("sz000013", -10, { price: 9 }), q("bj920014", -3),
    q("sh600015", 5, { price: 11, name: "*ST甲" }), q("sh600016", 0, { volume: 0 }), q("sh600017", 3, { quote_time: "20261009150000" }),
  ];
  const d = scanBins(quotes, DAY, 18)!;
  assert.deepEqual(d.bins.map((b) => [b.key, b.count]), [["limit_up", 1], ["up7", 2], ["up5", 2], ["up2", 1], ["up0", 2], ["flat", 1], ["down0", 1], ["down2", 2], ["down5", 1], ["down7", 1], ["limit_down", 1]]);
  assert.deepEqual([d.up, d.flat, d.down, d.total], [8, 1, 6, 15]);
  assert.equal(scanBins(quotes, DAY, 19), null, "19 只里只数到 15 只：不出，免得家数少一截");
  assert.equal(scanBins(quotes, DAY, null), null, "不知道一共几只：不出");
});

test("涨跌分布：东财没给的那一阵用 09:25 以后扫完的全市场报价数，写明来源和时刻；报价比留着的旧就用留着的；给了就换回去", async () => {
  // 2026-12-28 线上：09:25:19 全市场已经扫完（涨 875、跌 4104），这一块等东财等到 09:26:31，09:31 又空半分钟
  const ctx = tmpCtx();
  const ok = breadthEnv();
  const zeros = { ...ok, evidence: ok.evidence.map((e) => (e.field === "market_dist_count" ? { ...e, value: 0 } : e)) };
  const blank = { ...ok, evidence: ok.evidence.filter((e) => e.field === "market_turnover_amount") };
  let env: unknown = zeros;
  const w = world({ em_market_breadth: () => { if (env instanceof Error) throw env; return env; } });
  const sweep = (from: string, done: string, bump: number) => {
    w.scan.quotes = wholeMarket("20261012092505").map((q, i) => ({ ...q, pct: i < bump ? 1 : -1, volume: 5 }));
    w.scan.completed_from = sh(from).toISOString(); w.scan.completed_at = sh(done).toISOString();
  };
  w.scan.expected = 1200;
  try {
    const step = async (hms: string) => { await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, w.deps(sh(hms))); await settleWatchBoard(ctx); return (await shortlineWatchBoard(ctx, false, signal, w.deps(sh(hms)))).breadth; };
    const said = (b: { data: { notes: string[] } | null }) => b.data!.notes.filter((n) => n.includes("涨跌分布"));
    sweep("09:24:50", "09:25:06", 700);
    assert.equal((await step("09:25:08")).data!.dist, null, "撮合前开扫的那一轮里是虚拟价，不拿来数");
    sweep("09:25:07", "09:25:19", 200);
    const own = await step("09:25:20");
    assert.deepEqual([own.data!.dist!.up, own.data!.dist!.down, own.data!.dist_reason], [200, 1000, null]);
    assert.deepEqual(said(own), ["东财这会儿没给涨跌分布，先按全市场报价数的（09:25:19 扫完）"]);
    assert.equal(own.data!.volume.amount_yuan, 4000e8, "成交额照常用东财的");
    env = ok;
    const back = await step("09:26:31");
    assert.deepEqual([back.data!.dist, said(back)], [breadthBins(BUCKETS), []]);
    // 09:30 高峰又空了：手上那轮扫描比留着的旧，先用留着的；新的一轮扫完就换成它
    env = blank;
    assert.deepEqual(said(await step("09:30:45")), ["涨跌分布最近一次没取到，先用 09:26:31 的"]);
    sweep("09:30:31", "09:30:50", 300);
    const fresher = await step("09:30:52");
    assert.deepEqual([fresher.data!.dist!.up, said(fresher)], [300, ["东财这会儿没给涨跌分布，先按全市场报价数的（09:30:50 扫完）"]]);
  } finally { clean(ctx); }
});

test("涨跌分布：东财整个取不到、今天一次都没取到过，也先按全市场报价数；成交额写没取到，不写 0", async () => {
  const ctx = tmpCtx();
  const w = world({ em_market_breadth: new Error("RuntimeError: 东财涨跌分布超时") });
  w.scan.quotes = wholeMarket("20261012093020").map((q) => ({ ...q, pct: 1, volume: 5 }));
  w.scan.expected = 1200; w.scan.completed_from = sh("09:30:31").toISOString(); w.scan.completed_at = sh("09:30:50").toISOString();
  try {
    await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, w.deps(sh("09:30:52"))); await settleWatchBoard(ctx);
    const b = (await shortlineWatchBoard(ctx, false, signal, w.deps(sh("09:30:52")))).breadth;
    assert.deepEqual([b.data!.dist!.up, b.data!.volume.amount_yuan, b.data!.volume.reason], [1200, null, "两市成交额没取到"]);
    assert.deepEqual([b.stale, b.reason, b.as_of], [true, "这次没取到：东财涨跌分布超时", sh("09:30:50").toISOString()]);
  } finally { clean(ctx); }
});

test("涨跌分布：午休那几分钟一次的取数碰上空的，半分钟后就再取，不等满五分钟", async () => {
  const ctx = tmpCtx();
  const ok = breadthEnv();
  let blank = true;
  const w = world({ em_market_breadth: () => (blank ? { ...ok, evidence: ok.evidence.filter((e) => e.field === "market_turnover_amount") } : ok) });
  try {
    const step = async (hms: string) => { await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, w.deps(sh(hms))); await settleWatchBoard(ctx); return w.count("em_market_breadth"); };
    assert.equal(await step("11:40:00"), 1);
    blank = false;
    assert.equal(await step("11:40:31"), 2);
    assert.equal(await step("11:43:00"), 2, "取到了，回到五分钟一次");
  } finally { clean(ctx); }
});

const noReasons = (env: ReturnType<typeof ladderEnv>, note: string) => {
  const res = env.extra.result;
  return { ...env, status: "partial", extra: { result: { ...res, ladder: { ...res.ladder, levels: res.ladder.levels.map((lv) => ({ ...lv, stocks: lv.stocks.map((s) => ({ ...s, tags: [] })) })), reason_available: false, reason_covered: 0, reason_note: note } } } };
};
const boardsOf = (d: { levels: LadderLevelIn[] } | null) => d?.levels.flatMap((lv) => lv.stocks.map((s) => [s.code, s.boards])) ?? null;

test("今天的天梯算不算定稿，看它是几点取的：收盘后到 17:00 之间取的不算，17:00 以后取的才算", async () => {
  const ctx = tmpCtx();
  const w = world({ cn_shortline_board_ladder: (r: { args?: Record<string, unknown> }) => ladderEnv(String(r.args!.date), r.args!.date === DAY ? LEVELS : PREV_LEVELS, true) });
  try {
    const at = async (hms: string) => { await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, w.deps(sh(hms))); await settleWatchBoard(ctx); const d = boardLadders(ctx).today!; return [d.settled, d.final]; };
    assert.deepEqual(await at("15:07:00"), [true, false]);
    assert.deepEqual(await at("16:58:00"), [true, false]);
    assert.deepEqual(await at("17:09:00"), [true, true]);
  } finally { clean(ctx); }
});

test("开盘头十分钟同花顺还没写涨停原因：今天的板数照给，题材涨停写明还没写；写出来就补上；后来断一次先用之前取到的", async () => {
  const ctx = tmpCtx();
  let mode: "unwritten" | "ok" | "broken" = "unwritten";
  const NEW = stock("600099", 1, "101500", ["算力"]);
  const w = world({ cn_shortline_board_ladder: (r: { args?: Record<string, unknown> }) => (r.args!.date !== DAY ? ladderEnv(String(r.args!.date), PREV_LEVELS, true)
    : mode === "unwritten" ? noReasons(ladderEnv(DAY, LEVELS, false), `来源：同花顺涨停揭秘 ${DAY}；原因覆盖 0/14 只；按封板时间核对是这一天的`)
      : mode === "ok" ? ladderEnv(DAY, LEVELS, false)
        : noReasons(ladderEnv(DAY, [...LEVELS, { boards: 1, stocks: [NEW] }], false), "同花顺涨停揭秘：HTTPSConnectionPool(host='data.10jqka.com.cn', port=443): Read timed out.")) });
  try {
    const step = async (hms: string) => { await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, w.deps(sh(hms))); await settleWatchBoard(ctx); return shortlineWatchBoard(ctx, false, signal, w.deps(sh(hms))); };
    const a = await step("09:31:00");
    const want = boardsOf({ levels: LEVELS });
    assert.deepEqual(boardsOf(boardLadders(ctx).today), want, "板数、首封时间不等涨停原因");
    assert.deepEqual([a.themes.data!.total_limit_up, a.themes.data!.reason_covered, a.themes.data!.themes, a.themes.data!.reason_note], [5, 0, [], ""]);
    assert.match(a.themes.data!.no_reason!, /还没写今天的涨停原因.*9:40 前后有第一批/);
    assert.deepEqual(a.themes.data!.by_boards!.map((c) => [c.tag, c.stocks.map((s) => s.code)]), [["3 板", ["600003"]], ["2 板", ["000002"]], ["首板", ["600004", "300001", "600005"]]], "先按板数分栏，栏内按首封时间");
    mode = "ok";
    const b = await step("09:41:00");
    assert.deepEqual(b.themes.data!.themes.map((c) => c.tag), ["算力", "机器人", "固态电池"]);
    assert.deepEqual([b.themes.data!.no_reason, b.themes.data!.by_boards], [undefined, undefined]);
    mode = "broken";
    const c = await step("10:16:00");
    assert.deepEqual(c.themes.data!.themes.map((x) => [x.tag, x.limit_up]), b.themes.data!.themes.map((x) => [x.tag, x.limit_up]), "之前取到的原因还在");
    assert.match(c.themes.data!.reason_note, /这次没取到，先用之前取到的/);
    assert.ok(boardsOf(boardLadders(ctx).today)!.some(([code]) => code === "600099"), "新涨停的票照样有板数");
  } finally { clean(ctx); }
});

test("09:25 只带出一两只的原因、之后十几分钟一条都没有：不拿这一两只给所有涨停分题材，先按板数排、写明还没写", async () => {
  const ctx = tmpCtx();
  const early: LadderLevelIn[] = [{ boards: 3, stocks: [stock("600003", 3, "092500", ["网络安全"])] }, { boards: 1, stocks: [stock("600004", 1, "092500", [])] }];
  let hot = false;
  const w = world({ cn_shortline_board_ladder: (r: { args?: Record<string, unknown> }) => (r.args!.date !== DAY ? ladderEnv(String(r.args!.date), PREV_LEVELS, true)
    : hot ? noReasons(ladderEnv(DAY, LEVELS, false), `来源：同花顺涨停揭秘 ${DAY}；原因覆盖 0/5 只；按封板时间核对是这一天的`) : ladderEnv(DAY, early, false)) });
  try {
    const step = async (hms: string) => { await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, w.deps(sh(hms))); await settleWatchBoard(ctx); return shortlineWatchBoard(ctx, false, signal, w.deps(sh(hms))); };
    assert.deepEqual((await step("09:25:40")).themes.data!.themes.map((c) => c.tag), ["网络安全"]);
    hot = true;
    const v = (await step("09:33:00")).themes.data!;
    assert.deepEqual([v.total_limit_up, v.reason_covered, v.themes, v.by_boards!.map((c) => c.tag)], [5, 0, [], ["3 板", "2 板", "首板"]]);
    assert.match(v.no_reason!, /还没写今天的涨停原因/);
  } finally { clean(ctx); }
});

test("往日梯队没有涨停原因：板数先留着（龙头池用得上），只为板数不再重取；要按原因分题材的下次照取", async () => {
  const ctx = tmpCtx();
  let ok = false;
  const w = world({ cn_shortline_board_ladder: (r: { args?: Record<string, unknown> }) => (r.args!.date === DAY ? ladderEnv(DAY, LEVELS, false)
    : ok ? ladderEnv(String(r.args!.date), PREV_LEVELS, true) : noReasons(ladderEnv(String(r.args!.date), PREV_LEVELS, true), "同花顺涨停揭秘：Read timed out.")) });
  try {
    const step = async (hms: string) => { await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, w.deps(sh(hms))); await settleWatchBoard(ctx); return shortlineWatchBoard(ctx, false, signal, w.deps(sh(hms))); };
    const prevCalls = () => w.calls.filter((c) => c.endpoint === "cn_shortline_board_ladder" && c.args!.date === PREV).length;
    const a = await step("10:00:00");
    assert.deepEqual(boardsOf(boardLadders(ctx).get(PREV)), boardsOf({ levels: PREV_LEVELS }));
    assert.match(a.vane.reason!, /涨停原因没取到/, "昨日风向标按原因分题材，照样写没取到");
    const n = prevCalls();
    wantSettledLadder(ctx, PREV, w.deps(sh("10:00:05")).fetch);
    assert.equal(prevCalls(), n, "板数已经有了，不为它再取");
    ok = true;
    const b = await step("10:00:40");
    assert.ok(prevCalls() > n);
    assert.equal(b.vane.data!.themes[0]!.tag, "算力");
  } finally { clean(ctx); }
});

test("午休时板数有了、涨停原因还缺：先用着，半分钟后就再取，取齐了回到 5 分钟一次", async () => {
  const ctx = tmpCtx();
  let ok = false;
  const w = world({ cn_shortline_board_ladder: (r: { args?: Record<string, unknown> }) => (r.args!.date !== DAY ? ladderEnv(String(r.args!.date), PREV_LEVELS, true)
    : ok ? ladderEnv(DAY, LEVELS, false) : noReasons(ladderEnv(DAY, LEVELS, false), "同花顺涨停揭秘：Read timed out.")) });
  try {
    const today = () => w.calls.filter((c) => c.endpoint === "cn_shortline_board_ladder" && c.args!.date === DAY).length;
    const step = async (hms: string) => { await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, w.deps(sh(hms))); await settleWatchBoard(ctx); return [today(), (await shortlineWatchBoard(ctx, false, signal, w.deps(sh(hms)))).themes.data!.themes.length]; };
    assert.deepEqual(await step("11:40:00"), [1, 0]);
    ok = true;
    assert.deepEqual(await step("11:40:31"), [2, 3]);
    assert.deepEqual(await step("11:44:00"), [2, 3]);
    assert.deepEqual(await step("11:45:32"), [3, 3]);
  } finally { clean(ctx); }
});

test("午休、收盘后隔得久的块：断一次半分钟后就再试，不等满 5 分钟；取到以后回到平常的间隔", async () => {
  const ctx = tmpCtx();
  let broken = true;
  const w = world({ cn_shortline_board_ladder: (r: { args?: Record<string, unknown> }) => { if (broken) throw new Error("RuntimeError: 超时"); return r.args!.date === DAY ? ladderEnv(DAY, LEVELS, false) : ladderEnv(String(r.args!.date), PREV_LEVELS, true); } });
  try {
    const today = () => w.calls.filter((c) => c.endpoint === "cn_shortline_board_ladder" && c.args!.date === DAY).length;
    const step = async (hms: string) => { await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, w.deps(sh(hms))); await settleWatchBoard(ctx); return today(); };
    assert.equal(await step("11:40:00"), 1);
    assert.equal(await step("11:40:20"), 1);
    assert.equal(await step("11:40:31"), 2, "头一次没取到，30 秒后再试");
    assert.equal(await step("11:41:10"), 2, "再没取到，隔 1 分钟");
    broken = false;
    assert.equal(await step("11:41:32"), 3);
    assert.equal(await step("11:45:00"), 3, "取到了，回到午休 5 分钟一次");
    assert.equal(await step("11:46:33"), 4);
  } finally { clean(ctx); }
});

test("收盘后头几分钟接着约一分钟取一次：涨跌家数、风向标换上撮合出来的收盘价，不用存着的旧报价；15:08 起才 10 分钟一次", async () => {
  const ctx = tmpCtx(), w = world();
  try {
    const quotes = () => w.calls.filter((c) => c.endpoint === "tx_quotes_batch");
    const step = async (hms: string) => {
      const v = await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, w.deps(sh(hms)));
      await settleWatchBoard(ctx);
      return [w.count("em_market_breadth"), quotes().length, v.poll_ms];
    };
    const fresh = () => (quotes().at(-1)!.consistency as { mode?: string } | undefined)?.mode;
    await step("14:59:40");
    assert.deepEqual((await step("14:59:59")).slice(0, 2), [1, 2], "风向标盘中 15 秒一次");
    assert.deepEqual(await step("15:00:46"), [2, 3, 60_000], "原来要等到 15:09 以后");
    assert.equal(fresh(), "fresh", "存着的报价最多会旧 5 分钟，这时候不能用");
    assert.deepEqual((await step("15:01:10")).slice(0, 2), [2, 3]);
    assert.deepEqual((await step("15:07:40")).slice(0, 2), [3, 4]);
    assert.deepEqual(await step("15:09:00"), [3, 4, 120_000], "收盘价齐了，放慢");
    assert.deepEqual((await step("15:17:41")).slice(0, 2), [4, 5]);
    assert.equal(fresh(), undefined);
  } finally { clean(ctx); }
});

test("涨停名单定稿（17:02）以后取全过一次就不再取：夜里源站坏了也不去问；没取全的接着取；重启后补一次", async () => {
  const ctx = tmpCtx();
  let half = false, broken = false;
  const w = world({ em_market_breadth: () => {
    if (broken) throw new Error("ValueError: 沪市家数同花顺也没取到");
    const env = breadthEnv();
    return half ? { ...env, evidence: env.evidence.filter((e) => e.record_key !== "exchange|SH") } : env;
  }, cn_shortline_board_ladder: (r: { args?: Record<string, unknown> }) => ladderEnv(String(r.args!.date), r.args!.date === DAY ? LEVELS : PREV_LEVELS, true) });
  try {
    // 名单的快照是几点存下的：给不到就按取的那一刻算
    let storedAt = "17:00:40";
    const deps = (hms: string) => {
      const d = w.deps(sh(hms));
      return { ...d, fetch: (async (c: ServiceContext, r: { endpoint: string }) => {
        const got = await (d.fetch as (c: ServiceContext, r: unknown) => Promise<object>)(c, r);
        return r.endpoint === "cn_shortline_board_ladder" && hms >= storedAt ? { ...got, fetched_at: sh(storedAt).toISOString() } : got;
      }) as never };
    };
    const step = async (hms: string) => {
      await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, deps(hms));
      await settleWatchBoard(ctx);
      return [w.count("em_market_breadth"), w.calls.filter((c) => c.endpoint === "cn_shortline_board_ladder" && c.args!.date === DAY).length, w.count("tx_quotes_batch")];
    };
    const seen = (hms: string) => shortlineWatchBoard(ctx, false, signal, deps(hms));
    // 风向标头几次要等前几个交易日的名单补齐
    for (const hms of ["16:45:00", "16:45:31", "16:46:32"]) await step(hms);
    assert.deepEqual(await step("16:50:20"), [1, 1, 3]);
    half = true;
    assert.deepEqual(await step("17:00:00"), [2, 2, 4], "定稿以前照旧 10 分钟一次");
    assert.deepEqual(await step("17:00:31"), [3, 2, 4], "沪市成交额没取到：半分钟后再试");
    half = false;
    assert.deepEqual(await step("17:02:10"), [4, 2, 4], "取全了，也过了定稿的时刻");
    assert.deepEqual(await step("17:10:01"), [4, 3, 5], "另外两块各再取一次定稿以后的");
    assert.deepEqual(await step("17:20:05"), [4, 4, 5], "手上的名单是 17:00 刚过存下的，还不算定稿：接着看有没有更新的");
    storedAt = "17:05:30";
    assert.deepEqual(await step("17:30:06"), [4, 5, 5], "换成定稿以后取的了");
    broken = true;
    for (const hms of ["17:45:00", "20:45:00", "21:39:00", "23:59:00"]) assert.deepEqual(await step(hms), [4, 5, 5], hms);
    const night = await seen("23:59:01");
    assert.deepEqual([night.breadth.stale, night.breadth.reason, night.breadth.data!.volume.amount_yuan, night.breadth.as_of], [false, null, 4000e8, sh("17:02:10").toISOString()]);
    // 夜里重启：手上是空的，补取一次，取全了就停
    broken = false;
    resetWatchBoard();
    for (const hms of ["21:05:00", "21:05:31", "21:06:32"]) await step(hms);
    for (const hms of ["21:30:00", "23:00:00"]) assert.deepEqual(await step(hms), [5, 6, 8], hms);
  } finally { clean(ctx); }

  const rest = tmpCtx();
  const w2 = world({ em_market_breadth: breadthEnv(PREV), cn_shortline_board_ladder: (r: { args: { date: string } }) => ladderEnv(r.args.date, PREV_LEVELS, true, "2026-10-08") });
  try {
    const sunday = "2026-10-11", cal = { ...calEnv(false), evidence: calEnv(false).evidence.map((e) => ({ ...e, period: sunday })) };
    const step = async (hms: string) => {
      const deps = w2.deps(sh(hms, sunday));
      await shortlineWatchBoardAct(rest, { action: "poll" }, signal, { ...deps, fetch: (async (c: ServiceContext, r: { endpoint: string }) => r.endpoint === "fetch_trade_calendar" ? { envelope: cal } : (deps.fetch as (c: ServiceContext, r: unknown) => Promise<unknown>)(c, r)) as never });
      await settleWatchBoard(rest);
      return w2.count("em_market_breadth");
    };
    for (const hms of ["10:00", "10:11", "12:00", "20:00"]) assert.equal(await step(hms), 1, `休市日 ${hms}：看的是上一个交易日，取到一次就够`);
  } finally { clean(rest); }
});

test("时段：开盘前不取今天的池子并写明几点有；已收盘不推算量能；休市看上一个交易日", async () => {
  const ctx = tmpCtx();
  const w = world();
  try {
    const pre = await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, w.deps(sh("09:00")));
    await settleWatchBoard(ctx);
    assert.match(pre.breadth.reason!, /09:25 集合竞价撮合后/);
    assert.match(pre.themes.reason!, /09:25 集合竞价撮合后/);
    assert.match(pre.ranks.reason!, /09:15.*报价.*排名/);
    assert.equal(pre.ranks.data, null);
    assert.deepEqual([w.count("em_market_breadth"), w.calls.filter((c) => c.endpoint === "cn_shortline_board_ladder" && c.args!.date === DAY).length], [0, 0]);
    assert.equal(pre.poll_ms, 2000, "风向标（昨日名单 + 报价）开盘前就取");
    const auction = await shortlineWatchBoardAct(ctx, { action: "poll" }, signal, w.deps(sh("09:20")));
    assert.match(auction.themes.reason!, /09:25/);
    assert.deepEqual([auction.breadth.data, auction.breadth.reason, w.count("em_market_breadth")], [null, "09:25 集合竞价撮合后才有今天的涨跌分布", 0], "撮合前源站 23 档全回 0：不去问，也不写成 0 家涨 0 家跌");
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
