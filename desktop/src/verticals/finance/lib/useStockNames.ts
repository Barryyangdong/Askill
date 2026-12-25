import { useMemo } from "react";
import { currentCode } from "./marketSymbol";
import { useSymbolIndex } from "./useSymbolSuggest";

/** 只记了六位代码的标题（任务、辩论自动存的研究记录），按浏览器里那份股票名单换成名字；没取到就先写代码。名单里只有现在的代码，老代码先换 */
export function useStockNames(codes: readonly string[]) {
  const key = [...new Set(codes.filter(code => /^\d{6}$/.test(code)).map(currentCode))].sort().join(",");
  const index = useSymbolIndex(!!key);
  return useMemo(() => {
    const wanted = new Set(key ? key.split(",") : []);
    const names = new Map((wanted.size ? index?.rows ?? [] : []).filter(row => wanted.has(row.symbol)).map(row => [row.symbol, row.name]));
    return (code: string) => names.get(currentCode(code));
  }, [index, key]);
}
