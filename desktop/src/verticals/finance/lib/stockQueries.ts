/**
 * 个股相关的公开读数：报价、K 线、短线档案、公告、快讯存档（消息台）、财报前瞻。
 * 全走统一查询层（query/cached.ts 的 cachedQuery）：查询键全站一份（个股页、抽屉、今日速览、消息栏目共用），
 * 都是全市场公开行情，记住上一次（remember，存 IndexedDB）——下次打开先摆上次的、带着当初的时刻，同时去取新的。
 * 不放持仓、成交、自选这些个人的东西：哪些代码要看由调用方定，这里只按代码取公开读数。
 */
import type { NewsDesk } from "../../../../../orchestrator/src/finance/contract/news.ts";
import type { StockDossier } from "../../../../../orchestrator/src/finance/contract/stock.ts";
import { beijingToday } from "../../../core/lib/beijingTime.ts";
import { api, type Announcement, type Quote } from "./api.ts";
import { backend, withSignal } from "./backend.ts";
import { chartRequest, type Adjust, type Period } from "./chartRequest.ts";
import type { EarningsBriefResult } from "./earningsBrief.ts";
import { parseKline, type KlineResult } from "./klineView.ts";
import { cachedQuery, pastDay } from "./query/cached.ts";
import { queryKeys } from "./query/keys.ts";

const MIN = 60_000;
const always = () => true;

/** 一只票的最新报价（抽屉页头、个股页）。盘中按 15 秒算新鲜，调用方另设轮询 */
export const quoteQuery = cachedQuery<Quote | null, string>({
  key: (symbol) => queryKeys.market.stock("quote", symbol),
  id: (symbol) => symbol,
  fetch: async (symbol, { signal, refresh }) => {
    const m = await withSignal(signal, () => api.quote(symbol, refresh));
    return m[symbol] ?? Object.values(m)[0] ?? null;
  },
  ttl: (q) => (q ? 15_000 : 0),
  remember: always,
  rememberValue: (q) => q != null,
});

export interface KlineParams { symbol: string; period: Period; adjust: Adjust }

/** K 线（K 线工具）：同一只、同一周期和复权 30 秒内不重取；没画出来的不算数（下次照常重取，也不记住） */
export const klineQuery = cachedQuery<KlineResult, KlineParams>({
  key: (p) => queryKeys.market.stock("kline", chartRequest(p.symbol, p.period, p.adjust).key),
  id: (p) => chartRequest(p.symbol, p.period, p.adjust).key,
  fetch: async (p, { signal, refresh }) => {
    try {
      // 港美股不传复权：页面上不显示这个选项（chartRequest 只给 A 股带 adjust）
      return parseKline(await backend.runTool<unknown>("kline", chartRequest(p.symbol, p.period, p.adjust).body, signal, refresh ? "fresh" : "prefer"));
    } catch (e) {
      if (signal.aborted) throw e;
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  },
  ttl: (r) => (r.ok ? 30_000 : 0),
  acrossPeriods: (p) => p.period === "week" || p.period === "month",
  remember: always,
  rememberValue: (r) => r.ok,
});

/** 短线档案（视图 stock_shortline）：今天的 1 分钟，往日 30 分钟 */
export const dossierQuery = cachedQuery<StockDossier, { symbol: string; date?: string }>({
  key: ({ symbol, date }) => queryKeys.market.stock("dossier", symbol, date ?? "latest"),
  id: ({ symbol, date }) => symbol + ":" + (date ?? "latest"),
  fetch: ({ symbol, date }, { signal }) => backend.stockDossier(symbol, date, signal),
  ttl: (_d, { date }) => (pastDay(date) ? 30 * MIN : MIN),
  acrossPeriods: ({ date }) => pastDay(date),
  remember: always,
});

/** 一只票最近的公告（巨潮）：一小时内不重取；个股消息栏目、K 线公告标记、今日速览「和我的票有关」共用 */
export const filingsQuery = cachedQuery<Announcement[], string>({
  key: (code) => queryKeys.market.stock("filings", code),
  id: (code) => code,
  fetch: (code, { signal, refresh }) => withSignal(signal, () => api.announcements(code, refresh)),
  ttl: () => 60 * MIN,
  acrossPeriods: true,
  remember: always,
});

/** 某天的消息台存档（快讯配题材、个股标签）：今天的 1 分钟，往日 30 分钟 */
export const deskQuery = cachedQuery<NewsDesk, string>({
  key: (day) => queryKeys.market.stock("flash", day),
  id: (day) => day,
  fetch: (day, { signal, refresh }) => backend.newsDesk({ day, refresh }, signal),
  ttl: (_d, day) => (day < beijingToday() ? 30 * MIN : MIN),
  acrossPeriods: (day) => pastDay(day),
  remember: always,
});

/** 财报前瞻与复盘：半小时内不重取（财报日、预期一天里不怎么变） */
type EarningsKey = string | {symbol:string;asOf:string};
const earningsKey = (p:EarningsKey)=>typeof p==="string"?p:`${p.symbol}:${p.asOf}`;
export const earningsQuery = cachedQuery<EarningsBriefResult, EarningsKey>({
  key: (p) => queryKeys.market.stock("earnings", earningsKey(p)),
  id: earningsKey,
  fetch: async (symbol, { refresh }) => {
    if(typeof symbol==="string") return backend.earningsBrief({ symbol, refresh });
    const result=await backend.earningsBrief({...symbol,refresh});
    if(result.as_of!==symbol.asOf) throw Error("来源未确认财报回看日，已隔离当前数据。");
    return result;
  },
  ttl: () => 30 * MIN,
  acrossPeriods: true,
  remember: always,
});
