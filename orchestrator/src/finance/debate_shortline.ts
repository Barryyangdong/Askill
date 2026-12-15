/**
 * 多空辩论的「短线档案」:给辩论资料包补上做短线的人真正看的那些读数,并把中长线资料压成摘要。
 *
 * 四块,都按这只票、按资料日(不晚于最近一个交易日)取,每条带证据编号、资料日期,数字是数值、能被数字复核核到:
 *   - shortline_stock   这只票:近 20 个交易日涨停记录与连板、最近一次涨停的封板细节、当日换手 / 成交额 / 量比 / 振幅 / 板型、
 *                       按日 K 推算的跌停与冲板回落、按交易所规则推算的异常波动接近度、异动存档、监管类公告标题
 *   - shortline_theme   位置:所属题材当天的涨停家数、排名、最高板、状态,它在题材里按板数 / 首封时间排第几,题材近 5 日轮动
 *   - shortline_dragon  资金:近 20 个交易日龙虎榜(上榜理由、买卖合计净额、机构 / 游资净额、认得出的游资席位)
 *   - shortline_market  大环境:涨停 / 炸板 / 跌停家数、晋级率、最高板、昨日涨停今日表现、情绪指数与档位,以及近 5 日走向
 *
 * 数据全部复用已有的视图和端点(个股短线档案 stock_shortline 的公共部分、情绪历史、情绪四项、题材树、题材轮动、
 * 战法页的开仓读数面板、异动接近度的规则推算),不另写一套计算。取不到的写原因进缺口,不写成 0。
 *
 * 🔴 个人数据边界:只用全市场公开读数。档案只取公共部分(全市场扫描的异动),不并入任何人自己的盯盘异动;
 *    不读持仓、成交、成本、自选,也不带「这只在谁的自选里」这类来源标记。
 * 🔴 不写方向、不写预测:这里只把已经发生的读数摆出来;怎么论证由提示词约束,合规 gate 照常查产出。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { localClock } from "../notify.ts";
import type { DebateDossierArgs, DebateDossierEnvelope, DebateDossierParts } from "../plugin.ts";
import { fetchEndpoint, safePath, type ServiceContext } from "../service.ts";
import { BOARD_RULES, boardOf, critRatio, proximity, type Bar, type Proximity } from "./abnormal.ts";
import { readRawDoc } from "./candidates.ts";
import { SCHEDULE_TZ, failedNote } from "./schedule.ts";
import { gateRead } from "./shortline/open_gate.ts";
import { DEFAULT_WATCH_CONFIG } from "./shortline/watch_config.ts";
import type { DossierTheme, StockDossier } from "./contract/stock.ts";

/** 短线档案四块的名字(资料包里的小标题、页面「可信度」的来源名) */
export const SHORTLINE_BLOCKS = ["shortline_stock", "shortline_theme", "shortline_dragon", "shortline_market"] as const;
/** 短线档案整体最多等这么久;到点没取到的块写进缺口(测试、评测可调) */
export const shortlineLimits = { deadlineMs: 90_000 };
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

type Ev = { id: string; field: string; value: string | number; unit?: string; period: string; record_key?: string; source?: string; note?: string };
type Block = { script: string; evidence: Ev[] };

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const r2 = (x: number) => Math.round(x * 100) / 100;
const pct2 = (x: number) => r2(x * 100);
const mmdd = (d: string) => d.slice(5);

/** 证据编号:同一只票、同一字段、同一限定、同一天、同一个值 → 同一个编号(重取一遍编号不变) */
export function shortlineEvidenceId(symbol: string, field: string, recordKey: string, period: string, value: unknown): string {
  return `ev-sl-${crypto.createHash("sha1").update(JSON.stringify([symbol, field, recordKey, period, value])).digest("hex").slice(0, 12)}`;
}

/** 一块里往里加证据的小工具:值是 null / 空串就不加(取不到不写 0) */
function blockOf(script: string, symbol: string) {
  const evidence: Ev[] = [];
  const add = (field: string, value: string | number | null | undefined, period: string, o: { unit?: string; key?: string; source?: string; note?: string } = {}) => {
    if (value === null || value === undefined || (typeof value === "string" && !value.trim()) || (typeof value === "number" && !Number.isFinite(value))) return;
    evidence.push({
      id: shortlineEvidenceId(symbol, field, o.key ?? "", period, value), field, value, period,
      ...(o.unit ? { unit: o.unit } : {}), ...(o.key ? { record_key: o.key } : {}), ...(o.source ? { source: o.source } : {}), ...(o.note ? { note: o.note } : {}),
    });
  };
  return { block: { script, evidence } as Block, add };
}

// ---------------------------------------------------------------- 原料的形状(从信封里抠)

export interface QuoteFacts { period: string; price: number | null; last_close: number | null; open: number | null; high: number | null; low: number | null;
  change_pct: number | null; turnover_rate: number | null; amount_wan: number | null; volume_ratio: number | null; limit_up: number | null; limit_down: number | null;
  float_cap_yi: number | null; name: string }

/** tx_quote 信封 → 当日行情要用的几项 */
export function quoteFacts(env: DebateDossierEnvelope | undefined, symbol: string): QuoteFacts | null {
  const rows = (env?.evidence ?? []) as { field?: unknown; value?: unknown; period?: unknown; record_key?: unknown }[];
  const mine = rows.filter((e) => !e.record_key || str(e.record_key) === symbol);
  if (!mine.length || env?.status === "failed") return null;
  const v = (f: string) => num(mine.find((e) => e.field === f)?.value);
  const period = str(mine.find((e) => e.field === "price")?.period);
  if (!DAY_RE.test(period)) return null;
  return { period, price: v("price"), last_close: v("last_close"), open: v("open"), high: v("high"), low: v("low"), change_pct: v("change_pct"),
    turnover_rate: v("turnover_rate"), amount_wan: v("turnover_amount"), volume_ratio: v("volume_ratio"), limit_up: v("limit_up_price"), limit_down: v("limit_down_price"),
    float_cap_yi: v("float_market_cap"), name: str(mine.find((e) => e.field === "security_name")?.value) };
}

/** 当日板型:只在收在涨停价时判(价格按分比较,容 0.005 元):一字 / T 字 / 换手板 */
export function boardShape(q: QuoteFacts): string | null {
  const { open, high, low, price, limit_up } = q;
  if (open === null || high === null || low === null || price === null || limit_up === null) return null;
  const at = (x: number) => Math.abs(x - limit_up) < 0.005;
  if (!at(price)) return null;
  if (at(open) && at(high) && at(low)) return "一字板（开盘、最高、最低、收盘都在涨停价）";
  if (at(open) && !at(low)) return "T 字板（开盘在涨停价，盘中打开过，收回涨停价）";
  return "换手板（不是开盘即封）";
}

