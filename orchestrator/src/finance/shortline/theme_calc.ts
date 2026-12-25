/**
 * 盯盘 · 题材读数的纯计算：题材榜聚合、等级、成分股与地位、最强 / 分歧、全市场广度。
 *
 * 口径（全部是已经发生的读数，按固定规则算，不预测、不给买卖倾向）：
 * - **加权涨跌幅** = Σ(流通市值 × 涨跌幅) ÷ Σ流通市值，只算有当日报价的成分股；流通市值先用报价里的，没有就用名单快照里的；
 *   一只都没有流通市值时退成等权平均，weighting 标 "equal"。
 * - **涨停 / 跌停家数**：现价 ≥ 涨停价 / ≤ 跌停价（报价里的涨跌停价；报价没给跌停价时按昨收和板块涨跌幅限制推）。是「此刻在涨停价上」，不等于封死。
 * - **上涨家数占比** = 上涨家数 ÷ 有当日报价的成分股数。
 * - **等级**（1–5 档）：从高到低逐档看「涨停家数达标 且（最高连板达标 或 持续天数达标）」，阈值在 watch_config.ts；
 *   持续天数 = 到这一天为止，连续多少个交易日涨停家数 ≥ persist_min_limit_up。
 * - **地位**：事实标签四条（题材内最高板、近 N 日涨停次数题材内最多、今日首封最早、今日涨幅第一），
 *   简称按固定规则映射：把今日涨停的成分股按「连板数高的在前、同高度首封早的在前」排，第 1 个是龙一、第 2 个是龙二；
 *   今日涨幅第一且不是龙一的是领涨。一只涨停都没有的题材没有龙一 / 龙二。
 * - **最强题材**：二级题材里按涨停家数排一个名次、按加权涨跌幅排一个名次，两个名次相加最小的在前。
 * - **分歧题材**：昨日最强的那几个题材里，分歧度 = min(上涨家数, 下跌家数) ÷ 有报价家数，到阈值的按分歧度从大到小。
 */
import { boardOf } from "../abnormal.ts";
import { roundTo } from "./history.ts";
import type { MarketQuote } from "./market_scan.ts";
import type { ThemeDef, ThemeKind, Universe } from "./theme_universe.ts";
import type { WatchConfig } from "./watch_config.ts";

// ---------------------------------------------------------------- 单只票

const EPS = 1e-6;
export function limitRate(code: string, name: string): number {
  const b = boardOf(code);
  if (b === "bse") return 0.3;
  if (b === "chinext" || b === "star") return 0.2;
  return /ST/i.test(name) ? 0.05 : 0.1;
}
/** 6 位代码 → 带市场前缀的代码（sh600000）。按号段判（沪主板、科创板、深主板、创业板、北交所）；别的号段（ETF、B 股、可转债……）返回 null */
export function symbolOf(code: string): string | null {
  const b = boardOf(code);
  return b === "sh_main" || b === "star" ? `sh${code}` : b === "sz_main" || b === "chinext" ? `sz${code}` : b === "bse" ? `bj${code}` : null;
}
const round2 = (v: number) => Math.round(v * 100 + 1e-9) / 100;

export type LimitState = "up" | "down" | null;
/** 此刻在不在涨停价 / 跌停价上 */
export function limitStateOf(q: Pick<MarketQuote, "symbol" | "name" | "price" | "last_close" | "limit_up" | "limit_down">): LimitState {
  if (q.price === null || !(q.price > 0)) return null;
  // 注册制新股上市头几天没有涨跌幅限制，源站把涨跌停价给成 -1：没有涨停、跌停这回事
  if ((q.limit_up ?? 1) <= 0 || (q.limit_down ?? 1) <= 0) return null;
  const code = q.symbol.slice(2);
  const prev = q.last_close;
  const up = q.limit_up ?? (prev !== null && prev > 0 ? round2(prev * (1 + limitRate(code, q.name))) : null);
  const down = q.limit_down ?? (prev !== null && prev > 0 ? round2(prev * (1 - limitRate(code, q.name))) : null);
  if (up !== null && q.price >= up - EPS) return "up";
  if (down !== null && q.price <= down + EPS) return "down";
  return null;
}

