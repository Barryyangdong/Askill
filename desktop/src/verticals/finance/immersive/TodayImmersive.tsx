import { MarketTrace } from "@/shortline/watch/MarketTrace";
import { WatchAtlas } from "../atlas/WatchAtlas";
import { useDrawerReplayAt } from "@/lib/stockDrawer";
import { useEffect, useRef, type ReactNode } from "react";
import { usePageTradingDay, watchView } from "@/lib/tradingDay";
import "../review/review.css";
import "../shortline/todayDesk.css";
import "../shortline/watch/watchBoard.css";
import "./immersive.css";
import { useVoiceAlerts } from "../shortline/useVoiceAlerts";
import { STAGE_TEXT, TODAY_OVERVIEW, TODAY_PANELS, TODAY_SCENES, todayPanelMeta, type TodayStage } from "../shortline/todayBoard";
import { TODAY_HERO_RULE, todayChapterReadout, todayConclusion, todayCore } from "../shortline/todayReadings";
import { LockScreen, useLockGuard } from "../shortline/watch/LockViews";
import { ReplayBar } from "../shortline/watch/ReplayBar";
import { useLastLook } from "../shortline/watch/SinceAway";
import { WatchDataProvider, useWatchSource, type WatchData } from "../shortline/watch/WatchData";
import { renderWatchPanel } from "../shortline/watch/panelViews";
import { BoardHero, BoardMetrics } from "./boardBits";
import { ImmersiveTopBar,  } from "./TopBar";
import { TODAY_ROUTE } from "./statsRoute";
import type { GridScene, TileDef } from "./scenes";
import { useSceneShell } from "./shell";

/** 看板格拿到的上下文就是统一数据源的那一份（实时或回放帧，见 shortline/watch/WatchData.tsx） */
export type TodayTileContext = WatchData;

const TWELVE = "repeat(12, minmax(0, 1fr))";
const stageOfCtx = (ctx: TodayTileContext): TodayStage => ctx.stage ?? "live";

function tileAside(id: string, ctx: TodayTileContext): ReactNode {
  if (id === "path") return todayChapterReadout("path", ctx.poll.data, ctx.r).short || null;
  if (id === "pool") return todayChapterReadout("market", ctx.poll.data, ctx.r).short || null;
  if (id === "alerts") return ctx.poll.data ? `${ctx.poll.data.alerts.length} 条` : null;
  if (id === "themes") return ctx.board.view?.themes.data ? `涨停 ${ctx.board.view.themes.data.total_limit_up}` : null;
  if (id === "auction") return todayChapterReadout("auction", ctx.poll.data, ctx.r).short || null;
  return null;
}

function tile(id: string, key = id, at?: { column: string; row: string }): TileDef<TodayTileContext> {
  const meta = todayPanelMeta(id)!;
  return {
    key, title: meta.title, focusId: meta.bare ? null : id, priority: meta.priority,
    column: at?.column ?? `${meta.grid.col} / span ${meta.grid.colSpan}`, row: at?.row ?? `${meta.grid.row} / span ${meta.grid.rowSpan}`,
    bare: meta.bare, flush: meta.flush, chart: id === "path" ? { reserve: 8, min: 140 } : undefined,
    aside: ctx => tileAside(id, ctx), render: ctx => renderWatchPanel(id, ctx),
  };
}

const OVERVIEW_TILES: TileDef<TodayTileContext>[] = TODAY_OVERVIEW.map(t => t.panel ? tile(t.panel, t.key, { column: t.column, row: t.row }) : {
  key: t.key, title: t.title, focusId: null, priority: 1, column: t.column, row: t.row, bare: true, flush: true,
  className: t.key === "ov-hero" ? "imm-hero" : undefined,
  render: (ctx: TodayTileContext) => t.key === "ov-hero"
    ? <BoardHero kicker={ctx.replay ? "回放" : "此刻"} rule={TODAY_HERO_RULE} parts={todayConclusion(stageOfCtx(ctx), ctx.poll.data, ctx.r).parts} loading={ctx.intraday.state === "loading"} lead={1} />
    : <BoardMetrics label="盘中读数" items={[
        ...todayCore(ctx.poll.data, ctx.r).map(c => ({ key: c.key, label: c.label, value: c.text, tone: c.tone })),
        { key: "alerts", label: "异动", value: ctx.poll.data ? `${ctx.poll.data.alerts.length} 条` : "—" },
      ]} />,
});

