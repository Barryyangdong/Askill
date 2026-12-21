/**
 * 交易记录里只输了代码、没填名称的股票补上名字：逐笔核对、交易记录各张表统一显示「名字 + 代码」，查不到才只显示代码。
 *
 * 名字从公开的批量行情取（和「我的票」同一个来源），取过的记在内存里，之后不再取；取不到就照旧显示代码，不报错。
 * 只补显示用的名字，不改台账。🔴 只发代码去取公开行情，不带成交、持仓或金额。
 */
const A_SHARE = /^\d{6}$/;
const known = new Map<string, string>();

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object";

/** 数据里所有「有代码（symbol / code）、名字是空的或就是代码」的地方 */
function walk(v: unknown, visit: (o: Obj, code: string) => void, depth = 0): void {
  if (depth > 8 || !isObj(v)) return;
  if (Array.isArray(v)) { for (const x of v) walk(x, visit, depth + 1); return; }
  const code = typeof v.symbol === "string" ? v.symbol : typeof v.code === "string" ? v.code : null;
  if (code && A_SHARE.test(code) && "name" in v && (v.name === "" || v.name === null || v.name === code)) visit(v, code);
  for (const x of Object.values(v)) if (isObj(x)) walk(x, visit, depth + 1);
}

/** 补上名字（原地改，返回同一份）。fetchNames 只拿到还不知道名字的代码 */
export async function fillStockNames<T>(data: T, fetchNames: (codes: string[]) => Promise<Map<string, string>>): Promise<T> {
  const want = new Set<string>();
  walk(data, (_o, code) => { if (!known.has(code)) want.add(code); });
  if (want.size) {
    try {
      const got = await fetchNames([...want].slice(0, 300));
      for (const [k, v] of got) if (v) known.set(k, v);
    } catch { /* 名字只是显示用：取不到就显示代码 */ }
  }
  walk(data, (o, code) => { const n = known.get(code); if (n) o.name = n; });
  return data;
}

/** 测试用：清掉记住的名字 */
export function resetStockNames(): void { known.clear(); }

/** 「招商银行 600036」；没有名字只写代码 */
export const stockLabel = (name: string | null | undefined, code: string): string => (name && name !== code ? `${name} ${code}` : code);