/** 分时均价 = 成交额 ÷ 成交量。源站成交量多数是手、科创板是股：算出来不在当日高低之间就换一种单位再试，还不在就不给 */
export function vwapOf(q: Pick<MarketQuote, "amount" | "volume" | "high" | "low">): number | null {
  if (q.amount === null || !(q.amount > 0) || q.volume === null || q.volume === undefined || !(q.volume > 0) || q.high === null || q.low === null) return null;
  const yuan = q.amount * 1e4;
  for (const per of [100, 1]) {
    const v = yuan / (q.volume * per);
    if (v >= q.low * 0.995 && v <= q.high * 1.005) return v;
  }
  return null;
}

/**
 * 个股分时的累计成交量：沪深多数是手、科创板是股（腾讯 688981 实测：累计成交额 34.6 亿、累计量 2850 万，按手算均价 1.21、现价 121）。
 * 不按号段猜：用当天最后一个有量有额的点试「手」再试「股」，均价落在当天价格范围里的那个就是这一天的单位（每单位多少股）；都不在给 null。
 */
export function sharesPerVolume(points: readonly { price: number | null; volume_cum: number | null; amount_cum?: number | null }[]): number | null {
  const prices = points.map((p) => p.price).filter((x): x is number => x !== null && x > 0);
  const last = [...points].reverse().find((p) => (p.volume_cum ?? 0) > 0 && (p.amount_cum ?? 0) > 0);
  if (!prices.length || !last) return null;
  const lo = Math.min(...prices), hi = Math.max(...prices);
  return [100, 1].find((per) => { const v = last.amount_cum! / (last.volume_cum! * per); return v >= lo * 0.995 && v <= hi * 1.005; }) ?? null;
}

export interface LadderInfo { boards: number; label: string; first_seal: string | null }

// ---------------------------------------------------------------- 全市场广度

export interface MarketBreadth {
  priced: number; up: number; down: number; flat: number; up_ratio: number | null;
  limit_up: number; limit_down: number;
  /** 有分时均价的家数，和其中现价在均价上方的家数 */
  vwap_known: number; above_vwap: number; above_vwap_ratio: number | null;
  /** 有开盘价的家数，和其中现价低于开盘价的家数 */
  open_known: number; below_open: number; below_open_ratio: number | null;
  median_pct: number | null;
  amount_yuan: number;
}
export const todays = (quotes: readonly MarketQuote[], day: string): MarketQuote[] => {
  const ymd = day.replaceAll("-", "");
  return quotes.filter((q) => q.price !== null && q.price > 0 && q.pct !== null && Number.isFinite(q.pct) && q.quote_time.startsWith(ymd));
};
const ratio = (a: number, b: number) => (b > 0 ? roundTo((a / b) * 100, 2) : null);

export function marketBreadth(quotes: readonly MarketQuote[], day: string): MarketBreadth {
  const xs = todays(quotes, day);
  let up = 0, down = 0, flat = 0, zt = 0, dt = 0, vk = 0, av = 0, ok = 0, bo = 0, amount = 0;
  const pcts: number[] = [];
  for (const q of xs) {
    const pct = q.pct!;
    if (pct > 0) up++; else if (pct < 0) down++; else flat++;
    pcts.push(pct);
    const lim = limitStateOf(q);
    if (lim === "up") zt++; else if (lim === "down") dt++;
    const vwap = vwapOf(q);
    if (vwap !== null) { vk++; if (q.price! > vwap) av++; }
    if (q.open !== null && q.open > 0) { ok++; if (q.price! < q.open) bo++; }
    if (q.amount !== null) amount += q.amount * 1e4;
  }
  pcts.sort((a, b) => a - b);
  const mid = pcts.length ? (pcts.length % 2 ? pcts[(pcts.length - 1) / 2]! : (pcts[pcts.length / 2 - 1]! + pcts[pcts.length / 2]!) / 2) : null;
  return {
    priced: xs.length, up, down, flat, up_ratio: ratio(up, xs.length), limit_up: zt, limit_down: dt,
    vwap_known: vk, above_vwap: av, above_vwap_ratio: ratio(av, vk), open_known: ok, below_open: bo, below_open_ratio: ratio(bo, ok),
    median_pct: mid === null ? null : roundTo(mid, 2), amount_yuan: Math.round(amount),
  };
}

