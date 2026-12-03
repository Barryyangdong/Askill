/**
 * 今日看板（/watch/immersive?date=&mode=&scene=）：盯盘页四个交易阶段用到的全部面板编排成 4 个场景的全屏看板。
 * ┌ 顶栏：品牌 · 交易日 · 交易阶段与北京时间 · 场景导航（每个场景一句短读数）· 巡航 · 退出
 * └ 场景：0 总览 / 1 盘前与竞价 / 2 盘中读数 / 3 行情与异动；不分阶段、不做取舍，一屏不滚整屏
 * 面板清单和格子来自 shortline/todayBoard.ts（和信息流同一份）；取数和盯盘页同一套（盯盘轮询 + 当天的时点快照），
 * 外壳（全屏、巡航、快捷键、Esc 分层、退出回原位）和盘面、题材、历史与统计看板共用（immersive/shell.tsx）。
 * 回看历史日（钉了以前的日子）：时点快照按那天取；行情池、异动、梯队和盘中四个面板（涨跌分布、题材涨停、综合排名、昨日风向标）只在看今天时实时刷新，格子里写明。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DataState } from "@/components/ui/DataState";
import { Panel } from "@/components/ui/Panel";
import { usePageTradingDay, watchView } from "@/lib/tradingDay";
import { useAiPage } from "../../../core/ai/pageContext";
import { formatCombo } from "../../../core/lib/hotkeys";
import "../review/review.css";
import "../shortline/todayDesk.css";
import "./immersive.css";
import { Auction, Checks, PathTable, useIntraday } from "../shortline/IntradayTab";
import { AlertTile, PoolTile, TodayStatusBar, liveSummary } from "../shortline/LiveTab";
import { LiveLadder } from "../shortline/LiveLadderPanel";
import { BreadthPanel } from "../shortline/BreadthPanel";
import { ThemeLimitsPanel } from "../shortline/ThemeLimitsPanel";
import { RanksPanel } from "../shortline/RanksPanel";
import { VanePanel } from "../shortline/VanePanel";
import { useWatchBoard } from "../shortline/useWatchBoard";
import { NO_BOARD, type WatchBoard } from "../shortline/watchBoardBits";
import { AuctionTop, ClosedProgress, LadderNames, LiveBand, PathChart, PlanList, YesterdaySummary } from "../shortline/TodayDesk";
import { useWatchPoll, type WatchPoll } from "../shortline/useWatchPoll";
import { useVoiceAlerts } from "../shortline/useVoiceAlerts";
import { STAGE_TEXT, TODAY_OVERVIEW, TODAY_PANELS, TODAY_SCENES, TODAY_SCENE_COUNT, todayPanelMeta, type TodayStage } from "../shortline/todayBoard";
import { TODAY_HERO_RULE, stageOf, todayChapterReadout, todayConclusion, todayCore } from "../shortline/todayReadings";
import type { IntradayResult } from "../shortline/watchTypes";
import { BoardHero, BoardMetrics } from "./boardBits";
import { FocusFrame } from "./PanelFocus";
import { SceneGrid, scenePages } from "./SceneGrid";
import { ImmersiveTopBar, type SceneNavItem, type SceneStatus } from "./TopBar";
import { mountedScenes, sceneOffset } from "./sceneState";
import { TODAY_ROUTE } from "./statsRoute";
import type { GridScene, TileDef } from "./scenes";
import { SceneSlide, useSceneShell } from "./shell";

export interface TodayTileContext {
  poll: WatchPoll;
  /** 时点快照（今天或回看的那天）；null = 还在取或没取到 */
  r: IntradayResult | null;
  intradayError: string | null;
  intradayLoading: boolean;
  /** 回看的那天；null = 今天 */
  replay: string | null;
  stage: TodayStage;
  /** 盘中四个面板（涨跌分布、题材涨停、综合排名、昨日风向标）的那一条轮询；不给 = 还在取 */
  board?: WatchBoard;
}

const TWELVE = "repeat(12, minmax(0, 1fr))";

