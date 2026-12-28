/**
 * 沪深京个股的日 / 周 / 月 K 线(完整个股页的 kline 工具、个股抽屉的日 K 共用这一份)。
 *
 * 为什么不再起 `python -m backtest.kline`:那条路每次要起一个工具进程,工具里再各起一个进程取腾讯 K 线和新浪复权因子,
 * 一次约 1.8 秒;这里两样都走常驻取数进程池(fetchEndpoint),取到的快照、算好的整段 K 线都放缓存区,几处页面读同一份。
 *
 * 口径和 backtest/kline.py 逐条一致(改那边要同时改这里,一致性测试拿同一份数据两边各算一遍比对):
 * - 取腾讯**不复权**价,再按新浪复权因子等比换算(不用腾讯自带的等差前复权,原因见 kline.py 文件头);
 * - 成交量统一成「股」(信封证据写「手」的乘 100;单位认不出就不画成交量);
 * - 均线是收盘价简单移动平均(5/10/20/60),不够天数的位置是 null;结构读数(区间位置、量比、上下影、布林带)同 structure_series;
 * - 数字按 Python 的 round 取位(四舍六入五成双)。
 * 只接沪深京个股(60/68/00/30/92 开头)的日、周、月线:tx_kline 走腾讯 newfqkline,北交所也回完整历史(2026-12-15 实测);
 * 分钟线、港美股、北交所老代码(43/83/87/88,已换成 92 开头)、ETF / 指数照旧交给 kline 工具。
 * 只画 K 线、均线、成交量,不出买卖点。
 */
import fs from "node:fs";
import type { DailyBar } from "../contract/stock.ts";
import { fetchEndpoint, safePath, ServiceError, type FetchResult, type ServiceContext } from "../../service.ts";
import type { FetchPriority } from "../../fetch_priority.ts";
import { refreshInBackground } from "./stale_refresh.ts";
import { lacksToday } from "../abnormal.ts";
import { readRawDoc } from "../candidates.ts";
import { clockOf } from "./intraday.ts";
import { freshEnough, settledMaxAge } from "./settle_clock.ts";
import { readStockCache, writeStockCache } from "./stock_cache.ts";
import { symbolOf } from "./theme_calc.ts";

export type ChartPeriod = "day" | "week" | "month";
export type ChartAdjust = "qfq" | "hfq" | "none";
export interface ChartRequest { six: string; exchange: "SH" | "SZ" | "BJ"; period: ChartPeriod; adjust: ChartAdjust }
export type ChartReply = { ok: true; result: Record<string, unknown> & { ui_only: { series: ChartSeries } } } | { ok: false; error: string };
export interface ChartSeries {
  dates: string[]; open: (number | null)[]; high: (number | null)[]; low: (number | null)[]; close: (number | null)[];
  volume: (number | null)[]; change: (number | null)[]; ma: Record<string, (number | null)[]>; structure: Record<string, (number | null)[]>;
}

const PERIODS: Record<ChartPeriod, string> = { day: "日线", week: "周线", month: "月线" };
const ADJUSTS: Record<ChartAdjust, string> = { qfq: "前复权", hfq: "后复权", none: "不复权" };
const MA_WINDOWS = [5, 10, 20, 60] as const;
const SPAN_DAYS: Record<ChartPeriod, number | null> = { day: 365 * 5 + 2, week: 365 * 10 + 3, month: null };
const FIRST_DAY = "1990-12-01";
/** 盘中多久算旧(和抽屉日 K 原来的一分钟一致) */
export const CHART_LIVE_MS = 60_000;
/** 复权因子只在除权日变:盘中 6 小时内的照用 */
const FACTOR_LIVE_MS = 6 * 3600_000;
/** 「先回旧」最多回多久以前算的(盖得住国庆、春节长假);再旧的现算 */
const STALE_KEEP_MS = 12 * 86_400_000;
/** 个股抽屉的日 K 给多少根 */
export const DAILY_BARS = 120;

