import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import type { ServiceContext } from "../src/service.ts";
import { runView, runViewAction, viewPrepared } from "../src/views.ts";
import { clockOf } from "../src/finance/shortline/intraday.ts";
import { closeScanDue, scanDeps, settledScan } from "../src/finance/shortline/market_scan.ts";
import { watchConfig, type WatchConfig } from "../src/finance/shortline/watch_config.ts";
import { resetMonitorState, warmOwnerFile, marketDrivenElsewhere } from "../src/finance/shortline/monitor_state.ts";
import { snapshots } from "../src/snapshots.ts";
import { carryOver, feedLoop, cfgKeyOf, CLOSE_SCAN_TRIES, LANE_PENDING, LANE_TTL_MS, RECOVERING, servedBoard, servedThemes, warmDelay, warmOnce, WARM_IDLE_MS, WARM_LUNCH_MS, WARM_MAX_AGE_MS, WARM_SESSION_MS, WARM_SCANNING_MS, WARM_PENDING_MS } from "../src/finance/shortline/watch_warm.ts";
import type { WatchBoardView } from "../src/finance/shortline/watch_board.ts";
import { themesQueryOpts, type ThemesOpts, type WatchThemesView } from "../src/finance/shortline/watch_themes.ts";

const signal = new AbortController().signal;
/** 常备发布的快照落在数据目录里的文件(默认实现) */
const warmViewFile = (market: string, name: "board" | "themes") => path.join(market, "snapshots", "watch", `${name}.json`);
/** 像后台进程那样整份换掉一份快照 */
const republish = (market: string, name: "board" | "themes", body: string) => snapshots(market).publish(`watch/${name}`, body);
const today = () => clockOf(new Date()).day;
/** 常备判断「是不是盘中」只看这只钟:固定在一个周三上午(用今天的日期拼,周末跑测试就不是盘中了) */
const sessionClock = () => new Date("2026-12-09T10:00:00+08:00");

function roots() {
  const market = fs.mkdtempSync(path.join(os.tmpdir(), "vra-warm-"));
  const worker: ServiceContext = { repoRoot: process.cwd(), dataRoot: market, python: "/nonexistent/python-for-test", node: process.execPath };
  // 本机 API 进程和后台进程用同一个数据目录
  const user: ServiceContext = { ...worker };
  return { market, worker, user };
}

const board = (extra: Partial<WatchBoardView> & { mark?: number } = {}) => ({ date: today(), clock: "10:00:00", phase: "morning", trading_day: true, quote_day: today(), session: true, poll_ms: 15000, mark: 1, ...extra }) as unknown as WatchBoardView;
const block = (v: string) => ({ data: { v }, reason: null, as_of: "10:00:00", stale: false });
const themes = (extra: Partial<WatchThemesView> = {}) => ({
  date: today(), clock: "10:00:00", phase: "morning", trading_day: true, quote_day: today(), session: true, poll_ms: 15000, updating: false,
  universe: {}, themes: block("t"), flow: block("f"), ladder: block("l"), dragon: block("d"), vane: block("v"), gate: block("g"), auction: block("a"), source: "test", ...extra,
}) as unknown as WatchThemesView;