// ---------------------------------------------------------------- 题材榜

export interface ThemeAgg {
  code: string; name: string; kind: ThemeKind; level: 1 | 2; parent: string | null; parent_name: string | null; cross: boolean;
  members: number; priced: number;
  limit_up: number; limit_down: number; up: number; down: number; flat: number;
  up_ratio: number | null;
  /** 加权涨跌幅 % */
  pct: number | null;
  weighting: "float_cap" | "equal" | null;
  amount_yuan: number;
  /** 今日涨停成分股里的最高连板（没有涨停或没有连板数据时是 0） */
  highest: number;
  /** 相对日内高点的加权回落 %（≤ 0） */
  pullback_pct: number | null;
  /** 名单快照里的流通市值合计（亿元） */
  float_cap_yi: number;
}

export type QuoteMap = ReadonlyMap<string, MarketQuote>;
export const quoteMap = (quotes: readonly MarketQuote[], day: string): Map<string, MarketQuote> => new Map(todays(quotes, day).map((q) => [q.symbol, q]));

export function aggregateThemes(u: Universe, quotes: QuoteMap, ladder: ReadonlyMap<string, LadderInfo> | null): ThemeAgg[] {
  const names = new Map(u.themes.map((t) => [t.code, t.name]));
  const limits = new Map<string, LimitState>();
  for (const [sym, q] of quotes) limits.set(sym, limitStateOf(q));
  return u.themes.map((t) => {
    let priced = 0, up = 0, down = 0, flat = 0, zt = 0, dt = 0, amount = 0, highest = 0, capAll = 0;
    let wSum = 0, wPct = 0, wBack = 0, wBackSum = 0, eqSum = 0, eqBack = 0, eqBackN = 0;
    for (const sym of t.members) {
      const snapCap = u.stocks[sym]?.[1] ?? null;
      if (snapCap !== null && snapCap > 0) capAll += snapCap;
      const q = quotes.get(sym);
      if (!q) continue;
      priced++;
      const pct = q.pct!;
      if (pct > 0) up++; else if (pct < 0) down++; else flat++;
      const lim = limits.get(sym);
      if (lim === "up") { zt++; highest = Math.max(highest, ladder?.get(sym.slice(2))?.boards ?? 0); } else if (lim === "down") dt++;
      if (q.amount !== null) amount += q.amount * 1e4;
      const w = q.float_cap !== null && q.float_cap !== undefined && q.float_cap > 0 ? q.float_cap : snapCap !== null && snapCap > 0 ? snapCap : 0;
      eqSum += pct;
      const back = q.high !== null && q.high > 0 ? (q.price! / q.high - 1) * 100 : null;
      if (back !== null) { eqBack += back; eqBackN++; }
      if (w > 0) { wSum += w; wPct += w * pct; if (back !== null) { wBack += w * back; wBackSum += w; } }
    }
    const weighted = wSum > 0;
    return {
      code: t.code, name: t.name, kind: t.kind, level: t.level, parent: t.parent, parent_name: t.parent ? names.get(t.parent) ?? null : null, cross: t.cross,
      members: t.members.length, priced, limit_up: zt, limit_down: dt, up, down, flat, up_ratio: ratio(up, priced),
      pct: priced ? roundTo(weighted ? wPct / wSum : eqSum / priced, 2) : null, weighting: priced ? (weighted ? "float_cap" : "equal") : null,
      amount_yuan: Math.round(amount), highest,
      pullback_pct: weighted && wBackSum > 0 ? roundTo(wBack / wBackSum, 2) : eqBackN ? roundTo(eqBack / eqBackN, 2) : null,
      float_cap_yi: roundTo(capAll, 2),
    };
  });
}

// ---------------------------------------------------------------- 等级与逐日历史

export interface Grade { grade: number; label: string }
export function gradeOf(limitUp: number, highest: number, persist: number, cfg: WatchConfig["grades"]): Grade {
  for (const r of cfg.rules) if (limitUp >= r.min_limit_up && (highest >= r.min_highest || persist >= r.min_persist)) return { grade: r.grade, label: r.label };
  return { grade: 1, label: cfg.lowest_label };
}

