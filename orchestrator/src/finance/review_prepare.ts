/**
 * 复盘数据仓的后台补数:不等有人打开,把近一个月每个交易日的复盘读数备好(见 review_archive.ts)。
 *
 * - 每天涨停池定稿后(17:00 起,review_archive.ts 的 TODAY_SETTLED_HM)备当天;第一次上线时从最近一天往前,把近 PREPARE_DAYS 个交易日逐日备齐。
 * - 一天要备的:复盘各页按日期取的块(情绪、事实、周期、梯队、题材、轮动)、逐日的公开数据(涨跌分布、行业收盘、成交额榜、
 *   炸板池、异动、分时)、以及各面板的整理结果(涨停分档、涨跌停趋势、龙虎榜、情绪节奏、打板指标、情绪历史、样本、结构、近 5 天)。
 *   整理结果齐了就进数据仓;某一块没取到不挡别的块。
 * - 取数时限放宽到 2 分钟(后台不怕等;慢的源在页面请求的短时限里永远取不完,也就永远存不下来)。
 * - 交易时段不补(不和盯盘抢源站限速);一次只备一天、一块接一块,不和用户请求抢服务器。
 * - 一天连着 3 次没备齐就先放下,第二天再试(源站那天的数据可能就是缺的,不反复打)。没齐的结果先按「尽力版」存 3 天,
 *   页面照样秒开;这期间这一天不再重做,到期再来补(见 review_archive.ts)。
 * - 复盘「默认那天」的大盘读数(涨跌停、涨跌分布、指数走势……)源站缓存只给几分钟,这里每 4 分钟顺手热一次,
 *   页面打开就是现成的。
 * - 只在独立的后台进程里跑(workerOnly);状态写在数据区 `review-archive/prepare.json`。
 * - 每一天在一个子进程里备(review_prepare_child.ts),堆上限 PREPARE_HEAP_MB:整理结果要把多天的原始数据读进内存,
 *   放在常驻进程里内存只涨不落,小内存服务器上会被系统杀掉、连带停掉盯盘常备(2026-12-09 实测后台进程涨到约 680MB 被杀)。
 * - 收盘那一阵(15:00–15:45)不补:收盘取数、近几天补齐、情绪历史预热都在这时候跑,叠在一起内存和源站都吃紧。
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { registerBackgroundService } from "../background_services.ts";
import { atomicWrite, readJsonIfExists } from "../fsutil.ts";
import { fetchEndpoint, pageQuery, type ServiceContext } from "../service.ts";
import { runView } from "../views.ts";
import { inHeavySlot } from "./heavy_slot.ts";
import { archivedComplete, daySettled, purgeArchived, readArchive } from "./review_archive.ts";
import { STRUCTURE_ARCHIVE_ID } from "./shortline/structure.ts";
import { cachedCalendar } from "./shortline/calendar_cache.ts";
import { backfillWindowOpen } from "./shortline/close_backfill.ts";
import { clockOf, fetchTodayCalendar } from "./shortline/intraday.ts";

/** 备近多少个交易日(东财涨停类池子只留约 28 个自然日,约 20 个交易日) */
export const PREPARE_DAYS = 20;
export const PREPARE_TIMEOUT_FLOOR_MS = 120_000;
export const MAX_DAY_ATTEMPTS = 3;
const IDLE_MS = 10 * 60_000;
const BUSY_MS = 5_000;
const WARM_DEFAULT_MS = 4 * 60_000;
/** 子进程的堆上限(MB) */
export const PREPARE_HEAP_MB = 448;
/** 一天最多做多久(超了停掉子进程,已存的留着) */
const DAY_LIMIT_MS = 40 * 60_000;

/** 能不能补:非交易时段,且不在收盘那一阵 */
export function prepareWindowOpen(hm: string): boolean {
  return backfillWindowOpen(hm) && !(hm >= "15:00" && hm < "15:45");
}

type Task =
  | { kind: "page"; query: string; ids: string[] }
  | { kind: "dayPage"; query: string }
  | { kind: "fetch"; endpoint: string; args: (day: string) => Record<string, unknown> }
  | { kind: "view"; id: string; query: Record<string, string> };

