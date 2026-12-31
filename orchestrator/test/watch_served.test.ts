/**
 * 双进程形态的盯盘轮询:后台那一份(feedWatch)取公开名单和本机台账里持仓自选的报价、判异动、发布;
 * 本机 API 进程(served)只读它、加上台账拼出盯盘,不碰上游。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { ledgerRemove, ledgerSnapshot, ledgerUpsert, type ServiceContext } from "../src/service.ts";
import {
  BIGCAPS_PENDING, FEED_IDLE_MS, SERVED_PENDING, TURNOVER_PENDING, feedWatch, loadAlerts, readPublicWatch, resetWatchState, servesFromFeeder, setScanQuotes, shortlineWatchAct,
  type WQuote,
} from "../src/finance/shortline/watch.ts";
import { CURSOR_KIND, DETECT_HOLD, detectRunCount } from "../src/finance/shortline/watch_market.ts";
import { LIVE_QUOTES_MAX, liveQuotes, stockCodeOf } from "../src/finance/shortline/live_quotes.ts";
import { afterFirstFeed, liveWatchFile, markLocalWarm, resetMonitorState } from "../src/finance/shortline/monitor_state.ts";
import { rememberCalendar, resetCalendarCache } from "../src/finance/shortline/calendar_cache.ts";
import { currentFetchPriority } from "../src/fetch_priority.ts";
import { scanQuotesFromWarm, warmSnapshotName } from "../src/finance/shortline/watch_warm.ts";
import { coordination } from "../src/coordination.ts";
import { snapshots } from "../src/snapshots.ts";
import { userStore } from "../src/user_store.ts";

const DAY = "2026-10-12";             // 周一
const PREV = "2026-10-09";
const sh = (hms: string, day = DAY) => new Date(`${day}T${hms.length === 5 ? `${hms}:00` : hms}+08:00`);
const signal = new AbortController().signal;

const key = (c: string) => `${/^6/.test(c) ? "sh" : "sz"}${c}`;
const bare = (c: string) => c.replace(/^(?:sh|sz|bj)(?=\d{6}$)/, "");   // 盯盘取报价带市场前缀问;测试里的价格表按六位代码记
type Q = { price: number; pct?: number; limit_up?: number; time?: string; name?: string; amount_wan?: number };
const quoteEnv = (rows: Record<string, Q>) => ({
  status: "ok",
  evidence: Object.entries(rows).flatMap(([c, q]) => Object.entries({
    price: q.price, change_pct: q.pct ?? 0, limit_up_price: q.limit_up ?? Number((q.price * 1.1).toFixed(2)),
    quote_time: q.time ?? "20261012100000", security_name: q.name ?? `股${c}`, turnover_amount: q.amount_wan ?? 1000,
  }).map(([field, value]) => ({ record_key: key(c), field, value, period: DAY }))),
});
const calEnv = () => ({
  status: "ok",
  evidence: Object.entries({ last_trading_day: DAY, previous_trading_day: PREV, is_today_trading_day: true, session_phase: "continuous" }).map(([field, value]) => ({ field, value, period: DAY })),
});
const LADDER = [{ code: "600825", name: "新华传媒", boards: 4, label: "4板", sector: "出版" }];
const BIG = Array.from({ length: 60 }, (_, i) => ({ code: String(600100 + i), name: `大${i}`, mcap: 900 - i }));

/** 假取数(后台那一份用):行情按 prices 表回;记下每次取报价问了哪些代码 */
function world() {
  const prices: Record<string, Q> = {};
  const asked: string[][] = [];
  const fetch = async (_ctx: ServiceContext, req: { endpoint: string; args?: Record<string, unknown> }) => {
    if (req.endpoint === "fetch_trade_calendar") return { envelope: calEnv() as Record<string, unknown> };
    if (req.endpoint === "cn_shortline_ladder") return { envelope: { status: "ok", evidence: [], extra: { result: { quote_date: req.args!.date, sample_date: PREV, stocks: LADDER, highest: 4 } } } };
    if (req.endpoint === "cn_shortline_turnover_top") return { envelope: { status: "ok", evidence: [], extra: { result: { date: req.args!.date, stocks: [{ code: "300750", name: "宁德时代", amount: 1e10, rank: 1 }] } } } };
    if (req.endpoint === "cn_shortline_bigcaps") return { envelope: { status: "ok", evidence: [], extra: { result: { date: DAY, count: BIG.length, stocks: BIG } } } };
    if (req.endpoint === "cn_shortline_live") return { envelope: { status: "ok", evidence: [], extra: { result: { date: DAY, live: { limit_up: 40, broken: 8, limit_down: 3, highest_board: 4, consec_count: 6, seal_rate: 0.8, broken_rate: 0.2, promotion_1to2: 0.3, promotion_all: 0.3 } } } } };
    if (req.endpoint === "tx_quotes_batch") {
      const codes = (req.args!.codes as string[]).map(bare);
      asked.push(codes);
      return { envelope: quoteEnv(Object.fromEntries(codes.filter((c) => prices[c]).map((c) => [c, prices[c]!]))) as Record<string, unknown> };
    }
    throw new Error(`没料到的端点 ${req.endpoint}`);
  };
  return { fetch, prices, asked };
}
/** API 进程一侧:但凡去取数就是错 */
const noFetch = async (_ctx: ServiceContext, req: { endpoint: string }): Promise<never> => { throw new Error(`API 进程不该取数:${req.endpoint}`); };

