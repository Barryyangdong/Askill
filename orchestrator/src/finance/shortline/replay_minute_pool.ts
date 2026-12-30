/**
 * 盯盘 · 回填帧用分钟池补读数。
 *
 * 收盘后回填的帧（rebuilt）原本只有精简读数：昨日梯队逐只的报价、题材涨停每栏的票、昨日风向标都没有，实时连板天梯、昨日梯队、竞价最强、
 * 题材涨停、昨日风向标在回填帧里画不出来。这些票都在交易模式那条线的**分钟池**里：
 * `<数据根>/tactics/side/minute/<年>/<日期>.json.gz`（通达信历史逐笔合成的 1 分钟线，含 09:25 竞价那一笔；
 * 分钟池 = 当日或前两个交易日触及过涨停的沪深股票；格式见 backtest/tactics/CONTRACT.md 第 12 节和 backtest/tactics/sources/minute.py）。
 * 这里只读那份数据文件，不改它，也不调回测的代码。
 *
 * 取帧时（不改已落盘的帧）补四块：
 * - `cohort`：上一交易日的涨停股（那天定稿的连板天梯）在这一分钟的价格、涨幅、在不在涨停价；
 * - `board.themes`：今天涨停池里首封时间不晚于这一分钟的票按涨停原因分栏，带这一分钟的涨幅；
 * - `dragon`：龙头模式里各主线龙头此刻的涨幅；
 * - `board.vane`：昨日涨停家数最多的几个题材和挑出来的票，带这一分钟的涨幅；昨日涨幅、近 3 日按分钟池里各天的收盘价算。
 * 价格 = 不晚于这一分钟的最后一根 1 分钟线的收盘价（09:25 用竞价价）。涨幅的基准（昨收）和涨跌停价取那天的面板日文件
 * `<数据根>/tactics/panel/<年>/<日期>.json.gz` 的 pc / up / dn 列（全市场每只都有）；面板没有那一天时退到上一交易日分钟池里的收盘价、
 * 涨跌停价按板块幅度推算；两样都没有的票不给涨幅（不拿别的价冒充）。昨日涨幅、近 3 日用面板日文件（或分钟池）里各天的收盘价。
 * 全市场涨跌分布、综合排名要全市场逐分钟数据，分钟池覆盖不了，照旧写明没有。
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import { fetchEndpoint, type ServiceContext } from "../../service.ts";
import type { Bar } from "../abnormal.ts";
import { roundTo } from "./history.ts";
import { limitRate } from "./theme_calc.ts";
import type { WQuote } from "./watch.ts";
import { settledLadderFor, settledLinesFor, themeLists, vanePicks, vaneThemes, type BoardFetch, type BoardLine, type LadderDay, type ThemeLimitsData, type VaneData } from "./watch_board.ts";
import type { ReplayCohortRow, ReplayFrame } from "./watch_replay.ts";
import { ByteLru, Inflight, readTextAsync } from "./byte_lru.ts";

export interface PoolBars { auc?: [number, number] | null; t: number[]; c: number[] }
export interface MinutePool { date: string; codes: Record<string, PoolBars>; facts?: Record<string, { first_seal?: number; sealed_close?: boolean }>; bad?: Record<string, string> }

const EPS = 1e-6;
const minuteDir = (dataRoot: string) => path.join(dataRoot, "tactics", "side", "minute");
export const minutePoolFile = (dataRoot: string, day: string) => path.join(minuteDir(dataRoot), day.slice(0, 4), `${day}.json.gz`);
export const panelDayFile = (dataRoot: string, day: string) => path.join(dataRoot, "tactics", "panel", day.slice(0, 4), `${day}.json.gz`);

/**
 * 解开的分钟池、面板日文件按「解压后文本长度 × 3」估算占用，总共封顶 48 MB、最多 10 份，超了丢最久没用的（原来只按 10 份封顶，
 * 全市场的面板日文件几份就能占掉上百 MB）。取帧走异步读：解压在线程池里做，不卡 API 进程。
 */
