import { normalizeMarketSymbol } from "./marketSymbol.ts";
import { journeyHref, type JourneyContext } from "./workspaceJourney.ts";

export type StockTask = "debate" | "research";
export type ResearchTool = StockTask | "chat" | "mentor" | "tactics" | "backtest" | "review" | "tasks" | "reports";
export type ToolSource = "header" | "search" | "drawer" | "navigation";
type Location = { pathname: string; search: string; hash: string };
export type StockContext = { symbol: string; meta: { name?: string; date?: string | null; journey?: JourneyContext } };

// 只认眼前这只。最近访问、持仓、交易日志、其他页面的同名参数均不作为默认研究对象。
export function visibleStock(loc: Location, drawer: StockContext | null, replay: boolean): StockContext | null {
  if (replay) return null;
  const params = new URLSearchParams(loc.search);
  const match = /^\/s\/([^/]+)$/.exec(loc.pathname);
  const fromPage = ["/workbench", "/research", "/debate"].includes(loc.pathname) ? params.get("symbol") : match?.[1];
  const symbol = normalizeMarketSymbol(drawer?.symbol ?? fromPage ?? "");
  return symbol ? {symbol, meta: drawer?.meta ?? {}} : null;
}

export function stockTaskHref(task: StockTask, stock: StockContext, loc: Location, latest?: string): string {
  const q = new URLSearchParams({symbol: stock.symbol, tab: task});
  const date = stock.meta.journey?.date ?? stock.meta.date;
  if (date && date !== latest && /^\d{4}-\d{2}-\d{2}$/.test(date)) q.set("date", date);
  const fromReview = /^\/shortline(?:\/|$)/.test(loc.pathname);
  const sourceDay = fromReview && date !== latest ? date : undefined;
  return journeyHref("/workbench?" + q, loc.pathname, loc.search,
    {date: sourceDay ?? undefined, ...stock.meta.journey, hash: loc.hash});
}
export const watchHref = (symbol: string) => "/my-stocks?tab=watch&symbol=" + encodeURIComponent(symbol);
export function backtestSymbol(params: URLSearchParams): string | null {
  const symbol = params.get("symbol");
  return symbol && /^\d{6}$/.test(symbol) ? symbol : null;
}