/** 一份本机数据:后台进程和 API 进程读写同一个数据目录(这里在一个进程里分别扮两边) */
function site() {
  resetWatchState(); resetMonitorState();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-served-"));
  const ctx: ServiceContext = { repoRoot: process.cwd(), dataRoot: root, python: "/nonexistent/python-for-test", node: process.execPath };
  let now = sh("10:00:00");
  const w = world();
  return {
    root, ctx, w,
    at: (hms: string) => { now = sh(hms); },
    feed: () => feedWatch(ctx, signal, { fetch: w.fetch, clock: () => now }),
    poll: () => shortlineWatchAct(ctx, { action: "poll" }, signal, { fetch: noFetch, clock: () => now, served: true }),
    /** 后台进程里的持续监测:带 publish 调同一个入口 */
    monitor: () => shortlineWatchAct(ctx, { action: "poll" }, signal, { fetch: noFetch, clock: () => now, publish: true }),
    cursor: async () => (await userStore(root).docs.get(CURSOR_KIND, DAY))?.body ?? null,
    close: () => { setScanQuotes(scanQuotesFromWarm); resetWatchState(); resetMonitorState(); fs.rmSync(root, { recursive: true, force: true }); },
  };
}

test("API 进程只读后台那一份:名单、此刻情绪照常有数,持仓自选的行情由后台读台账去取,异动按名单从共用事件里筛;全程不取数", async () => {
  const s = site();
  try {
    await ledgerUpsert(s.ctx, { kind: "watch", record: { symbol: "000002", name: "万科A" } });
    await ledgerUpsert(s.ctx, { kind: "position", record: { symbol: "000003", name: "丙", shares: 4321, cost: 7.77 } });
    for (const c of ["600825", "300750", "000002", "000003"]) s.w.prices[c] = { price: 10, time: "20261012100000" };

    // 后台还没发布过:名单在、价格空着、写明在准备
    const cold = await s.poll();
    assert.deepEqual(cold.watchlist.map((r) => [r.code, r.name, r.price]), [["000002", "万科A", null]]);
    assert.equal(cold.ladder, null);
    assert.ok(cold.notes.includes(SERVED_PENDING));
    assert.equal(cold.poll_ms, 3000, "盘中照常 3 秒再问");

    // 后台一轮:公开名单和台账里的代码一起取、判定位归它
    assert.equal(await s.feed(), 3000, "连续竞价 3 秒一轮");
    assert.ok(s.w.asked.flat().includes("000002") && s.w.asked.flat().includes("000003"), "持仓自选跟着这一轮取了");
    assert.equal(await coordination(s.root).held(DETECT_HOLD), true);
    s.at("10:00:03");
    const v = await s.poll();
    assert.equal(v.ladder?.rows.find((r) => r.code === "600825")?.price, 10);
    assert.equal(v.turnover?.rows[0]?.code, "300750");
    assert.equal(v.live_now?.counts?.limit_up, 40, "此刻盘中情绪也是后台那一份的");
    assert.deepEqual(v.watchlist.map((r) => [r.code, r.price, r.today]), [["000002", 10, true]]);
    assert.deepEqual(v.holdings.map((r) => [r.code, r.price, r.pnl_pct]), [["000003", 10, Number(((10 * 4321 - 7.77 * 4321) / (7.77 * 4321) * 100).toFixed(2))]]);
    assert.equal(v.detecting, true);
    assert.ok(!v.notes.includes(SERVED_PENDING));

    // 一分半后全线涨 3%:后台判出急拉,这边按名单收、换上自己的标签
    s.at("10:01:30");
    for (const c of ["600825", "300750", "000002", "000003"]) s.w.prices[c] = { price: 10.3, pct: 3, time: "20261012100130" };
    const runs = detectRunCount(), cursor = await s.cursor();
    await s.feed();
    assert.ok(detectRunCount() > runs, "后台判了");
    assert.deepEqual([await s.cursor(), await loadAlerts(s.root, DAY)], [cursor, []], "后台那一份不替使用者收:游标和记录都没动");
    s.at("10:01:33");
    const judged = detectRunCount();
    const got = await s.poll();
    assert.equal(detectRunCount(), judged, "API 进程不判");
    assert.deepEqual(got.alerts.map((x) => `${x.code}${x.kind}`).sort(), ["000002急拉", "000003急拉", "300750急拉", "600825急拉"]);
    const sources = (code: string) => got.alerts.find((x) => x.code === code)!.sources;
    assert.deepEqual([sources("000002"), sources("000003"), sources("600825")], [["自选"], ["持仓"], ["昨日4板"]]);
    assert.equal(got.watchlist[0]!.price, 10.3);
    // 记进了本机的记录,再问不重复
    assert.equal((await loadAlerts(s.root, DAY)).length, 4);
    s.at("10:01:36");
    await s.feed();
    s.at("10:01:39");
    assert.equal((await s.poll()).alerts.length, 4);
    assert.equal((await loadAlerts(s.root, DAY)).length, 4);

    // 发布出去的那份只有代码和行情:没有哪只是持仓、成本、股数、台账里写的名字
    const body = fs.readFileSync(liveWatchFile(s.root), "utf8");
    // (「持仓与自选(台账)」是固定的来源说明文字,不算;名单标签是带引号的 "持仓" / "自选")
    for (const bad of ["4321", "7.77", '"持仓"', '"自选"', "pnl", "万科A", "丙"]) assert.ok(!body.includes(bad), `发布的盯盘里出现了 ${bad}`);
    const pub = readPublicWatch(s.root, DAY, sh("10:01:39").getTime())!;
    assert.deepEqual(pub.tags!["600825"], ["昨日4板"]);
    assert.equal(pub.quotes!["000003"]!.price, 10.3);
    assert.deepEqual([pub.view.holdings, pub.view.watchlist, pub.view.alerts], [[], [], []]);
  } finally { s.close(); }
});

