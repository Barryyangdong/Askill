/**
 * 复盘「今天」的后台常备:不等页面来问,按交易阶段的节拍把今天的复盘读数算好,
 * 没定稿的写进常备区(review_today.ts),到了各块自己的定稿时刻、齐了的进数据仓(review_archive.ts 的 SETTLE_HM)。
 * 本机 API 进程收到今天的复盘请求时直接回文件 —— 收盘后到傍晚各块定稿前,打开复盘和往日一样快,页面开几个都只算一份。
 *
 * 节拍:
 * - 交易时段(09:30–11:30、13:00–15:00):复盘页盘中「看今天」的两屏(market_snapshot / review_pulse 的 live)90 秒一轮。
 *   复盘的其余各屏盘中默认看上一个交易日(已在数据仓里),今天的还不是复盘,不算。这一轮很轻,就在后台进程里做。
 * - 收盘后(15:00 起)到今天各块全部定稿进仓(最晚的龙虎榜一档 18:30)、最迟 20:00:今天的全部复盘任务(和往日补数同一张表,
 *   review_prepare.ts 的 dayTasks)一轮一轮看,15:40 前每 60 秒、之后每 2 分钟一轮;已经定稿进仓的块跳过,所以越往后越轻。
 *   多日块(情绪历史、涨停样本、结构变化、近 5 天、明日验证的全市场序列、涨跌停趋势、情绪节奏、打板指标、龙虎榜两块)
 *   只现算今天这一天:往日那些天读那天定稿时存下的逐日读数,同一份今天的取数一轮只取一次;这些块和涨停分档、收盘消息复盘
 *   (见 TRACED_VIEWS)定稿前今天的输入没变就不重算,常备区那份只续上时间(都在 shortline/day_inputs.ts)。整屏页面照旧每轮算。
 *   这一轮放在子进程里做(堆上限同往日补数),做完退出、内存全还。这段时间往日补数让路(todayBusy),两边的子进程不叠在一起。
 * - 20:00 以后、开盘前、休市日:不算。今天还有没齐的块,由往日补数在夜里接着补。
 * - 取数都走原来的端点缓存(prefer_cache):源站请求数跟端点自己的缓存期走,不随打开次数增长;
 *   逐日取数的那几块(炸板池、异动、分时……,页面直接按端点取)常备每 5 分钟最多刷新一次快照,页面来取时总有现成的。
 * - 哪一块没算出来(取数出错,或到了定稿时刻还没齐)、为什么,记在 `review-today/status.json`,新出现的打一行日志。
 * - 只在独立的后台进程里跑(workerOnly),且只跑一份(内核锁 review-today.owner);API 进程看到锁在别人手里才读常备区。
 *
 * 内存:常驻的后台进程里只多一个定时器和盘中两屏的临时结果(一屏几百 KB,算完即丢);收盘后的大整理都在子进程里。
 */
import { registerBackgroundService } from "../background_services.ts";
import { tryAcquireOwnershipIn } from "../process_ownership.ts";
import { fetchEndpoint, pageQuery, type PageResult, type ServiceContext } from "../service.ts";
import { runView } from "../views.ts";
import { inHeavySlot } from "./heavy_slot.ts";
import { afterFirstFeed } from "./shortline/monitor_state.ts";
import { archivedComplete, daySettled, errorLine, noteFailures, PARTIAL_TODAY_MS, readArchive, settleHmOf, whyIncomplete } from "./review_archive.ts";
import { LIVE_MODE, liveKey, PAGE_LIVE_IDS } from "./review_page_store.ts";
import { archiveSlot, blockName, dayArchived, dayTasks, failedFetch, slowCtx, PREPARE_HEAP_MB, runDayInChild } from "./review_prepare.ts";
import { markTodayLocal, pruneToday, readTodayFile, setTodayBusy, TODAY_END_HM, TODAY_START_HM, todayOwnerFile, todayStatusFile, writeToday } from "./review_today.ts";
import { inTodayRound, probesHold, traceBlock } from "./shortline/day_inputs.ts";
import { clockOf, fetchTodayCalendar } from "./shortline/intraday.ts";
import { STRUCTURE_ARCHIVE_ID } from "./shortline/structure.ts";
import { VERIFY_MARKET_ID } from "./shortline/verification.ts";

