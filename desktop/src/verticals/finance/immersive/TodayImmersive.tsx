/**
 * 今日看板（/watch/immersive?date=&mode=&scene=）：盯盘的全部面板编排成 5 个场景的全屏看板。
 * ┌ 顶栏：品牌 · 交易日 · 交易阶段与北京时间 · 场景导航（每个场景一句短读数）· 巡航 · 退出
 * └ 场景：0 总览 / 1 盘前与竞价 / 2 盘中读数 / 3 行情与异动 / 4 题材与排名；不分阶段、不做取舍，一屏不滚整屏
 * 面板清单和格子来自 shortline/todayBoard.ts，画法来自 shortline/watch/panelViews.tsx，数据来自 shortline/watch/WatchData.tsx——和信息流、看板是同一份。
 * 外壳（全屏、巡航、快捷键、Esc 分层、退出回原位）和盘面、题材、历史与统计看板共用（immersive/shell.tsx）。
 * 回放（盯盘页头打开的，或交易日条选了以前的日子）：各格读回放帧；回放源没带的数据，格子里写「这块不支持回放」。
 * 封盘生效且配置里遮全屏看板时，场景区换成封盘说明。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePageTradingDay, watchView } from "@/lib/tradingDay";
import { useAiPage } from "../../../core/ai/pageContext";
import { formatCombo } from "../../../core/lib/hotkeys";
import "../review/review.css";
import "../shortline/todayDesk.css";
import "../shortline/watch/watchBoard.css";
import "./immersive.css";
import { liveSummary } from "../shortline/LiveTab";
import { useVoiceAlerts } from "../shortline/useVoiceAlerts";
import { STAGE_TEXT, TODAY_OVERVIEW, TODAY_PANELS, TODAY_SCENES, TODAY_SCENE_COUNT, todayPanelMeta, type TodayStage } from "../shortline/todayBoard";
import { TODAY_HERO_RULE, todayChapterReadout, todayConclusion, todayCore } from "../shortline/todayReadings";
import { LockScreen, useLockGuard } from "../shortline/watch/LockViews";
import { ReplayBar } from "../shortline/watch/ReplayBar";
import { WatchDataProvider, useWatchSource, type WatchData } from "../shortline/watch/WatchData";
import { renderWatchPanel } from "../shortline/watch/panelViews";
import { BoardHero, BoardMetrics } from "./boardBits";
import { FocusFrame } from "./PanelFocus";
import { SceneGrid, scenePages } from "./SceneGrid";
import { ImmersiveTopBar, type SceneNavItem, type SceneStatus } from "./TopBar";
import { mountedScenes, sceneOffset } from "./sceneState";
import { TODAY_ROUTE } from "./statsRoute";
import type { GridScene, TileDef } from "./scenes";
import { SceneSlide, useSceneShell } from "./shell";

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
    aside: ctx => tileAside(id, ctx), render: ctx => renderWatchPanel(id, ctx, "board"),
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

/** 全屏看板把全部面板都排进了场景里：题材读数各块都要 */
const ALL_PANEL_IDS = TODAY_PANELS.map(p => p.id);

