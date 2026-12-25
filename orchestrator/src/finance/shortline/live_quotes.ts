/**
 * 页面上逐只行情的轮询(自选股页、侧栏、个股页:约 3 秒一次)。
 *
 * 原来每一拍都让本机 API 进程的取数进程去问一次上游(带「要最新的」);那边只有一个取数进程,
 * 几个窗口同时开着就把它占满,别的请求全在后面排队。
 *
 * 后台进程在跑时(servesFromFeeder):自选和持仓里的沪深京个股,后台那一份每轮都在取,页面要的那几项发布在 watch-live.json 里,
 * 这里直接读;不在自选持仓里的个股、后台还没取到的(刚加的头一拍)、指数、场内基金、港美股照旧现取这一次。
 * 没有后台进程的单进程形态和原来一样全部现取。
 *
 * 返回的形状和 tx_quotes_batch 的取数结果一样(evidence 逐项),页面用同一套解析。
 */
import { ServiceError, fetchEndpoint, type FetchResult, type ServiceContext } from "../../service.ts";
import { clockOf } from "./intraday.ts";
import { symbolOf } from "./theme_calc.ts";
import { SERVED_BEHIND_MS, readPublicWatch, servesFromFeeder, type LiveRow } from "./watch.ts";

export const LIVE_QUOTES_MAX = 200;
const QUERY = /^[A-Za-z0-9.^_-]{1,20}$/;

export interface LiveQuotesDeps {
  fetch?: (ctx: ServiceContext, req: { endpoint: string; args?: Record<string, unknown>; consistency?: { mode: "fresh" }; transient?: boolean; signal: AbortSignal }) => Promise<Pick<FetchResult, "envelope">>;
  clock?: () => Date;
  served?: boolean;
}
type Evidence = { record_key: string; field: string; value: unknown; period?: string | null; fetched_at?: string | null };
export interface LiveQuotesView { status: "ok"; evidence: Evidence[]; from_background: number; fetched: number }

const evidenceOf = (row: LiveRow): Evidence[] =>
  Object.entries(row.f).map(([field, value]) => ({ record_key: row.key, field, value, period: row.period, fetched_at: row.at }));

/**
 * 查询代码是不是沪深京个股(按号段) → 六位代码。页面发来的个股是不带前缀的六位代码,带前缀的也认;
 * sh000001 这类指数(和 sz000001 同号)、场内基金、港美股不算。
 */
export function stockCodeOf(query: string): string | null {
  const m = /^(sh|sz|bj)?(\d{6})$/i.exec(query);
  if (!m) return null;
  const symbol = symbolOf(m[2]!);
  if (!symbol) return null;
  return !m[1] || symbol === query.toLowerCase() ? m[2]! : null;
}

export async function liveQuotes(ctx: ServiceContext, body: Record<string, unknown>, signal: AbortSignal, deps: LiveQuotesDeps = {}): Promise<LiveQuotesView> {
  const raw = body.codes;
  if (!Array.isArray(raw) || !raw.every((c): c is string => typeof c === "string" && QUERY.test(c))) throw new ServiceError("bad_request", "codes 要是行情代码的数组");
  const codes = [...new Set(raw)];
  if (codes.length > LIVE_QUOTES_MAX) throw new ServiceError("bad_request", `一次最多 ${LIVE_QUOTES_MAX} 只`);
  if (!codes.length) return { status: "ok", evidence: [], from_background: 0, fetched: 0 };
  const fetch = deps.fetch ?? fetchEndpoint;
  const evidence: Evidence[] = [];
  let rest = codes, hit = 0;
  const stocks = new Map<string, string>();     // 查询代码 → 六位代码
  for (const q of codes) { const c = stockCodeOf(q); if (c) stocks.set(q, c); }
  if (servesFromFeeder(ctx, deps)) {
    const now = (deps.clock ?? (() => new Date()))(), nowMs = now.getTime();
    const pub = readPublicWatch(ctx.dataRoot, clockOf(now).day, nowMs);
    // 后台那一份停了(落后超过它节拍的三倍)就不拿它当现价:这一拍照旧现取
    const live = pub?.rows && nowMs - pub.at <= Math.max(SERVED_BEHIND_MS, pub.view.poll_ms * 3) ? pub.rows : null;
    if (live) {
      rest = [];
      for (const q of codes) {
        const row = stocks.has(q) ? live[stocks.get(q)!] : undefined;
        if (row) { evidence.push(...evidenceOf(row)); hit++; } else rest.push(q);
      }
    }
  }
  if (rest.length) {
    try {
      // 个股带上市场前缀再问:裸码里 000016、000688、000905 这几只和沪市指数同号,取数层会按指数取
      const ask = rest.map((q) => (stocks.has(q) ? symbolOf(stocks.get(q)!)! : q));
      const got = await fetch(ctx, { endpoint: "tx_quotes_batch", args: { codes: ask }, consistency: { mode: "fresh" }, transient: true, signal });
      const more = (got.envelope as { evidence?: unknown }).evidence;
      if (Array.isArray(more)) for (const e of more as Evidence[]) if (e && typeof e.record_key === "string" && typeof e.field === "string") evidence.push(e);
    } catch (e) {
      // 现取的这一部分没取到:后台那一份有的照样给,页面上只缺这几只
      if (!hit || signal.aborted) throw e;
    }
  }
  return { status: "ok", evidence, from_background: hit, fetched: rest.length };
}
