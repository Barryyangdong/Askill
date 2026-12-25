/**
 * 情绪历史的历史补数:东财涨停类池子只留最近 20 多天,本机开始用之前、或那几天电脑没开着的日子,东财原生的读数永远补不回来。
 * 这里在后台用通达信每日盘后包(`cn_shortline_daily_tdx`)把这些日子的六项读数推算出来存成快照,情绪历史读它补上缺口(标「推算」)。
 *
 * - 覆盖近 BACKFILL_TRADING_DAYS 个交易日(复盘近 20 天 × 情绪历史最长 60 天的窗口,再留点余量);东财原生有的日子不补。
 *   还在东财名义保留期里、东财却已经不给的日子(2026-12-09 实测只剩 20 天,代码里按 28 天算),先问一次东财,真没有再推算。
 * - 一次补一次就完:补到的存成快照、永久留着(快照层不清理),以后不再下;只有新落到范围里、东财原生又没有的日子才会再补
 *   (正常情况下东财原生在保留期里就被复盘补数存下了,所以平时几乎没活)。
 * - 只在非交易时段、且收盘后到盘后包发布前(15:00–17:30)不做;复盘补数(review_prepare.ts)还有没备齐的日子时先让它
 *   —— 两个子进程叠在一起,内存吃不消。
 * - 每批最多 BATCH_DAYS 天、在一个子进程里做(history_backfill_child.ts,堆上限 CHILD_HEAP_MB):解析一张盘后包要把
 *   五万多行读进 Python,做完子进程连同它的取数进程一起退出,内存全还;常驻的后台进程里只留状态文件那点东西。
 *   每天之间歇 DAY_PAUSE_MS,一个包约 2.7MB,通达信官网一次只下一个。
 * - 一天连着 MAX_ATTEMPTS 次没补成就记成补不回来(原因写进状态文件),不再反复下;情绪历史据此把那天算作「齐了的缺口」。
 * - 只在独立的后台进程里跑(workerOnly);状态写在数据区 `shortline/history-backfill.json`(只有日期和原因)。
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { registerBackgroundService } from "../../background_services.ts";
import { readJsonIfExists } from "../../fsutil.ts";
import { fetchEndpoint, type FetchResult, type ServiceContext } from "../../service.ts";
import { readSnapshot, snapshotKey } from "../../snapshot.ts";
import { inHeavySlot } from "../heavy_slot.ts";
import { purgeArchived } from "../review_archive.ts";
import { dayCovered, daysToPrepare } from "../review_prepare.ts";
import { failedNote } from "../schedule.ts";
import { loadHistoryBackfillState, saveHistoryBackfillState } from "./backfill_state.ts";
import { cachedCalendar } from "./calendar_cache.ts";
import { backfillWindowOpen } from "./close_backfill.ts";
import { BACKFILL_ENDPOINT, poolsSaved, readEstimated, retentionFloor, thsPoolsNote, tradeWindow } from "./history.ts";
import { clockOf, fetchTodayCalendar } from "./intraday.ts";

export const BACKFILL_TRADING_DAYS = 100;
export const MAX_ATTEMPTS = 3;
export const BATCH_DAYS = 5;
export const CHILD_HEAP_MB = 192;
const DAY_PAUSE_MS = 3_000;
const IDLE_MS = 30 * 60_000;
const ARCHIVE_REFRESH = 1;
/** 用到情绪历史逐日读数的仓(涨停样本的入场日环境也读它) */
export const REFRESHED_ARCHIVES = ["shortline_history", "shortline_samples"];
const BUSY_MS = 15_000;
const BATCH_LIMIT_MS = 20 * 60_000;
/** 后台补数放宽的取数时限:一个包下 10 秒左右,连板往前追还要再下几个 */
const TIMEOUT_FLOOR_MS = 180_000;

/** 能不能补:非交易时段,且不在收盘到盘后包发布那一阵(收盘取数、复盘补数都在这时候跑,盘后包也还没出) */
export function historyBackfillWindowOpen(hm: string): boolean {
  return backfillWindowOpen(hm) && !(hm >= "15:00" && hm < "17:30");
}

type Fetch = (ctx: ServiceContext, req: Parameters<typeof fetchEndpoint>[1]) => Promise<Pick<FetchResult, "envelope">>;

/** 这一天有没有东财原生、收盘定稿的读数快照。混着同花顺名单算的那份不算:情绪历史不拿它逐日比(thsPoolsNote),当成有了就永远不推算,历史中间空一段 */
export function hasNative(ctx: Pick<ServiceContext, "dataRoot">, day: string): boolean {
  const env = readSnapshot<FetchResult>(ctx.dataRoot, snapshotKey("cn_shortline_daily", "", { date: day }))?.payload?.envelope as
    { status?: unknown; evidence?: unknown; extra?: { settled?: unknown } } | undefined;
  return !!env && env.status !== "failed" && Array.isArray(env.evidence) && env.evidence.length > 0 && env.extra?.settled === true && !thsPoolsNote(env);
}

