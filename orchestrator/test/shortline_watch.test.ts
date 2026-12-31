import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { ServiceError, ledgerSnapshot, ledgerUpsert, ledgerRemove, type ServiceContext } from "../src/service.ts";
import {
  COOLDOWN_MS, alertsFile, detect, pnlPct, inSessionQuote, limitByPools, priceAtLimit, loadAlerts, myStocks, newDetectState, phaseOf, pollMsOf, resetWatchState,
  shortlineWatchAct, shortlineWatchAlerts, sourceLabels, sourcesOf, wquotesOf, type WQuote,
} from "../src/finance/shortline/watch.ts";
import { listViews } from "../src/views.ts";
import { setUserStoreBackend, userStore } from "../src/user_store.ts";

const DAY = "2026-10-12";             // 周一
const PREV = "2026-10-09";
const sh = (hms: string, day = DAY) => new Date(`${day}T${hms.length === 5 ? `${hms}:00` : hms}+08:00`);
const signal = new AbortController().signal;

function tmpCtx(): ServiceContext {
  return { repoRoot: process.cwd(), dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "vra-watch-")), python: "python3", node: process.execPath };
}
const clean = (ctx: ServiceContext) => { fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); resetWatchState(); };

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
const calEnv = (isToday = true, period = DAY) => ({
  status: "ok",
  evidence: Object.entries({ last_trading_day: isToday ? DAY : PREV, previous_trading_day: PREV, is_today_trading_day: isToday, session_phase: "continuous" })
    .map(([field, value]) => ({ field, value, period })),
});
const LADDER = [
  { code: "600825", name: "新华传媒", boards: 4, label: "4板", sector: "出版" },
  { code: "000001", name: "甲", boards: 1, label: "首板", sector: "银行" },
];
const BIG = Array.from({ length: 60 }, (_, i) => ({ code: String(600100 + i), name: `大${i}`, mcap: 900 - i }));

/** 假取数:行情按 prices 表回(prices 可随时改);记下调用 */
function world(over: Partial<Record<string, unknown>> = {}) {
  const prices: Record<string, Q> = {};
  const calls: { endpoint: string; args?: Record<string, unknown>; consistency?: unknown; timeout_ms?: number }[] = [];
  const fetch = async (_ctx: ServiceContext, req: { endpoint: string; args?: Record<string, unknown>; consistency?: unknown; timeout_ms?: number }) => {
    calls.push({ endpoint: req.endpoint, args: req.args, consistency: req.consistency, timeout_ms: req.timeout_ms });
    if (req.endpoint in over) {
      const v = over[req.endpoint];
      if (v instanceof Error) throw v;
      return { envelope: (typeof v === "function" ? (v as (r: typeof req) => unknown)(req) : v) as Record<string, unknown> };
    }
    if (req.endpoint === "fetch_trade_calendar") return { envelope: calEnv() };
    if (req.endpoint === "cn_shortline_ladder") return { envelope: { status: "ok", evidence: [], extra: { result: { quote_date: req.args!.date, sample_date: PREV, stocks: LADDER, highest: 4 } } } };
    if (req.endpoint === "cn_shortline_turnover_top") return { envelope: { status: "ok", evidence: [], extra: { result: { date: req.args!.date, stocks: [{ code: "300750", name: "宁德时代", amount: 1e10, rank: 1 }] } } } };
    if (req.endpoint === "cn_shortline_bigcaps") return { envelope: { status: "ok", evidence: [], extra: { result: { date: DAY, count: BIG.length, stocks: BIG } } } };
    if (req.endpoint === "tx_quotes_batch") {
      const codes = (req.args!.codes as string[]).map(bare);
      return { envelope: quoteEnv(Object.fromEntries(codes.filter((c) => prices[c]).map((c) => [c, prices[c]!]))) };
    }
    throw new Error(`没料到的端点 ${req.endpoint}`);
  };
  return { fetch, calls, prices };
}
/** 可拨的钟 */
function dial(hms: string) {
  let t = sh(hms);
  return { clock: () => t, set: (x: string) => { t = sh(x); } };
}
const poll = (ctx: ServiceContext, w: ReturnType<typeof world>, c: ReturnType<typeof dial>) =>
  shortlineWatchAct(ctx, { action: "poll" }, signal, { fetch: w.fetch, clock: c.clock });
const quotesAsked = (w: ReturnType<typeof world>) => w.calls.filter((c) => c.endpoint === "tx_quotes_batch").flatMap((c) => (c.args!.codes as string[]).map(bare));

test("时段按北京时间分;请求间隔:连续竞价 3 秒、竞价午休 15 秒、其余和休市日 60 秒", () => {
  assert.deepEqual(["09:14", "09:15", "09:29:59", "09:30", "11:29:59", "11:30", "12:59", "13:00", "14:56:59", "14:57", "14:59:59", "15:00"].map((h) => phaseOf(sh(h))),
    ["pre_open", "auction", "auction", "morning", "morning", "lunch", "lunch", "afternoon", "afternoon", "closing_auction", "closing_auction", "closed"]);
  assert.equal(phaseOf(sh("10:00", "2026-10-11")), "weekend");
  assert.equal(phaseOf(new Date("2026-10-12T01:59:00Z")), "morning", "用北京时间,不用本机时区");
  assert.deepEqual([pollMsOf("morning", true), pollMsOf("morning", null), pollMsOf("lunch", true), pollMsOf("pre_open", true), pollMsOf("closed", true), pollMsOf("morning", false)],
    [3000, 3000, 15000, 60000, 60000, 60000]);
});

test("异动判断:攒够 1 分钟才比;和 3 分钟窗口里最低 / 最高一帧比,涨跌 ≥ 1.5% 报急拉 / 急跌;5 分钟冷却;封板开板只在状态变化时报", () => {
  const st = newDetectState();
  const at = (s: number) => sh("10:00").getTime() + s * 1000;
  const q = (price: number, limit_up: number | null = 11) => ({ name: "甲", price, pct: 1, limit_up });
  assert.deepEqual(detect(st, "000001", q(10), at(0), "10:00:00", ["持仓"]), [], "第一帧只记,封板状态也只记");
  assert.deepEqual(detect(st, "000001", q(10.2), at(30), "10:00:30", ["持仓"]), [], "不到 1 分钟不判");
  const a = detect(st, "000001", q(10.2), at(60), "10:01:00", ["持仓"]);
  assert.equal(a.length, 1);
  assert.deepEqual([a[0]!.kind, a[0]!.change_pct, a[0]!.sources, a[0]!.ts], ["急拉", 2, ["持仓"], "10:01:00"]);
  assert.match(a[0]!.msg, /1 分钟 \+2\.0%/);
  assert.deepEqual(detect(st, "000001", q(10.4), at(90), "10:01:30", []), [], "5 分钟内同类不再报");
  // 10@0 已滑出 3 分钟窗口,和窗口内最高的 10.4@90 比:跌 3.85%(要是还和 10@0 比就是 0%)
  assert.deepEqual(detect(st, "000001", q(10), at(200), "10:03:20", []).map((x) => [x.kind, x.change_pct]), [["急跌", -3.85]]);
  assert.deepEqual(detect(st, "000001", q(11), at(210), "10:03:30", []).map((x) => x.kind), ["封板"], "急拉还在冷却,只报封板");
  assert.deepEqual(detect(st, "000001", q(10.5), at(260), "10:04:20", []).map((x) => x.kind), ["开板"]);
  // 冷却:每 30 秒涨 1%,一直满足急拉条件 —— 只在 60 秒和冷却期满的 360 秒报
  const st2 = newDetectState();
  const fired: number[] = [];
  for (let t = 0; t <= 420; t += 30) if (detect(st2, "600001", q(10 * (1 + 0.01 * t / 30), null), t * 1000, "", []).some((x) => x.kind === "急拉")) fired.push(t);
  assert.deepEqual(fired, [60, 360]);
  assert.equal(COOLDOWN_MS, 300_000);
  // 没有涨停价(行情没给)就不判封板
  const st3 = newDetectState();
  detect(st3, "000002", q(10, null), 0, "", []);
  assert.deepEqual(detect(st3, "000002", q(10, null), 1000, "", []), []);
  assert.equal(st3.limit.size, 0);
});