export interface DayRow { zt: boolean; dt: boolean; boards: number; pct: number | null; first_seal: string | null }
/** 某个已收盘交易日每只票的涨跌停、连板数、涨跌幅、首封时间（回测面板或本机收盘记录） */
export interface PanelDay {
  date: string; rows: ReadonlyMap<string, DayRow>;
  /** 不是完整的一天时写明缺什么(收盘记录没存上、拿东财涨停池补的:只有涨停股) */
  note?: string;
}
export interface ThemeDay { date: string; limit_up: number; limit_down: number; highest: number; pct: number | null; persist: number; grade: number; label: string }

/** 某一天、某个题材按成分股数出来的涨停 / 跌停家数、最高连板和加权涨跌幅（权重用名单快照里的流通市值） */
export function themeDayCount(u: Universe, members: readonly string[], d: PanelDay): { limit_up: number; limit_down: number; highest: number; pct: number | null; up: number; down: number; priced: number } {
  let zt = 0, dt = 0, highest = 0, wSum = 0, wPct = 0, n = 0, eq = 0, up = 0, down = 0;
  for (const sym of members) {
    const r = d.rows.get(sym);
    if (!r) continue;
    if (r.zt) { zt++; highest = Math.max(highest, r.boards); }
    if (r.dt) dt++;
    if (r.pct !== null) {
      n++; eq += r.pct;
      if (r.pct > 0) up++; else if (r.pct < 0) down++;
      const w = u.stocks[sym]?.[1] ?? 0;
      if (w && w > 0) { wSum += w; wPct += w * r.pct; }
    }
  }
  return { limit_up: zt, limit_down: dt, highest, pct: n ? roundTo(wSum > 0 ? wPct / wSum : eq / n, 2) : null, up, down, priced: n };
}

/**
 * 逐日回算每个题材的涨停家数、跌停家数、最高连板、加权涨跌幅、持续天数和等级。
 * 成分股用**今天这份名单**（历史上的名单没有逐日留存时只能这样近似）。days 要按日期升序。
 */
export function themeHistory(u: Universe, days: readonly PanelDay[], cfg: WatchConfig["grades"]): Map<string, ThemeDay[]> {
  const out = new Map<string, ThemeDay[]>();
  for (const t of u.themes) {
    const list: ThemeDay[] = [];
    let persist = 0;
    for (const d of days) {
      const c = themeDayCount(u, t.members, d);
      persist = c.limit_up >= cfg.persist_min_limit_up ? persist + 1 : 0;
      const g = gradeOf(c.limit_up, c.highest, persist, cfg);
      list.push({ date: d.date, limit_up: c.limit_up, limit_down: c.limit_down, highest: c.highest, pct: c.pct, persist, grade: g.grade, label: g.label });
    }
    out.set(t.code, list);
  }
  return out;
}

export interface ThemeStat extends ThemeAgg { persist: number; grade: number; grade_label: string; prev_grade: number | null; grade_change: number | null; /** 按地区、按政策口号圈的大名单，见 isWideTheme */ wide?: true }

/**
 * 按地区、按政策口号圈出来的大名单（粤港澳自贸区 481 只、乡村振兴 411 只）：里面的票互不相干，涨停多只是因为名单大，
 * 全市场 24 只涨停的上午它也能到「强势」（2026-12-25）。不拿它当主线。
 */
export const isWideTheme = (name: string, cfg: Pick<WatchConfig["grades"], "wide_names">): boolean => cfg.wide_names.some((w) => name.includes(w));
export const notWide = <T extends { wide?: boolean }>(stats: readonly T[]): T[] => stats.filter((s) => !s.wide);