const HEAP_PER_CHAR = 3;
const cache = new ByteLru<unknown>(48 * 1024 * 1024, 10);
const loading = new Inflight<unknown>();
function readGz<T>(file: string, ok: (x: unknown) => T | null): T | null {
  let mtime: number;
  try { mtime = fs.statSync(file).mtimeMs; } catch { return null; }
  const hit = cache.get(file, mtime);
  if (hit !== undefined) return hit as T;
  try {
    const text = zlib.gunzipSync(fs.readFileSync(file)).toString("utf8");
    const data = ok(JSON.parse(text));
    if (data === null) return null;
    cache.set(file, mtime, data, text.length * HEAP_PER_CHAR);
    return data;
  } catch { return null; }
}
async function readGzAsync<T>(file: string, ok: (x: unknown) => T | null): Promise<T | null> {
  let mtime: number;
  try { mtime = (await fs.promises.stat(file)).mtimeMs; } catch { return null; }
  const hit = cache.get(file, mtime);
  if (hit !== undefined) return hit as T;
  return loading.run(`${file}\u0000${mtime}`, async () => {
    try {
      const text = await readTextAsync(file);
      const data = ok(JSON.parse(text));
      if (data === null) return null;
      cache.set(file, mtime, data, text.length * HEAP_PER_CHAR);
      return data;
    } catch { return null; }
  }) as Promise<T | null>;
}
const asPool = (x: unknown) => (x && typeof (x as MinutePool).codes === "object" ? x as MinutePool : null);
/** 读某天的分钟池（没有这个文件、读坏了都是 null）；按修改时间缓存最近几天 */
export function readMinutePool(dataRoot: string, day: string): MinutePool | null {
  return readGz(minutePoolFile(dataRoot, day), asPool);
}
export function readMinutePoolAsync(dataRoot: string, day: string): Promise<MinutePool | null> {
  return readGzAsync(minutePoolFile(dataRoot, day), asPool);
}
/** 面板日文件里每只票的昨收、涨停价、跌停价、收盘价（列名见 backtest/tactics/CONTRACT.md 第 4 节：pc / up / dn / c） */
export interface DayRef { pc: number | null; up: number | null; dn: number | null; c: number | null }
export function readPanelDay(dataRoot: string, day: string): Map<string, DayRef> | null {
  return readGz(panelDayFile(dataRoot, day), asPanel);
}
export function readPanelDayAsync(dataRoot: string, day: string): Promise<Map<string, DayRef> | null> {
  return readGzAsync(panelDayFile(dataRoot, day), asPanel);
}
function asPanel(x: unknown): Map<string, DayRef> | null {
  const d = x as { cols?: string[]; rows?: unknown[][] };
  if (!Array.isArray(d?.cols) || !Array.isArray(d.rows)) return null;
  const at = (k: string) => d.cols!.indexOf(k);
  const [ci, pi, ui, di, cl] = [at("code"), at("pc"), at("up"), at("dn"), at("c")];
  if (ci < 0 || pi < 0) return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
  return new Map(d.rows.map((r) => [String(r[ci]), { pc: num(r[pi]), up: ui < 0 ? null : num(r[ui]), dn: di < 0 ? null : num(r[di]), c: cl < 0 ? null : num(r[cl]) }]));
}
/** 分钟池或面板日文件里比 day 早的那几个交易日（新的在后） */
export function poolDaysBefore(dataRoot: string, day: string, n: number): string[] {
  const out = new Set<string>();
  for (const base of [minuteDir(dataRoot), path.join(dataRoot, "tactics", "panel")]) for (const y of [String(Number(day.slice(0, 4)) - 1), day.slice(0, 4)]) {
    try { for (const f of fs.readdirSync(path.join(base, y))) if (/^\d{4}-\d{2}-\d{2}\.json\.gz$/.test(f) && f.slice(0, 10) < day) out.add(f.slice(0, 10)); } catch { /* 没有这一年 */ }
  }
  return [...out].sort().slice(-n);
}

const hhmm = (hm: string) => Number(hm.slice(0, 2)) * 100 + Number(hm.slice(3, 5));
/** 不晚于 hm 的最后一根 1 分钟线的收盘价；hm 早于 09:30 用竞价价；这一刻之前一笔都没有是 null */
export function priceAt(bars: PoolBars | undefined, hm: string): number | null {
  if (!bars) return null;
  const at = hhmm(hm);
  const auc = bars.auc && bars.auc[0] > 0 ? bars.auc[0] : null;
  if (at < 930) return auc;
  let px: number | null = auc;
  for (let i = 0; i < bars.t.length; i++) { if (bars.t[i]! > at) break; px = bars.c[i] ?? px; }
  return px;
}
export const closeOf = (bars: PoolBars | undefined): number | null => (bars && bars.c.length ? bars.c[bars.c.length - 1]! : null);
const round2 = (v: number) => Math.round(v * 100 + 1e-9) / 100;

