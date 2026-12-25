/**
 * 北交所老代码 → 现在的代码。
 *
 * 北交所 2025-05-06 先换了 6 只、2025-10-09 换完其余 242 只，都改成 920 开头，老代码随之停用。
 * 用户以前记下的成交、持有、自选可能还是老代码，和换代码以后的新代码是同一只股票：读出来、比对、问行情之前都先过这里，存着的不改写。
 * 🔴 不能拿老代码去问行情：腾讯照样回一个价，时间还写着今天，其实是停用前留下的；日 K 也停在几年前。
 * 战法面板同样从头到尾按现在的代码存（backtest/tactics/panel.py）。
 *
 * 对照表是交易所公布的，只有 knowledge/market/bse-code-map.json 一份，Python 那边（backtest/tactics/bse_codes.py）读的也是它。
 * 页面也用这个文件（经 market_symbol.ts），所以表按 JSON 模块引入，不在这里读文件。
 */
import TABLE from "../../../knowledge/market/bse-code-map.json" with { type: "json" };

/** 换代码那天 → 那天换的（老代码 → 新代码） */
const switched: [day: string, pairs: Record<string, string>][] = Object.entries(TABLE.switched);
const current = new Map(switched.flatMap(([, pairs]) => Object.entries(pairs)));
const former = new Map(switched.flatMap(([day, pairs]) => Object.entries(pairs).map(([old, now]) => [now, { code: old, until: day }] as const)));

/** 现在的代码；不是北交所老代码的原样返回 */
export const currentCode = (code: string): string => current.get(code) ?? code;

/** 这只股票那一天用的老代码；没换过代码、或那天已经换了，返回 null。`day` 是 YYYY-MM-DD */
export function codeBackThen(code: string, day: string): string | null {
  const was = former.get(code);
  return was && day < was.until ? was.code : null;
}

/** 记录里的 `symbol` 是老代码就换成现在的，其余字段不动；不用换的原样返回同一个对象 */
export function withCurrentCode<T extends object>(record: T): T {
  const symbol = (record as { symbol?: unknown }).symbol;
  if (typeof symbol !== "string") return record;
  const now = currentCode(symbol);
  return now === symbol ? record : { ...record, symbol: now };
}
