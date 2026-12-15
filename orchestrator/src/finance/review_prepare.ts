/**
 * 复盘数据仓的后台补数:不等有人打开,把近一个月每个交易日的复盘读数备好(见 review_archive.ts)。
 *
 * - 第一次用时从最近一天往前,把近 PREPARE_DAYS 个交易日逐日备齐。今天由今天的常备(review_today_warm.ts)
 *   收盘后边算边按块定稿进仓;它收工(各块齐了、或过了 20:00)以后今天还没齐的,这里再接着补。
 * - 一天要备的:复盘各页按日期取的块(情绪、事实、周期、梯队、题材、轮动)、逐日的公开数据(涨跌分布、行业收盘、成交额榜、
 *   炸板池、异动、分时)、以及各面板的整理结果(涨停分档、涨跌停趋势、龙虎榜、情绪节奏、打板指标、情绪历史、样本、结构、近 5 天、
 *   收盘消息复盘)。整理结果和按日期取的各屏(review_page_store.ts)齐了就进数据仓;某一块没取到不挡别的块。
 * - 取数时限放宽到 2 分钟(后台不怕等;慢的源在页面请求的短时限里永远取不完,也就永远存不下来)。
 * - 交易时段不补(不和盯盘抢源站限速);一次只备一天、一块接一块,不和页面请求抢电脑。
 * - 一天连着 3 次没备齐就先放下,第二天再试(源站那天的数据可能就是缺的,不反复打)。没齐的结果先按「尽力版」存 3 天,
 *   页面照样秒开;这期间这一天不再重做,到期再来补(见 review_archive.ts)。
 * - 原来每 4 分钟热一次复盘「默认那天」的大盘读数;现在默认那天要么已进仓(往日)、要么由今天的常备算好(今天),不再单独热。
 * - 只在独立的后台进程里跑(workerOnly);状态写在数据区 `review-archive/prepare.json`。
 * - 每一天在一个子进程里备(review_prepare_child.ts),堆上限 PREPARE_HEAP_MB:整理结果要把多天的原始数据读进内存,
 *   放在常驻进程里内存只涨不落,小内存机器上会被系统杀掉、连带停掉盯盘常备(2026-12-09 实测后台进程涨到约 680MB 被杀)。
 * - 收盘那一阵(15:00–15:45)不补:收盘取数、近几天补齐、情绪历史预热都在这时候跑,叠在一起内存和源站都吃紧。
 *   今天的常备还在收盘后干活的时候也不补(todayBusy):两边的子进程叠在一起,内存扛不住。
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { registerBackgroundService } from "../background_services.ts";
import { atomicWrite, readJsonIfExists } from "../fsutil.ts";
import { fetchEndpoint, pageQuery, type ServiceContext } from "../service.ts";
import { runView } from "../views.ts";
import { inHeavySlot } from "./heavy_slot.ts";
import { archivedComplete, daySettled, ID_VERSIONS, LAST_SETTLE_HM, purgeArchived, purgeStale, readArchive } from "./review_archive.ts";
import { PAGE_ARCHIVE_IDS, pageKey } from "./review_page_store.ts";
import { todayBusy, TODAY_END_HM, TODAY_START_HM } from "./review_today.ts";
import { STRUCTURE_ARCHIVE_ID } from "./shortline/structure.ts";
import { VERIFY_MARKET_ID } from "./shortline/verification.ts";
import { cachedCalendar } from "./shortline/calendar_cache.ts";
import { backfillWindowOpen } from "./shortline/close_backfill.ts";
import { clockOf, fetchTodayCalendar } from "./shortline/intraday.ts";

/** 备近多少个交易日(东财涨停类池子只留约 28 个自然日,约 20 个交易日) */
export const PREPARE_DAYS = 20;
export const PREPARE_TIMEOUT_FLOOR_MS = 120_000;
export const MAX_DAY_ATTEMPTS = 3;
const IDLE_MS = 10 * 60_000;
const BUSY_MS = 5_000;
/** 子进程的堆上限(MB) */
export const PREPARE_HEAP_MB = 448;
/** 一天最多做多久(超了停掉子进程,已存的留着) */
const DAY_LIMIT_MS = 40 * 60_000;