/** 今日实时等级：持续天数接着昨日的往下数（昨日没有历史时从今天数起） */
export function withGrades(aggs: readonly ThemeAgg[], prev: ReadonlyMap<string, ThemeDay> | null, cfg: WatchConfig["grades"]): ThemeStat[] {
  return aggs.map((a) => {
    const p = prev?.get(a.code) ?? null;
    const persist = a.limit_up >= cfg.persist_min_limit_up ? (p?.persist ?? 0) + 1 : 0;
    const g = gradeOf(a.limit_up, a.highest, persist, cfg);
    return { ...a, persist, grade: g.grade, grade_label: g.label, prev_grade: p?.grade ?? null, grade_change: p ? g.grade - p.grade : null, ...(isWideTheme(a.name, cfg) ? { wide: true as const } : {}) };
  });
}

export function mainlineOf<T extends { level: number; grade: number; limit_up: number; pct: number | null; code: string }>(stats: readonly T[], cfg: WatchConfig["grades"]): T[] {
  const l2 = stats.filter((s) => s.level === 2);
  const order = (a: T, b: T) => b.grade - a.grade || b.limit_up - a.limit_up || (b.pct ?? -99) - (a.pct ?? -99) || a.code.localeCompare(b.code);
  const main = l2.filter((s) => s.grade >= cfg.mainline_min_grade).sort(order);
  return main.length ? main : l2.filter((s) => s.limit_up > 0).sort(order).slice(0, cfg.mainline_fallback_top);
}

/** 涨停股有这么多已经在前面某个题材里，就算同一批 */
const SAME_BATCH = 0.7;
export interface SameBatch<T> { theme: T; /** 并到它名下的题材 */ same: string[] }
/**
 * 一小撮涨停股常常同时挂在好几个题材下面（2026-12-24 的汽车零部件概念、汽车零部件、低空经济，龙一都是同一只）：
 * 按给的先后挑 top 个，涨停股大半已经在前面某个题材里的只把名字并过去，不再单占一行。
 */
export function mergeSameBatch<T extends { name: string }>(ordered: readonly T[], limitUps: (theme: T) => readonly string[], top: number): SameBatch<T>[] {
  const out: (SameBatch<T> & { stocks: ReadonlySet<string> })[] = [];
  for (const theme of ordered) {
    const mine = limitUps(theme);
    const host = mine.length ? out.find((o) => mine.filter((x) => o.stocks.has(x)).length >= mine.length * SAME_BATCH) : undefined;
    if (host) host.same.push(theme.name);
    else if (out.length < top) out.push({ theme, same: [], stocks: new Set(mine) });
  }
  return out.map(({ theme, same }) => ({ theme, same }));
}

// ---------------------------------------------------------------- 成分股与地位

export const ROLE_FIRST = "龙一";
export const ROLE_SECOND = "龙二";
export const ROLE_LEAD = "领涨";
/** recent:近 N 日涨停次数;null = 这几日的记录没取到(不按 0 算) */
export interface RoleInput { code: string; pct: number | null; zt: boolean; boards: number; first_seal: string | null; recent: number | null; amount: number | null }
export interface RoleOut { roles: string[]; facts: string[] }

const sealKey = (t: string | null) => t ?? "999999";
const sealText = (t: string) => (/^\d{6}$/.test(t) ? `${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4)}` : t);

/** 一个题材里每只成分股的事实标签和简称。规则见文件头 */
export function rolesOf(items: readonly RoleInput[], recentDays: number): Map<string, RoleOut> {
  const out = new Map<string, RoleOut>(items.map((i) => [i.code, { roles: [], facts: [] }]));
  const zts = items.filter((i) => i.zt).sort((a, b) => b.boards - a.boards || sealKey(a.first_seal).localeCompare(sealKey(b.first_seal)) || a.code.localeCompare(b.code));
  const maxBoards = zts.length ? zts[0]!.boards : 0;
  if (maxBoards >= 2) for (const i of zts.filter((x) => x.boards === maxBoards)) out.get(i.code)!.facts.push(`题材内最高板（${maxBoards} 板）`);
  const maxRecent = Math.max(0, ...items.map((i) => i.recent ?? 0));
  if (maxRecent >= 2) for (const i of items.filter((x) => x.recent === maxRecent)) out.get(i.code)!.facts.push(`近 ${recentDays} 日涨停 ${maxRecent} 次，题材内最多`);
  const sealed = zts.filter((i) => i.first_seal).sort((a, b) => sealKey(a.first_seal).localeCompare(sealKey(b.first_seal)) || a.code.localeCompare(b.code));
  if (sealed.length) out.get(sealed[0]!.code)!.facts.push(`今日首封最早（${sealText(sealed[0]!.first_seal!)}）`);
  const priced = items.filter((i) => i.pct !== null).sort((a, b) => b.pct! - a.pct! || (b.amount ?? 0) - (a.amount ?? 0) || a.code.localeCompare(b.code));
  const top = priced[0] && priced[0].pct! > 0 ? priced[0] : null;
  if (top) out.get(top.code)!.facts.push("今日涨幅第一");
  if (zts[0]) out.get(zts[0].code)!.roles.push(ROLE_FIRST);
  if (zts[1]) out.get(zts[1].code)!.roles.push(ROLE_SECOND);
  if (top && top.code !== zts[0]?.code) out.get(top.code)!.roles.push(ROLE_LEAD);
  return out;
}

