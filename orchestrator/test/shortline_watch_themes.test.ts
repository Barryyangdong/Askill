import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { ServiceError, ledgerUpsert, type ServiceContext } from "../src/service.ts";
import type { MarketQuote } from "../src/finance/shortline/market_scan.ts";
import { resetBehind } from "../src/finance/shortline/behind.ts";
import { refreshing, resetRefresh } from "../src/finance/shortline/stale_refresh.ts";
import { rebuildFrames, replayBackfill, replayBackfillAct, replayMinutes, resetBackfill, type BackfillAnswer } from "../src/finance/shortline/replay_backfill.ts";
import type { DayRow, PanelDay } from "../src/finance/shortline/theme_calc.ts";
import { assembleUniverse, buildUniverse, kickUniverse, latestUniverse, readUniverse, resetUniverse, settleUniverse, universeError, universeFile, type RankBoardRow, type Universe } from "../src/finance/shortline/theme_universe.ts";
import { readAuction } from "../src/finance/shortline/watch_auction.ts";
import type { BoardLadders, LadderDay, WatchBoardView } from "../src/finance/shortline/watch_board.ts";
import { liveWatchFile } from "../src/finance/shortline/monitor_state.ts";
import { DEFAULT_WATCH_CONFIG as CFG, watchConfigAct } from "../src/finance/shortline/watch_config.ts";
import { PERSONAL_KIND, eventsFile, loadEvents, resetWatchEvents, watchEvents } from "../src/finance/shortline/watch_events.ts";
import { currentFetchPriority, withFetchPriority } from "../src/fetch_priority.ts";
import { docKind, userStore } from "../src/user_store.ts";
import { POSITIONS_PRIVACY, positionsRead, resetWatchPositions, shortlineWatchPositionsAct } from "../src/finance/shortline/watch_positions.ts";
import { framesOf, replayFile, resetReplay, watchReplay, type ReplayFrame } from "../src/finance/shortline/watch_replay.ts";
import {
  appendSealMinute, freezeGate, historyDays, prevLadderDay, watchStocks, sealMinutesFile, resetWatchThemes, settleWatchThemes, shortlineWatchThemes, shortlineWatchThemesAct, watchDetail, type StockDetail, type ThemeDetail, type ThemesDeps, type WatchThemesView,
} from "../src/finance/shortline/watch_themes.ts";
import type { Phase } from "../src/finance/shortline/watch.ts";

const DAY = "2026-10-12";   // 周一
const PREV = "2026-10-09";
const YMD = "20261012";
const signal = new AbortController().signal;
const tmpCtx = (): ServiceContext => ({ repoRoot: process.cwd(), dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "vra-themes-")), python: "python3", node: process.execPath });
const clean = (ctx: ServiceContext) => { fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); resetWatchThemes(); resetUniverse(); resetReplay(); resetWatchEvents(); resetWatchPositions(); };
const at = (hms: string, day = DAY) => new Date(`${day}T${hms.length === 5 ? `${hms}:00` : hms}+08:00`);

const HOT = "pt02GN0001", COLD = "pt02GN0002", L1A = "pt01801001", L1B = "pt01801002";
const board = (code: string, name: string, kind: RankBoardRow["kind"], net = 0): RankBoardRow =>
  ({ code, name, kind, pct: 1, speed_pct: 0, amount_wan: 5000, float_cap_yi: 100, total_cap_yi: 200, main_net_wan: net, main_in_wan: Math.max(net, 0) + 10, main_out_wan: Math.max(-net, 0) + 10, up: 3, members: 5, leader: null });
const BOARDS = [board(L1A, "甲行业", "industry1", 50), board(L1B, "乙行业", "industry1", -20), board(HOT, "热题材", "concept", 300), board(COLD, "冷题材", "concept", -150), board("pt02GN0009", "融资融券", "concept", 999)];
const mem = (symbol: string) => ({ symbol, name: `名${symbol.slice(-2)}`, price: 10, pct: 0, float_cap_yi: 10, total_cap_yi: 20, amount_wan: 0 });
const MEMBERS: Record<string, string[]> = {
  [L1A]: ["sz000001", "sz000002", "sz000003", "sz000004", "sz000005"], [L1B]: ["sh600001", "sh600002", "sh600003", "sh600004"],
  [HOT]: ["sz000001", "sz000002", "sz000003", "sz000004", "sh600001"], [COLD]: ["sh600001", "sh600002", "sh600003", "sh600004", "sz000005"],
};
const universe = (date = PREV): Universe => assembleUniverse(date, `${date}T08:00:00.000Z`, BOARDS, new Map(Object.entries(MEMBERS).map(([c, xs]) => [c, xs.map(mem)])), new Map(), CFG.universe);

const q = (symbol: string, pct: number, o: Partial<MarketQuote> = {}): MarketQuote => {
  const price = Math.round(10 * (1 + pct / 100) * 100) / 100;
  return { symbol, name: `名${symbol.slice(-2)}`, price, pct, open: 10, last_close: 10, high: Math.max(price, 10), low: Math.min(price, 10), amount: 1000, limit_up: 11, limit_down: 9, float_cap: 10,
    volume: 10_000_000 / (price * 100), quote_time: `${YMD}103000`, source: "腾讯", ...o };
};
/** 名单外的 1100 只垫底（视图要有 1000 只以上的当日报价才算）：一半涨一半跌 */
const FILLER = Array.from({ length: 1100 }, (_, i) => q(`sz1${String(i).padStart(5, "0")}`, i % 2 ? 1 : -1));
/** from:这一轮几点开扫的(不给就当一瞬间扫完) */
const scanOf = (themed: MarketQuote[], completed = `${DAY}T02:30:00.000Z`, from = completed) => () => ({ quotes: [...themed, ...FILLER], day: DAY, completed_at: completed, completed_from: from, expected: 1109 });
/** 热题材 3 只涨停（一只 3 连板）、一只跌；冷题材全绿 */
const THEMED = [q("sz000001", 10), q("sz000002", 10), q("sz000003", 10), q("sz000004", -2), q("sz000005", -1), q("sh600001", -3), q("sh600002", -4), q("sh600003", -1), q("sh600004", -2)];

const blockOf = <T>(data: T | null) => ({ data, reason: data === null ? "没有" : null, as_of: null, stale: false });
const boardView = (hms: string, phase: Phase, o: Partial<WatchBoardView> = {}) => async (): Promise<WatchBoardView> => ({
  date: DAY, clock: hms.length === 5 ? `${hms}:00` : hms, phase, trading_day: true, quote_day: DAY, session: ["auction", "morning", "afternoon", "closing_auction"].includes(phase), poll_ms: 5000, updating: false,
  breadth: blockOf(null), themes: blockOf(null), ranks: blockOf(null), vane: blockOf(null), source: "测试", ...o });
const lstock = (code: string, boards: number, first_seal: string) => ({ code, name: `名${code.slice(-2)}`, boards, label: boards > 1 ? `${boards}连板` : "首板", first_seal, tags: ["热题材"] });
const LADDER: LadderDay = { date: DAY, prev_date: PREV, settled: false, total: 3, covered: 3, note: "", reasonOk: true,
  levels: [{ boards: 3, stocks: [{ ...lstock("000001", 3, "094000"), seal_fund: 320_000_000, last_seal: "101500", broken_times: 1 }] }, { boards: 1, stocks: [lstock("000002", 1, "093100"), lstock("000003", 1, "100500")] }] };
const row = (zt: boolean, boards = zt ? 1 : 0): DayRow => ({ zt, dt: false, boards, pct: zt ? 10 : -1, first_seal: zt ? "093500" : null });
const histDay = (date: string, zts: Record<string, number>): PanelDay => ({ date, rows: new Map(Object.values(MEMBERS).flat().map((s) => [s, row(s in zts, zts[s])])) });
const HISTORY = [histDay("2026-10-08", { sz000001: 1, sz000002: 1 }), histDay(PREV, { sz000001: 2, sz000002: 1, sh600002: 1 })];

const env = (result: unknown) => ({ envelope: { status: "ok", extra: { result } } });
const points = (n: number) => Array.from({ length: n }, (_, i) => ({ time: `${String(Math.floor((570 + i) / 60)).padStart(2, "0")}:${String((570 + i) % 60).padStart(2, "0")}`, price: 100 + i * 0.1, volume_cum: 100 * (i + 1), amount_cum: (100 + i * 0.1) * 100 * 100 * (i + 1) }));
function fakeFetch(calls: string[] = [], over: Record<string, (args: Record<string, unknown>) => unknown> = {}): NonNullable<ThemesDeps["fetch"]> {
  return (async (_ctx: ServiceContext, req: { endpoint: string; args?: Record<string, unknown> }) => {
    calls.push(req.endpoint);
    const args = req.args ?? {};
    if (over[req.endpoint]) return over[req.endpoint]!(args);
    if (req.endpoint === "tx_board_rank") return env({ boards: BOARDS, source_time: `${YMD}103000`, totals: { hy: 2, hy2: 0, gn: 3 }, got: { hy: 2, hy2: 0, gn: 3 } });
    if (req.endpoint === "tx_board_members") return env({ boards: (args.codes as string[]).map((code) => ({ code, total: MEMBERS[code]?.length ?? 0, members: (MEMBERS[code] ?? []).map(mem) })) });
    if (req.endpoint === "tx_board_series") return env({ boards: (args.codes as string[]).map((code) => ({ code, errors: {},
      minute: { date: DAY, prev_close: 100, points: points(61) }, fund: { date: DAY, points: [{ time: "09:30", main_net_yuan: 10, super_net_yuan: 6, big_net_yuan: 4 }, { time: "10:30", main_net_yuan: code === COLD ? -500 : 900, super_net_yuan: 1, big_net_yuan: 2 }] },
      kline: { bars: [{ date: PREV, open: 99, close: 100, high: 101, low: 98, volume: 5 }, { date: DAY, open: 100, close: 106, high: 107, low: 100, volume: 6 }] } })) });
    if (req.endpoint === "tx_auction_open") return env({ rows: (args.codes as string[]).map((symbol, i) => ({ symbol, price: 10.1, volume_lot: 100 + i, amount_yuan: (100 + i) * 1010 })) });
    return { envelope: { status: "failed", errors: [{ error: "测试里没有这个端点" }] } };
  }) as unknown as NonNullable<ThemesDeps["fetch"]>;
}
interface Opt { hms?: string; phase?: Phase; owner?: boolean; themed?: MarketQuote[]; completed?: string; from?: string; universe?: Universe | null; ladder?: LadderDay | null; history?: PanelDay[]; calls?: string[]; board?: Partial<WatchBoardView>; pool?: ThemesDeps["pool"]; prevLadder?: LadderDay | null }
const deps = (o: Opt = {}): ThemesDeps => ({
  fetch: fakeFetch(o.calls), clock: () => at(o.hms ?? "10:31"), scan: scanOf(o.themed ?? THEMED, o.completed, o.from), board: boardView(o.hms ?? "10:31", o.phase ?? "morning", o.board),
  ladders: () => ({ today: o.ladder === undefined ? LADDER : o.ladder, get: (date) => (o.prevLadder && o.prevLadder.date === date ? o.prevLadder : null) }), history: () => o.history ?? HISTORY, owner: () => o.owner ?? true,
  universe: () => (o.universe === undefined ? universe() : o.universe), pool: o.pool ?? (() => null),
});
async function settled(ctx: ServiceContext, d: ThemesDeps, opts: Parameters<typeof shortlineWatchThemes>[2] = {}): Promise<WatchThemesView> {
  // 板块榜取到以后才知道分钟资金流要取哪几个题材，所以带动两轮
  for (let i = 0; i < 2; i++) { await shortlineWatchThemes(ctx, true, opts, signal, d); await settleWatchThemes(ctx); }
  return shortlineWatchThemes(ctx, true, opts, signal, d);
}

