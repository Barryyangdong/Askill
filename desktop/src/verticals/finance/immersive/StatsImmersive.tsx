/**
 * 历史与统计看板（/shortline/stats/immersive?date=&mode=&scene=）：近 5 天、情绪历史、涨停样本、结构变化的全部面板编排成 5 个场景的全屏看板。
 * ┌ 顶栏：品牌 · 交易日 · 口径（截至某日收盘）· 场景导航（每个场景一句短读数）· 巡航 · 退出
 * └ 场景：0 总览 / 1 近 5 天 / 2 情绪历史 / 3 涨停样本 / 4 结构变化；一屏不滚整屏，只挂载当前和相邻场景
 * 面板清单和格子来自 shortline/statsBoard.ts（和信息流同一份），取数和信息流同一份缓存（shortline/statsDeskData.ts），
 * 外壳（全屏、巡航、快捷键、Esc 分层、退出回原位）和盘面、题材看板共用（immersive/shell.tsx）。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { DataState } from "@/components/ui/DataState";
import { formatCombo } from "../../../core/lib/hotkeys";
import "../review/review.css";
import "./immersive.css";
import { STATS_CHAPTERS, STATS_OVERVIEW, STATS_PANELS, STATS_SCENES, STATS_SCENE_COUNT, isStatsChapter, statsPanelMeta, statsPanelScene, type StatsChapterId } from "../shortline/statsBoard";
import { STATS_HERO_RULE, statsConclusion, statsCore, statsReadouts, type StatsReadout } from "../shortline/statsReadings";
import { useStatsAiPage, useStatsDesk, type StatsDesk } from "../shortline/statsDeskData";
import { ChapterGaps, ChapterTools, GAPS_TILE, STATS_VIEWS } from "../shortline/statsPanels";
import { BoardHero, BoardMetrics } from "./boardBits";
import { FocusFrame } from "./PanelFocus";
import { SceneGrid, scenePages } from "./SceneGrid";
import { ImmersiveTopBar, type SceneNavItem, type SceneStatus } from "./TopBar";
import { readEntry } from "./entry";
import { mountedScenes, sceneFromSearch, sceneOffset, type BoardRoute } from "./sceneState";
import { STATS_ROUTE } from "./statsRoute";
import type { GridScene, TileDef } from "./scenes";
import { STATS_TILES, TileGaps } from "./statsTiles";
import { SceneSlide, useSceneShell, type SceneShell } from "./shell";
import { useImmersiveDay } from "./useImmersiveData";

export interface StatsTileContext {
  desk: StatsDesk;
  readouts: Record<StatsChapterId, StatsReadout>;
  conclusion: ReturnType<typeof statsConclusion>;
}

const ALL_ON: Record<StatsChapterId, boolean> = { weekly: true, history: true, samples: true, structure: true };
const TWELVE = "repeat(12, minmax(0, 1fr))";

/** 看板格里的画法：按一屏看全排（statsTiles.tsx），没单独写的用完整组件；rich = 场景里的大格子 */
function renderTile(id: string, ctx: StatsTileContext, rich: boolean): ReactNode {
  const draw = STATS_TILES[id];
  return draw ? <>{draw(ctx.desk, rich)}{rich && <TileGaps desk={ctx.desk} id={id} />}</> : renderPanel(id, ctx);
}

/** 放大后的完整面板；每章的缺口与来源挂在这一章的一格底部 */
function renderPanel(id: string, ctx: StatsTileContext): ReactNode {
  const chapter = GAPS_TILE[id];
  return <>
    {STATS_VIEWS[id]!(ctx.desk)}
    {chapter && <div className="mt-3"><ChapterGaps desk={ctx.desk} chapter={chapter} /></div>}
  </>;
}

/** 面板头：章节的窗口选择放在这一章第一格的头上；其余写一句读数 */
function tileAside(id: string, ctx: StatsTileContext): ReactNode {
  const meta = statsPanelMeta(id)!;
  const first = STATS_PANELS.find(p => p.chapter === meta.chapter && !p.bare)?.id === id;
  if (first && (meta.chapter === "history" || meta.chapter === "samples")) return <ChapterTools desk={ctx.desk} chapter={meta.chapter} />;
  return first ? ctx.readouts[meta.chapter].short || null : null;
}

