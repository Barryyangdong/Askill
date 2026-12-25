/**
 * 双进程形态(scripts/start,VRA_BACKGROUND_PROCESS=separate):全市场只在后台进程里算,本机 API 进程只读后台发布的快照。
 * 两个进程读同一个数据目录(ctx.dataRoot),但各自的内存不通:自选股面板(stocks)、点开题材 / 个股(detail)、持仓管理
 * 原来读的是本进程算过题材才有的内存,API 进程里恒为空(或者由持仓管理在 API 进程里现算一遍、还缺涨停梯队)。
 * 这里守着它们从快照里答,且 API 进程不取数、不现算全市场。搬自网站版 cd053952 / efcc3b87 的 watch_split_roles.test.ts,按本地一个数据目录改写。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { ledgerUpsert, type ServiceContext } from "../src/service.ts";
import { runView, runViewAction } from "../src/views.ts";
import { clockOf } from "../src/finance/shortline/intraday.ts";
import type { MarketQuote } from "../src/finance/shortline/market_scan.ts";
import { resetMonitorState } from "../src/finance/shortline/monitor_state.ts";
import type { DayRow, PanelDay } from "../src/finance/shortline/theme_calc.ts";
import { assembleUniverse, resetUniverse, universeFile, type RankBoardRow, type Universe } from "../src/finance/shortline/theme_universe.ts";
import type { LadderDay, WatchBoardView } from "../src/finance/shortline/watch_board.ts";
import { DEFAULT_WATCH_CONFIG as CFG, watchConfig } from "../src/finance/shortline/watch_config.ts";
import type { PositionsView } from "../src/finance/shortline/watch_positions.ts";
import { resetWatchThemes, settleWatchThemes, SHARED_NO_OWN_KLINE, sharedLookup, shortlineWatchThemes, themesSnapshot, type SharedQuotes, type StocksView, type ThemeDetail, type StockDetail, type ThemesDeps } from "../src/finance/shortline/watch_themes.ts";
import { LANE_GRADES_PENDING, LANE_PARSED_MAX, parsedNames, readWarm, RECOVERING, warmOnce } from "../src/finance/shortline/watch_warm.ts";
import { snapshots } from "../src/snapshots.ts";

const signal = new AbortController().signal;
// 快照只在同一天里能用:报价日就用今天
const DAY = clockOf(new Date()).day;
const PREV = "2026-10-09";
const YMD = DAY.replaceAll("-", "");
const at = (hm: string) => new Date(`${DAY}T${hm}:00+08:00`);

const HOT = "pt02GN0001", COLD = "pt02GN0002", L1A = "pt01801001", L1B = "pt01801002";
const board = (code: string, name: string, kind: RankBoardRow["kind"]): RankBoardRow =>
  ({ code, name, kind, pct: 1, speed_pct: 0, amount_wan: 5000, float_cap_yi: 100, total_cap_yi: 200, main_net_wan: 0, main_in_wan: 10, main_out_wan: 10, up: 3, members: 5, leader: null });
const BOARDS = [board(L1A, "甲行业", "industry1"), board(L1B, "乙行业", "industry1"), board(HOT, "热题材", "concept"), board(COLD, "冷题材", "concept")];
const mem = (symbol: string) => ({ symbol, name: `名${symbol.slice(-2)}`, price: 10, pct: 0, float_cap_yi: 10, total_cap_yi: 20, amount_wan: 0 });
const MEMBERS: Record<string, string[]> = {
  [L1A]: ["sz000001", "sz000002", "sz000003", "sz000004", "sz000005"], [L1B]: ["sh600001", "sh600002", "sh600003", "sh600004"],
  [HOT]: ["sz000001", "sz000002", "sz000003", "sz000004", "sh600001"], [COLD]: ["sh600001", "sh600002", "sh600003", "sh600004", "sz000005"],
};
const universe = (): Universe => assembleUniverse(PREV, `${PREV}T08:00:00.000Z`, BOARDS, new Map(Object.entries(MEMBERS).map(([c, xs]) => [c, xs.map(mem)])), new Map(), CFG.universe);
const q = (symbol: string, pct: number): MarketQuote => {
  const price = Math.round(10 * (1 + pct / 100) * 100) / 100;
  return { symbol, name: `名${symbol.slice(-2)}`, price, pct, open: 10, last_close: 10, high: Math.max(price, 10), low: Math.min(price, 10), amount: 1000, limit_up: 11, limit_down: 9, float_cap: 10,
    volume: 10_000_000 / (price * 100), quote_time: `${YMD}103000`, source: "腾讯" };
};
const FILLER = Array.from({ length: 1100 }, (_, i) => q(`sz1${String(i).padStart(5, "0")}`, i % 2 ? 1 : -1));
const THEMED = [q("sz000001", 10), q("sz000002", 10), q("sz000003", 10), q("sz000004", -2), q("sz000005", -1), q("sh600001", -3), q("sh600002", -4), q("sh600003", -1), q("sh600004", -2)];
const lstock = (code: string, boards: number, first_seal: string) => ({ code, name: `名${code.slice(-2)}`, boards, label: boards > 1 ? `${boards}连板` : "首板", first_seal, tags: ["热题材"] });
const LADDER: LadderDay = { date: DAY, prev_date: PREV, settled: false, total: 3, covered: 3, note: "", reasonOk: true,
  levels: [{ boards: 3, stocks: [{ ...lstock("000001", 3, "094000"), seal_fund: 320_000_000, last_seal: "101500", broken_times: 1 }] }, { boards: 1, stocks: [lstock("000002", 1, "093100"), lstock("000003", 1, "100500")] }] };
const row = (zt: boolean, boards = zt ? 1 : 0): DayRow => ({ zt, dt: false, boards, pct: zt ? 10 : -1, first_seal: zt ? "093500" : null });
const histDay = (date: string, zts: Record<string, number>): PanelDay => ({ date, rows: new Map(Object.values(MEMBERS).flat().map((s) => [s, row(s in zts, zts[s])])) });
const HISTORY = [histDay("2026-10-08", { sz000001: 1, sz000002: 1 }), histDay(PREV, { sz000001: 2, sz000002: 1, sh600002: 1 })];
const blockOf = <T>(data: T | null) => ({ data, reason: data === null ? "没有" : null, as_of: null, stale: false });
const boardView = (): WatchBoardView => ({
  date: DAY, clock: "10:31:00", phase: "morning", trading_day: true, quote_day: DAY, session: true, poll_ms: 5000, updating: false,
  breadth: blockOf(null), themes: blockOf(null), ranks: blockOf(null), vane: blockOf(null), source: "测试" }) as unknown as WatchBoardView;
/** 后台进程算题材用的:取数一律失败(本测试不看资金流),报价、名单、梯队、历史都是给定的 */
const workerDeps = (history: ThemesDeps["history"] = () => HISTORY): ThemesDeps => ({
  fetch: (async () => ({ envelope: { status: "failed", errors: [{ error: "测试里不取数" }] } })) as unknown as NonNullable<ThemesDeps["fetch"]>,
  clock: () => at("10:31"), scan: () => ({ quotes: [...THEMED, ...FILLER], day: DAY, completed_at: `${DAY}T02:30:00.000Z`, expected: 1109 }), board: async () => boardView(),
  ladders: () => ({ today: LADDER, get: () => null }), history, owner: () => true, universe: () => universe(), pool: async () => null,
});