test("异动判断:先跌后拉、先拉后跌按窗口内极值比,不漏报不晚报(审查 D #4 反例,每 3 秒一帧)", () => {
  const q = (price: number) => ({ name: "甲", price, pct: 1, limit_up: null });
  const path = (t: number) => (t < 120 ? 10 : t < 150 ? 9.9 : t < 210 ? 10.05 : 9.97);
  const run = (px: (t: number) => number, end: number) => {
    const st = newDetectState();
    const out: [number, string, number | null][] = [];
    for (let t = 0; t <= end; t += 3) for (const a of detect(st, "000001", q(px(t)), t * 1000, "", [])) out.push([t, a.kind, a.change_pct]);
    return out;
  };
  // 10.00 横盘 → 120s 跌到 9.90 → 150s 拉到 10.05(+1.52%)→ 210s 回落 9.97:150s 当即报急拉
  assert.deepEqual(run(path, 240), [[150, "急拉", 1.52]]);
  // 同样走势 10.05 一直保持:也在 150s 报,不用等 10.00 滑出窗口
  assert.deepEqual(run((t) => (t < 210 ? path(t) : 10.05), 300).map((x) => x[0]), [150]);
  // 先拉后跌:10 → 10.2(120s,急拉 2%) → 10.04(150s,较最高跌 1.57%;和最早一帧比只跌 0.4%,以前漏报)
  assert.deepEqual(run((t) => (t < 120 ? 10 : t < 150 ? 10.2 : 10.04), 200), [[120, "急拉", 2], [150, "急跌", -1.57]]);
  // 不到 1 分钟的窗口照样不判
  assert.deepEqual(run((t) => (t < 30 ? 10 : 10.5), 57), []);
});

test("和暴力枚举等价:窗口内任意一帧到现价涨跌 ≥ 1.5% 时报(不计冷却,只看首次)", () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (let round = 0; round < 30; round++) {
    const st = newDetectState();
    const frames: { t: number; p: number }[] = [];
    let p = 10, firstAuto: number | null = null, firstBrute: number | null = null;
    for (let t = 0; t <= 600 && (firstAuto === null || firstBrute === null); t += 3) {
      p = Math.max(1, p * (1 + (rnd() - 0.5) * 0.01));
      p = Math.round(p * 100) / 100;
      frames.push({ t, p });
      if (firstAuto === null && detect(st, "x", { name: "x", price: p, pct: null, limit_up: null }, t * 1000, "", []).some((a) => a.kind === "急拉" || a.kind === "急跌")) firstAuto = t;
      const win = frames.filter((f) => t - f.t <= 180);
      if (firstBrute === null && t - win[0]!.t >= 60 && win.some((f) => Math.abs((p / f.p - 1) * 100) >= 1.5 - 1e-9)) firstBrute = t;
    }
    assert.equal(firstAuto, firstBrute, `第 ${round} 组`);
  }
});

test("行情读取:只认 6 位个股;成交额万元换成元;行情时间必须是今天、上午过 09:30、下午过 13:00", () => {
  const m = wquotesOf([quoteEnv({ "600825": { price: 11, pct: 10, amount_wan: 12345, time: "20261012100003" } })]);
  assert.deepEqual(m.get("600825"), { name: "股600825", price: 11, pct: 10, amount_yuan: 123_450_000, limit_up: 12.1, limit_down: null, quote_time: "20261012100003" });
  const q = (time: string): WQuote => ({ name: "", price: 1, pct: 0, amount_yuan: null, limit_up: null, limit_down: null, quote_time: time });
  assert.equal(inSessionQuote(q("20261012093001"), DAY, "morning"), true);
  assert.equal(inSessionQuote(q("20261012092503"), DAY, "morning"), false, "开盘竞价的报价不进比较");
  assert.equal(inSessionQuote(q("20261012113000"), DAY, "afternoon"), false, "午休前最后一笔不算下午");
  assert.equal(inSessionQuote(q("20261009150003"), DAY, "morning"), false, "节前的报价");
  assert.equal(inSessionQuote(q("202610121000"), DAY, "morning"), false, "格式不对");
});

test("在不在涨跌停价(分板位反馈用):按行情源给的当天涨跌停价比,不分时段;报价不是行情日的、没有涨跌停价的不说", () => {
  const q = (price: number | null, time = "20261012092230", up: number | null = 11, down: number | null = 9): WQuote =>
    ({ name: "", price, pct: 0, amount_yuan: null, limit_up: up, limit_down: down, quote_time: time });
  const ymd = DAY.replaceAll("-", "");
  assert.equal(priceAtLimit(q(11), ymd), "up", "竞价里的价位碰到涨停价也算(页面写成竞价涨停)");
  assert.equal(priceAtLimit(q(9), ymd), "down");
  assert.equal(priceAtLimit(q(10.99), ymd), null, "差一分钱不算");
  assert.equal(priceAtLimit(q(11, "20261009150003"), ymd), null, "上一场的报价不冒充");
  assert.equal(priceAtLimit(q(11, undefined, null, null), ymd), null);
  assert.equal(priceAtLimit(q(null), ymd), null);
  assert.equal(priceAtLimit(undefined, ymd), null);
});

test("昨日梯队收盘后的涨跌停按名单核对,和复盘同一口径:收在跌停价没封死的不算跌停,收在涨停价最后没封住的不算晋级;盘中只看价格", async () => {
  const row = (code: string) => ({ code, name: code, ret: 0, sector: "", boards: 1, times: 1 });
  const list = (codes: string[], total = codes.length) => ({ total, prev_limit: 1, sectors: [], rows: codes.map(row) });
  const names = { broken: list(["600825"]), limit_down: list(["600606"]), consec: null };
  assert.deepEqual([limitByPools("down", "000001", names), limitByPools("down", "600606", names), limitByPools("up", "600825", names), limitByPools("up", "000001", names)], [null, "down", null, "up"]);
  assert.equal(limitByPools("down", "000001", { ...names, limit_down: list(["600606"], 80) }), "down", "名单没列全:不拿它否掉");
  assert.equal(limitByPools("down", "000001", undefined), "down");
  const ctx = tmpCtx();
  try {
    const live = { limit_up: 77, broken: 1, limit_down: 1, highest_board: 5, consec_count: 1, seal_rate: 0.9, broken_rate: 0.1, promotion_1to2: 0.1, promotion_all: 0.1 };
    const quotes = () => { const e = quoteEnv(w.prices); return { ...e, evidence: [...e.evidence, { record_key: "sz000001", field: "limit_down_price", value: 7.26, period: DAY }] }; };
    const w: ReturnType<typeof world> = world({ cn_shortline_live: () => ({ status: "ok", evidence: [], extra: { result: { date: DAY, live, names } } }), tx_quotes_batch: () => quotes() });
    const at = (time: string) => { w.prices["600825"] = { price: 11, pct: 10, limit_up: 11, time }; w.prices["000001"] = { price: 7.26, pct: -10.04, limit_up: 8.88, time }; };
    const c = dial("14:50:00");
    const go = async (hms: string) => { c.set(hms); await poll(ctx, w, c); await new Promise((r) => setTimeout(r, 5)); return (await poll(ctx, w, { clock: () => new Date(c.clock().getTime() + 4_000), set: c.set })).ladder!.rows.map((r) => [r.code, r.limit, r.at_limit]); };
    at("20261012145000");
    assert.deepEqual(await go("14:50:00"), [["600825", "up", true], ["000001", "down", false]], "盘中按价格:名单慢一拍");
    at("20261012150003");
    assert.deepEqual(await go("15:20:00"), [["600825", null, false], ["000001", null, false]]);
  } finally { clean(ctx); }
});