// ---------------------------------------------------------------- 没数据时

test("题材视图：没有名单、没有扫描、开盘前——每一块都写原因，不出 0 也不出空榜", async () => {
  const ctx = tmpCtx();
  try {
    const noU = await shortlineWatchThemes(ctx, false, {}, signal, deps({ universe: null }));
    for (const k of ["themes", "ladder", "dragon", "vane", "gate"] as const) assert.deepEqual([noU[k]!.data, noU[k]!.reason], [null, "还没有题材名单"], k);
    assert.deepEqual([noU.universe.date, noU.universe.reason, noU.universe.counts], [null, "还没有题材名单", null]);
    resetWatchThemes();
    const noScan = await shortlineWatchThemes(ctx, false, {}, signal, { ...deps(), scan: () => ({ quotes: [], day: DAY, completed_at: null, expected: null }) });
    assert.deepEqual([noScan.themes!.data, noScan.themes!.reason], [null, `全市场扫描还没有 ${DAY} 的报价`]);
    const thin = await shortlineWatchThemes(ctx, true, {}, signal, { ...deps(), scan: () => ({ quotes: THEMED, day: DAY, completed_at: "x", expected: null }) });
    assert.match(thin.gate!.reason!, /还没有 2026-10-12 的报价，正在扫/, "只扫到几只不拿来算");
    resetWatchThemes();
    const early = await shortlineWatchThemes(ctx, true, {}, signal, deps({ hms: "09:10", phase: "pre_open" }));
    assert.deepEqual([early.themes!.reason, early.flow!.reason, early.auction!.reason], ["09:15 集合竞价开始后才有今天的题材读数", "09:25 集合竞价撮合后才有今天的资金流向", "09:15 集合竞价开始后才有竞价榜"]);
    const noDay = await shortlineWatchThemes(ctx, false, {}, signal, deps({ board: { quote_day: null, trading_day: null } }));
    assert.equal(noDay.themes!.reason, "交易日历没取到，不知道该看哪一天");
    // 各源的成败（source-status.json）是取数健康记录，哪个进程取的哪个记，不算题材读数
    assert.deepEqual(fs.readdirSync(path.join(ctx.dataRoot, "shortline")).filter((f) => f !== "source-status.json"), ["seal-minutes"], "题材读数一样都没落盘（涨停池的封单金额照记，它不依赖名单和扫描）");
  } finally { clean(ctx); }
});

test("撮合前：指数、资金流向、开仓读数都写「还没有」，不拿昨收、0 和随时能撤的挂单当今天的；09:25 以后照常", async () => {
  // 2026-12-31 线上 09:18：指数一排 0.00%，「上证 ≥ 0%」算满足、判成多头日；资金面板的成交额榜全是 0，按代码排
  const ctx = tmpCtx();
  const quotes = (rows: Record<string, [hms: string, price: number, pct: number, wan: number]>) => ({ envelope: { status: "ok", evidence: Object.entries(rows).flatMap(([record_key, [hms, price, change_pct, turnover_amount]]) =>
    Object.entries({ price, change_pct, turnover_amount, quote_time: YMD + hms }).map(([field, value]) => ({ record_key, field, value }))) } });
  const flat = () => env({ boards: BOARDS.map((b) => ({ ...b, amount_wan: 0, main_net_wan: 0 })), source_time: `${YMD}092500`, totals: { hy: 2, hy2: 0, gn: 3 }, got: { hy: 2, hy2: 0, gn: 3 } });
  const step = (hms: string, rows: Parameters<typeof quotes>[0]) => settled(ctx, { ...deps({ hms, phase: "auction" }), fetch: fakeFetch([], { tx_quotes_batch: () => quotes(rows), tx_board_rank: flat }) });
  const shown = (v: WatchThemesView) => v.vane!.data!.market.indices.filter((i) => i.price !== null).map((i) => [i.name, i.price, i.pct]);
  try {
    const early = await step("09:20", { sh000001: ["091900", 3583.55, -0, 0], sz399006: ["091903", 2195.34, 0, 0] });
    assert.deepEqual([early.vane!.data!.market.indices, early.vane!.data!.market.indices_reason], [[], "09:25 集合竞价撮合后才有今天的指数"]);
    assert.deepEqual([early.flow!.data, early.flow!.reason], [null, "09:25 集合竞价撮合后才有今天的资金流向"]);
    assert.deepEqual([early.gate!.data, early.gate!.reason], [null, "09:25 集合竞价撮合后才有今天的开仓读数"]);
    assert.equal(early.themes!.data!.date, DAY, "题材的竞价强弱照常给");
    resetWatchThemes();
    // 下面两组是那天早上源站真给的：上证的时刻先走到 09:25:00、价还是昨收；创业板指先有价，成交额一分钟后才有
    const half = await step("09:25:06", { sh000001: ["092500", 3583.55, -0, 0], sz399006: ["092503", 2188.27, -0.32, 0] });
    assert.deepEqual([shown(half), half.gate!.data!.read.day.criteria[0]!.raw], [[["创业板指", 2188.27, -0.32]], null]);
    resetWatchThemes();
    const open = await step("09:25:30", { sh000001: ["092506", 3578.37, -0.15, 388083], sz399006: ["092503", 2188.27, -0.32, 0], bj899050: ["092520", 758.82, 0, 9234.02] });
    assert.deepEqual([shown(open), open.vane!.data!.market.indices_reason], [[["上证指数", 3578.37, -0.15], ["创业板指", 2188.27, -0.32], ["北证50", 758.82, 0]], null], "真开在昨收上的照写 0");
    assert.equal(open.gate!.data!.read.day.criteria[0]!.raw, -0.15);
    assert.deepEqual([open.flow!.data!.total > 0, open.flow!.data!.amount], [true, []], "刚撮合完、源站还是 0 的那一下也不排");
  } finally { clean(ctx); }
});

test("回放的第一帧、开仓读数等 09:25 以后才开扫的那一轮：钟点过了 09:25、手上还是撮合前扫的，不存也不给", async () => {
  const ctx = tmpCtx();
  const step = (hms: string, from: string, to: string) => settled(ctx, deps({ hms, phase: "auction", from: `${DAY}T${from}.000Z`, completed: `${DAY}T${to}.000Z` }));
  try {
    const before = await step("09:25:05", "01:24:38", "01:24:55");
    assert.deepEqual([before.gate!.data, before.gate!.reason, before.flow!.data], [null, "09:25 集合竞价撮合后才有今天的开仓读数", null]);
    assert.deepEqual(framesOf(ctx.dataRoot, DAY), [], "这时候存下的家数、涨停是撮合前的挂单");
    const after = await step("09:25:31", "01:25:08", "01:25:24");
    assert.ok(after.gate!.data);
    assert.deepEqual(framesOf(ctx.dataRoot, DAY).map((f) => f.t), ["09:25"]);
  } finally { clean(ctx); }
});

// ---------------------------------------------------------------- 盘中

