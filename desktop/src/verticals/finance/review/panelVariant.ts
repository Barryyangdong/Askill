/**
 * 面板在哪种容器里画：信息流（feed，宽度自适应）还是看板格（board，固定高度、内部滚动、紧凑）。
 * 容器用 Provider 给，面板组件也可以收 `variant` 属性覆盖。
 * 看板格里图表的高度由格子说了算（BoardChartHeightContext），EChart 读到就不用自己写死的高度。
 */
import { createContext, useContext } from "react";

export type PanelVariant = "feed" | "board";

export const PanelVariantContext = createContext<PanelVariant>("feed");
export const BoardChartHeightContext = createContext<number | null>(null);

/** 看板里放大到全屏的面板：明细全部摊开（等同信息流里展开的状态） */
export const BoardExpandedContext = createContext(false);
export const useBoardExpanded = (): boolean => useContext(BoardExpandedContext);

export function usePanelVariant(variant?: PanelVariant): PanelVariant {
  const inherited = useContext(PanelVariantContext);
  return variant ?? inherited;
}

export function useBoardChartHeight(): number | null {
  return useContext(BoardChartHeightContext);
}