test("名单:持仓和自选只要 A 股(B 股、港美股不进);每只票带上为什么在名单里", async () => {
  const ctx = tmpCtx();
  try {
    await ledgerUpsert(ctx, { kind: "position", record: { symbol: "600825", name: "新华传媒", shares: 100, cost: 5 } });
    await ledgerUpsert(ctx, { kind: "position", record: { symbol: "900901", name: "B股", shares: 100, cost: 1 } });
    await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "300750", name: "宁德时代" } });
    await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "AAPL", name: "苹果" } });
    await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "00700.HK", name: "腾讯" } });
    const snap = await ledgerSnapshot(ctx);
    const { holdings, watch } = myStocks(snap.records, snap.issues);
    assert.deepEqual(holdings, [{ code: "600825", name: "新华传媒" }]);
    assert.deepEqual(watch, [{ code: "300750", name: "宁德时代" }]);
    // 浮动盈亏:旧持有记录的 cost 是每股成本;两个账户合起来算;成本 ≤ 0 算不出比例
    await ledgerUpsert(ctx, { kind: "position", record: { symbol: "600825", name: "新华传媒", account: "另一户", shares: 300, cost: 7 } });
    await ledgerUpsert(ctx, { kind: "position", record: { symbol: "000002", name: "乙", shares: 100, cost: -1 } });
    const s2 = await ledgerSnapshot(ctx);
    const costs = myStocks(s2.records, s2.issues).costs;
    assert.deepEqual(costs.get("600825"), { shares: 400, cost_total: 2600 });
    assert.equal(pnlPct(7.8, costs.get("600825")), 20);
    assert.equal(pnlPct(7.8, costs.get("000002")), null);
    assert.equal(pnlPct(null, costs.get("600825")), null);
    const tags = sourcesOf({
      holdings: [{ code: "600825", name: "" }], watch: [{ code: "600825", name: "" }],
      ladder: { sample_date: PREV, quote_date: DAY, highest: 4, stocks: [{ code: "600825", name: "", boards: 4, label: "4板", sector: "" }] },
      turnover: null, bigcaps: { date: DAY, total: 1, stocks: [{ code: "600519", name: "" }] },
    });
    assert.deepEqual(tags.get("600825"), ["持仓", "自选", "昨日4板"]);
    assert.deepEqual(tags.get("600519"), ["大票"]);
  } finally { clean(ctx); }
});

test("盘中轮询:持仓 / 梯队每次现取,大票 30 秒一次;3 分钟内拉升记成异动并写进当天文件;多个窗口 2.5 秒内共用一次结果", async () => {
  const ctx = tmpCtx();
  try {
    await ledgerUpsert(ctx, { kind: "position", record: { symbol: "000001", name: "甲", shares: 100, cost: 5 } });
    await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "900901", name: "B股" } });
    const w = world();
    for (const s of [...LADDER.map((x) => x.code), "300750", ...BIG.map((x) => x.code)]) w.prices[s] = { price: 10, pct: 1 };
    w.prices["600825"] = { price: 11, pct: 10, limit_up: 11 };
    const c = dial("10:00:00");
    const v1 = await poll(ctx, w, c);
    assert.equal(v1.phase, "morning");
    assert.equal(v1.detecting, true);
    assert.equal(v1.poll_ms, 3000);
    assert.equal(v1.trading_day, true);
    assert.deepEqual(v1.holdings.map((h) => [h.code, h.price, h.pct, h.pnl_pct]), [["000001", 10, 1, 100]]);
    assert.ok(!("shares" in v1.holdings[0]!) && !("cost" in v1.holdings[0]!), "持仓只列价格涨跌,不带股数成本");
    assert.deepEqual(v1.watchlist, [], "B 股不进");
    assert.deepEqual(v1.ladder!.rows.map((r) => [r.code, r.label, r.at_limit, r.limit]), [["600825", "4板", true, "up"], ["000001", "首板", false, null]]);
    assert.equal(v1.turnover!.date, PREV, "昨日成交额前十按梯队的样本日取");
    assert.deepEqual(v1.turnover!.rows.map((r) => r.code), ["300750"]);
    assert.equal(v1.bigcap!.total, 60);
    assert.equal(v1.bigcap!.top.length, 10);
    assert.equal(w.calls.find((x) => x.endpoint === "cn_shortline_ladder")!.args!.date, DAY, "梯队盯今天这一场");
    assert.ok(w.calls.filter((x) => x.endpoint === "tx_quotes_batch").every((x) => JSON.stringify(x.consistency) === '{"mode":"fresh"}'), "连续竞价里行情现取");
    const first = quotesAsked(w).length;
    assert.equal(first, 3 + 60, "持仓、梯队、前十去重后 3 只 + 大票 60 只");

    // 1 秒后另一个窗口来问:共用上一次结果,不再取
    c.set("10:00:01");
    const again = await poll(ctx, w, c);
    assert.equal(again, v1);
    assert.deepEqual((v1 as unknown as { events: unknown[] }).events, [], "轮询结果带当日事件，没有事件是空数组");
    assert.equal(quotesAsked(w).length, first);

    // 同时来两个请求:只取一份
    c.set("10:00:05");
    w.prices["000001"] = { price: 10.05, pct: 1.5 };
    const [p1, p2] = await Promise.all([poll(ctx, w, c), poll(ctx, w, c)]);
    assert.equal(p1, p2);
    const asked = quotesAsked(w).slice(first);
    assert.ok(!asked.includes("600100"), "大票不到 30 秒不重取");
    assert.ok(asked.includes("000001") && asked.includes("600825"));

    // 90 秒后持仓急拉 2%,梯队 4 板开板
    c.set("10:01:30");
    w.prices["000001"] = { price: 10.2, pct: 3, time: "20261012100130" };
    w.prices["600825"] = { price: 10.8, pct: 8, limit_up: 11, time: "20261012100130" };
    const v2 = await poll(ctx, w, c);
    const kinds = v2.alerts.map((a) => `${a.code}${a.kind}`).sort();
    assert.deepEqual(kinds, ["000001急拉", "600825急跌", "600825开板"].sort());
    const up = v2.alerts.find((a) => a.kind === "急拉")!;
    assert.deepEqual([up.ts, up.sources], ["10:01:30", ["持仓", "昨日1板"]]);
    assert.ok(quotesAsked(w).includes("600100"), "过了 30 秒大票重取");
    // 写进当天文件,后台重启后接着显示
    assert.equal(fs.readFileSync(alertsFile(ctx.dataRoot, DAY), "utf8").trim().split("\n").length, 3);
    resetWatchState();
    c.set("10:01:40");
    const v3 = await poll(ctx, w, c);
    assert.equal(v3.alerts.length, 3);
    assert.deepEqual((await shortlineWatchAlerts(ctx, {}, signal, sh("10:02"))).alerts.length, 3);
  } finally { clean(ctx); }
});