test("题材视图（盘中）：题材榜、等级与升降、资金流、题材天梯、龙头、风向标、开仓读数都由同一轮扫描算出", async () => {
  const ctx = tmpCtx();
  const calls: string[] = [];
  try {
    const v = await settled(ctx, deps({ calls }));
    assert.deepEqual([v.quote_day, v.phase, v.session, v.poll_ms, v.updating], [DAY, "morning", true, 15_000, false]);
    assert.deepEqual([v.universe.date, v.universe.stale, v.universe.reason, v.universe.counts!.level2], [PREV, false, null, 2], "盘中用上一交易日收盘后的名单，不算过期");

    const t = v.themes!.data!;
    assert.deepEqual([t.sample, t.total, t.truncated], [1109, { level1: 2, level2: 2 }, false]);
    const hot = t.level2[0]!;
    assert.deepEqual([hot.code, hot.parent_name, hot.members, hot.priced, hot.limit_up, hot.limit_down, hot.up_ratio, hot.pct, hot.weighting, hot.highest], [HOT, "甲行业", 5, 5, 3, 0, 60, 5, "float_cap", 3]);
    assert.deepEqual([hot.persist, hot.grade, hot.grade_label, hot.prev_grade, hot.grade_change], [3, 3, "活跃", 2, 1], "昨日 2 只涨停、持续 2 天 → 今天第 3 天");
    const cold = t.level2[1]!;
    assert.deepEqual([cold.code, cold.limit_up, cold.grade, cold.grade_label, cold.pct], [COLD, 0, 1, "沉寂", -2.2]);
    assert.deepEqual(t.level1.map((s) => [s.name, s.limit_up]), [["甲行业", 3], ["乙行业", 0]]);

    const f = v.flow!.data!;
    assert.deepEqual([f.source, f.date, f.total], ["tencent", DAY, 2]);
    assert.match(f.basis, /主力 = 超大单 \+ 大单/);
    assert.deepEqual(f.net_in.map((r) => [r.name, r.net_yuan, r.amount_yuan, r.pct]), [["热题材", 3_000_000, 50_000_000, 5]], "万元换成元；涨跌幅用本机加权的；没进名单的板块（融资融券）不进榜");
    assert.deepEqual(f.net_out.map((r) => [r.name, r.net_yuan]), [["冷题材", -1_500_000]]);
    assert.deepEqual([f.series!.codes, f.series!.points[HOT]!.at(-1), f.series_reason], [[HOT, COLD], { time: "10:30", net_yuan: 900 }, null]);
    assert.deepEqual(f.sources.map((s) => s.id), ["auto", "tencent", "eastmoney", "sina"]);
    assert.deepEqual([f.requested, f.tried!.map((t) => [t.source, t.state])], ["auto", [["tencent", "used"], ["em_push2", "skipped"], ["em_relay", "skipped"]]], "默认自动；腾讯取到了，东财没用到");

    const l = v.ladder!.data!;
    assert.deepEqual([l.dates, l.today, l.settled], [["2026-10-08", PREV], DAY, false]);
    assert.deepEqual(l.rows.map((r) => [r.name, r.history, r.today!.grade, r.change]), [["热题材", [[2, 2, 1], [2, 2, 2]], 3, 1]], "没到过 3 档的不列；历史每格 = [等级, 涨停家数, 最高连板]");
    assert.match(l.rule, /5 档（主线）：涨停 ≥ 8 且（最高连板 ≥ 3 或 持续 ≥ 3 天）/);
    assert.match(l.notes.join(), /按今天这份成分股名单回算.*历史只有 2 个交易日/);

    const d = v.dragon!.data!;
    assert.deepEqual(d.today.themes.map((x) => [x.name, x.limit_up, x.new_entry]), [["热题材", 3, false]]);
    assert.deepEqual(d.today.themes[0]!.leaders.map((x) => [x.code, x.roles.join(), x.boards, x.first_seal, x.limit]), [["000001", "龙一", 3, "094000", "up"], ["000002", "龙二", 1, "093100", "up"]]);
    assert.deepEqual(d.today.themes[0]!.tiers.map((x) => [x.boards, x.stocks.map((s) => s.code)]), [[3, ["000001"]], [1, ["000002", "000003"]]]);
    assert.deepEqual([d.prev!.date, d.prev!.themes[0]!.name, d.prev!.themes[0]!.leaders.map((x) => [x.code, x.roles.join(), x.prev_pct, x.pct])], [PREV, "热题材", [["000001", "龙一", 10, 10], ["000002", "龙二", 10, 10]]], "上一交易日的龙头池带今天此刻的涨幅");

    const w = v.vane!.data!;
    assert.deepEqual(w.strongest.map((x) => [x.name, x.limit_up, x.rank_limit_up, x.rank_pct, x.leaders.length]), [["热题材", 3, 1, 1, 2]]);
    assert.deepEqual([w.divergent.map((x) => [x.name, x.divergence, x.up, x.down]), w.divergent_base_date, w.divergent_reason], [[["热题材", 0.4, 3, 2]], PREV, null], "昨日最强的题材今天 3 涨 2 跌");
    assert.deepEqual([w.market.indices, w.market.indices_reason !== null], [[], true], "指数没取到：是空表和原因，不是 0");
    assert.deepEqual(w.market.weights.map((x) => x.name), ["甲行业", "乙行业"]);

    const g = v.gate!.data!;
    assert.deepEqual([g.breadth.priced, g.breadth.limit_up, g.prev_limit_up, g.strongest!.name, g.mainline.map((m) => m.name)], [1109, 3, { date: PREV, count: 3, priced: 3, avg_pct: 5.33, median_pct: 10, promote_rate: 66.67, down_share: 33.33, pullback_pct: -1.33 }, "热题材", ["热题材"]]);
    assert.deepEqual(g.read.items.map((i) => [i.id, i.raw, i.score]), [["zt_count", 3, 0], ["zb_rate", 0, 100], ["promote_rate", 66.67, 100], ["zt_premium", 10, 100], ["up_ratio", 49.86, 54.3], ["dt_count", 0, 100]],
      "读数名和口径同回测面板的大盘层指标：涨停 3 只、没有炸板、昨日 3 只涨停股今天 2 只还在涨停价（晋级率）、涨跌幅中位数 +10%（溢价）");
    assert.deepEqual([g.read.score, g.read.band_label, g.read.coverage], [73.1, "活跃", 1]);
    assert.deepEqual([g.read.day.criteria.map((c) => [c.id, c.met]), g.read.day.verdict, g.read.verdict], [[["sh_index_pct", null], ["up_ratio", false], ["zt_premium", true], ["zb_rate", true], ["promote_rate", true]], null, null],
      "上证没取到：已满足 3 条，这一条满足了就是多头日，所以不判定");
    assert.deepEqual(g.read.open.items.map((i) => [i.id, i.raw]), [["emotion_index", 73.1], ["promote_rate", 66.67], ["zt_premium", 10], ["main_zt_count", 3], ["sh_ma20_dist", null]], "主线题材 = 涨停最多的二级题材（3 只）；回测面板里没有前 19 天的上证收盘，20 日均线算不出");
    assert.deepEqual([g.read.rules.map((x) => [x.id, x.value, x.hit]), g.read.blocked], [[["main_dt_count", 0, false], ["leader_dt_count", 0, false], ["prev_top_dt", 0, false]], false]);
    assert.ok(g.notes.some((n) => /20 日均线算不出/.test(n)) && g.notes.some((n) => /同一套/.test(n)));
    assert.match(g.notes[0]!, /不是操作建议/);
    assert.deepEqual([...new Set(calls)].sort(), ["tx_board_rank", "tx_board_series", "tx_quotes_batch"], "页面请求不等取数：只在后台取这三样");
    assert.deepEqual(v.auction!.reason, `${DAY} 09:25–09:30 程序没在运行，没有定格的竞价榜`);

    const only = await shortlineWatchThemes(ctx, false, { parts: ["gate"], themes_limit: 1 }, signal, deps());
    assert.deepEqual([only.themes, only.flow, only.ladder, only.gate !== null], [null, null, null, true], "parts 只要哪块就只回哪块");
    const cut = await shortlineWatchThemes(ctx, false, { themes_limit: 1 }, signal, deps());
    assert.deepEqual([cut.themes!.data!.level2.length, cut.themes!.data!.truncated, cut.themes!.data!.total.level2], [1, true, 2]);
  } finally { clean(ctx); }
});

test("同一批涨停股挂在两个题材下面只占一行；按地区圈的大名单不算主线、不进天梯，全部题材里照常查得到；开仓打分不受影响", async () => {
  const ctx = tmpCtx();
  const TWIN = "pt02GN0007", AREA = "pt02GN0008";
  const members: Record<string, string[]> = { ...MEMBERS, [TWIN]: MEMBERS[HOT]!.slice(0, 4), [AREA]: [...new Set([...MEMBERS[HOT]!, ...MEMBERS[COLD]!])] };
  const wide = assembleUniverse(PREV, `${PREV}T08:00:00.000Z`, [...BOARDS, board(TWIN, "热题材二", "concept"), board(AREA, "粤港澳自贸区", "concept")], new Map(Object.entries(members).map(([c, xs]) => [c, xs.map(mem)])), new Map(), CFG.universe);
  try {
    const base = await settled(ctx, deps());
    resetWatchThemes();
    const v = await settled(ctx, deps({ universe: wide }));
    assert.deepEqual(v.themes!.data!.level2.filter((t) => t.limit_up === 3).map((t) => t.name).sort(), ["热题材", "热题材二", "粤港澳自贸区"], "三个题材的涨停家数一样多，名单里都在");
    const names = (xs: { name: string; same?: string[] }[]) => xs.map((x) => [x.name, x.same ?? []]);
    assert.deepEqual(names(v.dragon!.data!.today.themes), [["热题材二", ["热题材"]]], "涨停一样多时，加权涨幅高的留下，另一个的名字写在它这一行");
    assert.deepEqual(names(v.dragon!.data!.prev!.themes), [["热题材二", ["热题材"]], ["冷题材", []]], "上一交易日的龙头池也一样并");
    assert.deepEqual(names(v.vane!.data!.strongest), [["热题材二", ["热题材"]]]);
    assert.deepEqual(v.gate!.data!.mainline.map((m) => m.name), ["热题材二"]);
    assert.deepEqual(v.ladder!.data!.rows.map((r) => r.name).sort(), ["热题材", "热题材二"], "天梯逐个列，只去掉大名单");
    assert.deepEqual([v.gate!.data!.read.score, v.gate!.data!.read.rules], [base.gate!.data!.read.score, base.gate!.data!.read.rules]);
  } finally { clean(ctx); }
});

test("上一交易日的记录里只有涨停股：看不出那天最强的是哪些题材，写明原因，不写成「昨日最强的 0 个题材」", async () => {
  const ctx = tmpCtx();
  try {
    const only: PanelDay = { date: PREV, note: "只有涨停股", rows: new Map([["sz000001", { zt: true, dt: false, boards: 2, pct: null, first_seal: "093500" }]]) };
    const w = (await settled(ctx, deps({ history: [only] }))).vane!.data!;
    assert.deepEqual([w.divergent, w.divergent_base_date], [[], PREV]);
    assert.match(w.divergent_reason!, /只有涨停股，看不出那天最强的是哪些题材/);
  } finally { clean(ctx); }
});

test("刚重启、涨停池头一次还在取：龙头和等级写「正在取」（重启前的读数接着用），不拿没有板数的顶上；真没取到才按没有板数的算", async () => {
  const ctx = tmpCtx();
  try {
    const ask = (ladders: BoardLadders, history = HISTORY) => settled(ctx, { ...deps({ history }), ladders: () => ladders });
    const first = await ask({ today: null, get: () => null, waiting: (d) => d === DAY });
    for (const b of [first.dragon, first.vane, first.ladder, first.gate, first.themes]) assert.deepEqual([b!.data, b!.reason], [null, "今天的涨停池正在取"]);
    // 今天的回来了，上一交易日没有收盘记录、那天的涨停池还在路上：也等一下
    const second = await ask({ today: LADDER, get: () => null, waiting: (d) => d === PREV }, []);
    assert.deepEqual([second.dragon!.data, second.dragon!.reason], [null, "上一交易日的涨停池正在取"]);
    // 有收盘记录就不等
    assert.ok((await ask({ today: LADDER, get: () => null, waiting: (d) => d === PREV })).dragon!.data!.prev);
    // 取过、没取到：照常算，不一直等
    assert.ok((await ask({ today: null, get: () => null, waiting: () => false })).dragon!.data);
  } finally { clean(ctx); }
});