function ReplayNote({ day, what }: { day: string; what: string }) {
  return <p className="board-note" role="status">回看 {day}：{what}只在看今天时实时刷新。按 <kbd>]</kbd> 回到今天。</p>;
}
function Waiting({ ctx, title }: { ctx: TodayTileContext; title: string }) {
  return ctx.intradayError ? <DataState error={ctx.intradayError} errorTitle={`${title}没取到`} /> : <DataState loading rows={3} source={title} />;
}

/** 面板 id → 看板格里的画法（放大时同一个组件） */
const VIEWS: Record<string, (ctx: TodayTileContext) => ReactNode> = {
  yesterday: ctx => <YesterdaySummary day={ctx.poll.data?.ladder?.sample_date ?? ctx.r?.checks.set_date ?? null} />,
  plan: ctx => ctx.r ? <PlanList r={ctx.r} /> : <Waiting ctx={ctx} title="验证条件" />,
  auction: ctx => ctx.r ? <Auction snap={ctx.r.auction} reason={ctx.r.auction_reason} basisLabel={ctx.r.basis_labels.open} /> : <Waiting ctx={ctx} title="竞价快照" />,
  auctionTop: ctx => ctx.replay ? <ReplayNote day={ctx.replay} what="竞价排行" /> : <AuctionTop v={ctx.poll.data} />,
  ladderNames: ctx => ctx.replay ? <ReplayNote day={ctx.replay} what="昨日梯队的此刻涨幅" /> : <LadderNames v={ctx.poll.data} sortByPct={ctx.stage === "auction"} />,
  close: ctx => ctx.replay ? <Panel className="today-close" dense><p className="board-note">回看 {ctx.replay}：收盘定稿进度只对今天有意义。</p></Panel> : <ClosedProgress v={ctx.poll.data} r={ctx.r} />,
  band: ctx => ctx.replay || !ctx.poll.data ? <SnapshotBand ctx={ctx} /> : <LiveBand v={ctx.poll.data} r={ctx.r} />,
  liveLadder: ctx => ctx.replay ? <ReplayNote day={ctx.replay} what="连板天梯的此刻涨幅" /> : <LiveLadder v={ctx.poll.data} />,
  breadth: ctx => ctx.replay ? <ReplayNote day={ctx.replay} what="涨跌分布与量能" /> : <BreadthPanel board={ctx.board ?? NO_BOARD} />,
  path: ctx => ctx.intradayError ? <DataState error={ctx.intradayError} errorTitle="盘中读数没取到" /> : <PathChart r={ctx.r} />,
  checks: ctx => ctx.r ? <Checks checks={ctx.r.checks} date={ctx.r.date} closed={ctx.r.trading_day === false} today={ctx.r.today} /> : <Waiting ctx={ctx} title="验证条件" />,
  slots: ctx => ctx.r ? <PathTable slots={ctx.r.slots} closed={ctx.r.trading_day === false} today={ctx.r.today} /> : <Waiting ctx={ctx} title="时点快照" />,
  status: ctx => ctx.replay ? <ReplayNote day={ctx.replay} what="报价时间和数据状态" />
    : ctx.poll.data ? <TodayStatusBar v={ctx.poll.data} paused={!ctx.poll.live} error={ctx.poll.error} onRetry={ctx.poll.refresh} />
    : <DataState loading rows={1} source="行情池与报价" />,
  pool: ctx => ctx.replay ? <ReplayNote day={ctx.replay} what="行情池" /> : <PoolTile poll={ctx.poll} />,
  alerts: ctx => ctx.replay ? <ReplayNote day={ctx.replay} what="异动流" /> : <AlertTile poll={ctx.poll} />,
  themes: ctx => ctx.replay ? <ReplayNote day={ctx.replay} what="题材涨停" /> : <ThemeLimitsPanel board={ctx.board ?? NO_BOARD} />,
  ranks: ctx => ctx.replay ? <ReplayNote day={ctx.replay} what="综合排名" /> : <RanksPanel board={ctx.board ?? NO_BOARD} />,
  vane: ctx => ctx.replay ? <ReplayNote day={ctx.replay} what="昨日风向标的此刻涨幅" /> : <VanePanel board={ctx.board ?? NO_BOARD} />,
};