/** 一天要备的东西(和复盘各页实际发的请求一一对应,参数一字不差,才能命中同一份缓存) */
export function dayTasks(): Task[] {
  const views: [string, Record<string, string>][] = [
    ["review_tiers", {}], ["shortline_limit_trend", {}], ["review_dragon", {}], ["review_dragon_trend", {}],
    ["review_sentiment_rhythm", {}], ["review_board_metrics", { days: "1" }], ["review_board_metrics", { days: "15" }],
    ...["5", "20", "10", "30", "60"].map((days) => ["shortline_history", { days }] as [string, Record<string, string>]),
    ...["10", "20", "30", "60"].map((days) => ["shortline_samples", { days }] as [string, Record<string, string>]),
    [STRUCTURE_ARCHIVE_ID, {}], ["shortline_weekly", {}],
  ];
  return [
    { kind: "page", query: "shortline", ids: ["emotion"] },
    { kind: "page", query: "shortline_facts", ids: ["facts"] },
    { kind: "page", query: "shortline_cycle", ids: ["cycle"] },
    { kind: "page", query: "shortline_ladder", ids: ["ladder"] },
    { kind: "page", query: "shortline_themes", ids: ["themes", "firstboard"] },
    { kind: "page", query: "shortline_rotation", ids: ["rotation"] },
    // 盘面(涨跌停、涨跌分布、指数与成交额、指标、资金):按日期整组取
    ...["review_limits", "review_breadth", "review_trend", "review_indicators", "review_funds"].map((query) => ({ kind: "dayPage" as const, query })),
    { kind: "fetch", endpoint: "cn_market_breadth_history", args: (d) => ({ date: d }) },
    { kind: "fetch", endpoint: "cn_review_industry_close", args: (d) => ({ date: d }) },
    { kind: "fetch", endpoint: "cn_shortline_turnover_top", args: (d) => ({ top: 20, date: d }) },
    { kind: "fetch", endpoint: "cn_review_broken_pool", args: (d) => ({ day: d }) },
    { kind: "fetch", endpoint: "cn_review_abnormal", args: (d) => ({ day: d }) },
    { kind: "fetch", endpoint: "cn_review_index_minutes", args: (d) => ({ date: d }) },
    { kind: "fetch", endpoint: "cn_shortline_theme_rotation", args: (d) => ({ date: d, days: 10 }) },
    ...views.map(([id, q]) => ({ kind: "view" as const, id, query: q })),
  ];
}

/** 这一天的整理结果是不是都有了:齐的,或还没到期的尽力版(缺口是源站早已不给的日子,再取也补不上,到期再来) */
export function dayCovered(ctx: ServiceContext, day: string): boolean {
  return dayTasks().every((t) => t.kind !== "view" || readArchive(ctx, t.id, { ...t.query, date: day }) !== undefined);
}

/** 这一天的整理结果是不是都齐了 */
export function dayArchived(ctx: ServiceContext, day: string): boolean {
  return dayTasks().every((t) => t.kind !== "view" || archivedComplete(ctx, t.id, { ...t.query, date: day }));
}

export interface PrepareDeps {
  /** 在子进程里备(生产);不给就在本进程里备(测试、本机脚本) */
  inChild?: boolean;
  page?: typeof pageQuery;
  fetch?: typeof fetchEndpoint;
  view?: typeof runView;
  /** 每做完一块问一次:还能接着做吗(进了交易时段就停) */
  windowOpen?: () => boolean;
  pauseMs?: number;
}

/** 备一天。返回这一天是不是齐了 */
export async function prepareDay(ctx: ServiceContext, day: string, signal: AbortSignal, deps: PrepareDeps = {}): Promise<boolean> {
  const slow: ServiceContext = { ...ctx, fetchTimeoutFloorMs: Math.max(ctx.fetchTimeoutFloorMs ?? 0, PREPARE_TIMEOUT_FLOOR_MS) };
  const page = deps.page ?? pageQuery, fetch = deps.fetch ?? fetchEndpoint, view = deps.view ?? runView;
  const open = deps.windowOpen ?? (() => true);
  for (const t of dayTasks()) {
    if (signal.aborted || !open()) return false;
    try {
      if (t.kind === "page") await page(slow, { query: t.query, blockArgs: Object.fromEntries(t.ids.map((id) => [id, { date: day }])), signal });
      else if (t.kind === "dayPage") await page(slow, { query: t.query, day, signal });
      else if (t.kind === "fetch") await fetch(slow, { endpoint: t.endpoint, args: t.args(day), signal });
      else if (!archivedComplete(slow, t.id, { ...t.query, date: day })) await view(slow, t.id, { ...t.query, date: day }, signal);
    } catch (e) {
      if (signal.aborted) throw e;
      // 这一块没取到:不挡别的块,下一轮再试
    }
    if (deps.pauseMs) await new Promise((r) => setTimeout(r, deps.pauseMs));
  }
  return dayArchived(ctx, day);
}

// ---------------------------------------------------------------- 状态

interface PrepareState { attempts: Record<string, { on: string; n: number }>; last_note?: string; last_run_at?: string }
const stateFile = (root: string) => path.join(root, "review-archive", "prepare.json");
function loadState(root: string): PrepareState {
  const raw = readJsonIfExists<PrepareState>(stateFile(root));
  return raw && typeof raw.attempts === "object" && raw.attempts ? raw : { attempts: {} };
}
function saveState(root: string, s: PrepareState): void {
  try { atomicWrite(stateFile(root), JSON.stringify(s, null, 1)); } catch { /* 下次再记 */ }
}

/** 该备哪些日子:近 PREPARE_DAYS 个已定稿的交易日,新的在前 */
export function daysToPrepare(tradingDates: string[], now = new Date()): string[] {
  return tradingDates.filter((d) => daySettled(d, now)).sort().reverse().slice(0, PREPARE_DAYS);
}

