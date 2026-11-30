import type { IndexTrend } from "@/lib/marketReview";
import { Num } from "@/components/ui/Num";
import { DataState, Skeleton } from "@/components/ui/DataState";

/**
 * 主要指数：一条指标带，每格指数名 / 收盘 / 当日涨跌 / 20、60 日。
 * layout="list"：窄侧列里用的紧凑列表，一行一个指数（名称 | 收盘 | 当日涨跌，下面一行 20 / 60 日）。
 */
export function IndexQuotes({ indices, done, layout = "strip", error, onRetry }: {
  indices: IndexTrend[]; done: boolean; layout?: "strip" | "list"; error?: string; onRetry?: () => void;
}) {
  if (layout === "list") {
    if (indices.length === 0) return done
      ? <DataState error={error || "指数与成交额这一组没有返回"} errorTitle="主要指数没取到" onRetry={onRetry} />
      : <DataState loading skeleton="table" rows={4} source="指数与成交额" />;
    return <ul className="index-list" aria-label="主要指数">
      {indices.map(i => <li key={i.code}>
        <div className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-body text-1">{i.name}</span>
          <Num value={i.close} className="text-body font-semibold text-1" />
          <Num value={i.chg} unit="%" signed colorBy="sign" className="w-16 text-right text-caption" />
        </div>
        <p className="text-micro text-3">20 日 <Num value={i.r20} digits={1} unit="%" signed colorBy="sign" /> · 60 日 <Num value={i.r60} digits={1} unit="%" signed colorBy="sign" /> · 离高点 <Num value={i.offHigh} digits={1} unit="%" signed colorBy="sign" /></p>
      </li>)}
    </ul>;
  }
  return (
    <div className="panel metric-strip review-index-strip mb-2" aria-label="主要指数">
      {indices.length === 0
        ? [1, 2, 3, 4].map((i) => (
            <div key={i} className="metric-strip-cell">
              {done ? <><p className="text-micro text-3">指数没取到</p><p className="mt-1 num text-metric font-semibold text-4">—</p></>
                : <Skeleton shape="metric" />}
            </div>
          ))
        : indices.map((i) => (
            <div key={i.code} className="metric-strip-cell">
              <p className="truncate text-micro text-2">{i.name}</p>
              <p className="mt-1 flex items-baseline gap-2">
                <Num value={i.close} className="text-metric font-semibold text-1" />
                <Num value={i.chg} unit="%" signed colorBy="sign" className="text-caption" />
              </p>
              <p className="mt-0.5 text-caption text-3">20 日 <Num value={i.r20} digits={1} unit="%" signed colorBy="sign" /> · 60 日 <Num value={i.r60} digits={1} unit="%" signed colorBy="sign" /></p>
            </div>
          ))}
    </div>
  );
}
