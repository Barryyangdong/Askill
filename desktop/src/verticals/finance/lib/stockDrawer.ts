/**
 * 个股抽屉的状态：全站一份。`StockLink` 点一下、命令面板回车、表格里 J/K 移动时，都改这里。
 * 抽屉本身（components/StockDrawer.tsx）挂在外壳里，读这里。
 */
import { create } from "zustand";

import { pushRecent } from "./recents.ts";

/** 来源页面已经知道的东西：抽屉先显示，不用再取一遍 */
export interface StockMeta {
  name?: string;
  /** 连板数（1 = 首板） */
  boards?: number | null;
  /** 当日涨停原因原文 */
  reason?: string | null;
  /** 所属题材 */
  themes?: string[];
  /** 这些信息是哪天的 */
  date?: string | null;
}

interface StockDrawerStore {
  current: { symbol: string; meta: StockMeta } | null;
  open: (symbol: string, meta?: StockMeta) => void;
  /** 抽屉开着时换一只（表格 J/K 跟随）；关着就不动 */
  follow: (symbol: string, meta?: StockMeta) => void;
  close: () => void;
}

export const useStockDrawer = create<StockDrawerStore>((set, get) => ({
  current: null,
  open: (symbol, meta = {}) => {
    set({ current: { symbol, meta } });
    pushRecent({ kind: "stock", id: symbol, label: meta.name || symbol, sub: symbol });
  },
  follow: (symbol, meta = {}) => {
    if (get().current && get().current?.symbol !== symbol) set({ current: { symbol, meta } });
  },
  close: () => set({ current: null }),
}));

export const openStock = (symbol: string, meta?: StockMeta) => useStockDrawer.getState().open(symbol, meta);

/** 完整个股页的地址 */
export const stockPageHref = (symbol: string) => `/s/${encodeURIComponent(symbol)}`;
