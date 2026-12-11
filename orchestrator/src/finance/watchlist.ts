import { ledgerList, ledgerReplace, ServiceError } from "../service.ts";
import { registerView } from "../views.ts";
import { normalizeMarketSymbol } from "./market_symbol.ts";

registerView({
  id: "watchlist", label: "自选",
  run: async ctx => (await ledgerList(ctx, "watch")).watch ?? [],
  act: async (ctx, body) => {
    const { action, symbols } = body;
    if (action !== "add" && action !== "remove" && action !== "replace") throw new ServiceError("bad_request", "未知自选操作");
    if (!Array.isArray(symbols) || symbols.some(s => typeof s !== "string" || !normalizeMarketSymbol(s))) {
      throw new ServiceError("bad_request", "请提供有效的股票代码");
    }
    const wanted = new Set(symbols.map(s => normalizeMarketSymbol(s)!));
    let added = 0;
    await ledgerReplace(ctx, {
      kind: "watch",
      match: row => {
        const code = normalizeMarketSymbol(row.symbol);
        return !!code && (action === "replace" || wanted.has(code));
      },
      records: current => {
        if (action === "remove") return [];
        const kept = current.filter(r => wanted.has(normalizeMarketSymbol(r.symbol)!));
        const existing = new Set(kept.map(r => normalizeMarketSymbol(r.symbol)));
        const fresh = [...wanted].filter(s => !existing.has(s));
        added = fresh.length;
        // 旧重复记录可能各有备注，保留原文；按代码移除会删除所有匹配项。
        return [...kept, ...fresh.map(symbol => ({ symbol }))];
      },
    });
    return { added, records: (await ledgerList(ctx, "watch")).watch ?? [] };
  },
});
