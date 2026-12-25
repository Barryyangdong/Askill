/**
 * 盘中分时：价、均价、累计主力净流入（后端视图 stock_minute：腾讯 → 东财先后候补，和盯盘同一条链）。交易时段里 30 秒取一次。
 * 标题右边写几点更新；腾讯没取到、用了东财时接一句「腾讯没取到，用的东财」。只画行情，不画买卖点。
 */
import { useQuery } from "@tanstack/react-query";
import { DataState } from "@/components/ui/DataState";
import { StockMinuteChart } from "@/components/StockMinuteChart";
import { aShareCode, minuteNote, minuteQuery } from "@/lib/stockCharts";
import { useMedia } from "../../../core/lib/useMedia";

export function MinutePanel({ symbol, live }: { symbol: string; live: boolean }) {
  // 和个股抽屉同一份查询（lib/stockCharts.ts）：抽屉里看过、悬停预取过的直接出
  const q = useQuery(minuteQuery(aShareCode(symbol) ?? symbol, live));
  const d = q.data;
  // 电脑上右边一栏很长，图只有 320 高时下面空一大块：两栏排开时加高到首屏正好放得下，手机照旧
  const wide = useMedia("(min-width: 1100px)");
  return (
    <section aria-label="分时" className="panel min-w-0">
      <h2 className="sp-panel-head">分时{d?.date && <span className="num text-caption font-normal text-3">{d.date}</span>}
        <span className="ml-auto text-caption font-normal text-3">{d ? minuteNote(d) : ""}</span></h2>
      <div className="p-2">
        <DataState loading={q.isPending} error={q.isError ? q.error : null} errorTitle="分时没取到" onRetry={() => void q.refetch()}
          empty={!!d && !d.points.length} emptyText={d?.gaps[0] ?? "这只今天还没有分时"} skeleton="chart">
          {d && d.points.length > 0 && <StockMinuteChart data={d} height={wide ? Math.min(520, Math.max(320, window.innerHeight - 420)) : undefined} />}
        </DataState>
        {d && d.gaps.length > 0 && d.points.length > 0 && <p className="mt-1 text-micro text-3">{d.gaps.join("；")}</p>}
        <p className="mt-1 text-micro text-3">黄线是均价；下面是当日累计主力净流入（超大单 + 大单）。只画行情，不画买卖点。</p>
      </div>
    </section>
  );
}