export const TODAY_SCENE_DEFS: GridScene<TodayTileContext>[] = TODAY_SCENES.map(s => ({
  id: s.id, columns: TWELVE, rows: s.rows,
  tiles: s.id === 0 ? OVERVIEW_TILES : TODAY_PANELS.filter(p => p.scene === s.id).map(p => tile(p.id)),
}));

/** 全屏一次展示全部面板，题材读数各块都要 */
const ALL_PANEL_IDS = TODAY_PANELS.map(p => p.id);

export function TodayImmersive() {
  const td = usePageTradingDay();
  const view = watchView(td);
  const rootRef = useRef<HTMLDivElement>(null);
  const shell = useSceneShell({ count: 1, route: TODAY_ROUTE, group: "今日看板", root: rootRef });
  const { state, dispatch, mode, right } = shell;
  const { data: ctx, livePoll } = useWatchSource({ date: view.date, forcedStage: view.stage, panels: ALL_PANEL_IDS });
  const replay = ctx.replay;
  const locked = useLockGuard("immersive");
  // 语音盯盘跟着盯盘页头的开关走（看板里不另设开关）；回看历史日、封盘时不播
  useVoiceAlerts(livePoll, !view.date && !locked);
  const r = ctx.r;
  const v = ctx.poll.data;
  const stage = stageOfCtx(ctx);
  // 全屏看过的也算看过：回到盯盘页时「上次看到」从这里算起
  useLastLook(replay || view.date ? null : v, r);

  const setDrawerAt = useDrawerReplayAt(s => s.set);
  const date = replay?.date ?? null, clock = ctx.frame?.t ?? replay?.clock ?? null;
  useEffect(() => { setDrawerAt(date && clock ? {date,clock} : null); }, [date,clock,setDrawerAt]);
  useEffect(() => () => setDrawerAt(null), [setDrawerAt]);
  const statusText = replay ? `回放 ${(replay.date ?? "").slice(5)} ${replay.clock}` : v ? `${v.trading_day === false ? "今天休市" : v.phase === "lunch" ? "午间休市" : STAGE_TEXT[stage]} · ${v.clock.slice(0, 5)}` : "正在取行情";
  const conclusion = todayConclusion(stage, v, r);
  const tone = conclusion.mood === "hot" ? "strong" : conclusion.mood === "cold" ? "weak" : "neutral";

  return (
    <div ref={rootRef} className="imm-root" style={{ right }} data-layout={mode}>
      <ImmersiveTopBar td={td} status={{ settled: !replay && Boolean(v?.detecting), text: statusText }} scene={0} items={[]} cruising={false}
        cruiseKey="" fullscreen={shell.fullscreen} pages={1} page={0} scenes={[]} label="沉浸式盯盘"
        slot={!locked && <MarketTrace data={ctx}/>} hints={<span>[ / ] 换日　F 全屏　Esc 收回</span>}
        onScene={() => {}} onCruise={() => {}} onFullscreen={shell.toggleFullscreen} onExit={shell.exit} />
      {replay && !locked && <ReplayBar replay={replay} compact />}
      <WatchDataProvider value={ctx}>
        <main className="imm-stage" data-tone={tone} aria-label="盯盘全屏">
          {locked ? <LockScreen page="immersive" /> : <WatchAtlas data={ctx}
            active focus={state.focus ? Number(state.focus) : null}
            onFocus={index => dispatch(index == null ? { type: "blur" } : { type: "focus", id: String(index) })} />}
        </main>
      </WatchDataProvider>
    </div>
  );
}