/** 能不能补:非交易时段,且不在收盘那一阵 */
export function prepareWindowOpen(hm: string): boolean {
  return backfillWindowOpen(hm) && !(hm >= "15:00" && hm < "15:45");
}

export type Task =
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
    [STRUCTURE_ARCHIVE_ID, {}], ["shortline_weekly", {}], ["news_review", {}],
    // 明日验证的全市场那一半(60 个交易日的六项读数,不含任何人的条件):复盘页、今日速览一打开就要,备进仓才不现拼
    [VERIFY_MARKET_ID, {}],
  ];
  return [
    { kind: "page", query: "shortline", ids: ["emotion"] },
    { kind: "page", query: "shortline_facts", ids: ["facts"] },
    { kind: "page", query: "shortline_cycle", ids: ["cycle"] },
    { kind: "page", query: "shortline_ladder", ids: ["ladder"] },
    { kind: "page", query: "shortline_themes", ids: ["themes", "firstboard"] },
    { kind: "page", query: "shortline_rotation", ids: ["rotation"] },
    // 盘面(涨跌停、涨跌分布、指数与成交额、指标、资金):按日期整组取;整屏版(review,盘面不分组显示时用)各块和分组同一批端点,
    // 取数都命中同一份缓存,只多一次整理
    ...["review_limits", "review_breadth", "review_trend", "review_indicators", "review_funds", "review"].map((query) => ({ kind: "dayPage" as const, query })),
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

/** 一块任务在数据仓里的面板名与参数(只有逐日取数的那几块没有:它们存在取数快照里) */
export function archiveSlot(t: Task, day: string): { id: string; query: Record<string, string> } | null {
  if (t.kind === "view") return { id: t.id, query: { ...t.query, date: day } };
  if (t.kind === "page" || t.kind === "dayPage") {
    const id = PAGE_ARCHIVE_IDS[t.query];
    return id ? { id, query: pageKey(day) } : null;
  }
  return null;
}

/** 这一天的整理结果和各屏是不是都有了:齐的,或还没到期的尽力版(缺口是源站早已不给的日子,再取也补不上,到期再来) */
export function dayCovered(ctx: ServiceContext, day: string): boolean {
  return dayTasks().every((t) => { const s = archiveSlot(t, day); return !s || readArchive(ctx, s.id, s.query) !== undefined; });
}

/** 这一天的整理结果和各屏是不是都齐了 */
export function dayArchived(ctx: ServiceContext, day: string): boolean {
  return dayTasks().every((t) => { const s = archiveSlot(t, day); return !s || archivedComplete(ctx, s.id, s.query); });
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
    const slot = archiveSlot(t, day);
    if (slot && archivedComplete(slow, slot.id, slot.query)) continue;
    try {
      if (t.kind === "page") await page(slow, { query: t.query, blockArgs: Object.fromEntries(t.ids.map((id) => [id, { date: day }])), signal });
      else if (t.kind === "dayPage") await page(slow, { query: t.query, day, signal });
      else if (t.kind === "fetch") await fetch(slow, { endpoint: t.endpoint, args: t.args(day), signal });
      else await view(slow, t.id, { ...t.query, date: day }, signal);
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

/** 该备哪些日子:近 PREPARE_DAYS 个已定稿的交易日(今天要过了最晚那块的定稿时刻),新的在前 */
export function daysToPrepare(tradingDates: string[], now = new Date()): string[] {
  return tradingDates.filter((d) => daySettled(d, now, LAST_SETTLE_HM)).sort().reverse().slice(0, PREPARE_DAYS);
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
  // 今天的常备还在收盘后干活:先让它
  if (todayBusy(ctx.dataRoot)) return IDLE_MS;
  let dates = deps.tradingDates;
  if (!dates) {
    if (!(await fetchTodayCalendar(ctx, today, fetchEndpoint, signal))) return IDLE_MS;
    dates = cachedCalendar(ctx.dataRoot, today, hm)?.tradingDates ?? [];
  }
  const root = ctx.dataRoot;
  // 今天是交易日、收盘后今天的常备还没收工(各块没全部定稿进仓、也没过 20:00):不起子进程。
  // 和上面的 todayBusy 是同一件事,这里按时刻再判一次 —— 后台进程刚重启、常备还没来得及标「忙」时也不叠两个子进程
  if (dates.includes(today) && hm >= TODAY_START_HM && hm < TODAY_END_HM && !dayArchived(ctx, today)) return IDLE_MS;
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

export interface ChildOpts {
  heapMb?: number;
  /** prepare = 备往日一天;today = 今天的常备算一轮 */
  mode?: "prepare" | "today";
  limitMs?: number;
  /** 子进程里常驻取数进程池的大小(不给就照默认) */
  poolSize?: number;
}

/** 在子进程里做一天的活:做完退出、内存全还;超了堆上限、超时或被叫停,只停它自己。返回这一天是不是齐了 */
export function runDayInChild(ctx: ServiceContext, day: string, signal: AbortSignal, opts: ChildOpts = {}): Promise<boolean> {
  const { heapMb = PREPARE_HEAP_MB, mode = "prepare", limitMs = DAY_LIMIT_MS, poolSize } = opts;
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(false); return; }
    const payload = JSON.stringify({ repoRoot: ctx.repoRoot, dataRoot: ctx.dataRoot, python: ctx.python });
    const env = poolSize ? { ...process.env, VRA_PYWORKER_SIZE: String(poolSize) } : process.env;
    const child = spawn(process.execPath, [`--max-old-space-size=${heapMb}`, CHILD, payload, day, mode], { stdio: ["ignore", "ignore", "inherit"], env });
    const stop = () => { child.kill("SIGTERM"); setTimeout(() => child.kill("SIGKILL"), 5_000).unref(); };
    const limit = setTimeout(stop, limitMs);
    limit.unref();
    signal.addEventListener("abort", stop, { once: true });
    child.once("error", () => { clearTimeout(limit); resolve(false); });
    child.once("exit", (code) => {
      clearTimeout(limit);
      signal.removeEventListener("abort", stop);
      if (code !== 0 && code !== 2) console.error(`[review-${mode}] ${day} 子进程异常退出(${code ?? "被终止"}),已存的读数留着,下一轮再试`);
      resolve(code === 0);
    });
  });
}

/** 在子进程里备往日一天 */
export function prepareDayInChild(ctx: ServiceContext, day: string, signal: AbortSignal, heapMb = PREPARE_HEAP_MB): Promise<boolean> {
  return runDayInChild(ctx, day, signal, { heapMb, mode: "prepare" });
}

registerBackgroundService("finance-review-prepare", (ctx) => {
  // 旧的结构变化仓文件混着自己登记的制度事件,起来就清掉(新的叫 shortline_structure_market,只有全市场读数)
  try { purgeArchived(ctx.dataRoot, "shortline_structure"); } catch { /* 下次起来再清 */ }
  // 龙虎榜原来 16:00 就定稿进仓,存下的可能是半张榜(上交所的傍晚才出来):口径版本加了一,旧文件清掉
  for (const id of Object.keys(ID_VERSIONS)) { try { purgeStale(ctx.dataRoot, id); } catch { /* 下次起来再清 */ } }
  const controller = new AbortController();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const loop = async () => {
    let next = IDLE_MS;
    try { next = await prepareOnce(ctx, controller.signal, { inChild: true }); } catch { next = IDLE_MS; }
    if (!closed) { timer = setTimeout(() => void loop(), next); timer.unref(); }
  };
  // 起来先等一会儿,让盯盘常备先把首屏备好
  timer = setTimeout(() => void loop(), 30_000); timer.unref();
  return () => { closed = true; controller.abort(); clearTimeout(timer); };
}, { workerOnly: true });
