/**
 * 一批股票某一天的公告(巨潮):题材页的成分股公告、个股页的当日公告共用,页面一次要一批。
 *
 * 原来页面一只一个请求、当场等巨潮;那天没有公告的又不留快照(取数层把「一条都没有」当成没取到),
 * 每打开一次就重新去问一遍 —— 题材里多数票当天本来就没有公告。2026-12-28 晚上两只各等满 30 秒报错。
 * - 按「代码 + 日期」存在数据根(stock-cache/notices),「那天没有」也存。
 * - 那天过完以后取的就是定稿,不再取(公告当天晚上还会出,收盘后取的不算);之前取的 LIVE_MS 内直接用,过了先回这份、后台补。
 * - 请求里不等巨潮:没有的在后台取(behind.ts),回里写明哪几只正在取(pending)、哪几只没取到(missing)。
 *
 * 🔴 只有按代码的公开公告。
 */
import { fetchEndpoint, ServiceError, type ServiceContext } from "../../service.ts";
import type { DayNotice, DayNotices } from "../contract/batch.ts";
import { addDays } from "../events.ts";
import { fetchBehind, forgetFailure } from "./behind.ts";
import { clockOf } from "./intraday.ts";
import { beijingMs } from "./settle_clock.ts";
import { readStockCache, writeStockCache } from "./stock_cache.ts";
import { symbolOf } from "./theme_calc.ts";

/** 一次最多多少只(页面一次要四只) */
export const MAX_CODES = 10;
export const LIVE_MS = 30 * 60_000;

export interface DayNoticesDeps { fetch?: typeof fetchEndpoint; now?: () => Date }

/**
 * 信封 → 那天的公告。null = 没取到:源站明说「那天 0 条」才算真没有,
 * 有内容却一条都认不出(日期、标题、原文地址不对)也不当成没有。
 */
export function parseNotices(envelope: Record<string, unknown>, day: string): DayNotice[] | null {
  const extra = envelope.extra as Record<string, unknown> | undefined;
  if (envelope.status !== "ok" || !Array.isArray(envelope.evidence)) return null;
  if (!envelope.evidence.length) return extra?.date === day && extra.count === 0 ? [] : null;
  const out: DayNotice[] = [];
  for (const e of envelope.evidence as Record<string, unknown>[]) {
    if (e.field !== "announcement_title" || e.period !== day || typeof e.value !== "string") continue;
    const url = /(?:^|;\s*)url=(https:\/\/(?:www|static)\.cninfo\.com\.cn\/[^;\s]+)/.exec(String(e.note ?? ""))?.[1];
    const title = e.value.replace(/<[^>]*>/g, "").trim();
    if (url && title) out.push({ title, url });
  }
  return out.length ? out : null;
}

const keyOf = (code: string, day: string) => `${code}-${day}`;
/** 那天过完了才取的:不会再变 */
const isFinal = (at: number, day: string) => at >= beijingMs(addDays(day, 1), "00:00");

async function load(ctx: ServiceContext, code: string, day: string, deps: DayNoticesDeps, signal?: AbortSignal): Promise<void> {
  // 记开始取的时刻:零点前问、零点后才回来的,里面没有最后那一会儿的
  const at = (deps.now ?? (() => new Date()))().getTime();
  // 自己按代码存,不另留一份带日期参数的快照
  const r = await (deps.fetch ?? fetchEndpoint)(ctx, { endpoint: "cninfo_announcements", symbol: code, args: { day, page_size: 30 },
    consistency: { mode: "fresh" }, transient: true, timeout_ms: 30_000, ...(signal ? { signal } : {}) });
  const rows = parseNotices(r.envelope, day);
  if (!rows) throw new Error("公告没取到");
  writeStockCache(ctx, "notices", keyOf(code, day), rows, at);
}

/** 纯读现成的,缺的交给后台。retry = 用户点了重试:刚才没取到的不等一分钟,马上再取 */
export function dayNotices(ctx: ServiceContext, day: string, codes: readonly string[], retry = false, deps: DayNoticesDeps = {}): DayNotices {
  const now = (deps.now ?? (() => new Date()))().getTime();
  const out: DayNotices = { day, items: {}, pending: [], missing: [] };
  let final = true, stale = false;
  for (const code of codes) {
    // 认不出是哪家交易所的(基金、已经不用的代码):巨潮按股票查不到,不为它白问一次,也不连累同一批的别的票
    if (symbolOf(code) === null) { out.missing.push(code); final = false; continue; }
    const hit = readStockCache<DayNotice[]>(ctx, "notices", keyOf(code, day));
    if (hit) out.items[code] = hit.value;
    if (hit && isFinal(hit.at, day)) continue;
    final = false;
    if (hit && now - hit.at < LIVE_MS) continue;
    const key = `notices:${ctx.dataRoot}:${keyOf(code, day)}`;
    if (retry) forgetFailure(key);
    const got = fetchBehind(key, () => load(ctx, code, day, deps), now);
    if (got.pending) { stale = true; if (!hit) out.pending.push(code); }
    else if (!hit) out.missing.push(code);
  }
  return { ...out, ...(stale ? { stale: true as const } : {}), ...(final ? { archive_final: true as const } : {}) };
}

/** 视图 day_notices:?date=YYYY-MM-DD&codes=600519,000001,…[&retry=1] */
export async function dayNoticesView(ctx: ServiceContext, q: Record<string, string>): Promise<DayNotices> {
  const codes = [...new Set((q.codes ?? "").split(",").filter(Boolean))];
  if (!codes.length || codes.length > MAX_CODES || !codes.every((c) => /^\d{6}$/.test(c))) throw new ServiceError("bad_query", "请指定有效股票代码。");
  const day = q.date ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(`${day}T00:00:00Z`)) || day > clockOf(new Date()).day) throw new ServiceError("bad_query", "请指定有效的日期。");
  return dayNotices(ctx, day, codes, q.retry === "1");
}

/** 盘后预备:给定的股票(当天涨停的)各备好一份,题材页打开就有。返回备好了几只 */
export async function prepareDayNotices(ctx: ServiceContext, day: string, codes: readonly string[], signal: AbortSignal,
  opts: DayNoticesDeps & { going?: () => boolean; rest?: () => Promise<unknown> } = {}): Promise<number> {
  const now = opts.now ?? (() => new Date());
  let n = 0;
  for (const code of codes) {
    if (signal.aborted || !(opts.going ?? (() => true))()) break;
    if (symbolOf(code) === null) continue;
    const hit = readStockCache<DayNotice[]>(ctx, "notices", keyOf(code, day));
    if (hit && (isFinal(hit.at, day) || now().getTime() - hit.at < LIVE_MS)) { n++; continue; }
    try { await load(ctx, code, day, opts, signal); n++; } catch { if (signal.aborted) break; }
    await opts.rest?.();
  }
  return n;
}