function tile(id: string, key = id, at?: { column: string; row: string }): TileDef<StatsTileContext> {
  const meta = statsPanelMeta(id)!;
  return {
    key, title: meta.title, focusId: meta.bare ? null : id, priority: meta.priority,
    column: at?.column ?? `${meta.grid.col} / span ${meta.grid.colSpan}`, row: at?.row ?? `${meta.grid.row} / span ${meta.grid.rowSpan}`,
    bare: meta.bare, fit: !meta.bare,
    aside: at ? undefined : ctx => tileAside(id, ctx),
    meta: at ? () => STATS_CHAPTERS.find(c => c.id === meta.chapter)!.title : undefined,
    render: ctx => renderTile(id, ctx, !at),
  };
}

const OVERVIEW_TILES: TileDef<StatsTileContext>[] = STATS_OVERVIEW.map(t => t.panel ? tile(t.panel, t.key, { column: t.column, row: t.row }) : {
  key: t.key, title: t.title, focusId: null, priority: 1, column: t.column, row: t.row, bare: true, flush: true,
  className: t.key === "ov-hero" ? "imm-hero" : undefined,
  render: (ctx: StatsTileContext) => t.key === "ov-hero"
    ? <BoardHero kicker="统计结论" rule={STATS_HERO_RULE} parts={ctx.conclusion.parts} loading={STATS_CHAPTERS.some(c => ctx.desk[c.id].state === "loading")} />
    : <BoardMetrics label="历史与统计的关键读数" items={[
        ...statsCore(ctx.desk.data).map(c => ({ key: c.key, label: c.label, value: c.text, tone: c.tone })),
        { key: "structure", label: "结构", value: ctx.readouts.structure.short || "—" },
      ]} />,
});

export const STATS_SCENE_DEFS: GridScene<StatsTileContext>[] = STATS_SCENES.map(s => ({
  id: s.id, columns: TWELVE, rows: s.rows,
  tiles: s.id === 0 ? OVERVIEW_TILES : STATS_PANELS.filter(p => statsPanelScene(p) === s.id).map(p => tile(p.id)),
}));

/** 退出回哪一章：停在某一章的场景上就回那一章；在总览上就回进来时的那一章 */
export function statsExitPage(scene: number, from: string | null | undefined): string {
  const chapter = STATS_CHAPTERS.find(c => c.scene === scene);
  if (chapter) return `/shortline/${chapter.id}`;
  const path = (from ?? "").split("?")[0] ?? "";
  const m = /^\/shortline\/([a-z]+)$/.exec(path);
  return m && isStatsChapter(m[1]) ? path : STATS_ROUTE.page;
}