export const TODAY_SESSION_MS = 90_000;
export const TODAY_CLOSE_FAST_MS = 60_000;
export const TODAY_CLOSE_MS = 2 * 60_000;
export const TODAY_IDLE_MS = 5 * 60_000;
export const TODAY_CLOSED_DAY_MS = 10 * 60_000;
/** 15:40 以前收盘读数还在稳下来,一分钟一轮;之后只剩龙虎榜那一档,两分钟一轮 */
export const TODAY_FAST_UNTIL_HM = "15:40";
/** 逐日取数的快照,常备多久刷新一次(到了定稿时刻以后取到的就是定稿,不再刷新) */
export const TODAY_FETCH_REFRESH_MS = 5 * 60_000;
/** 到了定稿时刻却没齐的块,隔多久再重算一次 */
export const TODAY_PARTIAL_RETRY_MS = 5 * 60_000;
/** 一轮最多做多久 */
const ROUND_LIMIT_MS = 15 * 60_000;

/**
 * 读数全部经由 shortline/day_inputs.ts 的块:定稿前按记下的输入核对,没变就不重算。
 * 新加一块之前先确认它读的每一份数(取数、直接读快照、状态文件、按时刻分的支)都经那里记了 —— 漏记一份,输入变了也会被当成没变。
 */
export const TRACED_VIEWS: ReadonlySet<string> = new Set([
  "shortline_history", "shortline_samples", VERIFY_MARKET_ID, STRUCTURE_ARCHIVE_ID, "shortline_weekly",
  "shortline_limit_trend", "review_sentiment_rhythm", "review_board_metrics",
  // 龙虎榜两块定稿在 18:30:之前只是不重算,半张榜照样写缺口、不进数据仓;18:30 起每轮照常算,进不进仓按原来的规矩
  "review_dragon", "review_dragon_trend",
  // 涨停分档、收盘消息复盘:交易日历只决定休市拒收(常备只在交易日跑),没记
  "review_tiers", "news_review",
]);

export type TodayPhase = "session" | "settling" | "idle" | "closed_day";

/** 此刻该做什么 */
export function todayPhase(hm: string, tradingDay: boolean | null): TodayPhase {
  if (tradingDay === false) return "closed_day";
  if ((hm >= "09:30" && hm < "11:30") || (hm >= "13:00" && hm < "15:00")) return "session";
  if (hm >= TODAY_START_HM && hm < TODAY_END_HM) return "settling";
  return "idle";
}

/** 收盘后一轮隔多久 */
export function settlingDelay(hm: string): number {
  return hm < TODAY_FAST_UNTIL_HM ? TODAY_CLOSE_FAST_MS : TODAY_CLOSE_MS;
}

export interface TodayDeps {
  page?: typeof pageQuery;
  fetch?: typeof fetchEndpoint;
  view?: typeof runView;
  now?: () => Date;
}

/**
 * 今天算一轮(收盘后,在子进程里跑):每块没定稿进仓的都算一遍 —— 结果齐了、到了定稿时刻的由数据仓存下(archived / 整屏存取),
 * 其余的写进常备区。返回今天是不是各块都定稿进仓了。
 * 到了定稿时刻却没齐的块,算出的尽力版会先存 20 分钟(页面这期间读它);常备每 5 分钟重算一次看能不能补齐,
 * 不每轮都算(免得每分钟把几十天的数据读一遍)。
 * 多日块(TRACED_VIEWS)定稿前:上一轮记下的输入都没变就不重算,常备区那份续上时间(页面照样读到最近算好的那份)。
 */
export function warmTodayRound(ctx: ServiceContext, day: string, signal: AbortSignal, deps: TodayDeps = {}): Promise<boolean> {
  return inTodayRound(day, () => todayRound(ctx, day, signal, deps));
}