/** 认得出的请求才走这里;认不出(港美股、北交所老代码、ETF、分钟线、不画图)= null,调用方照旧交给 kline 工具 */
export function chartRequestOf(input: unknown): ChartRequest | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const x = input as Record<string, unknown>;
  if (Object.keys(x).some((k) => !["symbol", "period", "adjust", "charts"].includes(k)) || x.charts !== true || typeof x.symbol !== "string") return null;
  const m = /^(\d{6})(?:\.(SH|SZ|BJ))?$/i.exec(x.symbol.trim());
  if (!m) return null;
  const six = m[1]!;
  const sym = symbolOf(six);
  if (!sym || (sym.startsWith("bj") && !six.startsWith("92"))) return null;
  const exchange = exchangeOf(sym);
  if (m[2] && m[2].toUpperCase() !== exchange) return null;
  const period = x.period ?? "day";
  if (period !== "day" && period !== "week" && period !== "month") return null;
  const adjust = x.adjust ?? "qfq";
  if (adjust !== "qfq" && adjust !== "hfq" && adjust !== "none") return null;
  return { six, exchange, period, adjust };
}

/** 带交易所前缀的代码(sh600519 / sz300308 / bj920819)→ 交易所 */
export function exchangeOf(sym: string): ChartRequest["exchange"] {
  return sym.startsWith("sh") ? "SH" : sym.startsWith("bj") ? "BJ" : "SZ";
}

// ---------------------------------------------------------------- Python 口径的小工具

/** Python 的 round(x, digits):按这个浮点数的精确十进制值取位,恰好落在正中间时取偶数 */
export function pyRound(x: number, digits: number): number {
  if (!Number.isFinite(x)) return x;
  const exact = Math.abs(x).toFixed(Math.min(100, digits + 60));
  const [int, frac = ""] = exact.split(".");
  const keep = frac.slice(0, digits), rest = frac.slice(digits);
  let n = BigInt(int + keep);
  if (/^50*$/.test(rest)) { if (n % 2n === 1n) n += 1n; }
  else if (rest[0]! >= "5") n += 1n;
  const v = Number(n) / 10 ** digits;
  return x < 0 ? -v : v;
}
const num4 = (v: unknown, digits = 4): number | null => (typeof v === "number" && Number.isFinite(v) ? pyRound(v, digits) : null);

/** 新浪复权因子 js 原文 → [{date, factor}](同 sina.py 的 parse_adjust_factor_js:取第一个 { 起的 JSON 对象) */
export function parseFactorJs(text: string): { date: string; factor: number }[] {
  const start = text.indexOf("{");
  if (start < 0) throw new Error(`新浪复权因子响应无 JSON：${text.slice(0, 120)}`);
  let depth = 0, inStr = false, esc = false, end = -1;
  for (let i = start; i < text.length; i++) {
    const c = text[i]!;
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === "\"") inStr = false; continue; }
    if (c === "\"") inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) { end = i; break; }
  }
  if (end < 0) throw new Error("新浪复权因子响应的 JSON 不完整");
  const data = (JSON.parse(text.slice(start, end + 1)) as { data?: { d?: unknown; f?: unknown }[] }).data ?? [];
  return data.map((it) => {
    const factor = Number(it.f);
    if (typeof it.d !== "string" || !Number.isFinite(factor)) throw new Error("新浪复权因子里有认不出的一行");
    return { date: it.d, factor };
  });
}

export interface RawBar { date: string; open: number; high: number; low: number; close: number; volume: number | null; code?: string; adjust?: string }