export interface DayBar { date: string; open: number; high: number; low: number; close: number; volume: number | null }
/** tx_kline 信封落盘的整表 → 日 K(前复权,升序) */
export function dayBars(ctx: Pick<ServiceContext, "dataRoot">, env: unknown, outDir: string): DayBar[] {
  const evs = env && typeof env === "object" && Array.isArray((env as { evidence?: unknown }).evidence) ? (env as { evidence: { raw_ref?: unknown }[] }).evidence : [];
  const ref = evs.map((e) => str(e.raw_ref)).find((r) => r.startsWith("raw/extracted_"));
  const doc = ref ? readRawDoc(ctx, outDir, ref) as { rows?: unknown } | null : null;
  const by = new Map<string, DayBar>();
  for (const r of (Array.isArray(doc?.rows) ? doc!.rows : []) as Record<string, unknown>[]) {
    const date = str(r?.date);
    const [open, high, low, close] = [num(r?.open), num(r?.high), num(r?.low), num(r?.close)];
    if (!DAY_RE.test(date) || !open || !high || !low || !close) continue;
    by.set(date, { date, open, high, low, close, volume: num(r?.volume) });
  }
  return [...by.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** 这只的涨跌幅限制(%):主板 10、创业板 / 科创板 20、北交所 30(主板 ST 2026-07-06 起也是 10) */
export function limitPctOf(symbol: string): number | null {
  const b = boardOf(symbol);
  return b === "sh_main" || b === "sz_main" ? 10 : b === "star" || b === "chinext" ? 20 : b === "bse" ? 30 : null;
}

/** 按日 K 推算窗口里的跌停日和冲板回落日(最高摸到涨停附近、收盘没封住、又不在涨停池里)。涨跌停按涨跌幅近似判断 */
export function barMarks(bars: DayBar[], window: string[], limitUpDays: Set<string>, limit: number) {
  const at = new Map(bars.map((b, i) => [b.date, i]));
  const down: string[] = [], touched: string[] = [];
  const edge = limit - 0.3;
  for (const day of window) {
    const i = at.get(day);
    if (i === undefined || i === 0) continue;
    const b = bars[i]!, prev = bars[i - 1]!.close;
    const chg = (b.close / prev - 1) * 100, hi = (b.high / prev - 1) * 100;
    if (chg <= -edge && Math.abs(b.close - b.low) < 1e-6) down.push(day);
    else if (hi >= edge && chg < edge && !limitUpDays.has(day)) touched.push(day);
  }
  return { down, touched };
}

// ---------------------------------------------------------------- 四块的拼装(纯函数,测试直接喂)

export interface StockBlockInput {
  symbol: string;
  dossier: StockDossier | null;
  dossierWhy?: string;
  quote: QuoteFacts | null;
  bars: DayBar[];
  barsWhy?: string;
  abnormal: Proximity | { error: string } | null;
  /** 公告列表里和异动、监管有关的标题(日期 + 标题) */
  notices: { period: string; title: string }[];
}

export function stockBlock(inp: StockBlockInput): { block: Block; gaps: string[] } {
  const { symbol, dossier: d, quote: q } = inp;
  const { block, add } = blockOf("shortline_stock", symbol);
  const gaps: string[] = [];
  const POOL = "东财涨停池（连板天梯）";
  if (!d) gaps.push(`短线档案：近 20 个交易日涨停记录没取到（${inp.dossierWhy ?? "没取到"}）`);
  else {
    const first = d.window[0] ?? d.date;
    const span = `${first}~${d.date}`;
    const missing = d.days.filter((x) => x.missing).length;
    add("近20个交易日涨停次数", d.limit_up_count, span, { unit: "次", source: POOL, ...(missing ? { note: `另有 ${missing} 天涨停池没取到，那几天在不在池里不知道` } : {}) });
    const hits = d.days.filter((x) => x.limit_up);
    if (hits.length) add("近20个交易日涨停日期", hits.map((x) => `${mmdd(x.date)}(${x.label ?? `${x.boards ?? "?"}板`})`).join("、"), span, { source: POOL });
    const today = d.days[d.days.length - 1];
    if (today && !today.missing) {
      if (today.limit_up) add("当日连板数", today.boards, d.date, { unit: "板", source: POOL, ...(today.label ? { note: `东财标签「${today.label}」` } : {}) });
      else add("当日是否在涨停池", "不在", d.date, { source: POOL });
    }
    const last = d.last_limit_up;
    if (last) {
      const k = mmdd(last.date);
      const ago = d.window.length - 1 - d.window.indexOf(last.date);
      if (last.date !== d.date) add("距最近一次涨停的交易日数", ago, d.date, { unit: "天", source: POOL, note: `最近一次涨停在 ${last.date}` });
      add("最近一次涨停的板数", last.boards, last.date, { unit: "板", key: k, source: POOL, ...(last.label ? { note: `东财标签「${last.label}」` } : {}) });
      add("最近一次涨停的首次封板时间", last.first_seal, last.date, { key: k, source: POOL });
      add("最近一次涨停的最后封板时间", last.last_seal, last.date, { key: k, source: POOL });
      add("最近一次涨停的开板次数", last.broken_times, last.date, { unit: "次", key: k, source: POOL });
      if (last.seal_fund !== null) add("最近一次涨停的收盘封单额", r2(last.seal_fund / 1e8), last.date, { unit: "亿元", key: k, source: POOL });
      if (last.reason) add("最近一次涨停的原因（源站编辑归因）", last.reason.slice(0, 80), last.date, { key: k, source: "同花顺涨停揭秘 / 问财", note: "市场叙事，不是核验过的因果" });
      if (last.date === q?.period && last.seal_fund !== null && q.amount_wan) {
        add("封成比（收盘封单额 ÷ 当日成交额）", r2(last.seal_fund / (q.amount_wan * 1e4)), last.date, { unit: "倍", key: k, source: "按封单额与当日成交额算", note: `${r2(last.seal_fund / 1e8)} 亿 ÷ ${r2(q.amount_wan / 1e4)} 亿` });
      }
      if (last.date === q?.period && last.seal_fund !== null && q.float_cap_yi) {
        add("封单占流通市值", r2((last.seal_fund / 1e8 / q.float_cap_yi) * 100), last.date, { unit: "%", key: k, source: "按封单额与流通市值算" });
      }
    }
    for (const a of d.alerts.slice(0, 6)) add("盘中异动记录", `${a.kind}：${a.msg}`.slice(0, 90), a.date, { key: `${mmdd(a.date)} ${a.ts.slice(0, 5)}`, source: "全市场盯盘扫描存档" });
    for (const g of d.gaps) if (/涨停池|题材树/.test(g)) gaps.push(`短线档案：${g}`);
  }
  // 当日行情
  if (!q) gaps.push("短线档案：当日行情没取到，换手、量比、振幅、板型都没有");
  else {
    const src = "腾讯行情";
    if (d && q.period !== d.date) gaps.push(`短线档案：行情日（${q.period}）和涨停池的资料日（${d.date}）不是同一天，当日读数各按各的日子`);
    add("当日涨跌幅", q.change_pct, q.period, { unit: "%", source: src });
    add("当日换手率", q.turnover_rate, q.period, { unit: "%", source: src });
    if (q.amount_wan !== null) add("当日成交额", r2(q.amount_wan / 1e4), q.period, { unit: "亿元", source: src });
    add("当日量比", q.volume_ratio, q.period, { unit: "倍", source: src });
    if (q.high !== null && q.low !== null && q.last_close) add("当日振幅", r2(((q.high - q.low) / q.last_close) * 100), q.period, { unit: "%", source: "按最高、最低、昨收算", note: `(${q.high}−${q.low})÷${q.last_close}` });
    if (q.float_cap_yi !== null) add("流通市值", r2(q.float_cap_yi), q.period, { unit: "亿元", source: src });
    const shape = boardShape(q);
    if (shape) add("当日板型", shape, q.period, { source: "按开高低收与涨停价判断" });
    else if (q.limit_up !== null && q.high !== null && Math.abs(q.high - q.limit_up) < 0.005 && q.price !== null && q.price < q.limit_up) add("当日板型", "摸到涨停价、收盘没封住", q.period, { source: "按开高低收与涨停价判断" });
  }
  // 日 K 推算
  const limit = limitPctOf(symbol);
  if (!inp.bars.length) gaps.push(`短线档案：日 K 没取到（${inp.barsWhy ?? "没取到"}），近 5 日涨跌、跌停与冲板回落没有`);
  else if (d && limit !== null) {
    const marks = barMarks(inp.bars, d.window, new Set(d.days.filter((x) => x.limit_up).map((x) => x.date)), limit);
    const span = `${d.window[0] ?? d.date}~${d.date}`;
    const src = "日 K 推算（前复权，涨跌停按涨跌幅近似）";
    add("近20个交易日跌停次数", marks.down.length, span, { unit: "次", source: src });
    if (marks.down.length) add("近20个交易日跌停日期", marks.down.map(mmdd).join("、"), span, { source: src });
    add("近20个交易日冲板回落次数（摸到涨停附近、没进涨停池）", marks.touched.length, span, { unit: "次", source: src });
    if (marks.touched.length) add("近20个交易日冲板回落日期", marks.touched.map(mmdd).join("、"), span, { source: src });
    const at = new Map(inp.bars.map((b, i) => [b.date, i]));
    const tail = d.window.slice(-5);
    for (const day of tail) {
      const i = at.get(day);
      if (i === undefined || i === 0) continue;
      const b = inp.bars[i]!, prev = inp.bars[i - 1]!.close;
      add("日涨跌幅", r2((b.close / prev - 1) * 100), day, { unit: "%", key: mmdd(day), source: "日 K" });
      if (b.volume !== null) add("日成交量", Math.round(b.volume), day, { unit: "手", key: mmdd(day), source: "日 K" });
    }
    const i0 = at.get(d.window[0] ?? ""), i1 = at.get(d.date);
    if (i0 !== undefined && i1 !== undefined && i0 > 0) add("近20个交易日累计涨跌幅", r2((inp.bars[i1]!.close / inp.bars[i0 - 1]!.close - 1) * 100), span, { unit: "%", source: "日 K（前复权）" });
    const i5 = at.get(tail[0] ?? "");
    if (i5 !== undefined && i1 !== undefined && i5 > 0) add("近5个交易日累计涨跌幅", r2((inp.bars[i1]!.close / inp.bars[i5 - 1]!.close - 1) * 100), `${tail[0]}~${d.date}`, { unit: "%", source: "日 K（前复权）" });
  }
  // 交易所口径的异常波动(按规则推算)
  const rule = boardOf(symbol);
  const ab = inp.abnormal;
  if (!ab || "error" in ab) gaps.push(`短线档案：异常波动接近度没算出来（${ab && "error" in ab ? ab.error : "日 K 或基准指数没取到"}）`);
  else if (rule) {
    const R = BOARD_RULES[rule];
    const src = `按交易所规则推算（基准 ${R.index.label}），以交易所公告为准`;
    const side = (c: { up: number | null; down: number | null }) => (c.up !== null && c.down !== null ? (Math.abs(c.up) >= Math.abs(c.down) ? c.up : c.down) : c.up ?? c.down);
    add("3个交易日累计偏离值", side(ab.abnormal), ab.as_of, { unit: "%", source: src, note: `异常波动标准 ±${R.abn}%` });
    add("10个交易日累计偏离值", side(ab.severe10), ab.as_of, { unit: "%", source: src, note: `严重异常波动标准 +${R.sev10[0]}% / ${R.sev10[1]}%` });
    add("30个交易日累计偏离值", side(ab.severe30), ab.as_of, { unit: "%", source: src, note: `严重异常波动标准 +${R.sev30[0]}% / ${R.sev30[1]}%` });
    add("离最近一条异常波动标准的比例", r2(Math.max(critRatio(ab.abnormal), critRatio(ab.severe10), critRatio(ab.severe30)) * 100), ab.as_of, { unit: "%", source: src, note: "100% = 达到" });
    add("近10个交易日同向异常波动次数（向上）", ab.same_dir.up, ab.as_of, { unit: "次", source: src, note: `第 ${ab.same_dir.need} 次构成严重异常波动` });
    if (ab.recent.length) add("近30个交易日按规则推算达到过的标准", ab.recent.slice(-4).map((t) => `${mmdd(t.date)} ${t.kind === "severe" ? "严重异常波动" : "异常波动"}（${t.dir === "up" ? "向上" : "向下"}）`).join("；"), ab.as_of, { source: src });
  }
  for (const n of inp.notices.slice(0, 5)) add("异动 / 监管类公告标题", n.title.slice(0, 60), n.period, { source: "巨潮公告列表" });
  return { block, gaps };
}

/** 题材事件树原始成员(带首封时间):`cn_shortline_themes` 信封 → tag → 成员 */
export interface RawThemeMember { code: string; boards: number; label: string | null; first_seal: string | null; broken_times: number | null }
export interface RawTheme { tag: string; limit_up: number; highest: number; broken: number | null; limit_down: number | null; prev_members: number | null; prev_still_up: number | null;
  continuation_rate: number | null; state: string | null; members: RawThemeMember[] }
export function rawThemes(env: unknown, day: string): Map<string, RawTheme> | null {
  const res = (env as { status?: unknown; extra?: { result?: { date?: unknown; tree?: { available?: unknown; themes?: unknown } } } } | undefined);
  const r = res?.extra?.result;
  if (!res || res.status === "failed" || !r?.tree || r.tree.available === false || (typeof r.date === "string" && r.date !== day)) return null;
  const out = new Map<string, RawTheme>();
  for (const t of Array.isArray(r.tree.themes) ? r.tree.themes as Record<string, unknown>[] : []) {
    const tag = str(t?.tag);
    if (!tag) continue;
    const members = (Array.isArray(t.members) ? t.members as Record<string, unknown>[] : []).flatMap((m) => {
      const code = /(\d{6})/.exec(str(m?.code))?.[1];
      return code ? [{ code, boards: num(m.boards) ?? 1, label: str(m.label) || str(m.zt_stat) || null, first_seal: str(m.first_seal) || null, broken_times: num(m.broken_times) }] : [];
    });
    out.set(tag, { tag, limit_up: num(t.limit_up) ?? members.length, highest: num(t.highest) ?? 0, broken: num(t.broken), limit_down: num(t.limit_down),
      prev_members: num(t.prev_members), prev_still_up: num(t.prev_still_up), continuation_rate: num(t.continuation_rate), state: str(t.state) || null, members });
  }
  return out;
}

export interface RotationTheme { tag: string; series: (number | null)[]; ranks: (number | null)[]; streak: number | null; top3_days: number | null; status: string | null }
export function rotationOf(env: unknown, day: string): { dates: string[]; themes: Map<string, RotationTheme> } | null {
  const res = env as { status?: unknown; extra?: { result?: { date?: unknown; rotation?: { available?: unknown; dates?: unknown; themes?: unknown } } } } | undefined;
  const r = res?.extra?.result;
  if (!res || res.status === "failed" || !r?.rotation || r.rotation.available === false || (typeof r.date === "string" && r.date !== day)) return null;
  const dates = (Array.isArray(r.rotation.dates) ? r.rotation.dates : []).filter((x): x is string => typeof x === "string" && DAY_RE.test(x));
  const themes = new Map<string, RotationTheme>();
  for (const t of Array.isArray(r.rotation.themes) ? r.rotation.themes as Record<string, unknown>[] : []) {
    const tag = str(t?.tag);
    if (!tag) continue;
    const arr = (v: unknown) => (Array.isArray(v) ? v.map((x) => num(x)) : []);
    themes.set(tag, { tag, series: arr(t.series), ranks: arr(t.ranks), streak: num(t.streak), top3_days: num(t.top3_days), status: str(t.status) || null });
  }
  return { dates, themes };
}

/** 一只在题材成员里按板数、按首封时间各排第几(1 起;并列按板数时写并列几只) */
export function memberRank(members: RawThemeMember[], symbol: string): { by_boards: number; tied: number; by_seal: number | null; of: number } | null {
  const me = members.find((m) => m.code === symbol);
  if (!me) return null;
  const higher = members.filter((m) => m.boards > me.boards).length;
  const tied = members.filter((m) => m.boards === me.boards).length;
  const sealed = members.filter((m) => m.first_seal).sort((a, b) => (a.first_seal! < b.first_seal! ? -1 : a.first_seal! > b.first_seal! ? 1 : 0));
  const at = me.first_seal ? sealed.findIndex((m) => m.code === symbol) : -1;
  return { by_boards: higher + 1, tied, by_seal: at >= 0 ? at + 1 : null, of: members.length };
}

const sealText = (s: string | null) => (s && /^\d{5,6}$/.test(s) ? `${s.padStart(6, "0").slice(0, 2)}:${s.padStart(6, "0").slice(2, 4)}:${s.padStart(6, "0").slice(4, 6)}` : s);

/**
 * 个股档案只看题材树的前十来个题材,冷门题材里的票在那里找不到位置。这里用列全的题材树补:
 * 它是成员的题材,或者它最近一次涨停原因里的题材;排名按涨停家数(并列按最高板、树里顺序)
 */
export function positionsFromRaw(raw: Map<string, RawTheme>, symbol: string, tags: readonly string[]): DossierTheme[] {
  const all = [...raw.values()];
  const order = all.map((t, i) => ({ t, i })).sort((a, b) => b.t.limit_up - a.t.limit_up || b.t.highest - a.t.highest || a.i - b.i);
  const rankOf = new Map(order.map((x, r) => [x.t.tag, r + 1]));
  const wanted = new Set(tags);
  const out: DossierTheme[] = [];
  for (const t of all) {
    const m = t.members.find((x) => x.code === symbol);
    if (!m && !wanted.has(t.tag)) continue;
    out.push({ tag: t.tag, limit_up: t.limit_up, rank: rankOf.get(t.tag)!, of: all.length, highest: t.highest, state: t.state,
      member: m ? { boards: m.boards, label: m.label ?? `${m.boards}板` } : null, is_top: !!m && m.boards >= t.highest });
  }
  return out.sort((a, b) => Number(!!b.member) - Number(!!a.member) || a.rank - b.rank);
}

/** 最近一次涨停原因里的题材标签(源站给的标签,没有就按「+」拆原因串) */
const lastTagsOf = (d: StockDossier) => {
  const l = d.last_limit_up;
  return l ? (l.tags.length ? l.tags : (l.reason ?? "").split("+").map((t) => t.trim()).filter(Boolean)) : [];
};

/**
 * 档案里没找到位置时,从列全的题材树里挑:先找它是涨停成员的那天(资料日优先,其次最近一次涨停那天),
 * 都不是成员再按涨停原因里的题材在资料日找。返回用的那天和最多两个题材
 */
export function fallbackPositions(d: StockDossier, rawByDay: Map<string, Map<string, RawTheme>>, symbol: string): { day: string; themes: DossierTheme[] } | null {
  if (!d.last_limit_up) return null;
  const days = [...new Set([d.date, d.last_limit_up.date])];
  const at = days.map((day) => ({ day, themes: rawByDay.get(day) ? positionsFromRaw(rawByDay.get(day)!, symbol, lastTagsOf(d)).slice(0, 2) : [] }));
  return at.find((x) => x.themes.some((t) => t.member)) ?? at.find((x) => x.themes.length) ?? null;
}

export function themeBlock(symbol: string, d: StockDossier | null, rawByDay: Map<string, Map<string, RawTheme>> | null, rotation: ReturnType<typeof rotationOf>, why: { themes?: string; rotation?: string } = {}): { block: Block; gaps: string[] } {
  const { block, add } = blockOf("shortline_theme", symbol);
  const gaps: string[] = [];
  if (!d) { gaps.push("短线档案：题材位置没取到（个股档案没取到）"); return { block, gaps }; }
  let themes: DossierTheme[] = d.themes.slice(0, 2);
  let day = d.theme_date;
  // 档案里没找到:用列全的题材树补,先看资料日,再看最近一次涨停那天
  if (!themes.length && rawByDay) {
    const got = fallbackPositions(d, rawByDay, symbol);
    if (got) ({ themes, day } = got);
  }
  if (!themes.length) {
    gaps.push(d.last_limit_up ? `短线档案：${d.date} 和最近一次涨停那天（${d.last_limit_up.date}）的题材事件树里都找不到它所属的题材${why.themes ? `（列全的题材树没取到：${why.themes}）` : ""}` : "短线档案：近 20 个交易日没涨停，题材事件树里没有它的位置");
    return { block, gaps };
  }
  if (day !== d.date) gaps.push(`短线档案：${d.date} 的题材树里已经没有它的题材，题材位置用的是它最近一次涨停那天（${day}）的`);
  const raw = rawByDay?.get(day) ?? null;
  const SRC = "题材事件树（按涨停原因归组）";
  for (const t of themes) {
    const k = t.tag;
    add("题材当日涨停家数", t.limit_up, day, { unit: "家", key: k, source: SRC });
    // 当天一只涨停都没有的题材,排名没有意义,不写
    if (t.limit_up > 0) add("题材按涨停家数的排名", t.rank, day, { unit: "名", key: k, source: SRC, note: `当天共 ${t.of} 个题材` });
    add("题材最高板", t.highest, day, { unit: "板", key: k, source: SRC });
    add("题材状态", t.state, day, { key: k, source: SRC });
    add("它在题材里", t.member ? `${t.member.label}${t.is_top ? "，是题材最高板（并列也算）" : ""}` : "当天不在这个题材的涨停成员里", day, { key: k, source: SRC });
    const r = raw?.get(t.tag);
    if (r) {
      const rank = memberRank(r.members, symbol);
      if (rank) {
        add("题材内按板数排第几", rank.by_boards, day, { unit: "名", key: k, source: SRC, note: `同板数 ${rank.tied} 只，题材涨停 ${rank.of} 只` });
        if (rank.by_seal !== null) add("题材内按首次封板时间排第几", rank.by_seal, day, { unit: "名", key: k, source: SRC, note: "1 = 题材里最先封板" });
      }
      add("题材内开板过的涨停股", r.broken, day, { unit: "只", key: k, source: SRC });
      add("题材内跌停家数", r.limit_down, day, { unit: "家", key: k, source: SRC });
      if (r.prev_members) {
        add("前一交易日该题材涨停家数", r.prev_members, day, { unit: "家", key: k, source: SRC });
        add("前一交易日该题材涨停股今日仍涨停", r.prev_still_up, day, { unit: "家", key: k, source: SRC });
        if (r.continuation_rate !== null) add("题材延续率（前一日涨停股今日仍涨停的比例）", pct2(r.continuation_rate), day, { unit: "%", key: k, source: SRC });
      }
      const first = [...r.members].filter((m) => m.first_seal).sort((a, b) => (a.first_seal! < b.first_seal! ? -1 : 1))[0];
      if (first) add("题材最早封板时间", sealText(first.first_seal), day, { key: k, source: SRC });
    } else if (why.themes !== undefined) gaps.push(`短线档案：${day} 题材树明细没取到（${why.themes}），题材内排名没有`);
    const rt = rotation?.themes.get(t.tag);
    if (rotation && rt) {
      const dates = rotation.dates;
      dates.forEach((dd, i) => {
        const n = rt.series[i];
        if (n === null || n === undefined) return;
        add("题材日涨停家数", n, dd, { unit: "家", key: `${k} ${mmdd(dd)}`, source: "题材轮动", ...(rt.ranks[i] ? { note: `当天第 ${rt.ranks[i]} 名` } : {}) });
      });
      const end = dates[dates.length - 1] ?? day;
      add("题材连续有涨停的天数", rt.streak, end, { unit: "天", key: k, source: "题材轮动" });
      add("近5日题材进前三的天数", rt.top3_days, end, { unit: "天", key: k, source: "题材轮动" });
      add("题材轮动状态", rt.status, end, { key: k, source: "题材轮动" });
    } else if (rotation) gaps.push(`短线档案：题材轮动里没有「${k}」（同义不同名的题材分开算）`);
  }
  if (!rotation && why.rotation !== undefined) gaps.push(`短线档案：题材轮动没取到（${why.rotation}）`);
  return { block, gaps };
}

export function dragonBlock(symbol: string, d: StockDossier | null): { block: Block; gaps: string[] } {
  const { block, add } = blockOf("shortline_dragon", symbol);
  const gaps: string[] = [];
  if (!d) { gaps.push("短线档案：龙虎榜没取到（个股档案没取到）"); return { block, gaps }; }
  const unverified = d.gaps.find((g) => /龙虎榜/.test(g));
  if (unverified) gaps.push(`短线档案：${unverified}`);
  const span = `${d.window[0] ?? d.date}~${d.date}`;
  const SRC = "东财龙虎榜公开披露";
  const days = [...new Set(d.dragon.map((x) => x.date))];
  if (!unverified) add("近20个交易日上龙虎榜天数", days.length, span, { unit: "天", source: SRC });
  else add("近20个交易日上龙虎榜天数（已核验的日子）", days.length, span, { unit: "天", source: SRC, note: "没核验的日子不算在内，那几天上没上榜不知道" });
  const yi = (v: number | null) => (v === null ? null : r2(v / 1e8));
  for (const x of d.dragon.slice(0, 6)) {
    const k = `${mmdd(x.date)}${x.span && x.span > 1 ? ` ${x.span}日榜` : ""}`;
    add("上榜理由", x.board.slice(0, 50), x.date, { key: k, source: SRC });
    add("上榜买卖席位合计净额", yi(x.total_net), x.date, { unit: "亿元", key: k, source: SRC });
    add("机构专用席位净额", yi(x.institution_net), x.date, { unit: "亿元", key: k, source: SRC });
    add("认得出的游资席位合计净额", yi(x.hot_net), x.date, { unit: "亿元", key: k, source: SRC, note: "游资按公开营业部标签样本认，认不出的不算" });
    for (const s of x.hot.slice(0, 3)) add("游资席位净额", yi(s.net), x.date, { unit: "亿元", key: `${k} ${s.name}`, source: SRC });
  }
  return { block, gaps };
}

export interface Tier { date: string; index: number; tier: string; from: "panel" | "readings"; used?: string }

/**
 * 面板里没有这天时的情绪指数:把资料包里的当日读数按开仓读数同一套公式(open_gate.ts 的 gateRead,默认配置)折算。
 * 读数对应:涨停家数、炸板率(炸板 ÷(涨停 + 炸板))、连板晋级率(整体)、昨日涨停溢价(昨日涨停股今日中位涨跌幅)、上涨占比、跌停家数。
 * 和面板的口径差在来源:面板按通达信日线自算,这里用东财池子的计数;有数的分项权重不到一半就不出分(同一条规则)。
 */
export function readingsTier(date: string, counts: MarketInput["counts"], emotion: MarketInput["emotion"], breadth: MarketInput["breadth"]): Tier | null {
  const zb = counts && counts.limit_up !== null && counts.broken !== null && counts.limit_up + counts.broken > 0 ? r2((counts.broken / (counts.limit_up + counts.broken)) * 100) : null;
  const all = breadth ? breadth.up + breadth.down + breadth.flat : 0;
  const readings = {
    zt_count: counts?.limit_up ?? null, zb_rate: zb, promote_rate: emotion?.promote_all === null || emotion?.promote_all === undefined ? null : pct2(emotion.promote_all),
    zt_premium: emotion?.yzt_median ?? null, up_ratio: breadth && all ? r2((breadth.up / all) * 100) : null, dt_count: counts?.limit_down ?? null,
  };
  const read = gateRead(readings, DEFAULT_WATCH_CONFIG.gate);
  if (read.score === null || !read.band_label) return null;
  const used = read.items.filter((i) => i.score !== null).map((i) => `${i.label} ${i.raw}${i.unit}`).join("、");
  return { date, index: read.score, tier: read.band_label, from: "readings", used };
}

/** 战法面板算好了这天没有:只读面板的 meta.json(没有面板、或没有这天就不去起 Python) */
export function panelHasDay(ctx: Pick<ServiceContext, "dataRoot">, day: string): boolean {
  try {
    const meta = JSON.parse(fs.readFileSync(safePath(ctx, "tactics", "panel", "meta.json"), "utf8")) as { day_info?: Record<string, unknown> };
    return !!meta.day_info && Object.hasOwn(meta.day_info, day);
  } catch { return false; }
}

export interface MarketDay { date: string; values: Record<string, number | null>; status: string }
export interface MarketInput {
  date: string;
  intraday: boolean;
  counts: { limit_up: number | null; broken: number | null; limit_down: number | null } | null;
  countsWhy?: string;
  emotion: Record<string, number | null> | null;
  emotionWhy?: string;
  series: MarketDay[];
  seriesWhy?: string;
  /** from:panel = 战法面板(和战法页同一份);readings = 面板里没有这天,用本块的当日读数按同一公式现算 */
  tiers: Tier[];
  tiersWhy?: string;
  breadth: { up: number; down: number; flat: number } | null;
  breadthWhy?: string;
}

export function marketBlock(symbol: string, m: MarketInput): { block: Block; gaps: string[] } {
  const { block, add } = blockOf("shortline_market", symbol);
  const gaps: string[] = [];
  const D = m.date;
  if (m.intraday) gaps.push(`短线档案：大环境是 ${D} 盘中读数，收盘前还会变`);
  if (m.counts) {
    add("全市场涨停家数", m.counts.limit_up, D, { unit: "家", source: "东财打板三池" });
    add("全市场炸板家数", m.counts.broken, D, { unit: "家", source: "东财打板三池" });
    add("全市场跌停家数", m.counts.limit_down, D, { unit: "家", source: "东财打板三池" });
    if (m.counts.limit_up !== null && m.counts.broken !== null && m.counts.limit_up + m.counts.broken > 0) {
      add("炸板率（炸板 ÷（涨停 + 炸板））", r2((m.counts.broken / (m.counts.limit_up + m.counts.broken)) * 100), D, { unit: "%", source: "按打板三池计数算" });
    }
  } else gaps.push(`短线档案：${D} 涨停 / 炸板 / 跌停家数没取到（${m.countsWhy ?? "没取到"}）`);
  if (m.emotion) {
    const e = m.emotion;
    const S = "情绪四项（东财池子）";
    add("连板晋级率（整体）", e.promote_all === null || e.promote_all === undefined ? null : pct2(e.promote_all), D, { unit: "%", source: S });
    add("1进2晋级率", e.promote_1 === null || e.promote_1 === undefined ? null : pct2(e.promote_1), D, { unit: "%", source: S });
    add("2进3晋级率", e.promote_2 === null || e.promote_2 === undefined ? null : pct2(e.promote_2), D, { unit: "%", source: S });
    add("最高连板", e.highest ?? null, D, { unit: "板", source: S });
    add("昨日涨停股今日平均涨跌幅", e.yzt_avg ?? null, D, { unit: "%", source: S });
    add("昨日涨停股今日中位涨跌幅", e.yzt_median ?? null, D, { unit: "%", source: S });
    add("昨日涨停股今日翻红率", e.yzt_positive === null || e.yzt_positive === undefined ? null : pct2(e.yzt_positive), D, { unit: "%", source: S });
    add("昨日连板股今日中位涨跌幅", e.consec_median ?? null, D, { unit: "%", source: S });
  } else gaps.push(`短线档案：${D} 晋级率与昨日涨停表现没取到（${m.emotionWhy ?? "没取到"}）`);
  if (m.breadth) {
    const all = m.breadth.up + m.breadth.down + m.breadth.flat;
    add("全市场上涨家数", m.breadth.up, D, { unit: "家", source: "东财涨跌分布合计" });
    add("全市场下跌家数", m.breadth.down, D, { unit: "家", source: "东财涨跌分布合计" });
    if (all) add("上涨占比", r2((m.breadth.up / all) * 100), D, { unit: "%", source: "按涨跌分布算", note: `${m.breadth.up}÷${all}` });
  } else if (m.breadthWhy) gaps.push(`短线档案：${D} 涨跌家数没取到（${m.breadthWhy}）`);
  const tierToday = m.tiers.find((t) => t.date === D);
  if (tierToday) add("情绪指数", tierToday.index, D, { unit: "分", source: tierToday.from === "panel" ? "开仓读数面板（默认配置）" : "开仓读数同一公式（默认配置），用上面的当日读数现算",
    note: `五档：${tierToday.tier}；${tierToday.from === "readings" && tierToday.used ? `用了${tierToday.used}；` : ""}固定公式折算的已发生盘面` });
  else gaps.push(`短线档案：${D} 情绪指数与档位没有（${m.tiersWhy ?? "面板里没有这天"}）`);
  // 近 5 日走向
  const LABEL: [string, string, string, (v: number) => number][] = [
    ["limit_up", "涨停家数", "家", (v) => v], ["highest_board", "最高连板", "板", (v) => v], ["broken_rate", "炸板率", "%", pct2],
    ["money_effect", "昨日涨停股中位涨跌幅", "%", (v) => v], ["promotion_1to2", "1进2晋级率", "%", pct2], ["deep_loss", "跌超5%家数", "家", (v) => v],
  ];
  if (!m.series.length) gaps.push(`短线档案：近 5 日情绪走向没取到（${m.seriesWhy ?? "没取到"}）`);
  for (const row of m.series) {
    if (row.status === "missing") continue;
    for (const [key, label, unit, f] of LABEL) {
      const v = row.values[key];
      if (v !== null && v !== undefined) add(`近5日·${label}`, r2(f(v)), row.date, { unit, key: mmdd(row.date), source: "情绪历史" });
    }
  }
  const missing = m.series.filter((r) => r.status === "missing").map((r) => r.date);
  if (missing.length) gaps.push(`短线档案：近 5 日里 ${missing.map(mmdd).join("、")} 的情绪读数没取到`);
  for (const t of m.tiers) if (t.date !== D) add("近5日·情绪指数", t.index, t.date, { unit: "分", key: mmdd(t.date), source: t.from === "panel" ? "开仓读数面板" : "开仓读数同一公式现算", note: `五档：${t.tier}` });
  return { block, gaps };
}

// ---------------------------------------------------------------- 已有资料的压缩(中长线资料压到摘要)

const FIN_FIELDS: Record<string, string> = { revenue_cum: "营业收入（累计）", net_profit_parent_cum: "归母净利润（累计）", net_profit_deducted_cum: "扣非净利润（累计）" };

/** 财务:只留最近一期的营收、归母、扣非和上年同期,再加程序算的同比(带算式) */
export function shrinkFinancials(env: DebateDossierEnvelope, symbol: string): DebateDossierEnvelope {
  const rows = (env.evidence ?? []) as Record<string, unknown>[];
  const periods = [...new Set(rows.map((e) => str(e.period)).filter((p) => DAY_RE.test(p)))].sort();
  const latest = periods[periods.length - 1];
  if (!latest) return env;
  const prior = `${Number(latest.slice(0, 4)) - 1}${latest.slice(4)}`;
  const keep = rows.filter((e) => FIN_FIELDS[str(e.field)] && (e.period === latest || e.period === prior)).map((e) => ({ ...e, note: undefined }));
  const extra: Ev[] = [];
  for (const f of Object.keys(FIN_FIELDS)) {
    const a = num(rows.find((e) => e.field === f && e.period === latest)?.value), b = num(rows.find((e) => e.field === f && e.period === prior)?.value);
    if (a === null || b === null || b === 0) continue;
    const yoy = r2((a / b - 1) * 100 * (b < 0 ? -1 : 1));
    extra.push({ id: shortlineEvidenceId(symbol, `${f}_yoy`, "", latest, yoy), field: `${FIN_FIELDS[f]}同比`, value: yoy, unit: "%", period: latest, source: "按最近一期与上年同期累计值算",
      note: `(${r2(a / 1e8)}亿÷${r2(b / 1e8)}亿−1)${b < 0 ? "，上年同期为负，按绝对值方向调整" : ""}` });
  }
  return { ...env, evidence: [...keep, ...extra] };
}

/** 技术指标:只留收盘、5/10/20/60 日均线、RSI6、MACD 柱,口径说明只留第一条 */
export function shrinkIndicators(env: DebateDossierEnvelope): DebateDossierEnvelope {
  const want = ["ind_close", "ind_ma5", "ind_ma10", "ind_ma20", "ind_ma60", "ind_rsi6", "ind_macd_hist"];
  const rows = ((env.evidence ?? []) as Record<string, unknown>[]).filter((e) => want.includes(str(e.field)));
  return { ...env, evidence: rows.map((e, i) => (i ? { ...e, note: undefined } : e)) };
}

const NOTICE_KEY = /异常波动|严重异常|风险提示|关注函|问询函|监管函|警示函|立案|处罚|停牌|复牌|减持|股份变动|业绩预告|业绩快报|重组|购买资产|诉讼/;
const REGULATORY = /异常波动|严重异常|关注函|问询函|监管函|警示函|立案|处罚|风险提示/;
/** 公告:标题列表,关键公告排前面,最多 12 条;去掉链接(正文摘录另有一块,链接在那里) */
export function shrinkAnnouncements(env: DebateDossierEnvelope): DebateDossierEnvelope {
  const rows = ((env.evidence ?? []) as Record<string, unknown>[]).filter((e) => e.field === "announcement_title");
  const key = rows.filter((e) => NOTICE_KEY.test(str(e.value)));
  const rest = rows.filter((e) => !NOTICE_KEY.test(str(e.value)));
  return { ...env, evidence: [...key, ...rest].slice(0, 12).map((e) => ({ ...e, note: undefined })) };
}
export function regulatoryNotices(env: DebateDossierEnvelope | undefined, upTo: string): { period: string; title: string }[] {
  return ((env?.evidence ?? []) as Record<string, unknown>[])
    .filter((e) => e.field === "announcement_title" && REGULATORY.test(str(e.value)) && str(e.period) <= upTo)
    .map((e) => ({ period: str(e.period), title: str(e.value) }));
}

/** 个股新闻:最多 12 条,只留标题、日期和出处链接(record_key) */
export function shrinkNews(env: DebateDossierEnvelope): DebateDossierEnvelope {
  const rows = (env.evidence ?? []) as Record<string, unknown>[];
  return { ...env, evidence: rows.slice(0, 12).map((e) => ({ ...e, note: undefined })) };
}

/** 行情:每条都重复的说明和抓取时点只留第一条(换手、成交额、量比在短线档案里另有一份,这里照留,编号不同但值相同) */
export function shrinkQuote(env: DebateDossierEnvelope): DebateDossierEnvelope {
  const rows = (env.evidence ?? []) as Record<string, unknown>[];
  return { ...env, evidence: rows.map((e, i) => (i ? { ...e, note: undefined, as_of: undefined } : e)) };
}

/** 所属板块:最多 15 个 */
export function shrinkConcepts(env: DebateDossierEnvelope): DebateDossierEnvelope {
  const rows = (env.evidence ?? []) as Record<string, unknown>[];
  return { ...env, evidence: rows.slice(0, 16) };
}

/** 资料包里各块的顺序:短线档案在前,中长线资料在后 */
export const DOSSIER_ORDER = [...SHORTLINE_BLOCKS, "tx_quote", "em_stock_news", "sina_stock_news", "cninfo_announcements", "document_*", "em_concept_blocks", "fetch_financials", "fetch_profile", "indicators_cn"];
const orderOf = (script: string) => {
  for (const [i, k] of DOSSIER_ORDER.entries()) if (k.endsWith("*") ? script.startsWith(k.slice(0, -1)) : k === script) return i;
  return DOSSIER_ORDER.length;
};

// ---------------------------------------------------------------- 取数

const isFailed = (env: unknown) => !env || typeof env !== "object" || (env as { status?: unknown }).status === "failed";
const why = (e: unknown) => (e instanceof Error ? e.message.slice(0, 60) : String(e).slice(0, 60));
/** 在 signal 断开时放弃等待(底下的取数自己限时) */
function until<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error("没在时限内取到"));
  return new Promise<T>((resolve, reject) => {
    const off = () => reject(new Error("没在时限内取到"));
    signal.addEventListener("abort", off, { once: true });
    p.then((v) => { signal.removeEventListener("abort", off); resolve(v); }, (e) => { signal.removeEventListener("abort", off); reject(e); });
  });
}
type Settled<T> = { ok: true; value: T } | { ok: false; why: string };
const settle = <T>(p: Promise<T>, signal: AbortSignal): Promise<Settled<T>> => until(p, signal).then((value) => ({ ok: true as const, value }), (e) => ({ ok: false as const, why: why(e) }));

