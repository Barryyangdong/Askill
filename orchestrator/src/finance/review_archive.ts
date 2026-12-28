/**
 * 复盘数据仓:收完盘、读数齐了的那一天,把复盘各面板算好的结果存下来,以后再看都直接读文件。
 *
 * 为什么要有:复盘的面板大多是「把近 N 天的逐日数据现拼一遍」(情绪节奏 15 天、打板指标 15 天、情绪历史 20 天……),
 * 逐日数据只要有一天没存好,每次打开都要现场去源站补,慢的源(一天一个通达信大数据包)要几十秒,还常常超时 ——
 * 面板就一直「正在取」。已经过去的日子,结果不会再变,算好一次就够。
 *
 * 规则:
 * - 只存**定稿**的日子:比今天早的交易日;今天要等这一块到了自己的定稿时刻(SETTLE_HM,各源几点给全不一样)。
 *   今天没定稿的读数不进仓,由后台常备算好放在常备区(review_today.ts),页面请求今天的读数直接读那里。
 * - **齐了**的结果(每个面板自己说什么叫齐,`ok`)永久存。
 * - 没齐的:只有后台补数(放宽了取数时限、已经尽力)算出来的才存,而且只管一阵 —— 往日 3 天、今天 20 分钟,
 *   到期就重算(后台补数到期后会再来补一次)。有的缺口是永久的(比如窗口伸到了源站早已不给、本机又没存过的日子),不能因此每次都现算;
 *   页面请求现算出的不齐结果(可能只是这次超时)一律不存。
 * - 存在本机数据区 `review-archive/<日期>/<面板>-<参数指纹>.json`(只放全市场的公开读数,不放持仓、自选、验证条件)。
 * - 齐的那份只会被另一份齐的换掉:刷新、重算(review_redo.ts)算出来没齐,原来那份留着。
 * - 页面「刷新」(refresh=1)照常现算,算出来齐了就覆盖旧的。口径改了就把 ARCHIVE_VERSION 加一,旧文件自然不再命中。
 *
 * 今天的由后台常备(review_today_warm.ts)收盘后按节拍算、各块到点定稿进仓;往日的由后台补数(review_prepare.ts)
 * 首次上线时把近一个月逐日算一遍,数据仓就是这样填满的。
 */
import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { atomicWrite, readJsonIfExists } from "../fsutil.ts";
import type { ServiceContext } from "../service.ts";
import { noteStaleServed, servingStale, staleAllowed } from "../snapshot.ts";
import { redact } from "../service_redact.ts";
import { amountBehind, lineageBehind } from "./review_business_day.ts";
import { servedToday } from "./review_today.ts";
import { clockOf } from "./shortline/intraday.ts";
import { POOL_FINAL_HM } from "./shortline/settle_clock.ts";

/** 口径变了就加一:旧文件的指纹对不上,不再命中。2 = 东财池子收盘日改成三次合并(之前可能存了缺行的名单);
 *  3 = 涨停池类改到 17:00 定稿、按日期共用一份名单(之前 16:00 定稿,可能存了收盘后还在变的那份) */
export const ARCHIVE_VERSION = 3;
/** 没登记定稿时刻的块:今天要到这个时刻(北京时间)以后才算定稿 */
export const TODAY_SETTLED_HM = "16:00";

/** 收盘后要等池子、原因、盘后定价都稳下来的那一档:和涨停池定稿同一个时刻(settle_clock.ts 的 POOL_FINAL_HM) */
const CLOSE_HM = POOL_FINAL_HM;
/** 龙虎榜那一档(上交所的晚到) */
export const DRAGON_HM = "18:30";

