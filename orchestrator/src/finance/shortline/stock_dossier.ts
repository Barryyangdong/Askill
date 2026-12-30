/**
 * 个股短线档案(stock_shortline)、个股分时(stock_minute)和个股日 K(stock_daily)。返回形状见 `../contract/stock.ts`。
 *
 * 档案只把已有端点里和这只有关的读数按日子串起来:
 *   - 近 20 个交易日每天的涨停池 / 连板天梯(`cn_shortline_board_ladder`);某天没取到就写没取到,不当成「没涨停」
 *   - 它的涨停原因在所看交易日属于哪条题材线、排第几(theme_line_stock.ts):从上面这些名单里数,和复盘页、题材页同一份排行
 *   - 龙虎榜收盘详榜(`cn_review_dragon`,和龙虎榜页同一份 `readDaily`)
 *   - 盯盘异动存档(全市场扫描、盯盘名单);🔴 只因持仓才记下的异动不收,持仓不能从这里漏出去
 * 一句话由程序拼,只写已经发生的事。
 *
 * 公共部分(涨停池、题材、龙虎榜、全市场异动)只算一份:按代码和日子存在缓存区 `stock-cache/dossier/`,
 * 抽屉和整页读同一份(后台在盘后给当天涨停、上龙虎榜和盯盘名单里的股票提前算好,见 stock_prepare.ts);
 * 自己的盯盘异动(带自选 / 持仓来源)请求时从个人数据目录读出来再并进去,不进缓存区。
 * 分时和日 K 也放缓存区:日 K 和完整个股页的 K 线是同一份(kline_chart.ts),分时收盘后取到的存下来,盘后不再重取。
 * 分时和盯盘点开个股走同一条候补链(腾讯 → 东财,series_chain.ts)。
 */
import fs from "node:fs";
import path from "node:path";
import type {
  DossierAlert, DossierDay, DossierDragonDay, DossierSeat, StockDaily, StockDossier, StockMinute,
} from "../contract/stock.ts";
import { localClock } from "../../notify.ts";
import { fetchEndpoint, ServiceError, type PageResult, type ServiceContext } from "../../service.ts";
import { SCHEDULE_TZ, failedNote, pool } from "../schedule.ts";
import { LABELS_VERSION, readDaily, type DragonRow } from "./dragon_review.ts";
import { TODAY_FRESH_MS, finalFrom, inHand, pastDay, pastDayRead, resetDossierDays, todayInput } from "./dossier_days.ts";
import { poolsRedoneAt } from "./pool_marks.ts";
import { readArchiveSaved } from "../review_archive.ts";
import { tradeWindow, validDate } from "./history.ts";
import { LINE_DAYS, linesOf, type DayLines, type NoLines } from "./theme_line_day.ts";
import { stockLines } from "./theme_line_stock.ts";
import type { LadderView } from "./theme_lines.ts";
import { dailyOf, exchangeOf } from "./kline_chart.ts";
import { POOL_FINAL_HM, beijingMs, freshEnough, inSession, settledMaxAge } from "./settle_clock.ts";
import { readStockCache, writeStockCache } from "./stock_cache.ts";
import { refreshInBackground } from "./stale_refresh.ts";
import { clockOf } from "./intraday.ts";
import { seriesChain, stockMinuteLine, type SeriesFetch, type SeriesOpts, type SeriesOutcome } from "./series_chain.ts";
import { SOURCE_LABEL, type SourceId } from "./source_fallback.ts";
import { symbolOf } from "./theme_calc.ts";
import { ALERTS_STREAM, sourceLabels } from "./watch.ts";
import { userStore } from "../../user_store.ts";

/** `wait` = 等到最新、最全的(给 AI 的资料);不给 = 页面在等:手上有什么先给什么,缺的、旧的后台补,标 stale */
export interface ReadOpts { wait?: boolean }

export const DOSSIER_DAYS = 20;
const CONCURRENCY = 4;
const MINUTE_MAX_AGE_MS = 30_000;
const ALERTS_MAX = 50;
const SETTLED_TTL_MS = 10 * 60_000;
const TODAY_TTL_MS = 60_000;
/** 全市场异动在缓存区(公共部分用它);自己盯盘的异动(带持仓 / 自选来源)在个人数据的记录流里(请求时并进去) */
const MARKET_ALERT_DIR = "shortline/market-alerts";
/** 异动来源里这些是取数源的名字,不是「为什么盯着它」 */
const DATA_SOURCES = new Set(["腾讯", "东财", "新浪", "新浪备源"]);

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const codeOf = (v: unknown): string => /(\d{6})/.exec(str(v))?.[1] ?? "";
const usable = (env: unknown) => !!env && typeof env === "object" && (env as { status?: unknown }).status !== "failed";
const beijingDay = (now: Date) => localClock(now, SCHEDULE_TZ).day;
/** "093018" / "93018" / "09:30:18" → "09:30:18";认不出 = null */
export function sealTime(v: unknown): string | null {
  const s = typeof v === "number" ? String(Math.trunc(v)) : str(v).trim();
  if (/^\d{2}:\d{2}:\d{2}$/.test(s)) return s;
  if (!/^\d{5,6}$/.test(s)) return null;
  const p = s.padStart(6, "0");
  return `${p.slice(0, 2)}:${p.slice(2, 4)}:${p.slice(4, 6)}`;
}

// ---------------------------------------------------------------- 原料(从信封里抠出来的)

export interface LadderRow {
  code: string; name: string; boards: number | null; label: string | null;
  first_seal: string | null; last_seal: string | null; broken_times: number | null; seal_fund: number | null;
  reason: string | null; tags: string[];
}
/** 数题材线另要的几项:当天涨停总数、涨停原因取到没有、没有原因的几只、昨天的票今天没接上的去哪了 */
export interface LadderMore { total: number; reasons: boolean; unknown: string[]; prev: boolean; fell: { code: string; name: string; outcome: string; ret: number | null }[] }
/** pending = 不是没取到,是后台正在取 */
export type LadderDay = { ok: true; stocks: LadderRow[]; more: LadderMore } | { ok: false; reason: string; pending?: boolean };