test("离开一阵再回来:全市场扫描记下的、没在看的那段异动补上;一直开着、没有新事件时不反复写游标", async () => {
  const s = site();
  try {
    await ledgerUpsert(s.ctx, { kind: "watch", record: { symbol: "000002", name: "万科A" } });
    for (const c of ["600825", "300750", "000002"]) s.w.prices[c] = { price: 10, time: "20261012100000" };
    await s.poll(); await s.feed();
    s.at("10:00:03"); await s.poll();

    // 开着的时候没有新事件:游标一分钟内不再写
    const quiet = await s.cursor();
    assert.ok(quiet);
    for (const t of ["10:00:06", "10:00:09", "10:00:12"]) { s.at(t); await s.feed(); await s.poll(); }
    assert.equal(await s.cursor(), quiet, "没有新事件就不写");

    // 关掉页面十分钟:这期间全市场扫描记了一条自选的、一条不在名单里的。后台那一份照常在跑
    const line = (ts: string, code: string) => JSON.stringify({ ts, code, name: `股${code}`, kind: "急拉", change_pct: 3, price: 10.3, pct: 3, msg: "2 分钟 +3.0%", sources: [] });
    fs.mkdirSync(path.join(s.root, "shortline", "market-alerts"), { recursive: true });
    fs.writeFileSync(path.join(s.root, "shortline", "market-alerts", `${DAY}.jsonl`), [line("10:05:00", "000002"), line("10:06:00", "000999")].join("\n") + "\n");
    s.at("10:10:12"); await s.feed();
    const back = await s.poll();
    assert.deepEqual(back.alerts.map((x) => [x.ts, x.code, x.before]), [["10:05:00", "000002", true]], "回来就补上,标着是没在看的时候发生的");
    s.at("10:10:15"); await s.feed();
    assert.equal((await s.poll()).alerts.length, 1, "不重复补");
  } finally { s.close(); }
});

test("收盘后才打开:后台那一份不替使用者补(不然他打开时已经算看过了),页面来问的这一次补上、标签齐", async () => {
  const s = site();
  try {
    await ledgerUpsert(s.ctx, { kind: "watch", record: { symbol: "000002", name: "万科A" } });
    s.w.prices["000002"] = { price: 10.3, time: "20261012150000" };
    fs.mkdirSync(path.join(s.root, "shortline", "market-alerts"), { recursive: true });
    fs.writeFileSync(path.join(s.root, "shortline", "market-alerts", `${DAY}.jsonl`),
      JSON.stringify({ ts: "10:05:00", code: "000002", name: "股000002", kind: "急拉", change_pct: 3, price: 10.3, pct: 3, msg: "2 分钟 +3.0%", sources: [] }) + "\n");
    for (const t of ["11:40:00", "15:10:00", "15:11:00"]) { s.at(t); await s.feed(); }
    assert.deepEqual([await s.cursor(), await loadAlerts(s.root, DAY)], [null, []]);
    const v = await s.poll();
    assert.deepEqual(v.alerts.map((x) => [x.ts, x.code, x.sources, x.before]), [["10:05:00", "000002", ["自选"], true]]);
  } finally { s.close(); }
});