async function todayRound(ctx: ServiceContext, day: string, signal: AbortSignal, deps: TodayDeps): Promise<boolean> {
  const failed: { block: string; why: string }[] = [];
  const note = (block: string, why: string) => { failed.push({ block, why }); };
  try { await todayBlocks(ctx, day, signal, deps, note); } finally { noteFailures(todayStatusFile(ctx.dataRoot), day, failed, "review-today", deps.now?.()); }
  return !signal.aborted && dayArchived(ctx, day);
}

async function todayBlocks(ctx: ServiceContext, day: string, signal: AbortSignal, deps: TodayDeps, note: (block: string, why: string) => void): Promise<void> {
  const slow = slowCtx(ctx);
  const page = deps.page ?? pageQuery, fetch = deps.fetch ?? fetchEndpoint, view = deps.view ?? runView;
  const now = deps.now ?? (() => new Date());
  for (const t of dayTasks()) {
    if (signal.aborted) return;
    const slot = archiveSlot(t, day);
    if (slot) {
      if (archivedComplete(ctx, slot.id, slot.query)) continue;
      // 到了定稿时刻却只存得下尽力版(有效 20 分钟):5 分钟内存的不重算,免得每轮都把几十天的数据读一遍;
      // 「到 now+15 分钟还有效」就是 5 分钟内存的
      if (daySettled(day, now(), settleHmOf(slot.id)) && readArchive(ctx, slot.id, slot.query, now().getTime() + PARTIAL_TODAY_MS - TODAY_PARTIAL_RETRY_MS) !== undefined) continue;
    }
    try {
      let result: unknown, probes: unknown[] | undefined;
      if (t.kind === "page") result = await page(slow, { query: t.query, blockArgs: Object.fromEntries(t.ids.map((id) => [id, { date: day }])), signal });
      else if (t.kind === "dayPage") result = await page(slow, { query: t.query, day, signal });
      else if (t.kind === "fetch") {
        const why = failedFetch(await fetch(slow, { endpoint: t.endpoint, args: t.args(day), consistency: { mode: "prefer_cache", max_age_ms: TODAY_FETCH_REFRESH_MS }, signal }));
        // 傍晚以前没取到多半是源站还没发布,不算失败
        if (why && daySettled(day, now())) note(blockName(t), why);
        continue;
      }
      else if (slot && TRACED_VIEWS.has(t.id) && !daySettled(day, now(), settleHmOf(slot.id))) {
        // 定稿前:上一轮记下的输入(往日的文件、今天的取数内容)都没变就不重算,常备区那份续上时间
        const prev = readTodayFile(ctx, slot.id, slot.query);
        if (prev && await probesHold(slow, prev.probes, clockOf(now()).hm, signal)) { writeToday(ctx, slot.id, slot.query, checkedAt(prev.result, now()), now().getTime(), prev.probes); continue; }
        ({ value: result, probes } = await traceBlock(() => view(slow, t.id, { ...t.query, date: day }, signal)));
      }
      else result = await view(slow, t.id, { ...t.query, date: day }, signal);
      // 定稿进仓的那份(带定稿标记)不必再放常备区;其余的(包括整屏查询解析出的日子不是今天的 —— 不会命中,也无害)写进去
      if (slot && !(result && typeof result === "object" && (result as { archive_final?: unknown }).archive_final === true)) {
        writeToday(ctx, slot.id, slot.query, result, now().getTime(), probes);
        if (daySettled(day, now(), settleHmOf(slot.id))) note(blockName(t), whyIncomplete(result));
      }
    } catch (e) {
      if (signal.aborted) throw e;
      // 这一块没取到:不挡别的块,下一轮再试(常备区里上一轮的那份留着)
      note(blockName(t), errorLine(e));
    }
  }
}

/** 输入核对过没变、沿用上一轮结果时,「取于几点」写成这次核对的时刻:数字没变,但这一刻刚确认过仍是最新的 */
function checkedAt(result: unknown, at: Date): unknown {
  if (!result || typeof result !== "object" || Array.isArray(result)) return result;
  const r = result as Record<string, unknown>;
  return typeof r.fetched_at === "string" ? { ...r, fetched_at: at.toISOString() } : result;
}