/** settled = false:这天是东财没取到、用交易所原文顶上的,列得出上榜,但不当定稿(没写 = 跟 verified 一样) */
export interface DragonDayInput { date: string; rows: DragonRow[]; verified: boolean; settled?: boolean; pending?: boolean }
export const settledDragon = (d: DragonDayInput | undefined): boolean => d?.verified === true && d.settled !== false;

export interface RawAlert { ts?: unknown; code?: unknown; name?: unknown; kind?: unknown; pct?: unknown; msg?: unknown; sources?: unknown }
export interface AlertDayInput { date: string; rows: RawAlert[] }

/** `cn_shortline_board_ladder` 信封 → 当天涨停池全部(含首板)。信封不能用、没算出来或日期对不上 = 没取到 */
export function ladderDayOf(env: unknown, day: string): LadderDay {
  const res = (env as { extra?: { result?: { date?: unknown; ladder?: Record<string, unknown> } } } | undefined)?.extra?.result;
  if (!usable(env) || !res?.ladder) return { ok: false, reason: failedNote(env) || "没取到" };
  const lad = res.ladder;
  if (!lad.available) return { ok: false, reason: str(lad.reason) || "没算出来" };
  if (typeof res.date === "string" && res.date !== day) return { ok: false, reason: `源站给的是 ${res.date} 的` };
  const stocks: LadderRow[] = [], fell: LadderMore["fell"] = [];
  for (const lv of Array.isArray(lad.levels) ? lad.levels : []) {
    const l = (lv ?? {}) as { boards?: unknown; stocks?: unknown; fell?: unknown };
    for (const f of (Array.isArray(l.fell) ? l.fell : []) as Record<string, unknown>[]) if (codeOf(f?.code)) fell.push({ code: codeOf(f.code), name: str(f.name), outcome: str(f.outcome), ret: num(f.ret) });
    for (const s of Array.isArray(l.stocks) ? l.stocks : []) {
      const x = (s ?? {}) as Record<string, unknown>;
      const code = codeOf(x.code);
      if (!code) continue;
      const boards = num(x.boards) ?? num(l.boards);
      stocks.push({
        code, name: str(x.name), boards, label: str(x.label) || (boards !== null ? `${boards}板` : null),
        first_seal: sealTime(x.first_seal), last_seal: sealTime(x.last_seal), broken_times: num(x.broken_times), seal_fund: num(x.seal_fund),
        reason: str(x.reason) || null, tags: Array.isArray(x.tags) ? x.tags.filter((t): t is string => typeof t === "string" && !!t.trim()) : [],
      });
    }
  }
  return { ok: true, stocks, more: { total: num(lad.total_limit_up) ?? stocks.length, reasons: lad.reason_available !== false, unknown: Array.isArray(lad.reason_missing) ? lad.reason_missing.map(codeOf) : [], prev: lad.prev_available !== false, fell } };
}
/** 涨停池里有名单也有原因才算存得住的定论:缺原因的过一阵再取 */
const goodLadder = (v: LadderDay) => v.ok && v.more.reasons;
const viewOf = (d: LadderDay | undefined): LadderView | null => (!d?.ok ? null : {
  available: true, total_limit_up: d.more.total, prev_available: d.more.prev, reason_available: d.more.reasons, reason_missing: d.more.unknown,
  levels: [{ boards: 1, stocks: d.stocks.map((s) => ({ ...s, boards: s.boards ?? 1, label: s.label ?? undefined })), fell: d.more.fell }],
});

// ---------------------------------------------------------------- 拼装(纯函数,测试直接喂)

/** 所看那天的涨停池是什么时候存下的(毫秒);没取到、不知道 = null */
export interface PoolsAt { ladder: number | null }
export interface DossierInputs {
  symbol: string;
  date: string;
  /** 从早到晚,最后一个是 date */
  window: string[];
  /** 和 window 一一对应 */
  ladders: LadderDay[];
  dragon: DragonDayInput[];
  alerts: AlertDayInput[];
  /** 交易日窗口自己的缺口(指数日 K 没取到之类) */
  gaps?: string[];
  now: Date;
  /** 不给 = 档案里不写这一项 */
  poolsAt?: PoolsAt;
}

const mmdd = (d: string) => d.slice(5);
const listDays = (days: string[]) => (days.length > 6 ? `${days.slice(0, 6).map(mmdd).join("、")} 等` : days.map(mmdd).join("、"));

/** 留不留这条异动:来源里除了「持仓」(和取数源的名字)之外还得有别的名单,只因持仓才记下的不收 */
export function alertVisible(sources: readonly unknown[]): boolean {
  const labels = sourceLabels(sources);
  return labels.some((s) => s !== "持仓" && !DATA_SOURCES.has(s));
}

/** 并一次线约十毫秒,盘后一口气预算几百只、看的都是同几份名单:名单没换就用上一次并好的 */
const lineMemo = new WeakMap<LadderDay, { days: LadderDay[]; got: DayLines | NoLines }>();
/** 截至 day 那天的题材线:用窗口里最近 5 个交易日的涨停名单并出来,和题材页同一份规则、同一个窗口 */
function linesAt(inp: Pick<DossierInputs, "window" | "ladders">, day: string): DayLines | NoLines {
  const end = inp.window.indexOf(day) + 1, from = Math.max(0, end - LINE_DAYS), days = inp.ladders.slice(from, end), last = days.at(-1);
  if (!last?.ok) return { why: "当天的涨停池没取到" };
  const hit = lineMemo.get(last);
  if (hit?.days.length === days.length && hit.days.every((d, i) => d === days[i])) return hit.got;
  const got = linesOf(inp.window.slice(from, end), days.map(viewOf));
  lineMemo.set(last, { days, got });
  return got;
}

function dragonDay(date: string, row: DragonRow): DossierDragonDay {
  const r = row as DragonRow & { reason?: unknown };
  const seat = (s: { name?: unknown; seat?: unknown; buy?: unknown; sell?: unknown; net?: unknown }): DossierSeat =>
    ({ name: str(s.name), seat: str(s.seat), buy: num(s.buy), sell: num(s.sell), net: num(s.net) });
  const seats = Array.isArray(r.hot?.seats) ? r.hot.seats : [];
  const hot = seats.map(seat).filter((s) => s.name.trim())
    .sort((a, b) => (b.net === null ? -1 : Math.abs(b.net)) - (a.net === null ? -1 : Math.abs(a.net)));
  return {
    date, board: str(r.reason) || str(r.board), pct: num(r.pct), span: num(r.span),
    total_net: num(r.total?.net), hot_net: num(r.hot?.net), institution_net: num(r.institution?.net), hot,
  };
}

