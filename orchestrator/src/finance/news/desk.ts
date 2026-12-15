/**
 * 消息台:A 股快讯合流 → 按交易日存档 → 程序打题材 / 个股标签 → 配上点名个股的盘面反应。
 *
 * 🔴 全部是程序算的事实:命中了哪个词、这只票此刻涨跌多少、有没有涨停、消息后几分钟封板。
 *    不判断利好利空,不预测,不推荐。
 * 存档:<dataRoot>/news/flash-<YYYY-MM-DD>.json,只存公开快讯;后台每分钟(交易时段)取一轮并进来,
 *    页面打开时也会取一轮。没开机的时段没有存档,页面写明存档从几点起。
 */
import fs from "node:fs";
import path from "node:path";
import { fetchEndpoint, ServiceError, type ServiceContext } from "../../service.ts";
import { readRawDoc } from "../candidates.ts";
import { parsePool, parseReasons, type ZtStock } from "../review_tiers.ts";
import { latestUniverse } from "../shortline/theme_universe.ts";
import { marketQuotes, type MarketQuote } from "../shortline/market_scan.ts";
import { phaseOf } from "../shortline/watch.ts";
import { clockOf,fetchTodayCalendar } from "../shortline/intraday.ts";
import { writePrivateJson } from "../shortline/monitor_state.ts";
import type { DeskItem, NewsDesk } from "../contract/news.ts";
import { buildDict, mergeInto, minutesToSeal, tagItem, type FlashItem, type TagDict } from "./tag.ts";

export type { DeskItem, NewsDesk, StockReaction } from "../contract/news.ts";

interface Archive { schema: 1; day: string; updated_at: string; items: FlashItem[] }
interface Status { at: string; sources_ok: string[]; failures: { source: string; error: string }[] }

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const KEEP_PER_DAY = 1500;
const archiveFile = (ctx: Pick<ServiceContext, "dataRoot">, day: string) => path.join(ctx.dataRoot, "news", `flash-${day}.json`);
const statusFile = (ctx: Pick<ServiceContext, "dataRoot">) => path.join(ctx.dataRoot, "news", "status.json");

export function readArchive(ctx: Pick<ServiceContext, "dataRoot">, day: string): FlashItem[] {
  try {
    const a = JSON.parse(fs.readFileSync(archiveFile(ctx, day), "utf8")) as Archive;
    return Array.isArray(a.items) ? a.items : [];
  } catch { return []; }
}
function readStatus(ctx: Pick<ServiceContext, "dataRoot">): Status | null {
  try { return JSON.parse(fs.readFileSync(statusFile(ctx), "utf8")) as Status; } catch { return null; }
}

const isItem = (x: unknown): x is FlashItem => !!x && typeof x === "object" && typeof (x as FlashItem).id === "string"
  && typeof (x as FlashItem).time === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test((x as FlashItem).time) && typeof (x as FlashItem).title === "string";

/** 取一轮快讯并进各天的存档。fresh=false 时 60 秒内的快照直接用 */
export async function pullFlash(ctx: ServiceContext, signal: AbortSignal, fresh: boolean): Promise<Status> {
  const r = await fetchEndpoint(ctx, { endpoint: "cn_news_flash", consistency: fresh ? { mode: "fresh" } : { mode: "prefer_cache", max_age_ms: 60_000 }, signal });
  const env = r.envelope as { status?: string; reason?: string; extra?: { items?: unknown[]; sources_ok?: string[]; failures?: { source: string; error: string }[] } };
  const items = (env.extra?.items ?? []).filter(isItem).map((x) => ({ ...x, also: Array.isArray(x.also) ? x.also : [], src_themes: x.src_themes ?? [], src_stocks: x.src_stocks ?? [] }));
  const status: Status = {
    at: r.fetched_at,
    sources_ok: env.extra?.sources_ok ?? [],
    failures: env.status === "failed" && !env.extra?.failures?.length ? [{ source: "全部", error: env.reason ?? "没取到" }] : (env.extra?.failures ?? []),
  };
  const byDay = new Map<string, FlashItem[]>();
  for (const it of items) byDay.set(it.time.slice(0, 10), [...(byDay.get(it.time.slice(0, 10)) ?? []), it]);
  for (const [day, list] of byDay) {
    const merged = mergeInto(readArchive(ctx, day), list, r.fetched_at).slice(0, KEEP_PER_DAY);
    writePrivateJson(archiveFile(ctx, day), { schema: 1, day, updated_at: r.fetched_at, items: merged } satisfies Archive);
  }
  writePrivateJson(statusFile(ctx), status);
  return status;
}

