/**
 * 情绪历史:复盘那天的六项情绪读数在近 N 个交易日里算什么位置、跟前一天比有什么不同、近几天怎么走。
 * 移植自 Vibe AStock v2.0.0 的 duanxian/stats_context.py(分位定义、阈值、噪声门槛不变)。
 *
 * 原料:每个交易日一次 `cn_shortline_daily`(取数层算好的六项,带证据)。
 *   🔴 东财的涨停 / 炸板 / 昨日涨停池只留最近一个月左右 —— 更早的日子靠取数服务的快照:
 *      已收盘那天的结果长期缓存,所以历史越用越长;没收盘的那天端点标 partial,快照层不存,每次现取。
 *   🔴 超过东财保留期的日子**只读缓存、不发请求**:没缓存过就是取不到,每次打开都去白问一遍
 *      会让每次复盘多等一分多钟(VA 实测 82 秒;2026-10-10 实测保留期 29 个日历日,2026-12-09 实测只剩 20 天)。
 *   🔴 东财原生没有的日子,读后台补数(history_backfill.ts)用通达信盘后包推算的那份(`cn_shortline_daily_tdx` 的快照,
 *      只读、不现取);那一行标 origin = "tdx",页面写明是推算的、口径差在哪。东财原生有就只用东财的。
 *   上证A股指数日 K 只用来列出交易日(和异动接近度、涨停分档共用同一份缓存)。
 * 逐日读数经 day_inputs.ts:往日那天定稿的快照算出的一行存成小文件(review-archive/<日>/rows/),以后直接读这一行;
 * 今天的常备一轮里同一份取数只取一次。除此之外不写盘(快照是取数服务自己写的)。
 */
import fs from "node:fs";
import path from "node:path";

import { atomicWrite, readJsonIfExists } from "../../fsutil.ts";
import { localClock } from "../../notify.ts";
import { ServiceError, type FetchResult, type ServiceContext } from "../../service.ts";
import { klineBars } from "../abnormal.ts";
import { backfillGaveUp, backfillPending, historyBackfillStatePath, loadHistoryBackfillState } from "./backfill_state.ts";
import { dayFetch, daySnapshot, noteClock, noteFile, settledRow } from "./day_inputs.ts";
import { handFetch, isFetching, STILL_FETCHING } from "../hand_fetch.ts";
import { SCHEDULE_TZ, failedNote, pool } from "../schedule.ts";
import { indexDays } from "./index_days.ts";
import { settledMaxAge } from "./settle_clock.ts";

export type ReadingKind = "count" | "rate" | "pct";

export interface ReadingDef {
  key: string;
  label: string;
  unit: string;
  kind: ReadingKind;
  /** 高分位怎么读:涨停家数高 = 热,炸板率高 = 冷 */
  higher_is_hotter: boolean;
  /** 跟前一天比的噪声门槛(同单位):变化不超过它不算「不同」,否则每天几十条噪声等于没比 */
  diff_eps: number;
  /** 取 `cn_shortline_daily` 证据的哪个字段 */
  field: string;
  record_key?: string;
}

export const READINGS: ReadingDef[] = [
  { key: "limit_up", label: "涨停家数", unit: "家", kind: "count", higher_is_hotter: true, diff_eps: 8, field: "limit_up_count" },
  { key: "highest_board", label: "最高连板", unit: "板", kind: "count", higher_is_hotter: true, diff_eps: 0.5, field: "ladder_highest" },
  { key: "broken_rate", label: "炸板率", unit: "", kind: "rate", higher_is_hotter: false, diff_eps: 0.08, field: "broken_rate" },
  { key: "money_effect", label: "赚钱效应中位数", unit: "%", kind: "pct", higher_is_hotter: true, diff_eps: 1.0, field: "money_effect_median_ret" },
  { key: "deep_loss", label: "跌超5%家数", unit: "家", kind: "count", higher_is_hotter: false, diff_eps: 8, field: "loss_deep5_count" },
  { key: "promotion_1to2", label: "1进2 晋级率", unit: "", kind: "rate", higher_is_hotter: true, diff_eps: 0.08, field: "promotion_rate", record_key: "1进2" },
];

