/**
 * 事件日历:自选和持仓未来 N 天(默认 30)的公司事件 + 自己台账里到期的裁决点 / 复核 / 待办,排成一条时间轴。
 *
 * 🔴 只列来源给的日期和事实,不打风险分、不排名、不说该怎么做。
 * 🔴 每一行都带来源和取数时间;取不到的写进 gaps,不当成"这段时间没事件"。
 *
 * 来源(都是已接好的端点,不新增数据源):
 *   A 股:next_disclosure(定期报告预约披露日)、em_lockup_expiry(限售解禁)、em_dividend_history(除权除息日)
 *   美股:us_anchor_earnings(Nasdaq 财报日,区分预估日)
 *   港股:目前没有逐只的事件来源 —— 如实写进 gaps
 *   A 股基金 / 债券(1、5 开头的 6 位码):上面三个来源只覆盖股票,不查,写进 gaps
 *   名字:台账里没写名字的,用一次腾讯批量行情补上(取不到就只显示代码)
 *   宏观:macro_calendar(华尔街见闻全球宏观日历,只取最高重要度)
 *   宏观条目的题材:标题和说明按快讯同一套词表做确定性匹配(题材名单 + 最近一个交易日涨停原因里的题材名),
 *     配上那天该题材的涨停只数(和题材页同一份题材线,线名说的是整条线);只说「提到了哪个题材、那天它有几只涨停」,不说会不会涨
 *
 * 盘后预算(stock_prepare.ts):后台在收盘后把自选、持仓里的 A 股股票合起来,每只的预约披露、解禁、分红各取一次(快照按代码存),
 * 宏观日历取未来 90 天存一份。这里读的时候认「这一轮预算开始之后取到的」为新的,所以盘后、夜里、第二天盘中打开都只读缓存;
 * 页面请求里不等上游(calendar_sources.ts):手上旧的先用、一份都没有的写「正在取」,后台补,结果标 stale,页面过几秒再要一次。
 * 刚加的自选在加的那一刻就开始补(warmAnnouncements)。
 */
import { localClock } from "../notify.ts";
import type { LedgerRecord } from "../ledger.ts";
import { fetchEndpoint, ledgerSnapshot, ServiceError, type ServiceContext } from "../service.ts";
import type { Consistency } from "../snapshot.ts";
import { SCHEDULE_TZ, failedNote, quoteCodeOf, symbolOfQuoteKey } from "./schedule.ts";
import { heldFromLedger, MY_STOCK_KINDS } from "./holdings.ts";
import { buildDict, tagItem, type TagDict } from "./news/tag.ts";
import { FILL_TIMEOUT_MS, fillBacklog, fillLater, heldSource, lastFailure } from "./calendar_sources.ts";
import { cachedNames, lastBatchAt, readStockCache, writeStockCache } from "./shortline/stock_cache.ts";
// history.ts → abnormal.ts 又引用本文件:这两个只在取题材线时动态载入,避免模块初始化时的循环引用
import type { LineCount } from "./shortline/theme_line_day.ts";
import { isEventLine } from "./shortline/theme_lines.ts";
import { latestUniverse } from "./shortline/theme_universe.ts";

export type EventKind = "disclosure" | "lockup" | "dividend" | "earnings" | "macro" | "criterion" | "review" | "action";

export interface CalendarEvent {
  date: string;
  kind: EventKind;
  symbol: string | null;
  name: string;
  title: string;
  detail: string[];
  source: string;
  fetched_at: string | null;
  estimated?: boolean;
  /** 台账记录 id(裁决点 / 论点 / 待办) */
  ref?: string;
  /**
   * 只有宏观条目(kind "macro")带,且一定带:标题和说明里提到的题材(最多 4 个,程序按词表匹配),
   * limit_up = 该题材在 CalendarResult.catalyst_date 那天的涨停只数(线名说的是整条线);那天没有涨停或名单没取到 = null
   */
  themes?: { name: string; limit_up: number | null }[];
  /** 只有宏观条目带,且一定带:标题命中 MAJOR_MACRO 关键词(对 A 股短线影响面大的数据和会议) */
  major?: boolean;
}

export interface CalendarResult {
  window: { from: string; to: string; days: number };
  generated_at: string;
  symbols: { symbol: string; name: string; origin: ("自选" | "持有")[] }[];
  events: CalendarEvent[];
  /** 已经过了日子还没处理的:台账里没判的裁决点、没复核的论点、没做的待办;以及过了预约日还没披露的定期报告 */
  overdue: CalendarEvent[];
  gaps: string[];
  /** 宏观条目题材涨停只数说的是哪个交易日;没查宏观、没有宏观条目或那天的涨停名单没取到 = null */
  catalyst_date: string | null;
  /** 有的来源还在取、或用的是旧的而新的正在后台取:页面过几秒再要一次(带 since = 这份的 generated_at 就只认它之后取的) */
  stale?: boolean;
}