test("后台中途重启：当天报过的「新题材」不再报一遍，龙头模式里「几点新进」照样写着", async () => {
  const ctx = tmpCtx();
  try {
    const quiet = THEMED.map((x) => ({ ...x, pct: 1, price: 10.1, high: 10.1 }));
    const run = async (hms: string, themed: MarketQuote[]) => (await settled(ctx, deps({ hms, themed, completed: at(hms).toISOString(), ladder: null }))).dragon!.data!.today.themes.map((x) => [x.name, x.limit_up, x.entered_at]);
    const news = () => loadEvents(ctx.dataRoot, DAY).filter((e) => e.kind === "new_theme").map((e) => e.ts);
    await run("10:00", quiet);
    assert.deepEqual(await run("10:05", THEMED), [["热题材", 3, "10:05"]]);
    assert.deepEqual(news(), ["10:05:00"]);
    resetWatchThemes();
    await run("10:20", quiet);
    assert.deepEqual(await run("10:30", THEMED), [["热题材", 3, "10:05"]], "回到前几名：还是今天第一次进来的那个时刻");
    assert.deepEqual(news(), ["10:05:00"]);
  } finally { clean(ctx); }
});

test("落盘只由负责的进程做：10:30 / 14:30 开仓判定定格（不回头重算、晚到的标 late）、每分钟一帧、事件流；不负责的进程一样都不写", async () => {
  const ctx = tmpCtx();
  try {
    const gateFile = path.join(ctx.dataRoot, "shortline", "gate", `${DAY}.json`);
    const notMine: string[] = [];
    await settled(ctx, deps({ owner: false, calls: notMine }));
    assert.deepEqual(notMine, [], "全市场读数在别的进程里备着:这个进程一样都不取(取了也出不来读数,只会多起取数进程)");
    assert.ok(!fs.existsSync(gateFile) && !fs.existsSync(replayFile(ctx.dataRoot, DAY)) && !fs.existsSync(eventsFile(ctx.dataRoot, DAY)) && !fs.existsSync(sealMinutesFile(ctx.dataRoot, DAY)), "持续监测在别的进程里跑时，这个进程只读不写");
    resetWatchThemes();

    // 测试里的题材最高只到 3 档（活跃）：把记事件的门槛降到 3 档，才有等级事件可看（默认 4 档强势起）
    await watchConfigAct(ctx, { action: "save", config: { events: { grade_min: 3 } } });
    const before = await settled(ctx, deps({ hms: "10:29" }));
    assert.deepEqual([before.gate!.data!.morning, before.gate!.data!.morning_reason, before.gate!.data!.closing_reason], [null, "10:30 定格，还没到", "14:30 定格，还没到"]);
    const pool = () => ({ watch: [{ code: "000003", name: "名03" }], holdings: [{ code: "600001", name: "名01" }] });
    const v1 = await settled(ctx, deps({ hms: "10:31", pool }));
    const m = v1.gate!.data!.morning!;
    assert.deepEqual([m.slot, m.target, m.clock, m.late, m.read.score], ["morning", "10:30", "10:31:00", false, v1.gate!.data!.read.score]);
    // 之后行情变了：定格的那份不动
    const worse = THEMED.map((x) => ({ ...x, pct: -5, price: 9.5, low: 9.5 }));
    const v2 = await settled(ctx, deps({ hms: "10:45", themed: worse, completed: `${DAY}T02:45:00.000Z` }));
    assert.notEqual(v2.gate!.data!.read.score, m.read.score);
    assert.deepEqual(v2.gate!.data!.morning, m, "10:30 的判定定格后不跟着变");
    const v3 = await settled(ctx, deps({ hms: "14:40", phase: "afternoon", themed: worse, completed: `${DAY}T06:40:00.000Z` }));
    assert.deepEqual([v3.gate!.data!.closing!.target, v3.gate!.data!.closing!.late, v3.gate!.data!.closing_reason], ["14:30", true, null], "晚了 10 分钟才算出来：照定格，标 late");
    assert.equal(fs.statSync(gateFile).mode & 0o777, 0o600);

    // 涨停股逐分钟封单金额：一分钟一行，追加写
    const seal = fs.readFileSync(sealMinutesFile(ctx.dataRoot, DAY), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { t: string; n: number; pool_date: string; rows: unknown[][] });
    assert.deepEqual(seal.map((x) => [x.t, x.n, x.pool_date]), [["10:29", 3, DAY], ["10:31", 3, DAY], ["10:45", 3, DAY], ["14:40", 3, DAY]]);
    assert.deepEqual(seal[0]!.rows, [["000001", 320_000_000, 3, "094000", "101500", 1], ["000002", null, 1, "093100", null, null], ["000003", null, 1, "100500", null, null]], "[代码, 封单金额(元), 连板数, 首封, 最后封板, 炸板次数]；源站没给封单金额、炸板次数（同花顺候补没有这一列）是 null，不是 0");
    assert.equal(appendSealMinute(ctx.dataRoot, "2026-10-13", "10:00", "x", LADDER), false, "涨停池不是这一天的不记");
    assert.equal(appendSealMinute(ctx.dataRoot, DAY, "10:00", "x", { ...LADDER, levels: [] }), false, "涨停池是空的不记");
    const none = freezeGate(ctx.dataRoot, "2026-10-13", "10:31:00", "x", { ...m.read, score: null }, CFG.gate);
    assert.equal(none.morning, undefined, "读数不够（没有分数）不定格");

    const frames = framesOf(ctx.dataRoot, DAY);
    assert.deepEqual(frames.map((x) => x.t), ["10:29", "10:31", "10:45", "14:40"], "一分钟一帧");
    const fr = frames[1]!;
    assert.deepEqual([fr.themes!.map((x) => [x.name, x.limit_up, x.grade]), fr.gate!.score, fr.breadth!.limit_up, fr.rebuilt], [[["甲行业", 3, 3], ["乙行业", 0, 1], ["热题材", 3, 3], ["冷题材", 0, 1]], m.read.score, 3, undefined]);
    assert.deepEqual(fr.flow, { net_in: [{ code: HOT, name: "热题材", net_yuan: 3_000_000 }], net_out: [{ code: COLD, name: "冷题材", net_yuan: -1_500_000 }], source: "tencent" }, "帧里写明是哪个源的资金流");
    assert.deepEqual(fr.dragon![0]!.leaders.map((x) => [x.code, x.roles.join()]), [["000001", "龙一"], ["000002", "龙二"]]);
    // 让面板原样重画的完整读数
    assert.deepEqual(fr.board, { breadth: null, themes: null, ranks: null, vane: null });
    assert.deepEqual(fr.board_ladder!.levels.map((lv) => [lv.boards, lv.stocks.map((s) => [s.code, s.pct, s.limit, s.first_seal])]), [[3, [["000001", 10, "up", "094000"]]], [1, [["000002", 10, "up", "093100"], ["000003", 10, "up", "100500"]]]]);
    assert.deepEqual(fr.pool, { personal: true, watch: [{ code: "000003", name: "名03", price: 11, pct: 10, limit: "up" }], holdings: [{ code: "600001", name: "名01", price: 9.7, pct: -3, limit: null }] });
    assert.deepEqual([fr.gate_read!.items.length, fr.gate_read!.open.items.length, fr.gate_read!.day.criteria.length, fr.gate_read!.rules.length], [6, 5, 5, 3]);
    assert.deepEqual([(fr.vane_today as { strongest: unknown[] }).strongest.length, (fr.dragon_today as { today: { themes: unknown[] } }).today.themes.length], [1, 1]);
    assert.doesNotMatch(JSON.stringify(frames), /shares|cost|market_value|pnl/, "帧里没有股数、成本、市值、盈亏");
    const got = await watchReplay(ctx, { date: DAY, time: "10:40" }) as { time: string; exact: boolean; alerts: unknown[]; events: { kind: string }[]; auction: unknown };
    assert.deepEqual([got.time, got.exact, got.alerts, got.auction], ["10:31", false, [], null]);

    // 事件：第一轮只记状态；题材 10:45 掉档时还没稳住，不记；到 14:40 一直在低档，记一条
    const ev = await watchEvents(ctx.dataRoot, DAY);
    assert.deepEqual(ev.map((e) => [e.kind, e.ts.slice(0, 5), e.msg]), [["grade", "14:40", "题材「热题材」掉出活跃，现在 1 档（沉寂）"]]);
    assert.deepEqual(got.events, [], "10:31 那一帧之前还没有事件");
    assert.equal((await watchReplay(ctx, { date: DAY, time: "14:40" }) as typeof got).events.length, 1);
  } finally { clean(ctx); }
});

test("后台刚启动、连板梯队还没取到：题材先被压在低档，梯队到了一起升上去，这不是盘面变了，不记事件", async () => {
  const ctx = tmpCtx();
  try {
    // 强势只看最高板（持续天数够不着）：没有梯队就到不了
    await watchConfigAct(ctx, { action: "save", config: { grades: { rules: [
      { grade: 4, label: "强势", min_limit_up: 3, min_highest: 3, min_persist: 99 },
      { grade: 3, label: "活跃", min_limit_up: 3, min_highest: 1, min_persist: 1 },
      { grade: 2, label: "零星", min_limit_up: 1, min_highest: 1, min_persist: 0 },
    ] } } });
    const gradeOf = (v: Awaited<ReturnType<typeof settled>>) => v.themes!.data!.level2.find((t) => t.name === "热题材")!.grade;
    const early = await settled(ctx, deps({ hms: "10:40", ladder: null, completed: `${DAY}T02:40:00.000Z` }));
    const later = await settled(ctx, deps({ hms: "10:41", completed: `${DAY}T02:41:00.000Z` }));
    assert.deepEqual([gradeOf(early), gradeOf(later)], [3, 4], "梯队到了，最高板有了数，档位才上来");
    const told = async () => (await watchEvents(ctx.dataRoot, DAY)).filter((e) => e.kind === "grade").map((e) => e.msg);
    assert.deepEqual(await told(), []);
    // 之后真掉下来的照常记（稳住 2 分钟）
    const fell = THEMED.map((x) => (x.symbol === "sz000003" ? q("sz000003", 5) : x));
    await settled(ctx, deps({ hms: "10:43", themed: fell, completed: `${DAY}T02:43:00.000Z` }));
    await settled(ctx, deps({ hms: "10:46", themed: fell, completed: `${DAY}T02:46:00.000Z` }));
    assert.deepEqual(await told(), ["题材「热题材」掉出强势，现在 2 档（零星）"]);
  } finally { clean(ctx); }
});

