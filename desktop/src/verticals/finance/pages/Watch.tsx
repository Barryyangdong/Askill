import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { queryKeys } from "@/lib/query/keys";
import { RefreshCw } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { storageGet, storageSet } from "@/lib/storage";
import { cn } from "@/lib/utils";
import { useWheelRouting } from "../../../core/lib/wheelRouting";
import { useDrawerReplayAt } from "@/lib/stockDrawer";
import { useAiPage } from "../../../core/ai/pageContext";
import { intradaySummary } from "@/shortline/IntradayTab";
import { liveSummary } from "@/shortline/LiveTab";
import { TodayDesk, type TodayStage } from "@/shortline/TodayDesk";
import { WatchDataDrawer } from "@/shortline/WatchDataDrawer";
import { VoiceToggle } from "@/shortline/VoiceSettings";
import { useVoiceAlerts } from "@/shortline/useVoiceAlerts";
import { TODAY_PANELS, TODAY_SCENES } from "@/shortline/todayBoard";
import { LockButton, LockScreen, useLockGuard } from "@/shortline/watch/LockViews";
import { ReplayBar } from "@/shortline/watch/ReplayBar";
import { CaptureButton, CollapseButton, DataStatus, FormSwitch, FullscreenButton, ReplayButton, useCollapsedNav } from "@/shortline/watch/Toolbar";
import { TemplateBar, WatchBoardView } from "@/shortline/watch/WatchBoardView";
import { WatchDataProvider, useWatchSource } from "@/shortline/watch/WatchData";
import { useWatchThemes } from "@/shortline/watch/themesData";
import { FORM_STORAGE_KEY, WATCH_FORMS, resolveForm, watchStatus, type WatchForm } from "@/shortline/watch/status";
import { useBoardStore, useReplayStore, useShownTemplate } from "@/shortline/watch/stores";
import { usePageTradingDay, watchView } from "@/lib/tradingDay";
import { ImmersiveEntry } from "@/immersive/entry";
import { TODAY_ROUTE } from "@/immersive/statsRoute";
import "../review/review.css";
import "../shortline/todayDesk.css";
import "../shortline/watch/watchBoard.css";

/**
 * 今日（盯盘）。三种形态共用同一份面板注册表（shortline/todayBoard.ts）、画法（shortline/watch/panelViews.tsx）和数据源（shortline/watch/WatchData.tsx）：
 * - 信息流：按交易阶段排成上下滚动的几章（shortline/TodayDesk.tsx）；
 * - 看板：可以自己拖动、缩放、增删面板的网格，版面存成模版，面板之间按联动编号共用选中的个股和题材（shortline/watch/WatchBoardView.tsx）；
 * - 全屏看板：「沉浸式 Shift+F」进 /watch/immersive（immersive/TodayImmersive.tsx）。
 * 页头工具：形态切换、回放、封盘、语音、折叠导航、全屏、分享截图、刷新；看板的模版条右侧是数据状态条。
 * 数据缺口、报价覆盖、时点快照（含「现在存一张」）和口径在右侧「数据」抽屉。
 *
 * 接线：日期和盘中 / 收盘读全局交易日（useTradingDay，与地址 ?date=&mode= 同步，旧链接照常用），规则见 watchView；形态读地址 ?form=，没有就用上次的。
 * 交易日条选了以前的日子 = 回放那一天（原来单独的「盯盘回看」页并到回放里）。
 * props 仍可覆盖（测试、嵌入）：date（null = 今天）、stage（盘前 / 竞价 / 盘中 / 收盘后）、form。
 */
/** 信息流里会出现的面板（任一阶段排进了某一章的） */
const SOURCE_PARTS = ["flow"] as const;
const FEED_PANEL_IDS = TODAY_PANELS.filter(p => Object.keys(p.feed).length > 0).map(p => p.id);