/** 同 sina.py 的 apply_adjust:qfq 价 ÷ 因子,hfq 价 × 因子,取 4 位;K 线早于最早的因子、因子是 0 都报错 */
export function applyAdjust(bars: RawBar[], factors: { date: string; factor: number }[], kind: "qfq" | "hfq"): RawBar[] {
  if (!factors.length) throw new Error("复权因子列表为空,无法复权");
  const fac = [...factors].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const out: RawBar[] = [];
  let i = 0, cur: number | null = null;
  for (const bar of [...bars].map((b) => ({ ...b, date: b.date.slice(0, 10) })).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
    while (i < fac.length && fac[i]!.date <= bar.date) { cur = fac[i]!.factor; i++; }
    if (cur === null) throw new Error(`K 线日期 ${bar.date} 早于因子序列最早日 ${fac[0]!.date},无法复权`);
    if (cur === 0) throw new Error(`复权因子为 0(${bar.date}),无法换算`);
    const f = cur;
    const adj = (v: number) => pyRound(kind === "qfq" ? v / f : v * f, 4);
    out.push({ ...bar, open: adj(bar.open), high: adj(bar.high), low: adj(bar.low), close: adj(bar.close) });
  }
  return out;
}

// ---------------------------------------------------------------- 序列和读数(同 kline.py 的 build / structure_series)

const isNum = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);
/** 滚动最大 / 最小:窗口里有一个缺数就是缺(pandas rolling 的默认 min_periods = 窗口长度) */
function rolling(xs: (number | null)[], n: number, fn: (w: number[]) => number): (number | null)[] {
  return xs.map((_, i) => {
    if (i + 1 < n) return null;
    const w = xs.slice(i + 1 - n, i + 1);
    return w.every(isNum) ? fn(w as number[]) : null;
  });
}

/*
 * 滚动均值、标准差照 pandas 的 roll_mean / roll_var 一步步算(带补偿的累加、Welford 在线方差、
 * 窗口里全是同一个数时直接取那个数)。不照它算的话,均值恰好落在第 5 位小数的正中间时(4 位价格的 5 日均线常有),
 * 浮点误差往哪边偏就决定 round 进还是舍,两边会差 0.0001。
 */
const nanOf = (xs: (number | null)[]) => xs.map((v) => (isNum(v) ? v : NaN));
export function rollMean(xs: (number | null)[], n: number): (number | null)[] {
  const v = nanOf(xs), out: (number | null)[] = [];
  let nobs = 0, sum = 0, negCt = 0, compAdd = 0, compRemove = 0, same = 0, prev = v[0] ?? NaN;
  const add = (x: number) => {
    if (Number.isNaN(x)) return;
    nobs++;
    const y = x - compAdd, t = sum + y;
    compAdd = t - sum - y; sum = t;
    if (x < 0 || Object.is(x, -0)) negCt++;
    if (x === prev) same++; else same = 1;
    prev = x;
  };
  const remove = (x: number) => {
    if (Number.isNaN(x)) return;
    nobs--;
    const y = -x - compRemove, t = sum + y;
    compRemove = t - sum - y; sum = t;
    if (x < 0 || Object.is(x, -0)) negCt--;
  };
  for (let i = 0; i < v.length; i++) {
    const s = Math.max(0, i + 1 - n);
    if (i === 0) add(v[0]!);
    else { if (s > 0) remove(v[s - 1]!); add(v[i]!); }
    let r: number | null = null;
    if (nobs >= n && nobs > 0) {
      r = sum / nobs;
      if (same >= nobs) r = prev;
      else if (negCt === 0 && r < 0) r = 0;
      else if (negCt === nobs && r > 0) r = 0;
    }
    out.push(r);
  }
  return out;
}
export function rollStd0(xs: (number | null)[], n: number): (number | null)[] {
  const v = nanOf(xs), out: (number | null)[] = [];
  let nobs = 0, mean = 0, ssq = 0, compAdd = 0, compRemove = 0, same = 0, prev = v[0] ?? NaN;
  const add = (x: number) => {
    if (Number.isNaN(x)) return;
    nobs++;
    if (x === prev) same++; else same = 1;
    prev = x;
    const prevMean = mean - compAdd, y = x - compAdd, t = y - mean;
    compAdd = t + mean - y;
    mean = nobs ? mean + t / nobs : 0;
    ssq += (x - prevMean) * (x - mean);
  };
  const remove = (x: number) => {
    if (Number.isNaN(x)) return;
    nobs--;
    if (nobs) {
      const prevMean = mean - compRemove, y = x - compRemove, t = y - mean;
      compRemove = t + mean - y;
      mean -= t / nobs;
      ssq -= (x - prevMean) * (x - mean);
    } else { mean = 0; ssq = 0; }
  };
  for (let i = 0; i < v.length; i++) {
    const s = Math.max(0, i + 1 - n);
    if (i === 0) add(v[0]!);
    else { if (s > 0) remove(v[s - 1]!); add(v[i]!); }
    let r: number | null = null;
    if (nobs >= n && nobs > 0) r = Math.sqrt(Math.max(0, nobs === 1 || same >= nobs ? 0 : ssq / nobs));
    out.push(r);
  }
  return out;
}

