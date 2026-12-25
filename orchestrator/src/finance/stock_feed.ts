/**
 * 「我的票」的公告、新闻:一次给一批股票的,页面只发一个请求(原来一只一个,自选多了自己把并发名额挤满)。
 *
 * - 数据按代码存在取数快照里,和个股页、K 线公告标记看单只时是同一份(cninfo_announcements / em_stock_news 默认参数)。
 * - 请求里不等上游:有的直接回(过了有效期的先回旧的、后台补),没有的在后台取,回里写明哪几只正在取、哪几只没取到和原因。
 *   每只都带它自己取到的时刻。
 * 🔴 名单是用户自己的自选和持仓:只在请求体里,不写进任何文件、日志(所以走 POST,不放网址里)。
 */
import { fetchEndpoint, ServiceError, snapshotFileOf, type FetchResult, type ServiceContext } from "../service.ts";
import { readSnapshot } from "../snapshot.ts";
import { registerView } from "../views.ts";
import { fetchBehind, fetchingBehind } from "./shortline/behind.ts";
import { cachedNames } from "./shortline/stock_cache.ts";
import type { FeedEvidence, FeedKind, StockFeed } from "./contract/batch.ts";
import { currentSymbolIndex } from "./symbol_index.ts";

export const FEEDS = {
  filings: { endpoint: "cninfo_announcements", ttlMs: 30 * 60_000 },
  news: { endpoint: "em_stock_news", ttlMs: 15 * 60_000 },
} as const satisfies Record<FeedKind, { endpoint: string; ttlMs: number }>;
export const FEED_MAX = 500;

export interface StockFeedDeps { fetch?: typeof fetchEndpoint; now?: () => number }

const feedKey = (ctx: ServiceContext, kind: FeedKind, code: string) => `feed:${ctx.dataRoot}:${kind}:${code}`;

async function load(ctx: ServiceContext, kind: FeedKind, code: string, fetch: typeof fetchEndpoint): Promise<void> {
  const r = await fetch(ctx, { endpoint: FEEDS[kind].endpoint, symbol: code, refresh: true, timeout_ms: 60_000 });
  const env = r.envelope as { status?: unknown; evidence?: unknown; errors?: { error?: unknown }[] };
  if (env.status !== "failed" && Array.isArray(env.evidence) && env.evidence.length) return;
  const why = env.errors?.[0]?.error;
  throw new Error(typeof why === "string" && why ? why.slice(0, 160) : "没取到");
}

const EVIDENCE = ["field", "value", "period", "as_of", "record_key", "note"] as const;
const slim = (e: unknown): FeedEvidence => Object.fromEntries(EVIDENCE.filter((k) => (e as Record<string, unknown>)[k] !== undefined).map((k) => [k, (e as Record<string, unknown>)[k]])) as unknown as FeedEvidence;

export function stockFeed(ctx: ServiceContext, kind: FeedKind, codes: readonly string[], refresh = false, deps: StockFeedDeps = {}): StockFeed {
  const now = (deps.now ?? Date.now)(), { endpoint, ttlMs } = FEEDS[kind];
  const out: StockFeed = { kind, items: {}, names: namesOf(ctx, codes), pending: [], failed: [] };
  let stale = false;
  for (const code of codes) {
    if (!/^\d{6}$/.test(code)) { out.failed.push({ code, reason: "只有沪深京股票有这一项" }); continue; }
    const at = snapshotFileOf(ctx, { endpoint, symbol: code });
    const snap = readSnapshot<FetchResult>(at.root, at.key, { remember: false });
    if (snap) {
      const evidence = (snap.payload.envelope as { evidence?: unknown }).evidence;
      out.items[code] = { fetched_at: snap.fetched_at, evidence: Array.isArray(evidence) ? evidence.map(slim) : [] };
    }
    const key = feedKey(ctx, kind, code);
    if (snap && !refresh && !fetchingBehind(key) && now - Date.parse(snap.fetched_at) < ttlMs) continue;
    const got = fetchBehind(key, () => load(ctx, kind, code, deps.fetch ?? fetchEndpoint), now);
    if (got.pending) { stale = true; if (!snap) out.pending.push(code); }
    else if (!snap) out.failed.push({ code, reason: got.reason });
  }
  return stale ? { ...out, stale: true } : out;
}

/** 名字从本机名单里查,不为它去取行情 */
let index: { version: string; names: Map<string, string> } | null = null;
function namesOf(ctx: ServiceContext, codes: readonly string[]): Record<string, string> {
  const body = currentSymbolIndex(ctx);
  if (body && index?.version !== body.version) {
    const names = body.names.split("\n");
    index = { version: body.version, names: new Map(body.codes.split("\n").map((c, i) => [c, names[i] ?? ""])) };
  }
  const saved = cachedNames(ctx);
  return Object.fromEntries(codes.flatMap((c) => { const n = (body && index?.names.get(c)) || saved[c]; return n ? [[c, n]] : []; }));
}

export function stockFeedAct(ctx: ServiceContext, body: Record<string, unknown>): StockFeed {
  const { kind, codes } = body;
  if (kind !== "filings" && kind !== "news") throw new ServiceError("bad_query", "请指定公告或新闻。");
  if (!Array.isArray(codes) || codes.length > FEED_MAX || !codes.every((c) => typeof c === "string" && /^[0-9A-Za-z.^-]{1,16}$/.test(c))) throw new ServiceError("bad_query", "股票名单不对。");
  return stockFeed(ctx, kind, [...new Set(codes as string[])], body.refresh === true);
}

registerView({ id: "stock_feed", label: "我的票 · 公告与新闻",
  run: async () => { throw new ServiceError("bad_query", "名单不放在网址里,请用 POST。"); },
  act: async (ctx, body) => stockFeedAct(ctx, body) });
