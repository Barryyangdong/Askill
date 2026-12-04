/**
 * 题材日 K 的本机算法：用回测面板（`<数据根>/tactics/panel/<年>/<日>.json.gz`）里每只票当天的昨收、开高低收和流通股本，
 * 按成分股**昨收流通市值**加权，算出题材当天的开、高、低、收相对昨收的涨跌幅，再从 1000 点起逐日连乘成一条指数。
 *
 * - 成分股用今天这份题材名单（历史上的名单没有逐日留存），和腾讯 / 东财的板块指数（它们按自己的成分和算法编）不是一条线。
 * - 「高」「低」是成分股各自最高价、最低价相对昨收的加权平均，不是指数盘中真实到过的点位（成分股不会同一刻到最高），是近似；返回里写明。
 * - 停牌、没有昨收或流通股本的票不进当天的加权；一天里能算的成分股不到一半，那天不出 K 线（断开，不补）。
 * - 今天这一根：面板还没有今天时，用全市场扫描的报价（开、高、低、现价、昨收、流通市值）按同一个办法算，标「今天按此刻报价」。
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import type { MarketQuote } from "./market_scan.ts";

export interface ThemeBar { date: string; open: number; close: number; high: number; low: number; volume: number | null }
export interface OwnKline { bars: ThemeBar[]; source: string; covered_min: number; today_live: boolean }

export const OWN_KLINE_SOURCE = "成分股昨收流通市值加权（本机按回测面板逐日回算，从 1000 点起连乘；高低点是成分股高低点的加权，近似）";
const BASE = 1000;
const MIN_SHARE = 0.5;

type DayCols = { idx: Map<string, number>; rows: unknown[][]; ci: Record<string, number> };
const panelDir = (dataRoot: string) => path.join(dataRoot, "tactics", "panel");

export function panelDates(dataRoot: string): string[] {
  const out: string[] = [];
  let years: string[] = [];
  try { years = fs.readdirSync(panelDir(dataRoot)); } catch { return []; }
  for (const y of years) {
    if (!/^\d{4}$/.test(y)) continue;
    let files: string[] = [];
    try { files = fs.readdirSync(path.join(panelDir(dataRoot), y)); } catch { continue; }
    for (const f of files) { const m = /^(\d{4}-\d{2}-\d{2})\.json\.gz$/.exec(f); if (m) out.push(m[1]!); }
  }
  return out.sort();
}

function readDay(dataRoot: string, date: string): DayCols | null {
  try {
    const j = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(panelDir(dataRoot), date.slice(0, 4), `${date}.json.gz`))).toString("utf8")) as { date?: string; cols?: string[]; rows?: unknown[][] };
    if (j.date !== date || !Array.isArray(j.cols) || !Array.isArray(j.rows)) return null;
    const ci: Record<string, number> = {};
    for (const k of ["code", "mkt", "pc", "o", "h", "l", "c", "fs", "halt", "amt"]) ci[k] = j.cols.indexOf(k);
    if (["code", "mkt", "pc", "o", "h", "l", "c", "fs"].some((k) => ci[k]! < 0)) return null;
    const idx = new Map<string, number>();
    j.rows.forEach((r, i) => idx.set(`${String(r[ci.mkt!])}${String(r[ci.code!])}`, i));
    return { idx, rows: j.rows, ci };
  } catch { return null; }
}

const pos = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

/** 一天的加权涨跌：[开, 高, 低, 收] 相对昨收的比例、成交额合计、能算的只数 */
export function weightedDay(items: { pc: number | null; o: number | null; h: number | null; l: number | null; c: number | null; w: number | null; amount: number | null }[]):
  { r: [number, number, number, number]; amount: number | null; n: number } | null {
  let W = 0, ro = 0, rh = 0, rl = 0, rc = 0, n = 0, amt = 0, amtN = 0;
  for (const x of items) {
    if (x.pc === null || x.o === null || x.h === null || x.l === null || x.c === null || x.w === null) continue;
    W += x.w; ro += x.w * (x.o / x.pc - 1); rh += x.w * (x.h / x.pc - 1); rl += x.w * (x.l / x.pc - 1); rc += x.w * (x.c / x.pc - 1); n++;
    if (x.amount !== null) { amt += x.amount; amtN++; }
  }
  if (!n || W <= 0) return null;
  return { r: [ro / W, rh / W, rl / W, rc / W], amount: amtN ? amt : null, n };
}

