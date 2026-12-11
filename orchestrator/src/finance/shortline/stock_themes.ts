/**
 * 个股所属题材(stock_themes):在题材全集(theme_universe.ts,盯盘「全部题材」「题材成分股」用的同一份名单)里
 * 找成分股有这只的题材。只读本机存的名单文件,不去源站,点开个股抽屉马上就有。
 * 还没有名单(刚装好、从没取到过)时在后台去取一份,这次回空并写明原因。
 */
import type { StockThemeRow, StockThemes } from "../contract/stock.ts";
import { ServiceError, type ServiceContext } from "../../service.ts";
import { kickUniverse, latestUniverse, UNIVERSE_SOURCE, type Universe } from "./theme_universe.ts";
import { watchConfig } from "./watch_config.ts";
import { symbolOf } from "./theme_calc.ts";

/** 题材全集里这只所在的题材:二级在前(成分股少的、更具体的排前面),一级行业在后 */
/** deny:名字含这些词的概念不算题材(盯盘配置里的属性 / 风格类屏蔽词;名单是旧规则建的也照样滤掉) */
export function themesOfStock(u: Universe, symbol: string, deny: readonly string[] = []): StockThemeRow[] {
  const code = symbolOf(symbol);
  if (!code) return [];
  const names = new Map(u.themes.map((t) => [t.code, t.name]));
  const rows: StockThemeRow[] = [];
  for (const t of u.themes) {
    if (!t.members.includes(code) && !(t.em_added ?? []).includes(code)) continue;
    if (t.kind === "concept" && deny.some((w) => t.name.includes(w))) continue;
    rows.push({ code: t.code, name: t.name, level: t.level, kind: t.kind, parent: t.parent ? names.get(t.parent) ?? null : null, members: t.members.length });
  }
  return rows.sort((a, b) => b.level - a.level || a.members - b.members || a.name.localeCompare(b.name, "zh"));
}

export async function stockThemes(ctx: ServiceContext, root: string, query: Record<string, string>): Promise<StockThemes> {
  const symbol = (query.symbol ?? "").trim();
  if (!/^\d{6}$/.test(symbol) || !symbolOf(symbol)) throw new ServiceError("bad_query", "symbol 要写成 6 位 A 股股票代码");
  const u = latestUniverse(root);
  if (!u) {
    kickUniverse(ctx);
    return { symbol, date: null, source: UNIVERSE_SOURCE, themes: [], note: "题材名单还没取到，正在后台取，稍后再打开" };
  }
  const cfg = (await watchConfig(ctx)).universe;
  const themes = themesOfStock(u, symbol, [...cfg.concept_name_deny, ...cfg.em_extra_name_deny]);
  return { symbol, date: u.date, source: UNIVERSE_SOURCE, themes, ...(themes.length ? {} : { note: `${u.date} 的题材名单里没有这只` }) };
}