export function structureSeries(s: Pick<ChartSeries, "open" | "high" | "low" | "close" | "volume">): Record<string, (number | null)[]> {
  const n = s.close.length;
  const high20 = rolling(s.high, 20, (w) => Math.max(...w)), low20 = rolling(s.low, 20, (w) => Math.min(...w));
  const mean20 = rollMean(s.close, 20), std20 = rollStd0(s.close, 20);
  const prevVol = rollMean([null, ...s.volume.slice(0, -1)], 5);
  const at = (f: (i: number) => number | null) => Array.from({ length: n }, (_, i) => { const v = f(i); return v === null ? null : num4(v, 6); });
  const span = (i: number) => { const h = s.high[i], l = s.low[i]; return isNum(h) && isNum(l) && h > l ? h - l : null; };
  return {
    range20: at((i) => { const c = s.close[i], h = high20[i], l = low20[i]; return isNum(c) && isNum(h) && isNum(l) && h > l ? (c - l) / (h - l) : null; }),
    volume5: at((i) => { const v = s.volume[i], p = prevVol[i]; return isNum(v) && isNum(p) && p > 0 ? v / p : null; }),
    upper_wick: at((i) => { const o = s.open[i], c = s.close[i], h = s.high[i], sp = span(i); return isNum(o) && isNum(c) && isNum(h) && sp !== null ? (h - Math.max(o, c)) / sp : null; }),
    lower_wick: at((i) => { const o = s.open[i], c = s.close[i], l = s.low[i], sp = span(i); return isNum(o) && isNum(c) && isNum(l) && sp !== null ? (Math.min(o, c) - l) / sp : null; }),
    band_upper: at((i) => (isNum(mean20[i]) && isNum(std20[i]) ? mean20[i]! + 2 * std20[i]! : null)),
    band_middle: at((i) => mean20[i] ?? null),
    band_lower: at((i) => (isNum(mean20[i]) && isNum(std20[i]) ? mean20[i]! - 2 * std20[i]! : null)),
  };
}

export interface ChartInputs {
  req: ChartRequest;
  bars: RawBar[];
  /** 成交量乘多少换成股;null = 单位认不出,不画成交量 */
  volumeScale: number | null;
  adjusted: boolean;
  adjustLabel: string;
  notes: string[];
  fetchedAt: string | null;
  today: string;
}