async function klineOf(ctx: ServiceContext, code: string, count: number, signal: AbortSignal) {
  const r = await fetchEndpoint(ctx, { endpoint: "tx_kline", symbol: code, args: { count }, consistency: { mode: "prefer_cache", max_age_ms: 10 * 60_000 }, signal });
  if (isFailed(r.envelope)) throw new Error(failedNote(r.envelope) || "没取到");
  return dayBars(ctx, r.envelope, r.out_dir);
}

/** 情绪四项信封 → 要用的几项(晋级率是小数) */
export function emotionOf(env: unknown, day: string): Record<string, number | null> | null {
  if (isFailed(env)) return null;
  const rows = ((env as { evidence?: unknown[] }).evidence ?? []) as { field?: unknown; record_key?: unknown; value?: unknown; period?: unknown }[];
  const pick = (f: string, k: string | null = null) => num(rows.find((e) => e.field === f && (k === null ? !e.record_key : e.record_key === k) && (!e.period || e.period === day))?.value);
  const out = { promote_all: pick("promotion_rate", "整体"), promote_1: pick("promotion_rate", "1进2"), promote_2: pick("promotion_rate", "2进3"), highest: pick("ladder_highest"),
    yzt_avg: pick("money_effect_avg_ret"), yzt_median: pick("money_effect_median_ret"), yzt_positive: pick("money_effect_positive_rate"), consec_median: pick("consec_premium_median_ret") };
  return Object.values(out).some((v) => v !== null) ? out : null;
}
/** 打板三池信封 → 三个计数 */
export function countsOf(env: unknown, day: string) {
  if (isFailed(env)) return null;
  const rows = ((env as { evidence?: unknown[] }).evidence ?? []) as { field?: unknown; value?: unknown; period?: unknown }[];
  const pick = (f: string) => num(rows.find((e) => e.field === f && (!e.period || e.period === day))?.value);
  const out = { limit_up: pick("limit_up_count"), broken: pick("break_board_count"), limit_down: pick("limit_down_count") };
  return out.limit_up === null && out.broken === null && out.limit_down === null ? null : out;
}
/** 涨跌分布信封 → 全市场涨 / 跌 / 平家数(分布合计口径);日期不是 day 就不用 */
export function breadthOf(env: unknown, day: string) {
  if (isFailed(env)) return null;
  const rows = ((env as { evidence?: unknown[] }).evidence ?? []) as { field?: unknown; record_key?: unknown; value?: unknown; period?: unknown }[];
  let up = 0, down = 0, flat = 0, n = 0;
  for (const e of rows) {
    if (e.field !== "market_dist_count" || e.period !== day) continue;
    const k = Number(/^dist\|(-?\d+)$/.exec(str(e.record_key))?.[1]);
    const v = num(e.value);
    if (!Number.isFinite(k) || v === null) continue;
    n++;
    if (k > 0) up += v; else if (k < 0) down += v; else flat += v;
  }
  return n ? { up, down, flat } : null;
}

