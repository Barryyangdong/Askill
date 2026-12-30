/**
 * 个股公共读数的盘后预算:不等打开,收盘后把「当天涨停、上龙虎榜、自己自选和持仓涉及的股票」的
 * 个股档案公共部分、分时、整段日 K,以及自选、持仓股票的预约披露 / 解禁 / 分红、未来 90 天宏观日历都取好、算好,放进数据根的个股缓存。
 * 之后到下一次开盘前,打开个股抽屉、个股页、事件日历都只读缓存,不去源站;没覆盖到的股票照旧现取,取到的同样进缓存。
 *
 * - 什么时候做:交易日 18:00 起(龙虎榜傍晚才出)备当天;第二天 09:00 前、休市日全天,没备过最近一个交易日就补。
 *   盘中不做(不和盯盘抢源站限速)。一天最多试 3 次。
 * - 做多少:股票最多 STOCK_MAX 只(先自己的持仓、自选,再当天涨停,再龙虎榜),公告类最多 EVENTS_MAX 只(只看自己的 A 股股票)。
 *   一只接一只取,每只之间停 PAUSE_MS;分时一次取 12 只。300 只大约是:K 线 2 页 + 复权因子 1 次、分时 25 次、公告 3 次 / 只,
 *   名字 6 次;一晚上一两千次请求,分散在十来分钟里。
 * - 🔴 隐私:持仓和自选只在子进程内存里合成一个代码集合,用完就丢;个股缓存里只有按代码存的公开读数和不带代码的进度
 *   (日子、时刻、条数)。个人成交、持仓、金额都不经过这里,也不进 AI。
 * - 内存:在一个子进程里做(堆上限 PREPARE_HEAP_MB,常驻 Python 只起 1 个),和复盘补数的子进程排队(heavy_slot.ts),不同时跑;
 *   后台进程本身只留一个定时器和进度文件。每只股票取完、算完就丢,整轮不攒东西(网站版 2026-12-19 按 150 只上下跑一整轮,
 *   堆最高约 80 MB、做完回到 44 MB,只加载模块就占 42 MB)。进度文件记着正在做哪一部分(step)和这一轮堆用到过多少(heap_mb);
 *   子进程异常退出(堆满了、被杀)时父进程把原因、停在哪一部分记进 failure —— 子进程的报错只打在启动它的终端里,关了就没了。
 * - 只在 `scripts/start` 的独立后台进程里跑(workerOnly);进度写在 `stock-cache/prepare.json`。
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import v8 from "node:v8";

import { registerBackgroundService } from "../background_services.ts";
import { fetchEndpoint, ledgerSnapshot, type ServiceContext } from "../service.ts";
import { addDays, fetchMacro, isCnFundOrBond, MACRO_PREPARE_DAYS, quoteNames } from "./events.ts";
import { inHeavySlot } from "./heavy_slot.ts";
import { afterFirstFeed } from "./shortline/monitor_state.ts";
import { todayBusy } from "./review_today.ts";
import { heldFromLedger, MY_STOCK_KINDS } from "./holdings.ts";
import { quoteCodeOf } from "./schedule.ts";
import { cachedCalendar } from "./shortline/calendar_cache.ts";
import { readDaily } from "./shortline/dragon_review.ts";
import { clockOf, fetchTodayCalendar } from "./shortline/intraday.ts";
import { chartOf } from "./shortline/kline_chart.ts";
import { dossierPublic, ladderDayOf, prepareMinutes, resolveWindow } from "./shortline/stock_dossier.ts";
import { cachedNames, purgeStockCache, readPrepareState, writePrepareState, writeStockCache, type PrepareFailure, type PrepareState } from "./shortline/stock_cache.ts";
import { symbolOf } from "./shortline/theme_calc.ts";
import { prepareDayNotices } from "./shortline/day_notices.ts";
import { prepareDayBars } from "./shortline/theme_bars.ts";
import { warmTacticsCatalog } from "./tactics.ts";

/** 股票(档案、分时、日 K)每天最多预算几只 */
export const STOCK_MAX = 300;
/** 公告类(预约披露、解禁、分红)每天最多预算几只 */
export const EVENTS_MAX = 300;
/** 交易日几点起备当天(龙虎榜傍晚才出) */
export const READY_HM = "18:00";
export const PREPARE_HEAP_MB = 256;
export const MAX_ATTEMPTS = 3;
const PAUSE_MS = 200;
const IDLE_MS = 10 * 60_000;
const RUN_LIMIT_MS = 60 * 60_000;
const NAMES_MAX = 5000;
const NAMES_BATCH = 50;
const CAL_ENDPOINTS = ["next_disclosure", "em_lockup_expiry", "em_dividend_history"] as const;