/**
 * 推一轮:挑出第一个还没备齐、今天还没试满 3 次的日子,备它。
 * 返回下一轮隔多久(还有没备齐的就很快接着来,都齐了就歇 10 分钟)。
 */
export async function prepareOnce(ctx: ServiceContext, signal: AbortSignal, deps: PrepareDeps & { now?: () => Date; tradingDates?: string[] } = {}): Promise<number> {
  const now = deps.now ?? (() => new Date());
  const { day: today, hm } = clockOf(now());
  const open = deps.windowOpen ?? (() => prepareWindowOpen(clockOf(new Date()).hm));
  if (!open()) return IDLE_MS;
  let dates = deps.tradingDates;
  if (!dates) {
    if (!(await fetchTodayCalendar(ctx, today, fetchEndpoint, signal))) return IDLE_MS;
    dates = cachedCalendar(ctx.dataRoot, today, hm)?.tradingDates ?? [];
  }
  const root = ctx.dataRoot;
  const state = loadState(root);
  for (const day of daysToPrepare(dates, now())) {
    if (dayCovered(ctx, day)) continue;
    const a = state.attempts[day];
    const tried = a && a.on === today ? a.n : 0;
    if (tried >= MAX_DAY_ATTEMPTS) continue;
    state.attempts[day] = { on: today, n: tried + 1 };
    saveState(root, state);
    // 子进程和个股预算(stock_prepare)、战法数据的夜间两趟(21:00、02:00)排队,不同时跑(heavy_slot.ts)
    const done = deps.inChild ? await inHeavySlot(() => prepareDayInChild(ctx, day, signal), ctx) : await prepareDay(ctx, day, signal, { ...deps, windowOpen: open });
    state.last_run_at = new Date().toISOString();
    state.last_note = `${day} ${done ? "已备齐" : `第 ${tried + 1} 次没备齐`}`;
    saveState(root, state);
    return BUSY_MS;
  }
  return IDLE_MS;
}

const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), "review_prepare_child.ts");

/** 在子进程里备一天:做完退出、内存全还;超了堆上限、超时或被叫停,只停它自己 */
export function prepareDayInChild(ctx: ServiceContext, day: string, signal: AbortSignal, heapMb = PREPARE_HEAP_MB): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(false); return; }
    const payload = JSON.stringify({ repoRoot: ctx.repoRoot, dataRoot: ctx.dataRoot, python: ctx.python });
    const child = spawn(process.execPath, [`--max-old-space-size=${heapMb}`, CHILD, payload, day], { stdio: ["ignore", "ignore", "inherit"], env: process.env });
    const stop = () => { child.kill("SIGTERM"); setTimeout(() => child.kill("SIGKILL"), 5_000).unref(); };
    const limit = setTimeout(stop, DAY_LIMIT_MS);
    limit.unref();
    signal.addEventListener("abort", stop, { once: true });
    child.once("error", () => { clearTimeout(limit); resolve(false); });
    child.once("exit", (code) => {
      clearTimeout(limit);
      signal.removeEventListener("abort", stop);
      if (code !== 0 && code !== 2) console.error(`[review-prepare] ${day} 子进程异常退出(${code ?? "被终止"}),已存的读数留着,下一轮再试`);
      resolve(code === 0);
    });
  });
}

/** 复盘默认那天的大盘读数:源站缓存只给几分钟,热一下,页面打开就是现成的 */
export async function warmDefaultReview(ctx: ServiceContext, signal: AbortSignal, page: typeof pageQuery = pageQuery): Promise<void> {
  for (const query of ["review_limits", "review_breadth", "review_trend", "review_indicators", "review_funds"]) {
    if (signal.aborted) return;
    try { await page(ctx, { query, signal }); } catch { /* 下一轮再热 */ }
  }
}

registerBackgroundService("finance-review-prepare", (ctx) => {
  // 旧的结构变化仓文件混着自己登记的制度事件,起来就清掉(新的叫 shortline_structure_market,只有全市场读数)
  try { purgeArchived(ctx.dataRoot, "shortline_structure"); } catch { /* 下次起来再清 */ }
  const controller = new AbortController();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined, warmTimer: ReturnType<typeof setTimeout> | undefined;
  const loop = async () => {
    let next = IDLE_MS;
    try { next = await prepareOnce(ctx, controller.signal, { inChild: true }); } catch { next = IDLE_MS; }
    if (!closed) { timer = setTimeout(() => void loop(), next); timer.unref(); }
  };
  const warm = async () => {
    try { await warmDefaultReview(ctx, controller.signal); } catch { /* 下一轮再热 */ }
    if (!closed) { warmTimer = setTimeout(() => void warm(), WARM_DEFAULT_MS); warmTimer.unref(); }
  };
  // 起来先等一会儿,让盯盘常备先把首屏备好
  timer = setTimeout(() => void loop(), 30_000); timer.unref();
  warmTimer = setTimeout(() => void warm(), 15_000); warmTimer.unref();
  return () => { closed = true; controller.abort(); clearTimeout(timer); clearTimeout(warmTimer); };
}, { workerOnly: true });
