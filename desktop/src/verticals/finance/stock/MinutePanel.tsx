/**
 * 盘中分时：价、均价、累计主力净流入（后端视图 stock_minute，腾讯分时）。交易时段里 30 秒取一次。
 * 只画行情，不画买卖点。
 */
import { useQuery } from "@tanstack/react-query";
import { DataState } from "@/components/ui/DataState";
import { StockMinuteChart } from "@/components/StockMinuteChart";
import { backend } from "@/lib/backend";
import { queryKeys } from "@/lib/query/keys";
import { beijingText } from "../../../core/lib/beijingTime.ts";

export function MinutePanel({ symbol, live }: { symbol: string; live: boolean }) {
  const q = useQuery({
    queryKey: queryKeys.market.stock("minute", symbol),
    queryFn: ({ signal }) => backend.stockMinute(symbol, signal),
    refetchInterval: live ? 30_000 : false,
    staleTime: 20_000, retry: 1,
  });
  const d = q.data;
  return (
    <section aria-label="分时" className="panel min-w-0">
      <h2 className="sp-panel-head">分时{d?.date && <span className="num text-caption font-normal text-3">{d.date}</span>}
        <span className="ml-auto text-caption font-normal text-3">{d ? `${d.source}${d.fetched_at ? ` · ${beijingText(d.fetched_at, "time")}` : ""}` : ""}</span></h2>
      <div className="p-2">
        <DataState loading={q.isPending} error={q.isError ? q.error : null} errorTitle="分时没取到" onRetry={() => void q.refetch()}
          empty={!!d && !d.points.length} emptyText={d?.gaps[0] ?? "这只今天还没有分时"} skeleton="chart">
          {d && d.points.length > 0 && <StockMinuteChart data={d} />}
        </DataState>
        {d && d.gaps.length > 0 && d.points.length > 0 && <p className="mt-1 text-micro text-3">{d.gaps.join("；")}</p>}
        <p className="mt-1 text-micro text-3">黄线是均价；下面是当日累计主力净流入（超大单 + 大单）。只画行情，不画买卖点。</p>
      </div>
    </section>
  );
}
