import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import { ledgerUpsert, type ServiceContext } from "../src/service.ts";
import { loadAlerts, resetWatchState, shortlineWatchAct } from "../src/finance/shortline/watch.ts";
import {
  CURSOR_KIND, EVENTS_SNAPSHOT, deliverToUser, detectRunCount, feedMarket, readEventWindow, resetMarketState, type MarketEvent, type MarketQuoteIn,
} from "../src/finance/shortline/watch_market.ts";
import { snapshots } from "../src/snapshots.ts";
import { userStore } from "../src/user_store.ts";

const DAY = "2026-10-12";
const PREV = "2026-10-09";
const sh = (hms: string) => new Date(`${DAY}T${hms.length === 5 ? `${hms}:00` : hms}+08:00`);
const signal = new AbortController().signal;
const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const ctxOf = (dataRoot: string): ServiceContext => ({ repoRoot: process.cwd(), dataRoot, python: "python3", node: process.execPath });
const key = (c: string) => `${/^6/.test(c) ? "sh" : "sz"}${c}`;

type Q = { price: number; pct?: number; limit_up?: number; time: string };
/** 假取数:梯队里只有 600825(公开名单),大票和前十为空;行情按 prices 表回 */
function world() {
  const prices: Record<string, Q> = {};
  const fetch = async (_ctx: ServiceContext, req: { endpoint: string; args?: Record<string, unknown> }) => {
    if (req.endpoint === "fetch_trade_calendar") return { envelope: { status: "ok", evidence: Object.entries({ last_trading_day: DAY, previous_trading_day: PREV, is_today_trading_day: true, session_phase: "continuous" }).map(([field, value]) => ({ field, value, period: DAY })) } };
    if (req.endpoint === "cn_shortline_ladder") return { envelope: { status: "ok", evidence: [], extra: { result: { quote_date: DAY, sample_date: PREV, stocks: [{ code: "600825", name: "新华传媒", boards: 2, label: "2板", sector: "出版" }], highest: 2 } } } };
    if (req.endpoint === "cn_shortline_turnover_top") return { envelope: { status: "ok", evidence: [], extra: { result: { date: PREV, stocks: [] } } } };
    if (req.endpoint === "cn_shortline_bigcaps") return { envelope: { status: "ok", evidence: [], extra: { result: { date: DAY, count: 0, stocks: [] } } } };
    if (req.endpoint === "cn_shortline_live") return { envelope: { status: "error", evidence: [] } };
    if (req.endpoint === "tx_quotes_batch") {
      const codes = (req.args!.codes as string[]).filter((c) => prices[c]);
      return { envelope: { status: "ok", evidence: codes.flatMap((c) => Object.entries({ price: prices[c]!.price, change_pct: prices[c]!.pct ?? 0, limit_up_price: prices[c]!.limit_up ?? 99, quote_time: prices[c]!.time, security_name: `股${c}`, turnover_amount: 1000 })
        .map(([field, value]) => ({ record_key: key(c), field, value, period: DAY }))) } };
    }
    throw new Error(`没料到的端点 ${req.endpoint}`);
  };
  return { fetch, prices };
}

test("两个使用者自选不同:同一轮行情各自只看到自己范围内的异动;两人共有的票只判一次", async () => {
  resetWatchState();
  const shared = tmp("vra-shared-"), a = ctxOf(tmp("vra-ua-")), b = ctxOf(tmp("vra-ub-"));
  try {
    await ledgerUpsert(a, { kind: "watch", record: { symbol: "000001", name: "甲" } });
    await ledgerUpsert(b, { kind: "watch", record: { symbol: "000002", name: "乙" } });
    const w = world();
    let now = sh("10:00:00");
    const poll = (ctx: ServiceContext) => shortlineWatchAct(ctx, { action: "poll" }, signal, { fetch: w.fetch, clock: () => now, sharedRoot: shared });
    for (const c of ["000001", "000002", "600825"]) w.prices[c] = { price: 10, time: "20261012100000" };
    await poll(a); await poll(b);
    assert.equal(detectRunCount(), 3, "第一轮:三只票各判一次(600825 两人都有)");
    now = sh("10:01:30");
    for (const c of ["000001", "000002", "600825"]) w.prices[c] = { price: 10.3, pct: 3, time: "20261012100130" };
    const va = await poll(a), vb = await poll(b);
    assert.equal(detectRunCount(), 6, "判定次数 = 票数,不是 票数 × 人数");
    assert.deepEqual(va.alerts.map((x) => `${x.code}${x.kind}`).sort(), ["000001急拉", "600825急拉"]);
    assert.deepEqual(vb.alerts.map((x) => `${x.code}${x.kind}`).sort(), ["000002急拉", "600825急拉"]);
    assert.deepEqual(va.alerts.find((x) => x.code === "000001")!.sources, ["自选"]);
    assert.deepEqual(vb.alerts.find((x) => x.code === "600825")!.sources, ["昨日2板"], "名单标签按各自的名单换上");
    assert.equal((await loadAlerts(a.dataRoot, DAY)).length, 2);
    assert.equal((await loadAlerts(b.dataRoot, DAY)).length, 2);
    const win = await readEventWindow(shared, DAY);
    assert.deepEqual(win.events.map((e) => e.seq), [1, 2, 3]);
    assert.ok(win.events.every((e) => !("sources" in e)), "共用事件不带名单标签");
  } finally {
    resetWatchState();
    for (const d of [shared, a.dataRoot, b.dataRoot]) fs.rmSync(d, { recursive: true, force: true });
  }
});

