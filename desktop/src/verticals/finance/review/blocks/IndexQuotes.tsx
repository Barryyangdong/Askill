import type { IndexTrend } from "@/lib/marketReview";
import { Num } from "@/components/ui/Num";
import { Skeleton } from "@/components/ui/DataState";

/** 主要指数：一条指标带，每格指数名 / 收盘 / 当日涨跌 / 20、60 日 */
export function IndexQuotes({ indices, done }: { indices: IndexTrend[]; done: boolean }) {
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