/** 两个进程读同一个数据目录(本地版没有单独的共用区) */
function root(): ServiceContext {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vra-split-"));
  // python 不存在:API 进程但凡去取数就会失败(取数不该发生)
  return { repoRoot: process.cwd(), dataRoot, python: "/nonexistent/python-for-test", node: process.execPath };
}

/** 后台进程推一轮:题材按给定的数据算好,发布快照;lanes 为真时也替「登记的规则和这一轮用的不同」的那几套另算一份 */
async function backgroundRound(ctx: ServiceContext, lanes = false, history?: ThemesDeps["history"]): Promise<string[]> {
  const d = workerDeps(history), ran: string[] = [];
  await warmOnce(ctx, signal, {
    board: async () => boardView(),
    themes: async (c, s) => { for (let i = 0; i < 2; i++) { await shortlineWatchThemes(c, true, { themes_limit: 0 }, s, d); await settleWatchThemes(c); } return shortlineWatchThemes(c, true, { themes_limit: 0 }, s, d); },
    tick: async () => {}, themeCharts: () => null, clock: () => at("10:31"),
    lanes: lanes && (async (c, cfg, lane, s) => { ran.push(lane); return shortlineWatchThemes(c, false, { themes_limit: 0 }, s, { ...d, cfg, lane, owner: () => false }); }),
  });
  // 本机 API 是另一个进程:后台算过的内存一概没有
  resetWatchThemes();
  resetUniverse();
  return ran;
}

