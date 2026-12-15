/**
 * 个股短线档案(stock_shortline)、个股分时(stock_minute)和个股日 K(stock_daily)。返回形状见 `../contract/stock.ts`。
 *
 * 档案只把已有端点里和这只有关的读数按日子串起来:
 *   - 近 20 个交易日每天的涨停池 / 连板天梯(`cn_shortline_board_ladder`);某天没取到就写没取到,不当成「没涨停」
 *   - 所看交易日的题材事件树(`cn_shortline_themes`)里它所属题材的位置
 *   - 龙虎榜收盘详榜(`cn_review_dragon`,和龙虎榜页同一份 `readDaily`)
 *   - 盯盘异动存档(全市场扫描、盯盘名单);🔴 只因持仓才记下的异动不收,持仓不能从这里漏出去
 * 只读,不写盘;一句话由程序拼,只写已经发生的事。
 */
import fs from "node:fs";
import path from "node:path";
import type {
  DailyBar, DossierAlert, DossierDay, DossierDragonDay, DossierSeat, DossierTheme, MinutePoint, StockDaily, StockDossier, StockMinute,
} from "../contract/stock.ts";
import { localClock } from "../../notify.ts";
import { fetchEndpoint, ServiceError, type ServiceContext } from "../../service.ts";
import { SCHEDULE_TZ, failedNote, pool } from "../schedule.ts";
import { readDaily, type DragonRow } from "./dragon_review.ts";
import { pastDay, resetDossierDays, todayInput } from "./dossier_days.ts";
import { tradeWindow, validDate } from "./history.ts";
import { symbolOf } from "./theme_calc.ts";
import { ALERTS_STREAM, sourceLabels } from "./watch.ts";
import { userStore } from "../../user_store.ts";

export const DOSSIER_DAYS = 20;
const CONCURRENCY = 4;
const MINUTE_MAX_AGE_MS = 30_000;
/** 日 K 最后一根盘中会变：一分钟内的直接用缓存 */
const DAILY_MAX_AGE_MS = 60_000;
const DAILY_BARS = 120;
const ALERTS_MAX = 50;
const SETTLED_TTL_MS = 10 * 60_000;
const TODAY_TTL_MS = 60_000;
/** 全市场扫描的异动(数据目录里的文件);自己盯盘的异动另从用户数据的记录流读 */
const MARKET_ALERTS_DIR = "shortline/market-alerts";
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
export type LadderDay = { ok: true; stocks: LadderRow[] } | { ok: false; reason: string };

export interface ThemeRow {
  tag: string; limit_up: number; highest: number; state: string | null;
  members: { code: string; name: string; boards: number; label: string }[];
}
export type ThemeTree = { ok: true; themes: ThemeRow[] } | { ok: false; reason: string };

export interface DragonDayInput { date: string; rows: DragonRow[]; verified: boolean }

export interface RawAlert { ts?: unknown; code?: unknown; name?: unknown; kind?: unknown; pct?: unknown; msg?: unknown; sources?: unknown }
export interface AlertDayInput { date: string; rows: RawAlert[] }