/** 该补哪些日子(新的在前):范围里、已经过去、东财原生和推算的都没有、没确认补不回来、没试满 */
export function daysToBackfill(ctx: Pick<ServiceContext, "dataRoot">, window: string[], today: string): string[] {
  const state = loadHistoryBackfillState(ctx.dataRoot);
  return window.filter((d) => d < today && state.unavailable[d] === undefined && (state.attempts[d] ?? 0) < MAX_ATTEMPTS
    && !hasNative(ctx, d) && !readEstimated(ctx, d)).reverse();
}

/** 补一天:东财原生有就不补;还在名义保留期里、或那天东财的定稿名单本机存着的,先按东财的算一次;都没有再用盘后包推算。返回补没补上和原因 */
export async function backfillDay(ctx: ServiceContext, day: string, signal: AbortSignal, fetch: Fetch = fetchEndpoint, now = new Date()): Promise<{ ok: boolean; origin?: "eastmoney" | "tdx"; reason?: string }> {
  if (hasNative(ctx, day)) return { ok: true, origin: "eastmoney" };
  if (day >= retentionFloor(now) || poolsSaved(ctx, "cn_shortline_daily", day)) {
    try { await fetch(ctx, { endpoint: "cn_shortline_daily", args: { date: day }, consistency: { mode: "prefer_cache" }, signal }); }
    catch (e) { if (signal.aborted) throw e; }
    if (hasNative(ctx, day)) return { ok: true, origin: "eastmoney" };
  }
  try {
    const r = await fetch(ctx, { endpoint: BACKFILL_ENDPOINT, args: { date: day }, consistency: { mode: "prefer_cache" }, signal });
    if (readEstimated(ctx, day)) return { ok: true, origin: "tdx" };
    return { ok: false, reason: failedNote(r.envelope) || "盘后包推算没算出来" };
  } catch (e) {
    if (signal.aborted) throw e;
    return { ok: false, reason: e instanceof Error ? e.message.slice(0, 80) : "没取到" };
  }
}

/** 按顺序补几天,每天记一次状态(子进程里跑;测试直接调) */
export async function backfillDays(ctx: ServiceContext, days: string[], signal: AbortSignal, deps: { fetch?: Fetch; windowOpen?: () => boolean; pauseMs?: number; now?: () => Date } = {}): Promise<number> {
  const slow: ServiceContext = { ...ctx, fetchTimeoutFloorMs: Math.max(ctx.fetchTimeoutFloorMs ?? 0, TIMEOUT_FLOOR_MS) };
  const root = ctx.dataRoot;
  const open = deps.windowOpen ?? (() => historyBackfillWindowOpen(clockOf(new Date()).hm));
  let done = 0;
  for (const day of days) {
    if (signal.aborted || !open()) break;
    const r = await backfillDay(slow, day, signal, deps.fetch, deps.now?.() ?? new Date());
    const state = loadHistoryBackfillState(root);
    if (r.ok) { delete state.attempts[day]; done++; }
    else {
      const n = (state.attempts[day] ?? 0) + 1;
      state.attempts[day] = n;
      if (n >= MAX_ATTEMPTS) state.unavailable[day] = r.reason ?? "没补上";
    }
    state.last_run_at = new Date().toISOString();
    state.last_note = `${day} ${r.ok ? (r.origin === "tdx" ? "已用盘后包推算补上" : "东财原生已有") : `没补上(${r.reason})`}`;
    saveHistoryBackfillState(root, state);
    if (deps.pauseMs ?? DAY_PAUSE_MS) await new Promise((res) => setTimeout(res, deps.pauseMs ?? DAY_PAUSE_MS));
  }
  return done;
}

/**
 * 复盘补数(review_prepare.ts)还在忙吗:近 20 个交易日里还有没备齐、今天一次都还没试过的日子。
 * 原来要等每天都试满 3 次才轮到这里 —— 可复盘补数里的情绪历史、明日验证要 60 天窗口,
 * 东财不给的日子正等着这里推算补上,它自己怎么试都备不齐:两边互相等(2026-12-09 实测推算一天都没开始过)。
 * 现在每天先让复盘补数试一次,之后两边轮流(同排一条「同一时刻只放一个子进程」的队,内存不会叠)。
 */
export function reviewPrepareBusy(ctx: ServiceContext, tradingDates: string[], now: Date): boolean {
  const raw = readJsonIfExists<{ attempts?: Record<string, { on?: string; n?: number }> }>(path.join(ctx.dataRoot, "review-archive", "prepare.json"));
  const today = clockOf(now).day;
  return daysToPrepare(tradingDates, now).some((d) => {
    if (dayCovered(ctx, d)) return false;
    const a = raw?.attempts?.[d];
    return !(a && a.on === today && (a.n ?? 0) >= 1);
  });
}