/**
 * 每一块的定稿时刻(北京时间;键是数据仓里的面板名,整屏查询是 page_<查询名>)。今天到了这个时刻以后算出来、而且齐了的,才进仓。
 * 各源实际几点给全(依据):
 * - 涨跌停池、炸板池、连板天梯、涨停原因(东财涨停池、同花顺涨停揭秘):15:00 收盘就有,但收盘后池子还在变
 *   (2026-12-04 实测连取 12 次有 3 次少 4 只,见东财池子三次合并的修复;2026-12-09 好当家 15:00 回封,15:28 还不在涨停池,
 *   之后才挪进来),涨停原因也是收盘后陆续补齐 —— 17:00(POOL_FINAL_HM,取数层同一时刻起按日期共用一份名单)。
 * - 涨跌分布、指数、两市成交额:收盘即到;创业板、科创板的盘后定价交易到 15:30 才结束,成交额要等它。
 *   个股日 K(情绪历史、近 5 天、样本用到)同理。这些面板也都带涨停池的读数,跟着涨停池一起 17:00 定稿。
 * - 异动(交易所异常波动汇总):注册表 cn_review_abnormal 的定稿时刻就是 16:00(没进这张表的块默认也是 16:00)。
 * - 龙虎榜:深交所、北交所先出,上交所晚,席位明细更晚。2026-12-09 实测东财数据中心:16:47、16:51 当天只有深市和北交所 42 条
 *   (上交所一条没有;这时按「有行、没缺口」就会把半张榜当定稿),16:56 上交所进来成 68 条,买方席位明细 16:56 只有 210 条、
 *   17:01 才补到和卖方一样的 340 条。只量了一天,留一个半小时余量 —— 18:30。
 * - 两融余额 T+1 才公布,国债收益率、沪深300 估值各按自己的节奏发布:review_indicators 本来就认它们截到之前某天
 *   (review_business_day.ts 核对过日期),和龙虎榜放在同一档,傍晚以后不再等。
 * - 收盘消息复盘:窗口截到当天 15:00,配对用当天的涨停池和涨停原因 —— 跟涨停池 17:00。
 * 整屏查询的定稿时刻是它里面最晚的那一块。
 */
export const SETTLE_HM: Readonly<Record<string, string>> = {
  review_tiers: CLOSE_HM, shortline_limit_trend: CLOSE_HM, review_sentiment_rhythm: CLOSE_HM, review_board_metrics: CLOSE_HM,
  shortline_history: CLOSE_HM, shortline_samples: CLOSE_HM, shortline_structure_market: CLOSE_HM, shortline_weekly: CLOSE_HM,
  news_review: CLOSE_HM,
  // 明日验证的全市场序列和情绪历史同一套逐日读数
  shortline_verify_market: CLOSE_HM,
  review_dragon: DRAGON_HM, review_dragon_trend: DRAGON_HM,
  page_shortline: CLOSE_HM, page_shortline_facts: CLOSE_HM, page_shortline_cycle: CLOSE_HM, page_shortline_ladder: CLOSE_HM,
  page_shortline_themes: CLOSE_HM, page_shortline_rotation: CLOSE_HM,
  page_review_limits: CLOSE_HM, page_review_breadth: CLOSE_HM, page_review_trend: CLOSE_HM, page_review_summary: CLOSE_HM,
  page_review_indicators: DRAGON_HM, page_review_funds: DRAGON_HM, page_review: DRAGON_HM,
};

/** 这一块的定稿时刻(没登记的按 16:00) */
export function settleHmOf(id: string): string {
  return SETTLE_HM[id] ?? TODAY_SETTLED_HM;
}

/** 所有块里最晚的定稿时刻:过了它,今天整天都定稿了 */
export const LAST_SETTLE_HM = [TODAY_SETTLED_HM, ...Object.values(SETTLE_HM)].sort().at(-1)!;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface ArchiveRule {
  /** 这次的结果齐不齐(齐了才存) */
  ok(result: unknown, query: Record<string, string>): boolean;
}

interface ArchiveFile { version: number; id: string; query: Record<string, string>; saved_at: string; result: unknown;
  /** false = 尽力版(没齐),到 expires_at 为止有效 */
  complete?: boolean; expires_at?: string }
/** 尽力版管多久 */
export const PARTIAL_PAST_MS = 3 * 24 * 3600_000;
export const PARTIAL_TODAY_MS = 20 * 60_000;