test("同时开几个窗口、连着问:2.5 秒内共用上一次结果;加了自选马上进名单,行情先用全市场共用报价垫着,后台取到后换成它的", async () => {
  const s = site();
  try {
    await ledgerUpsert(s.ctx, { kind: "watch", record: { symbol: "000002", name: "万科A" } });
    s.w.prices["000002"] = { price: 10, time: "20261012100000" };
    s.w.prices["000004"] = { price: 20, time: "20261012100010" };
    await s.feed();
    s.at("10:00:03");
    const first = await s.poll();
    assert.equal(await s.poll(), first, "2.5 秒内同一份");
    // 新加一只:后台还没取过它
    const scan = new Map<string, WQuote>([
      ["000004", { name: "丁", price: 19.9, pct: 1, amount_yuan: 5e7, limit_up: 21.9, limit_down: 17.9, quote_time: "20261012095950" }],
      ["000002", { name: "万科A", price: 9.9, pct: -1, amount_yuan: 1e8, limit_up: 11, limit_down: 9, quote_time: "20261012095950" }],
    ]);
    let scanAsked: string[] = [];
    setScanQuotes(async (_ctx, codes) => { scanAsked = [...codes]; return new Map([...scan].filter(([c]) => codes.includes(c))); });
    await ledgerUpsert(s.ctx, { kind: "watch", record: { symbol: "000004", name: "丁" } });
    s.at("10:00:04");
    const added = await s.poll();
    assert.deepEqual(scanAsked.sort(), ["000002", "000004"]);
    assert.deepEqual(added.watchlist.map((r) => [r.code, r.price]), [["000002", 10], ["000004", 19.9]], "新加的先用共用报价;已有的用更新的那笔(后台 10:00:00 的比扫描 09:59:50 的新)");
    assert.equal(added.watchlist[1]!.amount_yuan, 5e7);
    // 后台下一轮自己读到台账里新加的,就取它
    s.at("10:00:05");
    await s.feed();
    s.at("10:00:08");
    assert.deepEqual((await s.poll()).watchlist.map((r) => [r.code, r.price]), [["000002", 10], ["000004", 20]]);
    // 删掉的马上不在
    const id = String(((await ledgerSnapshot(s.ctx)).records.watch ?? []).find((r) => r.symbol === "000004")!.id);
    await ledgerRemove(s.ctx, { kind: "watch", id });
    s.at("10:00:09");
    assert.deepEqual((await s.poll()).watchlist.map((r) => r.code), ["000002"]);
  } finally { s.close(); }
});

test("后台那一份:休市时段刚加的自选不等一分钟一轮的名单,马上取;删掉的下一轮就不再取、报价不留", async () => {
  const s = site();
  try {
    s.at("16:00:00");
    for (const c of ["600825", "300750", "000002"]) s.w.prices[c] = { price: 10, time: "20261012150000" };
    assert.equal(await s.feed(), FEED_IDLE_MS, "收盘后页面一分钟才问一次,这边 15 秒来看一眼台账里有没有新加的");
    s.w.asked.length = 0;
    await ledgerUpsert(s.ctx, { kind: "watch", record: { symbol: "000002", name: "万科A" } });
    s.at("16:00:05");
    assert.equal((await s.poll()).watchlist[0]!.price, null, "后台还没取过");
    s.at("16:00:15");
    await s.feed();
    assert.deepEqual(s.w.asked, [["000002"]], "只补取新加的这一只,名单没到点不重取");
    s.at("16:00:20");
    assert.equal((await s.poll()).watchlist[0]!.price, 10);
    // 新加的一直取不到(停牌、源站没有):一分钟内不反复去问
    await ledgerUpsert(s.ctx, { kind: "watch", record: { symbol: "000005", name: "戊" } });
    s.w.asked.length = 0;
    for (const t of ["16:00:30", "16:00:45"]) { s.at(t); await s.feed(); }
    assert.deepEqual(s.w.asked, [["000005"]]);
    const id = String(((await ledgerSnapshot(s.ctx)).records.watch ?? []).find((r) => r.symbol === "000002")!.id);
    await ledgerRemove(s.ctx, { kind: "watch", id });
    s.at("16:00:50");
    await s.feed();
    const pub = readPublicWatch(s.root, DAY, sh("16:00:50").getTime())!;
    assert.deepEqual([pub.quotes!["000002"], pub.rows!["000002"]], [undefined, undefined], "删掉的不再留");
    assert.ok(pub.quotes!["600825"], "公开名单的照常在");
  } finally { s.close(); }
});

test("刚启动、后台第一份还没写出来:标明是正在准备;今天开不开市读本机记住的日历,不写成确认不了", async () => {
  const s = site();
  try {
    assert.deepEqual([(await s.poll()).preparing, (await s.poll()).trading_day], [true, null], "日历也还没有");
    resetWatchState();
    rememberCalendar(s.root, DAY, { last_trading_day: DAY, previous_trading_day: PREV, is_today_trading_day: true, session_phase: "trading" }, [PREV, DAY]);
    const cold = await s.poll();
    assert.deepEqual([cold.preparing, cold.trading_day, cold.ladder, cold.poll_ms], [true, true, null, 3000]);
    await s.feed();
    s.at("10:00:03");
    const v = await s.poll();
    assert.deepEqual([v.preparing, v.trading_day, v.ladder?.highest], [undefined, true, 4], "写出来以后不再标");
  } finally { resetCalendarCache(); s.close(); }
});

