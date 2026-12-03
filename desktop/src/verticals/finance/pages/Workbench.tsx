import { StockPage } from "../components/StockPage";

export { WatchStatus } from "../components/StockPage";

/**
 * /workbench（以及 /s/:symbol）：个股页，进门落到上次看的那只和上次的栏目。
 * 原来的自定义面板网格（联动组、锁定、宽度、高度、拖拽）已删掉，见 components/StockPage.tsx。
 */
export function Workbench() {
  return <StockPage route="workbench" />;
}