export interface MemberRow {
  code: string; name: string; price: number | null; pct: number | null;
  /** 总市值（元）：名单快照里的总市值 × 现价 ÷ 快照时的价，是估算 */
  total_cap_yuan: number | null;
  float_cap_yuan: number | null; amount_yuan: number | null;
  limit: LimitState; boards: number; board_label: string | null; first_seal: string | null;
  /** 近 N 日涨停次数;null = 这几日的记录没取到,原因见 ThemeMembers.recent_reason */
  recent_limit_ups: number | null; roles: string[]; facts: string[];
}
export interface ThemeMembers {
  ranked: MemberRow[]; others: MemberRow[]; priced: number; total: number;
  /** 近几日涨停次数没取到的原因(这时「近 N 日涨停最多」那条事实不出);取到了是 null */
  recent_reason?: string | null;
}

export function themeMembers(t: ThemeDef, u: Universe, quotes: QuoteMap, ladder: ReadonlyMap<string, LadderInfo> | null, recent: ReadonlyMap<string, number> | null, recentDays: number, recentWhy?: string | null): ThemeMembers {
  const base = t.members.map((sym) => {
    const code = sym.slice(2), q = quotes.get(sym) ?? null, snap = u.stocks[sym] ?? null, lad = ladder?.get(code) ?? null;
    const limit = q ? limitStateOf(q) : null;
    const floatYi = q?.float_cap ?? snap?.[1] ?? null;
    const totalYi = snap && snap[2] !== null ? (q?.price && snap[3] && snap[3] > 0 ? snap[2] * (q.price / snap[3]) : snap[2]) : null;
    return {
      code, name: q?.name || snap?.[0] || code, price: q?.price ?? null, pct: q && q.pct !== null ? roundTo(q.pct, 2) : null,
      total_cap_yuan: totalYi === null ? null : Math.round(totalYi * 1e8), float_cap_yuan: floatYi === null ? null : Math.round(floatYi * 1e8),
      amount_yuan: q && q.amount !== null ? Math.round(q.amount * 1e4) : null,
      limit, boards: limit === "up" ? lad?.boards ?? 0 : 0, board_label: limit === "up" ? lad?.label ?? null : null, first_seal: limit === "up" ? lad?.first_seal ?? null : null,
      recent_limit_ups: recent ? recent.get(code) ?? 0 : null,
    };
  });
  const roles = rolesOf(base.map((b) => ({ code: b.code, pct: b.pct, zt: b.limit === "up", boards: b.boards, first_seal: b.first_seal, recent: b.recent_limit_ups, amount: b.amount_yuan })), recentDays);
  const rows: MemberRow[] = base.map((b) => ({ ...b, ...roles.get(b.code)! }));
  const byPct = (a: MemberRow, b: MemberRow) => (b.pct ?? -999) - (a.pct ?? -999) || a.code.localeCompare(b.code);
  const rank = (r: MemberRow) => (r.roles.includes(ROLE_FIRST) ? 0 : r.roles.includes(ROLE_SECOND) ? 1 : r.roles.includes(ROLE_LEAD) ? 2 : 3);
  return {
    ranked: rows.filter((r) => r.roles.length || r.facts.length).sort((a, b) => rank(a) - rank(b) || b.boards - a.boards || byPct(a, b)),
    others: rows.filter((r) => !r.roles.length && !r.facts.length).sort(byPct),
    priced: rows.filter((r) => r.pct !== null).length, total: rows.length,
    recent_reason: recent ? null : recentWhy || `近 ${recentDays} 日的涨停记录还没取到，「近几日涨停最多」先不判`,
  };
}