test("换存储:判出的异动追加进别的存储,后台重启后照样读回;原数据目录下没有 shortline/alerts", async () => {
  const ctx = tmpCtx();
  const altRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vra-watch-alt-"));
  const alt = userStore(altRoot);
  setUserStoreBackend((root) => (root === ctx.dataRoot ? alt : null));
  try {
    await ledgerUpsert(ctx, { kind: "position", record: { symbol: "000001", name: "甲", shares: 100, cost: 5 } });
    const w = world({ cn_shortline_bigcaps: { status: "ok", evidence: [], extra: { result: { date: DAY, count: 0, stocks: [] } } } });
    for (const s of [...LADDER.map((x) => x.code), "300750"]) w.prices[s] = { price: 10, pct: 1 };
    const c = dial("10:00:00");
    await poll(ctx, w, c);
    c.set("10:01:30");
    w.prices["000001"] = { price: 10.2, pct: 3, time: "20261012100130" };
    const v = await poll(ctx, w, c);
    assert.deepEqual(v.alerts.map((a) => `${a.code}${a.kind}`), ["000001急拉"]);
    assert.equal((await alt.streams.read("watch-alerts", DAY)).length, 1);
    resetWatchState();
    c.set("10:01:40");
    assert.equal((await poll(ctx, w, c)).alerts.length, 1, "重启后从存储读回");
    assert.equal(fs.existsSync(path.join(ctx.dataRoot, "shortline", "alerts")), false);
  } finally { setUserStoreBackend(null); clean(ctx); fs.rmSync(altRoot, { recursive: true, force: true }); }
});

test("竞价和午休的报价不进比较(VA 同口径):午休只清价格基准、保留封板状态,下午一开盘就开板要报;竞价那一笔不当基准", async () => {
  const ctx = tmpCtx();
  try {
    await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "000001", name: "甲" } });
    const w = world({ cn_shortline_bigcaps: { status: "ok", evidence: [], extra: { result: { date: DAY, count: 0, stocks: [] } } } });
    w.prices["000001"] = { price: 11, limit_up: 11, time: "20261012112958" };
    const c = dial("11:29:00");
    const am = await poll(ctx, w, c);
    const atLimit = (v: typeof am) => v.ladder!.rows.find((r) => r.code === "000001")!.at_limit;
    assert.equal(atLimit(am), true);
    c.set("11:31:00");
    const lunch = await poll(ctx, w, c);
    assert.deepEqual([lunch.phase, lunch.detecting, lunch.poll_ms], ["lunch", false, 15000]);
    assert.equal(atLimit(lunch), null, "午休时不说封没封");
    assert.equal(lunch.ladder!.rows.find((r) => r.code === "000001")!.limit, "up", "在不在涨停价不分时段(分板位反馈按时段换说法)");
    c.set("13:00:10");
    w.prices["000001"] = { price: 10.8, limit_up: 11, time: "20261012130008" };
    assert.deepEqual((await poll(ctx, w, c)).alerts.map((a) => a.kind), ["开板"], "上午封板、午后一开盘就炸:封板状态午休时保留,要报开板");
    c.set("13:01:20");
    w.prices["000001"] = { price: 11, limit_up: 11, time: "20261012130118" };
    assert.deepEqual((await poll(ctx, w, c)).alerts.map((a) => a.kind).sort(), ["开板", "封板", "急拉"].sort(), "下午内部的变化照常报(10.8 → 11 同时是 70 秒涨 1.85%);列表里还有刚才那条开板");

    // 开盘竞价:报价时间停在 09:25 的那一笔不进比较
    resetWatchState();
    w.prices["000001"] = { price: 9, limit_up: 11, time: "20261012092503" };
    c.set("09:26:00");
    const auc = await poll(ctx, w, c);
    assert.deepEqual([auc.phase, auc.detecting, auc.poll_ms], ["auction", false, 15000]);
    const base = auc.alerts.length;   // 下午那两条已写进当天文件,重启后接着显示
    c.set("09:30:02");
    assert.equal((await poll(ctx, w, c)).alerts.length, base, "连续竞价开始了但行情还停在竞价那一笔");
    c.set("09:31:10");
    w.prices["000001"] = { price: 9.5, limit_up: 11, time: "20261012093108" };
    await poll(ctx, w, c);
    c.set("09:32:20");
    assert.equal((await poll(ctx, w, c)).alerts.length, base, "9 → 9.5 的竞价差没被当成急拉");
  } finally { clean(ctx); }
});

test("集合竞价和刚收盘:逐只报价十五秒就现取一次、不用存着的;竞价结果、收盘价出来下一拍就换上;午休和收盘价写齐以后才放慢", async () => {
  // 线上 2026-12-28:竞价里一分钟一拍、还许用 5 分钟内存着的,09:25:00 定下的竞价结果 09:26:31 才上屏
  const ctx = tmpCtx();
  try {
    const w = world();
    for (const s of [...LADDER.map((x) => x.code), "300750", ...BIG.map((x) => x.code)]) w.prices[s] = { price: 10, pct: 1 };
    const c = dial("09:20:00");
    const asks = () => w.calls.filter((x) => x.endpoint === "tx_quotes_batch");
    const step = async (hms: string) => {
      const before = asks().length;
      c.set(hms);
      const v = await poll(ctx, w, c);
      const got = asks().slice(before), codes = got.flatMap((x) => (x.args!.codes as string[]).map(bare));
      return { v, focus: codes.includes("600825"), big: codes.includes("600100"), fresh: got.length > 0 && got.every((x) => (x.consistency as { mode?: string } | undefined)?.mode === "fresh") };
    };
    const seen = (x: Awaited<ReturnType<typeof step>>) => x.v.ladder!.rows.find((r) => r.code === "600825")!.price;
    assert.deepEqual(await step("09:24:50").then(({ focus, big, fresh }) => [focus, big, fresh]), [true, true, true], "竞价里现取");
    w.prices["600825"] = { price: 10.6, pct: 6, time: "20261012092503" };
    const fixed = await step("09:25:05");
    assert.deepEqual([fixed.focus, fixed.big, fixed.fresh, seen(fixed)], [true, false, true, 10.6], "竞价结果下一拍就换上;大票仍是三十秒一次");
    assert.equal((await step("09:25:20")).big, true);
    assert.equal(fixed.v.detecting, false, "竞价里照旧不判异动");

    // 收盘集合竞价、收盘后头几分钟:收盘价要等撮合、源站再过一会儿才写齐
    await step("14:59:50");
    w.prices["600825"] = { price: 11, pct: 10, limit_up: 11, time: "20261012150001" };
    const close = await step("15:00:06");
    assert.deepEqual([close.focus, close.fresh, seen(close)], [true, true, 11]);
    const late = await step("15:07:30");
    assert.deepEqual([late.focus, late.fresh], [true, true]);
    assert.deepEqual(await step("15:08:00").then(({ focus }) => focus), false, "收盘价齐了,回到一分钟一次");
    const slow = await step("15:08:40");
    assert.deepEqual([slow.focus, slow.fresh], [true, false], "这时候起可以用存着的");
  } finally { clean(ctx); }
});