test("刚启动头一轮按「当场点开」的档取数,之后照常;名单和此刻情绪都写出来了,往日补数这些后台的活才开始", async () => {
  const s = site();
  const asked: string[] = [], fetch = s.w.fetch;
  s.w.fetch = async (ctx, req) => { asked.push(`${req.endpoint}:${currentFetchPriority()}`); return fetch(ctx, req); };
  try {
    markLocalWarm(s.root, true);
    let begun = false;
    const other = afterFirstFeed(s.root).then(() => { begun = true; });
    const rounds: number[] = [];
    for (let i = 0; i < 5 && !begun; i++) {
      s.at(`10:00:${String(i * 3).padStart(2, "0")}`);
      rounds.push(await feedWatch(s.ctx, signal, { fetch: s.w.fetch, clock: () => sh(`10:00:${String(i * 3).padStart(2, "0")}`) }));
      await new Promise((r) => setTimeout(r, 5));
      if (i === 0) assert.ok(asked.length > 3 && asked.every((x) => x.endsWith(":interactive")), asked.join("、"));
      // 都排东财那一条限速队:先名单(有了才出得了报价),后此刻情绪
      const at = (id: string) => asked.findIndex((x) => x.startsWith(`${id}:`));
      if (i === 0) assert.ok(["cn_shortline_ladder", "cn_shortline_turnover_top", "cn_shortline_bigcaps"].every((id) => at(id) >= 0 && at(id) < at("cn_shortline_live")), asked.join("、"));
    }
    await other;
    assert.ok(rounds.every((ms) => ms <= 3_000));
    assert.equal(readPublicWatch(s.root, DAY, sh("10:00:20").getTime())?.view.live_now?.counts?.limit_up, 40, "放行时此刻情绪已经在里面");
    asked.length = 0;
    s.at("10:01:30");
    await feedWatch(s.ctx, signal, { fetch: s.w.fetch, clock: () => sh("10:01:30") });
    assert.ok(asked.length > 0 && !asked.some((x) => x.endsWith(":interactive")), asked.join("、"));
    await afterFirstFeed(s.root);
    // 盯盘常备不在这个进程里:不等
    markLocalWarm(s.root, false); resetMonitorState();
    await afterFirstFeed(s.root);
    // 一直写不出来:最多让这么久
    markLocalWarm(s.root, true);
    const t0 = Date.now();
    await afterFirstFeed(s.root, 30);
    assert.ok(Date.now() - t0 >= 25);
  } finally { markLocalWarm(s.root, false); s.close(); }
});

test("收盘后头一次打开:涨停家数还在路上时页面 3 秒来问一次,没取到的 15 秒再问,到了才回到一分钟一次", async () => {
  for (const how of ["在路上", "没取到"] as const) {
    const s = site();
    const fetch = s.w.fetch;
    let arrive: () => void = () => {};
    s.w.fetch = async (ctx, req) => {
      if (req.endpoint === "cn_shortline_live") { if (how === "没取到") throw new Error("超时"); await new Promise<void>((r) => { arrive = r; }); }
      return fetch(ctx, req);
    };
    try {
      s.at("15:10:00");
      const next = await s.feed();
      const v = await s.poll();
      assert.equal(v.ladder?.highest, 4, "名单和报价先出来");
      assert.deepEqual([v.poll_ms, next, v.live_now?.counts ?? null], how === "在路上" ? [3_000, 3_000, null] : [15_000, 15_000, null], how);
      if (how === "没取到") continue;
      arrive();
      await new Promise((r) => setTimeout(r, 5));
      s.at("15:10:03");
      await s.feed();
      const full = await s.poll();
      assert.deepEqual([full.poll_ms, full.live_now?.counts?.limit_up], [60_000, 40]);
    } finally { s.close(); }
  }
});

test("昨日梯队头一轮没取到:隔 15 秒就再取,不空两分钟,取到以前后台别的活接着让;一直取不到的隔得越来越久,回到两分钟一次", async () => {
  const at = (sec: number) => new Date(sh("15:10:00").getTime() + sec * 1000).toLocaleTimeString("en-GB", { timeZone: "Asia/Shanghai" });
  for (const fails of [1, Infinity]) {
    const s = site();
    const fetch = s.w.fetch, tried: number[] = [];
    let sec = 0, begun = -1;
    s.w.fetch = async (ctx, req) => {
      if (req.endpoint === "cn_shortline_ladder") { tried.push(sec); if (tried.length <= fails) throw new Error("连接被断开"); }
      return fetch(ctx, req);
    };
    try {
      markLocalWarm(s.root, true);
      const other = afterFirstFeed(s.root).then(() => { begun = sec; });
      const round = async () => { s.at(at(sec)); const next = await s.feed(); await new Promise((r) => setTimeout(r, 5)); return [next, await s.poll()] as const; };
      const [next, first] = await round();
      assert.deepEqual([first.ladder, first.preparing, begun], [null, undefined, -1]);
      assert.ok(next <= FEED_IDLE_MS && first.poll_ms <= FEED_IDLE_MS, "页面也跟着早点来问");
      let v = first;
      for (sec = 15; sec <= 360; sec += 15) { [, v] = await round(); if (fails === 1 && sec === 15) assert.equal(v.ladder?.highest, 4, "15 秒后补上"); }
      await other;
      assert.equal(v.poll_ms, 60_000);
      assert.deepEqual([tried, begun], fails === 1 ? [[0, 15, 135, 255], 15] : [[0, 15, 45, 105, 225, 345], 105]);
    } finally { markLocalWarm(s.root, false); s.close(); }
  }
});