/** 少于这么多天不给分位 —— 样本不够时「分位」是误导 */
export const MIN_SAMPLES = 10;
/** 到这个分位就标出来(两头都算) */
export const HIGH = 0.85;
export const LOW = 0.15;
export const DAYS_DEFAULT = 30;
export const DAYS_MIN = 5;
export const DAYS_MAX = 60;
/** 第一次要把每天算一遍(每天约 4 次东财请求):并发压低,别把东财打到限流 */
const CONCURRENCY = 3;
const KLINE_MAX_AGE_MS = 5 * 60 * 1000;
/** 东财涨停 / 炸板 / 昨日涨停池能往回查多少个日历日(2026-10-10 实测 29 天,留一天余量)。更早的只读缓存 */
export const SOURCE_RETENTION_DAYS = 28;
export const HISTORY_SOURCE = "东财涨停 / 炸板 / 昨日涨停池(每天一次 cn_shortline_daily,已收盘的日子读缓存);东财已不提供、本机当时也没存下的日子,用通达信每日盘后包推算补(标「推算」)";
/** 东财保留期以外的历史补数(通达信盘后包推算),后台补、页面只读快照 */
export const BACKFILL_ENDPOINT = "cn_shortline_daily_tdx";
export const ESTIMATED_NOTE_BODY = "东财已不提供,用通达信每日盘后包按收盘价推算:涨停 = 收盘价等于涨停价,炸板 = 最高价摸到涨停价没封住(比东财多算摸板没封过的,炸板率偏高几个百分点),没有封板时间";

export type Values = Record<string, number | null>;

export interface DayRow {
  date: string;
  values: Values;
  /** ok = 六项都有;partial = 缺几项或没收盘;missing = 一项都没取到(不进分位) */
  status: "ok" | "partial" | "missing";
  /** 端点说这天已收盘(数字定稿)。没收盘 = false;没取到或没说 = null */
  settled: boolean | null;
  note: string;
  cached: boolean;
  fetched_at: string | null;
  /** 东财原生没有、用通达信盘后包推算补上的日子标 "tdx";东财原生的不带这个字段 */
  origin?: "tdx";
}

export interface ContextItem {
  key: string; label: string; unit: string; kind: ReadingKind; higher_is_hotter: boolean;
  value: number | null;
  percentile: number | null;
  extreme: "偏热" | "偏冷" | null;
  hist_min: number | null; hist_max: number | null; hist_median: number | null;
}
export type HistoryContext =
  | { available: false; reason: string }
  | { available: true; date: string; sample_days: number; min_samples: number; items: ContextItem[]; extreme_count: number };

export interface DiffChange {
  key: string; label: string; unit: string; kind: ReadingKind;
  prev: number; cur: number; delta: number;
  /** 变热还是变冷(按 higher_is_hotter 翻译方向) */
  hotter: boolean;
}
export type HistoryDiff =
  | { available: false; reason: string }
  | { available: true; date: string; prev_date: string; changes: DiffChange[]; unchanged_count: number; missing_count: number };