// ---------------------------------------------------------------- 题材 / 个股词表与盘面

type Doc = { envelope: unknown; out_dir: string };
const docOf = (ctx: ServiceContext, r: Doc) => {
  const evs = (r.envelope as { evidence?: { raw_ref?: unknown }[] })?.evidence;
  const ref = (Array.isArray(evs) ? evs : []).map((e) => (typeof e?.raw_ref === "string" ? e.raw_ref : "")).find(Boolean);
  return ref ? readRawDoc(ctx, r.out_dir, ref) : null;
};

export interface Market {
  pool: Map<string, ZtStock>;
  reasons: Map<string, string[]>;
  quotes: Map<string, MarketQuote>;
  hot: { name: string; limit_up: number }[];
  notes: string[];
}

/**
 * 涨停池、涨停原因的缓存能用多久:盘中 1 分钟;当天 15:30 以后只认收盘后取的那份(缓存年龄不超过 15:30 到现在);
 * 往日的定了型,一天内都用缓存。
 */
export function poolMaxAge(day: string, clock: { day: string; hm: string }): number {
  if (day !== clock.day) return 24 * 3600_000;
  const [h, m] = clock.hm.split(":").map(Number);
  const sinceClose = (h! * 60 + m! - (15 * 60 + 30)) * 60_000;
  return Math.max(60_000, sinceClose);
}

/** 当天涨停池、涨停原因、全市场报价(后台扫描有就用,不另取) */
export async function marketOf(ctx: ServiceContext, day: string, signal: AbortSignal): Promise<Market> {
  const notes: string[] = [];
  const clock = clockOf(new Date());
  const live = day === clock.day;
  const weekend = [0,6].includes(new Date(day+"T00:00:00Z").getUTCDay());
  const inactive = day>clock.day||weekend||(live&&(clock.hm<"09:30"||
    (await fetchTodayCalendar(ctx,day,fetchEndpoint,signal))?.is_today_trading_day===false));
  if(inactive)return {pool:new Map(),reasons:new Map(),quotes:new Map(),hot:[],notes:["休市或盘前，仅展示消息，暂无当日交易读数。"]};
  const consistency = { mode: "prefer_cache" as const, max_age_ms: poolMaxAge(day, clock) };
  const [poolDoc, reasonDoc] = await Promise.all([
    fetchEndpoint(ctx, { endpoint: "em_zt_pool", args: { date: day.replace(/-/g, "") }, consistency, signal }).then((r) => docOf(ctx, r)).catch((e) => { if (signal.aborted) throw e; return null; }),
    fetchEndpoint(ctx, { endpoint: "ths_hot_reason", args: { date: day }, consistency, signal }).then((r) => docOf(ctx, r)).catch((e) => { if (signal.aborted) throw e; return null; }),
  ]);
  const stocks = parsePool(poolDoc);
  if (!stocks) notes.push("涨停池没取到（盘前、休市日如此），涨停和封板时间这次标不出来");
  const pool = new Map((stocks ?? []).map((s) => [s.symbol, s]));
  const reasons = parseReasons(reasonDoc);
  if (!reasonDoc) notes.push("涨停原因没取到，题材词表只用题材名单");
  const count = new Map<string, number>();
  for (const [code, tags] of reasons) if (pool.has(code)) for (const t of tags) count.set(t, (count.get(t) ?? 0) + 1);
  const hot = [...count].map(([name, limit_up]) => ({ name, limit_up })).sort((a, b) => b.limit_up - a.limit_up || a.name.localeCompare(b.name, "zh-CN")).slice(0, 15);
  const quotes = new Map<string, MarketQuote>();
  if (live) for (const q of marketQuotes(ctx)) quotes.set(q.symbol.slice(-6), q);
  return { pool, reasons, quotes, hot, notes };
}