const weekday = (day: string) => { const w = new Date(`${day}T00:00:00Z`).getUTCDay(); return w !== 0 && w !== 6; };

/**
 * 该备哪个交易日:交易日 18:00 后是当天;交易日 09:00–18:00 不备(盘中、等龙虎榜);其余时候是最近一个已收盘的交易日。
 * tradingDates 是本机记住的近一个月交易日(升序),没有就按工作日算。
 */
export function targetDay(today: string, hm: string, todayTrading: boolean, tradingDates: string[]): string | null {
  if (todayTrading) {
    if (hm >= READY_HM) return today;
    if (hm >= "09:00") return null;
  }
  const before = tradingDates.filter((d) => d < today);
  if (before.length) return before[before.length - 1]!;
  let d = today;
  for (let i = 0; i < 10; i++) { d = addDays(d, -1); if (weekday(d)) return d; }
  return null;
}

/** 还能接着做吗:交易日 09:00–18:00 停下(交易时段别和盯盘抢源站) */
export function stockWindowOpen(now: Date, root: string): boolean {
  const { day, hm } = clockOf(now);
  const cal = cachedCalendar(root, day, hm);
  const trading = cal ? cal.facts.is_today_trading_day : weekday(day);
  return !(trading && hm >= "09:00" && hm < READY_HM);
}

/**
 * 持仓和自选合成一个代码集合(只在内存里):持仓在前。只认 6 位沪深京代码。
 * 台账读不了(坏了)就当没有,不挡后面的涨停、龙虎榜。
 */
export async function followedCodes(users: ServiceContext[]): Promise<string[]> {
  const held = new Set<string>(), watched = new Set<string>();
  for (const u of users) {
    try {
      const snap = await ledgerSnapshot(u, MY_STOCK_KINDS);
      for (const h of heldFromLedger(snap.records, snap.issues)) if (/^\d{6}$/.test(h.symbol)) held.add(h.symbol);
      for (const r of snap.records.watch ?? []) { const s = typeof r.symbol === "string" ? r.symbol : ""; if (/^\d{6}$/.test(s)) watched.add(s); }
    } catch { /* 台账读不了:当没有 */ }
  }
  return [...new Set([...held, ...watched])];
}

/** 股票集合:自己关注的(持仓、自选)→ 当天涨停 → 龙虎榜;去重、截到 max */
export function stockSet(followed: string[], limitUp: string[], dragon: string[], max = STOCK_MAX): string[] {
  return [...new Set([...followed, ...limitUp, ...dragon])].filter((s) => /^\d{6}$/.test(s) && symbolOf(s)).slice(0, max);
}

export interface StockPrepareDeps {
  fetch?: typeof fetchEndpoint;
  users?: (ctx: ServiceContext) => ServiceContext[];
  chart?: typeof chartOf;
  dossier?: typeof dossierPublic;
  minutes?: typeof prepareMinutes;
  dayBars?: typeof prepareDayBars;
  dayNotices?: typeof prepareDayNotices;
  window?: typeof resolveWindow;
  dragon?: typeof readDaily;
  macro?: typeof fetchMacro;
  tactics?: typeof warmTacticsCatalog;
  open?: () => boolean;
  pauseMs?: number;
  now?: () => Date;
  /** 此刻堆用了多少 MB(测试用;默认读 V8) */
  heap?: () => number;
  /** 隔多久看一次堆(毫秒;测试用) */
  heapEveryMs?: number;
}