const cache = new Map<string, OwnKline | null>();
/**
 * 题材最近 n 个交易日的本机日 K（升序）。before = 今天（不含）；today 给了且面板里没有今天时，用此刻的报价补今天这一根。
 * 一根都算不出来（没有回测面板）返回 null。
 */
export function ownThemeKline(dataRoot: string, members: readonly string[], before: string, n: number, today: { date: string; quotes: ReadonlyMap<string, MarketQuote> } | null): OwnKline | null {
  const dates = panelDates(dataRoot).filter((d) => d < before).slice(-n);
  const key = `${dataRoot}|${dates[0] ?? ""}|${dates.at(-1) ?? ""}|${dates.length}|${members.join(",")}`;
  let base = cache.get(key);
  if (base === undefined) {
    const bars: ThemeBar[] = [];
    let level = BASE, minShare = 1;
    for (const d of dates) {
      const day = readDay(dataRoot, d);
      if (!day) continue;
      const items = members.flatMap((sym) => {
        const i = day.idx.get(sym);
        if (i === undefined) return [];
        const r = day.rows[i]!, ci = day.ci;
        if (ci.halt! >= 0 && r[ci.halt!] === true) return [];
        const pc = pos(r[ci.pc!]), fsh = pos(r[ci.fs!]);
        return [{ pc, o: pos(r[ci.o!]), h: pos(r[ci.h!]), l: pos(r[ci.l!]), c: pos(r[ci.c!]), w: pc !== null && fsh !== null ? pc * fsh : null, amount: ci.amt! >= 0 ? pos(r[ci.amt!]) : null }];
      });
      const w = weightedDay(items);
      if (!w || w.n < members.length * MIN_SHARE) { if (bars.length) level = bars[bars.length - 1]!.close; continue; }
      minShare = Math.min(minShare, w.n / members.length);
      const [ro, rh, rl, rc] = w.r;
      const bar = { date: d, open: round(level * (1 + ro)), high: round(level * (1 + rh)), low: round(level * (1 + rl)), close: round(level * (1 + rc)), volume: null };
      bars.push(bar);
      level = bar.close;
    }
    base = bars.length ? { bars, source: OWN_KLINE_SOURCE, covered_min: Math.round(minShare * 100) / 100, today_live: false } : null;
    cache.set(key, base);
    if (cache.size > 60) cache.delete(cache.keys().next().value!);
  }
  if (!base) return null;
  if (!today || today.date <= (base.bars.at(-1)?.date ?? "")) return base;
  const items = members.flatMap((sym) => {
    const q = today.quotes.get(sym);
    if (!q || !q.quote_time.startsWith(today.date.replaceAll("-", ""))) return [];
    const pc = pos(q.last_close), cap = pos(q.float_cap ?? null), price = pos(q.price);
    return [{ pc, o: pos(q.open), h: pos(q.high), l: pos(q.low), c: price, w: pc !== null && cap !== null && price !== null ? cap * (pc / price) : null, amount: null }];
  });
  const w = weightedDay(items);
  if (!w || w.n < members.length * MIN_SHARE) return base;
  const level = base.bars.at(-1)!.close;
  const [ro, rh, rl, rc] = w.r;
  return { ...base, bars: [...base.bars, { date: today.date, open: round(level * (1 + ro)), high: round(level * (1 + rh)), low: round(level * (1 + rl)), close: round(level * (1 + rc)), volume: null }], today_live: true };
}
const round = (x: number) => Math.round(x * 100) / 100;
/** 测试用 */
export function resetThemeKline(): void { cache.clear(); }