interface Ev { field?: string; value?: unknown; period?: string; note?: string; record_key?: string; symbol?: string; fetched_at?: string }
interface Env { status?: string; evidence?: Ev[]; degraded?: string; reason?: string }

export const CN_MAX = 30;
export const DAYS_DEFAULT = 30;
/** 上次取的表多久以内算新(旧了先用、后台补):预约披露表这类每天会变,用几天前的旧表会把已经披露的报告说成「过了预约日还没披露」 */
export const CAL_MAX_AGE_MS = 6 * 3600_000;
const DAYS_MIN = 7;
const DAYS_MAX = 90;

const evsOf = (env: unknown): Ev[] => (env && typeof env === "object" && Array.isArray((env as Env).evidence) ? (env as Env).evidence! : []);
const numOf = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const isDay = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

/** 沪深 1、5 开头的 6 位码是基金(ETF / LOF)或债券,不是股票;预约披露、解禁、分红这几张表只有股票 */
export const isCnFundOrBond = (symbol: string): boolean => /^[15]\d{5}$/.test(symbol);

/** 腾讯批量行情 → 代码到名字(note 形如「宁德时代(sz300750)」) */
export function quoteNames(env: unknown): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of evsOf(env)) {
    const sym = symbolOfQuoteKey(str(e.record_key));
    const name = str(e.note).replace(/\(.*$/, "").trim();
    if (sym && name && !out.has(sym)) out.set(sym, name);
  }
  return out;
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 报告期 → 定期报告名 */
export function reportName(period: string): string {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(period);
  if (!m) return "定期报告";
  return `${m[1]} ${({ "03": "一季报", "06": "半年报", "09": "三季报", "12": "年报" } as Record<string, string>)[m[2]!] ?? "定期报告"}`;
}

const fmtNum = (n: number, digits = 2) => n.toLocaleString("zh-CN", { maximumFractionDigits: digits });
const noteKV = (note: string): Record<string, string> =>
  Object.fromEntries(note.split(/[;；]/).map((s) => s.split("=")).filter((p) => p.length >= 2).map(([k, ...v]) => [k!.trim(), v.join("=").trim()]));

type Named = (symbol: string) => string;

/** A 股预约披露。返回 [窗口内的事件, 已过预约日还没披露的] */
export function disclosureEvents(symbol: string, env: unknown, from: string, to: string, nameOf: Named): { events: CalendarEvent[]; overdue: CalendarEvent[] } {
  const out = { events: [] as CalendarEvent[], overdue: [] as CalendarEvent[] };
  for (const e of evsOf(env)) {
    if (e.field !== "next_report_appoint_date" || !isDay(e.value)) continue;
    const initial = /首次预约\s*(\d{4}-\d{2}-\d{2})/.exec(e.note??"")?.[1];
    const changes=initial&&isDay(initial)&&initial!==e.value?[`${initial<e.value?"推迟":"提前"} · 首次预约 ${initial} → 最新预约 ${e.value}`]:[];
    const ev: CalendarEvent = {
      date: e.value, kind: "disclosure", symbol, name: nameOf(symbol),
      title: `${reportName(str(e.period))}预约披露`,
      detail: [...changes,"预约日可能提前或推迟,以公司公告为准"],
      source: "东方财富 · 定期报告预约披露表", fetched_at: e.fetched_at ?? null,
    };
    // 「过了预约日还没披露」只在取表那天已经过了预约日时才说:预约日当天或更早取的表,看不到当天的披露;取数时间不明也不说
    const fetchedDay = typeof e.fetched_at === "string" && Number.isFinite(Date.parse(e.fetched_at)) ? localClock(new Date(e.fetched_at), SCHEDULE_TZ).day : "";
    if (e.value < from) { if (fetchedDay > e.value) out.overdue.push({ ...ev, title: `${reportName(str(e.period))}已过预约披露日,还没披露`, detail: [...changes,"以公司公告为准;推迟披露会另发公告"] }); }
    else if (e.value <= to) out.events.push(ev);
  }
  return out;
}

/**
 * 限售解禁。只用「实际解禁数量」。
 * ⚠️ 旧缓存里还有 `lockup_shares`(口径不清,不是解禁数量)和按占流通股比例算的 `lockup_ratio_of_total`;
 *    2026-10-10 起端点不再出 lockup_shares、比例改成占总股本(审计第三轮 B2)。这里只用实际解禁数量,新旧缓存都不受影响。
 */
export function lockupEvents(symbol: string, env: unknown, from: string, to: string, nameOf: Named): CalendarEvent[] {
  const out: CalendarEvent[] = [];
  const seen = new Set<string>();
  for (const e of evsOf(env)) {
    if (e.field !== "lockup_able_shares" || !isDay(e.period) || e.period < from || e.period > to) continue;
    const type = str(e.note).replace(/^(待解禁|历史解禁)[:：]/, "");
    const key = `${e.period}|${type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const n = numOf(e.value);
    out.push({
      date: e.period, kind: "lockup", symbol, name: nameOf(symbol), title: "限售股解禁",
      detail: [n == null ? "实际解禁数量:没取到" : `实际解禁 ${fmtNum(n)} 万股`, ...(type ? [`类型:${type}`] : [])],
      source: "东方财富 · 限售解禁", fetched_at: e.fetched_at ?? null,
    });
  }
  return out;
}

/**
 * 除权除息。period 是除权除息日(东财 EX_DIVIDEND_DATE)。
 * 派现是**每 10 股**(东财 PRETAX_BONUS_RMB,与 IMPL_PLAN_PROFILE「10派X元」一致),个股页也按每 10 股显示。
 * 字段名 2026-10-09 起是 `dividend_pretax_per_10_shares`;之前叫 `dividend_pretax_per_share`(名字错、值相同),缓存里的旧名照认。
 */
export function dividendEvents(symbol: string, env: unknown, from: string, to: string, nameOf: Named): CalendarEvent[] {
  const byDay = new Map<string, { cash: number | null; transfer: number | null; bonus: number | null; plan: string; fetched_at: string | null }>();
  for (const e of evsOf(env)) {
    if (!isDay(e.period) || e.period < from || e.period > to) continue;
    const row = byDay.get(e.period) ?? { cash: null, transfer: null, bonus: null, plan: "", fetched_at: e.fetched_at ?? null };
    if (e.field === "dividend_pretax_per_10_shares" || e.field === "dividend_pretax_per_share") row.cash = numOf(e.value);
    else if (e.field === "transfer_per_10_shares") row.transfer = numOf(e.value);
    else if (e.field === "bonus_per_10_shares") row.bonus = numOf(e.value);
    else continue;
    row.plan ||= noteKV(str(e.note))["进度"] ?? "";
    byDay.set(e.period, row);
  }
  return [...byDay.entries()].map(([date, r]) => {
    const parts = [
      r.cash ? `每 10 股派 ${fmtNum(r.cash, 4)} 元(税前)` : "",
      r.bonus ? `每 10 股送 ${fmtNum(r.bonus, 4)} 股` : "",
      r.transfer ? `每 10 股转增 ${fmtNum(r.transfer, 4)} 股` : "",
    ].filter(Boolean);
    return {
      date, kind: "dividend" as const, symbol, name: nameOf(symbol), title: "除权除息日",
      detail: [parts.join(",") || "方案明细没取到", ...(r.plan ? [`进度:${r.plan}`] : [])],
      source: "东方财富 · 分红送转", fetched_at: r.fetched_at,
    };
  });
}

/** 美股财报日。Nasdaq 页面带 * 的是交易所 / Zacks 预估日,不是公司确认日 */
export function earningsEvents(env: unknown, from: string, to: string, nameOf: Named): CalendarEvent[] {
  const out: CalendarEvent[] = [];
  for (const e of evsOf(env)) {
    if (e.field !== "us_anchor_earnings_date" || !isDay(e.value) || e.value < from || e.value > to) continue;
    const symbol = str(e.symbol) || str(e.record_key);
    const estimated = str(e.note).includes("预估日");
    const fiscal = isDay(e.period) ? `财季止 ${e.period}` : "";
    out.push({
      date: e.value, kind: "earnings", symbol, name: nameOf(symbol), title: "财报日",
      detail: [estimated ? "预估日(交易所 / Zacks 口径),不是公司确认的日期" : "Nasdaq 页面日期,是否经公司确认未核实", "日期按美东时间", ...(fiscal ? [fiscal] : [])],
      source: "Nasdaq · 财报日", fetched_at: e.fetched_at ?? null, estimated,
    });
  }
  return out;
}

/**
 * 来源对没有具体时刻的条目统一填 12:02(2026-10-08 实测:活动类条目和 M2、社融这类不定时公布的数据都是 12:02),
 * 写出来会像真的定在中午,所以当成没有时刻。
 */
const MACRO_NO_TIME = new Set(["00:00", "12:02"]);

/**
 * 重大宏观:按国家分开的标题关键词,命中就标 major。固定清单,不打分。
 * 中国:月度经济数据、货币政策、定调会议、证监会;美国:议息、非农、CPI。别的国家的同名数据(如澳洲政策利率)不算。
 * CPI / PPI 只认「同比 / 环比」这种数据条目,「推出 CPI 期货」一类的新闻不算。
 */
export const MAJOR_MACRO: Readonly<Record<string, readonly string[]>> = {
  中国: ["CPI同比", "CPI环比", "PPI同比", "PPI环比", "PMI", "GDP", "社会融资", "社融", "M2", "新增人民币贷款", "进口", "出口", "LPR", "贷款市场报价利率", "降准", "降息",
    "政治局会议", "中央经济工作会议", "国务院常务会议", "国常会", "两会", "全国人大", "全国政协", "证监会"],
  美国: ["FOMC", "议息", "利率决议", "利率决策", "非农就业", "CPI同比", "CPI环比", "美联储主席"],
};

export const isMajorMacro = (country: string, title: string): boolean => (MAJOR_MACRO[country] ?? []).some((w) => title.includes(w));

/** 每条宏观最多配几个题材 */
export const MACRO_THEMES_MAX = 4;

/**
 * 宏观条目里出现了也不说明题材的词:去掉后缀后只剩泛词的(「专用设备」→「专用」)、国名一类,
 * 以及 2026-12-05 拿两个月真实宏观日历核过、只会配到各国例行数据上的(「贸易帐」→贸易、「零售销售」→零售、「银行委员会」→银行、「期货结算所」→期货)。
 */
export const MACRO_THEME_STOP = new Set(["专用", "通用", "其他", "其他电源", "综合", "中国", "美国", "日本", "欧洲", "数据", "服务", "会议", "大会", "交易",
  "贸易", "零售", "银行", "期货"]);
/**
 * 题材名单里多是板块全称(「液冷概念」「光伏设备」「航天装备Ⅱ」),宏观标题里写的是短词(「液冷」「光伏」「航天」)。
 * 去掉这几种后缀当别名一起匹配;去完不足 2 个字或在排除表里的不收。
 */
const ALIAS_SUFFIX = /(?:概念股|概念|板块|产业链|设备|装备|Ⅱ|\(.*\)|（.*）)$/;
export function themeAliases(name: string): string[] {
  const out = [name.trim()];
  let cur = name.trim();
  for (let i = 0; i < 3; i++) {
    const next = cur.replace(ALIAS_SUFFIX, "").trim();
    if (next === cur) break;
    cur = next;
    if (cur.length >= 2 && !out.includes(cur)) out.push(cur);
  }
  return out.filter((t) => !MACRO_THEME_STOP.has(t));
}

/** 那天有涨停的题材名和只数。「回购」「订单」是公司自己的事,不拿来认宏观条目 */
export type ThemeHeat = readonly Pick<LineCount, "tag" | "limit_up">[];

/** 宏观条目的题材词表:题材名单(不含一级行业) + 那天有涨停的题材名,连同去后缀的别名;不认个股 */
export function macroDict(universeThemes: Iterable<string>, up: ThemeHeat | null): TagDict {
  return buildDict({ themes: [...universeThemes, ...(up ?? []).map((t) => t.tag)].flatMap(themeAliases), stocks: [] });
}

/** 题材名(含别名)到涨停只数;别名撞上取大的 */
function heatOf(up: ThemeHeat | null): Map<string, number> {
  const heat = new Map<string, number>();
  for (const t of up ?? []) for (const a of themeAliases(t.tag)) heat.set(a, Math.max(heat.get(a) ?? 0, t.limit_up));
  return heat;
}

/** 给宏观条目配题材和涨停只数(纯函数);非宏观条目原样返回 */
export function tagMacroEvents(events: CalendarEvent[], dict: TagDict, up: ThemeHeat | null): CalendarEvent[] {
  const heat = heatOf(up);
  return events.map((ev) => {
    if (ev.kind !== "macro") return ev;
    const tags = tagItem({ id: "", source: "", also: [], time: "", title: ev.title, content: ev.detail.join("\n"), url: "", important: false, src_themes: [], src_stocks: [] }, dict);
    return { ...ev, themes: tags.themes.slice(0, MACRO_THEMES_MAX).map((t) => ({ name: t.name, limit_up: heat.get(t.name) ?? null })) };
  });
}

/** 宏观日历:只取最高重要度。时间是来源给的北京时间 */
export function macroEvents(env: unknown, from: string, to: string): CalendarEvent[] {
  const out: CalendarEvent[] = [];
  for (const e of evsOf(env)) {
    if (e.field !== "macro_event" || !isDay(e.period) || e.period < from || e.period > to || typeof e.value !== "string" || !e.value.trim()) continue;
    const kv = noteKV(str(e.note));
    const time = /\d{2}:\d{2}/.exec(kv.time ?? "")?.[0];
    out.push({
      date: e.period, kind: "macro", symbol: null, name: kv.country ?? "", title: e.value.trim(),
      detail: [
        ...(time && !MACRO_NO_TIME.has(time) ? [`北京时间 ${time}`] : []),
        ...(kv.forecast ? [`预期 ${kv.forecast}${kv.unit ?? ""}`] : []),
        ...(kv.previous ? [`前值 ${kv.previous}${kv.unit ?? ""}`] : []),
      ],
      source: "华尔街见闻 · 全球宏观日历", fetched_at: e.fetched_at ?? null,
      themes: [], major: isMajorMacro(kv.country ?? "", e.value.trim()),
    });
  }
  return out;
}

/** 台账里自己写的日子:裁决点 / 证伪条件的到期日、论点复核日、待办到期日。只算还没处理的 */
export function ledgerEvents(recs: Record<string, LedgerRecord[]>, from: string, to: string, nameOf: Named): { events: CalendarEvent[]; overdue: CalendarEvent[] } {
  const out = { events: [] as CalendarEvent[], overdue: [] as CalendarEvent[] };
  const push = (ev: CalendarEvent) => {
    if (ev.date < from) out.overdue.push(ev);
    else if (ev.date <= to) out.events.push(ev);
  };
  for (const r of recs.criterion ?? []) {
    if (!isDay(r.due) || (r.status && r.status !== "pending")) continue;
    const sym = str(r.symbol) || null;
    push({
      date: r.due, kind: "criterion", symbol: sym, name: sym ? nameOf(sym) : "",
      title: r.type === "falsifier" ? "证伪条件到期" : "裁决点到期", detail: [str(r.statement)].filter(Boolean),
      source: "我的台账", fetched_at: null, ref: str(r.id),
    });
  }
  for (const r of recs.thesis ?? []) {
    if (!isDay(r.review_by) || (r.status && r.status !== "active")) continue;
    const sym = str(r.symbol) || null;
    push({ date: r.review_by, kind: "review", symbol: sym, name: sym ? nameOf(sym) : "", title: "论点复核日", detail: [str(r.title)].filter(Boolean), source: "我的台账", fetched_at: null, ref: str(r.id) });
  }
  for (const r of recs.action ?? []) {
    if (!isDay(r.due) || (r.status && r.status !== "open")) continue;
    const sym = str(r.symbol) || null;
    push({ date: r.due, kind: "action", symbol: sym, name: sym ? nameOf(sym) : "", title: "待办到期", detail: [str(r.title)].filter(Boolean), source: "我的台账", fetched_at: null, ref: str(r.id) });
  }
  return out;
}

const KIND_ORDER: EventKind[] = ["criterion", "review", "action", "disclosure", "earnings", "dividend", "lockup", "macro"];
export const sortEvents = (a: CalendarEvent, b: CalendarEvent) =>
  a.date.localeCompare(b.date) || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || String(a.symbol ?? "").localeCompare(String(b.symbol ?? ""));

/**
 * 公告类读数(预约披露、解禁、分红)能用多旧的快照:平时 6 小时;最近一轮盘后预算之后取到的都算新的
 * (预算一天一轮,覆盖到第二天收盘后的下一轮)。
 */
export function calMaxAge(ctx: ServiceContext, now: Date): number {
  const batch = lastBatchAt(ctx, now.getTime());
  return batch === null ? CAL_MAX_AGE_MS : Math.max(CAL_MAX_AGE_MS, now.getTime() - batch);
}

/** 宏观日历在个股缓存里的那一份:未来一段的最高重要度条目(还没配题材) */
export interface MacroFile { from: string; to: string; events: CalendarEvent[] }
/** 宏观日历端点自己只许缓存 30 分钟 */
const MACRO_LIVE_MS = 30 * 60_000;
export const MACRO_PREPARE_DAYS = 90;

/** 缓存的那份宏观日历盖得住这段窗口、而且够新,就从里面挑;否则 null */
export function macroFromCache(ctx: ServiceContext, from: string, to: string, now: Date): CalendarEvent[] | null {
  const f = readStockCache<MacroFile>(ctx, null, "macro");
  if (!f || !f.value || !Array.isArray(f.value.events) || f.value.from > from || f.value.to < to) return null;
  const batch = lastBatchAt(ctx, now.getTime());
  const fresh = now.getTime() - f.at < MACRO_LIVE_MS || (batch !== null && f.at >= batch);
  return fresh ? f.value.events.filter((e) => e.date >= from && e.date <= to) : null;
}

/** 取一段宏观日历(最高重要度);取到了且比缓存那份盖得更远或那份旧了,就存进缓存 */
export async function fetchMacro(ctx: ServiceContext, from: string, to: string, consistency: Consistency, signal: AbortSignal, now = new Date()): Promise<{ events: CalendarEvent[] } | { failed: string }> {
  let env: unknown;
  try {
    env = (await fetchEndpoint(ctx, { endpoint: "macro_calendar", args: { start: from, end: to, min_importance: 3 }, consistency, signal })).envelope;
  } catch (e) {
    if (signal.aborted) throw e;
    return { failed: e instanceof Error ? e.message : String(e) };
  }
  if (!env || (env as Env).status === "failed") return { failed: failedNote(env) };
  const events = macroEvents(env, from, to);
  const old = readStockCache<MacroFile>(ctx, null, "macro");
  if (!old || old.value?.to <= to || old.value?.from !== from || now.getTime() - old.at >= MACRO_LIVE_MS) {
    try { writeStockCache(ctx, null, "macro", { from, to, events } satisfies MacroFile, now.getTime()); } catch { /* 写不了下次照常现取 */ }
  }
  return { events };
}

/** 存着的那份宏观日历里落在窗口内的条目,不管新旧(窗口开头得在它的范围里);盖到哪天、什么时候取的一起给 */
function macroHeld(ctx: ServiceContext, from: string, to: string): { events: CalendarEvent[]; to: string; at: number } | null {
  const f = readStockCache<MacroFile>(ctx, null, "macro");
  if (!f?.value || !Array.isArray(f.value.events) || f.value.from > from || f.value.to < from) return null;
  return { events: f.value.events.filter((e) => e.date >= from && e.date <= to), to: f.value.to, at: f.at };
}

/**
 * 最近一个交易日哪些题材有涨停、各几只:今天是交易日就先看今天(盘前还没有就回退上一个交易日),不是就看上一个交易日。
 * 只读现成的(和个股档案同一份名单,linesInHand),没有就后台取。`pending` = 正在取。
 */
export async function latestThemeHeat(ctx: ServiceContext, today: string, signal: AbortSignal, now = new Date()): Promise<{ date: string | null; up: ThemeHeat | null; gap: string | null; pending: boolean }> {
  const [{ tradeWindow }, { linesInHand }, { LINE_DAYS, lineCounts }] = await Promise.all([import("./shortline/history.ts"), import("./shortline/stock_dossier.ts"), import("./shortline/theme_line_day.ts")]);
  const { window, targetPresent } = await tradeWindow(ctx, today, LINE_DAYS + 1, signal), before = window.slice(0, -1);
  const windows = [...(targetPresent || !before.length ? [window.slice(-LINE_DAYS)] : []), ...(before.length ? [before.slice(-LINE_DAYS)] : [])];
  let reason = "", pending = false;
  for (const days of windows) {
    const { got, pending: filling } = await linesInHand(ctx, days, today, now);
    // 手上有就用:盘中这份在后台换新,不为它让页面追着要
    if (!("why" in got)) return { date: got.date, up: lineCounts(got).filter((t) => !isEventLine(t.tag)), gap: null, pending };
    pending ||= filling;
    if (!filling) reason = got.why;
  }
  return { date: null, up: null, pending, gap: pending ? "题材的涨停只数:正在取,宏观条目提到的题材先不带数" : `题材的涨停只数:没取到(${reason || "没取到"}),宏观条目提到的题材不带数` };
}

const CN_SOURCES = [["next_disclosure", "预约披露"], ["em_lockup_expiry", "限售解禁"], ["em_dividend_history", "分红送转"]] as const;
const isCnStock = (s: string) => /^\d{6}$/.test(s) && !isCnFundOrBond(s);

/** 刚加的自选:公告三张表在后台先取上,打开日历时多半已经有了。只看代码,不记谁加的;不等 */
export function warmAnnouncements(ctx: ServiceContext, symbols: readonly string[], now = new Date()): void {
  const since = now.getTime() - calMaxAge(ctx, now);
  // 一次导入几百只的不全排进去:日历一次也只查前 CN_MAX 只,剩下的盘后预算会取
  if (fillBacklog() >= CN_MAX * CN_SOURCES.length) return;
  for (const symbol of symbols.filter(isCnStock).slice(0, CN_MAX)) for (const [endpoint] of CN_SOURCES) void heldSource(ctx, { endpoint, symbol }, since).catch(() => undefined);
}

/** 只为显示补的名字:取到过的任何一份都能用 */
const NAME_KEEP_MS = 30 * 86_400_000;

/**
 * `days` 看多少天;`refresh=1` 重新取:马上回手上的、标 stale,后台全部重取;
 * `since=<上一份的 generated_at>` 只把那一刻以后取的当新的(点了「重新取数」之后接着要,就这样知道取完没有)。
 */
export async function eventCalendar(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal, now = new Date()): Promise<CalendarResult> {
  const daysRaw = Number(query.days ?? DAYS_DEFAULT);
  const days = Number.isInteger(daysRaw) ? Math.min(DAYS_MAX, Math.max(DAYS_MIN, daysRaw)) : DAYS_DEFAULT;
  const asked = query.since === undefined ? 0 : Date.parse(query.since);
  if (!Number.isFinite(asked)) throw new ServiceError("bad_query", "since 要写成一个时刻");
  /** 这一刻以后取的才算新;forced = 用户点过「重新取数」的时刻 */
  const forced = query.refresh === "1" ? now.getTime() : Math.min(asked, now.getTime());
  const since = now.getTime() - calMaxAge(ctx, now);
  let stale = false;
  const from = localClock(now, SCHEDULE_TZ).day;
  const to = addDays(from, days);

  const snap = await ledgerSnapshot(ctx, [...MY_STOCK_KINDS, "criterion", "thesis", "action"]);
  const recs = snap.records;
  const symbols = new Map<string, { symbol: string; name: string; origin: ("自选" | "持有")[] }>();
  // 持有排在前面:A 股只查前 CN_MAX 只时,先保证持有的。持有 = 交易流水重放后还持有的(含还没迁成流水的旧持有记录)
  const held: { symbol?: unknown; name?: unknown }[] = heldFromLedger(recs, snap.issues);
  for (const [rows, label] of [[held, "持有"], [recs.watch ?? [], "自选"]] as const) {
    for (const r of rows) {
      const s = str(r.symbol);
      if (!s) continue;
      const cur = symbols.get(s) ?? { symbol: s, name: "", origin: [] };
      cur.name ||= str(r.name);
      if (!cur.origin.includes(label)) cur.origin.push(label);
      symbols.set(s, cur);
    }
  }
  const nameOf: Named = (s) => symbols.get(s)?.name ?? "";
  const list = [...symbols.values()];
  // 台账里没写名字的:后台预算时存的名字表、找股票的全市场名单;都没有才在后台取一次批量行情。名字只是显示用,没有就先显示代码
  if (list.some((s) => !s.name)) {
    const known = cachedNames(ctx);
    for (const s of list) if (!s.name && known[s.symbol]) s.name = known[s.symbol]!;
  }
  if (list.some((s) => !s.name && /^\d{6}$/.test(s.symbol))) {
    const { indexedNames } = await import("./symbol_index.ts");
    const known = indexedNames(ctx);
    for (const s of list) if (!s.name) s.name = known.get(s.symbol) ?? "";
  }
  const nameless = list.filter((s) => !s.name);
  if (nameless.length) {
    const r = await heldSource(ctx, { endpoint: "tx_quotes_batch", args: { codes: nameless.map((s) => quoteCodeOf(s.symbol)) } }, now.getTime() - NAME_KEEP_MS);
    const names = quoteNames(r.envelope);
    for (const s of nameless) s.name = names.get(s.symbol) ?? "";
    stale ||= r.pending;
  }
  const cnAll = list.filter((s) => /^\d{6}$/.test(s.symbol));
  const cn = cnAll.filter((s) => isCnStock(s.symbol));
  const us = list.filter((s) => /^[A-Z]/.test(s.symbol));
  const checkedCn = cn.slice(0, CN_MAX);

  const events: CalendarEvent[] = [];
  const overdue: CalendarEvent[] = [];
  const gaps: string[] = [];
  const label = (s: string) => (nameOf(s) ? `${nameOf(s)} ${s}` : s);
  const waiting = new Set<string>();
  for (const s of checkedCn) {
    for (const [endpoint, what] of CN_SOURCES) {
      const r = await heldSource(ctx, { endpoint, symbol: s.symbol }, since, forced);
      stale ||= r.pending;
      if (r.envelope === undefined) {
        if (r.pending) waiting.add(s.symbol);
        else gaps.push(`${label(s.symbol)} ${what}:没取到${r.reason ? `(${r.reason})` : ""}`);
        continue;
      }
      if (endpoint === "next_disclosure") {
        const d = disclosureEvents(s.symbol, r.envelope, from, to, nameOf);
        events.push(...d.events);
        // 「过了预约日还没披露」只按够新的表说:旧表看不到这几天的披露
        if (Date.parse(r.fetched_at ?? "") >= since) overdue.push(...d.overdue);
      } else events.push(...(endpoint === "em_lockup_expiry" ? lockupEvents : dividendEvents)(s.symbol, r.envelope, from, to, nameOf));
    }
  }
  // 只写只数:这一句会随页面内容给 AI,不能带出哪几只是持仓
  if (waiting.size) gaps.push(`还有 ${waiting.size} 只股票的预约披露、解禁、分红正在取,取到就补上`);
  if (us.length) {
    const tickers = us.map((s) => s.symbol);
    const r = await heldSource(ctx, { endpoint: "us_anchor_earnings", args: { tickers: tickers.join(",") } }, since, forced);
    stale ||= r.pending;
    if (r.envelope === undefined) gaps.push(r.pending ? "美股财报日:正在取,取到就补上" : `美股财报日:没取到${r.reason ? `(${r.reason})` : ""}`);
    else {
      const got = new Set(evsOf(r.envelope).filter((e) => e.field === "us_anchor_earnings_date").map((e) => str(e.symbol) || str(e.record_key)));
      for (const t of tickers) if (!got.has(t)) gaps.push(`${label(t)} 财报日:没取到`);
      events.push(...earningsEvents(r.envelope, from, to, nameOf));
    }
  }
  let catalystDate: string | null = null;
  if (query.macro !== "0") {
    const held = macroHeld(ctx, from, to);
    const fresh = held && held.at >= forced && macroFromCache(ctx, from, to, now) !== null;
    if (!fresh) {
      const key = `macro|${ctx.dataRoot}|${from}`;
      const pending = fillLater(key, async () => {
        const got = await fetchMacro(ctx, from, addDays(from, MACRO_PREPARE_DAYS), { mode: "fresh" }, AbortSignal.timeout(FILL_TIMEOUT_MS));
        return "failed" in got ? got.failed : null;
      }, forced);
      stale ||= pending;
      const why = lastFailure(key) ? `(${lastFailure(key)})` : "";
      if (!held) gaps.push(pending ? "宏观日历:正在取,取到就补上" : `宏观日历:没取到${why}`);
      else if (held.to < to) gaps.push(pending ? `宏观日历:${held.to} 以后的正在取,取到就补上` : `宏观日历:${held.to} 以后的没取到${why}`);
    }
    if (held?.events.length) {
      const heat = await latestThemeHeat(ctx, from, signal, now);
      if (heat.gap) gaps.push(heat.gap);
      stale ||= heat.pending;
      catalystDate = heat.date;
      const uni = latestUniverse(ctx.dataRoot);
      const dict = macroDict((uni?.themes ?? []).filter((t) => t.kind !== "industry1").map((t) => t.name), heat.up);
      events.push(...tagMacroEvents(held.events, dict, heat.up));
    }
  }
  if (signal.aborted) throw signal.reason ?? new Error("aborted");

  if (cn.length > checkedCn.length) gaps.push(`A 股只查了前 ${CN_MAX} 只（持有优先），另有 ${cn.length - checkedCn.length} 只没查`);
  // 基金、债券、港股本来就没有逐只事件来源，不算没取到：页面按 symbols 自己写明（lib/calendar.ts 的 uncoveredSymbols）

  const led = ledgerEvents(recs, from, to, nameOf);
  events.push(...led.events);
  overdue.push(...led.overdue);
  events.sort(sortEvents);
  overdue.sort(sortEvents);
  gaps.sort();
  return { window: { from, to, days }, generated_at: now.toISOString(), symbols: list, events, overdue, gaps, catalyst_date: catalystDate, ...(stale ? { stale: true } : {}) };
}