function withSeparate(): () => void {
  resetMonitorState();
  const prevEnv = process.env.VRA_BACKGROUND_PROCESS;
  process.env.VRA_BACKGROUND_PROCESS = "separate";
  return () => { if (prevEnv === undefined) delete process.env.VRA_BACKGROUND_PROCESS; else process.env.VRA_BACKGROUND_PROCESS = prevEnv; resetMonitorState(); resetWatchThemes(); };
}

test("双进程形态:本机 API 进程从后台发布的快照里答自选股面板、点开题材 / 个股、持仓管理,不在本进程算全市场", async () => {
  const restore = withSeparate();
  const ctx = root();
  try {
    // 名单文件在数据目录里(后台进程取的、合好东财补充后写回的那份)
    const uf = universeFile(ctx.dataRoot, PREV);
    fs.mkdirSync(path.dirname(uf), { recursive: true });
    fs.writeFileSync(uf, JSON.stringify(universe()));
    // 后台还没发布过:写明还没有,不在本进程现算
    const none = await runViewAction(ctx, "shortline_watch_themes", { action: "stocks", codes: ["000001"] }, signal) as StocksView;
    assert.deepEqual([none.reason, none.rows], ["还没有今天的题材读数（全市场扫描和题材名单都要先有）", []]);
    await backgroundRound(ctx);

    // 自选股面板
    const v = await runViewAction(ctx, "shortline_watch_themes", { action: "stocks", codes: ["000001", "600001", "300999"] }, signal) as StocksView;
    assert.equal(v.reason, null, "有今天的读数");
    assert.deepEqual([v.quote_day, v.as_of], [DAY, `${DAY}T02:30:00.000Z`]);
    const [a, b, c] = v.rows as [StocksView["rows"][0], StocksView["rows"][0], StocksView["rows"][0]];
    assert.deepEqual([a.name, a.price, a.pct, a.amount_yuan, a.float_cap_yuan, a.total_cap_yuan, a.limit], ["名01", 11, 10, 10_000_000, 1_000_000_000, 2_200_000_000, "up"]);
    assert.deepEqual([a.theme!.name, a.theme!.level, a.theme!.grade, a.theme!.limit_up, a.other_themes], ["热题材", 2, 3, 3, ["甲行业"]]);
    assert.deepEqual([b.theme!.name, b.other_themes], ["热题材", ["冷题材", "乙行业"]]);
    assert.deepEqual([c.price, c.theme], [null, null]);
    // 测试里没人拿着常备的锁 = 后台进程这会儿不在:照回上一次的读数,写明
    assert.ok(v.notes.includes(RECOVERING), v.notes.join("；"));

    // 点开题材:成分股有读数(地位、连板、近 10 日涨停)、题材读数、逐日历史
    const t = await runViewAction(ctx, "shortline_watch_themes", { action: "detail", kind: "theme", code: HOT }, signal) as ThemeDetail;
    assert.equal(t.members_reason, null);
    assert.deepEqual(t.members!.ranked.map((m) => [m.code, m.roles.join(), m.boards]), [["000001", "龙一", 3], ["000002", "龙二", 1]]);
    assert.equal(t.members!.ranked[0]!.recent_limit_ups, 2);
    assert.equal(t.members!.recent_reason, null);
    assert.deepEqual(t.members!.others.map((m) => [m.code, m.pct, m.limit]), [["000003", 10, "up"], ["000004", -2, null], ["600001", -3, null]]);
    assert.deepEqual([t.stat!.limit_up, t.stat!.grade], [3, 3]);
    assert.deepEqual(t.history.map((h) => [h.date, h.limit_up, h.grade]), [["2026-10-08", 2, 2], [PREV, 2, 2]]);
    assert.equal(t.history_reason, null);

    // 点开个股:此刻报价、所属题材
    const s = await runViewAction(ctx, "shortline_watch_themes", { action: "detail", kind: "stock", code: "000001" }, signal) as StockDetail;
    assert.deepEqual([s.name, s.quote!.price, s.quote!.limit], ["名01", 11, "up"]);
    assert.deepEqual(s.themes.map((x) => [x.name, x.level, x.grade]), [["甲行业", 1, 3], ["热题材", 2, 3]]);

    // 持仓管理:同一份共用读数,按本人的持仓在本进程算
    await ledgerUpsert(ctx, { kind: "position", record: { symbol: "000001", name: "名01", shares: 1000, cost: 8 } });
    for (const p of [await runView(ctx, "shortline_watch_positions", {}, signal), await runViewAction(ctx, "shortline_watch_positions", { action: "poll" }, signal)] as PositionsView[]) {
      assert.equal(p.reason, null);
      assert.deepEqual(p.rows.map((r) => [r.code, r.price, r.market_value_yuan, r.theme?.name]), [["000001", 11, 11_000, "热题材"]]);
    }

    // 改了盯盘规则(近几日涨停只看 1 天):后台这一轮还按旧规则算的那份时,等级先按它给、写明,并登记这套规则;
    // 本机两个进程读同一份规则,后台下一轮直接按新规则算(不另开一份),之后换成那一份
    const cfgFile = path.join(ctx.dataRoot, "shortline", "watch-config.json");
    fs.mkdirSync(path.dirname(cfgFile), { recursive: true });
    fs.writeFileSync(cfgFile, JSON.stringify({ roles: { recent_days: 1 } }));
    assert.equal((await watchConfig(ctx)).roles.recent_days, 1);
    const early = await runViewAction(ctx, "shortline_watch_themes", { action: "stocks", codes: ["000001"] }, signal) as StocksView;
    assert.deepEqual([early.rows[0]!.theme!.name, early.notes.includes(LANE_GRADES_PENDING)], ["热题材", true]);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(await backgroundRound(ctx, true), [], "后台这一轮用的就是新规则,不用另算");
    const mine = await runViewAction(ctx, "shortline_watch_themes", { action: "stocks", codes: ["000001"] }, signal) as StocksView;
    assert.equal(mine.notes.includes(LANE_GRADES_PENDING), false);
    const t1 = await runViewAction(ctx, "shortline_watch_themes", { action: "detail", kind: "theme", code: HOT }, signal) as ThemeDetail;
    assert.equal(t1.members!.ranked[0]!.recent_limit_ups, 1, "近几日涨停次数按改过的规则数");
    assert.deepEqual(t1.history.map((h) => h.date), ["2026-10-08", PREV]);
    fs.rmSync(cfgFile);

    // 全程没在本进程算全市场:题材计算的内存还是空的
    assert.equal(themesSnapshot(ctx), null);

    // 共用快照里只有全市场的公开读数,不带任何人的持仓、自选
    for (const n of ["watch/quotes", "watch/theme-days"]) {
      const body = (await snapshots(ctx.dataRoot).read(n))?.body ?? "";
      assert.ok(body.length > 0, `${n} 发布了`);
      assert.doesNotMatch(body, /shares|cost|holding|watchlist/);
    }
  } finally {
    restore();
    fs.rmSync(ctx.dataRoot, { recursive: true, force: true });
  }
});