test("午休和休市日的逐只报价照旧一分钟一次、可以用存着的", async () => {
  for (const [hms, over] of [["11:40:00", {}], ["09:20:00", { fetch_trade_calendar: calEnv(false) }], ["15:02:00", { fetch_trade_calendar: calEnv(false) }]] as const) {
    const ctx = tmpCtx();
    try {
      const w = world(over);
      for (const s of LADDER.map((x) => x.code)) w.prices[s] = { price: 10, pct: 1 };
      const c = dial(hms);
      await poll(ctx, w, c);
      const first = w.calls.filter((x) => x.endpoint === "tx_quotes_batch");
      assert.ok(first.length > 0 && first.every((x) => x.consistency === undefined), hms);
      c.set(`${hms.slice(0, 5)}:30`);
      await poll(ctx, w, c);
      assert.equal(w.calls.filter((x) => x.endpoint === "tx_quotes_batch").length, first.length, `${hms} 半分钟后不重取`);
    } finally { clean(ctx); }
  }
});

test("今天休市:不判断、间隔 60 秒、写明休市;行情时间不是今天的行标成「不是今天」", async () => {
  const ctx = tmpCtx();
  try {
    await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "000001", name: "甲" } });
    const w = world({
      fetch_trade_calendar: calEnv(false),
      cn_shortline_live: { status: "ok", evidence: [], extra: { result: { date: PREV, live: { limit_up: 24, broken: 15, limit_down: 66, highest_board: 4, consec_count: 7, seal_rate: 0.615, broken_rate: 0.385, promotion_1to2: 0.074, promotion_all: 0.113 } } } },
    });
    w.prices["000001"] = { price: 10, time: "20261009150003" };
    const c = dial("10:00:00");
    const v = await poll(ctx, w, c);
    assert.deepEqual([v.trading_day, v.detecting, v.poll_ms, v.phase_label], [false, false, 60000, "今天休市"]);
    assert.equal(v.watchlist[0]!.today, false);
    assert.equal(w.calls.find((x) => x.endpoint === "cn_shortline_ladder")!.args!.date, PREV, "休市日梯队盯最近一个交易日");
    assert.ok(w.calls.filter((x) => x.endpoint === "tx_quotes_batch").every((x) => x.consistency === undefined), "非连续竞价允许用缓存");
    // 60 秒内再问:不重取行情
    const n = quotesAsked(w).length;
    c.set("10:00:30");
    await poll(ctx, w, c);
    assert.equal(quotesAsked(w).length, n);
  } finally { clean(ctx); }
});

test("取不到的照实说:日历没取到、日历日期对不上、名单没取到、某批行情没取到 —— 不拿旧价冒充现价", async () => {
  const ctx = tmpCtx();
  try {
    await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "000001", name: "甲" } });
    let fail = false;
    const w = world({
      fetch_trade_calendar: calEnv(true, PREV),     // 日期不是今天 = 没取到
      cn_shortline_bigcaps: new Error("网络断了"),
      tx_quotes_batch: () => (fail ? { status: "failed", evidence: [] } : quoteEnv({ "000001": { price: 10, time: "20261012100000" } })),
    });
    const c = dial("10:00:00");
    const v = await poll(ctx, w, c);
    assert.equal(v.trading_day, null);
    assert.equal(v.ladder, null);
    assert.equal(v.bigcap, null);
    assert.match(v.notes.join("\n"), /交易日历没取到/);
    assert.match(v.notes.join("\n"), /500 亿以上大票名单没取到/);
    assert.equal(v.detecting, true, "日历没取到时照常判断,靠行情时间挡节假日");
    assert.equal(v.watchlist[0]!.price, 10);
    fail = true;
    c.set("10:00:04");
    const v2 = await poll(ctx, w, c);
    assert.equal(v2.watchlist[0]!.price, null, "这轮没取到就显示没取到");
    assert.match(v2.notes.join("\n"), /1 批没取到/);
  } finally { clean(ctx); }
});

test("异动回看:坏行跳过;日期要合法、不能是以后;写动作只认 poll;视图已登记", async () => {
  const ctx = tmpCtx();
  try {
    fs.mkdirSync(path.dirname(alertsFile(ctx.dataRoot, PREV)), { recursive: true });
    fs.writeFileSync(alertsFile(ctx.dataRoot, PREV), [
      JSON.stringify({ ts: "10:00:00", code: "000001", name: "甲", kind: "急拉", change_pct: 2, price: 10, pct: 3, msg: "x", sources: [] }),
      "{坏行",
      JSON.stringify({ ts: "10:01:00", code: "00700", name: "港股", kind: "急拉", msg: "x", sources: [] }),
      JSON.stringify({ ts: "10:02:00", code: "000002", name: "乙", kind: "乱写", msg: "x", sources: [] }),
      JSON.stringify({ ts: "10:03:00", code: "000003", name: "丙", kind: "封板", change_pct: null, price: 11, pct: 10, msg: "y", sources: ["自选"] }),
    ].join("\n"));
    assert.deepEqual((await loadAlerts(ctx.dataRoot, PREV)).map((a) => a.code), ["000003", "000001"], "新的在前");
    assert.deepEqual((await shortlineWatchAlerts(ctx, { date: PREV }, signal, sh("10:00"))).alerts.length, 2);
    await assert.rejects(shortlineWatchAlerts(ctx, { date: "2026-13-01" }, signal, sh("10:00")), ServiceError);
    await assert.rejects(shortlineWatchAlerts(ctx, { date: "2026-10-13" }, signal, sh("10:00")), /还没到/);
    await assert.rejects(shortlineWatchAct(ctx, { action: "capture" }, signal), /只能是 poll/);
    assert.ok(listViews().some((v) => v.id === "shortline_watch"));
  } finally { clean(ctx); }
});

test("成交额名单不等大票名单，但仍使用梯队样本日", async () => {
  const ctx = tmpCtx();
  const w = world();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let turnoverStarted!: () => void;
  const started = new Promise<void>((resolve) => { turnoverStarted = resolve; });
  const fetch: typeof w.fetch = async (c, req) => {
    if (req.endpoint === "cn_shortline_bigcaps") await gate;
    if (req.endpoint === "cn_shortline_turnover_top") turnoverStarted();
    return w.fetch(c, req);
  };
  try {
    const pending = shortlineWatchAct(ctx, { action: "poll" }, signal, { fetch, clock: dial("10:00").clock });
    await Promise.race([started, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("成交额请求被大票阻塞")), 1000))]);
    assert.equal(w.calls.find((c) => c.endpoint === "cn_shortline_turnover_top")?.args?.date, PREV);
    release();
    await pending;
    assert.equal(w.calls.filter((c) => c.endpoint === "cn_shortline_bigcaps").length, 1);
    assert.equal(w.calls.filter((c) => c.endpoint === "cn_shortline_turnover_top").length, 1);
  } finally { release(); clean(ctx); }
});