/** 指标带只有快照（回看历史日、轮询还没回来）：全市场家数和昨日涨停股读数 */
function SnapshotBand({ ctx }: { ctx: TodayTileContext }) {
  return <div className="today-band-board"><BoardMetrics label="盘中读数" items={todayCore(null, ctx.r).filter(c => c.key !== "ladder").map(c => ({ key: c.key, label: c.label, value: c.text, tone: c.tone }))} /></div>;
}

function tileAside(id: string, ctx: TodayTileContext): ReactNode {
  if (id === "path") return todayChapterReadout("path", ctx.poll.data, ctx.r).short || null;
  if (id === "pool") return todayChapterReadout("market", ctx.poll.data, ctx.r).short || null;
  if (id === "alerts") return ctx.poll.data ? `${ctx.poll.data.alerts.length} 条` : null;
  if (id === "auction") return todayChapterReadout("auction", ctx.poll.data, ctx.r).short || null;
  return null;
}

function tile(id: string, key = id, at?: { column: string; row: string }): TileDef<TodayTileContext> {
  const meta = todayPanelMeta(id)!;
  return {
    key, title: meta.title, focusId: meta.bare ? null : id, priority: meta.priority,
    column: at?.column ?? `${meta.grid.col} / span ${meta.grid.colSpan}`, row: at?.row ?? `${meta.grid.row} / span ${meta.grid.rowSpan}`,
    bare: meta.bare, flush: meta.flush, chart: id === "path" ? { reserve: 8, min: 140 } : undefined,
    aside: ctx => tileAside(id, ctx), render: VIEWS[id]!,
  };
}

const OVERVIEW_TILES: TileDef<TodayTileContext>[] = TODAY_OVERVIEW.map(t => t.panel ? tile(t.panel, t.key, { column: t.column, row: t.row }) : {
  key: t.key, title: t.title, focusId: null, priority: 1, column: t.column, row: t.row, bare: true, flush: true,
  className: t.key === "ov-hero" ? "imm-hero" : undefined,
  render: (ctx: TodayTileContext) => t.key === "ov-hero"
    ? <BoardHero kicker="此刻" rule={TODAY_HERO_RULE} parts={todayConclusion(ctx.stage, ctx.replay ? null : ctx.poll.data, ctx.r).parts} loading={ctx.intradayLoading} lead={1} />
    : <BoardMetrics label="盘中读数" items={[
        ...todayCore(ctx.replay ? null : ctx.poll.data, ctx.r).map(c => ({ key: c.key, label: c.label, value: c.text, tone: c.tone })),
        { key: "alerts", label: "异动", value: ctx.replay ? "—" : ctx.poll.data ? `${ctx.poll.data.alerts.length} 条` : "—" },
      ]} />,
});

export const TODAY_SCENE_DEFS: GridScene<TodayTileContext>[] = TODAY_SCENES.map(s => ({
  id: s.id, columns: TWELVE, rows: s.rows,
  tiles: s.id === 0 ? OVERVIEW_TILES : TODAY_PANELS.filter(p => p.scene === s.id).map(p => tile(p.id)),
}));