function Board({ shell, day, td }: { shell: SceneShell; day: string; td: ReturnType<typeof useImmersiveDay>["td"] }) {
  const { state, dispatch, mode } = shell;
  const desk = useStatsDesk({ day, enabled: ALL_ON });
  useStatsAiPage(desk);
  const readouts = useMemo(() => statsReadouts(desk.data), [desk.data]);
  const conclusion = useMemo(() => statsConclusion(desk.data), [desk.data]);
  const ctx: StatsTileContext = { desk, readouts, conclusion };

  const origin = useRef<DOMRect | null>(null);
  const [closing, setClosing] = useState(false);
  const expand = (id: string, rect: DOMRect) => { origin.current = rect; setClosing(false); dispatch({ type: "focus", id }); };
  const collapse = useCallback(() => setClosing(true), []);
  useEffect(() => { if (!state.focus) setClosing(false); }, [state.focus]);
  shell.collapseRef.current = state.focus ? collapse : null;
  const focused = state.focus ? statsPanelMeta(state.focus) : undefined;

  const pages = scenePages(STATS_SCENE_DEFS[state.scene]!, mode).length;
  shell.pagesRef.current = pages;

  const statusOf = (c: StatsChapterId): SceneStatus => desk[c].state === "loading" ? "loading" : desk[c].state === "failed" ? "error" : "ready";
  const chapterStatuses = STATS_CHAPTERS.map(c => statusOf(c.id));
  const items: SceneNavItem[] = [
    { status: chapterStatuses.includes("loading") ? "loading" : chapterStatuses.includes("error") ? "error" : "ready", reading: statsCore(desk.data)[0]!.text === "—" ? null : `涨停 ${statsCore(desk.data)[0]!.text}` },
    ...STATS_CHAPTERS.map((c, i) => ({ status: chapterStatuses[i]!, reading: readouts[c.id].short || null })),
  ];
  const tone = conclusion.mood === "hot" ? "strong" : conclusion.mood === "cold" ? "weak" : "neutral";
  return <>
    <ImmersiveTopBar td={td} status={{ settled: true, text: `截至 ${day.slice(5)} 收盘` }} scene={state.scene} items={items} cruising={state.cruising}
      cruiseKey={`${state.scene}:${state.page}`} fullscreen={shell.fullscreen} pages={pages} page={state.page} compact={mode === "phone"}
      onPage={() => dispatch({ type: "page", dir: state.page + 1 < pages ? 1 : -1, pages })}
      scenes={STATS_SCENES} label="历史与统计"
      hints={<><span><kbd>[</kbd> <kbd>]</kbd> 换日</span><span><kbd>←</kbd> <kbd>→</kbd> 场景</span><span><kbd>Enter</kbd> 放大</span><span><kbd>{formatCombo("mod+j")}</kbd> 问 AI</span></>}
      onScene={scene => dispatch({ type: "goto", scene })} onCruise={() => dispatch({ type: "toggleCruise" })}
      onFullscreen={shell.toggleFullscreen} onExit={shell.exit} />
    <main className="imm-stage" data-tone={tone} aria-label={`${STATS_SCENES[state.scene]!.title}场景`}>
      {mountedScenes(state.scene, shell.keep, STATS_SCENE_COUNT).map(id => (
        <SceneSlide key={id} offset={sceneOffset(id, state.scene, STATS_SCENE_COUNT)} enterFrom={shell.dir} covered={Boolean(focused)}>
          <SceneGrid scene={STATS_SCENE_DEFS[id]!} mode={mode} page={id === state.scene ? state.page : 0} ctx={ctx} onExpand={expand} />
        </SceneSlide>
      ))}
      {focused && <FocusFrame key={focused.id} id={focused.id} title={focused.title} meta={STATS_CHAPTERS.find(c => c.id === focused.chapter)!.title}
        aside={tileAside(focused.id, ctx)} origin={origin.current} closing={closing}
        onClose={collapse} onClosed={() => dispatch({ type: "blur" })}>
        {renderPanel(focused.id, ctx)}
      </FocusFrame>}
    </main>
  </>;
}

export function StatsImmersive() {
  const day = useImmersiveDay({ blocks: false });
  const rootRef = useRef<HTMLDivElement>(null);
  const [params] = useSearchParams();
  const urlScene = sceneFromSearch(params, STATS_SCENE_COUNT);
  const route: BoardRoute = useMemo(() => ({ ...STATS_ROUTE, page: statsExitPage(urlScene, readEntry()?.from) }), [urlScene]);
  const shell = useSceneShell({ count: STATS_SCENE_COUNT, route, group: "历史与统计看板", root: rootRef });
  const { state, dispatch, mode, fullscreen, toggleFullscreen, exit, right } = shell;
  // 复盘日先用本机日历估的（useReviewDay），不等页头回来
  const ready = !day.blocked && day.day;
  return (
    <div ref={rootRef} className="imm-root" style={{ right }} data-layout={mode}>
      {ready
        ? <Board shell={shell} day={day.day!} td={day.td} />
        : <>
          <ImmersiveTopBar td={day.td} status={null} scene={state.scene} items={[]} cruising={false} cruiseKey="" fullscreen={fullscreen} pages={1} page={0} compact={mode === "phone"}
            scenes={STATS_SCENES} label="历史与统计"
            onScene={scene => dispatch({ type: "goto", scene })} onCruise={() => {}} onFullscreen={toggleFullscreen} onExit={exit} />
          <main className="imm-stage imm-stage-empty">
            {day.blocked
              ? <div className="imm-blocked" role="status">
                  <p className="text-title font-semibold text-1">{day.blocked}，这一天没有可统计的盘面。</p>
                  <p className="mt-2 text-body text-2">按 <kbd>[</kbd> <kbd>]</kbd> 换一个交易日，或
                    <button type="button" className="mx-1 text-1 underline underline-offset-2" onClick={() => day.td.goLatest()}>回到最近的复盘日</button>。</p>
                </div>
              : <div className="w-80"><DataState loading rows={3} source="复盘日" /></div>}
          </main>
        </>}
    </div>
  );
}