test("「跌停家数增加」不数 ST：和页面最上面那一排（东财跌停池，不含 ST）是同一个数", async () => {
  const ctx = tmpCtx();
  try {
    const limits = (n: number, st: number) => [...THEMED,
      ...Array.from({ length: n }, (_, i) => q(`sz2${String(i).padStart(5, "0")}`, -10)),
      ...Array.from({ length: st }, (_, i) => q(`sz3${String(i).padStart(5, "0")}`, -10, { name: `*ST甲${i}` }))];
    const run = (hms: string, themed: MarketQuote[]) => settled(ctx, deps({ hms, themed, completed: `${DAY}T02:${hms.slice(3)}:00.000Z` }));
    const told = async () => (await watchEvents(ctx.dataRoot, DAY)).filter((e) => e.kind === "market").map((e) => e.msg);
    await run("10:40", limits(2, 0));
    await run("10:41", limits(3, 9));
    assert.deepEqual(await told(), [], "多出来的 9 只是 ST：不算");
    const v = await run("10:42", limits(8, 9));
    assert.deepEqual(await told(), ["跌停家数 2 分钟内增加 6 家，现在 8 家"]);
    assert.equal(v.gate!.data!.breadth!.limit_down, 17, "开仓读数和回测同口径，照旧含 ST");
  } finally { clean(ctx); }
});

test("事件里的涨跌停家数就是指标带那一份：正在开合的几只，自己按现价数会多出来；那份停了才自己数，换数法时不报突变", async () => {
  const ctx = tmpCtx();
  try {
    const down = (n: number) => [...THEMED, ...Array.from({ length: n }, (_, i) => q(`sz2${String(i).padStart(5, "0")}`, -10))];
    // 后台盯盘名单推着的那份（东财跌停池，只算封住的）
    const strip = (hms: string, limit_down: number) => {
      const at = Date.parse(`${DAY}T${hms}+08:00`), file = liveWatchFile(ctx.dataRoot);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ at, day: DAY, identity: "", view: { live_now: { counts: { limit_up: 24, limit_down }, at: new Date(at).toISOString() } } }));
    };
    const run = (hms: string, themed: MarketQuote[]) => settled(ctx, deps({ hms, themed, completed: `${DAY}T02:${hms.slice(3)}:00.000Z` }));
    const told = async () => (await watchEvents(ctx.dataRoot, DAY)).filter((e) => e.kind === "market").map((e) => e.msg);
    strip("10:39:50", 23); await run("10:40", down(26));
    strip("10:40:50", 26); await run("10:41", down(32));
    assert.deepEqual(await told(), [], "指标带只多了 3 家：不报「增加 6 家」");
    strip("10:41:50", 29); await run("10:42", down(32));
    assert.deepEqual(await told(), ["跌停家数 2 分钟内增加 6 家，现在 29 家"], "报的就是指标带上那个数");
    // 那份停在 10:41:50：四分钟后改成自己数，36 比 29 多出来的不是突变
    await run("10:46", down(36));
    await run("10:47", down(36));
    assert.equal((await told()).length, 1);
  } finally { clean(ctx); }
});

test("收盘竞价才封回的连板股：涨停池还没补上它时，按上一交易日的板数接着数；池子定稿后按定稿的再记一遍", async () => {
  const ctx = tmpCtx();
  try {
    const dayFile = path.join(ctx.dataRoot, "shortline", "theme-days", `${DAY}.json`);
    const read = () => { const j = JSON.parse(fs.readFileSync(dayFile, "utf8")) as { final: boolean; rows: Record<string, unknown[]> }; return [j.final, j.rows.sh600002, j.rows.sz000005, j.rows.sh600003, j.rows.sz000001]; };
    // sh600002 昨天首板、今天 15:00 封回；sz000005 昨天没涨停；sh600003 是 ST；三只都不在涨停池里
    const themed = [q("sz000001", 10), q("sz000002", 10), q("sz000003", 10), q("sz000004", -2), q("sz000005", 10), q("sh600001", -3), q("sh600002", 10), q("sh600003", 10, { name: "*ST丙" }), q("sh600004", -2)];
    const history = [HISTORY[0]!, histDay(PREV, { sz000001: 2, sz000002: 1, sh600002: 1, sh600003: 6 })];
    const run = (hms: string, ladder: LadderDay) => shortlineWatchThemes(ctx, true, {}, signal, deps({ hms, phase: "closed", completed: `${DAY}T07:06:00.000Z`, themed, ladder, history }));
    await run("15:07", LADDER);
    assert.deepEqual(read(), [false, [1, 0, 2, 10, null], [1, 0, 1, 10, null], [1, 0, 1, 10, null], [1, 0, 3, 10, "094000"]]);
    // 收盘了(settled)还不算定稿:15:05 到 17:00 之间上游还在改池子
    await run("16:30", { ...LADDER, settled: true });
    assert.equal(read()[0], false, "没定稿前不反复写，也不标成定稿");
    const late = { ...LADDER, settled: true, final: true, total: 4, levels: [...LADDER.levels, { boards: 2, stocks: [lstock("600002", 2, "150000")] }] };
    await run("17:05", late);
    assert.deepEqual(read(), [true, [1, 0, 2, 10, "150000"], [1, 0, 1, 10, null], [1, 0, 1, 10, null], [1, 0, 3, 10, "094000"]]);
    // 家数一只没变，只是到了定稿时刻：同一轮扫描也要重记一遍，标成定稿
    fs.writeFileSync(dayFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(dayFile, "utf8")), final: false }));
    resetWatchThemes();
    await run("16:40", { ...late, final: false });
    assert.equal(read()[0], false);
    await run("17:12", late);
    assert.equal(read()[0], true);
  } finally { clean(ctx); }
});

test("收盘后：记一份当天的涨跌停记录供以后回算；名单过期了说明；没定格的开仓判定不拿收盘读数补；竞价榜按候选名单补算一次并落盘", async () => {
  const ctx = tmpCtx();
  const calls: string[] = [];
  try {
    const closed = { hms: "15:30", phase: "closed" as Phase, completed: `${DAY}T07:06:00.000Z`, ladder: { ...LADDER, settled: true, final: true }, calls };
    const dayFile = path.join(ctx.dataRoot, "shortline", "theme-days", `${DAY}.json`);
    // 14:59 开扫、15:00 以后才扫完的那一轮,里面还是收盘集合竞价撮合之前的价:不拿它记收盘
    const v0 = await shortlineWatchThemes(ctx, true, {}, signal, deps({ ...closed, completed: `${DAY}T07:00:20.000Z`, from: `${DAY}T06:59:40.000Z` }));
    assert.match(v0.auction!.reason!, /没有定格的竞价榜，正在按候选名单补算/);
    await settleWatchThemes(ctx);
    assert.equal(fs.existsSync(dayFile), false, "跨着 15:00 的那一轮不记");
    // 15:01 开扫的也不算:定稿时刻(15:05)以后开扫的才记
    await shortlineWatchThemes(ctx, true, {}, signal, deps({ ...closed, completed: `${DAY}T07:01:30.000Z`, from: `${DAY}T07:01:00.000Z` }));
    assert.equal(fs.existsSync(dayFile), false, "定稿时刻之前开扫的不记");
    const v = await shortlineWatchThemes(ctx, true, {}, signal, deps(closed));
    assert.deepEqual([v.universe.stale, v.universe.reason], [true, `名单还是 ${PREV} 的`], "收盘后名单还是昨天的：标出来");
    assert.deepEqual([v.gate!.data!.morning, v.gate!.data!.morning_reason], [null, "10:30 那一刻程序没在运行（或读数不够），没有定格；不拿现在的读数补"]);
    assert.equal(v.ladder!.data!.settled, true);
    const a = v.auction!.data!;
    assert.deepEqual([a.stage, a.rebuilt, a.rows.length, a.rows[0]!.rank, a.rows[0]!.unmatched_buy_lot], ["fixed", true, 50, 1, null]);
    assert.match(a.basis, /补算/);
    assert.equal(readAuction(ctx.dataRoot, DAY)!.rebuilt, true);
    assert.ok(calls.filter((c) => c === "tx_auction_open").length >= 4, "候选 240 只分 60 只一批");

    const rec = JSON.parse(fs.readFileSync(dayFile, "utf8")) as { date: string; rows: Record<string, unknown[]> };
    assert.deepEqual([rec.date, rec.rows.sz000001, rec.rows.sh600001, Object.keys(rec.rows).length], [DAY, [1, 0, 3, 10, "094000"], [0, 0, 0, -3, null], 1109]);
    assert.equal((rec as { final?: boolean }).final, true);
    const days = historyDays(ctx, "2026-10-13", 10);
    assert.deepEqual([days.map((x) => x.date), days[0]!.rows.get("sz000001")], [[DAY], { zt: true, dt: false, boards: 3, pct: 10, first_seal: "094000" }], "下一个交易日就能拿它回算");
    assert.deepEqual(historyDays(ctx, DAY, 10), [], "只取这一天之前的");
    assert.equal(framesOf(ctx.dataRoot, DAY).length, 0, "收盘后不再落帧");
    assert.deepEqual(await watchEvents(ctx.dataRoot, DAY), [], "收盘后不出事件");
  } finally { clean(ctx); }
});

test("收盘后头几分钟接着取指数和资金流，不停在撮合之前的数上；15:08 起才放慢", async () => {
  const ctx = tmpCtx();
  try {
    const seen: string[] = [];
    const INDEX_ENV = { status: "ok", evidence: Object.entries({ security_name: "上证指数", price: 3557.74, change_pct: -0.72 }).map(([field, value]) => ({ record_key: "sh000001", field, value })) };
    const step = async (hms: string) => {
      const d = deps({ hms, phase: hms < "15:00" ? "closing_auction" : "closed" });
      const fetch: ThemesDeps["fetch"] = (c, req) => {
        const name = req.endpoint === "tx_board_rank" ? "板块" : req.endpoint === "tx_quotes_batch" ? "指数" : null;
        if (name) seen.push(`${name} ${(req.consistency as { mode?: string } | undefined)?.mode ?? "存着的"}`);
        return name === "指数" ? Promise.resolve({ envelope: INDEX_ENV } as never) : d.fetch!(c, req);
      };
      const v = await shortlineWatchThemes(ctx, true, {}, signal, { ...d, fetch });
      await settleWatchThemes(ctx);
      const got = seen.splice(0).sort();
      return [...got, v.poll_ms / 1000];
    };
    await step("14:59");
    assert.deepEqual(await step("15:01"), ["指数 fresh", "板块 fresh", 60], "原来要等到 15:09");
    assert.deepEqual(await step("15:07"), ["指数 fresh", "板块 fresh", 60]);
    assert.deepEqual(await step("15:09"), [120], "收盘价齐了，放慢到 10 分钟");
    assert.deepEqual(await step("15:18"), ["指数 存着的", "板块 fresh", 120]);
  } finally { clean(ctx); }
});