export interface PoolQuote { price: number | null; pct: number | null; limit: "up" | "down" | null }
/** 一只票在 hm 这一分钟的价格、涨幅、在不在涨跌停价（基准 = 面板日文件的昨收，没有时用上一交易日分钟池的收盘价） */
export function poolQuote(pool: MinutePool, prev: MinutePool | null, code: string, name: string, hm: string, ref: ReadonlyMap<string, DayRef> | null = null): PoolQuote {
  const price = priceAt(pool.codes[code], hm);
  const r = ref?.get(code);
  const base = r?.pc ?? closeOf(prev?.codes[code]);
  if (price === null || base === null || !(base > 0)) return { price, pct: null, limit: null };
  const rate = limitRate(code, name);
  const up = r?.up ?? round2(base * (1 + rate)), down = r?.dn ?? round2(base * (1 - rate));
  return { price, pct: roundTo((price / base - 1) * 100, 2), limit: price >= up - EPS ? "up" : price <= down + EPS ? "down" : null };
}

/** 首封时间写成 HHMM 数字：分钟池的 facts 优先（逐笔判的），没有就用涨停池给的 */
const sealHm = (pool: MinutePool, code: string, ladderSeal: string | null): number | null => {
  const f = pool.facts?.[code]?.first_seal;
  if (typeof f === "number") return f;
  const d = (ladderSeal ?? "").replace(/\D/g, "");
  return d.length >= 4 ? Number(d.slice(0, 4)) : null;
};

export const POOL_APPROX = "昨日梯队、题材涨停、昨日风向标、龙头的逐只报价取自分钟池（通达信逐笔合成的 1 分钟线），涨停按成交价是否到涨停价判，不看封单";

/** 回填帧补上分钟池能覆盖的三块（见文件头）。分钟池或天梯缺了就照原样返回，approx 里写明为什么 */
export interface CloseDay { date: string; close: (code: string) => number | null }
/** 那天的天梯，和并好的题材线 */
export type LadderLines = LadderDay & { lines: readonly BoardLine[] };
export function poolEnrich(frame: ReplayFrame, date: string, pool: MinutePool | null, prevPool: MinutePool | null, today: LadderLines | null, prev: LadderLines | null, history: CloseDay[], ref: ReadonlyMap<string, DayRef> | null = null): ReplayFrame {
  const hm = frame.t;
  const approx = [...(frame.approx ?? [])];
  if (!pool) return { ...frame, approx: [...approx, `分钟池里没有 ${date} 的分钟线，昨日梯队、题材涨停、昨日风向标、龙头逐只的报价补不上`] };
  approx.push(POOL_APPROX);
  if (!prevPool && !ref) approx.push("面板和分钟池里都没有上一交易日的收盘价，逐只的涨幅不给");
  const quote = (code: string, name: string) => poolQuote(pool, prevPool, code, name, hm, ref);
  const out: ReplayFrame = { ...frame, approx };

  // 龙头模式·实时：回填时龙头的此刻涨幅没有，龙头都在分钟池里，补上
  if (frame.dragon) out.dragon = frame.dragon.map((d) => ({ ...d, leaders: d.leaders.map((l) => (l.pct !== null ? l : { ...l, pct: quote(l.code, l.name).pct })) }));

  if (prev && !frame.cohort) {
    const rows: ReplayCohortRow[] = prev.levels.flatMap((lv) => lv.stocks.map((s) => {
      const q = quote(s.code, s.name);
      return { code: s.code, name: s.name, boards: s.boards, label: s.label, sector: s.tags[0] ?? "", price: q.price, pct: q.pct, at_limit: q.price === null ? null : q.limit === "up", limit: q.price === null ? null : q.limit };
    }));
    out.cohort = { sample_date: prev.date, rows };
  } else if (!prev) approx.push("上一交易日的连板天梯没取到，昨日梯队补不上");

  if (!frame.board) {
    let themes: ThemeLimitsData | null = null;
    if (today) {
      const at = hhmm(hm);
      const levels = today.levels.map((lv) => ({ ...lv, fell: [], stocks: lv.stocks.filter((s) => { const t = sealHm(pool, s.code, s.first_seal); return t !== null && t <= at; }) })).filter((lv) => lv.stocks.length);
      const pct = new Map<string, number>();
      for (const lv of levels) for (const s of lv.stocks) { const q = quote(s.code, s.name); if (q.pct !== null) pct.set(s.code, q.pct); }
      const total = levels.reduce((n, lv) => n + lv.stocks.length, 0);
      themes = { date, prev_date: today.prev_date, settled: false, total_limit_up: total, reason_covered: total, reason_note: "按收盘后定稿的涨停池里首封时间不晚于这一分钟的票分栏；盘中炸板、收盘没封住的票不在内", ...themeLists(levels, today.lines, null, pct), priced: pct.size };
    } else approx.push(`${date} 的连板天梯没取到，题材涨停每栏的票补不上`);
    let vane: VaneData | null = null;
    if (prev) {
      const picks = vanePicks(prev.levels, prev.lines);
      const ymd = date.replaceAll("-", "");
      const quotes = new Map<string, WQuote>();
      const bars = new Map<string, Bar[]>();
      for (const p of picks) for (const m of p.members) {
        if (quotes.has(m.code)) continue;
        const q = quote(m.code, m.name);
        quotes.set(m.code, { name: m.name, price: q.price, pct: q.pct, amount_yuan: null, limit_up: null, limit_down: null, quote_time: `${ymd}${hm.replace(":", "")}00` });
        bars.set(m.code, history.flatMap((h) => { const c = h.close(m.code); return c === null ? [] : [{ date: h.date, close: c }]; }));
      }
      vane = { sample_date: prev.date, quote_date: date, themes: vaneThemes(picks, quotes, bars, prev.date, date),
        notes: ["回填帧：此刻价格取自分钟池；昨日涨幅、近 3 日按面板日文件（没有时用分钟池）里各天的收盘价算，缺一天的票这两项不给"] };
    }
    if (themes || vane) out.board = { breadth: null, themes, ranks: null, vane };
  }
  return out;
}