async function holdInOtherProcess(file: string): Promise<ChildProcess> {
  fs.mkdirSync(path.dirname(file), { recursive: true });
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

test("常备节奏:盘中 5 秒、午休 30 秒、收盘后头几分钟照盘中的走(各块取到的下一圈才写出去,收盘价要赶紧换上)、其余时候(开盘前、收盘后、休市日)1 分钟", () => {
  assert.equal(warmDelay("morning", true), WARM_SESSION_MS);
  assert.equal(warmDelay("auction", null), WARM_SESSION_MS);
  assert.equal(warmDelay("closing_auction", true), WARM_SESSION_MS);
  assert.equal(warmDelay("lunch", true), WARM_LUNCH_MS);
  assert.equal(warmDelay("pre_open", true), WARM_IDLE_MS);
  assert.equal(warmDelay("closed", true), WARM_IDLE_MS);
  assert.equal(warmDelay("morning", false), WARM_IDLE_MS, "工作日休市");
  assert.equal(warmDelay("weekend", null), WARM_IDLE_MS);
  assert.deepEqual(["15:00", "15:07", "15:08", "20:00"].map((hm) => warmDelay("closed", true, hm)), [WARM_SESSION_MS, WARM_SESSION_MS, WARM_IDLE_MS, WARM_IDLE_MS]);
  assert.equal(warmDelay("closed", null, "15:01"), WARM_SESSION_MS, "开没开市还不知道:先按开市的走");
  assert.equal(warmDelay("closed", false, "15:01"), WARM_IDLE_MS, "休市日没有收盘这回事");
  assert.equal(warmDelay("lunch", true, "11:30"), WARM_LUNCH_MS);
});

/** 2026-12-09(周三)北京时间某一刻 */
const bj = (hms: string, day = "2026-12-09") => new Date(`${day}T${hms}+08:00`);

test("收盘后要不要再扫一轮:还没有一轮 15:05 以后才开扫的就要;收盘记录也只认这样的一轮", () => {
  assert.equal(closeScanDue(bj("14:59:40").toISOString(), bj("14:59:59")), false, "还没收盘:归盘中那一套管");
  assert.equal(closeScanDue(bj("14:59:40").toISOString(), bj("15:00:05")), true, "盘中最后一轮是 14:59 开扫的");
  assert.equal(closeScanDue(bj("15:02:00").toISOString(), bj("15:03:00")), true, "15:05 之前开扫的还不算定稿");
  assert.equal(closeScanDue(bj("15:05:10").toISOString(), bj("15:06:00")), false);
  assert.equal(closeScanDue(bj("15:05:10").toISOString(), bj("23:30:00")), false, "有了就整晚不再扫");
  assert.equal(closeScanDue(null, bj("16:00:00")), true, "一轮都没扫过(收盘后才启动)");
  assert.equal(closeScanDue(bj("15:06:00", "2026-12-08").toISOString(), bj("15:10:00")), true, "只有昨天的:今天的还没扫");
  assert.equal(settledScan(bj("14:59:40").toISOString(), "2026-12-09"), false);
  assert.equal(settledScan(bj("15:05:00").toISOString(), "2026-12-09"), true);
  assert.equal(settledScan(bj("10:00:00", "2026-12-12").toISOString(), "2026-12-11"), true, "周六扫到的还是周五的收盘价");
  assert.equal(settledScan(bj("15:30:00", "2026-12-08").toISOString(), "2026-12-09"), false);
  assert.equal(settledScan(null, "2026-12-09"), false);
});

test("收盘后接着扫全市场,到有一轮 15:05 以后开扫的为止;休市日不扫;一直扫不成也有上限", async () => {
  const { worker } = roots();
  let ticks = 0, from: string | null = bj("14:59:40").toISOString(), now = bj("15:00:20");
  const deps = {
    board: async () => board({ phase: "closed" }), themes: async () => themes({ phase: "closed" } as never),
    tick: async () => { ticks++; }, scannedFrom: () => from, clock: () => now, lanes: false as const,
  };
  assert.equal(await warmOnce(worker, signal, deps), WARM_SESSION_MS);
  assert.equal(ticks, 1, "15:00 刚过:盘中最后一轮是收盘集合竞价之前的价,接着扫");
  from = bj("15:01:30").toISOString(); now = bj("15:02:30");
  await warmOnce(worker, signal, deps);
  assert.equal(ticks, 2, "15:05 之前开扫的还不算");
  from = bj("15:05:20").toISOString(); now = bj("15:06:30");
  await warmOnce(worker, signal, deps);
  now = bj("20:00:00");
  assert.equal(await warmOnce(worker, signal, deps), WARM_IDLE_MS);
  assert.equal(ticks, 2, "有了定稿时刻以后开扫的一轮:不再扫");

  const off = roots().worker;
  from = null; now = bj("15:10:00");
  await warmOnce(off, signal, { ...deps, board: async () => board({ phase: "closed", trading_day: false }) });
  assert.equal(ticks, 2, "休市日不扫");
  await warmOnce(off, signal, { ...deps, clock: () => bj("16:00:00", "2026-12-12") });
  assert.equal(ticks, 2, "周末不扫");

  // 源站一直坏着(一轮都扫不成):这个进程当天最多要这么多次,一分钟算一次
  const down = roots().worker;
  for (let i = 0; i < CLOSE_SCAN_TRIES + 5; i++) { now = new Date(bj("15:10:00").getTime() + i * 60_000); await warmOnce(down, signal, deps); }
  assert.equal(ticks, 2 + CLOSE_SCAN_TRIES);
  // 第二天收盘后重新算
  now = bj("15:10:00", "2026-12-10");
  await warmOnce(down, signal, deps);
  assert.equal(ticks, 3 + CLOSE_SCAN_TRIES);
});

test("收盘后头几分钟几秒转一圈:补扫的次数按分钟算,到定稿时刻(15:05)还扫得动", async () => {
  const { worker } = roots();
  let ticks = 0, last = 0, now = bj("15:00:00");
  const deps = {
    board: async () => board({ phase: "closed" }), themes: async () => themes({ phase: "closed" } as never),
    tick: async () => { ticks++; last = now.getTime(); }, scannedFrom: () => bj("14:59:40").toISOString(), clock: () => now,
  };
  // 五秒一圈转到 15:06:源站一直没给出 15:05 以后开扫的一轮,每一圈都还在要
  let rounds = 0;
  for (let t = bj("15:00:00").getTime(); t <= bj("15:06:00").getTime(); t += WARM_SESSION_MS) { now = new Date(t); rounds++; assert.equal(await warmOnce(worker, signal, deps), WARM_SESSION_MS); }
  assert.equal(ticks, rounds);
  assert.ok(rounds > CLOSE_SCAN_TRIES * 2, "按圈数算的话三十次两分半钟就用完了,15:05 那一轮轮不到");
  assert.equal(last, bj("15:06:00").getTime());
  // 之后照旧一分钟一次,总共半小时
  for (let t = bj("15:07:00").getTime(); t <= bj("16:00:00").getTime(); t += WARM_IDLE_MS) { now = new Date(t); await warmOnce(worker, signal, deps); }
  assert.equal(last, bj("15:29:00").getTime());
});

test("今天头一轮全市场扫描要先取五千多只的名单:不等它,盘中面板和题材先写出来;扫着的时候不重复起、隔几秒来看;今天扫过以后照旧等它", async () => {
  const { market, worker } = roots();
  let ticks = 0, finish = () => {}, from: string | null = bj("15:06:00", "2026-12-08").toISOString(), mark = 1;
  const deps = {
    board: async () => board({ mark, phase: "closed" }), themes: async () => themes({ phase: "closed" } as never), lanes: false as const,
    clock: () => bj("20:00:00"), scannedFrom: () => from,
    tick: () => { ticks++; return new Promise<void>((r) => { finish = r; }); },
  };
  const read = (name: "board" | "themes") => JSON.parse(fs.readFileSync(warmViewFile(market, name), "utf8")).view;
  assert.equal(await warmOnce(worker, signal, deps), WARM_SCANNING_MS, "还在扫:不等满一分钟,隔几秒来看");
  assert.equal(read("board").mark, 1);
  assert.equal(read("themes").themes.data.v, "t");
  mark = 2;
  assert.equal(await warmOnce(worker, signal, deps), WARM_SCANNING_MS);
  assert.equal(ticks, 1, "扫着的时候不再起一轮");
  assert.equal(read("board").mark, 2, "扫着的时候面板照样换新");
  finish(); from = bj("20:00:05").toISOString();
  await new Promise((r) => setImmediate(r));
  assert.equal(await warmOnce(worker, signal, deps), WARM_IDLE_MS, "扫完:回到平常的节拍");
  assert.equal(ticks, 1);

  // 头一轮没扫成、还没到再扫的时候(tickMarket 马上就回):照常节拍,不每隔几秒来问一次把收盘后补扫的次数用光
  from = null;
  assert.equal(await warmOnce(worker, signal, { ...deps, tick: async () => { ticks++; } }), WARM_IDLE_MS);
  assert.equal(ticks, 2);

  // 今天扫过了:题材要用这一轮的报价,等它扫完再算
  const session = { ...deps, clock: sessionClock, board: async () => board({ mark: 3 }) };
  from = bj("09:59:00").toISOString();
  let done = false;
  const round = warmOnce(worker, signal, session).then((ms) => { done = true; return ms; });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(ticks, 3);
  assert.equal(done, false);
  assert.equal(read("board").mark, 3, "盘中面板不靠这一轮扫描,先写出来");
  finish();
  assert.equal(await round, WARM_SESSION_MS);
});

test("点「刷新」全市场覆盖:后台在扫的时候只重读它扫好的,不在 API 进程里再扫一遍", async () => {
  const { market, user } = roots();
  const was = scanDeps.fetch;
  let asked = 0;
  scanDeps.fetch = (async () => { asked++; throw new Error("不该去取"); }) as typeof scanDeps.fetch;
  const child = await holdInOtherProcess(warmOwnerFile(market));
  try {
    resetMonitorState();
    fs.writeFileSync(path.join(market, "market-scan.json"), JSON.stringify({ day: today(), expected: 1, stocks: [{ symbol: "sh600001", name: "甲" }], quotes: [], completed_at: "2026-12-25T02:40:00.000Z", duration_ms: 3000, running: false, error: null, failed_batches: 0, repaired: 0, cycle: 7 }));
    const got = await runViewAction(user, "market_scan", { action: "refresh" }, signal) as { completed_at: string | null };
    assert.equal(got.completed_at, "2026-12-25T02:40:00.000Z", "给的是后台扫好的那一轮");
    assert.equal(asked, 0, "API 进程没有自己去取");
  } finally { await kill(child); }
  // 没有别的进程在扫(单进程形态):照常自己扫
  resetMonitorState();
  try { await runViewAction(user, "market_scan", { action: "refresh" }, signal); assert.ok(asked > 0); }
  finally { scanDeps.fetch = was; resetMonitorState(); }
});

test("推一轮:写下盘中面板和题材面板;读数没变(只有时刻变了)不重写", async () => {
  const { market, worker } = roots();
  let ticks = 0, n = 0;
  const deps = {
    board: async () => board({ clock: `10:00:0${n}` }),
    themes: async () => themes({ clock: `10:00:0${n}` }),
    tick: async () => { ticks++; },
    clock: sessionClock,
  };
  await warmOnce(worker, signal, deps);
  const f = warmViewFile(market, "board");
  const first = JSON.parse(fs.readFileSync(f, "utf8"));
  assert.equal(first.view.mark, 1);
  assert.equal(typeof first.cfg, "string");
  assert.equal((fs.statSync(f).mode & 0o777).toString(8), "600");
  assert.ok(fs.existsSync(warmViewFile(market, "themes")));
  n = 1;
  await warmOnce(worker, signal, deps);
  assert.equal(JSON.parse(fs.readFileSync(f, "utf8")).at, first.at, "只有时刻变了:不重写");
  await warmOnce(worker, signal, { ...deps, board: async () => board({ mark: 2 }) });
  assert.equal(JSON.parse(fs.readFileSync(f, "utf8")).view.mark, 2, "读数变了:重写");
  assert.equal(ticks, 3, "盘中顺带扫全市场");
  // 休市日不扫全市场
  const next = await warmOnce(worker, signal, { ...deps, board: async () => board({ trading_day: false }) });
  assert.equal(next, WARM_IDLE_MS);
  assert.equal(ticks, 3);
});

test("盯盘名单那一份自己一条循环:按它给的间隔一轮接一轮(扣掉这一轮花的时间、最少歇半秒);常备的锁没拿到时不跑;出错不断;停得下来", async () => {
  const { worker } = roots();
  const waits: number[] = [];
  let owning = false, rounds = 0, now = 0, pending: (() => void) | null = null;
  const stop = feedLoop(worker, signal, () => owning, {
    clock: () => now,
    later: (fn, ms) => { waits.push(ms); pending = fn; return () => { pending = null; }; },
    feed: async () => {
      rounds++;
      if (rounds === 1) { now += 1_200; return 3_000; }      // 这一轮花了 1.2 秒:再等 1.8 秒
      if (rounds === 2) { now += 5_000; return 3_000; }      // 花得比间隔还久:只歇半秒
      if (rounds === 3) throw new Error("取数挂了");          // 出错不断:按空闲间隔再来
      return 15_000;
    },
  });
  const tick = async () => { const fn = pending; pending = null; fn?.(); await new Promise((r) => setImmediate(r)); };
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([rounds, waits], [0, [1_000]], "锁还没拿到:不跑,1 秒后再看");
  owning = true;
  await tick(); await tick(); await tick(); await tick();
  assert.equal(rounds, 4);
  assert.deepEqual(waits, [1_000, 1_800, 500, 15_000, 15_000]);
  stop();
  assert.equal(pending, null, "停掉时取消了排着的下一轮");
  await tick();
  assert.equal(rounds, 4, "停掉以后不再跑");
});

test("刚重启那一轮各块都「正在取」:不盖掉上次写好的读数,2 秒后再看;取到了照常节拍", async () => {
  const { market, worker } = roots();
  const pending = { data: null, reason: "正在取", as_of: null, stale: false };
  const deps = { tick: async () => {}, themes: async () => themes(), clock: sessionClock };
  await warmOnce(worker, signal, { ...deps, board: async () => board({ breadth: block("old"), ranks: block("r") } as never) });
  // 模拟重启:内存里写过的记录不在了,文件还在
  const next = await warmOnce(worker, signal, { ...deps, board: async () => board({ breadth: pending, ranks: block("r2") } as never) });
  const v = JSON.parse(fs.readFileSync(warmViewFile(market, "board"), "utf8")).view;
  assert.deepEqual(v.breadth.data, { v: "old" }, "正在取的块留旧读数");
  assert.deepEqual(v.ranks.data, { v: "r2" }, "取到的块照常换新");
  assert.equal(next, WARM_PENDING_MS);
  // 换了一天:旧读数不能留
  const tomorrow = board({ date: "2099-01-01", breadth: pending } as never);
  await warmOnce(worker, signal, { ...deps, board: async () => tomorrow });
  assert.equal(JSON.parse(fs.readFileSync(warmViewFile(market, "board"), "utf8")).view.breadth.data, null);
  const done = await warmOnce(worker, signal, { ...deps, board: async () => board({ breadth: block("new") } as never) });
  assert.equal(done, WARM_SESSION_MS);
});

test("休市日重启:有一块取得慢,头一分钟每 2 秒看一眼,之后每分钟看一眼,取到了最多再等一分钟就换上(原来要等满 10 分钟)", async () => {
  const { worker } = roots();
  const pending = { data: null, reason: "正在取", as_of: null, stale: false };
  const deps = { themes: async () => themes(), tick: async () => { throw new Error("休市日不扫全市场"); }, clock: () => new Date("2027-01-01T10:00:00+08:00") };
  const waits: number[] = [];
  for (let i = 0; i < 32; i++) waits.push(await warmOnce(worker, signal, { ...deps, board: async () => board({ trading_day: false, breadth: pending } as never) }));
  assert.deepEqual([...new Set(waits.slice(0, 30))], [WARM_PENDING_MS]);
  assert.deepEqual(waits.slice(30), [WARM_IDLE_MS, WARM_IDLE_MS]);
  // 没取到的那一块 30 秒后就该再试(watch_board.ts 的 drive),也不能被这一圈拖住
  const failed = { data: null, reason: "这次没取到:源站断开", as_of: null, stale: false };
  assert.equal(await warmOnce(worker, signal, { ...deps, board: async () => board({ trading_day: false, breadth: failed } as never) }), WARM_IDLE_MS);
});

test("夜里重启:收盘以后写的那份隔了几个小时也接着用(读数不再动,文件就一直停在那一刻);盘中写的过了一刻钟不用", () => {
  const at = (hm: string) => Date.parse(`2026-12-09T${hm}:00+08:00`);
  const pending = { data: null, reason: "正在取", as_of: null, stale: false };
  const now = { date: "2026-12-09", phase: "closed", trading_day: true, breadth: pending };
  const carried = (writtenAt: string, nowAt: string, old: object = {}) => carryOver(now, { at: at(writtenAt), cfg: "k", view: { ...now, breadth: block("old"), ...old } }, "k", at(nowAt)).breadth;
  assert.deepEqual(carried("17:12", "21:45"), block("old"));
  assert.deepEqual(carried("14:50", "15:01"), block("old"));
  assert.deepEqual(carried("14:50", "15:30"), pending, "盘中的数隔了四十分钟:不当成现在的");
  assert.deepEqual(carried("09:40", "13:20", { trading_day: false, phase: "weekend" }), block("old"), "休市日看的是上一个交易日,也不再动");
  assert.deepEqual(carried("17:12", "21:45", { date: "2026-12-08" }), pending, "换了一天的不用");
});

test("API 进程:常备不在别的进程时照常现算;在别的进程时直接回文件、按要的分块裁剪;口径不同、停更、换日都退回现算", async () => {
  resetMonitorState();
  const { market, worker, user } = roots();
  await warmOnce(worker, signal, { board: async () => board(), themes: async () => themes(), tick: async () => {}, clock: () => new Date() });
  assert.equal(await servedBoard(user), null, "没有别的进程常备:不回文件");
  const holder = await holdInOtherProcess(warmOwnerFile(market));
  try {
    resetMonitorState();
    assert.equal(marketDrivenElsewhere(market), true);
    assert.equal(((await servedBoard(user)) as unknown as { mark: number }).mark, 1);
    const all = (await servedThemes(user, {}, await watchConfig(user)))!;
    assert.deepEqual(all.flow, block("f"));
    const two = (await servedThemes(user, { parts: ["vane", "themes"] }, await watchConfig(user)))!;
    assert.deepEqual([two.themes, two.vane, two.flow, two.gate, two.auction], [block("t"), block("v"), null, null, null]);
    assert.equal(await servedThemes(user, { parts: ["themes", "vane"] }, await watchConfig(user)), two, "同一份文件、同样的分块:同一个对象");
    assert.equal(await servedThemes(user, { flow_source: "eastmoney" }, await watchConfig(user)), null, "指定数据源:现算");
    assert.notEqual(await servedThemes(user, { flow_source: "auto" }, await watchConfig(user)), null);
    // 二级题材:默认给最热的 300 个,0 = 全部,别的条数照裁
    const f0 = warmViewFile(market, "themes");
    const raw0 = JSON.parse(fs.readFileSync(f0, "utf8"));
    const l2 = Array.from({ length: 320 }, (_, i) => ({ code: `T${i}` }));
    await republish(market, "themes", JSON.stringify({ ...raw0, view: { ...raw0.view, themes: { ...block("t"), data: { level1: [], level2: l2, truncated: false } } } }));
    const cfg0 = await watchConfig(user);
    const lvl = async (o: ThemesOpts) => ((await servedThemes(user, o, cfg0))!.themes!.data as unknown as { level2: unknown[]; truncated: boolean });
    assert.deepEqual([(await lvl({})).level2.length, (await lvl({})).truncated], [300, true]);
    assert.deepEqual([(await lvl({ themes_limit: 0 })).level2.length, (await lvl({ themes_limit: 0 })).truncated], [320, false]);
    assert.equal((await lvl({ themes_limit: 50 })).level2.length, 50);
    await republish(market, "themes", JSON.stringify(raw0));

    // 经页面请求的入口:一次也不现取(python 不存在,现取就会失败)
    const viaPage = await runViewAction(user, "shortline_watch_themes", { action: "poll", parts: ["ladder"] }, signal) as WatchThemesView;
    assert.deepEqual([viaPage.ladder, viaPage.themes], [block("l"), null]);
    assert.equal(((await runView(user, "shortline_watch_board", {}, signal)) as unknown as { mark: number }).mark, 1);
    // GET 带查询串:按 parts 裁,不同裁法指纹不同;同样的裁法指纹一样
    const pa = (await viewPrepared(user, "shortline_watch_themes", { parts: "ladder" }))!;
    const pb = (await viewPrepared(user, "shortline_watch_themes", { parts: "ladder,themes" }))!;
    assert.deepEqual([(pa.body as WatchThemesView).ladder, (pa.body as WatchThemesView).themes], [block("l"), null]);
    assert.notEqual(pa.etag, pb.etag);
    assert.equal((await viewPrepared(user, "shortline_watch_themes", { parts: "ladder" }))!.etag, pa.etag);
    assert.equal(await viewPrepared(user, "shortline_watch_themes", { flow_source: "eastmoney" }), null, "指定数据源:没有现成的");
    assert.deepEqual(themesQueryOpts({ parts: "ladder,别的,vane", flow_source: "x", themes_limit: "0" }), { parts: ["ladder", "vane"], themes_limit: 0 });

    // 用户改过盯盘规则:题材口径不同,退回现算;盘中面板不受影响
    const cfgFile = path.join(user.dataRoot, "shortline", "watch-config.json");
    fs.mkdirSync(path.dirname(cfgFile), { recursive: true });
    fs.writeFileSync(cfgFile, JSON.stringify({ universe: { concept_min_members: 6 } }));
    assert.equal(await servedThemes(user, {}, await watchConfig(user)), null);
    assert.notEqual(await servedBoard(user), null);
    fs.rmSync(cfgFile);

    // 停更太久(后台进程停了)
    const f = warmViewFile(market, "board");
    const raw = JSON.parse(fs.readFileSync(f, "utf8"));
    await republish(market, "board", JSON.stringify({ ...raw, at: Date.now() - WARM_MAX_AGE_MS - 1000 }));
    assert.equal(await servedBoard(user), null);
    // 换了日子
    await republish(market, "board", JSON.stringify({ ...raw, view: { ...raw.view, date: "2020-01-02" } }));
    assert.equal(await servedBoard(user), null);
    // 坏文件
    await republish(market, "board", "{");
    assert.equal(await servedBoard(user), null);
  } finally {
    await kill(holder);
    resetMonitorState();
  }
});

test("双进程形态的本机 API 进程只读快照:后台进程不在也回上一次的(标出来)、不看发布时刻、从不现取;改过规则的由后台按规则另算一份", async () => {
  resetMonitorState();
  const prevEnv = process.env.VRA_BACKGROUND_PROCESS;
  process.env.VRA_BACKGROUND_PROCESS = "separate";
  const { market, worker, user } = roots();
  try {
    const base = { board: async () => board(), themes: async () => themes(), tick: async () => {}, clock: () => new Date() };
    await warmOnce(worker, signal, { ...base, lanes: false });
    // 后台进程这会儿不在(被系统杀掉、正在重启;测试里就是没人拿着常备的锁):照回上一次的,有数的块标出来
    const b = (await servedBoard(user)) as unknown as { mark: number };
    assert.equal(b.mark, 1);
    const t = (await servedThemes(user, {}, await watchConfig(user)))!;
    assert.deepEqual([t.flow!.data, t.flow!.stale, t.flow!.reason], [block("f").data, true, RECOVERING]);
    // 读数没变就不重新发布:发布时刻再早也照回(只读快照的进程不看它)
    const f = warmViewFile(market, "board");
    const raw = JSON.parse(fs.readFileSync(f, "utf8"));
    await republish(market, "board", JSON.stringify({ ...raw, at: Date.now() - WARM_MAX_AGE_MS * 4 }));
    assert.notEqual(await servedBoard(user), null);
    // 经页面请求的入口:没有现成的那天也不现取(python 不存在,现取会起取数进程)
    await republish(market, "board", JSON.stringify({ ...raw, view: { ...raw.view, date: "2020-01-02" } }));
    assert.equal(await servedBoard(user), null, "换了日子:没有现成的");
    await republish(market, "board", JSON.stringify(raw));

    // 改过盯盘规则(本机 API 和后台进程读同一份规则):后台这一轮还是按旧规则算的,先登记、回「正在算」,不在 API 进程里现算
    const cfgFile = path.join(user.dataRoot, "shortline", "watch-config.json");
    fs.mkdirSync(path.dirname(cfgFile), { recursive: true });
    fs.writeFileSync(cfgFile, JSON.stringify({ universe: { concept_min_members: 6 } }));
    const mine = await watchConfig(user);
    const key = cfgKeyOf(mine);
    const pend = (await servedThemes(user, {}, mine))!;
    assert.deepEqual([pend.flow!.data, pend.flow!.reason, pend.updating, pend.poll_ms], [null, LANE_PENDING, true, 2_000]);
    await new Promise((r) => setTimeout(r, 20));
    const book = JSON.parse((await snapshots(market).read("watch/lanes"))!.body) as Record<string, { at: number; cfg: unknown }>;
    assert.deepEqual(Object.keys(book), [key], "登记的是这套规则的口径指纹");
    // 后台下一轮读到的就是新规则:常备那份直接按它算,不再另算一份
    const ran: string[] = [];
    const lanes = async (_c: ServiceContext, cfg: WatchConfig, lane: string) => { ran.push(lane); assert.equal(cfgKeyOf(cfg), lane); return themes({ flow: block("按另一套规则") } as never); };
    await warmOnce(worker, signal, { ...base, themes: async () => themes({ flow: block("按新规则") } as never), lanes });
    assert.deepEqual(ran, [], "登记的规则就是后台这一轮用的,不重复算");
    assert.deepEqual((await servedThemes(user, {}, mine))!.flow!.data, block("按新规则").data);
    // 登记的规则和后台用的不是同一套(规则刚又改过、后台还在用上一套):后台另算一份,之后回那一份
    const other = { ...mine, universe: { ...mine.universe, concept_min_members: 9 } } as WatchConfig;
    const otherKey = cfgKeyOf(other);
    assert.equal((await servedThemes(user, {}, other))!.flow!.reason, LANE_PENDING);
    await new Promise((r) => setTimeout(r, 20));
    await warmOnce(worker, signal, { ...base, lanes });
    assert.deepEqual(ran, [otherKey]);
    assert.deepEqual((await servedThemes(user, {}, other))!.flow!.data, block("按另一套规则").data);
    // 一键更新那几分钟,登记的可能还是旧版本的 API 进程:规则里没有新加的项,按默认值补上照算,不整段报错
    const { wide_names: _new, ...oldGrades } = other.grades;
    const oldCfg = { ...other, grades: oldGrades } as unknown as WatchConfig, oldKey = cfgKeyOf(oldCfg);
    await snapshots(market).publish("watch/lanes", JSON.stringify({ [oldKey]: { cfg: oldCfg, at: Date.now() } }));
    const got: unknown[] = [];
    await warmOnce(worker, signal, { ...base, lanes: async (_c, cfg, l) => { got.push([l, cfg.grades.wide_names.length > 0, cfg.universe.concept_min_members]); return themes(); } });
    assert.deepEqual(got, [[oldKey, true, 9]]);
    // 5 分钟没人再用:后台不再替它算
    await snapshots(market).publish("watch/lanes", JSON.stringify({ [otherKey]: { cfg: other, at: Date.now() - LANE_TTL_MS - 1000 } }));
    ran.length = 0;
    await warmOnce(worker, signal, { ...base, lanes });
    assert.deepEqual(ran, []);
    fs.rmSync(cfgFile);
  } finally {
    if (prevEnv === undefined) delete process.env.VRA_BACKGROUND_PROCESS; else process.env.VRA_BACKGROUND_PROCESS = prevEnv;
    resetMonitorState();
  }
});

test("常备只在独立的后台进程里起:单进程形态(直接跑 API、测试)不起,照旧由页面带动", async () => {
  const { registerBackgroundService, registeredBackgroundServices, startBackgroundServices } = await import("../src/background_services.ts");
  const { warmIsLocal } = await import("../src/finance/shortline/monitor_state.ts");
  assert.ok(registeredBackgroundServices().includes("finance-watch-warm"));
  let starts = 0;
  registerBackgroundService("warm-only-probe", () => { starts++; return () => {}; }, { workerOnly: true });
  const ctx = roots().worker;
  const stop = startBackgroundServices(ctx);
  try {
    assert.equal(starts, 0, "只在后台进程起的服务:单进程不起");
    assert.equal(warmIsLocal(ctx.dataRoot), false, "常备没在本进程起");
  } finally { stop(); }
});