const heapNowMb = () => v8.getHeapStatistics().used_heap_size / 1048576;
/** 堆比上次记下的又涨了这么多(MB)就马上记一笔,免得在一部分中间撞顶时进度文件里还是这一部分开头的读数 */
const HEAP_NOTE_STEP_MB = 32;
const HEAP_EVERY_MS = 2_000;

/** 做一轮。返回是不是全做完了(中途进了交易时段、被叫停 = false,做到哪算哪) */
export async function prepareStocks(ctx: ServiceContext, day: string, signal: AbortSignal, deps: StockPrepareDeps = {}): Promise<boolean> {
  const startedAt = (deps.now ?? (() => new Date()))();
  const prev = readPrepareState(ctx);
  // 上一次异常退出的记录照旧带着(重试做完了也看得出前面那次是怎么停的)
  const state: PrepareState = { day, started_at: startedAt.toISOString(), counts: {},
    ...(prev.attempts ? { attempts: prev.attempts } : {}), ...(prev.failure ? { failure: prev.failure } : {}) };
  // 堆:隔几秒看一次、记最高值;换一部分、或比上次记下的又涨了 HEAP_NOTE_STEP_MB,就写进进度文件 ——
  // 撞了堆上限,进程当场中止,文件里留着停在哪一部分、堆当时多大
  const heapNow = deps.heap ?? heapNowMb;
  let peak = 0, noted = 0;
  const note = () => { peak = Math.max(peak, heapNow()); noted = peak; state.heap_mb = Math.round(peak); writePrepareState(ctx, state); };
  const mark = (step: string) => { state.step = step; note(); };
  const sampler = setInterval(() => { peak = Math.max(peak, heapNow()); if (peak - noted >= HEAP_NOTE_STEP_MB) note(); }, deps.heapEveryMs ?? HEAP_EVERY_MS);
  sampler.unref();
  try {
    mark("stocks");
    return await prepareSteps(ctx, day, signal, deps, { state, startedAt, mark, peak: () => Math.round(Math.max(peak, heapNow())) });
  } finally { clearInterval(sampler); }
}