test("取数失败：第一次就没取到只写原因；取到过再失败留着旧数据并标 stale；源站给的不是今天的资金流不拿来用", async () => {
  const ctx = tmpCtx();
  try {
    let mode: "down" | "ok" | "old" = "down";
    const d = deps();
    d.fetch = fakeFetch([], { tx_board_rank: () => {
      if (mode === "down") throw new Error("HTTP 502");
      return env({ boards: BOARDS, source_time: mode === "old" ? "20261009150000" : `${YMD}103000`, totals: {}, got: {} });
    } });
    let now = at("10:31").getTime();
    d.clock = () => new Date(now);
    const v1 = await settled(ctx, d);
    assert.deepEqual([v1.flow!.data, v1.flow!.stale], [null, false]);
    assert.match(v1.flow!.reason!, /HTTP 502/);
    assert.ok(v1.themes!.data, "资金流没取到不耽误题材榜");
    mode = "ok"; now += 40_000;
    const v2 = await settled(ctx, d);
    assert.deepEqual([v2.flow!.data!.net_in.length, v2.flow!.reason, v2.flow!.stale], [1, null, false]);
    mode = "down"; now += 40_000;
    const v3 = await settled(ctx, d);
    assert.deepEqual([v3.flow!.data!.net_in.length, v3.flow!.stale], [1, true], "留着上一份");
    assert.match(v3.flow!.reason!, /HTTP 502/);
    resetWatchThemes(); mode = "old";
    const v4 = await settled(ctx, d);
    assert.equal(v4.flow!.data, null);
    assert.match(v4.flow!.reason!, new RegExp(`^腾讯：源站给的是 ${PREV} 的板块资金流，不是 ${DAY} 的，先不用；东财：`), "自动时两家的原因都写，腾讯在前");
    resetWatchThemes();
    const alt = await settled(ctx, deps(), { parts: ["flow"], flow_source: "eastmoney" });
    assert.equal(alt.flow!.data, null);
    assert.match(alt.flow!.reason!, /测试里没有这个端点|没取到/, "备用源没取到：写原因，不退回腾讯冒充");
    await assert.rejects(shortlineWatchThemesAct(ctx, { action: "poll", flow_source: "别的" }, signal, deps()), (e: unknown) => e instanceof ServiceError && /flow_source 只能是/.test(e.message));
    await assert.rejects(shortlineWatchThemesAct(ctx, { action: "别的" }, signal, deps()), (e: unknown) => e instanceof ServiceError && /poll、detail、details 或 stocks/.test(e.message));
  } finally { clean(ctx); }
});

// ---------------------------------------------------------------- 点开题材 / 个股

test("点开一个题材：成分股分有地位 / 其他两组，分时、日 K、分钟资金流、逐日历史；点开一只票：所属题材、带均价线的分时、日 K", async () => {
  const ctx = tmpCtx();
  try {
    const d = deps();
    await settled(ctx, d);
    const t = await shortlineWatchThemesAct(ctx, { action: "detail", kind: "theme", code: HOT }, signal, d) as ThemeDetail;
    assert.deepEqual([t.name, t.def.kind, t.def.parent_name, t.def.members, t.stat!.limit_up], ["热题材", "concept", "甲行业", 5, 3]);
    assert.deepEqual(t.members!.ranked.map((m) => [m.code, m.roles.join(), m.facts]), [
      ["000001", "龙一", ["题材内最高板（3 板）", "近 10 日涨停 2 次，题材内最多", "今日涨幅第一"]], ["000002", "龙二", ["近 10 日涨停 2 次，题材内最多", "今日首封最早（09:31:00）"]]]);
    assert.deepEqual(t.members!.others.map((m) => [m.code, m.pct, m.limit]), [["000003", 10, "up"], ["000004", -2, null], ["600001", -3, null]]);
    assert.deepEqual([t.minute!.source, t.minute!.points.length, t.minute!.points.at(-1), t.minute_reason], ["腾讯板块指数（腾讯编的指数，不是成分股流通市值加权）", 61, { time: "10:30", price: 106, pct: 6 }, null]);
    assert.deepEqual([t.kline!.bars.length, t.fund!.points.at(-1)!.main_net_yuan, t.history.map((h) => [h.date, h.limit_up, h.grade])], [2, 900, [["2026-10-08", 2, 2], [PREV, 2, 2]]]);

    const s = await watchDetail(ctx, { kind: "stock", code: "000001" }, signal, d) as StockDetail;
    assert.deepEqual([s.name, s.quote!.price, s.quote!.pct, s.quote!.limit, s.quote!.amount_yuan], ["名01", 11, 10, "up", 10_000_000]);
    assert.deepEqual(s.themes.map((x) => [x.name, x.level, x.grade]), [["甲行业", 1, 3], ["热题材", 2, 3]]);
    assert.deepEqual([s.minute!.points[0], s.kline!.source], [{ time: "09:30", price: 100, pct: 0, avg: 100 }, "腾讯日线（前复权）"]);

    const down = { ...d, fetch: fakeFetch([], { tx_board_series: () => ({ envelope: { status: "failed", errors: [{ error: "源站 501" }] } }) }) };
    const bad = await watchDetail(ctx, { kind: "theme", code: COLD }, signal, down) as ThemeDetail;
    assert.deepEqual([bad.minute, bad.kline, bad.fund, bad.members!.total], [null, null, null, 5]);
    assert.ok(bad.minute_reason && bad.kline_reason && bad.fund_reason, "序列没取到：三条线各写原因，成分股照给");
    await assert.rejects(watchDetail(ctx, { kind: "theme", code: "pt02GN9999" }, signal, d), (e: unknown) => e instanceof ServiceError && e.code === "not_found");
    await assert.rejects(watchDetail(ctx, { kind: "theme", code: "000001" }, signal, d), (e: unknown) => e instanceof ServiceError && /pt 开头/.test(e.message));
    await assert.rejects(watchDetail(ctx, { kind: "stock", code: "abc" }, signal, d), (e: unknown) => e instanceof ServiceError && /6 位股票代码/.test(e.message));
    await assert.rejects(watchDetail(ctx, { kind: "别的", code: "000001" }, signal, d), (e: unknown) => e instanceof ServiceError && /theme 或 stock/.test(e.message));
  } finally { clean(ctx); }
});

// ---------------------------------------------------------------- 持仓（只在本机）

test("持仓管理读数：题材环境、健康分、事实标签、总仓位汇总；标 local_only；状态变化的事件只存在使用者自己的不外传文档里，不进公共事件、回放", async () => {
  const ctx = tmpCtx();
  try {
    assert.deepEqual([(await positionsRead(ctx)).reason, (await positionsRead(ctx)).local_only, (await positionsRead(ctx)).privacy], ["没有持仓", true, POSITIONS_PRIVACY]);
    await ledgerUpsert(ctx, { kind: "position", record: { symbol: "000001", name: "名01", shares: 1000, cost: 8 } });
    await ledgerUpsert(ctx, { kind: "position", record: { symbol: "600002", name: "名02", shares: 500, cost: 12 } });
    assert.match((await positionsRead(ctx)).reason!, /还没有今天的题材读数/);
    assert.deepEqual((await positionsRead(ctx)).rows, [], "没有读数时不列一排 0");

    const d = deps();
    const v = await shortlineWatchPositionsAct(ctx, { action: "poll" }, signal, d);
    assert.deepEqual([v.local_only, v.quote_day, v.reason], [true, DAY, null]);
    const [a, b] = v.rows;
    assert.deepEqual([a!.code, a!.pct, a!.pnl_pct, a!.market_value_yuan, a!.day_pnl_yuan, a!.weight_pct], ["000001", 10, 37.5, 11_000, 1000, 69.62]);
    assert.deepEqual([a!.theme!.name, a!.theme!.grade, a!.other_themes], ["热题材", 3, ["甲行业"]]);
    assert.deepEqual(a!.health.tags, ["此刻在涨停价", "所属题材今日涨停 3 只"]);
    assert.deepEqual([b!.code, b!.theme!.name, b!.health.tags], ["600002", "冷题材", ["跌破开盘价"]]);
    assert.ok(a!.health.score! > b!.health.score!);
    assert.deepEqual([v.summary!.count, v.summary!.priced, v.summary!.market_value_yuan, v.summary!.day_pnl_yuan, v.summary!.day_pnl_pct], [2, 2, 15_800, 800, 5.33]);
    assert.deepEqual(v.summary!.by_theme.map((x) => [x.name, x.weight_pct, x.count]), [["热题材", 69.62, 1], ["冷题材", 30.38, 1]]);
    assert.match(v.notes.join(), /不是占总资产的仓位.*不是操作建议/);
    assert.deepEqual(await watchEvents(ctx.dataRoot, DAY), [], "第一轮只记下状态");

    // 000001 开板回落到均价下方：多了「跌破分时均价」「跌破开盘价」两条
    const fell = THEMED.map((x) => (x.symbol === "sz000001" ? q("sz000001", -1, { high: 11, volume: 10_000_000 / (10.5 * 100) }) : x));
    const d2 = deps({ themed: fell, completed: `${DAY}T02:40:00.000Z`, hms: "10:41" });
    await shortlineWatchPositionsAct(ctx, { action: "poll" }, signal, d2);
    const ev = (await watchEvents(ctx.dataRoot, DAY)).filter((e) => e.kind === "position");
    assert.deepEqual(ev.map((e) => [e.msg, e.personal, e.ts]).sort(), [["持仓 名01：跌破分时均价", true, "10:41:00"], ["持仓 名01：跌破开盘价", true, "10:41:00"]]);
    assert.ok(!fs.existsSync(eventsFile(ctx.dataRoot, DAY)) || !/持仓/.test(fs.readFileSync(eventsFile(ctx.dataRoot, DAY), "utf8")), "持仓事件不进公共事件文件");
    assert.equal(docKind(PERSONAL_KIND).sealed, true);
    assert.deepEqual((await userStore(ctx.dataRoot).docs.list(PERSONAL_KIND)).map((x) => x.id), [DAY], "持仓那一类按天一份");
    assert.ok(!fs.existsSync(replayFile(ctx.dataRoot, DAY)) || !/持仓|personal/.test(fs.readFileSync(replayFile(ctx.dataRoot, DAY), "utf8")), "持仓事件不进回放帧");
    assert.ok(!(await watchReplay(ctx, { date: DAY, time: "14:40" }) as { events?: { kind: string }[] }).events?.some((x) => x.kind === "position"), "回放视图不带持仓事件");
    await assert.rejects(shortlineWatchPositionsAct(ctx, { action: "别的" }, signal, d), (e: unknown) => e instanceof ServiceError);
    for (const f of fs.readdirSync(path.join(ctx.dataRoot, "shortline"), { recursive: true }) as string[]) {
      const p = path.join(ctx.dataRoot, "shortline", f);
      if (fs.statSync(p).isFile()) assert.doesNotMatch(fs.readFileSync(p, "utf8"), /market_value|day_pnl|pnl_pct|"shares"|"cost"/, `${f} 里没有持仓金额`);
    }
  } finally { clean(ctx); }
});