test("双进程形态:点开题材不读回测面板、题材分时文件同一版只读一次、近几日涨停取不到写明原因、名单文件晚到也能答", async (t) => {
  const restore = withSeparate();
  const ctx = root();
  try {
    const uf = universeFile(ctx.dataRoot, PREV);
    fs.mkdirSync(path.dirname(uf), { recursive: true });
    fs.writeFileSync(uf, JSON.stringify(universe()));
    await backgroundRound(ctx);

    // 名单文件不在:答不出;名单文件出现后,报价快照没变也要答得出(没读到的不留)
    const saved = fs.readFileSync(uf);
    fs.rmSync(uf);
    const gone = await runViewAction(ctx, "shortline_watch_themes", { action: "stocks", codes: ["000001"] }, signal) as StocksView;
    assert.deepEqual(gone.rows, []);
    assert.ok(gone.reason);
    fs.writeFileSync(uf, saved);
    const back = await runViewAction(ctx, "shortline_watch_themes", { action: "stocks", codes: ["000001"] }, signal) as StocksView;
    assert.equal(back.reason, null);
    assert.equal(back.rows[0]!.theme!.name, "热题材");

    // 数据目录里有回测面板、今天的题材分时
    const panel = path.join(ctx.dataRoot, "tactics", "panel", "2026");
    fs.mkdirSync(panel, { recursive: true });
    for (const d of ["2026-10-08", PREV]) fs.writeFileSync(path.join(panel, `${d}.json.gz`), "不是真的面板");
    const mfile = path.join(ctx.dataRoot, "shortline", "theme-minutes", `${DAY}.json`);
    fs.mkdirSync(path.dirname(mfile), { recursive: true });
    const times = Array.from({ length: 40 }, (_, i) => `10:${String(i).padStart(2, "0")}`);
    fs.writeFileSync(mfile, JSON.stringify({ date: DAY, times, series: { [HOT]: times.map((_, i) => i / 10) } }));
    const reads: string[] = [];
    const realRead = fs.readFileSync, realDir = fs.readdirSync;
    t.mock.method(fs, "readFileSync", (...a: Parameters<typeof fs.readFileSync>) => { reads.push(String(a[0])); return realRead(...a); });
    t.mock.method(fs, "readdirSync", (...a: Parameters<typeof fs.readdirSync>) => { reads.push(String(a[0])); return (realDir as (...x: unknown[]) => unknown)(...a); });
    const d1 = await runViewAction(ctx, "shortline_watch_themes", { action: "detail", kind: "theme", code: HOT }, signal) as ThemeDetail;
    const d2 = await runViewAction(ctx, "shortline_watch_themes", { action: "detail", kind: "theme", code: HOT }, signal) as ThemeDetail;
    t.mock.restoreAll();
    // 本机 API 进程的请求路径上不读回测面板
    assert.deepEqual(reads.filter((f) => f.includes(path.join("tactics", "panel"))), []);
    assert.deepEqual([d1.tried!.kline[0]!.state, d1.tried!.kline[0]!.reason], ["skipped", SHARED_NO_OWN_KLINE]);
    // 题材分时:本机聚合的用上了,文件同一版只读一次
    assert.equal(d1.minute!.source, "成分股流通市值加权（本机每分钟聚合）");
    assert.equal(d2.minute!.points.length, 40);
    assert.equal(reads.filter((f) => f === mfile).length, 1);
    // 前几个交易日的记录都在:没有要说明的
    assert.deepEqual([d1.members!.recent_reason, d1.history_reason], [null, null]);

    // 改了规则、要的天数比后台这一轮那份多,按新规则算的还没有:近几日涨停不按 0 算,写明原因
    const cfgFile = path.join(ctx.dataRoot, "shortline", "watch-config.json");
    fs.mkdirSync(path.dirname(cfgFile), { recursive: true });
    fs.writeFileSync(cfgFile, JSON.stringify({ roles: { recent_days: 20 } }));
    const pend = await runViewAction(ctx, "shortline_watch_themes", { action: "detail", kind: "theme", code: HOT }, signal) as ThemeDetail;
    assert.match(pend.members!.recent_reason ?? "", /近 20 日/);
    assert.deepEqual([...pend.members!.ranked, ...pend.members!.others].map((m) => m.recent_limit_ups), [null, null, null, null, null]);
    assert.equal(pend.members!.ranked.some((m) => m.facts.some((f) => f.includes("近 20 日"))), false);
    // 后台下一轮按新规则算好(本机两个进程读同一份规则)
    await new Promise((r) => setTimeout(r, 20));
    await backgroundRound(ctx, true);
    const done = await runViewAction(ctx, "shortline_watch_themes", { action: "detail", kind: "theme", code: HOT }, signal) as ThemeDetail;
    assert.equal(done.members!.recent_reason, null);
    assert.equal(done.members!.ranked[0]!.recent_limit_ups, 2);
  } finally {
    t.mock.restoreAll();
    restore();
    fs.rmSync(ctx.dataRoot, { recursive: true, force: true });
  }
});