async function prepareSteps(ctx: ServiceContext, day: string, signal: AbortSignal, deps: StockPrepareDeps,
  run: { state: PrepareState; startedAt: Date; mark: (step: string) => void; peak: () => number }): Promise<boolean> {
  const fetch = deps.fetch ?? fetchEndpoint;
  const now = deps.now ?? (() => new Date());
  const open = deps.open ?? (() => stockWindowOpen(now(), ctx.dataRoot));
  const pause = deps.pauseMs ?? PAUSE_MS;
  const rest = () => (pause ? new Promise((r) => setTimeout(r, pause)) : Promise.resolve());
  const going = () => !signal.aborted && open();
  const { state, startedAt, mark } = run;
  const today = clockOf(startedAt).day;
  const counts = state.counts!;

  // 1. 股票集合(只在内存里)
  const followed = await followedCodes((deps.users ?? ((c: ServiceContext) => [c]))(ctx));
  let limitUp: string[] = [];
  try {
    const r = await fetch(ctx, { endpoint: "cn_shortline_board_ladder", args: { date: day }, consistency: { mode: "prefer_cache" }, signal });
    const l = ladderDayOf(r.envelope, day);
    if (l.ok) limitUp = l.stocks.map((s) => s.code);
  } catch { if (signal.aborted) return false; }
  let dragon: string[] = [];
  try { dragon = (await (deps.dragon ?? readDaily)(ctx, day, false, signal)).rows.map((r) => String(r.symbol ?? "").slice(0, 6)); }
  catch { if (signal.aborted) return false; }
  const stocks = stockSet(followed, limitUp, dragon);
  const eventCodes = followed.filter((s) => !isCnFundOrBond(s) && symbolOf(s)).slice(0, EVENTS_MAX);
  counts.stocks = stocks.length;

  // 2. 名字表(公开的代码 → 名字):事件日历补名字先查它
  if (going()) {
    mark("names");
    const want = [...new Set([...followed, ...stocks])];
    const names = cachedNames(ctx);
    const missing = want.filter((s) => !names[s]);
    for (let i = 0; i < missing.length && going(); i += NAMES_BATCH) {
      try {
        const r = await fetch(ctx, { endpoint: "tx_quotes_batch", args: { codes: missing.slice(i, i + NAMES_BATCH).map(quoteCodeOf) }, consistency: { mode: "prefer_cache" }, signal });
        for (const [k, v] of quoteNames(r.envelope)) names[k] = v;
      } catch { if (signal.aborted) return false; }
    }
    const keys = Object.keys(names);
    for (const k of keys.slice(0, Math.max(0, keys.length - NAMES_MAX))) delete names[k];
    try { writeStockCache(ctx, null, "names", names); } catch { /* 下次再存 */ }
    counts.names = Object.keys(names).length;
  }

  // 3. 分时(一次 12 只)
  if (going()) { mark("minute"); counts.minute = await (deps.minutes ?? prepareMinutes)(ctx, stocks, signal, now()); }

  // 4. 整段日 K(和完整个股页同一份;已经是收盘后算的就跳过)
  counts.kline = 0;
  if (going()) mark("kline");
  for (const s of stocks) {
    if (!going()) break;
    const sym = symbolOf(s)!;
    if (sym.startsWith("bj")) continue;
    try {
      const r = await (deps.chart ?? chartOf)(ctx, { six: s, exchange: sym.startsWith("sh") ? "SH" : "SZ", period: "day", adjust: "qfq" }, { now: now() });
      if (r.ok) counts.kline++;
      if (!("cached" in r && r.cached)) await rest();
    } catch { if (signal.aborted) return false; }
  }

  // 题材走势用的不复权日线:上证和当天涨停的(题材页默认看的就是它们)
  if (going()) {
    mark("daybars");
    counts.daybars = await (deps.dayBars ?? prepareDayBars)(ctx, day, limitUp.map((s) => symbolOf(s)).filter((s): s is string => s !== null), signal, { fetch, now, going, rest });
  }
  // 当天涨停的各自那天的公告(晚上还会再出,过了半小时有人看时后台再补)
  if (going()) {
    mark("notices");
    counts.notices = await (deps.dayNotices ?? prepareDayNotices)(ctx, day, limitUp, signal, { fetch, now, going, rest });
  }

  // 5. 档案公共部分(涨停池、题材、龙虎榜是全市场一份,前面取过以后每只只是挑出它自己的那几行)
  counts.dossier = 0;
  if (going()) {
    mark("dossier");
    try {
      const win = await (deps.window ?? resolveWindow)(ctx, { date: day }, today, signal);
      for (const s of stocks) {
        if (!going()) break;
        try { await (deps.dossier ?? dossierPublic)(ctx, s, win, today, now(), signal); counts.dossier++; }
        catch { if (signal.aborted) return false; }
      }
    } catch { if (signal.aborted) return false; }
  }

  // 6. 公告类:每只的预约披露、解禁、分红(快照按代码存;这一轮里已经取过的不重取)
  counts.events = 0;
  if (going()) mark("events");
  for (const s of eventCodes) {
    if (!going()) break;
    let got = 0;
    for (const endpoint of CAL_ENDPOINTS) {
      try {
        const r = await fetch(ctx, { endpoint, symbol: s, consistency: { mode: "prefer_cache", max_age_ms: Math.max(1, now().getTime() - startedAt.getTime()) }, signal });
        if ((r.envelope as { status?: unknown }).status !== "failed") got++;
        if (!r.cached) await rest();
      } catch { if (signal.aborted) return false; }
    }
    if (got === CAL_ENDPOINTS.length) counts.events++;
  }

  // 7. 宏观日历:未来 90 天一份,事件日历不管看几天都从里面挑
  if (going()) {
    mark("macro");
    const from = today;
    const got = await (deps.macro ?? fetchMacro)(ctx, from, addDays(from, MACRO_PREPARE_DAYS), { mode: "fresh" }, signal, now()).catch(() => ({ failed: "没取到" }));
    counts.macro = "events" in got ? got.events.length : -1;
  }

  // 8. 战法页的指标目录、预设、面板状态(按程序和面板的版本记住,页面打开不用再起 Python)
  if (going()) { mark("tactics"); try { await (deps.tactics ?? warmTacticsCatalog)(ctx, signal); } catch { /* 页面打开时再问 */ } }

  // 9. 个股缓存收拾:几天没碰的 K 线、分时、档案删掉
  mark("purge");
  purgeStockCache(ctx, "kline", 3 * 86_400_000);
  // 抽屉那一小份(十来 KB)留过长假:节后第一次打开先给节前那份、后台补
  purgeStockCache(ctx, "daily", 12 * 86_400_000);
  purgeStockCache(ctx, "minute", 3 * 86_400_000);
  purgeStockCache(ctx, "daybars", 10 * 86_400_000);
  purgeStockCache(ctx, "notices", 10 * 86_400_000);
  purgeStockCache(ctx, "dossier", 5 * 86_400_000);
  purgeStockCache(ctx, "theme", 10 * 86_400_000);
  purgeStockCache(ctx, "earnings", 30 * 86_400_000);

  const done = going();
  // heap_mb 是这一整轮的最高值;做完了不留 step
  const last: PrepareState = {
    ...state, counts, heap_mb: run.peak(), finished_at: done ? now().toISOString() : undefined,
    note: done ? `${day} 备好了 ${counts.stocks} 只股票、${counts.events} 只的公告` : `${day} 没做完(进了交易时段或被叫停),下一轮接着做`,
  };
  if (done) delete last.step;
  writePrepareState(ctx, last);
  return done;
}