const done = new Map<string, ReplayFrame>();
/** 看一帧回放,最多为「那两天的连板天梯」等这么久 */
export const LADDER_WAIT_MS = 1_500;
const LADDER_LATE = "昨日梯队、题材涨停、昨日风向标还在取，过几秒换到别的时刻就有";
/** 取帧时给回填帧补分钟池读数（同一天同一分钟算过就用缓存）。只对 rebuilt 且还没有 cohort 的帧做 */
export async function enrichRebuilt(ctx: ServiceContext, frame: ReplayFrame, date: string, fetch: BoardFetch = fetchEndpoint, waitMs = LADDER_WAIT_MS): Promise<ReplayFrame> {
  if (!frame.rebuilt || frame.cohort) return frame;
  const key = `${ctx.dataRoot}|${date}|${frame.t}|${frame.at}`;
  const hit = done.get(key);
  if (hit) return hit;
  const root = ctx.dataRoot;
  const pool = await readMinutePoolAsync(root, date);
  // 两天的天梯和题材线合起来最多等 waitMs:手上有的当场就回;要现取的在后台接着取(settledLadder 自己跑完、存下),这一帧先不带
  let late = false, timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), waitMs); });
  const lad = async (d: string | null): Promise<LadderLines | null> => {
    if (!d) return null;
    const got = settledLadderFor(ctx, d, fetch).then(async (day) => (typeof day === "string" ? null : { ...day, lines: await settledLinesFor(ctx, day, fetch) }));
    try {
      const r = await Promise.race([got, deadline]);
      if (r === "late") { late = true; got.catch(() => {}); }
      return r === "late" ? null : r;
    } catch { return null; }
  };
  const today = pool ? await lad(date) : null;
  const before = poolDaysBefore(ctx.dataRoot, date, 3);
  const prevDay = today?.prev_date ?? before[before.length - 1] ?? null;
  const prev = pool ? await lad(prevDay) : null;
  clearTimeout(timer);
  const prevPool = prevDay ? await readMinutePoolAsync(root, prevDay) : null;
  // 一天一天地读(不并发解压几个大文件)
  const history: CloseDay[] = [];
  for (const d of before) {
    const panel = await readPanelDayAsync(root, d), p = await readMinutePoolAsync(root, d);
    if (panel || p) history.push({ date: d, close: (code: string) => panel?.get(code)?.c ?? closeOf(p?.codes[code]) });
  }
  const out = poolEnrich(frame, date, pool, prevPool, today, prev, history, await readPanelDayAsync(root, date));
  // 天梯没取到（多半是网络一时不通）时不缓存，下次再试
  if (!pool || (today && prev)) { done.set(key, out); if (done.size > 400) done.delete(done.keys().next().value!); }
  return late ? { ...out, approx: [...(out.approx ?? []), LADDER_LATE] } : out;
}
/** 测试用 */
export function resetPoolCache(): void { cache.clear(); loading.clear(); done.clear(); }
