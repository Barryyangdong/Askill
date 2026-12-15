/**
 * 收盘取数的跨日补取。
 *
 * 「短线收盘取数」只在当天 17:05 以后、程序开着时才跑:15:00 合盖、第二天才打开,昨天那次就永远不跑了,
 * 而东财的涨停 / 炸板池只留约一个月 —— 漏一天就是历史序列里永久的空洞。
 *
 * 这里在两种时机检查最近 N 个(默认 5 个)交易日是否都已存好收盘定稿:
 * - 定时调度每一拍(程序启动后约 5 秒就有第一拍)顺带检查,30 分钟最多一次,交易时段内不做(不和盯盘抢东财限速);
 *   启动时在窗口里也不够:每取一个端点之前再看一次,进了交易时段(含 09:15 集合竞价)就停,剩下的下次再补;
 * - 当天的收盘取数跑完后。
 * 「已存好」= 这一天那几个端点都有取数快照,且快照是当天涨停池定稿(POOL_FINAL_HM,17:00 北京时间)之后取的。缺哪个补哪个。
 *
 * 超出东财保留期(约 28 个自然日)的日子不再去取,只记成缺口;同一天连续补取 3 次仍不全也记缺口,不再反复打上游。
 * 状态写在 <数据根>/shortline/close-backfill.json。补取在后台进行、同一时刻只有一个,不阻塞调度拍。
 */
import fs from "node:fs";
import path from "node:path";

import { atomicWrite, readJsonIfExists } from "../../fsutil.ts";
import { fetchEndpoint, type FetchResult, type ServiceContext } from "../../service.ts";
import { readSnapshot, snapshotKey } from "../../snapshot.ts";
import { cachedCalendar } from "./calendar_cache.ts";
import { CLOSE_FETCH_ENDPOINTS } from "./close_fetch.ts";
import { clockOf, fetchTodayCalendar } from "./intraday.ts";
import { beijingMs, POOL_FINAL_HM } from "./settle_clock.ts";

export const CLOSE_BACKFILL_DAYS = 5;
/** 东财涨停类池子约保留 29 个自然日;留一天余量 */
export const SOURCE_RETENTION_DAYS = 28;
export const MAX_ATTEMPTS_PER_DAY = 3;
const KICK_INTERVAL_MS = 30 * 60_000;
const BACKFILL_BUDGET_MS = 15 * 60_000;
const STATE_REL = path.join("shortline", "close-backfill.json");

type Fetch = (ctx: ServiceContext, req: Parameters<typeof fetchEndpoint>[1]) => Promise<Pick<FetchResult, "envelope">>;

export interface BackfillState {
  /** 每个交易日已经补取过几次(含部分成功) */
  attempts: Record<string, number>;
  /** 确认补不回来的日子 → 原因 */
  gaps: Record<string, string>;
  last_run_at?: string;
  last_note?: string;
}

export interface BackfillReport {
  checked: string[];
  fetched: string[];
  partial: string[];
  gaps: { day: string; reason: string }[];
  note: string;
}

const statePath = (dataRoot: string) => path.join(dataRoot, STATE_REL);

export function loadBackfillState(dataRoot: string): BackfillState {
  const raw = readJsonIfExists<Partial<BackfillState>>(statePath(dataRoot));
  return {
    attempts: raw && typeof raw.attempts === "object" && raw.attempts ? { ...raw.attempts } : {},
    gaps: raw && typeof raw.gaps === "object" && raw.gaps ? { ...raw.gaps } : {},
    ...(typeof raw?.last_run_at === "string" ? { last_run_at: raw.last_run_at } : {}),
    ...(typeof raw?.last_note === "string" ? { last_note: raw.last_note } : {}),
  };
}

function saveBackfillState(dataRoot: string, state: BackfillState, keepFrom: string): void {
  // 只留最近一段日子的记录,文件不无限长
  const trim = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([d]) => d >= keepFrom));
  const file = statePath(dataRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  atomicWrite(file, `${JSON.stringify({ ...state, attempts: trim(state.attempts), gaps: trim(state.gaps) }, null, 2)}\n`);
}

const shiftDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** 某个交易日还缺哪些端点的收盘定稿(快照不存在,或是收盘前取的) */
export function missingCloseEndpoints(dataRoot: string, day: string): string[] {
  // 快照时间有 `+08:00` 和 `Z` 两种写法,按字符串比会把北京时间上午的取数当成定稿之后:一律转成时刻再比
  const closeMs = beijingMs(day, POOL_FINAL_HM);
  return CLOSE_FETCH_ENDPOINTS.filter((t) => {
    const snap = readSnapshot(dataRoot, snapshotKey(t.endpoint, "", { date: day }));
    const at = snap ? Date.parse(snap.fetched_at) : NaN;
    return !(Number.isFinite(at) && at >= closeMs);
  }).map((t) => t.endpoint);
}

