import { useSearchParams } from "react-router-dom";
import { HistoricalDebate } from "./HistoricalDebate";
import { StockPage } from "../components/StockPage";

// 辩论本体搬进个股页的「多空辩论」栏目；这里保留旧的导出名，别处照旧从这里取
export { Debate, DebateDossier, restoredDebateRounds } from "../components/StockDebate";

/**
 * /debate：个股页落在「多空辩论」栏目。带 ?job= 时打开任务中心里指定的那一轮（只读）。
 */
export function DebatePage() {
  const [params] = useSearchParams();
  return params.has("job")
    ? <HistoricalDebate key={`${params.get("job")}:${params.get("symbol")}`} id={params.get("job") ?? ""} symbol={params.get("symbol") ?? ""} />
    : <StockPage route="debate" />;
}