/** 盘中一轮(在后台进程里跑,很轻):复盘页盘中「看今天」的两屏 */
export async function warmLiveRound(ctx: ServiceContext, signal: AbortSignal, deps: TodayDeps = {}): Promise<void> {
  const page = deps.page ?? pageQuery;
  const now = deps.now ?? (() => new Date());
  for (const [query, id] of Object.entries(PAGE_LIVE_IDS)) {
    if (signal.aborted) return;
    try {
      const r: PageResult = await page(ctx, { query, mode: LIVE_MODE, signal });
      const day = r.context?.review_date;
      // 只有真在看今天(交易时段)才存;此刻不是盘中,解析出来的就不是 live
      if (r.context?.live === true && typeof day === "string") writeToday(ctx, id, liveKey(day), r, now().getTime());
    } catch { /* 下一轮再算 */ }
  }
}

export interface LoopDeps extends TodayDeps {
  /** 今天是不是交易日(null = 不知道) */
  tradingDay?: (day: string) => Promise<boolean | null>;
  /** 收盘后的一轮:生产在子进程里跑 */
  round?: (day: string) => Promise<boolean>;
  live?: () => Promise<void>;
}

/** 推一轮,返回下一轮隔多久 */
export async function todayOnce(ctx: ServiceContext, signal: AbortSignal, deps: LoopDeps = {}): Promise<number> {
  const root = ctx.dataRoot;
  const now = deps.now ?? (() => new Date());
  const { day, hm } = clockOf(now());
  try { pruneToday(root, day); } catch { /* 下次再删 */ }
  const trading = await (deps.tradingDay ?? (async (d: string) => (await fetchTodayCalendar(ctx, d, fetchEndpoint, signal))?.is_today_trading_day ?? null))(day);
  const phase = todayPhase(hm, trading);
  if (phase !== "settling") setTodayBusy(root, false);
  if (phase === "session") {
    await (deps.live ?? (() => warmLiveRound(ctx, signal, deps)))();
    return TODAY_SESSION_MS;
  }
  if (phase === "settling" && trading === true) {
    if (dayArchived(ctx, day)) { setTodayBusy(root, false); return TODAY_IDLE_MS; }
    setTodayBusy(root, true);
    const done = await (deps.round ?? ((d: string) => inHeavySlot(() => runDayInChild(ctx, d, signal, { mode: "today", heapMb: PREPARE_HEAP_MB, limitMs: ROUND_LIMIT_MS, poolSize: 2 }), ctx)))(day);
    if (done) { setTodayBusy(root, false); return TODAY_IDLE_MS; }
    return settlingDelay(clockOf(now()).hm);
  }
  return phase === "closed_day" ? TODAY_CLOSED_DAY_MS : TODAY_IDLE_MS;
}

registerBackgroundService("finance-review-today", (ctx) => {
  const root = ctx.dataRoot;
  const controller = new AbortController();
  let closed = false, release: (() => void) | null = null, timer: ReturnType<typeof setTimeout> | undefined, told = false;
  const loop = async () => {
    await afterFirstFeed(root);
    if (closed) return;
    let next = TODAY_IDLE_MS;
    try { next = await todayOnce(ctx, controller.signal); told = false; }
    catch (e) { if (!closed && !told) { console.error(`[review-today] 今天的复盘常备这一轮没算完:${e instanceof Error ? e.message.slice(0, 120) : String(e)}`); told = true; } }
    if (!closed) { timer = setTimeout(() => void loop(), next); timer.unref(); }
  };
  const attempt = () => {
    if (closed) return;
    try { release = tryAcquireOwnershipIn(todayOwnerFile(root)); } catch { release = null; }
    if (release) { markTodayLocal(root, true); timer = setTimeout(() => void loop(), 20_000); timer.unref(); return; }
    // 别的进程(上一个后台进程正在退出)拿着锁:5 秒后再试
    timer = setTimeout(attempt, 5_000); timer.unref();
  };
  attempt();
  return () => { closed = true; controller.abort(); clearTimeout(timer); setTodayBusy(root, false); markTodayLocal(root, false); release?.(); };
}, { workerOnly: true });
