/**
 * 「上次看到」（纯函数）：隔一阵再打开盯盘，一行写清这段时间变了什么。
 * 盯盘多半是隔一会儿进来看一眼：这时要的是变化，不是把读数重读一遍。
 * 上次的读数只记在本机，只有全市场那几个数，不带自选和持仓。
 */
import type { AlertKind, IntradayResult, WatchAlert, WatchView } from "../watchTypes.ts";
import { nowReading } from "../todayReadings.ts";
import { minuteOf, minuteToPos } from "./replay.ts";

/** 某一刻看到的读数 */
export interface Look { day: string; clock: string; up: number; broken: number | null; down: number | null; top: number | null; median: number | null }
export interface AwayItem { label: string; from: string; to: string; tone?: "up" | "down" }
export interface AwayStock { code: string; name: string; kind: AlertKind; n: number }
export interface Away { from: string; to: string; items: AwayItem[]; stocks: AwayStock[]; more: number }

/** 隔这么多交易分钟才算离开过（午休不算时间） */
export const AWAY_MINUTES = 10;
/** 自己的票最多点几只的名 */
const STOCKS = 3;

const num = (x: number | null | undefined): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
const signed = (x: number) => `${x > 0 ? "+" : ""}${x.toFixed(2)}%`;
const at = (clock: string) => minuteToPos(minuteOf(clock) ?? 0);

/** 此刻的读数；开盘前、竞价、休市日、涨停家数还没到或者停住了的时候没有（旧数不能当「到现在」，也不能当下次对比的起点） */
export function lookOf(v: WatchView | null, r: IntradayResult | null): Look | null {
  if (!v || v.trading_day === false || v.updating || ["weekend", "pre_open", "auction"].includes(v.phase)) return null;
  const { live, median, stale } = nowReading(v, r);
  const up = num(live?.limit_up);
  if (up == null || stale) return null;
  return { day: v.date, clock: v.clock.slice(0, 8), up, broken: num(live?.broken), down: num(live?.limit_down), top: num(live?.highest_board), median: num(median) };
}

/** 中间隔了多少交易分钟；不是同一天、或者先后颠倒 → 0 */
export const awayMinutes = (prev: Look | null, now: Look): number => (prev && prev.day === now.day ? Math.max(0, at(now.clock) - at(prev.clock)) : 0);

/** 上次看到 → 此刻；几个数都没变、自己的票也没有异动时没有这一行。hide = 隐私模式：只在持仓里的票不点名 */
export function sinceAway(prev: Look, now: Look, alerts: readonly WatchAlert[], hide: boolean): Away | null {
  const items: AwayItem[] = [];
  const add = (label: string, a: number | null, b: number | null, text: (x: number) => string, tone?: AwayItem["tone"]) => {
    if (a != null && b != null && text(a) !== text(b)) items.push({ label, from: text(a), to: text(b), ...(tone ? { tone } : {}) });
  };
  add("涨停", prev.up, now.up, String, "up");
  add("炸板", prev.broken, now.broken, String);
  add("跌停", prev.down, now.down, String, "down");
  add("最高板", prev.top, now.top, (x) => `${x} 板`);
  add("昨涨停中位", prev.median, now.median, signed, (now.median ?? 0) > 0 ? "up" : (now.median ?? 0) < 0 ? "down" : undefined);
  const mine = new Map<string, AwayStock & { ts: string }>();
  for (const a of alerts) {
    if (a.ts <= prev.clock || !(a.sources.includes("自选") || (!hide && a.sources.includes("持仓")))) continue;
    const had = mine.get(a.code);
    mine.set(a.code, had && had.ts >= a.ts ? { ...had, n: had.n + 1 } : { code: a.code, name: a.name, kind: a.kind, ts: a.ts, n: (had?.n ?? 0) + 1 });
  }
  const list = [...mine.values()].sort((x, y) => y.ts.localeCompare(x.ts)).map(({ ts: _ts, ...s }) => s);
  if (!items.length && !list.length) return null;
  return { from: prev.clock.slice(0, 5), to: now.clock.slice(0, 5), items, stocks: list.slice(0, STOCKS), more: Math.max(0, list.length - STOCKS) };
}