test("头一轮只等昨日梯队:「昨日成交额前十」要先下通达信的盘后包、大票名单要翻全市场,没到的写明正在取,到了连报价一起补上;没取到的照实写", async () => {
  for (const how of ["到了", "没取到"] as const) {
    const s = site();
    const fetch = s.w.fetch;
    const arrive: Record<string, () => void> = {};
    s.w.fetch = async (ctx, req) => {
      if (req.endpoint === "cn_shortline_turnover_top" || req.endpoint === "cn_shortline_bigcaps") {
        await new Promise<void>((r) => { arrive[req.endpoint] = r; });
        if (how === "没取到") throw new Error("下不动");
      }
      return fetch(ctx, req);
    };
    try {
      for (const c of ["600825", "300750", "600100"]) s.w.prices[c] = { price: 10, time: "20261012150000" };
      s.at("15:10:00");
      await s.feed();
      await new Promise((r) => setTimeout(r, 5));
      s.at("15:10:03");
      await s.feed();
      const first = await s.poll();
      assert.deepEqual([first.ladder?.rows[0]?.price, first.turnover, first.bigcap], [10, null, null], "梯队和报价先出来");
      assert.deepEqual([TURNOVER_PENDING, BIGCAPS_PENDING].filter((n) => !first.notes.includes(n)), []);
      assert.equal(first.poll_ms, FEED_IDLE_MS, "隔一会儿再来看,不等满一分钟");

      // 先到一份:另一份照旧写着正在取
      arrive.cn_shortline_turnover_top!();
      await new Promise((r) => setTimeout(r, 5));
      s.at("15:10:18");
      await s.feed();
      const one = await s.poll();
      assert.deepEqual([one.notes.includes(TURNOVER_PENDING), one.notes.includes(BIGCAPS_PENDING), one.poll_ms], [false, true, FEED_IDLE_MS]);

      arrive.cn_shortline_bigcaps!();
      await new Promise((r) => setTimeout(r, 5));
      s.at("15:10:33");
      await s.feed();
      const v = await s.poll();
      assert.ok(!v.notes.some((n) => n.includes("正在取")), v.notes.join("|"));
      assert.equal(v.poll_ms, 60_000);
      if (how === "到了") {
        assert.deepEqual(v.turnover?.rows.map((x) => [x.code, x.price]), [["300750", 10]], "到了连报价一起");
        assert.equal(v.bigcap?.total, BIG.length);
        assert.equal(v.bigcap?.top[0]?.code, "600100", "大票的报价也跟着取,不等下一轮大票刷新");
      } else {
        assert.deepEqual([v.turnover, v.bigcap], [null, null]);
        assert.deepEqual(["昨日成交额前十没取到", "500 亿以上大票名单没取到"].filter((n) => !v.notes.includes(n)), [], "两份都照实写没取到");
      }
    } finally { s.close(); }
  }
});

test("下午关掉、晚上再打开:收盘以后写的那一份照样先摆出来、写明几点的;盘中写的隔了半小时就不拿来当此刻", async () => {
  const s = site();
  try {
    s.w.prices["600825"] = { price: 10, time: "20261012150000" };
    s.at("15:10:00");
    await s.feed();
    s.at("20:30:00");
    const v = await s.poll();
    assert.equal(v.ladder?.highest, 4);
    assert.equal(v.preparing, undefined);
    assert.ok(v.notes.some((n) => n.includes("先显示 15:10:00 的读数")), v.notes.join("|"));
    fs.rmSync(liveWatchFile(s.root)); resetWatchState();
    s.at("10:00:00");
    await s.feed();
    s.at("10:30:00");
    const old = await s.poll();
    assert.deepEqual([old.preparing, old.ladder], [true, null]);
  } finally { s.close(); }
});

test("后台那一份落后了:照旧显示上一份并写明时刻", async () => {
  const s = site();
  try {
    await ledgerUpsert(s.ctx, { kind: "watch", record: { symbol: "000002", name: "万科A" } });
    s.w.prices["000002"] = { price: 10, time: "20261012100000" };
    await s.feed();
    s.at("10:00:30");
    const late = await s.poll();
    assert.equal(late.watchlist[0]!.price, 10);
    assert.ok(late.notes.some((n) => n.includes("后台正在恢复") && n.includes("10:00:00")), late.notes.join("|"));
    assert.equal(late.updating, undefined, "不让页面半秒一问");
  } finally { s.close(); }
});