test("重挂载近期快照立即返回并更新，同目录同日隔离", async () => {
  const ctx = tmpCtx(), other = tmpCtx();
  const w = world(), c = dial("10:00");
  try {
    const initial = await poll(ctx, w, c);
    c.set("10:00:04");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const fetch: typeof w.fetch = async (x, req) => {
      if (req.endpoint === "tx_quotes_batch") { entered(); await gate; }
      return w.fetch(x, req);
    };
    const stale = await shortlineWatchAct(ctx, { action: "poll", snapshot: true }, signal, { fetch, clock: c.clock });
    assert.equal(stale.updating, true);
    assert.equal(stale.snapshot_at, sh("10:00").toISOString());
    assert.equal(stale.clock, initial.clock);
    await started;
    const pending = shortlineWatchAct(ctx, { action: "poll" }, signal, { fetch, clock: c.clock });
    release();
    assert.equal((await pending).updating, undefined);
    const separate = await shortlineWatchAct(other, { action: "poll", snapshot: true }, signal, { fetch: w.fetch, clock: c.clock });
    assert.equal(separate.updating, undefined);

  } finally { clean(ctx); clean(other); }
});

test("重挂载快照与普通轮询的受控延迟计时", async () => {
  const a = tmpCtx(), b = tmpCtx(), c = dial("10:00"), w = world();
  let calls = 0;
  const fetch: typeof w.fetch = async (ctx, req) => {
    calls++;
    if (req.endpoint === "tx_quotes_batch") await new Promise((resolve) => setTimeout(resolve, 150));
    return w.fetch(ctx, req);
  };
  try {
    await shortlineWatchAct(a, { action: "poll" }, signal, { fetch, clock: c.clock });
    await shortlineWatchAct(b, { action: "poll" }, signal, { fetch, clock: c.clock });
    c.set("10:00:04");
    calls = 0;
    let start = performance.now();
    await shortlineWatchAct(a, { action: "poll" }, signal, { fetch, clock: c.clock });
    const ordinary = performance.now() - start, ordinaryCalls = calls;
    calls = 0; start = performance.now();
    const snap = await shortlineWatchAct(b, { action: "poll", snapshot: true }, signal, { fetch, clock: c.clock });
    const snapshot = performance.now() - start, snapshotCalls = calls;
    assert.equal(snap.updating, true);
    await shortlineWatchAct(b, { action: "poll" }, signal, { fetch, clock: c.clock });
    console.log(`受控报价延迟150ms: 普通=${ordinary.toFixed(2)}ms/${ordinaryCalls}调用, 快照=${snapshot.toFixed(2)}ms/${snapshotCalls}调用(后台继续)`);
  } finally { clean(a); clean(b); }
});

test("台账身份变更不复用快照或旧在途名单", async () => {
  const ctx = tmpCtx(), w = world(), c = dial("10:00");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  try {
    const watch = await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "000001", name: "合成自选" } });
    const held = await ledgerUpsert(ctx, { kind: "position", record: { symbol: "000002", name: "合成持仓", shares: 100, cost: 10 } });
    await poll(ctx, w, c);
    c.set("10:00:04");
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const slow: typeof w.fetch = async (x, req) => {
      if (req.endpoint === "tx_quotes_batch") { entered(); await gate; }
      return w.fetch(x, req);
    };
    const old = shortlineWatchAct(ctx, { action: "poll" }, signal, { fetch: slow, clock: c.clock });
    await started;
    await ledgerRemove(ctx, { kind: "watch", id: watch.id });
    await ledgerRemove(ctx, { kind: "position", id: held.id });
    const current = await shortlineWatchAct(ctx, { action: "poll", snapshot: true }, signal, { fetch: w.fetch, clock: c.clock });
    assert.equal(current.updating, undefined);
    assert.deepEqual(current.watchlist, []);
    assert.deepEqual(current.holdings, []);
    release(); const oldResult = await old;
    assert.deepEqual(oldResult.watchlist, []);
    assert.deepEqual(oldResult.holdings, []);
    const afterOld = await poll(ctx, w, c);
    assert.deepEqual(afterOld.watchlist, []);
    assert.deepEqual(afterOld.holdings, []);
  } finally { release(); clean(ctx); }
});

test("台账增删与成本修改立即生效，公开名单和数据根隔离", async () => {
  const ctx = tmpCtx(), other = tmpCtx(), w = world();
  let now = sh("10:00"); const clock = () => now;
  const get = (root: ServiceContext, snapshot = false) => shortlineWatchAct(root, { action: "poll", snapshot }, signal, { fetch: w.fetch, clock });
  w.prices["600825"] = { price: 12 };
  w.prices["000002"] = { price: 12 };
  try {
    const watch = await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "600825", name: "自选" } });
    const held = await ledgerUpsert(ctx, { kind: "position", record: { symbol: "000002", name: "持仓", shares: 100, cost: 10 } });
    const first = await get(ctx);
    assert.equal(first.holdings[0]?.pnl_pct, 20);
    await ledgerRemove(ctx, { kind: "watch", id: watch.id });
    await ledgerUpsert(ctx, { kind: "position", record: { ...held, cost: 6 } });
    const changed = await get(ctx, true);
    assert.deepEqual(changed.watchlist, []);
    assert.equal(changed.holdings[0]?.pnl_pct, 100);
    assert.ok(changed.ladder?.rows.some((r) => r.code === "600825"), "公开梯队仍保留同一股票");
    const added = await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "000003", name: "新增" } });
    const next = await get(ctx);
    assert.deepEqual(next.watchlist.map((r) => r.code), ["000003"]);
    assert.equal(next.watchlist[0]?.price, null);
    const trade = await ledgerUpsert(ctx, { kind: "trade", record: { symbol: "000004", name: "流水持仓", type: "opening", date: DAY, shares: 100, price: 8 } });
    assert.ok((await get(ctx)).holdings.some((r) => r.code === "000004"));
    await ledgerRemove(ctx, { kind: "trade", id: trade.id });
    assert.ok(!(await get(ctx, true)).holdings.some((r) => r.code === "000004"));
    const separate = await get(other, true);
    assert.deepEqual(separate.watchlist, []); assert.deepEqual(separate.holdings, []);
    await ledgerRemove(ctx, { kind: "watch", id: added.id });
    now = sh("10:00", "2026-10-13");
    const dayAfter = await get(ctx, true);
    assert.equal(dayAfter.updating, undefined);
    assert.deepEqual(dayAfter.watchlist, []);
  } finally { clean(ctx); clean(other); }
});

test("删除私人来源后历史异动不回流，公开来源仍保留", async () => {
  const ctx = tmpCtx(), w = world(), c = dial("10:00");
  try {
    const watch = await ledgerUpsert(ctx, { kind: "watch", record: { symbol: "600825", name: "合成" } });
    const file = alertsFile(ctx.dataRoot, DAY);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const alert = { ts: "10:00:00", code: "600825", name: "合成", kind: "急拉", change_pct: 2, price: 12, pct: 2, msg: "测试", sources: ["自选", "昨日4板"] };
    fs.writeFileSync(file, JSON.stringify(alert) + "\n");
    assert.deepEqual((await poll(ctx, w, c)).alerts[0]?.sources, ["自选", "昨日4板"]);
    await ledgerRemove(ctx, { kind: "watch", id: watch.id });
    const after = await shortlineWatchAct(ctx, { action: "poll", snapshot: true }, signal, { fetch: w.fetch, clock: c.clock });
    assert.deepEqual(after.alerts[0]?.sources, ["昨日4板"]);
  } finally { clean(ctx); }
});

