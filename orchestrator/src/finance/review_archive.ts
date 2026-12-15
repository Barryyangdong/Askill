/**
 * 复盘数据仓:收完盘、读数齐了的那一天,把复盘各面板算好的结果存下来,以后谁来看都直接读文件。
 *
 * 为什么要有:复盘的面板大多是「把近 N 天的逐日数据现拼一遍」(情绪节奏 15 天、打板指标 15 天、情绪历史 20 天……),
 * 逐日数据只要有一天没存好,每次打开都要现场去源站补,慢的源(一天一个通达信大数据包)要几十秒,还常常超时 ——
 * 面板就一直「正在取」。已经过去的日子,结果不会再变,算好一次就够。
 *
 * 规则:
 * - 只存**定稿**的日子:比今天早的交易日;今天要到 17:00(涨停池定稿)以后。今天盘中的读数不进仓。
 * - **齐了**的结果(每个面板自己说什么叫齐,`ok`)永久存。
 * - 没齐的:只有后台补数(放宽了取数时限、已经尽力)算出来的才存,而且只管一阵 —— 往日 3 天、今天 20 分钟,
 *   到期就重算(后台补数到期后会再来补一次)。有的缺口是永久的(比如窗口伸到了源站早已不给、这台服务器又没存过的日子),不能因此每次都现算;
 *   页面请求现算出的不齐结果(可能只是这次超时)一律不存。
 * - 存在共用数据区 `review-archive/<日期>/<面板>-<参数指纹>.json`(只放全市场的公开读数,不放任何人的持仓、自选、验证条件)。
 * - 页面「刷新」(refresh=1)照常现算,算出来齐了就覆盖旧的。口径改了就把 ARCHIVE_VERSION 加一,旧文件自然不再命中。
 *
 * 后台的补数任务(review_prepare.ts)收盘后把当天、首次上线时把近一个月逐日算一遍,数据仓就是这样填满的。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { atomicWrite, readJsonIfExists } from "../fsutil.ts";
import type { ServiceContext } from "../service.ts";
import { clockOf } from "./shortline/intraday.ts";
import { POOL_FINAL_HM } from "./shortline/settle_clock.ts";

/** 口径变了就加一:旧文件的指纹对不上,不再命中。2 = 东财池子收盘日改成三次合并(之前可能存了缺行的名单);
 *  3 = 涨停池类改到 17:00 定稿、按日期共用一份名单(之前 16:00 定稿,可能存了收盘后还在变的那份) */
export const ARCHIVE_VERSION = 3;
/**
 * 今天的读数要到这个时刻(北京时间)以后才算定稿:和涨停池定稿同一个时刻(settle_clock.ts 的 POOL_FINAL_HM)。
 * 复盘各面板几乎都带东财涨停 / 炸板 / 跌停池的读数,收盘后池子还在变(2026-12-04 实测连取 12 次有 3 次少 4 只;
 * 2026-12-09 好当家 15:00 回封,15:28 还不在涨停池,之后才挪进来),取数层 17:00 起按日期共用一份名单,数据仓也等到那时。
 */
export const TODAY_SETTLED_HM = POOL_FINAL_HM;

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
 */
export const ID_VERSIONS: Readonly<Record<string, number>> = { review_dragon: 2, review_dragon_trend: 2 };

export function archiveFile(root: string, id: string, query: Record<string, string>): string | null {
  const day = query.date;
  if (!day || !DAY_RE.test(day) || !/^[a-z][a-z0-9_-]{0,39}$/.test(id)) return null;
  const v = ID_VERSIONS[id] ? `\u0000v${ID_VERSIONS[id]}` : "";
  const sig = crypto.createHash("sha1").update(`${ARCHIVE_VERSION}\u0000${id}\u0000${JSON.stringify(keyQuery(query))}${v}`).digest("hex").slice(0, 16);
  return path.join(root, "review-archive", day, `${id}-${sig}.json`);
}

/** 这一天定稿了没有(今天要到 TODAY_SETTLED_HM 以后) */
export function daySettled(day: string, now = new Date()): boolean {
  const c = clockOf(now);
  return day < c.day || (day === c.day && c.hm >= TODAY_SETTLED_HM);
}

function readFile(ctx: ServiceContext, id: string, query: Record<string, string>): ArchiveFile | null {
  const file = archiveFile(ctx.dataRoot, id, query);
  if (!file) return null;
  const raw = readJsonIfExists<ArchiveFile>(file);
  if (!raw || raw.version !== ARCHIVE_VERSION || raw.id !== id || raw.result === undefined) return null;
  return raw;
}

/** 仓里能用的结果:齐的,或者还没到期的尽力版 */
export function readArchive(ctx: ServiceContext, id: string, query: Record<string, string>, now = Date.now()): unknown | undefined {
  const raw = readFile(ctx, id, query);
  if (!raw) return undefined;
  if (raw.complete === false && !(Date.parse(raw.expires_at ?? "") > now)) return undefined;
  return raw.result;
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
 * 例:旧的 shortline_structure 文件里混着当时某个用户登记的制度事件,不能留在共用数据区。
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

type Run = (ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal) => Promise<unknown>;

/**
 * 给一个视图套上数据仓:定稿的日子先读仓,没有再现算,算出来齐了就存。
 * 返回值和原来的完全一样(页面看不出是读仓还是现算)。
 */
export function archived(id: string, run: Run, rule: ArchiveRule, now: () => Date = () => new Date()): Run {
  return async (ctx, query, signal) => {
    const day = query.date ?? "";
    const settled = DAY_RE.test(day) && daySettled(day, now());
    const at = now();
    if (settled && query.refresh !== "1") {
      const raw = readFile(ctx, id, query);
      if (raw && raw.complete !== false) return final(raw.result);
      // 后台补数只认齐了的:尽力版要重算,看这次能不能补齐
      if (!ctx.fetchTimeoutFloorMs) {
        const hit = readArchive(ctx, id, query, at.getTime());
        if (hit !== undefined) return hit;
      }
    }
    const result = await run(ctx, query, signal);
    if (settled) {
      try {
        if (rule.ok(result, query)) { writeArchive(ctx, id, query, result); return final(result); }
        // 后台补数(放宽了时限)尽力算出来的:先存一阵
        if (ctx.fetchTimeoutFloorMs) writeArchive(ctx, id, query, result, at.getTime() + (day < clockOf(at).day ? PARTIAL_PAST_MS : PARTIAL_TODAY_MS));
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
function final(result: unknown): unknown {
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

/** series 非空,而且每一行的这几个字段都有数 */
export function seriesFilled(result: unknown, fields: string[]): boolean {
  const s = rec(result)?.series;
  return Array.isArray(s) && s.length > 0 && s.every((row) => fields.every((f) => { const v = rec(row)?.[f]; return v !== null && v !== undefined; }));
}

/**
 * 同上,但早于 floor 的日子允许空着:那些日子源站已经不给了(东财只留约 28 天),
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
