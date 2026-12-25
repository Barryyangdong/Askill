/**
 * 「盘面速查」的真实取数(assistant_market.ts 第一次调用时才加载)。
 * 读数都走取数层的缓存:盘中 1 分钟、收盘后只认收盘后取的那份、往日一天内都用缓存(和盯盘的消息同一条规则,见 news/desk.ts 的 poolMaxAge)。
 */
import { fetchEndpoint, type ServiceContext } from "../service.ts";
import { readRawDoc } from "./candidates.ts";
import { parsePool } from "./review_tiers.ts";
import { poolMaxAge } from "./news/desk.ts";
import { marketQuotes } from "./shortline/market_scan.ts";
import { clockOf, fetchTodayCalendar } from "./shortline/intraday.ts";
import { tradeWindow } from "./shortline/history.ts";
import { LINE_DAYS, LINE_LADDER, ladderIn, linesOf } from "./shortline/theme_line_day.ts";
import { latestUniverse } from "./shortline/theme_universe.ts";
import type { LookupDeps, LookupGot } from "./assistant_market.ts";

export function lookupDeps(ctx: ServiceContext): LookupDeps {
  const clock = () => clockOf(new Date());
  const consistency = (day: string) => ({ mode: "prefer_cache" as const, max_age_ms: poolMaxAge(day, clock()) });
  return {
    clock,
    todayTrading: async (signal) => (await fetchTodayCalendar(ctx, clock().day, fetchEndpoint, signal))?.is_today_trading_day ?? null,
    fetch: async (endpoint, args, day, signal) => {
      const r = await fetchEndpoint(ctx, { endpoint, args, consistency: consistency(day), signal });
      return { envelope: r.envelope, fetched_at: r.fetched_at } as LookupGot;
    },
    lines: async (day, ladder, signal) => {
      const { window, gap } = await tradeWindow(ctx, day, LINE_DAYS, signal);
      if (window.length < 2) return { why: gap ?? "列不出前几个交易日" };
      const past = await Promise.all(window.slice(0, -1).map(async (d) => {
        try { return ladderIn((await fetchEndpoint(ctx, { endpoint: LINE_LADDER, args: { date: d }, consistency: consistency(d), signal })).envelope, d); }
        catch (e) { if (signal.aborted) throw e; return null; }
      }));
      return linesOf(window, [...past, ladderIn(ladder, day)]);
    },
    pool: async (kind, day, signal) => {
      try {
        const r = await fetchEndpoint(ctx, { endpoint: kind === "zb" ? "em_zb_pool" : "em_dt_pool", args: { date: day.replaceAll("-", "") }, consistency: consistency(day), signal });
        const env = r.envelope as { status?: string; evidence?: { raw_ref?: unknown }[] };
        if (env.status === "failed") return null;
        const ref = (env.evidence ?? []).map((e) => (typeof e?.raw_ref === "string" ? e.raw_ref : "")).find(Boolean);
        const stocks = parsePool(ref ? readRawDoc(ctx, r.out_dir, ref) : null);
        return stocks?.map((s) => ({ code: s.symbol, name: s.name, boards: s.boards, broken_times: s.broken_times ?? null })) ?? null;
      } catch (e) {
        if (signal.aborted) throw e;
        return null;
      }
    },
    quotes: (day) => {
      const out = new Map<string, { name: string; pct: number | null }>();
      if (day !== clock().day) return out;
      for (const q of marketQuotes(ctx)) out.set(q.symbol.slice(-6), { name: q.name, pct: q.pct });
      return out;
    },
    universe: (day) => {
      const uni = latestUniverse(ctx.dataRoot, day) ?? latestUniverse(ctx.dataRoot);
      if (!uni) return null;
      return {
        themes: uni.themes.filter((t) => t.kind !== "industry1").map((t) => ({ name: t.name, members: t.members })),
        stocks: Object.fromEntries(Object.entries(uni.stocks).map(([c, s]) => [c.slice(-6), s[0]])),
      };
    },
  };
}
