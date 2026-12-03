/**
 * 个股页（components/StockPage.tsx）的纯逻辑：进门落到哪只、哪个栏目，指标带里的研究近况。
 */
import type { RunListItem } from "./backend.ts";
import { normalizeMarketSymbol } from "./marketSymbol.ts";

export type StockTab = "chart" | "fundamentals" | "research" | "debate";
export type StockRoute = "workbench" | "research" | "debate";
export const TAB_KEYS: StockTab[] = ["chart", "fundamentals", "research", "debate"];
export const TAB_LABEL: Record<StockTab, string> = { chart: "走势", fundamentals: "财报和事件", research: "深度研究", debate: "多空辩论" };

/** 地址里的 ?tab=：旧的 overview（个股深挖的概览）就是现在的走势 */
export function tabFromParam(value: string | null): StockTab | null {
  if (value === "overview") return "chart";
  return TAB_KEYS.includes(value as StockTab) ? value as StockTab : null;
}

/** 上次看的那只和栏目（本机浏览器） */
export function readLastStock(raw: string | null): { symbol: string; tab: StockTab } {
  try {
    const value = JSON.parse(raw ?? "null") as { symbol?: unknown; tab?: unknown } | null;
    return { symbol: normalizeMarketSymbol(value?.symbol) ?? "", tab: tabFromParam(typeof value?.tab === "string" ? value.tab : null) ?? "chart" };
  } catch { return { symbol: "", tab: "chart" }; }
}

/** 进门落到哪只：地址 → 上次看的 → 最近访问的个股 → 自选第一只 */
export function landingSymbol(requested: string | null, last: string, recents: { kind: string; id: string }[], watch: string[]): string {
  return requested || last || normalizeMarketSymbol(recents.find(r => r.kind === "stock")?.id) || watch[0] || "";
}

/** 进门落到哪个栏目：地址 → /research、/debate 各自的栏目 → 上次的 */
export function landingTab(param: string | null, route: StockRoute, last: StockTab): StockTab {
  return tabFromParam(param) ?? (route === "research" ? "research" : route === "debate" ? "debate" : last);
}

/** 研究归档里这只最近一次运行 */
export function latestRunOf(runs: RunListItem[], symbol: string): RunListItem | null {
  return runs.filter(r => normalizeMarketSymbol(r.symbol) === symbol && !r.test_scenario)
    .sort((a, b) => String(b.started_at ?? "").localeCompare(String(a.started_at ?? "")))[0] ?? null;
}

