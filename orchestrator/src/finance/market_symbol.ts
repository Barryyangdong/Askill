const US_TICKER = /^[A-Z][A-Z0-9]{0,9}(?:[.-][A-Z0-9]{1,4})?$/;

export function normalizeMarketSymbol(value: unknown): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;

  let m = /^(?:sh|sz|bj)(\d{6})$/i.exec(raw);
  if (m) return m[1]!;
  m = /^(\d{6})\.(?:sh|sz|bj)$/i.exec(raw);
  if (m) return m[1]!;
  if (/^\d{6}$/.test(raw)) return raw;

  m = /^hk[:.]?(\d{1,5})$/i.exec(raw);
  if (!m) m = /^(\d{1,5})\.hk$/i.exec(raw);
  const hkDigits = m?.[1] ?? (/^\d{1,5}$/.test(raw) ? raw : null);
  if (hkDigits) return `${hkDigits.padStart(5, "0")}.HK`;

  // 兼容腾讯批量行情的 `usAAPL` 以及常见的 `US:AAPL`。
  // 🔴 不能对无分隔符写 `/i`：`USB` 本身就是合法美股代码，会被误拆成 `B`。
  m = /^us([A-Z][A-Za-z0-9]{0,9}(?:[.-][A-Za-z0-9]{1,4})?)$/.exec(raw);
  if (!m) m = /^us[:.]([a-z][a-z0-9]{0,9}(?:[.-][a-z0-9]{1,4})?)$/i.exec(raw);
  const ticker = (m?.[1] ?? raw).toUpperCase();
  return US_TICKER.test(ticker) ? ticker : null;
}

export const A_SHARE = /^\d{6}$/;
/**
 * 六位代码里不是股票的:1、5 开头的基金 / ETF / LOF / 债券 / 可转债 / 深市回购,沪市 01、02 开头的国债,204 开头的沪市国债逆回购。
 * 🔴 交易日志只算 A 股股票:ETF、债券混进来会算进股票的胜率和纪律统计,还会按股票扣印花税(审计 2026-10-11 Codex 范围 2 第 7 条)。
 *    持仓页照常算它们(那是资产),只是不进交易日志。B 股另由持仓页的规则提示。
 */
export const CN_NOT_STOCK = /^(?:[15]\d{5}|0[12]\d{4}|204\d{3})$/;
/** 能进交易日志的代码:A 股股票(六位代码、不是基金债券回购) */
export const isJournalSymbol = (symbol: string): boolean => A_SHARE.test(symbol) && !CN_NOT_STOCK.test(symbol);
