/**
 * 战法里「在我的自选里」这一条要用的自选名单：规则里用到它时，随回测、今日入选、模式回测和账本的请求交给 Python。
 *
 * 🔴 只读台账里的「我的自选」（watch）一种，只取 A 股 6 位代码、去重排序；不写台账，不读持仓、成交（持仓不进任何规则）。
 *    名单只随这一次请求走，不落进回测记录和账本状态。规则没用到就什么都不带；台账读不到也不带 ——
 *    Python 那边按缺数据处理，并在报告说明里写「没有拿到自选名单」。
 */
import { ledgerList, type ServiceContext } from "../service.ts";

export async function tacticContext(ctx: ServiceContext, rules: unknown): Promise<{ context?: { watchlist: string[] } }> {
  if (!JSON.stringify(rules ?? null).includes('"in_watchlist"')) return {};
  try {
    const rows = (await ledgerList(ctx, "watch")).watch ?? [];
    const codes = rows.map((r) => (typeof r.symbol === "string" ? r.symbol : "")).filter((s) => /^\d{6}$/.test(s));
    return { context: { watchlist: [...new Set(codes)].sort() } };
  } catch { return {}; }
}