const q = (price: number, limit_up: number | null = null): MarketQuoteIn => ({ name: "股", price, pct: 1, limit_up });
const at = (s: number) => sh("10:00:00").getTime() + s * 1000;
const CODES = ["000001", "000002", "000003", "000004", "000005"];

test("1,000 个使用者:判定次数不随人数增长;每人只拿到自己范围内的事件", async () => {
  resetMarketState();
  const shared = tmp("vra-shared-"), base = tmp("vra-users-");
  try {
    const roots = Array.from({ length: 1000 }, (_, i) => path.join(base, `u${i}`));
    for (const [s, px] of [[0, 10], [90, 10.3]] as const) {
      for (let i = 0; i < roots.length; i++) await feedMarket(shared, DAY, at(s), "10:00:00", CODES.map((c) => [c, q(px)] as [string, MarketQuoteIn]));
    }
    assert.equal(detectRunCount(), CODES.length * 2, "两轮 × 5 只,与 1,000 人无关");
    const win = await readEventWindow(shared, DAY);
    assert.equal(win.events.length, 5);
    let total = 0;
    for (let i = 0; i < roots.length; i++) {
      const mine = CODES[i % CODES.length]!;
      const got = await deliverToUser(roots[i]!, DAY, win.events, 0, new Map([[mine, ["自选"]]]), at(90));
      assert.deepEqual(got.alerts.map((x) => x.code), [mine]);
      total += got.alerts.length;
    }
    assert.equal(total, 1000);
  } finally { resetMarketState(); fs.rmSync(shared, { recursive: true, force: true }); fs.rmSync(base, { recursive: true, force: true }); }
});

function deliverInChild(root: string, events: MarketEvent[]): ChildProcess & { out: Promise<string> } {
  const mod = path.resolve("src/finance/shortline/watch_market.ts");
  const code = `const m=await import(${JSON.stringify(mod)});const got=await m.deliverToUser(${JSON.stringify(root)},${JSON.stringify(DAY)},${JSON.stringify(events)},0,new Map([["000001",["自选"]]]),${at(90)});console.log(JSON.stringify(got.alerts.map(a=>a.kind)));`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] }) as ChildProcess & { out: Promise<string> };
  child.out = new Promise((resolve, reject) => {
    let buf = "";
    child.stdout!.on("data", (d) => { buf += d; });
    child.once("exit", (c) => (c === 0 ? resolve(buf.trim()) : reject(new Error(`子进程退出 ${c}`))));
  });
  return child;
}

