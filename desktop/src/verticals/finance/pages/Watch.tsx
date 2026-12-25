import { PersonalStrip } from "@/shortline/personal/PersonalStrip";
import { SinceAway } from "@/shortline/watch/SinceAway";
import { WatchSession } from "@/shortline/watch/WatchSession";
import { MarketTrace } from "@/shortline/watch/MarketTrace";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/query/keys";
import { RefreshButton } from "@/components/ui/RefreshButton";
import { ToolbarGroup } from "@/components/ui/Toolbar";
import { PageHeader } from "@/components/ui/PageHeader";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { useWheelRouting } from "../../../core/lib/wheelRouting";
import { useDrawerReplayAt } from "@/lib/stockDrawer";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { useAiDockState } from "../../../core/ai/dockState";
import { useAiPage } from "../../../core/ai/pageContext";
import { intradaySummary } from "@/shortline/IntradayTab";
import { WatchStatusDetail, liveSummary, quoteFreshness } from "@/shortline/LiveTab";
import type { TodayStage } from "@/shortline/TodayDesk";
import { WatchDataDrawer } from "@/shortline/WatchDataDrawer";
import { VoiceToggle } from "@/shortline/VoiceSettings";
import { useVoiceAlerts } from "@/shortline/useVoiceAlerts";

import { LockButton, LockScreen, useLockGuard } from "@/shortline/watch/LockViews";
import { MarketDeck } from "@/shortline/watch/MarketDeck";
import { ReplaySnapshot } from "@/shortline/watch/ReplaySnapshot";
import { ReplayBar } from "@/shortline/watch/ReplayBar";
import { CollapseButton, DataInfoButton, ReplayButton, WatchMoreMenu, WatchStatusChip, useCollapsedNav } from "@/shortline/watch/Toolbar";
import { TemplateBar, TemplatePicker, WatchBoardView, useTemplateActions } from "@/shortline/watch/WatchBoardView";
import { WatchDataProvider, useWatchSource } from "@/shortline/watch/WatchData";
import { useWatchThemes } from "@/shortline/watch/themesData";
import { watchChip, watchStatus } from "@/shortline/watch/status";
import { useBoardStore, useReplayStore } from "@/shortline/watch/stores";
import { templateOf } from "@/shortline/watch/templates";
import { usePageTradingDay, watchView } from "@/lib/tradingDay";
import { ImmersiveEntry } from "@/immersive/entry";
import { TODAY_ROUTE } from "@/immersive/statsRoute";
import "../review/review.css";
import "../shortline/todayDesk.css";
import "../shortline/watch/watchBoard.css";

/**
 * 今日（盯盘）。两种看法共用同一份面板注册表（shortline/todayBoard.ts）、画法（shortline/watch/panelViews.tsx）和数据源（shortline/watch/WatchData.tsx）：
 * - 看板：可以自己拖动、缩放、增删面板的网格，版面存成模版；面板默认不联动，自己选了同一个联动编号的才共用选中的个股和题材（shortline/watch/WatchBoardView.tsx）；
 * - 全屏看板：「沉浸式 Shift+F」进 /watch/immersive（immersive/TodayImmersive.tsx）。
 * 原来还有一种上下滚动的「信息流」，2026-12-10 按使用者的意思去掉了：盯盘就是看板（旧链接里的 ?form= 不再起作用）。
 * 页头：标题旁是状态芯片（点开看完整状态）和「数据与口径」入口；右侧一行工具栏：自定义与模板管理｜回放、封盘｜语音、刷新、更多（管理模板、折叠导航、全屏、分享截图）｜主按钮「沉浸式」。
 * 数据缺口、报价覆盖、时点快照（含「现在存一张」）和口径在右侧「数据」抽屉。
 *
 * 接线：日期和盘中 / 收盘读全局交易日（useTradingDay，与地址 ?date=&mode= 同步，旧链接照常用），规则见 watchView。
 * 交易日条选了以前的日子 = 回放那一天（原来单独的「盯盘回看」页并到回放里）。
 * props 仍可覆盖（测试、嵌入）：date（null = 今天）、stage（盘前 / 竞价 / 盘中 / 收盘后）。
 */
const SOURCE_PARTS = ["flow"] as const;