/** 今天之前的最近 n 个交易日(升序) */
export function backfillCandidates(tradingDates: readonly string[], today: string, n = CLOSE_BACKFILL_DAYS): string[] {
  if (n <= 0) return [];
  return [...new Set(tradingDates)].filter((d) => d < today && /^\d{4}-\d{2}-\d{2}$/.test(d) && ![0,6].includes(new Date(d).getUTCDay())).sort().slice(-n);
}

/** 检查并补取。tradingDates 为空(日历没取到 / 老版本取数器)时不补,如实说明 */
export async function closeBackfill(ctx: ServiceContext, opts: {
  today: string; tradingDates: readonly string[]; signal: AbortSignal; fetch?: Fetch; days?: number;
  /** 每取一个端点之前都问一次:进了交易时段(含 09:15 集合竞价)就停。不给 = 不查(测试 / 手动) */
  windowOpen?: () => boolean;
}): Promise<BackfillReport> {
  const fetch = opts.fetch ?? fetchEndpoint;
  const report: BackfillReport = { checked: [], fetched: [], partial: [], gaps: [], note: "" };
  if (!opts.tradingDates.length) {
    report.note = "交易日历没有给出近期交易日列表,这次不检查收盘补取";
    return report;
  }
  const state = loadBackfillState(ctx.dataRoot);
  const oldest = shiftDays(opts.today, -SOURCE_RETENTION_DAYS);
  const open = opts.windowOpen ?? (() => true);
  let paused = false;
  days: for (const day of backfillCandidates(opts.tradingDates, opts.today, opts.days ?? CLOSE_BACKFILL_DAYS)) {
    opts.signal.throwIfAborted();
    report.checked.push(day);
    const missing = missingCloseEndpoints(ctx.dataRoot, day);
    if (!missing.length) { delete state.gaps[day]; continue; }
    if (state.gaps[day]) { report.gaps.push({ day, reason: state.gaps[day]! }); continue; }
    if (day < oldest) {
      state.gaps[day] = `超出东财约一个月的保留期,收盘定稿已无法补取(缺:${missing.length} 项)`;
      report.gaps.push({ day, reason: state.gaps[day]! });
      continue;
    }
    if ((state.attempts[day] ?? 0) >= MAX_ATTEMPTS_PER_DAY) {
      state.gaps[day] = `已补取 ${MAX_ATTEMPTS_PER_DAY} 次仍缺 ${missing.length} 项,不再重试`;
      report.gaps.push({ day, reason: state.gaps[day]! });
      continue;
    }
    state.attempts[day] = (state.attempts[day] ?? 0) + 1;
    // 一个一个取:东财本来就排队限速,并发只会更慢、更容易超时
    for (const endpoint of missing) {
      opts.signal.throwIfAborted();
      // 启动时在窗口里,不代表一直在:午休 12:55 启动、或 09:14 启动的,到了开盘就停(不和盯盘抢东财限速)
      if (!open()) {
        paused = true;
        state.attempts[day] = Math.max(0, (state.attempts[day] ?? 1) - 1);   // 被时段打断不算一次尝试
        if (!state.attempts[day]) delete state.attempts[day];
        break days;
      }
      try {
        await fetch(ctx, { endpoint, args: { date: day }, consistency: { mode: "fresh" }, signal: opts.signal });
      } catch (e) {
        if (opts.signal.aborted) throw e;
      }
    }
    // 以快照为准:取到才算(失败与空结果不写快照)
    if (missingCloseEndpoints(ctx.dataRoot, day).length) report.partial.push(day); else report.fetched.push(day);
  }
  const parts = [
    report.fetched.length ? `已补取 ${report.fetched.join("、")}` : "",
    report.partial.length ? `部分补取 ${report.partial.join("、")}(稍后再试)` : "",
    report.gaps.length ? `缺口 ${report.gaps.map((g) => g.day).join("、")}` : "",
    paused ? "进了交易时段,剩下的收盘后再补" : "",
  ].filter(Boolean);
  report.note = parts.length ? `收盘补取:${parts.join(";")}` : "";
  state.last_run_at = new Date().toISOString();
  if (report.note) state.last_note = report.note;
  saveBackfillState(ctx.dataRoot, state, shiftDays(opts.today, -60));
  return report;
}

/** 盘面的分位和「较昨日」要用近 20 个交易日的每日情绪读数;没缓存过的日子逐天现取,冷启动下整页要等一分多钟 */
export const HISTORY_WARM_DAYS = 20;
// 预热是收盘补取之外的另一条路径，不能在同一天对缺失日期无限重试。
const warmFailures = new Map<string, { today: string; misses: Map<string, number> }>();

/**
 * 情绪历史预热:把最近 20 个交易日里还没有 `cn_shortline_daily` 快照的日子在后台取一遍(保留期内才取),
 * 这样第一次打开盘面时分位和较昨日不用现算。一天一个、逐个取,每取之前看一次时段;失败不重试,下次再补。
 */