const dictCache = new Map<string, { at: number; dict: TagDict }>();
export function dictOf(ctx: ServiceContext, day: string, market: Market): TagDict {
  const key = `${ctx.dataRoot}\u0000${day}\u0000${market.reasons.size}\u0000${market.quotes.size > 0}`;
  const hit = dictCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.dict;
  const uni = latestUniverse(ctx.dataRoot, day) ?? latestUniverse(ctx.dataRoot);
  const themes = [...[...market.reasons.values()].flat(), ...(uni?.themes ?? []).filter((t) => t.kind !== "industry1").map((t) => t.name)];
  const stocks: [string, string][] = [
    ...Object.entries(uni?.stocks ?? {}).map(([c, s]) => [c, s[0]] as [string, string]),
    ...[...market.quotes.values()].map((q) => [q.symbol, q.name] as [string, string]),
    ...[...market.pool.values()].map((s) => [s.symbol, s.name] as [string, string]),
  ];
  const dict = buildDict({ themes, stocks });
  dictCache.set(key, { at: Date.now(), dict });
  return dict;
}

export function decorate(items: FlashItem[], dict: TagDict, market: Market): DeskItem[] {
  const hot = new Map(market.hot.map((h) => [h.name, h.limit_up]));
  return items.map(({ src_themes, src_stocks, ...rest }) => {
    const tags = tagItem({ ...rest, src_themes, src_stocks }, dict);
    return {
      ...rest,
      themes: tags.themes.map((t) => ({ ...t, limit_up: hot.get(t.name) ?? null })),
      stocks: tags.stocks.map((s) => {
        const z = market.pool.get(s.code);
        const q = market.quotes.get(s.code);
        return { ...s, pct: q?.pct ?? null, limit_up: !!z, first_seal: z?.first_seal ?? null, seal_after_min: z ? minutesToSeal(rest.time, z.first_seal) : null };
      }),
    };
  });
}

// ---------------------------------------------------------------- 视图

/** 最近一轮取数超过 90 秒就算旧了(后台循环盘中每分钟一轮) */
export const pullStale = (status: { at?: string } | null, now: number) => !status?.at || !(now - Date.parse(status.at) < 90_000);

const pulling = new Map<string, Promise<Status>>();
/** 同一时刻只取一轮;页面打开和后台循环撞上时共用一次 */
export function pullOnce(ctx: ServiceContext, signal: AbortSignal, fresh: boolean): Promise<Status> {
  const busy = pulling.get(ctx.dataRoot);
  if (busy) return busy;
  const p = pullFlash(ctx, signal, fresh).finally(() => pulling.delete(ctx.dataRoot));
  pulling.set(ctx.dataRoot, p);
  return p;
}

export async function newsDesk(ctx: ServiceContext, query: Record<string, string>, signal: AbortSignal): Promise<NewsDesk> {
  const today = clockOf(new Date()).day;
  const day = query.day ?? today;
  if (!DAY.test(day) || day > today) throw new ServiceError("bad_query", "day 要写成 YYYY-MM-DD,且不能是未来的日子");
  if (query.refresh !== undefined && query.refresh !== "1") throw new ServiceError("bad_query", "refresh 只能是 1");
  const notes: string[] = [];
  let status = readStatus(ctx);
  // 后台每分钟在取:最近一轮还新鲜就直接读存档;旧了在后台补一轮,页面下次轮询就能看到;只有点刷新或存档还空着才等它取完
  if (day === today && (query.refresh === "1" || pullStale(status, Date.now()))) {
    const refresh = query.refresh === "1";
    const p = pullOnce(ctx, AbortSignal.timeout(90_000), refresh);
    if (refresh || !readArchive(ctx, day).length) {
      try { status = await p; }
      catch (e) { if (signal.aborted) throw e; notes.push(`这一轮快讯没取到（${e instanceof Error ? e.message.slice(0, 80) : "未知原因"}），下面是存档`); }
    } else p.catch(() => {});
  }
  const items = readArchive(ctx, day).slice(0, 400);
  if (!items.length) notes.push(day === today ? "今天还没有存到快讯" : "这天没有快讯存档：只存工作台开着时取到的快讯");
  const market = await marketOf(ctx, day, signal);
  notes.push(...market.notes);
  if (day === today && !market.quotes.size && ["morning", "afternoon", "auction", "closing_auction"].includes(phaseOf(new Date()))) notes.push("全市场扫描没在跑，个股涨跌这次不显示（打开盯盘的持续监测后会有）");
  const dict = dictOf(ctx, day, market);
  return {
    day, today,
    updated_at: status?.at ?? null,
    coverage_from: items.length ? items[items.length - 1]!.time : null,
    sources_ok: status?.sources_ok ?? [],
    failures: status?.failures ?? [],
    items: decorate(items, dict, market),
    hot_themes: market.hot,
    notes,
  };
}