/** 拼成和 kline 工具一模一样的回复(界面 parseKline 读的就是这个形状) */
export function buildChart(inp: ChartInputs): ChartReply {
  const rows = [...inp.bars].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  if (!rows.length) return { ok: false, error: "区间内一根 K 线都没有" };
  const scale = inp.volumeScale;
  const closeRaw = rows.map((r) => r.close);
  const series: ChartSeries = {
    dates: rows.map((r) => r.date),
    open: rows.map((r) => num4(r.open)), high: rows.map((r) => num4(r.high)), low: rows.map((r) => num4(r.low)), close: rows.map((r) => num4(r.close)),
    volume: rows.map((r) => (scale && isNum(r.volume) ? pyRound(r.volume * scale, 0) : null)),
    change: [null, ...closeRaw.slice(1).map((c, i) => (closeRaw[i]! > 0 ? num4(c / closeRaw[i]! - 1, 6) : null))],
    ma: Object.fromEntries(MA_WINDOWS.map((n) => [String(n), rollMean(closeRaw, n).map((v) => (v === null ? null : num4(v)))])),
    structure: {},
  };
  series.structure = structureSeries(series);
  let iHi = 0, iLo = 0;
  series.high.forEach((v, i) => { if ((v ?? -Infinity) > (series.high[iHi] ?? -Infinity)) iHi = i; });
  series.low.forEach((v, i) => { if ((v ?? Infinity) < (series.low[iLo] ?? Infinity)) iLo = i; });
  const notes = [...inp.notes];
  const last = series.dates.at(-1)!;
  if (last === inp.today) notes.push("最后一根是今天：在交易时段内取数时，它还没收盘");
  const pick = (k: "open" | "high" | "low" | "close" | "volume" | "change") => series[k].at(-1) ?? null;
  return {
    ok: true,
    result: {
      symbol: `${inp.req.six}.${inp.req.exchange}`, market: "a_share", market_label: "A 股",
      period: inp.req.period, period_label: PERIODS[inp.req.period],
      adjust: inp.adjusted ? inp.req.adjust : "none", adjust_label: inp.adjustLabel,
      source: `腾讯 K 线${inp.adjusted ? "、新浪复权因子" : ""}`, endpoint: "tx_kline", fetched_at: inp.fetchedAt,
      volume_unit: scale ? "股" : null,
      bars: rows.length, first: series.dates[0], last,
      latest: { open: pick("open"), high: pick("high"), low: pick("low"), close: pick("close"), volume: pick("volume"), change: pick("change") },
      ma_latest: Object.fromEntries(Object.entries(series.ma).map(([n, v]) => [n, v.at(-1) ?? null])),
      window_high: { value: series.high[iHi] ?? null, date: series.dates[iHi] }, window_low: { value: series.low[iLo] ?? null, date: series.dates[iLo] },
      notes,
      ui_only: { series },
    },
  };
}

// ---------------------------------------------------------------- 取数

export const chartDeps: { fetch: typeof fetchEndpoint } = { fetch: fetchEndpoint };

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
type Env = { status?: unknown; note?: unknown; degraded?: unknown; reason?: unknown; fetched_at?: unknown; evidence?: { field?: unknown; unit?: unknown; raw_ref?: unknown }[]; extra?: { raw_files?: unknown } };
const envOf = (r: FetchResult) => r.envelope as Env;
const failNote = (env: Env) => String(env.note || env.degraded || env.reason || "未说明原因").slice(0, 200);
const rawFiles = (env: Env): string[] => (Array.isArray(env.extra?.raw_files) ? env.extra!.raw_files.filter((x): x is string => typeof x === "string") : []);

class ChartError extends Error {}

function readFactorFile(ctx: ServiceContext, outDir: string, ref: string): string {
  if (!/^raw\/[\w.()+\-]+\.js$/.test(ref)) throw new Error("复权因子原文的文件名不对");
  return fs.readFileSync(safePath(ctx, outDir, ref), "utf8");
}

