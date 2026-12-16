/**
 * 只有盘中额外显示当日读数，复盘日和选择原因统一在页头说明。
 */
import { useQuery } from "@tanstack/react-query";
import { JourneyLink as Link } from "@/components/JourneyLink";
import { Num } from "@/components/ui/Num";
import { backend, withSignal, type PageResult } from "@/lib/backend";
import { cachedQuery, staleRefetch } from "@/lib/query/cached";
import { queryKeys } from "@/lib/query/keys";
import { exchangeHeadline, parseReview } from "@/lib/marketReview";
import { blockWhy } from "../blocks/common";
import { beijingText } from "../../../../core/lib/beijingTime.ts";

/**
 * 盘中读数：公开行情，进统一缓存（只在内存，按交易阶段隔开 —— 盘中读数过一个阶段就不算数，不记进浏览器）。
 * 交易时段 30 秒内算新鲜、每 60 秒重取一次；不在交易时段 5 分钟。来回切页面直接摆缓存里的，不再从「还在取」开始。
 */
export const livePulseQuery = cachedQuery<PageResult, void>({
  key: () => queryKeys.market.panel("review-pulse"),
  id: () => "review-pulse",
  fetch: (_, { signal, refresh }) => withSignal(signal, () => backend.page("review_pulse", { mode: "live", ...(refresh ? { refresh: true } : {}) })),
  ttl: page => page.context?.live ? 30_000 : 5 * 60_000,
});

export function LivePulse({ today, onClose }: { today?: string; onClose: () => void }) {
  const read = useQuery({
    ...livePulseQuery.options(),
    // 只有交易时段才值得轮询
    refetchInterval: query => {
      const own = (query.state.data as PageResult | undefined)?.context?.live ? 60_000 : false, retry = staleRefetch(query);
      return own === false ? retry : retry === false ? own : Math.min(own, retry);
    },
  });
  const page = read.data;
  const ctx = page?.context;
  const contextError = ctx && "error" in ctx && typeof ctx.error === "string" ? ctx.error : "";
  // 两次请求间可能已经收盘。确认不在交易时段时不补一条空状态，也不把上次的收盘数当成盘中数。
  if (ctx?.live === false && !contextError && !read.isError) return null;
  const mismatch = today && (ctx?.review_date ?? ctx?.last_trading_day) !== today;
  const R = page && ctx?.live && !mismatch && !contextError ? parseReview(page) : null;
  const head = R ? exchangeHeadline(R.breadth) ?? R.breadth : null;
  const S = R?.short;
  const hasReadings = Boolean(R && [S?.zt, S?.zb, S?.dt, R.breadth?.limitUp, R.breadth?.limitDown, head?.up, head?.down].some(Number.isFinite));
  const gap = page?.blocks.find(b => b.status !== "ok");
  const warning = read.isError ? `${hasReadings ? "刷新失败，显示上次盘中读数" : "盘中读数没取到"}：${read.error.message}`
    : !page ? "" : contextError || (!ctx?.live || mismatch ? "无法核对盘中行情日期，已略过当日读数"
    : gap ? `${gap.title || "盘中读数"}不完整：${blockWhy(gap)}` : !hasReadings ? "暂无可核验的盘中读数" : "");
  const stamp = page?.oldest_fetched_at ? beijingText(page.oldest_fetched_at, "time") : null;
  return (
    <div className="feed-pulse" role="status" aria-label="盘中读数">
      {read.isPending && <span aria-label="盘中读数还在取">正在取盘中读数…</span>}
      {hasReadings && <div className="feed-pulse-live">
          <span className="text-1"><span className="status-dot mr-1.5" data-live={!read.isError || undefined} aria-hidden="true" />今日盘中</span>
          {stamp && <span className="num text-3">{stamp}</span>}
          <span className="feed-pulse-item">涨停 <Num value={S?.zt ?? R?.breadth?.limitUp} digits={0} colorBy="up" /></span>
          <span className="feed-pulse-item">炸板 <Num value={S?.zb} digits={0} /></span>
          <span className="feed-pulse-item">跌停 <Num value={S?.dt ?? R?.breadth?.limitDown} digits={0} colorBy="down" /></span>
          {head && <span className="feed-pulse-item">上涨 <Num value={head.up} digits={0} colorBy="up" /> / 下跌 <Num value={head.down} digits={0} colorBy="down" /></span>}
      </div>}
      {warning && <span className="feed-pulse-warning">{warning}</span>}
      <div className="feed-pulse-actions">
        <Link to="/watch" className="feed-pulse-link">去盯盘</Link>
        <button type="button" className="feed-pulse-link" onClick={onClose}>切到收盘</button>
      </div>
    </div>
  );
}
