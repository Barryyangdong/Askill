import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { cn } from "@/lib/utils";
import { IntradayTab, useIntraday } from "@/shortline/IntradayTab";
import { TodayDesk, type TodayStage } from "@/shortline/TodayDesk";
import { WatchDataDrawer } from "@/shortline/WatchDataDrawer";
import { useWatchPoll } from "@/shortline/useWatchPoll";
import { usePageTradingDay, watchView } from "@/lib/tradingDay";
import "../review/review.css";
import "../shortline/todayDesk.css";


/**
 * 今日（盯盘）：按交易阶段切换主视图（盘前 / 竞价 / 盘中 / 收盘后），见 shortline/TodayDesk.tsx。
 * 不再有「实时动态 / 竞价与盘中」两层 Tab、页头「游资观点台」按钮和页面里的告警列表。
 * 数据缺口、报价覆盖、时点快照（含「现在存一张」）和口径收进右侧「数据」抽屉，状态行上一个按钮打开。
 *
 * 接线：日期和盘中 / 收盘读全局交易日（useTradingDay，与地址 ?date=&mode= 同步，旧链接照常用），规则见 watchView。
 * props 仍可覆盖（测试、嵌入）：
 * - date：看哪一天。null = 今天（实时）；历史日期 = 回看那天存下的竞价与盘中时点快照。
 * - stage：盘前 / 竞价 / 盘中 / 收盘后。不给 = 按后端轮询回来的交易阶段。
 */
export function Watch({ date: dateProp, stage: stageProp }: { date?: string | null; stage?: TodayStage } = {}) {
  const td = usePageTradingDay();
  const view = watchView(td);
  const date = dateProp !== undefined ? dateProp : view.date;
  const stage = stageProp ?? (dateProp !== undefined ? undefined : view.stage);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [busy, setBusy] = useState(false);

  return (
    <div className="today-shell">
      <PageHeader
        title={date ? "盯盘回看" : "盯盘"}
        actions={<>
          {/* 日期、「同日复盘」「回到今天」由顶栏交易日条接管（[ ] 翻日）；「游资观点台」进 ⌘K */}
          <button type="button" onClick={() => setRefreshNonce((n) => n + 1)} disabled={busy}
            className="inline-flex h-7 items-center gap-1.5 rounded border border-line-strong px-2.5 text-caption text-2 hover:text-1 disabled:opacity-50">
            <RefreshCw className={cn("h-3.5 w-3.5", busy && "animate-spin")} /> 刷新
          </button>
        </>}
      />
      {date
        ? <IntradayTab key={date} date={date} refreshNonce={refreshNonce} onBusy={setBusy} />
        : <TodayLive stage={stage} refreshNonce={refreshNonce} onBusy={setBusy} />}
      <Disclaimer />
    </div>
  );
}

/** 今天（实时）：盯盘轮询 + 当天的时点快照，交给 TodayDesk 按阶段排版；只在看今天时才轮询 */
function TodayLive({ stage, refreshNonce, onBusy }: { stage?: TodayStage; refreshNonce: number; onBusy: (b: boolean) => void }) {
  const poll = useWatchPoll();
  const intraday = useIntraday(null, refreshNonce, onBusy);
  const [drawer, setDrawer] = useState(false);
  const seen = useRef(refreshNonce);
  const { refresh } = poll;
  useEffect(() => {
    if (seen.current === refreshNonce) return;
    seen.current = refreshNonce;
    refresh();
  }, [refreshNonce, refresh]);
  const open = useCallback(() => setDrawer(true), []);
  const close = useCallback(() => setDrawer(false), []);
  return <>
    <TodayDesk poll={poll} intraday={intraday.st} stage={stage} onOpenData={open} />
    <WatchDataDrawer open={drawer} onClose={close} v={poll.data} intraday={intraday.st}
      capture={{ capture: () => void intraday.capture(), capturing: intraday.capturing, captureMsg: intraday.captureMsg }} />
  </>;
}