/** `keep` = 能不能留着给下一次用:今天那根还没拿到的不留,收盘后存下的会一直用到第二天 */
async function compute(ctx: ServiceContext, req: ChartRequest, fresh: boolean, signal: AbortSignal | undefined, now: Date, priority: FetchPriority | undefined): Promise<{ reply: ChartReply; keep: boolean }> {
  const lane = priority ? { priority } : {};
  const root = ctx.dataRoot;
  const today = clockOf(now).day;
  const span = SPAN_DAYS[req.period];
  const args = { period: req.period, adjust: "", start: span ? addDays(today, -span) : FIRST_DAY, end: today };
  const kline = async (mode: "fresh" | "prefer") => chartDeps.fetch(ctx, { endpoint: "tx_kline", symbol: req.six, args,
    consistency: mode === "fresh" ? { mode: "fresh" } : { mode: "prefer_cache", max_age_ms: settledMaxAge(now, CHART_LIVE_MS, root) }, signal, ...lane });
  const factor = req.adjust === "none" ? null : chartDeps.fetch(ctx, { endpoint: "sina_adjust_factor", symbol: req.six, args: { kind: req.adjust },
    consistency: { mode: "prefer_cache", max_age_ms: settledMaxAge(now, FACTOR_LIVE_MS, root) }, signal, ...lane }).catch((e: unknown) => {
    if (signal?.aborted) throw e;
    return null;
  });
  let k: FetchResult;
  try { k = await kline(fresh ? "fresh" : "prefer"); }
  catch (e) { if (signal?.aborted) throw e; throw new ChartError(`腾讯 K 线 没有取到数据：${e instanceof Error ? e.message.slice(0, 160) : String(e)}`); }
  let env = envOf(k);
  if (env.status === "failed") throw new ChartError(`腾讯 K 线 没有取到数据：${failNote(env)}`);
  const readRows = (r: FetchResult) => {
    const ref = rawFiles(envOf(r)).filter((x) => /(^|\/)extracted_/.test(x)).at(-1);
    const doc = ref ? (readRawDoc(ctx, r.out_dir, ref) as { rows?: unknown } | null) : null;
    return Array.isArray(doc?.rows) ? (doc!.rows as Record<string, unknown>[]) : null;
  };
  let rows = readRows(k);
  // 快照还在、取数器落的原文已经被清掉:重取一次
  if (!rows && k.cached) { k = await kline("fresh"); env = envOf(k); if (env.status === "failed") throw new ChartError(`腾讯 K 线 没有取到数据：${failNote(env)}`); rows = readRows(k); }
  if (!rows) throw new ChartError("腾讯 K 线信封里没有抽取后的序列文件");
  const want = `${req.exchange.toLowerCase()}${req.six}`;
  const codes = new Set(rows.map((r) => String(r.code ?? "")));
  if (codes.size !== 1 || !codes.has(want)) throw new ChartError(`要的是 ${want}，取回来的是 ${[...codes].sort().join(", ") || "空"} —— 不是同一只，已中止`);
  if (rows.some((r) => String(r.adjust ?? "") !== "none")) throw new ChartError("腾讯 K 线返回的不是不复权价，无法再按复权因子换算");
  const bars: RawBar[] = rows.map((r) => ({ date: String(r.date ?? ""), open: Number(r.open), high: Number(r.high), low: Number(r.low), close: Number(r.close),
    volume: typeof r.volume === "number" && Number.isFinite(r.volume) ? r.volume : null }));
  const keep = !lacksToday(env);
  const notes: string[] = keep ? [] : ["今天这根日 K 还没出，先画到上一个交易日"];
  const units = new Set((env.evidence ?? []).filter((e) => e.field === "kline_volume").map((e) => e.unit));
  const unit = units.size === 1 ? [...units][0] : undefined;
  const volumeScale = unit === "股" ? 1 : unit === "手" ? 100 : null;
  if (volumeScale === null) notes.push(`成交量单位没法确认（信封写的是 ${typeof unit === "string" && unit ? unit : "空"}），这次不画成交量`);

  let adjusted = false, adjustLabel = ADJUSTS[req.adjust], out = bars;
  if (factor) {
    const f = await factor;
    let factors: { date: string; factor: number }[] = [];
    if (f && envOf(f).status !== "failed") {
      const ref = rawFiles(envOf(f))[0];
      if (ref) {
        try { factors = parseFactorJs(readFactorFile(ctx, f.out_dir, ref)); }
        catch (e) { throw new ChartError(`复权因子读不了：${e instanceof Error ? e.message : String(e)}`); }
      }
    }
    // 只接个股(chartRequestOf 已经挡掉 ETF / 指数),个股没有因子就换算不了
    if (!factors.length) throw new ChartError("复权因子没有取到，换算不了。可以先切到「不复权」看");
    try { out = applyAdjust(bars, factors, req.adjust as "qfq" | "hfq"); }
    catch (e) { throw new ChartError(`按复权因子换算失败：${e instanceof Error ? e.message : String(e)}。可以先切到「不复权」看`); }
    adjusted = true;
    adjustLabel += "（等比，按新浪复权因子）";
    if (req.period !== "day") notes.push("周线 / 月线里含除权日的那一根，整根按该周期最后一天的因子换算，开盘价会有小偏差");
  }
  return { reply: buildChart({ req, bars: out, volumeScale, adjusted, adjustLabel, notes, fetchedAt: typeof env.fetched_at === "string" ? env.fetched_at : null, today }), keep };
}