// ---------------------------------------------------------------- 调度(后台进程)

/** 推一轮:该备的日子还没备好、今天没试满 3 次,就在子进程里备。返回下一轮隔多久 */
export async function stockPrepareOnce(ctx: ServiceContext, signal: AbortSignal, deps: { now?: () => Date; run?: (day: string) => Promise<boolean>; tradingDates?: string[]; todayTrading?: boolean } = {}): Promise<number> {
  const now = (deps.now ?? (() => new Date()))();
  const { day: today, hm } = clockOf(now);
  const root = ctx.dataRoot;
  let todayTrading = deps.todayTrading, dates = deps.tradingDates;
  if (todayTrading === undefined || !dates) {
    const facts = await fetchTodayCalendar(ctx, today, fetchEndpoint, signal);
    todayTrading ??= facts ? facts.is_today_trading_day : weekday(today);
    dates ??= cachedCalendar(root, today, hm)?.tradingDates ?? [];
  }
  const day = targetDay(today, hm, todayTrading, dates);
  if (!day) return IDLE_MS;
  // 今天的复盘常备收盘后还在干活(龙虎榜要到傍晚才定稿):先让它,免得排在个股预算后面
  if (todayBusy(root)) return IDLE_MS;
  const state = readPrepareState(ctx);
  if (state.day === day && state.finished_at) return IDLE_MS;
  const tried = state.attempts && state.attempts.on === today ? state.attempts.n : 0;
  if (tried >= MAX_ATTEMPTS) return IDLE_MS;
  writePrepareState(ctx, { ...state, attempts: { on: today, n: tried + 1 } });
  await (deps.run ?? ((d) => inHeavySlot(() => prepareInChild(ctx, d, signal), ctx)))(day);
  return IDLE_MS;
}

const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), "stock_prepare_child.ts");
/** 子进程报错留多少字(只用来认出退出原因) */
const STDERR_TAIL = 16 * 1024;

/**
 * 子进程异常退出的原因(给人看)。V8 撞了堆上限会先往 stderr 写 `FATAL ERROR: ... JavaScript heap out of memory` 再中止(SIGABRT)。
 * 报错原文可能带股票代码、本机用户目录:只认几种情况,自己写的那行出错说明把 6 位以上数字和用户目录打码。
 */
export function failureReason(exit: { code: number | null; signal: NodeJS.Signals | null; timedOut: boolean }, stderr: string, heapMb: number): string {
  if (/heap limit|heap out of memory|Allocation failed/i.test(stderr)) return `堆满了(上限 ${heapMb} MB)`;
  if (exit.timedOut) return `超过 ${RUN_LIMIT_MS / 60_000} 分钟还没做完,停掉了`;
  if (exit.signal === "SIGKILL") return "被强行终止(SIGKILL:多半是电脑内存不够,被系统杀掉)";
  if (exit.signal) return `进程中止(${exit.signal})`;
  const said = stderr.split("\n").reverse().find((l) => l.startsWith("[stock-prepare] "))?.slice(16)
    .replace(/\d{6,}/g, "******").replace(/\/(?:Users|home)\/[^\s/]+/g, "~").slice(0, 160);
  return `出错退出(退出码 ${exit.code})${said ? `:${said}` : ""}`;
}