const FETCHING = "正在取";
/** 东财涨停池只留最近三周左右:比这更早的日子,没取到就是补不回来了 */
const POOL_KEEP_MS = 20 * 86_400_000;

const isoOf = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

export function assembleDossier(inp: DossierInputs): StockDossier {
  const { symbol, date, window } = inp;
  const gaps: string[] = [...(inp.gaps ?? [])];
  const names: string[] = [];

  // 每天的涨停池
  const missingDays: string[] = [], fetching: string[] = [];
  const days: DossierDay[] = window.map((day, i) => {
    const lad = inp.ladders[i] ?? { ok: false as const, reason: "没取到" };
    const empty = { date: day, limit_up: false, boards: null, label: null, first_seal: null, last_seal: null, broken_times: null, seal_fund: null, reason: null, tags: [] };
    if (!lad.ok && lad.pending) { fetching.push(day); return { ...empty, missing: `${day} 涨停池${FETCHING}` }; }
    if (!lad.ok) { missingDays.push(day); return { ...empty, missing: `${day} 涨停池没取到` }; }
    const s = lad.stocks.find((x) => x.code === symbol);
    if (!s) return { ...empty, missing: null };
    if (s.name) names.push(s.name);
    return { date: day, limit_up: true, boards: s.boards, label: s.label, first_seal: s.first_seal, last_seal: s.last_seal,
      broken_times: s.broken_times, seal_fund: s.seal_fund, reason: s.reason, tags: [...s.tags], missing: null };
  });
  if (missingDays.length) gaps.push(`涨停池有 ${missingDays.length} 天没取到（${listDays(missingDays)}），这几天在不在涨停池不知道${missingDays.some((d) => inp.now.getTime() - beijingMs(d, "15:00") > POOL_KEEP_MS) ? "（东财涨停池只留最近三周左右，更早的日子源站给空池）" : ""}`);
  if (fetching.length) gaps.push(`涨停池有 ${fetching.length} 天${FETCHING}（${listDays(fetching)}），取到就补上`);
  const hits = days.filter((d) => d.limit_up);
  const last = hits.length ? hits[hits.length - 1]! : null;
  const today = days[days.length - 1];
  const streak = today && today.date === date && today.limit_up && today.boards !== null && today.boards >= 2 ? today.boards : null;

  // 题材:它在所看交易日涨停就看自己的原因,没涨停就看最近一次涨停的原因,各在哪条题材线里、排第几
  const lastTags = last ? (last.tags.length ? last.tags : (last.reason ?? "").split("+").map((t) => t.trim()).filter(Boolean)) : [];
  const positions = (day: string) => { const got = linesAt(inp, day); return "why" in got ? [] : stockLines(got, symbol, lastTags); };
  const dayPool = inp.ladders[inp.ladders.length - 1];
  if (dayPool?.ok && !dayPool.more.reasons) gaps.push(`${date} 的涨停原因没取到，它在哪条题材线里排不出来`);
  let themes = positions(date);
  let themeDate = date;
  // 那天和它同题材的一只涨停都没有(题材退了):换成它最近一次涨停那天的位置,页面写明是哪天的
  if (!themes.length && last && last.date !== date) {
    themes = positions(last.date);
    if (themes.length) themeDate = last.date;
  }

  // 龙虎榜
  const dragon: DossierDragonDay[] = [];
  const unverified: string[] = [], dragonFetching: string[] = [];
  for (const d of inp.dragon) {
    if (!d.verified && d.pending) { dragonFetching.push(d.date); continue; }
    if (!d.verified) { unverified.push(d.date); continue; }
    for (const row of d.rows) {
      if (codeOf(row.symbol) !== symbol) continue;
      if (row.name) names.push(row.name);
      dragon.push(dragonDay(d.date, row));
    }
  }
  dragon.sort((a, b) => b.date.localeCompare(a.date) || (a.span ?? 0) - (b.span ?? 0));
  if (dragonFetching.length) gaps.push(`龙虎榜有 ${dragonFetching.length} 天${FETCHING}（${listDays(dragonFetching)}），取到就补上`);
  if (unverified.length) gaps.push(`龙虎榜有 ${unverified.length} 天没核验（${listDays(unverified)}）`);

  const alerts = collectAlerts(symbol, inp.alerts, names);

  const body: Omit<StockDossier, "sentence"> = {
    symbol, name: names[0] ?? "", date, window: [...window], days, limit_up_count: hits.length, last_limit_up: last, streak,
    themes, theme_date: themeDate, dragon, alerts: alerts.slice(0, ALERTS_MAX), gaps: [...new Set(gaps)], generated_at: inp.now.toISOString(),
    ...(inp.poolsAt ? { pools_at: { ladder: isoOf(inp.poolsAt.ladder) } } : {}),
  };
  return { ...body, sentence: dossierSentence(body) };
}