const pos = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
/** 整段 K 线的最后 n 根 → DailyBar(开高低收缺一样的整根丢掉) */
export function barsFromSeries(s: ChartSeries, n = DAILY_BARS): DailyBar[] {
  const out: DailyBar[] = [];
  for (let i = Math.max(0, s.dates.length - n); i < s.dates.length; i++) {
    const [open, high, low, close] = [pos(s.open[i]), pos(s.high[i]), pos(s.low[i]), pos(s.close[i])];
    if (open === null || high === null || low === null || close === null) continue;
    const v = s.volume[i];
    out.push({ date: s.dates[i]!.slice(0, 10), open, high, low, close, volume: typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null });
  }
  return out;
}

export const chartKey = (req: ChartRequest) => `${req.six}-${req.period}-${req.adjust}`;
const flights = new Map<string, Promise<ChartReply>>();

/**
 * 取一份整段 K 线:缓存区里有够新的(盘中一分钟内;盘后是收盘之后算的)就直接给,否则取数、算好、写回缓存区。
 * `fresh` = 页面点了「重新取」,跳过缓存。`priority: "interactive"` = 用户当场点开、正等着看(进程池里排最前,见 fetch_priority.ts)。
 * `staleOk` = 手上有以前算好的(哪天的都行,每根都带着日子)就先给它、标 stale,后台算新的(个股抽屉、完整个股页);
 *   给 AI 的资料和后台备数不带它,要的就是此刻的。刚补过一次没成的不标 stale,在 notes 里写明这份是什么时候取的。
 * 取不到、算不成回 `{ok:false, error}`(和 kline 工具一样当结论给界面)。
 */
export async function chartOf(ctx: ServiceContext, req: ChartRequest, opts: { fresh?: boolean; signal?: AbortSignal; now?: Date; priority?: FetchPriority; staleOk?: boolean } = {}): Promise<ChartReply & { cached?: boolean; stale?: boolean }> {
  const now = opts.now ?? new Date();
  const key = chartKey(req);
  if (!opts.fresh) {
    const hit = readStockCache<ChartReply>(ctx, "kline", key);
    if (hit?.value.ok) {
      const how = serveKept(ctx, req, hit.at, now, opts);
      if (how === "stale") return { ...hit.value, cached: true, stale: true };
      if (how === "fresh") return { ...hit.value, cached: true };
      if (how) return { ok: true, result: { ...hit.value.result, notes: [...(hit.value.result.notes as string[] ?? []), how.note] }, cached: true };
    }
  }
  const flying = flightOf(ctx, req, !!opts.fresh, now, opts.priority);
  // 一个页面取消了不掐掉别人在等的那次:这里只是不再等它
  const signal = opts.signal;
  if (!signal) return flying;
  if (signal.aborted) throw new ServiceError("cancelled", "已取消");
  return await new Promise<ChartReply>((resolve, reject) => {
    const onAbort = () => reject(new ServiceError("cancelled", "已取消"));
    signal.addEventListener("abort", onAbort, { once: true });
    flying.then((v) => { signal.removeEventListener("abort", onAbort); resolve(v); }, (e) => { signal.removeEventListener("abort", onAbort); reject(e); });
  });
}