test("共用读数拼不齐时写明原因:逐日记录没发布、报价日对不上、改过的规则要的天数更多", () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vra-split-lookup-"));
  try {
    const uf = universeFile(dataRoot, PREV);
    fs.mkdirSync(path.dirname(uf), { recursive: true });
    fs.writeFileSync(uf, JSON.stringify(universe()));
    const quotes: SharedQuotes = { date: DAY, day: DAY, scanned_at: `${DAY}T02:30:00.000Z`, universe: { date: PREV, built_at: `${PREV}T08:00:00.000Z` }, cols: [], quotes: {}, ladder: null };
    const none = sharedLookup(dataRoot, quotes, [], null, 10)!;
    assert.deepEqual([none.recent, none.recent_reason, none.history_reason], [null, "前几个交易日的记录后台还没发布，等它下一轮", "前几个交易日的记录后台还没发布，等它下一轮"]);
    const old = sharedLookup(dataRoot, quotes, [], { date: DAY, day: PREV, span: 10, by_theme: {}, zt_days: [] }, 10)!;
    assert.equal(old.recent, null);
    assert.match(old.recent_reason ?? "", /对不上/);
    const short = sharedLookup(dataRoot, quotes, [], { date: DAY, day: DAY, span: 10, by_theme: {}, zt_days: [] }, 20)!;
    assert.deepEqual([short.recent, short.history_reason], [null, null]);
    assert.match(short.recent_reason ?? "", /近 20 日/);
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});

test("按另一套规则各一份的快照,本进程解析好的最多留几份", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vra-split-parsed-"));
  try {
    const body = (cfg: string) => JSON.stringify({ at: Date.now(), cfg, view: { date: DAY } });
    await snapshots(dataRoot).publish("watch/themes", body("default"));
    assert.ok(await readWarm(dataRoot, "themes", true));
    const n = LANE_PARSED_MAX + 4;
    for (let i = 0; i < n; i++) {
      const k = `k${String(i).padStart(15, "0")}`;
      await snapshots(dataRoot).publish(`watch/themes-${k}`, body(k));
      assert.ok(await readWarm(dataRoot, `themes-${k}`, true));
    }
    const kept = parsedNames();
    const lanes = kept.filter((x) => x.startsWith("themes-"));
    assert.equal(lanes.length, LANE_PARSED_MAX);
    assert.ok(lanes.includes(`themes-k${String(n - 1).padStart(15, "0")}`), "最近用的留着");
    assert.equal(lanes.includes("themes-k000000000000000"), false, "最久没用的丢了");
    assert.ok(kept.includes("themes"), "默认那份不丢");
  } finally { fs.rmSync(dataRoot, { recursive: true, force: true }); }
});
