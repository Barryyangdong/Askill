/**
 * 专属盯盘只用同一轮全市场扫描。缺少的报价不能算作未涨或未封板。
 * 已确认家数达到阈值时可以确认满足，连缺报全算上也不够时才确认不满足。
 */
import type { PersonalWatchDay, PersonalWatchPlan, PersonalWatchSnapshot, PersonalWatchStock } from "../contract/personal_watch.ts";
import { type MarketQuote, quoteAge } from "./market_scan.ts";
import { beijingMs } from "./settle_clock.ts";
import { symbolOf } from "./theme_calc.ts";
import type { Universe } from "./theme_universe.ts";
import { clockOf } from "./intraday.ts";

const FRESH_MS = 90_000;
const GAP_MS = 120_000;

export interface WatchRound {
  now: Date;
  close: boolean;
  scannedAt: string | null;
  quotes: readonly MarketQuote[];
  universe: Universe | null;
  previousDay: string;
}

/** 北京时间上午和下午分别看，午间、收盘定稿等待时间和建立之前不算覆盖缺口。 */
export function missingSpans(date: string, from: string, to: string): PersonalWatchDay["gaps"] {
  return [["09:30","11:30"], ["13:00","15:00"]].flatMap(([start,end]) => {
    const a = Math.max(Date.parse(from), beijingMs(date, start!));
    const b = Math.min(Date.parse(to), beijingMs(date, end!));
    return b - a > GAP_MS ? [{ from: new Date(a).toISOString(), to: new Date(b).toISOString(), reason: "超过两分钟未核对，期间变化未知" }] : [];
  });
}

function threshold(hit: number | null, missing: number, target: number): boolean | null {
  if (hit === null) return null;
  if (hit >= target) return true;
  return hit + missing < target ? false : null;
}

const positive = (n: number | null | undefined): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

/** 每轮只建一份行情索引，所有计划共用。名单与题材分别计数，固定名单的股票无需属于该题材。 */
export function personalWatchReadings(round: WatchRound) {
  const { now, close, scannedAt, quotes, universe, previousDay } = round;
  const { day, hm } = clockOf(now);
  const ymd = day.replaceAll("-", "");
  const at = now.toISOString();
  const scan = scannedAt ? Date.parse(scannedAt) : NaN;
  const sessionStart = beijingMs(day, close ? "15:00" : hm >= "13:00" ? "13:00" : "09:30");
  const validScan = Number.isFinite(scan) && scan >= sessionStart && scan <= now.getTime() && (close || now.getTime() - scan <= FRESH_MS);
  const bySymbol = new Map(quotes.map(q => [q.symbol, q]));
  const byTheme = new Map(universe?.themes.map(t => [t.code, t]));
  const observed = new Map<string, number>();
  if (validScan) for (const q of quotes) {
    if (!positive(q.price) || !q.quote_time?.startsWith(ymd)) continue;
    const age = quoteAge(q.quote_time, scan);
    if (age === null || (!close && now.getTime() - scan + age > FRESH_MS)) continue;
    if (scan - age >= sessionStart) observed.set(q.symbol, scan - age);
  }

  return (plan: PersonalWatchPlan): PersonalWatchSnapshot => {
    const created = Date.parse(plan.created_at);
    const usable = (sym: string) => (observed.get(sym) ?? -1) >= created;
    const reasons: string[] = [];
    if (!validScan) reasons.push(close ? "没有当日收盘扫描" : "扫描时间无效或行情已过期");
    const stocks = plan.codes.map((code): PersonalWatchStock => {
      const sym = symbolOf(code)!;
      const q = bySymbol.get(sym);
      const reason = !q ? "没有报价" : !positive(q.price) ? "现价缺失" : !positive(q.last_close) ? "昨收缺失"
        : !usable(sym) ? (close ? "缺少当日收盘报价" : "报价过期、跨时段或早于计划") : null;
      const price = reason ? null : q!.price;
      const last_close = reason ? null : q!.last_close;
      const time = reason ? null : q!.quote_time.slice(8).replace(/(..)(..)(..)/, "$1:$2:$3");
      return { code, name: q?.name || universe?.stocks[sym]?.[0] || code, price, last_close,
        up: price !== null && last_close !== null ? price > last_close : null, time, source: q?.source ?? null, reason };
    });
    const stockMissing = stocks.filter(s => s.up === null).length;
    if (stockMissing) reasons.push(`名单有 ${stockMissing} 只缺有效报价`);
    const up = stockMissing === stocks.length ? null : stocks.filter(s => s.up).length;
    const theme = byTheme.get(plan.theme);
    const members = new Set(theme?.members);
    const sealed_codes: string[] = [];
    let theme_valid = 0;
    if (!universe || universe.date !== previousDay) reasons.push("缺少上一交易日的题材名单");
    else if (!theme || !members.size || theme.name !== plan.theme_name) reasons.push("原题材已变更或缺少成分股，请核对计划");
    else {
      for (const sym of members) {
        const q = bySymbol.get(sym);
        if (!usable(sym) || !positive(q?.price) || !positive(q.limit_up)) continue;
        theme_valid++;
        if (q.price >= q.limit_up - 1e-6) sealed_codes.push(sym.slice(2));
      }
      if (theme_valid < members.size) reasons.push(`题材有 ${members.size - theme_valid} 只缺有效报价或涨停价`);
    }
    const sealed = theme_valid ? sealed_codes.length : null;
    const a = threshold(sealed, members.size - theme_valid, plan.min_sealed);
    const b = threshold(up, stockMissing, plan.min_up);
    // 任一项完全无读数或不能确定时不报失效，避免把中断误判为条件转弱。
    const met = a === null || b === null ? null : a && b;
    return { at, scanned_at: scannedAt, universe_date: universe?.date ?? null, met, sealed, sealed_codes,
      theme_total: members.size || null, theme_valid, up, stocks, reason: reasons.join("；") || null };
  };
}