/**
 * 在子进程里做一轮:做完退出、内存全还;超了堆上限、超时或被叫停,只停它自己。
 * 子进程的 stderr 照旧转到本进程的 stderr(启动的终端),同时留个尾巴:异常退出时认出原因,连同停在哪一部分、堆多大记进进度文件。
 */
export function prepareInChild(ctx: ServiceContext, day: string, signal: AbortSignal, opts: { heapMb?: number; script?: string; now?: () => Date } = {}): Promise<boolean> {
  const heapMb = opts.heapMb ?? PREPARE_HEAP_MB;
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(false); return; }
    const payload = JSON.stringify({ repoRoot: ctx.repoRoot, dataRoot: ctx.dataRoot, python: ctx.python });
    // 常驻 Python 只起 1 个:一只接一只取,多了只占内存
    const child = spawn(process.execPath, [`--max-old-space-size=${heapMb}`, opts.script ?? CHILD, payload, day], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, VRA_PYWORKER_SIZE: "1" } });
    let tail = "";
    child.stderr?.on("data", (c: Buffer) => {
      try { process.stderr.write(c); } catch { /* 写不了终端也照样收 */ }
      tail = (tail + c.toString("utf8")).slice(-STDERR_TAIL);
    });
    let timedOut = false;
    const stop = () => { child.kill("SIGTERM"); setTimeout(() => child.kill("SIGKILL"), 5_000).unref(); };
    const limit = setTimeout(() => { timedOut = true; stop(); }, RUN_LIMIT_MS);
    limit.unref();
    signal.addEventListener("abort", stop, { once: true });
    child.once("error", () => { clearTimeout(limit); signal.removeEventListener("abort", stop); resolve(false); });
    // close 在 stderr 读完以后才来(exit 可能先于最后几行报错)
    child.once("close", (code, sig) => {
      clearTimeout(limit);
      signal.removeEventListener("abort", stop);
      // 后台进程自己在停(关掉、重启):不算子进程出了问题;超时是本进程叫停的,子进程按「没做完」退(2),也记下
      if (((code !== 0 && code !== 2) || timedOut) && !signal.aborted) {
        const state = readPrepareState(ctx);
        const ran = state.day === day;
        const failure: PrepareFailure = {
          day, at: (opts.now?.() ?? new Date()).toISOString(),
          ...(ran && state.step ? { step: state.step } : {}), ...(ran && typeof state.heap_mb === "number" ? { heap_mb: state.heap_mb } : {}),
          limit_mb: heapMb, exit: sig ?? String(code), reason: failureReason({ code, signal: sig, timedOut }, tail, heapMb),
        };
        writePrepareState(ctx, { ...state, failure });
        console.error(`[stock-prepare] ${day} 子进程异常退出(${failure.exit}):${failure.reason};停在 ${failure.step ?? "开头"},`
          + `堆 ${failure.heap_mb ?? "?"} MB / 上限 ${heapMb} MB。已存的读数留着,下一轮再试`);
      }
      resolve(code === 0);
    });
  });
}

registerBackgroundService("finance-stock-prepare", (ctx) => {
  const controller = new AbortController();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const loop = async () => {
    let next = IDLE_MS;
    await afterFirstFeed(ctx.dataRoot);
    if (closed) return;
    try { next = await stockPrepareOnce(ctx, controller.signal); } catch { next = IDLE_MS; }
    if (!closed) { timer = setTimeout(() => void loop(), next); timer.unref(); }
  };
  // 起来先等一会儿,让盯盘常备、复盘补数先起
  timer = setTimeout(() => void loop(), 60_000); timer.unref();
  return () => { closed = true; controller.abort(); clearTimeout(timer); };
}, { workerOnly: true });