/** 手上那份能不能直接给:够新 / 先给着、后台在补(stale)/ 先给着、刚补过没成(note 写明是什么时候的);null = 得现算 */
function serveKept(ctx: ServiceContext, req: ChartRequest, at: number, now: Date, opts: { priority?: FetchPriority; staleOk?: boolean }): "fresh" | "stale" | { note: string } | null {
  const root = ctx.dataRoot;
  if (freshEnough(at, now, CHART_LIVE_MS, root)) return "fresh";
  const age = now.getTime() - at;
  if (!opts.staleOk || age < 0 || age > STALE_KEEP_MS) return null;
  if (refreshInBackground(`kline|${root}|${chartKey(req)}`, () => flightOf(ctx, req, false, new Date(), opts.priority))) return "stale";
  const { day, hm } = clockOf(new Date(at));
  return { note: `K 线暂时没更新上，这份是 ${day} ${hm} 取到的` };
}

/** 抽屉日 K 存的那一小份 */
export interface DailyKept { bars: DailyBar[]; fetched_at: string | null }
export type DailyReply = { ok: true; stale?: boolean; note?: string } & DailyKept | { ok: false; error: string };
const keptOf = (r: ChartReply & { ok: true }): DailyKept => ({
  bars: barsFromSeries(r.result.ui_only.series), fetched_at: typeof r.result.fetched_at === "string" ? r.result.fetched_at : null,
});

/**
 * 最后 120 根日 K(前复权)。和整段 K 线是同一次算出来的,另存了一小份(kind `daily`,解析结果按文件记在内存里),
 * 所以命中时不用为了 120 根去读、去解析一份上百 KB 的整段。新旧怎么给和 chartOf 一样。
 */
export async function dailyOf(ctx: ServiceContext, who: Pick<ChartRequest, "six" | "exchange">, opts: { signal?: AbortSignal; now?: Date; priority?: FetchPriority; staleOk?: boolean } = {}): Promise<DailyReply> {
  const req: ChartRequest = { six: who.six, exchange: who.exchange, period: "day", adjust: "qfq" };
  const now = opts.now ?? new Date();
  const hit = readStockCache<DailyKept>(ctx, "daily", chartKey(req));
  if (hit && Array.isArray(hit.value.bars) && hit.value.bars.length) {
    const how = serveKept(ctx, req, hit.at, now, opts);
    if (how) return { ok: true, ...hit.value, ...(how === "stale" ? { stale: true } : how === "fresh" ? {} : { note: how.note }) };
  }
  const r = await chartOf(ctx, req, { ...opts, now });
  return r.ok ? { ok: true, ...keptOf(r), ...(r.stale ? { stale: true } : {}) } : r;
}

/** 同一份整段 K 线同时只算一次:正在算就跟着等那一次,否则起一次(算好写回缓存区) */
function flightOf(ctx: ServiceContext, req: ChartRequest, fresh: boolean, now: Date, priority: FetchPriority | undefined): Promise<ChartReply> {
  const key = chartKey(req);
  const opts = { fresh, priority };
  const flightKey = `${ctx.dataRoot}|${key}|${fresh ? 1 : 0}`;
  let flying = flights.get(flightKey);
  if (!flying) {
    flying = (async () => {
      try {
        const { reply, keep } = await compute(ctx, req, !!opts.fresh, undefined, now, opts.priority);
        if (reply.ok && keep) {
          try {
            writeStockCache(ctx, "kline", key, reply, now.getTime());
            if (req.period === "day" && req.adjust === "qfq") writeStockCache(ctx, "daily", key, keptOf(reply), now.getTime());
          } catch { /* 缓存区写不了也照样给这次的结果 */ }
        }
        return reply;
      } catch (e) {
        if (e instanceof ChartError) return { ok: false as const, error: e.message };
        if (e instanceof ServiceError && e.code === "cancelled") throw e;
        return { ok: false as const, error: e instanceof Error ? e.message.slice(0, 200) : String(e) };
      }
    })();
    flights.set(flightKey, flying);
    void flying.finally(() => { if (flights.get(flightKey) === flying) flights.delete(flightKey); }).catch(() => undefined);
  }
  return flying;
}
