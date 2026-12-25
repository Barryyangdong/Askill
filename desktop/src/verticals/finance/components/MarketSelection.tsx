import "./marketSelection.css";
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { Crosshair, X } from "lucide-react";
import type { ThemeNode } from "../shortline/types";

type Pick = { code: string; name: string };
type Selection = {
  day?: string;
  stock: Pick | null;
  theme: string | null;
  /** 这条题材线并了哪些涨停原因标签（含它自己）：只写着单个标签的名单靠它对上 */
  topics: ReadonlySet<string>;
  related: ReadonlySet<string>;
  chooseStock: (stock: Pick) => void;
  chooseTheme: (theme: string) => void;
  clear: () => void;
};
// Only mounted around public market data. Never read the personal watch list or journal.
export const MarketSelection = createContext<Selection | null>(null);
export const useMarketSelection = () => useContext(MarketSelection);

export function ReviewSelection({ day, themes, children }: {
  day: string; themes: ThemeNode[]; children: ReactNode;
}) {
  const [pick, set] = useState<{day:string; theme?:string; stock?:Pick} | null>(null);
  const value = useMemo<Selection>(() => {
    const current = pick?.day === day ? pick : null;
    const stock = current?.stock ?? null;
    const matches = stock ? themes.filter(t => t.members?.some(m => m.code === stock.code)) : [];
    const theme = (stock ? matches : themes).find(t => t.tag === current?.theme) ?? matches[0];
    return {
      day, stock, theme: theme?.tag ?? null,
      topics: new Set(theme && [theme.tag, ...theme.tags ?? []]),
      related: new Set(theme?.members?.map(m => m.code)),
      chooseStock: next => set({day, theme: theme?.tag, stock: next}),
      chooseTheme: tag => set({day, theme:tag}),
      clear: () => set(null),
    };
  }, [day, themes, pick]);
  return <MarketSelection.Provider value={value}>{children}</MarketSelection.Provider>;
}

export function SelectionChip() {
  const selection = useMarketSelection();
  if (!selection || (!selection.theme && !selection.stock)) return null;
  const label = [selection.theme, selection.stock?.name].filter(Boolean).join(" · ");
  return <button type="button" className="market-selection" aria-label={"清除联动 · "+label}
    onClick={selection.clear} title={label+" · 清除联动"}>
    <Crosshair size={13}/><span>{label}</span><X size={13}/>
  </button>;
}
