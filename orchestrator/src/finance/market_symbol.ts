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