test("持仓状态按数据目录分别记：两个使用者交替轮询，各自的状态变化照样记成事件", async () => {
  const a = tmpCtx(), b = tmpCtx();
  try {
    for (const ctx of [a, b]) await ledgerUpsert(ctx, { kind: "position", record: { symbol: "000001", name: "名01", shares: 1000, cost: 8 } });
    await shortlineWatchPositionsAct(a, { action: "poll" }, signal, deps());
    await shortlineWatchPositionsAct(b, { action: "poll" }, signal, deps());
    const fell = THEMED.map((x) => (x.symbol === "sz000001" ? q("sz000001", -1, { high: 11, volume: 10_000_000 / (10.5 * 100) }) : x));
    const d2 = deps({ themed: fell, completed: `${DAY}T02:40:00.000Z`, hms: "10:41" });
    await shortlineWatchPositionsAct(a, { action: "poll" }, signal, d2);
    await shortlineWatchPositionsAct(b, { action: "poll" }, signal, d2);
    for (const ctx of [a, b]) {
      assert.deepEqual((await watchEvents(ctx.dataRoot, DAY)).filter((e) => e.kind === "position").map((e) => e.msg).sort(), ["持仓 名01：跌破分时均价", "持仓 名01：跌破开盘价"]);
    }
  } finally { clean(a); clean(b); }
});

