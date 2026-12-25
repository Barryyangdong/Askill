import { ledgerList, ledgerReplace, registerLedgerAdmit, ServiceError } from "../service.ts";
import { registerView } from "../views.ts";
import { currentCode } from "./bse_codes.ts";
import { warmAnnouncements } from "./events.ts";
import { normalizeMarketSymbol } from "./market_symbol.ts";

// 单条写自选(个股页的「加自选」、助手记一笔):存的同时后台先把它的公告取上
registerLedgerAdmit("watch", (record, _existing, ctx) => {
  if (typeof record.symbol === "string") warmAnnouncements(ctx, [currentCode(record.symbol)]);
});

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
    let added: string[] = [];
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
        added = fresh;
        // 旧重复记录可能各有备注，保留原文；按代码移除会删除所有匹配项。
        return [...kept, ...fresh.map(symbol => ({ symbol }))];
      },
    });
    warmAnnouncements(ctx, added);
    return { added: added.length, records: (await ledgerList(ctx, "watch")).watch ?? [] };
  },
});
