import { useCallback, useState, type ReactNode } from "react";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/query/keys";
import { RefreshCw } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { cn } from "@/lib/utils";
import { IntradayTab, useIntraday } from "@/shortline/IntradayTab";
import { TodayDesk, type TodayStage } from "@/shortline/TodayDesk";
import { WatchDataDrawer } from "@/shortline/WatchDataDrawer";
import { VoiceToggle } from "@/shortline/VoiceSettings";
import { useVoiceAlerts } from "@/shortline/useVoiceAlerts";
import { useWatchPoll } from "@/shortline/useWatchPoll";
import { usePageTradingDay, watchView } from "@/lib/tradingDay";
import { ImmersiveEntry } from "@/immersive/entry";
import { TODAY_ROUTE } from "@/immersive/statsRoute";
import "../review/review.css";
import "../shortline/todayDesk.css";


/**
 * 今日（盯盘）：按交易阶段排成上下滚动的信息流（盘前 / 竞价 / 盘中 / 收盘后），见 shortline/TodayDesk.tsx；
 * 吸顶条右侧「沉浸式 Shift+F」进全屏看板（/watch/immersive，immersive/TodayImmersive.tsx）。
 * 不再有「实时动态 / 竞价与盘中」两层 Tab、页头「游资观点台」按钮和页面里的告警列表。
 * 数据缺口、报价覆盖、时点快照（含「现在存一张」）和口径收进右侧「数据」抽屉，状态行上一个按钮打开。
 * 页头「语音」开关：新到的急拉、急跌、封板、开板用浏览器语音念出来（shortline/useVoiceAlerts.ts），规则在「数据」抽屉里。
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
  // 刷新：屏上的盯盘查询（轮询、竞价与盘中路径）立刻重取；按钮转不转看还有没有在取的
  const client = useQueryClient();
  const busy = useIsFetching({ queryKey: queryKeys.market.watch("intraday") }) > 0;
  const refresh = () => { void client.refetchQueries({ queryKey: queryKeys.market.watchAll(), type: "active" }); };

  return (
    <div className="today-shell">
      <PageHeader
        title={date ? "盯盘回看" : "盯盘"}
        actions={<>
          {/* 日期、「同日复盘」「回到今天」由顶栏交易日条接管（[ ] 翻日）；「游资观点台」进 ⌘K。回看历史日没有吸顶条，看板入口放在页头 */}
          {date && <TodayEntry />}
          {/* 语音盯盘只对今天的实时轮询有意义；规则在「数据」抽屉的「语音播报」 */}
          {!date && <VoiceToggle />}
          <button type="button" onClick={refresh} disabled={busy}
            className="inline-flex h-7 items-center gap-1.5 rounded border border-line-strong px-2.5 text-caption text-2 hover:text-1 disabled:opacity-50">
            <RefreshCw className={cn("h-3.5 w-3.5", busy && "animate-spin")} /> 刷新
          </button>
        </>}
      />
      {date
        ? <IntradayTab key={date} date={date} />
        : <TodayLive stage={stage} actions={<TodayEntry />} />}
      <Disclaimer />
    </div>
  );
}

/** 今天（实时）：盯盘轮询 + 当天的时点快照，交给 TodayDesk 按阶段排版；只在看今天时才轮询 */
const TodayEntry = () => <ImmersiveEntry route={TODAY_ROUTE} group="盯盘" description="今日看板（全屏）"
  title="全屏看板：总览 / 盘前与竞价 / 盘中读数 / 行情与异动 4 个场景，←/→ 切换，空格自动巡航" />;

function TodayLive({ stage, actions }: { stage?: TodayStage; actions?: ReactNode }) {
  const poll = useWatchPoll();
  useVoiceAlerts(poll);
  const intraday = useIntraday(null);
  const [drawer, setDrawer] = useState(false);
  const open = useCallback(() => setDrawer(true), []);
  const close = useCallback(() => setDrawer(false), []);
  return <>
    <TodayDesk poll={poll} intraday={intraday.st} stage={stage} onOpenData={open} actions={actions} />
    <WatchDataDrawer open={drawer} onClose={close} v={poll.data} intraday={intraday.st}
      capture={{ capture: () => void intraday.capture(), capturing: intraday.capturing, captureMsg: intraday.captureMsg }} />
  </>;
}