/** 插件的 debateDossier:短线档案和端点同时取,端点取完后压缩中长线资料、把四块排在最前 */
export async function shortlineDebateDossier(args: DebateDossierArgs): Promise<DebateDossierParts> {
  const { ctx, symbol, signal, now } = args;
  const limit = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(shortlineLimits.deadlineMs)]);
  const { stockShortline, resolveWindow } = await import("./shortline/stock_dossier.ts");
  const { dailySeries } = await import("./shortline/history.ts");
  const { emotionTierOf } = await import("./tactics.ts");
  const clock = localClock(now, SCHEDULE_TZ);
  const today = clock.day;

  // 资料日:不晚于今天的最近一个交易日(和个股档案同一个窗口)
  const winP = resolveWindow(ctx, {}, today, limit);
  const dossierP = winP.then(() => stockShortline(ctx, { symbol }, limit, now));
  const board = boardOf(symbol);
  const barsP = klineOf(ctx, symbol, 80, limit);
  const abnormalP = board && board !== "bse"
    ? Promise.all([barsP, klineOf(ctx, BOARD_RULES[board].index.code, 100, limit)]).then(([s, i]) => {
      const toBar = (b: DayBar): Bar => ({ date: b.date, close: b.close });
      const listedInRange = s.length < 80 && (s[0]?.date ?? "") > (i[0]?.date ?? "");
      return proximity(s.map(toBar), i.map(toBar), BOARD_RULES[board], { listedInRange });
    })
    : Promise.resolve({ error: board === "bse" ? "北交所的基准指数取不到，没算" : "认不出板块" } as { error: string });
  // 列全的题材树(top 200):档案里的题材日,以及资料日和最近一次涨停那天(档案没找到位置时补)
  const rawThemesP = dossierP.then(async (d) => {
    const days = [...new Set([d.theme_date, d.date, ...(d.last_limit_up ? [d.last_limit_up.date] : [])])];
    const got = await Promise.all(days.map(async (day) => {
      const r = await fetchEndpoint(ctx, { endpoint: "cn_shortline_themes", args: { date: day, top: 200 }, consistency: { mode: "prefer_cache" }, signal: limit });
      const m = rawThemes(r.envelope, day);
      if (!m) throw new Error(failedNote(r.envelope) || "没算出来");
      return [day, m] as const;
    }));
    return new Map(got);
  });
  // 题材轮动一律截至资料日(断板那天题材还在不在也要看得到),并点名它所属的题材:冷门题材不在前几名里也列出
  const rotationArgsP = Promise.all([dossierP, rawThemesP.catch(() => null)]).then(([d, rawByDay]) => {
    let tags = d.themes.map((t) => t.tag);
    if (!tags.length && rawByDay) tags = fallbackPositions(d, rawByDay, symbol)?.themes.map((t) => t.tag) ?? [];
    return { day: d.date, tags: [...new Set(tags)].slice(0, 2) };
  });
  const rotationP = rotationArgsP.then(async ({ day, tags }) => {
    const r = await fetchEndpoint(ctx, { endpoint: "cn_shortline_theme_rotation", args: { date: day, days: 5, ...(tags.length ? { tags } : {}) }, consistency: { mode: "prefer_cache" }, signal: limit });
    const x = rotationOf(r.envelope, day);
    if (!x) throw new Error(failedNote(r.envelope) || "没算出来");
    return x;
  });
  const dateP = winP.then((w) => w.date);
  const countsP = dateP.then(async (day) => {
    const r = await fetchEndpoint(ctx, { endpoint: "em_limit_up_sentiment", args: { date: day.replaceAll("-", "") }, consistency: { mode: "prefer_cache", max_age_ms: 60_000 }, signal: limit });
    const c = countsOf(r.envelope, day);
    if (!c) throw new Error(failedNote(r.envelope) || "没取到");
    return c;
  });
  const emotionP = dateP.then(async (day) => {
    const r = await fetchEndpoint(ctx, { endpoint: "cn_shortline_emotion", args: { date: day }, consistency: { mode: "prefer_cache", max_age_ms: 60_000 }, signal: limit });
    const e = emotionOf(r.envelope, day);
    if (!e) throw new Error(failedNote(r.envelope) || "没取到");
    return e;
  });
  const seriesP = dateP.then(async (day) => (await dailySeries(ctx, day, 5, false, limit, now)).series.map((s) => ({ date: s.date, values: s.values, status: s.status })));
  // 情绪指数:面板里有的日子用面板(和战法页同一份),一天一天来、不同时起几个 Python;
  // 资料日面板里没有(网站上面板还没建好、或当天还没补到)就用本块的当日读数按同一公式现算
  const tiersP = Promise.all([seriesP.catch(() => [] as MarketDay[]), dateP]).then(async ([rows, day]) => {
    const out: Tier[] = [];
    const days = [...new Set([...rows.map((r) => r.date), day])].sort();
    for (const d of days) {
      if (limit.aborted || !panelHasDay(ctx, d)) continue;
      const t = await emotionTierOf(ctx, d, limit);
      if ("index" in t) out.push({ date: d, index: t.index, tier: t.tier, from: "panel" });
    }
    if (!out.some((t) => t.date === day)) {
      const [c, e, b] = await Promise.all([countsP.catch(() => null), emotionP.catch(() => null), breadthP.catch(() => null)]);
      const t = readingsTier(day, c, e, b);
      if (t) out.push(t);
    }
    if (!out.length) throw new Error(panelHasDay(ctx, day) ? "面板这天的读数不够，情绪指数没出分" : "战法面板里没有这天，当日读数也不够折算");
    return out.sort((a, b) => a.date.localeCompare(b.date));
  });
  const breadthP = dateP.then(async (day) => {
    const r = await fetchEndpoint(ctx, { endpoint: "em_market_breadth", consistency: { mode: "prefer_cache", max_age_ms: 60_000 }, signal: limit });
    const b = breadthOf(r.envelope, day);
    if (!b) throw new Error(isFailed(r.envelope) ? failedNote(r.envelope) || "没取到" : "涨跌分布只给当天，资料日不是今天");
    return b;
  });

  const [win, dossier, bars, abnormal, raw, rotation, counts, emotion, series, tiers, breadth] = await Promise.all([
    settle(winP, limit), settle(dossierP, limit), settle(barsP, limit), settle(abnormalP, limit), settle(rawThemesP, limit), settle(rotationP, limit),
    settle(countsP, limit), settle(emotionP, limit), settle(seriesP, limit), settle(tiersP, limit), settle(breadthP, limit),
  ]);
  const base = await args.base;
  const env = (script: string) => base.envelopes.find((e) => e.script === script);
  const d = dossier.ok ? dossier.value : null;
  const date = win.ok ? win.value.date : today;
  const quote = quoteFacts(env("tx_quote"), symbol);

  const stock = stockBlock({ symbol, dossier: d, ...(dossier.ok ? {} : { dossierWhy: dossier.why }), quote, bars: bars.ok ? bars.value : [], ...(bars.ok ? {} : { barsWhy: bars.why }),
    abnormal: abnormal.ok ? abnormal.value : { error: abnormal.why }, notices: regulatoryNotices(env("cninfo_announcements"), date) });
  const theme = themeBlock(symbol, d, raw.ok ? raw.value : null, rotation.ok ? rotation.value : null, { ...(raw.ok ? {} : { themes: raw.why }), ...(rotation.ok ? {} : { rotation: rotation.why }) });
  const dragon = dragonBlock(symbol, d);
  const market = marketBlock(symbol, {
    date, intraday: date === today && clock.hm < "15:00",
    counts: counts.ok ? counts.value : null, ...(counts.ok ? {} : { countsWhy: counts.why }),
    emotion: emotion.ok ? emotion.value : null, ...(emotion.ok ? {} : { emotionWhy: emotion.why }),
    series: series.ok ? series.value : [], ...(series.ok ? {} : { seriesWhy: series.why }),
    tiers: tiers.ok ? tiers.value : [], ...(tiers.ok ? {} : { tiersWhy: tiers.why }),
    breadth: breadth.ok ? breadth.value : null, ...(breadth.ok ? {} : { breadthWhy: breadth.why }),
  });
  const parts = [stock, theme, dragon, market];
  const blocks = parts.map((p) => p.block).filter((b) => b.evidence.length);
  // 网站上:括号里的原因带着进程、源站、本机这类实现细节的,换成给用户看的说法(本机版原样)
  const shortGaps = [...new Set(parts.flatMap((p) => p.gaps))];
  args.progress?.("shortline", blocks.length > 0);

  // 中长线资料压到摘要
  const shaped = base.envelopes.map((e) => {
    switch (e.script) {
      case "fetch_financials": return shrinkFinancials(e, symbol);
      case "indicators_cn": return shrinkIndicators(e);
      case "cninfo_announcements": return shrinkAnnouncements(e);
      case "em_stock_news": case "sina_stock_news": return shrinkNews(e);
      case "em_concept_blocks": return shrinkConcepts(e);
      case "tx_quote": return shrinkQuote(e);
      default: return e;
    }
  });
  const envelopes = [...blocks, ...shaped].map((e, i) => ({ e, i })).sort((a, b) => orderOf(String(a.e.script ?? "")) - orderOf(String(b.e.script ?? "")) || a.i - b.i).map((x) => x.e);
  const status = (p: { block: Block; gaps: string[] }) => (!p.block.evidence.length ? "failed" as const : p.gaps.length ? "partial" as const : "ok" as const);
  const sources = [...parts.map((p) => ({ name: p.block.script, status: status(p) })), ...base.sources];
  return { envelopes, gaps: [...new Set([...shortGaps, ...base.gaps])], sources };
}