test("谁读后台那一份:双进程形态的 API 进程、推着这一份的后台进程自己;后台进程里的持续监测也读它,不另取一遍、不盖掉发布的那份", async () => {
  const s = site();
  const prev = process.env.VRA_BACKGROUND_PROCESS;
  delete process.env.VRA_BACKGROUND_PROCESS;
  try {
    assert.equal(servesFromFeeder(s.ctx), false, "单进程形态:没有那一份,照旧自己取");
    process.env.VRA_BACKGROUND_PROCESS = "separate";
    assert.equal(servesFromFeeder(s.ctx), true);
    delete process.env.VRA_BACKGROUND_PROCESS;
    markLocalWarm(s.root, true);
    assert.equal(servesFromFeeder(s.ctx), true);
    await ledgerUpsert(s.ctx, { kind: "watch", record: { symbol: "000002", name: "万科A" } });
    for (const c of ["600825", "000002"]) s.w.prices[c] = { price: 10, time: "20261012100000" };
    await s.feed();
    const body = fs.readFileSync(liveWatchFile(s.root), "utf8");
    s.at("10:00:03");
    const v = await s.monitor();
    assert.deepEqual([v.phase, v.trading_day, v.poll_ms], ["morning", true, 3000], "监测循环用的几项都在");
    assert.equal(v.watchlist[0]!.price, 10);
    assert.equal(fs.readFileSync(liveWatchFile(s.root), "utf8"), body, "没有拿带持仓自选的那份盖掉它");
  } finally {
    markLocalWarm(s.root, false);
    if (prev === undefined) delete process.env.VRA_BACKGROUND_PROCESS; else process.env.VRA_BACKGROUND_PROCESS = prev;
    s.close();
  }
});

