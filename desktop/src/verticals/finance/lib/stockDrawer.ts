/**
 * 个股抽屉的状态：全站一份。`StockLink` 点一下、命令面板回车、表格里 J/K 移动时，都改这里。
 * 抽屉本身（components/StockDrawer.tsx）挂在外壳里，读这里。
 */
import { create } from "zustand";

import { currentCode } from "./marketSymbol.ts";
import { pushRecent } from "./recents.ts";
import type { JourneyContext } from "./workspaceJourney";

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
  /**
   * 从带上下文的页面打开（题材页的历史样本）：抽屉的「完整页面」带着这一天去个股页，并能一路返回来源页的那个题材、那个样本日。
   * 不带时「完整页面」就是普通的个股页。
   */
  journey?: JourneyContext;
}

interface StockDrawerStore {
  current: { symbol: string; meta: StockMeta } | null;
  /** 每打开 / 换一只加一：点在抽屉外面时用它判断这一下是不是又打开了一只（是就不关） */
  seq: number;
  open: (symbol: string, meta?: StockMeta) => void;
  /** 抽屉开着时换一只（表格 J/K 跟随）；关着就不动 */
  follow: (symbol: string, meta?: StockMeta) => void;
  close: () => void;
}

export const useStockDrawer = create<StockDrawerStore>((set, get) => ({
  current: null,
  seq: 0,
  // 往日的名单、AI 写的正文里可能还是北交所换代码以前的老代码：进门先换成现在的，拿老代码问不到真行情
  open: (code, meta = {}) => {
    const symbol = currentCode(code);
    set({ current: { symbol, meta }, seq: get().seq + 1 });
    pushRecent({ kind: "stock", id: symbol, label: meta.name || symbol, sub: symbol });
  },
  follow: (code, meta = {}) => {
    const symbol = currentCode(code);
    if (get().current && get().current?.symbol !== symbol) set({ current: { symbol, meta }, seq: get().seq + 1 });
  },
  close: () => set({ current: null }),
}));

export const openStock = (symbol: string, meta?: StockMeta) => useStockDrawer.getState().open(symbol, meta);

/**
 * 抽屉里的走势画到哪一刻：盯盘回放时由盯盘页写进来（回放的那一天、那一分钟），离开回放或离开盯盘清掉。
 * 抽屉的分时只画到这一分钟、日 K 只画到这一天，和看板上的图一致，不拿此刻的走势冒充回放。
 */
export interface DrawerReplayAt { date: string | null; clock: string | null }
export const useDrawerReplayAt = create<{ at: DrawerReplayAt | null; set: (at: DrawerReplayAt | null) => void }>((set, get) => ({
  at: null,
  set: (at) => {
    const cur = get().at;
    if (cur === at || (cur && at && cur.date === at.date && cur.clock === at.clock)) return;
    set({ at });
  },
}));

/** 完整个股页的地址 */
export const stockPageHref = (symbol: string) => `/s/${encodeURIComponent(symbol)}`;