// ---------------------------------------------------------------- 最强与分歧

export interface StrongTheme<T> { theme: T; rank_limit_up: number; rank_pct: number; score: number }
const denseRank = <T>(xs: readonly T[], key: (x: T) => number): Map<T, number> => {
  const sorted = [...new Set(xs.map(key))].sort((a, b) => b - a);
  const pos = new Map(sorted.map((v, i) => [v, i + 1]));
  return new Map(xs.map((x) => [x, pos.get(key(x))!]));
};
/** 给人看的「最强」至少要有 2 只涨停：只有一只涨停的题材，涨幅排得再靠前也只是个股行情（2026-12-25 午间「保险概念」1 只涨停排到第三） */
export const STRONG_MIN_LIMIT_UPS = 2;
/** min：涨停不到这么多只的先不排；一个都不够时（刚开盘）照旧全排。开仓打分和回测用的那一份不传 */
export function strongestThemes<T extends { level: number; priced: number; limit_up: number; pct: number | null; code: string }>(stats: readonly T[], top: number, min = 1): StrongTheme<T>[] {
  const all = stats.filter((s) => s.level === 2 && s.priced >= 4 && s.pct !== null && s.limit_up > 0), enough = all.filter((s) => s.limit_up >= min), xs = enough.length ? enough : all;
  const rz = denseRank(xs, (x) => x.limit_up), rp = denseRank(xs, (x) => x.pct!);
  return xs.map((theme) => ({ theme, rank_limit_up: rz.get(theme)!, rank_pct: rp.get(theme)!, score: rz.get(theme)! + rp.get(theme)! }))
    .sort((a, b) => a.score - b.score || b.theme.limit_up - a.theme.limit_up || b.theme.pct! - a.theme.pct! || a.theme.code.localeCompare(b.theme.code))
    .slice(0, top);
}

export const divergenceOf = (s: { up: number; down: number; priced: number }): number | null => (s.priced > 0 ? roundTo(Math.min(s.up, s.down) / s.priced, 4) : null);
export function divergentThemes<T extends { code: string; up: number; down: number; priced: number }>(prevStrong: readonly string[], stats: readonly T[], cfg: WatchConfig["vane"]): { theme: T; divergence: number }[] {
  const by = new Map(stats.map((s) => [s.code, s]));
  return prevStrong.flatMap((code) => {
    const theme = by.get(code), d = theme ? divergenceOf(theme) : null;
    return theme && d !== null && d >= cfg.divergent_min ? [{ theme, divergence: d }] : [];
  }).sort((a, b) => b.divergence - a.divergence || a.theme.code.localeCompare(b.theme.code)).slice(0, cfg.divergent_top);
}

// ---------------------------------------------------------------- 一只票的所属题材

/** 一只票所在的题材里挑一个当「所属题材」：二级题材里等级最高的（并列取涨停家数多的、再取加权涨幅高的），按地区、政策圈的大名单排最后；没有二级题材时用一级 */
export function mainThemeOf(codes: readonly string[], by: ReadonlyMap<string, ThemeStat>): { main: ThemeStat | null; others: ThemeStat[] } {
  const xs = codes.flatMap((c) => { const s = by.get(c); return s ? [s] : []; });
  const order = (a: ThemeStat, b: ThemeStat) => Number(!!a.wide) - Number(!!b.wide) || b.grade - a.grade || b.limit_up - a.limit_up || (b.pct ?? -99) - (a.pct ?? -99) || a.code.localeCompare(b.code);
  const l2 = xs.filter((s) => s.level === 2).sort(order), l1 = xs.filter((s) => s.level === 1).sort(order);
  const main = l2[0] ?? l1[0] ?? null;
  return { main, others: [...l2, ...l1].filter((s) => s !== main) };
}