/** 异动存档:这只的、来源不只是持仓的,同一天同一时刻同一类只留一条,新的在前 */
function collectAlerts(symbol: string, days: AlertDayInput[], names: string[], prior: DossierAlert[] = []): DossierAlert[] {
  const seen = new Set(prior.map((a) => `${a.date}|${a.ts}|${a.kind}`));
  const alerts: DossierAlert[] = [...prior];
  for (const d of days) {
    for (const a of d.rows) {
      if (codeOf(a.code) !== symbol || typeof a.ts !== "string" || typeof a.kind !== "string") continue;
      if (!Array.isArray(a.sources) || !alertVisible(a.sources)) continue;
      const key = `${d.date}|${a.ts}|${a.kind}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (str(a.name)) names.push(str(a.name));
      alerts.push({ date: d.date, ts: a.ts, kind: a.kind, msg: str(a.msg), pct: num(a.pct) });
    }
  }
  return alerts.sort((a, b) => b.date.localeCompare(a.date) || b.ts.localeCompare(a.ts));
}

/** 公共档案并上自己的盯盘异动(纯函数):只动异动列表和缺名字时的名字,别的原样 */
export function withOwnAlerts(pub: StockDossier, own: AlertDayInput[]): StockDossier {
  if (!own.some((d) => d.rows.length)) return pub;
  const names: string[] = [];
  const alerts = collectAlerts(pub.symbol, own, names, pub.alerts);
  return { ...pub, name: pub.name || names[0] || "", alerts: alerts.slice(0, ALERTS_MAX) };
}

/** 源站文字里的半角逗号、冒号换成全角,一句话里只有时间带半角冒号 */
const fullWidth = (s: string) => s.replace(/,/g, "，").replace(/:/g, "：").replace(/;/g, "；");

function dayDetail(d: DossierDay): string {
  const label = d.label || (d.boards !== null ? `${d.boards}板` : "");
  const inner = [
    d.first_seal ? `首封 ${d.first_seal}` : "",
    d.broken_times === null ? "" : d.broken_times > 0 ? `开板 ${d.broken_times} 次` : "没开板",
    d.reason ? `原因：${fullWidth(d.reason)}` : "",
  ].filter(Boolean);
  return `${label}${inner.length ? `（${inner.join("，")}）` : ""}`;
}

/** 程序拼的一句话:只写窗口里已经发生的事,不写方向、不写预测 */
export function dossierSentence(d: Omit<StockDossier, "sentence">): string {
  const n = d.window.length;
  const missing = d.days.filter((x) => x.missing).length;
  const fetching = d.days.filter((x) => x.missing?.endsWith(FETCHING)).length, lost = missing - fetching;
  const missNote = missing ? `（另有 ${[lost ? `${lost} 天涨停池没取到` : "", fetching ? `${fetching} 天涨停池${FETCHING}` : ""].filter(Boolean).join("、")}）` : "";
  const parts: string[] = [];
  const last = d.last_limit_up;
  if (last && last.date === d.date) {
    parts.push(`${mmdd(d.date)} 涨停，${dayDetail(last)}`);
    parts.push(`近 ${n} 个交易日涨停 ${d.limit_up_count} 次${missNote}`);
  } else if (last) {
    parts.push(`近 ${n} 个交易日涨停 ${d.limit_up_count} 次${missNote}，最近一次 ${mmdd(last.date)} ${dayDetail(last)}`);
  } else if (missing && missing >= n) {
    parts.push(`近 ${n} 个交易日的涨停池${fetching ? FETCHING : "都没取到"}`);
  } else {
    parts.push(`近 ${n} 个交易日没有涨停${missNote}`);
  }
  const t = d.themes[0];
  if (t) parts.push(`所属「${t.tag}」${mmdd(d.theme_date)} 涨停 ${t.limit_up} 只，${t.rank === null ? `都在「${t.inside}」里` : `排第 ${t.rank}`}，题材最高 ${t.highest} 板${d.theme_date !== d.date ? "（它最近一次涨停那天的位置）" : ""}`);
  const dragon = d.dragon[0];
  if (dragon) parts.push(`${mmdd(dragon.date)} 上龙虎榜`);
  return parts.join("；");
}

// ---------------------------------------------------------------- 取数

/** 公共档案在内存里的一份(键是数据区 + 代码 + 日子) */
const cache = new Map<string, { at: number; complete: boolean; value: StockDossier }>();
const flights = new Map<string, Promise<PublicDossier>>();
/** 测试用 */
export function resetDossierCache(): void { cache.clear(); flights.clear(); ladderMiss.clear(); dragonMemo.clear(); resetDossierDays(); }
/** 过去的日子涨停池没取到(源站只留最近三周左右,更早给空池):记 30 分钟,别每次开档案都重取一遍 */
const ladderMiss = new Map<string, { at: number; reason: string }>();
const LADDER_MISS_TTL_MS = 30 * 60_000;

/** 过去日子的龙虎榜:源站给 partial 时取数层不缓存,每次重取要十几秒;档案这边记 30 分钟 */
const dragonMemo = new Map<string, { at: number; value: DragonDayInput }>();
export async function dayMemo<T>(memo: Map<string, { at: number; value: T }>, root: string, day: string, today: string, now: Date, load: () => Promise<T>): Promise<T> {
  const key = `${root}|${day}`;
  const hit = memo.get(key);
  if (day < today && hit && now.getTime() - hit.at < LADDER_MISS_TTL_MS) return hit.value;
  const value = await load();
  if (day < today) memo.set(key, { at: now.getTime(), value });
  for (const [k, v] of memo) if (now.getTime() - v.at >= LADDER_MISS_TTL_MS) memo.delete(k);
  return value;
}

/** 一天的涨停池:过去的日子没取到就记下,30 分钟内再问直接回「没取到」,不再去源站(取数函数由调用方给,测试换成假的) */
export async function ladderDay(root: string, day: string, today: string, now: Date, signal: AbortSignal, fetchEnvelope: () => Promise<unknown>): Promise<LadderDay> {
  const key = `${root}|${day}`;
  const miss = ladderMiss.get(key);
  if (day < today && miss && now.getTime() - miss.at < LADDER_MISS_TTL_MS) return { ok: false, reason: miss.reason };
  let out: LadderDay;
  try {
    out = ladderDayOf(await fetchEnvelope(), day);
  } catch (e) {
    if (signal.aborted) throw e;
    out = { ok: false, reason: e instanceof Error ? e.message.slice(0, 60) : "没取到" };
  }
  if (!out.ok && day < today) ladderMiss.set(key, { at: now.getTime(), reason: out.reason });
  else ladderMiss.delete(key);
  return out;
}

function querySymbol(query: Record<string, string>): string {
  const symbol = (query.symbol ?? "").trim();
  if (!/^\d{6}$/.test(symbol) || !symbolOf(symbol)) throw new ServiceError("bad_query", "symbol 要写成 6 位 A 股股票代码");
  return symbol;
}

/** 异动存档(一行一条)里提到这只票的才解析,坏行跳过 */
function parseAlertLines(lines: Iterable<string>, symbol: string): RawAlert[] {
  const rows: RawAlert[] = [];
  for (const line of lines) {
    if (!line.includes(symbol)) continue;
    try { const a = JSON.parse(line) as unknown; if (a && typeof a === "object") rows.push(a as RawAlert); } catch { /* 坏行跳过 */ }
  }
  return rows;
}
/** 一天的存档里提到这只票的那几行 */
async function alertLines(file: string, symbol: string): Promise<string[]> {
  let buf: Buffer;
  try { buf = await fs.promises.readFile(file); } catch { return []; }
  const lines: string[] = [];
  for (let at = buf.indexOf(symbol); at >= 0;) {
    const next = buf.indexOf(10, at), end = next < 0 ? buf.length : next;
    lines.push(buf.toString("utf8", buf.lastIndexOf(10, at) + 1, end));
    at = buf.indexOf(symbol, end);
  }
  return lines;
}
/**
 * 缓存区里近 20 天的全市场异动里这一只的。一天几千行、一兆多,先在字节里找代码,找到的那几行才解析:
 * 整份解析成对象要多占一百多兆,逼着整个进程停下来回收,别的请求都得等。
 */
async function marketAlerts(root: string, window: readonly string[], symbol: string): Promise<AlertDayInput[]> {
  const out: AlertDayInput[] = [];
  for (const day of window) out.push({ date: day, rows: parseAlertLines(await alertLines(path.join(root, MARKET_ALERT_DIR, `${day}.jsonl`), symbol), symbol) });
  return out;
}

/** 所看交易日和 20 天窗口:没给日期 = 不晚于今天的最近一个交易日;给了日期但不是交易日 = 拒绝 */
export async function resolveWindow(ctx: ServiceContext, query: Record<string, string>, today: string, signal: AbortSignal) {
  const asked = query.date;
  if (asked !== undefined && (!validDate(asked) || asked > today)) throw new ServiceError("bad_query", "date 要写成 YYYY-MM-DD，且不晚于今天");
  const date = asked ?? today;
  const first = await tradeWindow(ctx, date, DOSSIER_DAYS, signal);
  if (first.targetPresent || first.gap) return { date, window: first.window, gaps: first.gap ? [first.gap] : [] };
  const before = first.window.slice(0, -1);
  // 指数日 K 里没有这天:今天(还没开盘或日 K 还没更新)回退到上一个交易日,更早的日子就是非交易日
  if (date < today) throw new ServiceError("bad_query", `${date} 不是交易日`);
  const prev = before[before.length - 1];
  if (!prev) return { date, window: first.window, gaps: [] };
  const again = await tradeWindow(ctx, prev, DOSSIER_DAYS, signal);
  return { date: prev, window: again.window, gaps: [...(again.gap ? [again.gap] : []), `指数日 K 里还没有 ${today}，看的是上一个交易日 ${prev}`] };
}

export interface PublicDossier { value: StockDossier; complete: boolean; at: number }

/**
 * 公共档案(只含全市场异动)能不能直接用:
 * - 齐了(所看那天的涨停池、涨停原因、龙虎榜都有)且是那天涨停池定稿(17:00)后算的 —— 一直能用;
 *   收盘后、定稿前算的不行:涨停池这段时间还会变(见 settle_clock.ts 的 POOL_FINAL_HM),冻住就一直是定稿前的名单;
 *   哪天的涨停名单后来换过(pool_marks.ts),换之前算的也不行:一份档案带着近 20 天的涨停;
 * - 不齐或定稿前算的 —— 盘中 1 分钟、其余 10 分钟内能用(龙虎榜傍晚才出,涨停原因偶尔没取到,过一阵再算)。
 */
export function dossierUsable(f: { at: number; complete: boolean; value: { date: string } }, today: string, now: Date, root: string): boolean {
  if (f.complete && f.at >= Math.max(finalFrom(root, "ladder", f.value.date), poolsRedoneAt(root))) return true;
  const ttl = f.value.date < today || !inSession(now, root) ? SETTLED_TTL_MS : TODAY_TTL_MS;
  return now.getTime() - f.at >= -60_000 && now.getTime() - f.at < ttl;
}

/** 档案公共部分在缓存区里的键。带着席位对照表的版本(表改了,存着的那份是旧分类,和龙虎榜页对不上)和题材的数法(lines = 按题材线):换了就不再读旧的 */
export const dossierKey = (symbol: string, date: string) => `${symbol}-${date}-seats${LABELS_VERSION}-lines`;

/**
 * 档案的公共部分:涨停池、题材、龙虎榜、全市场异动。内存 → 缓存区文件 → 现算(算完写回缓存区),同一只同一天同时只算一次。
 * `inHand` = 页面在等:不等上游,缺的标「正在取」、后台补,结果标 stale;不给 = 等到取全(后台预算、给 AI 的资料)。
 */
export async function dossierPublic(ctx: ServiceContext, symbol: string, win: { date: string; window: string[]; gaps: string[] }, today: string, now: Date, signal: AbortSignal, opts: { inHand?: boolean } = {}): Promise<PublicDossier> {
  const root = ctx.dataRoot;
  const { date, window, gaps } = win;
  const memKey = `${root}|${symbol}|${date}`;
  const hit = cache.get(memKey);
  if (hit && dossierUsable(hit, today, now, root)) return hit;
  const file = readStockCache<{ complete: boolean; dossier: StockDossier }>(ctx, "dossier", dossierKey(symbol, date));
  if (file && file.value?.dossier?.date === date) {
    const f = { at: file.at, complete: file.value.complete === true, value: file.value.dossier };
    if (dossierUsable(f, today, now, root)) { cache.set(memKey, f); return f; }
  }
  const flightKey = `${memKey}|${opts.inHand ? "hand" : "wait"}`;
  const flying = flights.get(flightKey);
  if (flying) return flying;
  const run = (async (): Promise<PublicDossier> => {
    // 全市场按天的读数所有股票共用:过去的日子存盘,今天的先用手上的(marketInputs / dossier_days.ts)
    const ins = opts.inHand ? await inputsInHand(ctx, window, today, now) : await marketInputs(ctx, date, window, today, now, signal);
    const { ladders, dragon, stale } = ins;
    const alerts = await marketAlerts(root, window, symbol);
    const assembled = assembleDossier({ symbol, date, window, ladders, dragon, alerts, gaps, poolsAt: ins.poolsAt, now });
    // 齐了 = 都取到了,而且所看那天的涨停池是定稿后存下的(定稿前的那份之后还会换)
    const day0 = ladders[ladders.length - 1], at0 = ins.poolsAt.ladder;
    const complete = !stale && !!day0 && goodLadder(day0) && settledDragon(dragon[dragon.length - 1]) && at0 !== null && at0 >= finalFrom(root, "ladder", date);
    // 用了几分钟前的今天读数、或有正在补的:标 stale(页面一两秒后再要),不记、不写缓存区 —— 下一次再拼一遍(读数都在内存里,很快),
    // 后台补到新的以后就是新的
    const value = stale ? { ...assembled, stale: true } : assembled;
    const out: PublicDossier = { value, complete, at: now.getTime() };
    for (const [k, v] of cache) if (!dossierUsable(v, today, now, root)) cache.delete(k);
    if (stale) return out;
    cache.set(memKey, out);
    try { writeStockCache(ctx, "dossier", dossierKey(symbol, date), { complete, dossier: value }, out.at); } catch { /* 缓存区写不了也照样给这次的结果 */ }
    return out;
  })();
  flights.set(flightKey, run);
  try { return await run; } finally { if (flights.get(flightKey) === run) flights.delete(flightKey); }
}

/** 本机现成的一份:读数和它真的是什么时候存下的(没有 = 空信封) */
interface Kept<T> { value: T; at: number }
/** 复盘数据仓里那天的整理结果(收盘定稿后存的),个股档案要的几样都能从里面挑 */
function archivedBlock(ctx: ServiceContext, kind: string, day: string, id: string): Kept<unknown> {
  const found = readArchiveSaved(ctx, kind, { date: day });
  return { value: (found?.result as PageResult | undefined)?.blocks?.find((b) => b.id === id)?.envelope, at: found?.at ?? 0 };
}
const archivedLadder = (ctx: ServiceContext, day: string): Kept<LadderDay> => { const b = archivedBlock(ctx, "page_shortline_ladder", day, "ladder"); return { value: ladderDayOf(b.value, day), at: b.at }; };
function archivedDragon(ctx: ServiceContext, day: string): Kept<DragonDayInput> {
  const saved = readArchiveSaved(ctx, "review_dragon", { date: day });
  const found = saved?.result as { date: string; rows: DragonRow[]; via?: unknown } | undefined;
  const rows = found?.date === day ? found.rows : [];
  return { value: { date: day, rows, verified: rows.length > 0, ...(found?.via === "exchange" ? { settled: false } : {}) }, at: saved?.at ?? 0 };
}

/** 自己的盯盘异动(带自选 / 持仓来源,个人数据的记录流);本机模式和全市场异动在同一个根下,但目录不同,不会重复 */
async function ownAlerts(ctx: ServiceContext, window: string[], symbol: string): Promise<AlertDayInput[]> {
  let byDay = new Map<string, { body: string }[]>();
  try { byDay = await userStore(ctx.dataRoot).streams.readMany(ALERTS_STREAM, window); } catch { /* 读不到就没有自己的异动 */ }
  return window.map((day) => ({ date: day, rows: parseAlertLines((byDay.get(day) ?? []).map((r) => r.body), symbol) }));
}

export async function stockShortline(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal, now = new Date(), opts: ReadOpts = {}): Promise<StockDossier> {
  const symbol = querySymbol(query);
  const today = beijingDay(now);
  const win = await resolveWindow(ctx, query, today, signal);
  const pub = await dossierPublic(ctx, symbol, win, today, now, signal, { inHand: !opts.wait });
  return withOwnAlerts(pub.value, await ownAlerts(ctx, win.window, symbol));
}

/** 全市场按天的取数不跟某一次请求走(请求断了别的股票还要用):各自限时,请求断了只是这次不等 */
const LOAD_TIMEOUT_MS = 120_000;
const detached = () => AbortSignal.timeout(LOAD_TIMEOUT_MS);
function abortable<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const off = () => reject(signal.reason);
    signal.addEventListener("abort", off, { once: true });
    p.then((v) => { signal.removeEventListener("abort", off); resolve(v); }, (e) => { signal.removeEventListener("abort", off); reject(e); });
  });
}

/** 现取一天的涨停池 / 龙虎榜。maxAge 不给 = 有快照就用(过去的日子) */
const loadLadder = (ctx: ServiceContext, day: string, today: string, now: Date, maxAge?: number): Promise<LadderDay> => ladderDay(ctx.dataRoot, day, today, now, detached(),
  async () => (await fetchEndpoint(ctx, { endpoint: "cn_shortline_board_ladder", args: { date: day }, consistency: maxAge === undefined ? { mode: "prefer_cache" } : { mode: "prefer_cache", max_age_ms: settledMaxAge(now, maxAge, ctx.dataRoot) }, signal: detached() })).envelope);
async function loadDragon(ctx: ServiceContext, day: string): Promise<DragonDayInput> {
  const d = await readDaily(ctx, day, false, detached());
  // 有缺口的那天(东财没取到、用交易所原文顶上的;半张榜;席位没取全或还是旧分类)照样列出上榜,但不当定稿存,过一阵再取
  return { date: day, rows: d.rows, verified: d.rows.length > 0, settled: d.rows.length > 0 && !d.gaps.length };
}

/**
 * 页面在等、手上没有时先从本机现成的里挑:复盘数据仓存的,再没有就取数层已有的快照(只读缓存,不取数)。
 * 过去的日子快照只认定稿以后取的。
 */
async function spareOf<T extends { ok: boolean }>(ctx: ServiceContext, kept: Kept<T>, endpoint: string, day: string, today: string, parse: (env: unknown, day: string) => T): Promise<Kept<T> | undefined> {
  if (kept.value.ok) return kept;
  try {
    const r = await fetchEndpoint(ctx, { endpoint, args: { date: day }, consistency: { mode: "cache_only" } });
    const at = Date.parse(r.fetched_at);
    return day < today && !(at >= beijingMs(day, POOL_FINAL_HM)) ? undefined : { value: parse(r.envelope, day), at };
  } catch { return undefined; }
}

const fetchingNow = { ok: false as const, reason: FETCHING, pending: true };

/** 一段日子的涨停名单,不等上游:手上的、复盘数据仓的、已有快照的,都没有就后台取。`at` = 最后那天这份存下的时刻 */
async function laddersInHand(ctx: ServiceContext, window: readonly string[], today: string, now: Date): Promise<{ ladders: LadderDay[]; pending: boolean; at: number | null }> {
  let pending = false, at: number | null = null;
  const ladders = await pool([...window], CONCURRENCY, async (day): Promise<LadderDay> => {
    const r = await inHand<LadderDay>(ctx.dataRoot, "ladder", day, today, {
      load: () => loadLadder(ctx, day, today, new Date(), day < today ? undefined : TODAY_FRESH_MS), good: goodLadder,
      spare: () => spareOf(ctx, archivedLadder(ctx, day), "cn_shortline_board_ladder", day, today, ladderDayOf),
    }, now.getTime());
    pending ||= r.pending;
    if (day === window.at(-1) && r.value?.ok) at = r.at;
    return r.value ?? (r.pending ? fetchingNow : { ok: false, reason: "没取到" });
  });
  return { ladders, pending, at };
}

/** 窗口最后那天的题材线,不等上游。事件日历给宏观条目配涨停只数用 */
export async function linesInHand(ctx: ServiceContext, window: string[], today: string, now: Date): Promise<{ got: DayLines | NoLines; pending: boolean }> {
  const { ladders, pending } = await laddersInHand(ctx, window, today, now);
  return { got: linesAt({ window, ladders }, window.at(-1)!), pending };
}

/** 同 marketInputs,但不等上游(页面用) */
async function inputsInHand(ctx: ServiceContext, window: string[], today: string, now: Date) {
  const root = ctx.dataRoot;
  const { ladders, pending, at } = await laddersInHand(ctx, window, today, now);
  let stale = pending;
  const poolsAt: PoolsAt = { ladder: at };
  const beforeDragon = localClock(now, SCHEDULE_TZ).hm < DRAGON_FROM_HM;
  const dragon = await pool(window, CONCURRENCY, async (day): Promise<DragonDayInput> => {
    if (day >= today && beforeDragon) return { date: day, rows: [], verified: false, settled: false };
    const r = await inHand<DragonDayInput>(root, "dragon", day, today, {
      load: () => loadDragon(ctx, day), good: settledDragon, spare: async () => archivedDragon(ctx, day),
    }, now.getTime());
    stale ||= r.pending;
    return r.value ?? { date: day, rows: [], verified: false, settled: false, ...(r.pending ? { pending: true } : {}) };
  });
  return { ladders, dragon, stale, poolsAt };
}

/** 龙虎榜傍晚才出:今天在这之前不去取 */
const DRAGON_FROM_HM = "16:00";

/** 档案要的全市场按天读数:20 天涨停池、20 天龙虎榜。所有股票共用,过去的日子存盘 */
async function marketInputs(ctx: ServiceContext, date: string, window: string[], today: string, now: Date, signal: AbortSignal) {
  const root = ctx.dataRoot;
  let stale = false;
  const poolsAt: PoolsAt = { ladder: null };
  const ladders = await abortable(pool(window, CONCURRENCY, async (day): Promise<LadderDay> => {
    const r = day < today
      ? { ...await pastDayRead(root, "ladder", day, () => loadLadder(ctx, day, today, now), goodLadder, now.getTime()), fresh: true }
      : await todayInput(root, "ladder", day, (maxAge) => loadLadder(ctx, day, today, now, maxAge), now.getTime());
    if (!r.fresh) stale = true;
    if (day === date && r.value.ok) poolsAt.ladder = r.at;
    return r.value;
  }), signal);
  const beforeDragon = localClock(now, SCHEDULE_TZ).hm < DRAGON_FROM_HM;
  const dragon = await abortable(pool(window, CONCURRENCY, async (day): Promise<DragonDayInput> => {
    const load = () => loadDragon(ctx, day);
    if (day < today) return pastDay(root, "dragon", day, load, settledDragon, now.getTime());
    if (beforeDragon) return { date: day, rows: [], verified: false, settled: false };
    return dayMemo(dragonMemo, root, day, today, now, load);
  }), signal);
  return { ladders, dragon, stale, poolsAt };
}

// ---------------------------------------------------------------- 分时

/**
 * 分时走盯盘同一条候补链（series_chain.ts）：腾讯 → 东财，同样的先后、冷却和成败记录；价、均价、昨收出自同一家（stockMinuteLine 对齐口径）。
 * 主力净流入只用腾讯：东财的主力按它自己的大小单阈值算，2026-12-16 逐分钟比过（沪深主板、创业板、科创板），和腾讯差 1%–15%，
 * 个别分钟正负相反，口径对不上，不拿来补。北交所腾讯不给分钟主力资金，不问。
 */
const MINUTE_OPTS: SeriesOpts = { only: { fund: ["tencent"] } };
const isBse = (symbol: string) => symbolOf(symbol)?.startsWith("bj") ?? false;
const MINUTE_SOURCE: Partial<Record<SourceId, string>> = { tencent: "腾讯分时", em_push2: "东财分时" };
const VENDOR: Partial<Record<SourceId, string>> = { tencent: "腾讯", em_push2: "东财" };
const NO_EM_FUND = "东财的主力口径和腾讯不一样，不拿来补";

/** 一只票候补取到的分时 → StockMinute：主力净流入按分钟对上；用了候补时写一句「腾讯没取到，用的东财」 */
export function stockMinuteOf(symbol: string, o: SeriesOutcome): StockMinute {
  const m = o.got.minute;
  if (!m) return { symbol, source: null, date: null, prev_close: null, points: [], gaps: [`分时没取到（${o.why.minute ?? "没取到"}）`], fetched_at: null };
  const line = stockMinuteLine(m.board, m.source);
  const gaps = [...line.gaps];
  const fund = new Map<string, number | null>();
  const f = o.got.fund?.board.fund;
  if (line.points.length) {
    if (!f?.points.length) gaps.push(isBse(symbol) ? `主力净流入：腾讯不给北交所的分钟主力资金，${NO_EM_FUND}` : `主力净流入没取到（${o.why.fund ?? "没取到"}）；${NO_EM_FUND}`);
    else if (line.date && f.date !== line.date) gaps.push(`主力净流入是 ${f.date} 的，和分时（${line.date}）不是同一天，没对上`);
    else for (const x of f.points) fund.set(str(x.time).slice(0, 5), num(x.main_net_yuan));
  }
  const first = o.tried.minute[0];
  const fallback = first && first.source !== m.source
    ? `${VENDOR[first.source] ?? first.label}没取到，用的${VENDOR[m.source] ?? SOURCE_LABEL[m.source]}${fund.size ? "；主力净流入仍用腾讯" : ""}` : null;
  return {
    symbol, source: MINUTE_SOURCE[m.source] ?? SOURCE_LABEL[m.source], date: line.date, prev_close: line.prev_close,
    points: line.points.map((p) => ({ ...p, main_net: fund.get(p.time) ?? null })), gaps, fetched_at: m.fetched_at, ...(fallback ? { fallback } : {}),
  };
}

/** 一批股票的分时，结果和 symbols 一一对应；只有取消时抛错 */
async function minutesOf(ctx: ServiceContext, symbols: readonly string[], signal: AbortSignal, fetch: SeriesFetch, opts: SeriesOpts): Promise<StockMinute[]> {
  const got = new Map<string, SeriesOutcome>();
  const nowMs = Date.now();
  for (const [list, parts] of [[symbols.filter((s) => !isBse(s)), ["minute", "fund"]], [symbols.filter(isBse), ["minute"]]] as const) {
    if (!list.length) continue;
    const res = await seriesChain(ctx, list.map((s) => ({ tx: symbolOf(s)!, em: symbolOf(s)!, label: s.slice(-6) })), parts, fetch, signal, nowMs, { ...opts, ...MINUTE_OPTS });
    list.forEach((s, i) => got.set(s, res[i]!));
  }
  return symbols.map((s) => stockMinuteOf(s, got.get(s)!));
}

/**
 * 取到、有点位的分时进缓存区(带取到的时刻)。新不新由读的时候按 settle_clock 判断:盘中 30 秒内算新,
 * 收盘定稿后取到的那份一直算新(盘后、夜里再打开就读它,不再去源站);盘中存的旧一点的那份用来「先回旧、后台补」。
 */
function keepMinute(ctx: ServiceContext, m: StockMinute): void {
  const at = m.fetched_at ? Date.parse(m.fetched_at) : NaN;
  if (!m.points.length || !Number.isFinite(at)) return;
  try { writeStockCache(ctx, "minute", m.symbol, m, at); } catch { /* 写不了下次照常现取 */ }
}

/** 同一个北京日子 */
const sameDay = (atMs: number, now: Date) => clockOf(new Date(atMs)).day === clockOf(now).day;

async function fetchMinute(ctx: ServiceContext, symbol: string, signal: AbortSignal, fetch: SeriesFetch): Promise<StockMinute> {
  const [m] = await minutesOf(ctx, [symbol], signal, fetch, { consistency: { mode: "prefer_cache", max_age_ms: MINUTE_MAX_AGE_MS }, priority: "interactive" });
  keepMinute(ctx, m!);
  return m!;
}

/**
 * 个股分时。缓存区里有够新的直接给;有今天早些时候的(盘中抽屉开着时后台一轮轮取着,见 minute_push.ts),
 * 先给它、标 stale,后台取新的(stale_refresh.ts);都没有才现取。
 * `wait` = 只要此刻的:不拿今天早些时候的那份顶(只取一次、拿到就要用的调用方给;页面会过一两秒再要,不用给)。
 */
export async function stockMinute(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal, now = new Date(), fetch: SeriesFetch = fetchEndpoint, opts: ReadOpts = {}): Promise<StockMinute> {
  const symbol = querySymbol(query);
  const root = ctx.dataRoot;
  const hit = readStockCache<StockMinute>(ctx, "minute", symbol);
  if (hit && hit.value.points?.length) {
    if (freshEnough(hit.at, now, MINUTE_MAX_AGE_MS, root)) return hit.value;
    if (!opts.wait && sameDay(hit.at, now)) {
      const stale = refreshInBackground(`minute|${root}|${symbol}`, () => fetchMinute(ctx, symbol, AbortSignal.timeout(20_000), fetch));
      return stale ? { ...hit.value, stale: true } : hit.value;
    }
  }
  return fetchMinute(ctx, symbol, signal, fetch);
}

/** 后台预算:一批股票的分时取回(和页面现取同一条候补链)、按只存进缓存区。返回存下了几只 */
export async function prepareMinutes(ctx: ServiceContext, symbols: string[], signal: AbortSignal, _now = new Date(), fetch: SeriesFetch = fetchEndpoint): Promise<number> {
  const list = [...new Set(symbols.filter((s) => /^\d{6}$/.test(s) && symbolOf(s)))];
  if (!list.length) return 0;
  let got: StockMinute[];
  try { got = await minutesOf(ctx, list, signal, fetch, { consistency: { mode: "fresh" } }); } catch (e) { if (signal.aborted) return 0; throw e; }
  let n = 0;
  for (const m of got) if (m.points.length) { keepMinute(ctx, m); n++; }
  return n;
}

// ---------------------------------------------------------------- 日 K

/**
 * 个股日 K：和完整个股页的 K 线是同一份(kline_chart.ts:腾讯不复权价按新浪因子等比前复权,沪深京都是,走常驻取数进程,放缓存区),
 * 取最后 120 根给抽屉;抽屉和整页的价格一致,谁先打开谁取,另一个直接读。手上有以前算好的先给它、标 stale、后台补新的。
 */
export async function stockDaily(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal, now = new Date(), opts: ReadOpts = {}): Promise<StockDaily> {
  const symbol = querySymbol(query);
  const r = await dailyOf(ctx, { six: symbol, exchange: exchangeOf(symbolOf(symbol)!) }, { signal, now, priority: "interactive", staleOk: !opts.wait });
  const base = { symbol, source: "腾讯日线 · 新浪因子前复权" };
  if (!r.ok) return { ...base, bars: [], gaps: [`日线没取到（${r.error.slice(0, 80)}）`], fetched_at: null };
  const gaps = !r.bars.length ? ["日线没取到"] : r.note ? [r.note] : [];
  return { ...base, bars: r.bars, gaps, fetched_at: r.fetched_at, ...(r.stale ? { stale: true } : {}) };
}