export function Watch({ date: dateProp, stage: stageProp, form: formProp }: { date?: string | null; stage?: TodayStage; form?: WatchForm } = {}) {
  const td = usePageTradingDay();
  const view = watchView(td);
  const date = dateProp !== undefined ? dateProp : view.date;
  const stage = stageProp ?? (dateProp !== undefined ? undefined : view.stage);
  const [params, setParams] = useSearchParams();
  const [saved, setSaved] = useState(() => storageGet(FORM_STORAGE_KEY));
  const form = formProp ?? resolveForm(params.get("form"), saved);
  const setForm = (next: WatchForm) => {
    storageSet(FORM_STORAGE_KEY, next);
    setSaved(next);
    if (params.get("form")) setParams(prev => { const p = new URLSearchParams(prev); p.set("form", next); return p; }, { replace: true });
  };

  const [drawer, setDrawer] = useState(false);
  const openData = useCallback(() => setDrawer(true), []);
  const closeData = useCallback(() => setDrawer(false), []);
  // 「数据」抽屉开着时问一份题材资金流读数，拿每块数据此刻用的源和各源成败（和资金流面板同一份缓存）
  const srcThemes = useWatchThemes(drawer && !date, SOURCE_PARTS);
  const template = useShownTemplate();
  // 屏上有哪些面板：看板按当前模版，信息流按注册表里排进信息流的那些（决定问题材读数的哪几块、问不问持仓读数）
  const templatePanels = useMemo(() => template.items.map(it => it.panel).join(","), [template.items]);
  const panels = useMemo(() => (form === "board" ? templatePanels.split(",").filter(Boolean) : FEED_PANEL_IDS), [form, templatePanels]);
  const { data, livePoll, liveIntraday } = useWatchSource({ date, forcedStage: stage, boardPoll: form === "board" ? "always" : "session", onOpenData: openData, panels });
  const replay = data.replay;
  const replayDispatch = useReplayStore(s => s.dispatch);
  // 个股抽屉的走势跟着回放：分时画到回放那一分钟、日 K 画到回放那一天；离开回放、离开盯盘就清掉
  const setDrawerAt = useDrawerReplayAt(s => s.set);
  const replayOn = Boolean(replay), replayDate = replay?.date ?? null, replayClock = replay?.clock ?? null;
  useEffect(() => { setDrawerAt(replayOn ? { date: replayDate, clock: replayClock } : null); }, [setDrawerAt, replayOn, replayDate, replayClock]);
  useEffect(() => () => setDrawerAt(null), [setDrawerAt]);
  // 封不封由服务端判定（15 秒一问，到时段边界再问）
  const locked = useLockGuard(form);
  // 语音盯盘只对今天的实时轮询有意义；封盘时不播（规则在「数据」抽屉的「语音播报」）
  useVoiceAlerts(livePoll, !date && !locked);

  const full = liveIntraday.st.state === "done" ? liveIntraday.st.r : null;
  // 看板形态、回看历史日时由页面登记给 AI 的上下文（信息流的实时台由行情池那一块自己登记）；🔴 持仓不进（liveSummary 里已去掉）
  useAiPage(locked ? null
    : date && full ? { key: `watch:intraday:${full.date}`, title: `竞价与盘中路径 ${full.date}`, context: intradaySummary(full),
        suggestions: ["这一天竞价承接是强是弱", "盘中路径是一路走强还是冲高回落", "前一晚的验证条件哪些兑现了"] }
    : form === "board" && !replay && livePoll.data ? { key: "watch:live", title: `盯盘 · 实时动态 ${livePoll.data.date}`, context: liveSummary(livePoll.data),
        suggestions: ["昨日涨停的票今天整体强不强", "这些异动集中在哪些题材", "自选里有没有跟着梯队走弱的"] }
    : null);

  // 刷新：屏上的盯盘查询（轮询、竞价与盘中路径）立刻重取；按钮转不转看还有没有在取的
  const client = useQueryClient();
  const busy = useIsFetching({ queryKey: queryKeys.market.watch("intraday") }) > 0;
  const refresh = () => { void client.refetchQueries({ queryKey: queryKeys.market.watchAll(), type: "active" }); };

  const [collapsed, setCollapsed] = useCollapsedNav();
  const captureRef = useRef<HTMLDivElement>(null);
  const editing = useBoardStore(s => Boolean(s.draft));
  const status = watchStatus(livePoll.data, { replay: replay ? { date: replay.date, clock: replay.clock } : null, error: livePoll.error, paused: !livePoll.live });
  const formLabel = WATCH_FORMS.find(f => f.key === form)!.label;
  const captureParts = useMemo(() => ["盯盘", form === "board" ? `看板 · ${template.name}` : formLabel, replay ? `回放 ${replay.date ?? ""} ${replay.clock}` : null], [form, formLabel, template.name, replay]);
  const entry = <TodayEntry />;
  const tools = <>
    <CollapseButton on={collapsed} onChange={setCollapsed} />
    <FullscreenButton />
    <CaptureButton target={captureRef} parts={captureParts} />
  </>;

  const shellRef = useRef<HTMLDivElement>(null);
  useWheelRouting(shellRef);

  return (
    <div ref={shellRef} className="today-shell watch-shell" data-form={form} data-collapsed={collapsed ? "true" : undefined}>
      <PageHeader
        title={date ? "盯盘回看" : "盯盘"}
        actions={<>
          {/* 日期、「同日复盘」「回到今天」由顶栏交易日条接管（[ ] 翻日）；「游资观点台」进 ⌘K */}
          <FormSwitch value={form} onChange={setForm} />
          {!date && <ReplayButton on={Boolean(replay)} disabled={editing} onClick={() => replayDispatch({ type: replay ? "exit" : "enter" })} />}
          <LockButton />
          {!date && <VoiceToggle />}
          {!collapsed && tools}
          {form === "board" && entry}
          <button type="button" onClick={refresh} disabled={busy} className="watch-tool">
            <RefreshCw className={cn("h-3.5 w-3.5", busy && "animate-spin")} strokeWidth={1.75} /> 刷新
          </button>
        </>}
      />
      {/* 折叠导航后页头藏起来，只留这一条：状态 + 展开 */}
      {collapsed && <div className="watch-slim" data-capture-skip>{form !== "board" && <DataStatus status={status} />}{tools}</div>}
      {locked ? <LockScreen page={form} /> : (
        <WatchDataProvider value={data}>
          {replay && <ReplayBar replay={replay} />}
          {form === "board" && <TemplateBar aside={<DataStatus status={status} />} />}
          <div ref={captureRef} className="watch-capture" data-watch-capture>
            {form === "board"
              ? <WatchBoardView />
              : <TodayDesk data={data} stage={replay ? undefined : stage} onOpenData={openData} actions={entry} />}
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

const SCENE_TITLES = TODAY_SCENES.map(s => s.title).join(" / ");
const TodayEntry = () => <ImmersiveEntry route={TODAY_ROUTE} group="盯盘" description="今日看板（全屏）"
  title={`全屏看板：${SCENE_TITLES} ${TODAY_SCENES.length} 个场景，←/→ 切换，空格自动巡航`} />;