export interface HistoryBackfillDeps {
  inChild?: boolean;
  fetch?: Fetch;
  now?: () => Date;
  /** 测试用:交易日历(复盘补数忙不忙按它判)和补数范围直接给 */
  tradingDates?: string[];
  window?: string[];
  windowOpen?: () => boolean;
  pauseMs?: number;
}

/** 推一轮:能补就补一批,返回下一轮隔多久 */
export async function historyBackfillOnce(ctx: ServiceContext, signal: AbortSignal, deps: HistoryBackfillDeps = {}): Promise<number> {
  const now = deps.now ?? (() => new Date());
  const { day: today, hm } = clockOf(now());
  const open = deps.windowOpen ?? (() => historyBackfillWindowOpen(clockOf(new Date()).hm));
  if (!open()) return IDLE_MS;
  let dates = deps.tradingDates;
  if (!dates) {
    if (!(await fetchTodayCalendar(ctx, today, fetchEndpoint, signal))) return IDLE_MS;
    dates = cachedCalendar(ctx.dataRoot, today, hm)?.tradingDates ?? [];
  }
  if (reviewPrepareBusy(ctx, dates, now())) return IDLE_MS;
  let window = deps.window;
  if (!window) {
    const last = dates.filter((d) => d < today).at(-1);
    if (!last) return IDLE_MS;
    window = (await tradeWindow(ctx, last, BACKFILL_TRADING_DAYS, signal)).window;
  }
  if (!window.length) return IDLE_MS;
  const root = ctx.dataRoot;
  const state = loadHistoryBackfillState(root);
  if (state.from !== window[0]) { state.from = window[0]; saveHistoryBackfillState(root, state); }
  const todo = daysToBackfill(ctx, window, today).slice(0, BATCH_DAYS);
  if (!todo.length) {
    // 第一轮补完:之前已经定稿进仓的情绪历史、涨停样本是按「补不回来」算齐的,带着缺口永久存着,补上了页面也看不到。
    // 清一次,复盘补数会按补上的数重算(只清这一次;以后新补的日子在补上之前不算齐,不会进定稿)
    if (state.archive_refreshed !== ARCHIVE_REFRESH) {
      for (const id of REFRESHED_ARCHIVES) purgeArchived(root, id);
      saveHistoryBackfillState(root, { ...loadHistoryBackfillState(root), archive_refreshed: ARCHIVE_REFRESH });
    }
    return IDLE_MS;
  }
  // 和复盘补数、今天常备、个股预算同排一队:同一时刻后台只放一个子进程出去
  if (deps.inChild) await inHeavySlot(() => backfillInChild(ctx, todo, signal), ctx);
  else await backfillDays(ctx, todo, signal, { fetch: deps.fetch, windowOpen: open, pauseMs: deps.pauseMs, now });
  return BUSY_MS;
}

const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), "history_backfill_child.ts");

/** 在子进程里补一批:做完退出、内存全还;超了堆上限、超时或被叫停,只停它自己(已补上的留着) */
export function backfillInChild(ctx: ServiceContext, days: string[], signal: AbortSignal, heapMb = CHILD_HEAP_MB): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(false); return; }
    const payload = JSON.stringify({ repoRoot: ctx.repoRoot, dataRoot: ctx.dataRoot, python: ctx.python });
    const child = spawn(process.execPath, [`--max-old-space-size=${heapMb}`, CHILD, payload, days.join(",")], { stdio: ["ignore", "ignore", "inherit"], env: process.env });
    const stop = () => { child.kill("SIGTERM"); setTimeout(() => child.kill("SIGKILL"), 5_000).unref(); };
    const limit = setTimeout(stop, BATCH_LIMIT_MS);
    limit.unref();
    signal.addEventListener("abort", stop, { once: true });
    child.once("error", () => { clearTimeout(limit); resolve(false); });
    child.once("exit", (code) => {
      clearTimeout(limit);
      signal.removeEventListener("abort", stop);
      if (code !== 0) console.error(`[history-backfill] 子进程异常退出(${code ?? "被终止"}),已补上的留着,下一轮再试`);
      resolve(code === 0);
    });
  });
}

registerBackgroundService("finance-history-backfill", (ctx) => {
  const controller = new AbortController();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const loop = async () => {
    let next = IDLE_MS;
    try { next = await historyBackfillOnce(ctx, controller.signal, { inChild: true }); } catch { next = IDLE_MS; }
    if (!closed) { timer = setTimeout(() => void loop(), next); timer.unref(); }
  };
  // 起来先等几分钟:盯盘常备、复盘补数先走
  timer = setTimeout(() => void loop(), 3 * 60_000); timer.unref();
  return () => { closed = true; controller.abort(); clearTimeout(timer); };
}, { workerOnly: true });