export function TodayImmersive() {
  const td = usePageTradingDay();
  const view = watchView(td);
  const replay = view.date;
  const rootRef = useRef<HTMLDivElement>(null);
  const shell = useSceneShell({ count: TODAY_SCENE_COUNT, route: TODAY_ROUTE, group: "今日看板", root: rootRef });
  const { state, dispatch, mode, right } = shell;
  const poll = useWatchPoll();
  // 语音盯盘跟着盯盘页头的开关走（看板里不另设开关）；回看历史日不播
  useVoiceAlerts(poll, !replay);
  const intraday = useIntraday(replay);
  const r = intraday.st.state === "done" ? intraday.st.r : null;
  const v = poll.data;
  const stage: TodayStage = replay ? "closed" : view.stage ?? (v ? stageOf(v.phase, v.trading_day) : "live");
  const board = useWatchBoard(!replay);
  const ctx: TodayTileContext = { poll, r, replay, stage, board, intradayLoading: intraday.st.state === "loading",
    intradayError: intraday.st.state === "failed" ? intraday.st.why : null };

  useAiPage(v && !replay ? { key: "watch:live", title: `盯盘 · 实时动态 ${v.date}`, context: liveSummary(v),
    suggestions: ["昨日涨停的票今天整体强不强", "这些异动集中在哪些题材", "自选里有没有跟着梯队走弱的"] } : null);

  const origin = useRef<DOMRect | null>(null);
  const [closing, setClosing] = useState(false);
  const expand = (id: string, rect: DOMRect) => { origin.current = rect; setClosing(false); dispatch({ type: "focus", id }); };
  const collapse = useCallback(() => setClosing(true), []);
  useEffect(() => { if (!state.focus) setClosing(false); }, [state.focus]);
  shell.collapseRef.current = state.focus ? collapse : null;
  const focused = state.focus ? todayPanelMeta(state.focus) : undefined;
  const pages = scenePages(TODAY_SCENE_DEFS[state.scene]!, mode).length;
  shell.pagesRef.current = pages;

  const intradayStatus: SceneStatus = intraday.st.state === "loading" ? "loading" : intraday.st.state === "failed" ? "error" : "ready";
  const pollStatus: SceneStatus = replay ? "ready" : v ? "ready" : poll.error ? "error" : "loading";
  const worst = (...s: SceneStatus[]): SceneStatus => (s.includes("loading") ? "loading" : s.includes("error") ? "error" : "ready");
  const core = todayCore(replay ? null : v, r);
  const items: SceneNavItem[] = useMemo(() => [
    { status: worst(intradayStatus, pollStatus), reading: core[0]!.text === "—" ? null : `涨停 ${core[0]!.text}` },
    { status: worst(intradayStatus, pollStatus), reading: todayChapterReadout("auction", v, r).short || todayChapterReadout("plan", v, r).short || null },
    { status: intradayStatus, reading: todayChapterReadout("path", v, r).short || null },
    { status: pollStatus, reading: replay ? null : todayChapterReadout("market", v, r).short || null },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [intradayStatus, pollStatus, v, r, replay]);
  const statusText = replay ? `回看 ${replay.slice(5)}` : v ? `${STAGE_TEXT[stage]} · ${v.clock.slice(0, 5)}` : "正在取行情";
  const conclusion = todayConclusion(stage, replay ? null : v, r);
  const tone = conclusion.mood === "hot" ? "strong" : conclusion.mood === "cold" ? "weak" : "neutral";

  return (
    <div ref={rootRef} className="imm-root" style={{ right }} data-layout={mode}>
      <ImmersiveTopBar td={td} status={{ settled: !replay && Boolean(v?.detecting), text: statusText }} scene={state.scene} items={items} cruising={state.cruising}
        cruiseKey={`${state.scene}:${state.page}`} fullscreen={shell.fullscreen} pages={pages} page={state.page}
        scenes={TODAY_SCENES} label="今日看板"
        hints={<><span><kbd>[</kbd> <kbd>]</kbd> 换日</span><span><kbd>←</kbd> <kbd>→</kbd> 场景</span><span><kbd>Enter</kbd> 放大</span><span><kbd>{formatCombo("mod+j")}</kbd> 问 AI</span></>}
        onScene={scene => dispatch({ type: "goto", scene })} onCruise={() => dispatch({ type: "toggleCruise" })}
        onFullscreen={shell.toggleFullscreen} onExit={shell.exit} />
      <main className="imm-stage" data-tone={tone} aria-label={`${TODAY_SCENES[state.scene]!.title}场景`}>
        {mountedScenes(state.scene, shell.keep, TODAY_SCENE_COUNT).map(id => (
          <SceneSlide key={id} offset={sceneOffset(id, state.scene, TODAY_SCENE_COUNT)} enterFrom={shell.dir} covered={Boolean(focused)}>
            <SceneGrid scene={TODAY_SCENE_DEFS[id]!} mode={mode} page={id === state.scene ? state.page : 0} ctx={ctx} onExpand={expand} />
          </SceneSlide>
        ))}
        {focused && <FocusFrame key={focused.id} id={focused.id} title={focused.title} meta={TODAY_SCENES[focused.scene]!.title}
          aside={tileAside(focused.id, ctx)} chart={focused.id === "path" ? { reserve: 8 } : undefined} origin={origin.current} closing={closing}
          onClose={collapse} onClosed={() => dispatch({ type: "blur" })}>
          {VIEWS[focused.id]!(ctx)}
        </FocusFrame>}
      </main>
    </div>
  );
}