test("🔴 持仓读数不进 AI：助手工具、MCP、对话、页面上下文这些源码都不引用持仓模块、不能按名字跑视图", () => {
  const src = path.join(process.cwd(), "src");
  const files = (fs.readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith(".ts")).map((f) => f.split(path.sep).join("/"));
  const aiSide = files.filter((f) => /(^|\/)(assistant|mcp|chat|light_chat|page_context|agent_runner|local_agent|guided|debate|ingest_tools|knowledge|retrieval)[^/]*\.ts$/.test(f) || f.startsWith("engines/"));
  assert.ok(aiSide.length >= 10 && aiSide.includes("mcp.ts") && aiSide.includes("assistant_tools_mcp.ts") && aiSide.includes("chat.ts"), "扫到了助手这一侧的源码");
  for (const f of aiSide) {
    const text = fs.readFileSync(path.join(src, f), "utf8");
    assert.doesNotMatch(text, /watch_positions|shortline_watch_positions|positionsRead/, `${f} 不能碰持仓读数`);
    assert.doesNotMatch(text, /\brunView(Action)?\b|from "\.\/views\.ts"|from "\.\.\/views\.ts"/, `${f} 不能按名字跑页面视图（视图只给页面的 HTTP 路由用）`);
  }
  const users = files.filter((f) => /watch_positions/.test(fs.readFileSync(path.join(src, f), "utf8")));
  assert.deepEqual(users.sort(), ["finance/shortline/register.ts", "finance/shortline/watch_positions.ts", "finance/shortline/watch_themes.ts"], "持仓模块只被视图登记引用（watch_themes 只是文件头注释里提到）");
  const callers = files.filter((f) => f !== "views.ts" && /\brunView(Action)?\(/.test(fs.readFileSync(path.join(src, f), "utf8")));
  assert.deepEqual(callers, ["routes/records.ts"], "按名字跑视图的只有页面的 HTTP 路由");
});

// ---------------------------------------------------------------- 名单构建

test("题材名单构建：板块榜 + 分批取成分股，按行情时间的日期落盘；成分股取到不足八成不落盘、留着上一份并记下原因", async () => {
  const ctx = tmpCtx();
  try {
    const calls: string[] = [];
    const r = await buildUniverse(ctx, signal, fakeFetch(calls) as never, () => at("15:10"));
    assert.deepEqual([r.universe.date, r.universe.counts, r.universe.excluded.map((e) => e.name)], [DAY, { level1: 2, level2: 2, industry2: 0, concept: 2, stocks: 9 }, ["融资融券"]]);
    assert.deepEqual(calls, ["tx_board_rank", "tx_board_members"], "不当题材的概念不去取成分股");
    assert.deepEqual(readUniverse(ctx.dataRoot, DAY)!.themes.map((t) => t.code), [L1A, L1B, HOT, COLD]);
    assert.equal(fs.statSync(universeFile(ctx.dataRoot, DAY)).mode & 0o777, 0o600);
    assert.equal(latestUniverse(ctx.dataRoot, "2026-10-11"), null, "只用不晚于那一天的名单");
    assert.equal(latestUniverse(ctx.dataRoot, "2026-10-13")!.date, DAY);

    const half = fakeFetch([], { tx_board_members: (args) => env({ boards: (args.codes as string[]).map((code, i) => (i < 2 ? { code, total: 5, members: MEMBERS[code]!.map(mem) } : { code, total: 0, members: [], error: "超时" })) }),
      tx_board_rank: () => env({ boards: BOARDS, source_time: "20261013150000", totals: {}, got: {} }) });
    await assert.rejects(buildUniverse(ctx, signal, half as never), /成分股只取到 2\/4 个板块，这次不落盘/);
    assert.equal(readUniverse(ctx.dataRoot, "2026-10-13"), null);
    assert.equal(kickUniverse(ctx, half as never), true);
    assert.equal(kickUniverse(ctx, half as never), false, "正在取就不重复发起");
    await settleUniverse(ctx);
    assert.match(universeError(ctx)!, /这次不落盘/);
    assert.equal(kickUniverse(ctx, fakeFetch() as never), false, "失败后 10 分钟内不重试");
    assert.equal(kickUniverse(ctx, fakeFetch() as never, Date.now() + 11 * 60_000), true);
    await settleUniverse(ctx);
    assert.equal(universeError(ctx), null);
    await assert.rejects(buildUniverse(ctx, signal, fakeFetch([], { tx_board_rank: () => env({ boards: BOARDS, source_time: "", totals: {}, got: {} }) }) as never), /不知道这份名单是哪天的/);
  } finally { clean(ctx); }
});

test("一份题材名单都没有时（第一次打开盯盘）按「当场点开」的档取；已经有一份的，换新名单照常排队", async () => {
  const ctx = tmpCtx();
  try {
    const lanes: string[] = [];
    const inner = fakeFetch() as unknown as (...a: unknown[]) => Promise<unknown>;
    const spy = (...a: unknown[]) => { lanes.push(currentFetchPriority()); return inner(...a); };
    const build = async () => {
      lanes.length = 0;
      assert.equal(withFetchPriority("user", () => kickUniverse(ctx, spy as never)), true);
      await settleUniverse(ctx);
      return [...new Set(lanes)];
    };
    assert.deepEqual(await build(), ["interactive"], "板块榜和每一批成分股都按这一档");
    assert.equal(latestUniverse(ctx.dataRoot)!.date, DAY);
    assert.deepEqual(await build(), ["user"]);
  } finally { clean(ctx); }
});

// ---------------------------------------------------------------- 回填

test("回放回填：用板块分时、分钟资金流和涨停池首封时间拼出逐分钟的帧，标 rebuilt 和哪些是近似；已有的帧不覆盖；只能回填最近一个交易日", async () => {
  const ctx = tmpCtx();
  try {
    assert.deepEqual([replayMinutes().length, replayMinutes()[0], replayMinutes()[1], replayMinutes()[121], replayMinutes()[122], replayMinutes().at(-1)], [243, "09:25", "09:30", "11:30", "13:00", "15:00"]);
    const u = universe(DAY);
    const ser = (code: string) => ({ code, errors: {}, minute: { date: DAY, prev_close: 100, points: [{ time: "09:30", price: 101 }, { time: "10:00", price: 103 }] }, fund: { date: DAY, points: [{ time: "09:30", main_net_yuan: 5 }, { time: "10:00", main_net_yuan: code === COLD ? -9 : 9 }] } });
    const frames = rebuildFrames({ day: DAY, u, themes: u.themes, series: new Map(u.themes.map((t) => [t.code, ser(t.code)])), indices: new Map([["sh000001", ser("sh000001")]]),
      stocks: [{ code: "000001", name: "名01", boards: 3, first_seal: "094000", tags: ["热题材"] }, { code: "000002", name: "名02", boards: 1, first_seal: "093100", tags: ["热题材概念", "另一个"] }, { code: "000003", name: "名03", boards: 1, first_seal: null, tags: [] }],
      lines: [{ tag: "热题材", tags: ["热题材", "热题材概念"], event: false }, { tag: "另一个", tags: ["另一个"], event: false }],
      persist: new Map([[HOT, 2]]), builtAt: "2026-10-12T08:00:00.000Z" }, CFG);
    const by = new Map(frames.map((f) => [f.t, f]));
    const hot = (t: string) => by.get(t)!.themes!.find((x) => x.code === HOT)!;
    assert.deepEqual([hot("09:25").pct, hot("09:25").limit_up, hot("09:30").pct, hot("09:31").limit_up, hot("09:45").limit_up, hot("09:45").grade, hot("10:00").pct], [null, 0, 1, 1, 2, 2, 3], "涨停家数按首封时间累计；没有首封时间的不算");
    assert.deepEqual([hot("09:45").limit_down, hot("09:45").up_ratio], [null, null], "回填拿不到的读数是空，不是 0");
    const f = by.get("10:00")!;
    assert.deepEqual([f.rebuilt, f.breadth, f.ranks, f.gate, f.board, f.pool], [true, null, null, null, undefined, undefined]);
    assert.equal(f.approx!.length, 3);
    assert.deepEqual([f.indices![0], f.flow, f.theme_limits], [{ symbol: "sh000001", name: "上证指数", price: 103, pct: 3 }, { net_in: [{ code: HOT, name: "热题材", net_yuan: 9 }], net_out: [{ code: COLD, name: "冷题材", net_yuan: -9 }] }, [{ tag: "热题材", limit_up: 2, highest: 3 }, { tag: "另一个", limit_up: 1, highest: 1 }]]);
    assert.deepEqual(f.dragon, [{ code: HOT, name: "热题材", limit_up: 2, leaders: [{ code: "000001", name: "名01", roles: ["龙一"], boards: 3, pct: null }, { code: "000002", name: "名02", roles: ["龙二"], boards: 1, pct: null }] }]);

    fs.mkdirSync(path.dirname(universeFile(ctx.dataRoot, DAY)), { recursive: true });
    fs.writeFileSync(universeFile(ctx.dataRoot, DAY), JSON.stringify(u));
    const fetch = fakeFetch([], { cn_shortline_board_ladder: () => env({ date: DAY, prev_date: null, settled: true, ladder: { available: true, reason_available: true, levels: [{ boards: 3, stocks: [{ code: "000001", name: "名01", boards: 3, first_seal: "094000", tags: ["热题材"] }] }] } }) });
    await assert.rejects(replayBackfill(ctx, { action: "backfill", date: PREV }, signal, { fetch }), (e: unknown) => e instanceof ServiceError && /只能回填最近一个交易日（2026-10-12）/.test(e.message));
    await assert.rejects(replayBackfill(ctx, { action: "别的" }, signal, { fetch }), (e: unknown) => e instanceof ServiceError);
    const keep: ReplayFrame = { ...frames[5]!, rebuilt: undefined, approx: undefined, gate: { score: 61, band_label: "活跃", verdict_label: "多（按规则）" } };
    fs.mkdirSync(path.dirname(replayFile(ctx.dataRoot, DAY)), { recursive: true });
    fs.writeFileSync(replayFile(ctx.dataRoot, DAY), `${JSON.stringify(keep)}\n`);
    const r = await replayBackfill(ctx, { action: "backfill" }, signal, { fetch, now: () => at("16:00") });
    assert.deepEqual([r.date, r.written, r.kept, r.themes, r.limit_ups], [DAY, 242, 1, 4, 1]);
    assert.match(r.notes.join(), /手上没有当天的题材聚合.*已经有帧的分钟没有覆盖/);
    const saved = framesOf(ctx.dataRoot, DAY);
    assert.deepEqual(saved.find((x) => x.t === "10:00")!.theme_limits, [{ tag: "热题材", limit_up: 1, highest: 3 }]);
    assert.deepEqual([saved.length, saved.find((x) => x.t === keep.t)!.gate!.score, saved.filter((x) => x.rebuilt).length], [243, 61, 242], "盘中实录的那一帧留着");
    await assert.rejects(replayBackfill(ctx, { action: "backfill" }, signal, { fetch: fakeFetch([], { tx_board_series: () => ({ envelope: { status: "failed" } }) }) }), (e: unknown) => e instanceof ServiceError && /指数分时没取到/.test(e.message));
  } finally { clean(ctx); }
});

test("页面点回填：请求马上回「正在回填」、不等取数；连点几次只做一份；做完再问回结果；没成说原因，一分钟内不重试", async () => {
  const ctx = tmpCtx();
  resetRefresh(); resetBehind(); resetBackfill();
  try {
    fs.mkdirSync(path.dirname(universeFile(ctx.dataRoot, DAY)), { recursive: true });
    fs.writeFileSync(universeFile(ctx.dataRoot, DAY), JSON.stringify(universe(DAY)));
    const calls: Parameters<typeof fakeFetch>[0] = [];
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    const inner = fakeFetch(calls, { cn_shortline_board_ladder: () => env({ ladder: { available: true, levels: [] } }) });
    let started = 0;
    const fetch: typeof inner = async (...a) => { started++; await gate; return inner(...a); };
    const deps = { fetch, now: () => at("16:00") };
    const key = `replay-backfill|${ctx.dataRoot}|${DAY}`;
    const ask = () => replayBackfillAct(ctx, { action: "backfill", date: DAY }, deps);
    assert.equal((await ask()).pending, true, "源站一直不回，请求也马上有答复");
    assert.equal((await ask()).pending, true);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(started, 1, "同一天只做一份");
    open();
    await refreshing(key);
    const done = await ask() as Extract<BackfillAnswer, { pending: false }>;
    assert.deepEqual([done.pending, done.date, done.written], [false, DAY, 243]);
    const n = started;
    await ask();
    assert.equal(started, n, "做完的不再重做");

    const wrong = () => replayBackfillAct(ctx, { action: "backfill", date: PREV }, deps);
    assert.equal((await wrong()).pending, true);
    await refreshing(`replay-backfill|${ctx.dataRoot}|${PREV}`);
    const m = started;
    await assert.rejects(wrong(), (e: unknown) => e instanceof ServiceError && /只能回填最近一个交易日（2026-10-12）/.test(e.message));
    assert.equal(started, m);
    await assert.rejects(replayBackfillAct(ctx, { action: "别的" }, deps), ServiceError);
  } finally { resetRefresh(); resetBehind(); resetBackfill(); clean(ctx); }
});

// ---------------------------------------------------------------- 昨日梯队进回放帧、一批个股的读数

const PREV_LADDER: LadderDay = { date: PREV, prev_date: "2026-10-08", settled: true, total: 3, covered: 3, note: "", reasonOk: true,
  levels: [{ boards: 2, stocks: [lstock("000001", 2, "093500")] }, { boards: 1, stocks: [lstock("000002", 1, "093600"), { ...lstock("300999", 1, "094000"), tags: [] }] }] };

test("回放帧的昨日梯队：有上一交易日的天梯时记下每只此刻的报价；没取到时是 null；回放读回来原样", async () => {
  const ctx = tmpCtx();
  try {
    await settled(ctx, deps({ prevLadder: PREV_LADDER }));
    const fr = framesOf(ctx.dataRoot, DAY).at(-1)!;
    assert.deepEqual(fr.cohort, { sample_date: PREV, rows: [
      { code: "000001", name: "名01", boards: 2, label: "2连板", sector: "热题材", price: 11, pct: 10, at_limit: true, limit: "up" },
      { code: "000002", name: "名02", boards: 1, label: "首板", sector: "热题材", price: 11, pct: 10, at_limit: true, limit: "up" },
      { code: "300999", name: "名99", boards: 1, label: "首板", sector: "", price: null, pct: null, at_limit: null, limit: null },
    ] }, "没有报价的票价格、涨幅、封没封都是 null，不写成 0 或 false");
    const got = await watchReplay(ctx, { date: DAY, time: fr.t }) as { frame: ReplayFrame };
    assert.deepEqual(got.frame.cohort, fr.cohort);
  } finally { clean(ctx); }
  const ctx2 = tmpCtx();
  try {
    await settled(ctx2, deps());
    assert.equal(framesOf(ctx2.dataRoot, DAY).at(-1)!.cohort, null, "上一交易日的天梯没取到：null，不拿今天的梯队顶");
  } finally { clean(ctx2); }
});

test("昨日梯队取哪一天：今天这一场的涨停池写的上一交易日优先；涨停池还没到或是别的日子的，用历史面板早于今天的最后一天", () => {
  assert.equal(prevLadderDay({ date: DAY, prev_date: PREV }, DAY, "2026-10-08"), PREV);
  assert.equal(prevLadderDay(null, DAY, PREV), PREV, "09:25 涨停池还没取到");
  assert.equal(prevLadderDay({ date: PREV, prev_date: "2026-10-08" }, DAY, PREV), PREV, "手上还是昨天那一场的涨停池：不用它的上一日");
  assert.equal(prevLadderDay({ date: DAY, prev_date: null }, DAY, null), null);
  assert.equal(prevLadderDay(null, DAY, DAY), null, "不早于今天的不算昨日");
});

test("一批个股的读数：报价、市值、所属题材都取自最近一轮扫描；没报价的是 null 不是 0；不合规的代码整批拒绝；没算过题材读数时说原因", async () => {
  const ctx = tmpCtx();
  const bad = (e: unknown) => e instanceof ServiceError && e.code === "bad_request";
  try {
    assert.deepEqual(watchStocks(ctx, { codes: ["000001"] }), { quote_day: null, as_of: null, rows: [], reason: "还没有今天的题材读数（全市场扫描和题材名单都要先有）", notes: [] });
    await settled(ctx, deps());
    const v = watchStocks(ctx, { codes: ["000001", "600001", "300999", "000001"] });
    assert.deepEqual([v.quote_day, v.reason, v.rows.map((r) => r.code)], [DAY, null, ["000001", "600001", "300999"]], "重复的代码只算一次");
    const [a, b, c] = v.rows as [typeof v.rows[0], typeof v.rows[0], typeof v.rows[0]];
    assert.deepEqual([a.name, a.price, a.pct, a.amount_yuan, a.float_cap_yuan, a.total_cap_yuan, a.limit], ["名01", 11, 10, 10_000_000, 1_000_000_000, 2_200_000_000, "up"], "总市值按现价从名单快照折算");
    assert.deepEqual([a.theme!.name, a.theme!.level, a.theme!.grade, a.theme!.limit_up, a.other_themes], ["热题材", 2, 3, 3, ["甲行业"]]);
    assert.deepEqual([b.theme!.name, b.other_themes], ["热题材", ["冷题材", "乙行业"]], "同在两个二级题材：取等级高的那个");
    assert.deepEqual([c.name, c.price, c.pct, c.amount_yuan, c.float_cap_yuan, c.total_cap_yuan, c.limit, c.theme, c.other_themes], ["300999", null, null, null, null, null, null, null, []]);
    assert.match(v.notes.join("；"), /1 只没有今日报价/);
    assert.doesNotMatch(JSON.stringify(v), /shares|cost|pnl|market_value/);
    assert.deepEqual(watchStocks(ctx, { codes: [] }).rows, []);
    assert.equal(watchStocks(ctx, { codes: Array.from({ length: 200 }, (_, i) => String(100000 + i)) }).rows.length, 200);
    assert.throws(() => watchStocks(ctx, { codes: Array.from({ length: 201 }, (_, i) => String(100000 + i)) }), bad);
    for (const codes of [["00001"], ["sz000001"], [1], "000001", undefined]) assert.throws(() => watchStocks(ctx, { codes }), bad, JSON.stringify(codes));
    const viaAct = await shortlineWatchThemesAct(ctx, { action: "stocks", codes: ["000002"] }, signal, deps()) as ReturnType<typeof watchStocks>;
    assert.deepEqual(viaAct.rows.map((r) => [r.code, r.price]), [["000002", 11]]);
    await assert.rejects(() => shortlineWatchThemesAct(ctx, { action: "nope" }, signal, deps()), (e) => e instanceof ServiceError && /poll、detail、details 或 stocks/.test(e.message));
  } finally { clean(ctx); }
});