export function TodayImmersive() {
  const td = usePageTradingDay();
  const view = watchView(td);
  const rootRef = useRef<HTMLDivElement>(null);
  const shell = useSceneShell({ count: TODAY_SCENE_COUNT, route: TODAY_ROUTE, group: "今日看板", root: rootRef });
  const { state, dispatch, mode, right } = shell;
  const { data: ctx, livePoll } = useWatchSource({ date: view.date, forcedStage: view.stage, panels: ALL_PANEL_IDS });
  const replay = ctx.replay;
  const locked = useLockGuard("immersive");
  // 语音盯盘跟着盯盘页头的开关走（看板里不另设开关）；回看历史日、封盘时不播
  useVoiceAlerts(livePoll, !view.date && !locked);
  const r = ctx.r;
  const v = ctx.poll.data;
  const stage = stageOfCtx(ctx);

  useAiPage(v && !replay && !locked ? { key: "watch:live", title: `盯盘 · 实时动态 ${v.date}`, context: liveSummary(v),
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

  const intradayStatus: SceneStatus = ctx.intraday.state === "loading" ? "loading" : ctx.intraday.state === "failed" ? "error" : "ready";
  const pollStatus: SceneStatus = replay ? "ready" : v ? "ready" : ctx.poll.error ? "error" : "loading";
  const boardStatus: SceneStatus = replay ? "ready" : ctx.board.view ? "ready" : ctx.board.error ? "error" : "loading";
  const worst = (...s: SceneStatus[]): SceneStatus => (s.includes("loading") ? "loading" : s.includes("error") ? "error" : "ready");
  const core = todayCore(v, r);
  const themes = ctx.board.view?.themes.data;
  const themesStatus: SceneStatus = replay ? "ready" : ctx.themes.view ? "ready" : ctx.themes.error ? "error" : "loading";
  const top2 = ctx.themes.view?.themes?.data?.level2[0] ?? null;
  const dragonTop = ctx.themes.view?.dragon?.data?.today.themes[0] ?? null;
  const gateRead = ctx.themes.view?.gate?.data?.read ?? null;
  const items: SceneNavItem[] = useMemo(() => [
    { status: worst(intradayStatus, pollStatus), reading: core[0]!.text === "—" ? null : `涨停 ${core[0]!.text}` },
    { status: worst(intradayStatus, pollStatus), reading: todayChapterReadout("auction", v, r).short || todayChapterReadout("plan", v, r).short || null },
    { status: intradayStatus, reading: todayChapterReadout("path", v, r).short || null },
    { status: pollStatus, reading: v ? todayChapterReadout("market", v, r).short || null : null },
    { status: boardStatus, reading: themes?.themes[0] ? `${themes.themes[0].tag} ${themes.themes[0].limit_up}` : null },
    { status: themesStatus, reading: top2 ? `${top2.name} ${top2.limit_up}` : null },
    { status: themesStatus, reading: null },
    { status: themesStatus, reading: dragonTop ? dragonTop.name : null },
    { status: themesStatus, reading: gateRead?.score != null ? `${Math.round(gateRead.score)} 分` : null },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [intradayStatus, pollStatus, boardStatus, themesStatus, v, r, themes, top2, dragonTop, gateRead]);
  const statusText = replay ? `回放 ${(replay.date ?? "").slice(5)} ${replay.clock}` : v ? `${STAGE_TEXT[stage]} · ${v.clock.slice(0, 5)}` : "正在取行情";
  const conclusion = todayConclusion(stage, v, r);
  const tone = conclusion.mood === "hot" ? "strong" : conclusion.mood === "cold" ? "weak" : "neutral";

  return (
    <div ref={rootRef} className="imm-root" style={{ right }} data-layout={mode}>
      <ImmersiveTopBar td={td} status={{ settled: !replay && Boolean(v?.detecting), text: statusText }} scene={state.scene} items={items} cruising={state.cruising}
        cruiseKey={`${state.scene}:${state.page}`} fullscreen={shell.fullscreen} pages={pages} page={state.page}
        scenes={TODAY_SCENES} label="今日看板"
        hints={<><span><kbd>[</kbd> <kbd>]</kbd> 换日</span><span><kbd>←</kbd> <kbd>→</kbd> 场景</span><span><kbd>Enter</kbd> 放大</span><span><kbd>{formatCombo("mod+j")}</kbd> 问 AI</span></>}
        onScene={scene => dispatch({ type: "goto", scene })} onCruise={() => dispatch({ type: "toggleCruise" })}
        onFullscreen={shell.toggleFullscreen} onExit={shell.exit} />
      {replay && !locked && <ReplayBar replay={replay} compact />}
      <WatchDataProvider value={ctx}>
        <main className="imm-stage" data-tone={tone} aria-label={`${TODAY_SCENES[state.scene]!.title}场景`}>
          {locked ? <LockScreen page="immersive" />
            : mountedScenes(state.scene, shell.keep, TODAY_SCENE_COUNT).map(id => (
              <SceneSlide key={id} offset={sceneOffset(id, state.scene, TODAY_SCENE_COUNT)} enterFrom={shell.dir} covered={Boolean(focused)}>
                <SceneGrid scene={TODAY_SCENE_DEFS[id]!} mode={mode} page={id === state.scene ? state.page : 0} ctx={ctx} onExpand={expand} />
              </SceneSlide>
            ))}
          {focused && !locked && <FocusFrame key={focused.id} id={focused.id} title={focused.title} meta={TODAY_SCENES[focused.scene]!.title}
            aside={tileAside(focused.id, ctx)} chart={focused.id === "path" ? { reserve: 8 } : undefined} origin={origin.current} closing={closing}
            onClose={collapse} onClosed={() => dispatch({ type: "blur" })}>
            {renderWatchPanel(focused.id, ctx, "board")}
          </FocusFrame>}
        </main>
      </WatchDataProvider>
    </div>
  );
}