export type WatchEvent = "first" | "lost" | "close";
export interface WatchRecord extends PersonalWatchDay {
  lastKnown: boolean | null;
  pending: WatchEvent[];
}

/** 只量首段可核对的交易时间。午休、收盘补采等待、已出现失效后的轮次都不计入。 */
function firstSpan(date: string, first: PersonalWatchSnapshot | null, end: PersonalWatchSnapshot,
  prior: WatchRecord | undefined, gaps: PersonalWatchDay["gaps"]) {
  if (prior?.lost) return prior.first_span_seconds ?? null;
  if (!first || first.reason || end.reason || end.met === null ||
      (prior?.first && prior.first_span_seconds == null)) return null;
  const startAt = Date.parse(first.at), endAt = Date.parse(end.at);
  if (gaps.some(g => Date.parse(g.to) > startAt && Date.parse(g.from) < endAt)) return null;
  const span = (start: string, stop: string) => Math.max(0,
    Math.min(endAt, beijingMs(date, stop)) - Math.max(startAt, beijingMs(date, start)));
  return Math.floor((span("09:30", "11:30") + span("13:00", "15:00")) / 1000);
}

/** 留存首次满足、首次失效、最后一次读数及收盘，之后的反复只记录变化不反复打扰。 */
export function recordPersonalWatch(
  plan: PersonalWatchPlan, date: string, snapshot: PersonalWatchSnapshot, close: boolean, prior?: WatchRecord,
): WatchRecord {
  if (prior && (prior.close || prior.latest.at >= snapshot.at ||
      (!close && snapshot.scanned_at && prior.latest.scanned_at && snapshot.scanned_at <= prior.latest.scanned_at))) return prior;
  const gaps = [...(prior?.gaps.map(g => ({ ...g })) ?? []), ...missingSpans(date, prior?.latest.at ?? plan.created_at, snapshot.at)];
  const lastKnown = prior?.lastKnown ?? null;
  const switched = snapshot.met !== null && lastKnown !== null && snapshot.met !== lastKnown;
  const first = prior?.first ?? (snapshot.met ? snapshot : null);
  const lost = prior?.lost ?? (first && snapshot.met === false ? snapshot : null);
  const pending = [...(prior?.pending ?? [])];
  if (close) pending.push("close");
  else if (first === snapshot) pending.push("first");
  else if (lost === snapshot) pending.push("lost");
  if (snapshot.met === null) {
    const reason = "缺少读数，无法核对两个条件";
    const last = gaps.at(-1);
    const afternoon = beijingMs(date, "13:00");
    const crossedLunch = last && Date.parse(last.to) < afternoon && Date.parse(snapshot.at) >= afternoon;
    if (last?.reason === reason && prior?.latest.met === null && !crossedLunch) last.to = snapshot.at;
    else gaps.push({ from: snapshot.at, to: snapshot.at, reason });
  }
  const transitions = [...(prior?.transitions ?? [])];
  if (switched) transitions.push(snapshot);
  return {
    first_span_seconds: firstSpan(date, first, snapshot, prior, gaps),
    plan, date, latest: snapshot, first, lost, close: close ? snapshot : null, gaps,
    lastKnown: snapshot.met ?? lastKnown, pending, samples: (prior?.samples ?? 0) + 1,
    changes: (prior?.changes ?? 0) + Number(switched), transitions: transitions.slice(-10),
  };
}