test("异动的名单标签一律中文：文件里混进的英文键读回来换成中文，中文的不动，认不出的原样，重复的并掉", async () => {
  assert.deepEqual(sourceLabels(["holdings", "watchlist", "ladder", "turnover", "bigcap"]), ["持仓", "自选", "昨日梯队", "昨日成交额前十", "大票"]);
  assert.deepEqual(sourceLabels(["持仓", "昨日3板", "自选"]), ["持仓", "昨日3板", "自选"]);
  assert.deepEqual(sourceLabels(["Watchlist", " watch ", "自选", "别的名单", "", 3, null]), ["自选", "别的名单"]);
  const ctx = tmpCtx();
  try {
    fs.mkdirSync(path.dirname(alertsFile(ctx.dataRoot, DAY)), { recursive: true });
    fs.writeFileSync(alertsFile(ctx.dataRoot, DAY), [
      { ts: "10:00:00", code: "000001", name: "甲", kind: "急拉", change_pct: 3, price: 10, pct: 5, msg: "甲 3 分钟涨 3%", sources: ["holdings", "ladder"] },
      { ts: "10:01:00", code: "000002", name: "乙", kind: "封板", change_pct: null, price: 11, pct: 10, msg: "乙 封板", sources: ["自选"] },
    ].map((a) => JSON.stringify(a)).join("\n") + "\n");
    assert.deepEqual((await loadAlerts(ctx.dataRoot, DAY)).map((a) => a.sources), [["自选"], ["持仓", "昨日梯队"]], "英文键 holdings 读回来是「持仓」：按标签去掉持仓的地方才拦得住");
  } finally { clean(ctx); }
});

test("此刻盘中情绪:中途启动也有全市场家数;另起一路取,20 秒一次;尾盘集合竞价不拿失败盖掉;盘前不取", async () => {
  const ctx = tmpCtx();
  try {
    let n = 0;
    let ok = true;
    const liveEnv = () => (ok
      ? { status: "ok", evidence: [], extra: { result: { date: DAY, live: { limit_up: 52 + n++, broken: 9, limit_down: 3, highest_board: 7, consec_count: 12, seal_rate: 0.85, broken_rate: 0.15, promotion_1to2: 0.31, promotion_all: 0.4 } } } }
      : { status: "error", evidence: [], error: { message: "收盘集合竞价不给数" } });
    const w = world({ cn_shortline_live: () => liveEnv() });
    const c = dial("14:39:46");
    await poll(ctx, w, c);
    await new Promise((r) => setTimeout(r, 10));
    c.set("14:39:50");
    const v2 = await poll(ctx, w, c);
    assert.equal(v2.live_now?.counts?.limit_up, 52);
    assert.ok(v2.live_now?.at);
    assert.equal(w.calls.filter((x) => x.endpoint === "cn_shortline_live").length, 1, "20 秒内不重取");
    c.set("14:40:10");
    await poll(ctx, w, c);
    assert.equal(w.calls.filter((x) => x.endpoint === "cn_shortline_live").length, 2);
    await new Promise((r) => setTimeout(r, 10));
    // 尾盘集合竞价:已有读数就不再取,保留盘中最后的数
    ok = false;
    c.set("14:58:00");
    const v3 = await poll(ctx, w, c);
    assert.equal(v3.live_now?.counts?.limit_up, 53);
    assert.equal(w.calls.filter((x) => x.endpoint === "cn_shortline_live").length, 2);
  } finally { clean(ctx); }

  const pre = tmpCtx();
  try {
    const w = world({ cn_shortline_live: new Error("不该取") });
    await poll(pre, w, dial("09:05:00"));
    assert.equal(w.calls.filter((x) => x.endpoint === "cn_shortline_live").length, 0, "开盘前没有当天的涨停池");
  } finally { clean(pre); }
});

test("休市日:全市场家数给上一个交易日收盘的,取到一次就不再取;没取到隔 20 秒接着取,时限给足", async () => {
  const ctx = tmpCtx();
  try {
    let arrive: () => void = () => {};
    let ok = true;
    const w = world({
      fetch_trade_calendar: calEnv(false),
      cn_shortline_live: (req: { args?: Record<string, unknown> }) => (ok
        ? { status: "ok", evidence: [], extra: { result: { date: req.args!.date, live: { limit_up: 24, broken: 15, limit_down: 66, highest_board: 4, consec_count: 7, seal_rate: 0.615, broken_rate: 0.385, promotion_1to2: 0.074, promotion_all: 0.113 } } } }
        : { status: "failed", evidence: [], errors: [{ source: "eastmoney", error: "2026-10-09 的涨停池没取到" }] }),
    });
    const fetch = w.fetch;
    w.fetch = async (c, req) => { if (req.endpoint === "cn_shortline_live") await new Promise<void>((r) => { arrive = r; }); return fetch(c, req); };
    const asked = () => w.calls.filter((x) => x.endpoint === "cn_shortline_live");
    const settle = async () => { arrive(); await new Promise((r) => setTimeout(r, 10)); };

    ok = false;
    const c = dial("10:00:00");
    assert.deepEqual([(await poll(ctx, w, c)).poll_ms, asked().length], [3000, 0], "还在路上:几秒后来问一次");
    await settle();
    c.set("10:00:15");
    const missed = await poll(ctx, w, c);
    assert.deepEqual([missed.poll_ms, missed.live_now?.counts, asked().length], [15000, null, 1], "没取到:十几秒后就来,不等满一分钟");
    assert.match(missed.live_now!.reason!, /涨停池没取到/);

    ok = true;
    c.set("10:00:30");
    await poll(ctx, w, c); await settle();
    c.set("10:01:30");
    const v = await poll(ctx, w, c);
    assert.deepEqual([v.live_now?.counts?.limit_up, v.live_now?.counts?.limit_down, v.poll_ms], [24, 66, 60000]);
    assert.equal(v.live_now!.at, sh("15:00", PREV).toISOString(), "时刻记的是那一天收盘,不是现在");
    assert.deepEqual(asked().map((x) => x.args), [{ date: PREV }, { date: PREV }]);
    assert.deepEqual(asked().map((x) => x.timeout_ms), [120_000, 120_000], "旧版存的名单要逐张核对着重取,45 秒不够");
    for (const at of ["10:10:00", "11:30:00", "13:00:00"]) { c.set(at); await poll(ctx, w, c); await settle(); }
    assert.equal(asked().length, 2, "收了盘的数不会变,不再取");
  } finally { clean(ctx); }
});

test("此刻盘中情绪:交易日晚上,名单定稿(17:02)以后取全过一次就不再取;有一项没取到的接着取", async () => {
  const ctx = tmpCtx();
  try {
    let down: number | null = 3;
    const w = world({ cn_shortline_live: () => ({ status: "ok", evidence: [], extra: { result: { date: DAY, live: { limit_up: 52, broken: 9, limit_down: down, highest_board: 7, consec_count: 12, seal_rate: 0.85, broken_rate: 0.15, promotion_1to2: 0.31, promotion_all: 0.4 } } } }) });
    const c = dial("16:40:00");
    const at = async (hms: string) => { c.set(hms); await poll(ctx, w, c); await new Promise((r) => setTimeout(r, 5)); return w.calls.filter((x) => x.endpoint === "cn_shortline_live").length; };
    assert.equal(await at("16:40:00"), 1);
    assert.equal(await at("16:41:00"), 1, "收盘后两分钟一次");
    assert.equal(await at("16:42:10"), 2);
    down = null;
    assert.equal(await at("17:03:00"), 3, "定稿以后再取一次");
    down = 3;
    assert.equal(await at("17:05:10"), 4, "跌停家数没取到:接着取");
    for (const hms of ["17:08:00", "17:35:00", "18:00:00", "18:25:00", "18:50:00"]) assert.equal(await at(hms), 4, hms);
    const v = await poll(ctx, w, c);
    assert.deepEqual([v.live_now?.counts?.limit_down, v.live_now?.at?.slice(11, 16)], [3, "09:05"]);
  } finally { clean(ctx); }
});