/** 参与指纹的参数:去掉 refresh,按键排序 */
function keyQuery(query: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(query).filter(([k]) => k !== "refresh").sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * 某一块单独改了口径时加一(只作废这一块的旧文件,不连带全部重算)。
 * review_dragon / review_dragon_trend 1 = 龙虎榜复盘改成保留净卖、抵消、多日榜和缺报的逐日披露路径,旧文件没有这些字段;
 *  2 = 取数层加了「沪市或深市一只都没有 = 还没公布」的缺口(2026-12-15)。本机按 17:00 定稿,上交所龙虎榜有时更晚才出,
 *      之前存下的可能是只有深市和北交所的半张榜,一并作废重算;席位明细不足五家 18:30 以后不再算缺口。
 *  3 = 龙虎榜行里加了个股成交额,东财没取到时用交易所原文顶上(2026-12-16);旧文件没有成交额,作废重算。
 * review_tiers / news_review 1 = 定稿后的涨停池读成空池的问题修好(2026-12-16):之前存下的「涨停池是空的、没法分档」
 *  「涨停池没取到」这批不齐的结果作废重算,不等它们 3 天后自己过期。
 * 2026-12-24:龙虎榜多了净买入 / 净卖出的名次(net_rank,多日榜另排)、趋势多了较前一交易日的差额(change、notes);
 *  收盘消息复盘的窗口改从真正的上一交易日 15:00 起、跨日的提前量也算,题材的涨停只数改成和题材页同一条线,
 *  首封之前、标题就写到这个题材的消息优先。往日存下的没有这些,作废重算(review_dragon* 4、news_review 2)。
 * 2026-12-25:龙虎榜的席位重新分类(原来的「游资」里混着量化席位和东方财富拉萨各营业部),每行带全部买卖前五;
 *  明细齐不齐改成和汇总对账,一只票对不上不再把整天的游资、机构合计清空。往日存下的是旧分类,作废重算(review_dragon* 5)。
 * 2026-12-26:涨停样本过了 28 天的日子,名单本机明明存着却当成取不到了,缺着这些天还按齐的存下,作废重算(shortline_samples 1)。
 */
export const ID_VERSIONS: Readonly<Record<string, number>> = { review_dragon: 5, review_dragon_trend: 5, review_tiers: 1, news_review: 2, shortline_samples: 1 };

export function archiveFile(root: string, id: string, query: Record<string, string>): string | null {
  const day = query.date;
  if (!day || !DAY_RE.test(day) || !/^[a-z][a-z0-9_-]{0,39}$/.test(id)) return null;
  const v = ID_VERSIONS[id] ? `\u0000v${ID_VERSIONS[id]}` : "";
  const sig = crypto.createHash("sha1").update(`${ARCHIVE_VERSION}\u0000${id}\u0000${JSON.stringify(keyQuery(query))}${v}`).digest("hex").slice(0, 16);
  return path.join(root, "review-archive", day, `${id}-${sig}.json`);
}

/** 这一天(的某一块)定稿了没有:往日都算;今天要过了定稿时刻 hm(默认 16:00,各块的见 settleHmOf) */
export function daySettled(day: string, now = new Date(), hm = TODAY_SETTLED_HM): boolean {
  const c = clockOf(now);
  return day < c.day || (day === c.day && c.hm >= hm);
}

function readFile(ctx: ServiceContext, id: string, query: Record<string, string>): ArchiveFile | null {
  const raw = storedFile(ctx, id, query);
  // 两市成交额停在前一天却当成齐的存下的盘面各屏(2026-12-24 以前)不认:近 20 个交易日由后台补数重算,更早的有人看时现取,对了再存。
  // 按内容认,不升单块版本 —— 存对了的日子、涨停池源站已经不给的日子都不用跟着作废
  if (raw && id.startsWith("page_review") && query.date && amountBehind(raw.result, query.date)) return null;
  // 同样按内容认:谱系里有一只缺着最后一天、却按齐了存下的近 5 天
  if (raw && id === "shortline_weekly" && raw.complete !== false && lineageBehind(raw.result)) return null;
  return raw;
}

function storedFile(ctx: ServiceContext, id: string, query: Record<string, string>): ArchiveFile | null {
  const file = archiveFile(ctx.dataRoot, id, query);
  if (!file) return null;
  const raw = readJsonIfExists<ArchiveFile>(file);
  if (!raw || raw.version !== ARCHIVE_VERSION || raw.id !== id || raw.result === undefined) return null;
  return raw;
}

/** 存着的那份原样给出(不管还认不认、到没到期):重算时从里面留下再也取不到的读数用,不能直接回给页面 */
export function readStored(ctx: ServiceContext, id: string, query: Record<string, string>): unknown | undefined {
  return storedFile(ctx, id, query)?.result;
}

/** 仓里能用的结果(齐的,或者还没到期的尽力版),连同它是什么时候存下的 */
export function readArchiveSaved(ctx: ServiceContext, id: string, query: Record<string, string>, now = Date.now()): { result: unknown; at: number } | undefined {
  const raw = readFile(ctx, id, query);
  if (!raw) return undefined;
  if (raw.complete === false && !(Date.parse(raw.expires_at ?? "") > now)) return undefined;
  return { result: raw.result, at: Date.parse(raw.saved_at) };
}
/** 同上,只要结果 */
export function readArchive(ctx: ServiceContext, id: string, query: Record<string, string>, now = Date.now()): unknown | undefined {
  return readArchiveSaved(ctx, id, query, now)?.result;
}

/** 仓里齐了的那份(没有、或只有尽力版就是 undefined) */
export function readComplete(ctx: ServiceContext, id: string, query: Record<string, string>): unknown | undefined {
  const raw = readFile(ctx, id, query);
  return raw && raw.complete !== false ? raw.result : undefined;
}

/** 仓里有齐了的结果 */
export function archivedComplete(ctx: ServiceContext, id: string, query: Record<string, string>): boolean {
  const raw = readFile(ctx, id, query);
  return raw !== null && raw.complete !== false;
}

export function writeArchive(ctx: ServiceContext, id: string, query: Record<string, string>, result: unknown, partialUntil?: number): boolean {
  const file = archiveFile(ctx.dataRoot, id, query);
  if (!file) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body: ArchiveFile = { version: ARCHIVE_VERSION, id, query: keyQuery(query), saved_at: new Date().toISOString(), result,
    ...(partialUntil !== undefined ? { complete: false, expires_at: new Date(partialUntil).toISOString() } : {}) };
  atomicWrite(file, JSON.stringify(body));
  return true;
}

/**
 * 删掉数据仓里某个面板的全部旧文件(面板改名、旧文件不该再留时用)。
 * 例:旧的 shortline_structure 文件里混着当时登记的制度事件(个人数据),不能留在公开读数的存档里。
 */
export function purgeArchived(root: string, id: string): number {
  if (!/^[a-z][a-z0-9_-]{0,39}$/.test(id)) return 0;
  const base = path.join(root, "review-archive");
  let removed = 0;
  let days: string[] = [];
  try { days = fs.readdirSync(base).filter((d) => DAY_RE.test(d)); } catch { return 0; }
  for (const day of days) {
    let files: string[] = [];
    try { files = fs.readdirSync(path.join(base, day)); } catch { continue; }
    for (const f of files) {
      if (!new RegExp(`^${id}-[0-9a-f]{16}\\.json$`).test(f)) continue;
      try { fs.unlinkSync(path.join(base, day, f)); removed++; } catch { /* 下次再删 */ }
    }
  }
  return removed;
}

/** 删掉某块口径改了以后不再命中的旧文件(按文件里记的参数重算一遍文件名,对不上的就是旧口径) */
export function purgeStale(root: string, id: string): number {
  if (!/^[a-z][a-z0-9_-]{0,39}$/.test(id)) return 0;
  const base = path.join(root, "review-archive");
  let removed = 0;
  let days: string[] = [];
  try { days = fs.readdirSync(base).filter((d) => DAY_RE.test(d)); } catch { return 0; }
  for (const day of days) {
    let files: string[] = [];
    try { files = fs.readdirSync(path.join(base, day)); } catch { continue; }
    for (const f of files) {
      if (!new RegExp(`^${id}-[0-9a-f]{16}\\.json$`).test(f)) continue;
      const file = path.join(base, day, f);
      const raw = readJsonIfExists<ArchiveFile>(file);
      const want = raw && raw.id === id && raw.query ? archiveFile(root, id, { ...raw.query, date: raw.query.date ?? day }) : null;
      if (want === file) continue;
      try { fs.unlinkSync(file); removed++; } catch { /* 下次再删 */ }
    }
  }
  return removed;
}

/** 存一份没齐的尽力版;仓里已经有齐的就不动它 */
export function writePartial(ctx: ServiceContext, id: string, query: Record<string, string>, result: unknown, until: number): boolean {
  return archivedComplete(ctx, id, query) ? false : writeArchive(ctx, id, query, result, until);
}

const recomputeScope = new AsyncLocalStorage<true>();
/** 在里面算的各块不读仓里存着的,照现在的取数和口径重新算;算齐了才换掉旧的(review_redo.ts) */
export function recomputing<T>(fn: () => Promise<T>): Promise<T> { return recomputeScope.run(true, fn); }
export function isRecomputing(): boolean { return recomputeScope.getStore() === true; }

type Run = (ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal) => Promise<unknown>;

/**
 * 给一个视图套上数据仓:定稿的日子先读仓;今天还没进仓的先读后台常备算好的(review_today.ts);都没有再现算,
 * 算出来齐了就存。返回值和原来的完全一样(页面看不出是读仓、读常备还是现算)。
 * 定稿时刻按这一块自己的(settleHmOf(id)),不再统一等 16:00。
 * 页面请求里现算的只读手上有的(hand_fetch.ts):这次有哪一样是旧的、或还在后台取,就只回给页面看,不进仓;
 * 后台补齐以后页面再取,那次算出来是齐的才存。
 */
export function archived(id: string, run: Run, rule: ArchiveRule, now: () => Date = () => new Date()): Run {
  return async (ctx, query, signal) => {
    const day = query.date ?? "";
    const at = now();
    const settled = DAY_RE.test(day) && daySettled(day, at, settleHmOf(id));
    if (settled && query.refresh !== "1" && !isRecomputing()) {
      const raw = readFile(ctx, id, query);
      if (raw && raw.complete !== false) return final(raw.result);
    }
    // 今天的:后台常备算好的(还没定稿、或刚到定稿时刻常备还没来得及进仓的这几十秒)
    const warm = isRecomputing() ? undefined : servedToday(ctx, id, query, at.getTime());
    if (warm !== undefined) return warm;
    // 后台补数只认齐了的:尽力版要重算,看这次能不能补齐
    if (settled && query.refresh !== "1" && !ctx.fetchTimeoutFloorMs && !isRecomputing()) {
      const hit = readArchive(ctx, id, query, at.getTime());
      if (hit !== undefined) return hit;
    }
    const got = staleAllowed() ? await servingStale(() => run(ctx, query, signal)) : { value: await run(ctx, query, signal), stale: false };
    const result = got.value;
    if (got.stale) { noteStaleServed(); return result; }
    if (settled) {
      try {
        if (rule.ok(result, query)) { writeArchive(ctx, id, query, result); return final(result); }
        // 后台补数(放宽了时限)尽力算出来的:先存一阵
        if (ctx.fetchTimeoutFloorMs) writePartial(ctx, id, query, result, at.getTime() + (day < clockOf(at).day ? PARTIAL_PAST_MS : PARTIAL_TODAY_MS));
      } catch { /* 存不下也照常返回 */ }
    }
    return result;
  };
}

/**
 * 定稿标记:这份结果是那天收盘定稿、齐了的(进仓的那份),以后不会再变。
 * 页面按它决定新鲜期(长期有效、跨交易阶段、记在本机),不用再各自猜「齐不齐」—— 前后端口径从此一致。
 */
export const ARCHIVE_FINAL = "archive_final";
export function final(result: unknown): unknown {
  return result && typeof result === "object" && !Array.isArray(result) ? { ...(result as Record<string, unknown>), [ARCHIVE_FINAL]: true } : result;
}

// ---------------------------------------------------------------- 「齐了」的常用判断

const rec = (x: unknown): Record<string, unknown> | null => (x && typeof x === "object" && !Array.isArray(x) ? x as Record<string, unknown> : null);

/** 没有缺口说明:gap 为空、gaps 为空数组(都没有也算) */
export function noGaps(result: unknown): boolean {
  const r = rec(result);
  if (!r) return false;
  if (r.gap !== undefined && r.gap !== null && r.gap !== "") return false;
  if (r.gaps !== undefined && !(Array.isArray(r.gaps) && r.gaps.length === 0)) return false;
  return true;
}

/** 结果是给那一天的 */
export function forDay(result: unknown, query: Record<string, string>): boolean {
  return rec(result)?.date === query.date;
}

/**
 * series 非空,而且每一行的这几个字段都有数;早于 floor 的日子允许空着:那些日子源站已经不给了(东财只留约 28 天),
 * 本机开始用之前没存到的就永远补不回来 —— 不能因为它们,近处的读数永远不进仓。
 */
export function seriesFilledSince(result: unknown, fields: string[], floor: string): boolean {
  const s = rec(result)?.series;
  return Array.isArray(s) && s.length > 0 && s.every((row) => {
    const r = rec(row);
    if (typeof r?.date === "string" && r.date < floor) return true;
    return fields.every((f) => r?.[f] !== null && r?.[f] !== undefined);
  });
}

// ---------------------------------------------------------------- 没算出来的留痕

/** 一块没算出来的记录(今天常备记在 review-today/status.json,往日补数记在 review-archive/prepare.json) */
export interface BlockFailure { day: string; block: string; why: string; first_at: string; at: string; times: number }
/** 只留最近这么多条 */
export const FAILURES_MAX = 60;

const oneLine = (x: unknown): string => redact(String(x ?? "").replace(/\s+/g, " ").trim(), 2000).slice(0, 160);
export const errorLine = (e: unknown): string => oneLine(e instanceof Error ? e.message : e) || "没写原因";

/** 算出来了却没齐:从结果里找一句原因 */
export function whyIncomplete(result: unknown): string {
  const r = rec(result);
  if (!r) return "没有结果";
  if (Array.isArray(r.blocks)) {
    for (const b of r.blocks as { title?: string; status?: string; error?: string; envelope?: Record<string, unknown> }[]) {
      if (b.status === "ok") continue;
      const env = b.envelope ?? {}, first = Array.isArray(env.missing) ? rec(env.missing[0])?.reason : undefined;
      // 取数层把「哪里不全」写在 extra 里:整句的 degraded,或按块记的 gaps
      const extra = rec(env.extra), gap = Object.values(rec(extra?.gaps) ?? {}).find((x) => typeof x === "string" && x);
      return oneLine(`${b.title ?? "有一块"}:${b.error ?? env.reason ?? env.error ?? first ?? extra?.degraded ?? gap ?? "没取全"}`);
    }
  }
  const said = [r.gap, ...(Array.isArray(r.gaps) ? r.gaps : []), ...(Array.isArray(r.notes) ? r.notes : [])].find((x) => typeof x === "string" && x);
  if (said) return oneLine(said);
  // 逐日一行的读数没写缺口:点出缺数的那几天
  const short = (Array.isArray(r.series) ? r.series : []).map(rec)
    .filter((row) => typeof row?.date === "string" && (row.complete === false || Object.values(row).includes(null)));
  return short.length ? `${short.length} 天的读数没取全,最近的是 ${String(short.at(-1)!.date)}` : "没取全";
}

/** 记一笔:同一天同一块同一个原因只留一条、加次数。返回是不是新的一条(调用方只在新的时候打日志,免得每轮刷一行) */
export function addFailure(list: BlockFailure[], day: string, block: string, why: string, now = new Date()): boolean {
  const at = now.toISOString();
  const i = list.findIndex((f) => f.day === day && f.block === block && f.why === why);
  const old = i >= 0 ? list.splice(i, 1)[0]! : null;
  list.push(old ? { ...old, at, times: old.times + 1 } : { day, block, why, first_at: at, at, times: 1 });
  if (list.length > FAILURES_MAX) list.splice(0, list.length - FAILURES_MAX);
  return !old;
}

/** 把这一轮没算出来的块并进状态文件的 `failures`(文件里别的字段不动),新出现的各打一行日志 */
export function noteFailures(file: string, day: string, items: { block: string; why: string }[], tag: string, now = new Date()): void {
  if (!items.length) return;
  const state = rec(readJsonIfExists(file)) ?? {};
  const failures = Array.isArray(state.failures) ? [...state.failures as BlockFailure[]] : [];
  for (const { block, why } of items) if (addFailure(failures, day, block, why, now)) console.error(`[${tag}] ${day} ${block} 没算出来:${why}`);
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); atomicWrite(file, JSON.stringify({ ...state, failures }, null, 1)); } catch { /* 下次再记 */ }
}