export async function warmShortlineHistory(ctx: ServiceContext, opts: {
  today: string; tradingDates: readonly string[]; signal: AbortSignal; fetch?: Fetch; days?: number; windowOpen?: () => boolean;
}): Promise<string[]> {
  const fetch = opts.fetch ?? fetchEndpoint;
  const oldest = shiftDays(opts.today, -SOURCE_RETENTION_DAYS);
  const open = opts.windowOpen ?? (() => true);
  const warmed: string[] = [];
  const root = ctx.dataRoot;
  if (warmFailures.get(root)?.today !== opts.today) warmFailures.set(root, { today: opts.today, misses: new Map() });
  const misses = warmFailures.get(root)!.misses;
  const stop = loadBackfillState(root).gaps;
  // 从近到远:最近的日子对「较昨日」最要紧
  for (const day of backfillCandidates(opts.tradingDates, opts.today, opts.days ?? HISTORY_WARM_DAYS).reverse()) {
    opts.signal.throwIfAborted();
    if (day < oldest) break;
    if ((misses.get(day) ?? 0) >= MAX_ATTEMPTS_PER_DAY || stop[day]) continue;
    if (readSnapshot<FetchResult>(root, snapshotKey("cn_shortline_daily", "", { date: day }))) continue;
    if (!open()) break;
    try {
      await fetch(ctx, { endpoint: "cn_shortline_daily", args: { date: day }, consistency: { mode: "prefer_cache" }, signal: opts.signal });
      if (readSnapshot<FetchResult>(root, snapshotKey("cn_shortline_daily", "", { date: day }))) {
        warmed.push(day);
        misses.delete(day);
        continue;
      }
    } catch (e) {
      if (opts.signal.aborted) throw e;
    }
    misses.set(day, (misses.get(day) ?? 0) + 1);
  }
  return warmed;
}

/** 交易时段里不补(不和盯盘抢东财限速);午休和收盘后可以 */
export function backfillWindowOpen(hm: string): boolean {
  return !((hm >= "09:15" && hm < "11:35") || (hm >= "13:00" && hm < "15:05"));
}

const running = new Map<string, Promise<BackfillReport | null>>();
const lastKick = new Map<string, number>();

/**
 * 在后台启动一次检查 + 补取(不等它结束)。同一数据目录同一时刻只有一个;
 * 不带 force 时 30 分钟最多一次、交易时段不做。返回是否真的启动了。
 */
export function kickCloseBackfill(ctx: ServiceContext, opts: { now?: Date; force?: boolean; fetch?: Fetch; log?: (line: string) => void; windowOpen?: () => boolean } = {}): Promise<BackfillReport | null> | null {
  const now = opts.now ?? new Date();
  const { day, hm } = clockOf(now);
  if (running.has(ctx.dataRoot)) return null;
  // 只按真实时钟补取:日历按天缓存只认真今天,模拟时钟(测试 / 回放)下不去碰上游
  if (Math.abs(now.getTime() - Date.now()) > 10 * 60_000) return null;
  if (!opts.force) {
    if (!backfillWindowOpen(hm)) return null;
    if (now.getTime() - (lastKick.get(ctx.dataRoot) ?? 0) < KICK_INTERVAL_MS) return null;
  }
  lastKick.set(ctx.dataRoot, now.getTime());
  const log = opts.log ?? ((line: string) => console.error(line));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BACKFILL_BUDGET_MS);
  timer.unref?.();
  const fetch = opts.fetch ?? fetchEndpoint;
  const job = (async () => {
    const facts = await fetchTodayCalendar(ctx, day, fetch, controller.signal);
    if (!facts) return null;   // 日历没取到:下次再查
    const dates = cachedCalendar(ctx.dataRoot, day, hm)?.tradingDates ?? [];
    // 每个端点之前按真实时钟再看一次时段(force 也一样:交易时段严格不跑)
    const windowOpen = opts.windowOpen ?? (() => backfillWindowOpen(clockOf(new Date()).hm));
    const report = await closeBackfill(ctx, { today: day, tradingDates: dates, signal: controller.signal, fetch, windowOpen });
    const warmed = await warmShortlineHistory(ctx, { today: day, tradingDates: dates, signal: controller.signal, fetch, windowOpen });
    if (warmed.length) report.note = [report.note, `情绪历史预热 ${warmed.length} 天`].filter(Boolean).join(";");
    return report;
  })().then((r) => {
    if (r?.note) log(`[notify] ${day} ${hm} ${r.note}`);
    return r;
  }, (e) => {
    if (!controller.signal.aborted) log(`[notify] 收盘补取出错:${e instanceof Error ? e.message.slice(0, 120) : String(e)}`);
    return null;
  }).finally(() => { clearTimeout(timer); running.delete(ctx.dataRoot); });
  running.set(ctx.dataRoot, job);
  return job;
}

/** 测试用 */
export function resetCloseBackfill(): void { running.clear(); lastKick.clear(); warmFailures.clear(); }