export interface ShortlineHistoryResult {
  date: string;
  days: number;
  readings: Omit<ReadingDef, "field" | "record_key">[];
  /** 升序;missing 的日子也列出来(界面要能说哪天没取到) */
  series: DayRow[];
  context: HistoryContext;
  diff: HistoryDiff;
  generated_at: string;
  gaps: string[];
  /**
   * 能补的都补齐了:窗口完整、没取到的日子全在东财保留期以外(那些日子源站不再给、本机开始用之前也没存过,永远补不回来)。
   * 复盘数据仓按它决定能不能永久存;缺口说明照样留在 gaps 里给页面写明。
   */
  complete: boolean;
  source: string;
  /** 窗口里有推算补上的日子时,说清口径差在哪(页面原样显示);没有就不带 */
  estimated_note?: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const validDate = (d: string) => DATE_RE.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
/** 和 Python round(x, n) 对齐到同一个十进制位(按 double 的真实值舍入) */
export const roundTo = (x: number, n: number) => Number(x.toFixed(n));

/** value 在 hist 里的分位(0~1):小于等于它的比例。样本不足或值缺失给 null */
export function percentile(value: number | null, hist: (number | null)[]): number | null {
  if (value === null) return null;
  const vals = hist.filter((v): v is number => v !== null);
  if (vals.length < MIN_SAMPLES) return null;
  return roundTo(vals.filter((v) => v <= value).length / vals.length, 3);
}

export function median(vals: number[]): number {
  const s = [...vals].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** 复盘那天各项 + 在之前那些天里的分位 + 两头标记。`rows` 升序、只含有数的日子,最后一行应是那天 */
export function contextFor(date: string, rows: { date: string; values: Values }[]): HistoryContext {
  if (!rows.length) return { available: false, reason: "历史读数一天都没有" };
  const today = rows[rows.length - 1]!;
  if (today.date !== date) return { available: false, reason: `${date} 的读数没取到` };
  const past = rows.slice(0, -1);   // 分位只跟之前比,不含当天自己
  const items = READINGS.map((r): ContextItem => {
    const cur = today.values[r.key] ?? null;
    const hist = past.map((h) => h.values[r.key] ?? null).filter((v): v is number => v !== null);
    const pct = percentile(cur, hist);
    let extreme: ContextItem["extreme"] = null;
    if (pct !== null) {
      if (pct >= HIGH) extreme = r.higher_is_hotter ? "偏热" : "偏冷";
      else if (pct <= LOW) extreme = r.higher_is_hotter ? "偏冷" : "偏热";
    }
    return {
      key: r.key, label: r.label, unit: r.unit, kind: r.kind, higher_is_hotter: r.higher_is_hotter,
      value: cur, percentile: pct, extreme,
      hist_min: hist.length ? Math.min(...hist) : null,
      hist_max: hist.length ? Math.max(...hist) : null,
      hist_median: hist.length ? roundTo(median(hist), 2) : null,
    };
  });
  return { available: true, date, sample_days: past.length, min_samples: MIN_SAMPLES, items, extreme_count: items.filter((x) => x.extreme).length };
}

/** 跟上一个有数的交易日比,只列超过噪声门槛的变化;按「变化 ÷ 门槛」从大到小排 */
export function diffFor(date: string, rows: { date: string; values: Values }[]): HistoryDiff {
  if (rows.length < 2) return { available: false, reason: "历史不足两天,没法比较" };
  const today = rows[rows.length - 1]!, prev = rows[rows.length - 2]!;
  if (today.date !== date) return { available: false, reason: `${date} 的读数没取到` };
  const changes: DiffChange[] = [];
  let comparable = 0;
  for (const r of READINGS) {
    const a = prev.values[r.key] ?? null, b = today.values[r.key] ?? null;
    if (a === null || b === null) continue;
    comparable++;
    const delta = b - a;
    // 容差:0.507 − 0.427 在浮点里是 0.08000000000000002,正好等于门槛也该算噪声(VA 原版这里会误列)
    if (Math.abs(delta) <= r.diff_eps + 1e-9) continue;
    changes.push({ key: r.key, label: r.label, unit: r.unit, kind: r.kind, prev: a, cur: b, delta: roundTo(delta, 2), hotter: delta > 0 === r.higher_is_hotter });
  }
  const eps = new Map(READINGS.map((r) => [r.key, r.diff_eps]));
  changes.sort((x, y) => Math.abs(y.delta) / Math.max(eps.get(y.key)!, 1e-9) - Math.abs(x.delta) / Math.max(eps.get(x.key)!, 1e-9));
  if (!comparable) return { available: false, reason: "两个日期没有可同时核对的读数" };
  return { available: true, date, prev_date: prev.date, changes, unchanged_count: comparable - changes.length, missing_count: READINGS.length - comparable };
}

/** 从 `cn_shortline_daily` 的信封里按字段取六项。证据就是 AI 那边能引用的同一份数 */
export function valuesOf(env: unknown): Values {
  const evs = env && typeof env === "object" && Array.isArray((env as { evidence?: unknown }).evidence) ? (env as { evidence: unknown[] }).evidence : [];
  const out: Values = {};
  for (const r of READINGS) {
    const e = evs.find((x): x is { value: unknown } => !!x && typeof x === "object"
      && (x as { field?: unknown }).field === r.field && ((x as { record_key?: unknown }).record_key ?? undefined) === r.record_key);
    out[r.key] = typeof e?.value === "number" && Number.isFinite(e.value) ? e.value : null;
  }
  return out;
}

/** 东财那几张池能现查的最早一天;更早的只读缓存 */
export function retentionFloor(now: Date): string {
  const today = localClock(now, SCHEDULE_TZ).day;
  return new Date(Date.parse(`${today}T00:00:00Z`) - SOURCE_RETENTION_DAYS * 86_400_000).toISOString().slice(0, 10);
}

/**
 * 取某天的取数方式:超过保留期的只读缓存(刷新也一样:源站早就不给了,现取只会拿回空的);
 * 但那天定稿的名单本机存着(poolsSaved)就照常取,取数层从存档重算;显式刷新的那天现取;
 * 其余优先缓存(没收盘的那天快照层本来就不存)。
 * 🔴 存没存着在这里查,不靠调用方传:原来是个可以不写的参数,涨停样本、近 5 天、盯盘核对的基准三处都漏了,
 *    日子一过 28 天、取数快照又被清掉,就当成取不到了(2026-12-26 查到涨停样本从 11 月 25 日算起,更早的名单其实都在)。
 */
export function consistencyFor(ctx: Pick<ServiceContext, "dataRoot">, endpoint: string, d: string, oldest: string, fresh: boolean) {
  return d < oldest && !poolsSaved(ctx, endpoint, d) ? { mode: "cache_only" as const } : fresh ? { mode: "fresh" as const } : { mode: "prefer_cache" as const };
}

/**
 * 本机存着这一天定稿的名单:过了东财保留期也能从存档重算,不用问源站。
 * 逐日比的读数(情绪历史、结构变化、事实表)要涨停 / 炸板 / 昨日涨停三张都在、都是东财原生的:同花顺的名单只有沪深、缺几列,不混进去。
 * 涨停样本只用昨日涨停那一张,东财不给以后按同花顺名单加当天行情算出来定稿的也算:它把一段日子的票放在一起统计,不拿一天和一天比。
 */
export function poolsSaved(ctx: Pick<ServiceContext, "dataRoot">, endpoint: string, d: string): boolean {
  const d8 = d.replaceAll("-", "");
  const sourceOf = (ep: string): unknown => {
    const doc = readJsonIfExists<{ version?: unknown; source?: unknown; endpoint?: unknown; date?: unknown }>(
      path.join(ctx.dataRoot, "shortline", "day-pools", d8.slice(0, 4), `${d8}-${ep}.json`));
    return doc && doc.endpoint === ep && doc.date === d8 ? doc.version === 1 ? "em_push2ex" : doc.source : undefined;
  };
  if (endpoint === "cn_shortline_settled") return typeof sourceOf("getYesterdayZTPool") === "string";
  return ["getTopicZTPool", "getTopicZBPool", "getYesterdayZTPool"].every((ep) => sourceOf(ep) === "em_push2ex");
}

/**
 * 这份读数用了同花顺的涨停 / 炸板 / 跌停池(东财没取到或过了它的保留期)→ 一句原因;没用 = null。
 * 同花顺的名单只有沪深、缺几列:逐日比的序列(情绪历史、结构变化、交易环境的情绪分)不混进去,这一天当没取到(取数路由表第 1 条)。
 */
export function thsPoolsNote(envelope: unknown): string | null {
  const pools = (envelope as { extra?: { pools?: unknown } } | null)?.extra?.pools;
  if (!Array.isArray(pools)) return null;
  const hit = pools.find((p): p is { label?: unknown; notes?: unknown } => !!p && typeof p === "object" && (p as { source?: unknown }).source === "ths");
  if (!hit) return null;
  const first = Array.isArray(hit.notes) && typeof hit.notes[0] === "string" ? hit.notes[0] : "用的同花顺";
  return `${typeof hit.label === "string" ? hit.label : "涨停池"}${first.startsWith("东财") ? ":" : "用的同花顺:"}${first};同花顺名单只有沪深,逐日比的序列不混进来`;
}

/**
 * 往日的逐日取数（情绪历史、涨停样本、结构变化、明日验证、近 5 天、交易环境共用）。
 * 东财只留最近 20 天左右，名义保留期（SOURCE_RETENTION_DAYS）里也有早就不给的日子：原来每次打开页面都现问一遍、
 * 问不到也不记，60 天窗口一开就要等一两分钟。
 * 现在：往日现问没拿到，记进 shortline/source-miss.json（API 和后台进程都看得到），
 * PAST_MISS_MS 内页面再要这天只读缓存，没有就是没有、照常写「没取到」。
 * 后台补数（ctx.fetchTimeoutFloorMs）对近三周的日子不看这份记录、照样去问：问到了就把记录清掉，页面下次就有了。
 *
 * 页面在等的请求不现问（hand_fetch.ts）：手上没有的那天抛「正在取」，后台问到（或确认没有）以后页面再取就有。
 */
export const PAST_MISS_MS = 12 * 3_600_000;
/**
 * 老日子：比今天早这么多天。东财实际只留约 20 天（2026-12-10 实测 20 天前的还给、30 天前的不给），老日子没取到几乎都是源站已经不给了，再问也是空的。
 * 老日子的「没取到」记 OLD_MISS_MS，后台补数也认（原来后台每一轮都把窗口里过期的日子重问一遍，
 * 2026-12-10 实测一个端点累计连续失败九百多次）。日子只会越来越老：同一端点有一个更新的老日子还记着没取到，
 * 比它更早的就不用问了，到期复查时每个端点只问最靠近今天的那一天。
 */
export const OLD_DAY_AFTER_DAYS = 21;
export const OLD_MISS_MS = 7 * 86_400_000;
const oldFloor = (now: number) => {
  const today = localClock(new Date(now), SCHEDULE_TZ).day;
  return new Date(Date.parse(`${today}T00:00:00Z`) - OLD_DAY_AFTER_DAYS * 86_400_000).toISOString().slice(0, 10);
};
const missFile = (ctx: Pick<ServiceContext, "dataRoot">) => path.join(ctx.dataRoot, "shortline", "source-miss.json");
const missKey = (endpoint: string, day: string) => `${endpoint}|${day}`;
const missTtl = (key: string, floor: string) => key.slice(key.lastIndexOf("|") + 1) < floor ? OLD_MISS_MS : PAST_MISS_MS;
function readMisses(ctx: Pick<ServiceContext, "dataRoot">): Record<string, number> {
  const raw = readJsonIfExists<Record<string, unknown>>(missFile(ctx));
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? Object.fromEntries(Object.entries(raw).filter((e): e is [string, number] => typeof e[1] === "number")) : {};
}
function writeMiss(ctx: Pick<ServiceContext, "dataRoot">, key: string, at: number | null, now: number): void {
  const all = readMisses(ctx);
  if (at === null ? all[key] === undefined : all[key] === at) return;
  if (at === null) delete all[key]; else all[key] = at;
  // 过期的顺手清掉，文件不会越积越大
  const floor = oldFloor(now);
  for (const [k, v] of Object.entries(all)) if (now - v > missTtl(k, floor)) delete all[k];
  try { fs.mkdirSync(path.dirname(missFile(ctx)), { recursive: true }); atomicWrite(missFile(ctx), JSON.stringify(all)); } catch { /* 记不下来：下次照旧现问 */ }
}

/** 最近没拿到的原因(只在本进程内存里):接着再打开时照实写,不笼统说成「超过保留期」 */
const missReasons = new Map<string, string>();
function noteMiss(key: string, reason: string): void {
  missReasons.delete(key);
  missReasons.set(key, reason);
  if (missReasons.size > 500) missReasons.delete(missReasons.keys().next().value!);
}

export async function fetchPastDay(
  ctx: ServiceContext, endpoint: string, day: string, consistency: ReturnType<typeof consistencyFor>, signal: AbortSignal, now: Date = new Date(),
): Promise<FetchResult> {
  const today = localClock(now, SCHEDULE_TZ).day;
  const past = day < today && consistency.mode === "prefer_cache";
  const key = missKey(endpoint, day);
  const t = now.getTime();
  const page = !ctx.fetchTimeoutFloorMs;
  const floor = oldFloor(t);
  const old = past && day < floor;
  const misses = past && (page || old) ? readMisses(ctx) : {};
  const missed = page ? misses[key] : undefined;
  // 老日子：自己或同一端点更新的老日子在 OLD_MISS_MS 内没取到过，就只读缓存（页面、后台都一样）
  const gone = old && Object.entries(misses).some(([k, at]) => {
    if (!k.startsWith(`${endpoint}|`)) return false;
    const d = k.slice(endpoint.length + 1);
    return d >= day && d < floor && t - at < OLD_MISS_MS;
  });
  // 名单本机存着的日子从存档重算,和源站给不给无关:不认上面这些「最近没取到」
  const saved = () => poolsSaved(ctx, endpoint, day);
  const how = (gone || (missed !== undefined && t - missed < PAST_MISS_MS)) && !saved() ? { mode: "cache_only" as const } : consistency;
  const req = { endpoint, args: { date: day }, consistency: how };
  if (how !== consistency) {
    try { return await dayFetch(ctx, { ...req, signal }); }
    catch (e) {
      const reason = e instanceof ServiceError && e.code === "no_snapshot" ? missReasons.get(key) : undefined;
      throw reason ? new ServiceError("source_miss", reason) : e;
    }
  }
  const ask = async (stop?: AbortSignal) => {
    try {
      const r = await dayFetch(ctx, { ...req, ...(stop ? { signal: stop } : {}) });
      const failed = r.envelope.status === "failed";
      if (past && !(failed && saved())) { writeMiss(ctx, key, failed ? t : null, t); if (failed) noteMiss(key, failedNote(r.envelope) || "没取到"); }
      return r;
    } catch (e) {
      if (past && !stop?.aborted && !saved()) { writeMiss(ctx, key, t, t); noteMiss(key, noteOf(e)); }
      throw e;
    }
  };
  // 名单存着、这一次却没算出来(比如交易日历没连上):下一次再算就有。上面不记「没取到」(老日子记一笔,比它更早的一整周都不再取),
  // 这里照「正在取」报:调用方不把它当「取不到了」,也不把缺着这天的结果当齐了永久存下
  const again = () => new ServiceError("still_fetching", STILL_FETCHING);
  let r: FetchResult;
  try { r = await handFetch(ctx, req, { direct: () => ask(signal), run: () => ask() }); }
  catch (e) {
    if (past && !signal.aborted && !isFetching(e) && saved()) throw again();
    throw e;
  }
  if (past && r.envelope.status === "failed" && saved()) throw again();
  return r;
}

export const noteOf = (e: unknown) => e instanceof ServiceError && e.code === "no_snapshot" ? "超过东财保留期,当时也没缓存" : e instanceof Error ? e.message.slice(0, 60) : "没取到";

/**
 * 那天和它之前 days−1 个交易日(升序)。交易日 = 上证A股指数日 K 里早于那天的日子 + 那天本身
 * (那天是不是交易日由各端点判,不是就取不到并说明)。日 K 取不到时只有那天,gap 说明。
 */
export async function tradeWindow(ctx: ServiceContext, date: string, days: number, signal: AbortSignal): Promise<{ window: string[]; gap: string | null; targetPresent: boolean }> {
  // 后台常备的交易日清单(index_days.ts):近两年半的窗口都从这里出,不去问源站
  const known = await indexDays(ctx, date, signal);
  let before = known.filter(d => d < date);
  let targetPresent = known.includes(date);
  let fetching = false;
  // 清单盖不住的老日子(或清单没取到):按目标日取历史窗口
  if (before.length < days - 1 || !known.length) {
    const start = new Date(Date.parse(date + "T00:00:00Z") - (days * 2 + 21) * 86400_000).toISOString().slice(0,10);
    const req = {endpoint:"tx_kline",symbol:"sh000002",args:{start,end:date},consistency:{mode:"prefer_cache" as const,max_age_ms:settledMaxAge(new Date(),KLINE_MAX_AGE_MS,ctx.dataRoot)},signal};
    try {
      const k = await handFetch(ctx, req, { direct: () => dayFetch(ctx, req, "kline") });
      const dates = klineBars(ctx,k.envelope,k.out_dir).map(b => b.date);
      before = [...new Set([...before,...dates.filter(d => d < date)])].sort();
      targetPresent ||= dates.includes(date);
    } catch (error) {
      if (signal.aborted) throw error;
      fetching = isFetching(error);
    }
  }
  return { window: [...(days > 1 ? before.slice(1-days) : []), date], gap: before.length || targetPresent && days === 1 ? null
    : fetching ? "正在取这段时间的交易日清单,取到就补上,先看这一天" : "上证A股指数日 K 没取到,列不出之前的交易日,只看这一天", targetPresent };
}

export async function shortlineLimitTrend(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal, now = new Date()) {
  const date = query.date ?? "";
  const clock = localClock(now, SCHEDULE_TZ);
  if (!validDate(date) || date > clock.day) throw new ServiceError("bad_query", "请指定有效的复盘日期。");
  if (query.refresh !== undefined && query.refresh !== "1") throw new ServiceError("bad_query", "refresh 只能是 1");
  const { window, targetPresent, gap } = await tradeWindow(ctx, date, 15, signal);
  if (!targetPresent) return { date, series: [], ...(gap ? { gaps: [gap] } : {}) };
  const fetching: string[] = [], failed = new Map<string, string[]>();
  const oldest = retentionFloor(now);
  const series = await pool(window, CONCURRENCY, async day => {
    const missing = { date: day, up: null, down: null };
    if (day === clock.day) noteClock("15:05", clock.hm < "15:05");
    if (day === clock.day && clock.hm < "15:05") return missing;
    const endpoint = "em_limit_up_sentiment";
    const args = { date: day.replace(/-/g, "") };
    const cutoff = Date.parse(day + "T15:00:00+08:00");
    const parse = (result: FetchResult) => {
      if (result.envelope.status !== "ok" || !(Date.parse(result.fetched_at) >= cutoff)) return null;
      const evidence = result.envelope.evidence as { period?: string; field?: string; value?: unknown }[] | undefined;
      const numberOf = (field: string) => {
        const value = evidence?.find(e => e.field === field && e.period === day)?.value;
        return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
      };
      const up = numberOf("limit_up_count");
      return up === null ? null : { date: day, up, down: numberOf("limit_down_count") };
    };
    const stored = daySnapshot<FetchResult>(ctx, endpoint, args);
    const cached = stored && parse(stored.payload);
    const refresh = query.refresh === "1" && day === date;
    if (cached && !refresh) return cached;
    if (day < oldest) return cached || missing;
    const direct = () => dayFetch(ctx, { endpoint, args, consistency: { mode: "fresh" }, signal });
    try {
      // An intraday cache entry cannot be used as the daily closing count.
      const result = refresh ? await direct() : await handFetch(ctx, { endpoint, args, signal }, { direct, accept: (r) => parse(r) !== null });
      return parse(result) ?? cached ?? missing;
    } catch (error) {
      if (signal.aborted) throw error;
      if (isFetching(error)) fetching.push(day);
      else if (!cached) { const why = noteOf(error); failed.set(why, [...(failed.get(why) ?? []), day]); }
      return cached || missing;
    }
  });
  const gaps = [fetchingNote(fetching, "涨跌停家数"), ...[...failed].map(([why, days]) => `${days.length} 个交易日的涨跌停家数没取到(${why})`)].filter(Boolean);
  return { date, series, ...(gaps.length ? { gaps } : {}) };
}

/**
 * 那天和它之前 days−1 个交易日的六项读数(升序;取不到的日子也列出来,值是 null)。情绪历史和明日验证共用。
 * `refresh` 只重取那一天。
 */
export async function dailySeries(ctx: ServiceContext, date: string, days: number, refresh: boolean, signal: AbortSignal, now: Date): Promise<{ series: DayRow[]; gaps: string[]; complete: boolean }> {
  const oldest = retentionFloor(now);
  const gaps: string[] = [];
  const { window, gap } = await tradeWindow(ctx, date, days, signal);
  if (gap) gaps.push(gap);

  const state = loadHistoryBackfillState(ctx.dataRoot);
  noteFile(historyBackfillStatePath(ctx.dataRoot));
  const fetching = new Set<string>();
  // 从近到远取:手上一天都没有时,最近的日子先到(「较昨日」、昨日复盘要的就是它们)
  const newestFirst = await pool([...window].reverse(), CONCURRENCY, async (d): Promise<DayRow> => {
    const fresh = refresh && d === date;
    // 那天定稿的快照算出的那一行已经存着(往日读存档,和下面取快照再算逐字段一样):直接用,推算的那份也不用看(东财原生有就只用东财的)
    const kept = fresh ? undefined : settledRow(ctx, "cn_shortline_daily", d, "daily", (r) => rowOf(d, r), import.meta.url);
    if (kept && kept.status !== "missing") return kept;
    // 补数那份只读快照:有它说明后台已经确认过东财不给这天了,东财那边也只读缓存、不再白问
    const estimated = readEstimated(ctx, d);
    let native: DayRow;
    try {
      const r = await fetchPastDay(ctx, "cn_shortline_daily", d, estimated || backfillGaveUp(state, d) ? { mode: "cache_only" } : consistencyFor(ctx, "cn_shortline_daily", d, oldest, fresh), signal, now);
      native = rowOf(d, r);
    } catch (e) {
      if (signal.aborted) throw e;
      if (isFetching(e)) fetching.add(d);
      native = { date: d, values: valuesOf(null), status: "missing", settled: null, note: noteOf(e), cached: false, fetched_at: null };
    }
    if (native.status !== "missing" || !estimated) return native;
    const row = rowOf(d, estimated);
    if (row.status !== "missing") fetching.delete(d);
    return row.status === "missing" ? native : { ...row, origin: "tdx", note: ["通达信盘后包推算", row.note].filter(Boolean).join(";") };
  });
  const series = newestFirst.reverse();

  // 窗口开头连着取不到、又都在保留期以外的那一段:写明从哪天起有数(「X 月 X 日以前的数据已经取不到了」),不让页面看成 0。
  // 这句话原样上页面:不带「源站」「缓存」这类内部词,这段补不回来,也不写成「稍后会重试」。
  const head = leadingUnreachable(window, new Set(series.filter((s) => s.status === "missing" && !fetching.has(s.date)).map((s) => s.date)), oldest);
  const lead = head?.count ?? 0;
  const sinceNote = head ? `${monthDay(head.since)}以前的数据已经取不到了,当时也没存下` : "";
  for (let i = 0; i < lead; i++) series[i] = { ...series[i]!, note: sinceNote };
  if (lead) gaps.push(`${sinceNote}:窗口里最早的 ${lead} 个交易日不算在内`);
  const older = series.slice(lead).filter((s) => s.status === "missing" && s.date !== date && !fetching.has(s.date)).length;
  if (older) gaps.push(`${older} 个交易日没取到读数(东财这几张池只留最近 20 多天,当时没存下的补不回来),不算在内`);
  const waiting = fetchingNote([...fetching].filter((d) => d !== date), "读数");
  if (waiting) gaps.push(waiting);
  const target = series[series.length - 1]!;
  if (fetching.has(date)) gaps.unshift(`${date} 的读数正在取,取到就补上`);
  else if (target.status === "missing") gaps.unshift(`${date} 的读数没取到${target.note ? `(${target.note})` : ""}`);
  const missing = series.filter((s) => s.status === "missing").map((s) => s.date);
  // 齐了 = 缺的都是补不回来的：保留期以外、或补数确认过东财不给也推算不出来（名义保留期里也有这种日子）
  return { series, gaps, complete: !gap && !fetching.size && missing.every((d) => (d < oldest || backfillGaveUp(state, d)) && !backfillPending(state, d)) };
}

/** 一份 cn_shortline_daily(或补数那份)的取数结果 → 一行。失败 / 一项都没有就是 missing */
function rowOf(d: string, r: Pick<FetchResult, "envelope" | "cached" | "fetched_at">): DayRow {
  // ⚠️ 端点自己的说明(degraded / settled)在 extra 里,信封顶层没有
  const env = r.envelope as { status?: string; extra?: { degraded?: unknown; settled?: unknown } };
  const settled = typeof env?.extra?.settled === "boolean" ? env.extra.settled : null;
  if (env?.status === "failed") return { date: d, values: valuesOf(null), status: "missing", settled: null, note: failedNote(env) || "没取到", cached: r.cached, fetched_at: r.fetched_at };
  const ths = thsPoolsNote(env);
  if (ths) return { date: d, values: valuesOf(null), status: "missing", settled: null, note: ths, cached: r.cached, fetched_at: r.fetched_at };
  const values = valuesOf(env);
  const lacks = READINGS.filter((x) => values[x.key] === null).map((x) => x.label);
  const note = [typeof env?.extra?.degraded === "string" ? env.extra.degraded : "", lacks.length ? `缺 ${lacks.join("、")}` : ""].filter(Boolean).join(";");
  const status = lacks.length === READINGS.length ? "missing" : lacks.length || env?.status === "partial" ? "partial" : "ok";
  return { date: d, values, status, settled, note, cached: r.cached, fetched_at: r.fetched_at };
}

/** 后台补数存下的那份(通达信盘后包推算),只读快照、绝不现取;没有或没取到给 null */
export function readEstimated(ctx: Pick<ServiceContext, "dataRoot">, d: string): FetchResult | null {
  const snap = daySnapshot<FetchResult>(ctx, BACKFILL_ENDPOINT, { date: d });
  const env = snap?.payload?.envelope as { status?: unknown; evidence?: unknown } | undefined;
  if (!snap || !env || env.status === "failed" || !Array.isArray(env.evidence) || !env.evidence.length) return null;
  return { ...snap.payload, cached: true, fetched_at: snap.fetched_at };
}

/**
 * 窗口(升序)开头连着缺、又都早于保留期的那一段:有几天、从哪天起有数。没有这样一段(或整个窗口都缺)给 null。
 * 情绪历史、涨停样本、结构变化都用它写「X 月 X 日以前的数据已经取不到了」,不让页面把那段看成 0。
 */
export function leadingUnreachable(window: string[], missing: Set<string>, oldest: string): { count: number; since: string } | null {
  const first = window.findIndex((d) => !missing.has(d));
  if (first <= 0 || !window.slice(0, first).every((d) => d < oldest)) return null;
  return { count: first, since: window[first]! };
}

/** 窗口里后台正在补的那几天,写明是哪几天;没有就是空串 */
export function fetchingNote(days: string[], what: string): string {
  if (!days.length) return "";
  const sorted = [...days].sort();
  return `${sorted.length} 个交易日的${what}正在补(${sorted.slice(0, 5).map(monthDay).join("、")}${sorted.length > 5 ? " 等" : ""}),补完就有`;
}

/** 2026-09-11 → 9 月 11 日 */
export const monthDay = (d: string) => `${Number(d.slice(5, 7))} 月 ${Number(d.slice(8, 10))} 日`;

/** 没取到的日子是不是全都早于保留期(补不回来);有一天还在保留期里就说明还能补 */
export function onlyUnreachable(missing: string[], oldest: string): boolean {
  return missing.every((d) => d < oldest);
}

export async function shortlineHistory(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal, now = new Date()): Promise<ShortlineHistoryResult> {
  const date = query.date ?? "";
  if (!validDate(date)) throw new ServiceError("bad_query", "date 要写成 YYYY-MM-DD");
  if (query.refresh !== undefined && query.refresh !== "1") throw new ServiceError("bad_query", "refresh 只能是 1");
  const days = query.days === undefined ? DAYS_DEFAULT : Number(query.days);
  if (!Number.isInteger(days) || days < DAYS_MIN || days > DAYS_MAX) throw new ServiceError("bad_query", `days 要是 ${DAYS_MIN}–${DAYS_MAX} 的整数`);
  if (date > localClock(now, SCHEDULE_TZ).day) throw new ServiceError("bad_query", `${date} 还没到`);
  const { series, gaps, complete } = await dailySeries(ctx, date, days, query.refresh === "1", signal, now);
  const rows = series.filter((s) => s.status !== "missing");
  const estimated = series.filter((s) => s.origin === "tdx");
  return {
    date, days,
    readings: READINGS.map(({ field: _f, record_key: _k, ...r }) => r),
    series,
    context: contextFor(date, rows),
    diff: diffFor(date, rows),
    generated_at: now.toISOString(),
    gaps,
    complete,
    source: HISTORY_SOURCE,
    ...(estimated.length ? { estimated_note: `标「推算」的 ${estimated.length} 个交易日${ESTIMATED_NOTE_BODY}` } : {}),
  };
}