test("此刻盘中情绪:隔一阵没人看、重新去取还没回来时标 waiting;一直取、一直没取到的不标", async () => {
  const ctx = tmpCtx();
  try {
    let gate: Promise<void> = Promise.resolve(), ok = true;
    const w = world({ cn_shortline_live: () => (ok ? { status: "ok", evidence: [], extra: { result: { date: DAY, live: { limit_up: 52, broken: 9, limit_down: 3, highest_board: 7, consec_count: 12, seal_rate: 0.85, broken_rate: 0.15, promotion_1to2: 0.31, promotion_all: 0.3 } } } } : { status: "error", evidence: [], error: { message: "超时" } }) });
    const slow = { ...w, fetch: (async (x, req) => { if (req.endpoint === "cn_shortline_live") await gate; return w.fetch(x, req); }) as typeof w.fetch };
    const c = dial("10:00:00");
    const at = async (hms: string) => { c.set(hms); const v = await poll(ctx, slow, c); await new Promise((r) => setTimeout(r, 5)); return [v.live_now?.counts?.limit_up, v.live_now?.at?.slice(11, 16), v.live_now?.waiting]; };
    await at("10:00:00");
    assert.deepEqual(await at("10:00:04"), [52, "02:00", undefined]);
    let release!: () => void;
    gate = new Promise((r) => { release = r; }); ok = false;
    assert.deepEqual(await at("10:12:00"), [52, "02:00", true], "先摆十二分钟前的,写明新的正在来");
    release(); await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(await at("10:12:04"), [52, "02:00", undefined], "这一次没取到:不再说正在换新");
    assert.deepEqual(await at("10:12:24"), [52, "02:00", undefined], "接着每 20 秒再取");
  } finally { clean(ctx); }
});

test("此刻盘中情绪带着名单:炸板、跌停、连板是哪几只,和家数同一份;读后台那份、重启后接上次那份都不丢,坏条目不要", async () => {
  const ctx = tmpCtx();
  const row = (code: unknown, name: string, boards: number | null) => ({ code, name, ret: -10.01, sector: "电池", boards, times: 1 });
  const live = { limit_up: 52, broken: 9, limit_down: 41, highest_board: 7, consec_count: 12, seal_rate: 0.85, broken_rate: 0.15, promotion_1to2: 0.31, promotion_all: 0.4 };
  let names: unknown = {
    broken: null, consec: { total: 0, prev_limit: null, sectors: [], rows: [] },
    limit_down: { total: 41, prev_limit: 1, sectors: [{ name: "电池", count: 9 }, { name: "", count: 3 }], rows: [row("600020", "中原高速", 3), row("坏代码", "甲", null), row("600021", "", null)] },
  };
  const w = world({ cn_shortline_live: () => ({ status: "ok", evidence: [], extra: { result: { date: DAY, live, names } } }) });
  const c = dial("10:00:00");
  /** 后台那一轮:取数、发布 */
  const feed = { publish: true, skipDetect: true };
  const act = async (hms: string, deps: { publish?: boolean; skipDetect?: boolean; served?: boolean }) => {
    c.set(hms);
    const v = await shortlineWatchAct(ctx, { action: "poll" }, signal, { fetch: w.fetch, clock: c.clock, ...deps });
    await new Promise((r) => setTimeout(r, 5));
    return v.live_now?.names;
  };
  const want = {
    broken: null, consec: { total: 0, prev_limit: null, sectors: [], rows: [] },
    limit_down: {
      total: 41, prev_limit: 1, sectors: [{ name: "电池", count: 9 }],
      rows: [{ code: "600020", name: "中原高速", ret: -10.01, sector: "电池", boards: 3, times: 1 }, { code: "600021", name: "600021", ret: -10.01, sector: "电池", boards: null, times: 1 }],
    },
  };
  try {
    await act("10:00:00", feed);
    assert.deepEqual(await act("10:00:04", feed), want);
    resetWatchState();
    assert.deepEqual(await act("10:00:08", { served: true }), want, "API 进程读的是后台那份");
    resetWatchState();
    assert.deepEqual(await act("10:00:10", feed), want, "后台重启后接上次那份");
    // 旧的取数进程不带名单:照样出家数
    names = undefined;
    await act("10:00:40", feed);
    assert.equal(await act("10:00:44", feed), undefined);
  } finally { clean(ctx); }
});

test("此刻盘中情绪:后台重启后头一次没取到,接着推重启前那份(写它自己的时刻),不拿空的盖掉", async () => {
  const ctx = tmpCtx();
  try {
    let ok = true;
    const w = world({ cn_shortline_live: () => (ok ? { status: "ok", evidence: [], extra: { result: { date: DAY, live: { limit_up: 52, broken: 9, limit_down: 3, highest_board: 7, consec_count: 12, seal_rate: 0.85, broken_rate: 0.15, promotion_1to2: 0.31, promotion_all: 0.3 } } } } : { status: "error", evidence: [], error: { message: "超时" } }) });
    const c = dial("10:00:00");
    const go = async (hms: string) => { c.set(hms); const v = await shortlineWatchAct(ctx, { action: "poll" }, signal, { fetch: w.fetch, clock: c.clock, publish: true, skipDetect: true }); await new Promise((r) => setTimeout(r, 5)); return [v.live_now?.counts?.limit_up, v.live_now?.at?.slice(11, 16)]; };
    await go("10:00:00");
    assert.deepEqual(await go("10:00:04"), [52, "02:00"]);
    resetWatchState(); ok = false;
    assert.deepEqual(await go("10:01:10"), [52, "02:00"], "刚起来:先接重启前的");
    assert.deepEqual(await go("10:01:14"), [52, "02:00"], "没取到:还是那一份");
    ok = true; await go("10:01:40");
    assert.deepEqual(await go("10:01:44"), [52, "02:01"], "取到了就换新的");
  } finally { clean(ctx); }
});

test("此刻盘中情绪收盘后给够时间:收盘后各池取三次合并、东财请求排队,一次要 20 秒上下,15 秒就掐会一直取不到", async () => {
  // 线上 2026-12-15:15:00–17:00 盯盘这一路每次 15 秒超时,健康检查报 cn_shortline_live 连续失败;服务器上实测一次 19.4 秒
  const live = { status: "ok", evidence: [], extra: { result: { date: DAY, live: { limit_up: 40, broken: 28, limit_down: 31, highest_board: 3, consec_count: 6, seal_rate: 0.59, broken_rate: 0.41, promotion_1to2: 0.14, promotion_all: 0.12 } } } };
  const timeouts = async (hms: string) => {
    const ctx = tmpCtx();
    try {
      const w = world({ cn_shortline_live: live });
      await poll(ctx, w, dial(hms));
      return w.calls.filter((x) => x.endpoint === "cn_shortline_live").map((x) => x.timeout_ms);
    } finally { clean(ctx); }
  };
  const [closed] = await timeouts("15:30:00");
  assert.ok(closed !== undefined && closed >= 45_000, `收盘后至少给 45 秒,实际 ${closed}`);
  assert.deepEqual(await timeouts("10:30:00"), [15_000], "盘中照旧 15 秒(盘中只取一次,20 秒一轮)");
});