/** `cn_shortline_board_ladder` 信封 → 当天涨停池全部(含首板)。信封不能用、没算出来或日期对不上 = 没取到 */
export function ladderDayOf(env: unknown, day: string): LadderDay {
  const res = (env as { extra?: { result?: { date?: unknown; ladder?: { available?: unknown; reason?: unknown; levels?: unknown } } } } | undefined)?.extra?.result;
  if (!usable(env) || !res?.ladder) return { ok: false, reason: failedNote(env) || "没取到" };
  if (!res.ladder.available) return { ok: false, reason: str(res.ladder.reason) || "没算出来" };
  if (typeof res.date === "string" && res.date !== day) return { ok: false, reason: `源站给的是 ${res.date} 的` };
  const stocks: LadderRow[] = [];
  for (const lv of Array.isArray(res.ladder.levels) ? res.ladder.levels : []) {
    const l = (lv ?? {}) as { boards?: unknown; stocks?: unknown };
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
  return { ok: true, stocks };
}

/** `cn_shortline_themes` 信封 → 题材树(保持树里的顺序) */
export function themeTreeOf(env: unknown, day: string): ThemeTree {
  const res = (env as { extra?: { result?: { date?: unknown; tree?: { available?: unknown; themes?: unknown } } } } | undefined)?.extra?.result;
  if (!usable(env) || !res?.tree) return { ok: false, reason: failedNote(env) || "没取到" };
  if (res.tree.available === false) return { ok: false, reason: "没算出来" };
  if (typeof res.date === "string" && res.date !== day) return { ok: false, reason: `源站给的是 ${res.date} 的` };
  const themes: ThemeRow[] = [];
  for (const t of Array.isArray(res.tree.themes) ? res.tree.themes : []) {
    const x = (t ?? {}) as Record<string, unknown>;
    if (!str(x.tag)) continue;
    const members = (Array.isArray(x.members) ? x.members : []).flatMap((m) => {
      const y = (m ?? {}) as Record<string, unknown>;
      const code = codeOf(y.code), boards = num(y.boards) ?? 1;
      return code ? [{ code, name: str(y.name), boards, label: str(y.label) || `${boards}板` }] : [];
    });
    themes.push({ tag: str(x.tag), limit_up: num(x.limit_up) ?? 0, highest: num(x.highest) ?? 0, state: str(x.state) || null, members });
  }
  return { ok: true, themes };
}

// ---------------------------------------------------------------- 拼装(纯函数,测试直接喂)

export interface DossierInputs {
  symbol: string;
  date: string;
  /** 从早到晚,最后一个是 date */
  window: string[];
  /** 和 window 一一对应 */
  ladders: LadderDay[];
  themes: ThemeTree;
  /** 它最近一次涨停那天的题材树(那天不是 date 时才取);date 当天的树里找不到它的题材时用它 */
  lastThemes?: ThemeTree;
  dragon: DragonDayInput[];
  alerts: AlertDayInput[];
  /** 交易日窗口自己的缺口(指数日 K 没取到之类) */
  gaps?: string[];
  now: Date;
}

const mmdd = (d: string) => d.slice(5);
const listDays = (days: string[]) => (days.length > 6 ? `${days.slice(0, 6).map(mmdd).join("、")} 等` : days.map(mmdd).join("、"));

/** 留不留这条异动:来源里除了「持仓」(和取数源的名字)之外还得有别的名单,只因持仓才记下的不收 */
export function alertVisible(sources: readonly unknown[]): boolean {
  const labels = sourceLabels(sources);
  return labels.some((s) => s !== "持仓" && !DATA_SOURCES.has(s));
}

/** 一棵题材树里,这只所在的题材(成员里有它,或是它最近涨停原因里的题材)和它们的位置 */
function themePositions(tree: ThemeRow[], symbol: string, lastTags: string[], names: string[]): DossierTheme[] {
  const order = tree.map((t, i) => ({ t, i })).sort((a, b) => b.t.limit_up - a.t.limit_up || a.i - b.i);
  const rankOf = new Map(order.map((x, r) => [x.i, r + 1]));
  const wanted = new Set(lastTags);
  const out: DossierTheme[] = [];
  tree.forEach((t, i) => {
    const m = t.members.find((x) => x.code === symbol);
    if (m?.name) names.push(m.name);
    if (!m && !wanted.has(t.tag)) return;
    if (out.some((x) => x.tag === t.tag)) return;
    out.push({ tag: t.tag, limit_up: t.limit_up, rank: rankOf.get(i)!, of: tree.length, highest: t.highest, state: t.state,
      member: m ? { boards: m.boards, label: m.label } : null, is_top: !!m && m.boards >= t.highest });
  });
  return out.sort((a, b) => Number(!!b.member) - Number(!!a.member) || a.rank - b.rank);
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

export function assembleDossier(inp: DossierInputs): StockDossier {
  const { symbol, date, window } = inp;
  const gaps: string[] = [...(inp.gaps ?? [])];
  const names: string[] = [];

  // 每天的涨停池
  const missingDays: string[] = [];
  const days: DossierDay[] = window.map((day, i) => {
    const lad = inp.ladders[i] ?? { ok: false as const, reason: "没取到" };
    const empty = { date: day, limit_up: false, boards: null, label: null, first_seal: null, last_seal: null, broken_times: null, seal_fund: null, reason: null, tags: [] };
    if (!lad.ok) { missingDays.push(day); return { ...empty, missing: `${day} 涨停池没取到` }; }
    const s = lad.stocks.find((x) => x.code === symbol);
    if (!s) return { ...empty, missing: null };
    if (s.name) names.push(s.name);
    return { date: day, limit_up: true, boards: s.boards, label: s.label, first_seal: s.first_seal, last_seal: s.last_seal,
      broken_times: s.broken_times, seal_fund: s.seal_fund, reason: s.reason, tags: [...s.tags], missing: null };
  });
  if (missingDays.length) gaps.push(`涨停池有 ${missingDays.length} 天没取到（${listDays(missingDays)}），这几天在不在涨停池不知道（东财涨停池只留最近三周左右，更早的日子源站给空池）`);
  const hits = days.filter((d) => d.limit_up);
  const last = hits.length ? hits[hits.length - 1]! : null;
  const today = days[days.length - 1];
  const streak = today && today.date === date && today.limit_up && today.boards !== null && today.boards >= 2 ? today.boards : null;

  // 题材:最近一次涨停那天的题材标签 + 所看交易日它是成员的题材,在所看交易日题材树里的位置
  const lastTags = last ? (last.tags.length ? last.tags : (last.reason ?? "").split("+").map((t) => t.trim()).filter(Boolean)) : [];
  let themes: DossierTheme[] = [];
  let themeDate = date;
  if (!inp.themes.ok) gaps.push(`${date} 题材树没取到（${inp.themes.reason}）`);
  else themes = themePositions(inp.themes.themes, symbol, lastTags, names);
  // 当天树里已经没有它的题材(题材退了):换成它最近一次涨停那天的位置,页面写明是哪天的
  if (!themes.length && last && last.date !== date && inp.lastThemes) {
    if (!inp.lastThemes.ok) gaps.push(`${last.date} 题材树没取到（${inp.lastThemes.reason}）`);
    else {
      themes = themePositions(inp.lastThemes.themes, symbol, lastTags, names);
      if (themes.length) themeDate = last.date;
    }
  }

  // 龙虎榜
  const dragon: DossierDragonDay[] = [];
  const unverified: string[] = [];
  for (const d of inp.dragon) {
    if (!d.verified) { unverified.push(d.date); continue; }
    for (const row of d.rows) {
      if (codeOf(row.symbol) !== symbol) continue;
      if (row.name) names.push(row.name);
      dragon.push(dragonDay(d.date, row));
    }
  }
  dragon.sort((a, b) => b.date.localeCompare(a.date) || (a.span ?? 0) - (b.span ?? 0));
  if (unverified.length) gaps.push(`龙虎榜有 ${unverified.length} 天没核验（${listDays(unverified)}）`);

  // 异动存档
  const seen = new Set<string>();
  const alerts: DossierAlert[] = [];
  for (const d of inp.alerts) {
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
  alerts.sort((a, b) => b.date.localeCompare(a.date) || b.ts.localeCompare(a.ts));

  const body: Omit<StockDossier, "sentence"> = {
    symbol, name: names[0] ?? "", date, window: [...window], days, limit_up_count: hits.length, last_limit_up: last, streak,
    themes, theme_date: themeDate, dragon, alerts: alerts.slice(0, ALERTS_MAX), gaps: [...new Set(gaps)], generated_at: inp.now.toISOString(),
  };
  return { ...body, sentence: dossierSentence(body) };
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
  const missNote = missing ? `（另有 ${missing} 天涨停池没取到）` : "";
  const parts: string[] = [];
  const last = d.last_limit_up;
  if (last && last.date === d.date) {
    parts.push(`${mmdd(d.date)} 涨停，${dayDetail(last)}`);
    parts.push(`近 ${n} 个交易日涨停 ${d.limit_up_count} 次${missNote}`);
  } else if (last) {
    parts.push(`近 ${n} 个交易日涨停 ${d.limit_up_count} 次${missNote}，最近一次 ${mmdd(last.date)} ${dayDetail(last)}`);
  } else if (missing && missing >= n) {
    parts.push(`近 ${n} 个交易日的涨停池都没取到`);
  } else {
    parts.push(`近 ${n} 个交易日没有涨停${missNote}`);
  }
  const t = d.themes[0];
  if (t) parts.push(`所属「${t.tag}」${mmdd(d.theme_date)} 涨停 ${t.limit_up} 只，排第 ${t.rank}，题材最高 ${t.highest} 板${d.theme_date !== d.date ? `（${mmdd(d.date)} 的题材树里已经没有它的题材）` : ""}`);
  const dragon = d.dragon[0];
  if (dragon) parts.push(`${mmdd(dragon.date)} 上龙虎榜`);
  return parts.join("；");
}

// ---------------------------------------------------------------- 取数

const cache = new Map<string, { at: number; ttl: number; value: StockDossier }>();
/** 测试用 */
export function resetDossierCache(): void { warmedThemes.clear(); cache.clear(); ladderMiss.clear(); dragonMemo.clear(); resetDossierDays(); }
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

async function readAlerts(dataRoot: string, day: string): Promise<RawAlert[]> {
  const rows: RawAlert[] = [];
  const take = (line: string) => {
    if (!line.trim()) return;
    try { const a = JSON.parse(line) as unknown; if (a && typeof a === "object") rows.push(a as RawAlert); } catch { /* 坏行跳过 */ }
  };
  try { for (const line of fs.readFileSync(path.join(dataRoot, MARKET_ALERTS_DIR, `${day}.jsonl`), "utf8").split("\n")) take(line); } catch { /* 没有这天 */ }
  try { for (const r of await userStore(dataRoot).streams.read(ALERTS_STREAM, day)) take(r.body); } catch { /* 没有这天 */ }
  return rows;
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

export async function stockShortline(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal, now = new Date()): Promise<StockDossier> {
  const symbol = querySymbol(query);
  const today = beijingDay(now);
  const { date, window, gaps } = await resolveWindow(ctx, query, today, signal);
  const key = `${ctx.dataRoot}|${symbol}|${date}`;
  const hit = cache.get(key);
  if (hit && now.getTime() - hit.at < hit.ttl) return hit.value;

  const ins = await marketInputs(ctx, date, window, today, now, signal);
  const { ladders, themes, dragon } = ins;
  warmPastThemes(ctx, window, today, now);
  // 当天树里找不到它的题材时,看它最近一次涨停那天:先找最近一次涨停
  let lastThemes: ThemeTree | undefined;
  const lastHit = [...ladders].map((l, i) => ({ l, day: window[i]! })).reverse()
    .find((x) => x.l.ok && x.l.stocks.some((s) => s.code === symbol));
  if (lastHit && lastHit.day !== date) lastThemes = await abortable(themesOf(ctx, lastHit.day, today, now), signal);
  const alerts = await Promise.all(window.map(async (day) => ({ date: day, rows: await readAlerts(ctx.dataRoot, day) })));

  const assembled = assembleDossier({ symbol, date, window, ladders, themes, lastThemes, dragon, alerts, gaps, now });
  const value = ins.stale ? { ...assembled, stale: true } : assembled;
  for (const [k, v] of cache) if (now.getTime() - v.at >= v.ttl) cache.delete(k);
  // 用了几分钟前的今天读数:只记几秒,后台补到新的以后下一次就换
  cache.set(key, { at: now.getTime(), ttl: ins.stale ? STALE_TTL_MS : date < today ? SETTLED_TTL_MS : TODAY_TTL_MS, value });
  return value;
}

const STALE_TTL_MS = 3_000;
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
const failed = (e: unknown) => ({ ok: false as const, reason: e instanceof Error ? e.message.slice(0, 60) : "没取到" });

/** 某天的题材树:过去的日子存盘(dossier_days.ts),今天的先用手上的 */
async function themesOf(ctx: ServiceContext, day: string, today: string, now: Date): Promise<ThemeTree> {
  const load = async (maxAge?: number): Promise<ThemeTree> => {
    try {
      const r = await fetchEndpoint(ctx, { endpoint: "cn_shortline_themes", args: { date: day }, consistency: maxAge === undefined ? { mode: "prefer_cache" } : { mode: "prefer_cache", max_age_ms: maxAge }, signal: detached() });
      return themeTreeOf(r.envelope, day);
    } catch (e) { return failed(e); }
  };
  if (day < today) return pastDay(ctx.dataRoot, "themes", day, () => load(), (v) => v.ok, now.getTime());
  return (await todayInput(ctx.dataRoot, "themes", day, load, now.getTime())).value;
}

/**
 * 档案要「最近一次涨停那天」的题材树,那天的树没算过就得现算(一棵几十秒)。第一次有人开档案时,
 * 把 20 天窗口里过去的日子挨个在后台算好存盘(按后台档排队,一天只做一遍),之后开别的票就不用等。
 */
const warmedThemes = new Set<string>();
function warmPastThemes(ctx: ServiceContext, window: string[], today: string, now: Date): void {
  const key = `${ctx.dataRoot}|${today}`;
  if (warmedThemes.has(key)) return;
  warmedThemes.add(key);
  void (async () => {
    for (const day of [...window].reverse()) {
      if (day >= today) continue;
      try { await themesOf(ctx, day, today, now); } catch { /* 下次有人开档案时 themesOf 自己会再试 */ }
    }
  })();
}

/** 龙虎榜傍晚才出:今天在这之前不去取 */
const DRAGON_FROM_HM = "16:00";

/** 档案要的全市场按天读数:20 天涨停池、所看那天的题材树、20 天龙虎榜。所有股票共用,过去的日子存盘 */
async function marketInputs(ctx: ServiceContext, date: string, window: string[], today: string, now: Date, signal: AbortSignal) {
  const root = ctx.dataRoot;
  let stale = false;
  const ladderLoad = (day: string) => (maxAge?: number) => ladderDay(root, day, today, now, detached(),
    async () => (await fetchEndpoint(ctx, { endpoint: "cn_shortline_board_ladder", args: { date: day }, consistency: maxAge === undefined ? { mode: "prefer_cache" } : { mode: "prefer_cache", max_age_ms: maxAge }, signal: detached() })).envelope);
  const ladders = await abortable(pool(window, CONCURRENCY, async (day): Promise<LadderDay> => {
    if (day < today) return pastDay(root, "ladder", day, () => ladderLoad(day)(), (v) => v.ok, now.getTime());
    const r = await todayInput(root, "ladder", day, ladderLoad(day), now.getTime());
    if (!r.fresh) stale = true;
    return r.value;
  }), signal);
  let themes: ThemeTree;
  if (date < today) themes = await abortable(themesOf(ctx, date, today, now), signal);
  else {
    const load = async (maxAge: number): Promise<ThemeTree> => {
      try {
        const r = await fetchEndpoint(ctx, { endpoint: "cn_shortline_themes", args: { date }, consistency: { mode: "prefer_cache", max_age_ms: maxAge }, signal: detached() });
        return themeTreeOf(r.envelope, date);
      } catch (e) { return failed(e); }
    };
    const r = await abortable(todayInput(root, "themes", date, load, now.getTime()), signal);
    if (!r.fresh) stale = true;
    themes = r.value;
  }
  const beforeDragon = localClock(now, SCHEDULE_TZ).hm < DRAGON_FROM_HM;
  const dragon = await abortable(pool(window, CONCURRENCY, async (day): Promise<DragonDayInput> => {
    const load = async (): Promise<DragonDayInput> => {
      const d = await readDaily(ctx, day, false, detached());
      return { date: day, rows: d.rows, verified: d.rows.length > 0 };
    };
    if (day < today) return pastDay(root, "dragon", day, load, (v) => v.verified, now.getTime());
    if (beforeDragon) return { date: day, rows: [], verified: false };
    return dayMemo(dragonMemo, root, day, today, now, load);
  }), signal);
  return { ladders, themes, dragon, stale };
}

// ---------------------------------------------------------------- 分时

interface SeriesBoard {
  code?: unknown;
  minute?: { date?: unknown; prev_close?: unknown; points?: unknown };
  fund?: { date?: unknown; points?: unknown };
  kline?: { bars?: unknown };
  errors?: Record<string, unknown>;
}

/** 分时和逐分钟主力净流入按时间对齐。腾讯个股分时的累计成交量单位是手,均价 = 累计成交额 ÷ (累计手数 × 100) */
export function minutePoints(board: SeriesBoard): { date: string | null; prev_close: number | null; points: MinutePoint[]; gaps: string[] } {
  const gaps: string[] = [];
  const errors = board.errors && typeof board.errors === "object" ? board.errors : {};
  const minute = board.minute;
  const rows = Array.isArray(minute?.points) ? (minute.points as Record<string, unknown>[]) : [];
  const date = str(minute?.date) || null;
  if (!rows.length) gaps.push(`分时没取到${str(errors.minute) ? `（${str(errors.minute).slice(0, 60)}）` : ""}`);
  const fundDate = str(board.fund?.date) || null;
  const fundRows = Array.isArray(board.fund?.points) ? (board.fund.points as Record<string, unknown>[]) : [];
  const fund = new Map<string, number | null>();
  if (!fundRows.length) gaps.push(`主力净流入没取到${str(errors.fund) ? `（${str(errors.fund).slice(0, 60)}）` : ""}`);
  else if (date && fundDate && fundDate !== date) gaps.push(`主力净流入是 ${fundDate} 的，和分时（${date}）不是同一天，没对上`);
  else for (const f of fundRows) fund.set(str(f.time).slice(0, 5), num(f.main_net_yuan));
  const points: MinutePoint[] = rows.flatMap((p) => {
    const time = str(p.time).slice(0, 5);
    if (!/^\d{2}:\d{2}$/.test(time)) return [];
    const price = num(p.price), vol = num(p.volume_cum), amount = num(p.amount_cum);
    const avg = amount !== null && vol !== null && vol > 0 ? Math.round((amount / (vol * 100)) * 1000) / 1000 : null;
    return [{ time, price, avg, main_net: fund.get(time) ?? null }];
  });
  return { date: date ?? fundDate, prev_close: num(minute?.prev_close), points, gaps };
}

export async function stockMinute(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal): Promise<StockMinute> {
  const symbol = querySymbol(query);
  const code = symbolOf(symbol)!;
  const base = { symbol, source: "腾讯分时" };
  try {
    const r = await fetchEndpoint(ctx, { endpoint: "tx_board_series", args: { codes: [code], parts: ["minute", "fund"] }, consistency: { mode: "prefer_cache", max_age_ms: MINUTE_MAX_AGE_MS }, signal, priority: "interactive" });
    const res = (r.envelope as { extra?: { result?: { boards?: unknown } } }).extra?.result;
    const board = usable(r.envelope) && Array.isArray(res?.boards) ? (res.boards as SeriesBoard[]).find((b) => str(b.code) === code) : undefined;
    if (!board) return { ...base, date: null, prev_close: null, points: [], gaps: [`分时没取到${failedNote(r.envelope) ? `（${failedNote(r.envelope)}）` : ""}`], fetched_at: r.fetched_at ?? null };
    return { ...base, ...minutePoints(board), fetched_at: r.fetched_at ?? null };
  } catch (e) {
    if (signal.aborted) throw e;
    return { ...base, date: null, prev_close: null, points: [], gaps: [`分时没取到（${e instanceof Error ? e.message.slice(0, 60) : "没取到"}）`], fetched_at: null };
  }
}

// ---------------------------------------------------------------- 日 K

const pos = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

/** 腾讯前复权日线整理成 DailyBar：日期升序、去重，开高低收缺一样或不是正数的整根丢掉 */
export function dailyBars(board: SeriesBoard): DailyBar[] {
  const rows = Array.isArray(board.kline?.bars) ? board.kline!.bars as Record<string, unknown>[] : [];
  const out = new Map<string, DailyBar>();
  for (const r of rows) {
    const date = str(r?.date).slice(0, 10);
    const [open, high, low, close] = [pos(r?.open), pos(r?.high), pos(r?.low), pos(r?.close)];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || open === null || high === null || low === null || close === null) continue;
    const volume = typeof r?.volume === "number" && Number.isFinite(r.volume) && r.volume >= 0 ? r.volume : null;
    out.set(date, { date, open, high, low, close, volume });
  }
  return [...out.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

/**
 * 个股日 K：走常驻取数进程池里的腾讯前复权日线（tx_board_series 的 kline 部分），一分钟内的直接用缓存。
 * 个股抽屉用它秒出；kline 工具每次要另起进程再算复权，留给完整个股页的多周期、指标。
 */
export async function stockDaily(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal): Promise<StockDaily> {
  const symbol = querySymbol(query);
  const code = symbolOf(symbol)!;
  const base = { symbol, source: "腾讯前复权日线" };
  try {
    const r = await fetchEndpoint(ctx, { endpoint: "tx_board_series", args: { codes: [code], parts: ["kline"], count: DAILY_BARS }, consistency: { mode: "prefer_cache", max_age_ms: DAILY_MAX_AGE_MS }, signal, priority: "interactive" });
    const res = (r.envelope as { extra?: { result?: { boards?: unknown } } }).extra?.result;
    const board = usable(r.envelope) && Array.isArray(res?.boards) ? (res.boards as SeriesBoard[]).find((b) => str(b.code) === code) : undefined;
    const bars = board ? dailyBars(board) : [];
    const why = board?.errors?.kline ? `（${String(board.errors.kline).slice(0, 60)}）` : failedNote(r.envelope) ? `（${failedNote(r.envelope)}）` : "";
    return { ...base, bars, gaps: bars.length ? [] : [`日线没取到${why}`], fetched_at: r.fetched_at ?? null };
  } catch (e) {
    if (signal.aborted) throw e;
    return { ...base, bars: [], gaps: [`日线没取到（${e instanceof Error ? e.message.slice(0, 60) : "没取到"}）`], fetched_at: null };
  }
}