type WatchProps = { date?: string | null; stage?: TodayStage };
export function Watch({ date: dateProp, stage: stageProp }: WatchProps = {}) {
  const td = usePageTradingDay();
  const view = watchView(td);
  const date = dateProp !== undefined ? dateProp : view.date;
  const stage = stageProp ?? (dateProp !== undefined ? undefined : view.stage);

  const [drawer, setDrawer] = useState(false);
  const openData = useCallback(() => setDrawer(true), []);
  const closeData = useCallback(() => setDrawer(false), []);
  // 「数据」抽屉开着时问一份题材资金流读数，拿每块数据此刻用的源和各源成败（和资金流面板同一份缓存）
  const srcThemes = useWatchThemes(drawer && !date, SOURCE_PARTS);
  const { on: hide } = usePrivacyMode();
  const template = useBoardStore(s => templateOf(s.doc, s.activeId));
  // 屏上有哪些面板：按当前模版（决定问题材读数的哪几块、问不问持仓读数）
  const templatePanels = useMemo(() => [...template.items.map(it => it.panel), ...(template.deck ? ["allThemes", "flow", "vaneMarket"] : [])].join(","), [template.items, template.deck]);
  const panels = useMemo(() => templatePanels.split(",").filter(Boolean), [templatePanels]);
  const { data, livePoll, liveIntraday } = useWatchSource({ date, forcedStage: stage, boardPoll: "always", onOpenData: openData, panels });
  const replay = data.replay;
  const replayDispatch = useReplayStore(s => s.dispatch);
  // 打开助手时定住当前交易分钟。用户可以选择继续播放。
  const aiOpen = useAiDockState(s => s.open);
  useEffect(() => {
    if (aiOpen && useReplayStore.getState().playing) replayDispatch({ type: "pause" });
  }, [aiOpen, replayDispatch]);
  // 个股抽屉的走势跟着回放：分时画到回放那一分钟、日 K 画到回放那一天；离开回放、离开盯盘就清掉
  const setDrawerAt = useDrawerReplayAt(s => s.set);
  const replayOn = Boolean(replay), replayDate = replay?.date ?? null, replayClock = replay?.clock ?? null;
  useEffect(() => { setDrawerAt(replayOn ? { date: replayDate, clock: replayClock } : null); }, [setDrawerAt, replayOn, replayDate, replayClock]);
  useEffect(() => () => setDrawerAt(null), [setDrawerAt]);
  // 封不封由服务端判定（15 秒一问，到时段边界再问）
  const locked = useLockGuard("board");
  // 语音盯盘只对今天的实时轮询有意义；封盘时不播（规则在「数据」抽屉的「语音播报」）
  useVoiceAlerts(livePoll, !replay && !date && !locked);

  // 只给 AI 回放时点以前的公开快照，不把整日收盘结果带进早盘回放。
  const through = replay && data.r?.date === replay.date ? data.r : null;
  const sample = data.frame?.breadth;
  const market = sample ? `分钟行情 ${data.frame?.t}（${data.frame?.rebuilt ? "收盘后补出" : "快照"}），上涨 ${sample.up}，下跌 ${sample.down}，平盘 ${sample.flat}，涨停 ${sample.limit_up}，跌停 ${sample.limit_down}。` : "";
  // 看板、回看历史日时由页面登记给 AI 的上下文；🔴 持仓不进（liveSummary 里已去掉）
  useAiPage(locked ? null
    : replay?.date && (through || market) ? { key: `watch:intraday:${replay.date}:${replay.clock}`,
        title: `盯盘回看 ${replay.date} ${replay.clock}`,
        context: [`只根据 ${replay.date} ${replay.clock} 及以前的公开读数解读，不使用后续信息。`, market, through ? intradaySummary(through) : ""].filter(Boolean).join("\n"),
        suggestions: ["这一天竞价承接是强是弱", "盘中路径是一路走强还是冲高回落", "前一晚的验证条件哪些兑现了"] }
    : !replay && livePoll.data ? { key: "watch:live", title: `盯盘 · 实时动态 ${livePoll.data.date}`, context: liveSummary(livePoll.data),
        suggestions: ["昨日涨停的票今天整体强不强", "这些异动集中在哪些题材", "自选里有没有跟着梯队走弱的"] }
    : null);

  // 刷新：屏上的盯盘查询（轮询、竞价与盘中路径）立刻重取。有没有在取由按钮自己订阅，不让整页跟着重画
  const client = useQueryClient();
  const refresh = () => { void client.refetchQueries({ queryKey: queryKeys.market.watchAll(), type: "active" }); };

  const [collapsed, setCollapsed] = useCollapsedNav();
  const captureRef = useRef<HTMLDivElement>(null);
  const editing = useBoardStore(s => Boolean(s.draft));
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const templateActions = useTemplateActions(() => setTemplatesOpen(true));
  const statusOpts = { replay: replay ? { date: replay.date, clock: replay.clock } : null, error: livePoll.error, paused: !livePoll.live };
  const status = watchStatus(livePoll.data, statusOpts);
  const chip = watchChip(livePoll.data, statusOpts);
  const captureParts = useMemo(() => ["盯盘", `看板 · ${template.name}`, replay ? `回放 ${replay.date ?? ""} ${replay.clock}` : null], [template.name, replay]);
  const capture = useMemo(() => ({ target: captureRef, parts: captureParts }), [captureParts]);
  const v = replay ? null : livePoll.data;
  // 状态芯片 + 「数据与口径」入口：页头标题旁一份，折叠导航后的细条上一份。原来看板顶上那一长行状态文字都在芯片点开的详情里
  const statusChip = locked ? null : <>
    <WatchStatusChip chip={chip} detail={v
      ? <WatchStatusDetail v={v} paused={!livePoll.live} error={livePoll.error} onRetry={livePoll.refresh} onOpenData={openData} headline={status.text} />
      : <p>{status.text}</p>} />
    <DataInfoButton notes={v?.notes.length ?? 0} stale={v?.detecting ? quoteFreshness(v, Date.now()).stale : undefined} onClick={openData} />
  </>;

  const shellRef = useRef<HTMLDivElement>(null);
  useWheelRouting(shellRef, !editing);

  return (
    <div ref={shellRef} className="today-shell watch-shell" data-form="board" data-collapsed={collapsed ? "true" : undefined}>
      <PageHeader
        title={date ? "盯盘回看" : "盯盘"}
        status={statusChip}
        actionsLabel="盯盘工具"
        actions={<>
          {/* 日期、「同日复盘」「回到今天」由顶栏交易日条接管（[ ] 翻日）；「游资观点台」进 ⌘K */}
          {/* 一行：自定义与模板管理 ｜ 回放、封盘 ｜ 语音、刷新、更多（管理模板、折叠导航、浏览器全屏、分享截图）｜ 主按钮「沉浸式」（快捷键在悬停提示里） */}
          {!locked && !collapsed && <TemplatePicker open={templatesOpen} onOpenChange={setTemplatesOpen} />}
          <ToolbarGroup>
            {!locked && !editing && <MarketTrace data={data}/>}
            {!date && <ReplayButton on={Boolean(replay)} disabled={editing} onClick={() => replayDispatch({ type: replay ? "exit" : "enter" })} />}
            <LockButton />
          </ToolbarGroup>
          <ToolbarGroup>
            {!date && !replay && <VoiceToggle />}
            <RefreshButton watch={queryKeys.market.watch("intraday")} onRefresh={refresh} />
            <WatchMoreMenu onCollapse={() => setCollapsed(true)} capture={capture} extra={locked ? [] : templateActions} />
          </ToolbarGroup>
          <ToolbarGroup><TodayEntry /></ToolbarGroup>
        </>}
      />
      {/* 折叠导航后页头藏起来，只留这一条：状态 + 模版 + 展开 */}
      {collapsed && <div className="watch-slim toolbar" data-capture-skip>
        <span className="watch-slim-status">{statusChip}</span>
        {!locked && <TemplatePicker open={templatesOpen} onOpenChange={setTemplatesOpen} />}
        <ToolbarGroup><CollapseButton on={collapsed} onChange={setCollapsed} /></ToolbarGroup>
      </div>}
      {locked ? <LockScreen page="board" /> : (
        <WatchDataProvider value={data}>
          {replay && <><ReplayBar replay={replay} /><ReplaySnapshot replay={replay} frame={data.frame} /></>}
          {!date&&!replay&&!editing&&!collapsed&&<PersonalStrip/>}
          <TemplateBar live={!date && !replay} />
          {!date && template.items.length > 0 && <WatchSession data={data} refresh={refresh} />}
          <SinceAway v={date || replay ? null : data.poll.data} r={data.r} hide={hide} />
          <div ref={captureRef} className="watch-capture" data-watch-capture>
            <WatchBoardView lead={(template.deck ?? template.builtin) && <MarketDeck data={data} items={template.items} />} />
          </div>
        </WatchDataProvider>
      )}
      {!locked && <WatchDataDrawer open={drawer} onClose={closeData} v={livePoll.data} intraday={liveIntraday.st}
        sources={date ? undefined : srcThemes.view ? { rows: srcThemes.view.data_sources, status: srcThemes.view.sources_status } : null}
        capture={date ? undefined : { capture: () => void liveIntraday.capture(), capturing: liveIntraday.capturing, captureMsg: liveIntraday.captureMsg }} />}
      <Disclaimer />
    </div>
  );
}


const TodayEntry = () => <ImmersiveEntry primary route={TODAY_ROUTE} group="盯盘" description="今日看板（全屏）"
  title="盯盘模块同屏展示，点击标题放大，Esc 收回" />;