test("全市场共用报价里查几只票:按列名取、成交额从万元换成元;没有那只票就不给", async () => {
  resetWatchState(); resetMonitorState();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-served-scan-"));
  const prev = process.env.VRA_BACKGROUND_PROCESS;
  process.env.VRA_BACKGROUND_PROCESS = "separate";
  try {
    const ctx: ServiceContext = { repoRoot: process.cwd(), dataRoot: root, python: "/nonexistent/python-for-test", node: process.execPath };
    const nowMs = Date.now();
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date(nowMs));
    const view = {
      date: today, day: today, scanned_at: new Date(nowMs).toISOString(), universe: 2,
      cols: ["name", "price", "pct", "open", "high", "low", "last_close", "amount", "limit_up", "limit_down", "float_cap", "quote_time"],
      quotes: { sz000002: ["万科A", 10.5, 5, 10, 10.6, 9.9, 10, 23456.7, 11, 9, 100, "20261012100000"], sh600000: ["浦发银行", null, null, null, null, null, 8, null, 8.8, 7.2, 200, ""] },
      ladder: null,
    };
    await snapshots(root).publish(warmSnapshotName("quotes"), JSON.stringify({ at: nowMs, cfg: "shared", view }));
    const got = await scanQuotesFromWarm(ctx, ["000002", "600000", "000004", "510300"], nowMs);
    assert.deepEqual([...got.keys()].sort(), ["000002", "600000"]);
    assert.deepEqual(got.get("000002"), { name: "万科A", price: 10.5, pct: 5, amount_yuan: 234567000, limit_up: 11, limit_down: 9, quote_time: "20261012100000" });
    assert.deepEqual(got.get("600000"), { name: "浦发银行", price: null, pct: null, amount_yuan: null, limit_up: 8.8, limit_down: 7.2, quote_time: "" });
  } finally {
    if (prev === undefined) delete process.env.VRA_BACKGROUND_PROCESS; else process.env.VRA_BACKGROUND_PROCESS = prev;
    resetWatchState(); resetMonitorState();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("页面上逐只行情的轮询:自选持仓里的个股读后台那一份、不再现取;别的个股、指数、场内基金、港美股照旧现取;后台停了就全部现取", async () => {
  const s = site();
  try {
    assert.deepEqual(["600519", "000001", "sh600519", "sz000001", "sh000001", "sh510300", "510300", "hk00700", "usAAPL", "bj830799", "SZ300750"].map(stockCodeOf),
      ["600519", "000001", "600519", "000001", null, null, null, null, null, "830799", "300750"], "上证指数(sh000001)和平安银行(000001 / sz000001)同号,只有后者算个股;场内基金不算");
    await ledgerUpsert(s.ctx, { kind: "watch", record: { symbol: "000002", name: "万科A" } });
    await ledgerUpsert(s.ctx, { kind: "position", record: { symbol: "600519", name: "贵州茅台", shares: 100, cost: 1000 } });
    s.w.prices["000002"] = { price: 10, pct: 1, time: "20261012100000", name: "万科A" };
    s.w.prices["600519"] = { price: 1500, pct: 2, time: "20261012100000", name: "贵州茅台" };
    // API 进程一侧的取数:只回它被问到的,记下问了什么
    const direct: string[][] = [];
    const fetch = async (_c: ServiceContext, req: { endpoint: string; args?: Record<string, unknown> }) => {
      assert.equal(req.endpoint, "tx_quotes_batch");
      const codes = req.args!.codes as string[];
      direct.push(codes);
      return { envelope: { status: "ok", evidence: codes.flatMap((q) => [
        { record_key: q, field: "price", value: 99, period: DAY, fetched_at: "2026-10-12T02:00:00Z" },
        { record_key: q, field: "security_name", value: `现取${q}`, period: DAY },
      ]) } as Record<string, unknown> };
    };
    let now = sh("10:00:00");
    const ask = (codes: string[]) => liveQuotes(s.ctx, { codes }, signal, { fetch, clock: () => now, served: true });
    const priceOf = (v: Awaited<ReturnType<typeof ask>>, key: string) => v.evidence.find((e) => e.record_key === key && e.field === "price")?.value;

    // 后台还没发布过:现取这一次
    const first = await ask(["000002", "600519", "sh000001", "hk00700"]);
    assert.deepEqual(direct, [["sz000002", "sh600519", "sh000001", "hk00700"]], "个股带上市场前缀再问");
    assert.deepEqual([first.from_background, first.fetched], [0, 4]);
    // 后台一轮之后:自选持仓读它的,只有指数、港股和不在名单里的个股还现取
    await s.feed();
    now = sh("10:00:03");
    direct.length = 0;
    const second = await ask(["000002", "600519", "600000", "sh000001", "hk00700"]);
    assert.deepEqual(direct, [["sh600000", "sh000001", "hk00700"]]);
    assert.deepEqual([second.from_background, second.fetched], [2, 3]);
    assert.deepEqual(["sz000002", "sh600519", "sh600000", "sh000001"].map((k) => priceOf(second, k)), [10, 1500, 99, 99]);
    const names = second.evidence.filter((e) => e.field === "security_name").map((e) => e.value).sort();
    assert.deepEqual(names, ["万科A", "现取hk00700", "现取sh000001", "现取sh600000", "贵州茅台"]);
    assert.ok(second.evidence.some((e) => e.record_key === "sz000002" && e.field === "turnover_amount"), "页面要的字段都在");
    // 全是自选持仓:一次上游都不碰
    direct.length = 0;
    const third = await ask(["000002", "sh600519"]);
    assert.deepEqual(direct, []);
    assert.equal(third.fetched, 0);
    // 现取的那部分挂了:后台有的照样给
    const broken = await liveQuotes(s.ctx, { codes: ["000002", "hk00700"] }, signal, { fetch: async () => { throw new Error("上游挂了"); }, clock: () => now, served: true });
    assert.equal(priceOf(broken, "sz000002"), 10);
    assert.equal(broken.evidence.some((e) => e.record_key === "hk00700"), false);
    // 后台那一份停了(超过节拍三倍):不拿它当现价,这一拍全部现取
    now = sh("10:00:40");
    direct.length = 0;
    const stale = await ask(["000002"]);
    assert.deepEqual(direct, [["sz000002"]]);
    assert.equal(priceOf(stale, "sz000002"), 99);
    // 参数不对直接拒
    await assert.rejects(() => ask(["000002", "bad code!"] as string[]), /codes/);
    await assert.rejects(() => ask(Array.from({ length: LIVE_QUOTES_MAX + 1 }, (_, i) => `sz${String(i).padStart(6, "0")}`)), /最多/);
    assert.deepEqual((await ask([])).evidence, []);
  } finally { s.close(); }
});

test("逐只行情:没有后台进程(单进程形态)时和原来一样现取最新的,不读后台文件", async () => {
  resetWatchState(); resetMonitorState();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-live-solo-"));
  try {
    const local: ServiceContext = { repoRoot: process.cwd(), dataRoot: root, python: "/nonexistent/python-for-test", node: process.execPath };
    const seen: unknown[] = [];
    const fetch = async (_c: ServiceContext, req: { endpoint: string; args?: Record<string, unknown>; consistency?: unknown }) => {
      seen.push([req.endpoint, req.args, req.consistency]);
      return { envelope: { status: "ok", evidence: [{ record_key: "sz000002", field: "price", value: 10, period: DAY }] } as Record<string, unknown> };
    };
    const v = await liveQuotes(local, { codes: ["000002", "000016", "510300"] }, signal, { fetch });
    assert.deepEqual(seen, [["tx_quotes_batch", { codes: ["sz000002", "sz000016", "510300"] }, { mode: "fresh" }]], "000016 不带前缀会被取成上证 50");
    assert.deepEqual([v.from_background, v.fetched, v.evidence.length], [0, 3, 1]);
  } finally { resetWatchState(); resetMonitorState(); fs.rmSync(root, { recursive: true, force: true }); }
});