test("两个进程同时为同一人筛选:同一事件只交出一次", async () => {
  const root = tmp("vra-u-");
  try {
    const events: MarketEvent[] = Array.from({ length: 40 }, (_, i) => ({
      seq: i + 1, id: `${DAY}|000001|x|${i}`, at: at(i * 400), ts: "10:00:00", code: "000001", name: "甲", kind: i % 2 ? "急跌" : "急拉",
      change_pct: 2, price: 10, pct: 1, msg: "m",
    }));
    // 同一进程里并发
    const [x, y] = await Promise.all([deliverToUser(root, DAY, events, 0, new Map([["000001", ["自选"]]]), at(90)), deliverToUser(root, DAY, events, 0, new Map([["000001", ["自选"]]]), at(90))]);
    assert.equal(x.alerts.length + y.alerts.length, 40);
    assert.ok(x.alerts.length === 0 || y.alerts.length === 0);
    // 两个子进程抢同一份游标
    const root2 = tmp("vra-u2-");
    try {
      const [c1, c2] = [deliverInChild(root2, events), deliverInChild(root2, events)];
      const outs = (await Promise.all([c1.out, c2.out])).map((s) => JSON.parse(s) as string[]);
      assert.equal(outs[0]!.length + outs[1]!.length, 40, "合起来正好一份");
      const again = await deliverToUser(root2, DAY, events, 0, new Map([["000001", ["自选"]]]), at(90));
      assert.deepEqual(again.alerts, [], "再筛没有新的");
    } finally { fs.rmSync(root2, { recursive: true, force: true }); }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("判定方重启(清进程内状态)后不重复产出已发布的事件,序号接着编;别的进程占着判定位时只读", async () => {
  resetMarketState();
  const shared = tmp("vra-shared-"), user = tmp("vra-u-");
  let holder: ChildProcess | null = null;
  try {
    const tags = new Map([["000001", ["自选"]]]);
    await feedMarket(shared, DAY, at(0), "10:00:00", [["000001", q(10)]]);
    const r1 = await feedMarket(shared, DAY, at(90), "10:01:30", [["000001", q(10.3)]]);
    assert.deepEqual(r1.events.map((e) => [e.seq, e.kind]), [[1, "急拉"]]);
    const d1 = await deliverToUser(user, DAY, r1.events, r1.before, tags, at(90));
    assert.equal(d1.alerts.length, 1);
    resetMarketState();
    // 重启后 2 分钟内再拉一次:冷却按已发布事件恢复,不再产出
    await feedMarket(shared, DAY, at(100), "10:01:40", [["000001", q(10)]]);
    const r2 = await feedMarket(shared, DAY, at(170), "10:02:50", [["000001", q(10.4)]]);
    assert.deepEqual(r2.events.map((e) => e.seq), [1], "没有新事件");
    assert.deepEqual((await deliverToUser(user, DAY, r2.events, r2.before, tags, at(170))).alerts, []);
    // 过了冷却:序号从 2 接着编
    await feedMarket(shared, DAY, at(420), "10:07:00", [["000001", q(10)]]);
    const r3 = await feedMarket(shared, DAY, at(490), "10:08:10", [["000001", q(10.3)]]);
    assert.deepEqual(r3.events.map((e) => e.seq), [1, 2]);
    assert.deepEqual((await deliverToUser(user, DAY, r3.events, r3.before, tags, at(490))).alerts.map((x) => x.kind), ["急拉"]);
    // 另一个进程占着判定位:本进程不判,只读快照
    resetMarketState();
    const runs = detectRunCount();
    fs.mkdirSync(path.join(shared, "watch"), { recursive: true });
    holder = await holdInOtherProcess(path.join(shared, "watch", "detect.owner"));
    const r4 = await feedMarket(shared, DAY, at(600), "10:10:00", [["000001", q(11)]]);
    assert.equal(r4.held, false);
    assert.equal(detectRunCount(), runs, "没判");
    assert.deepEqual(r4.events.map((e) => e.seq), [1, 2], "读到的是快照里的");
    // 游标文档一天一份,过天清
    await userStore(user).docs.put(CURSOR_KIND, PREV, JSON.stringify({ seq: 9, cooldown: {} }));
    await userStore(user).docs.remove(CURSOR_KIND, DAY);
    await deliverToUser(user, DAY, r4.events, 2, tags, at(600));
    assert.deepEqual((await userStore(user).docs.list(CURSOR_KIND)).map((d) => d.id), [DAY]);
  } finally {
    if (holder) await kill(holder);
    resetMarketState();
    fs.rmSync(shared, { recursive: true, force: true }); fs.rmSync(user, { recursive: true, force: true });
  }
});

test("持仓成本、股数和名单标签不出现在共用目录的任何文件里", async () => {
  resetWatchState();
  const shared = tmp("vra-shared-"), u = ctxOf(tmp("vra-u-"));
  try {
    await ledgerUpsert(u, { kind: "position", record: { symbol: "000001", name: "甲", shares: 4321, cost: 7.77 } });
    const w = world();
    let now = sh("10:00:00");
    const poll = () => shortlineWatchAct(u, { action: "poll" }, signal, { fetch: w.fetch, clock: () => now, sharedRoot: shared });
    w.prices["000001"] = { price: 10, time: "20261012100000" };
    w.prices["600825"] = { price: 10, time: "20261012100000" };
    await poll();
    now = sh("10:01:30");
    w.prices["000001"] = { price: 10.3, pct: 3, time: "20261012100130" };
    const v = await poll();
    assert.equal(v.holdings[0]!.pnl_pct, 32.56, "浮动盈亏照常按人算");
    assert.deepEqual(v.alerts.map((x) => [x.code, x.sources]), [["000001", ["持仓"]]]);
    assert.ok(await snapshots(shared).read(EVENTS_SNAPSHOT), "共用事件已发布");
    const files: string[] = [];
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(p); } };
    walk(shared);
    assert.ok(files.length > 0);
    for (const f of files) {
      if (f.endsWith(".owner")) continue;
      const text = fs.readFileSync(f, "utf8");
      for (const bad of ["7.77", "4321", "32.56", "cost", "shares", "pnl", "持仓", "自选", "sources"]) assert.ok(!text.includes(bad), `${path.relative(shared, f)} 里出现了 ${bad}`);
    }
    assert.equal(fs.existsSync(path.join(shared, "shortline")), false, "个人的异动和游标不在共用目录");
  } finally {
    resetWatchState();
    fs.rmSync(shared, { recursive: true, force: true }); fs.rmSync(u.dataRoot, { recursive: true, force: true });
  }
});

async function holdInOtherProcess(file: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["-e", `const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync(${JSON.stringify(file)});db.exec("PRAGMA busy_timeout=0; BEGIN IMMEDIATE");console.log("held");setInterval(()=>{},1e6);`], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((resolve, reject) => {
    child.stdout!.once("data", () => resolve());
    child.once("exit", (code) => reject(new Error(`holder exited ${code}`)));
  });
  return child;
}
async function kill(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => { child.once("exit", () => resolve()); child.kill("SIGKILL"); });
}
