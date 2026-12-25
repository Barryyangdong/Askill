/**
 * 题材看板（/shortline/themes/immersive?date=&theme=&themeId=&sampleDate=&scene=）：题材页的全部面板编排成 4 个场景的全屏看板。
 * ┌ 顶栏：品牌 · 交易日 · 定稿状态 · 题材切换（‹ 题材 › / J K）· 场景导航 · 巡航 · 退出
 * └ 场景：0 总览 / 1 题材轮动 / 2 题材详情 / 3 消息与预期；一屏不滚整屏，只挂载当前和相邻场景
 * 面板清单和格子来自题材面板注册表（shortline/themeBoard.ts），取数和题材页同一份（shortline/themeDeskData.ts），
 * 外壳（全屏、巡航、快捷键、Esc 分层、退出回原位）和盘面沉浸式共用（immersive/shell.tsx）。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { DataState } from "@/components/ui/DataState";
import { IconButton } from "@/components/ui/IconButton";
import { formatCombo, useHotkey } from "../../../core/lib/hotkeys";
import "../review/review.css";
import "./immersive.css";
import "../shortline/themeReviewDesk.css";
import "../shortline/themeBoard.css";
import { useThemeCatalog } from "../shortline/ThemeManagement";
import { ThemeDirectory, ThemeMembers } from "../shortline/ThemeReview";
import { ThemeRotationSection } from "../shortline/ThemeRotationPanel";
import { ThemePriceChart } from "../shortline/ThemePriceChart";
import { ThemeNews } from "../shortline/ThemeNews";
import { ThemeExpectations } from "../shortline/ThemeDayContext";
import { useThemeDesk, type ThemeCatalogEntry, type ThemeDesk } from "../shortline/themeDeskData";
import { THEME_CHAPTERS, THEME_OVERVIEW, THEME_PANELS, THEME_SCENES, THEME_SCENE_COUNT, themePanelMeta, type ThemeChapterId } from "../shortline/themeBoard";
import { landscapeReadout, shortStatus, strengthRows, themeChapterReadout, type Landscape, type StrengthRow, type ThemeReadout } from "../shortline/themeReadings";
import { DriversList, LandscapeBand, StrengthBars, ThemeReadingsBand, ThemeTiers } from "../shortline/themeBoardPanels";
import { FocusFrame } from "./PanelFocus";
import { SceneGrid, scenePages } from "./SceneGrid";
import { ImmersiveTopBar, type SceneNavItem, type SceneStatus } from "./TopBar";
import { mountedScenes, sceneOffset } from "./sceneState";
import { THEME_ROUTE } from "./themeRoute";
import type { GridScene, TileDef } from "./scenes";
import { SceneSlide, useSceneShell, type SceneShell } from "./shell";
import { useImmersiveDay } from "./useImmersiveData";

export interface ThemeTileContext {
  desk: ThemeDesk;
  day: string;
  landscape: Landscape;
  strength: StrengthRow[];
  readouts: Record<ThemeChapterId, ThemeReadout>;
  /** 自管题材库（题材目录里列） */
  managed: ThemeCatalogEntry[];
  select: (tag: string, id?: string, date?: string) => void;
  retry: () => void;
}

/** 每个注册表面板在看板格里怎么画（放大时同一个组件，明细全部摊开） */
const VIEWS: Record<string, { render: (ctx: ThemeTileContext) => ReactNode; chart?: { reserve: number; min?: number } }> = {
  landscape: { render: ({ landscape, desk }) => <LandscapeBand variant="board" readout={landscape} loading={desk.matrix.state === "loading"} settled={desk.matrix.state === "done" ? desk.matrix.result?.settled : undefined} /> },
  rotation: { render: ({ desk, select, retry }) => (
    <ThemeRotationSection p={desk.matrix} onSelect={c => select(c.tag, undefined, c.date)} selected={{ date: desk.date, tag: desk.marked }}
      onRetry={retry} scores={desk.scores} managedOutlook={desk.managed} search={desk.book?.search} expectation={desk.expectationOf} />
  ) },
  strength: { render: ({ strength, desk, select }) => <StrengthBars rows={strength} selected={desk.marked} onSelect={tag => select(tag)} loading={desk.busy} /> },
  directory: { render: ({ desk, managed, select }) => <div className="theme-directory tb-board-directory">
    <ThemeDirectory library={managed} book={desk.book} identity={desk.identity} name={desk.name} busy={desk.busy} onPick={(tag, id) => select(tag, id, desk.date)} />
  </div> },
  readings: { render: ({ desk }) => <ThemeReadingsBand desk={desk} /> },
  tiers: { render: ({ desk, select }) => desk.name
    ? <ThemeTiers key={`${desk.identity ?? desk.name}:${desk.date}`} desk={desk} variant="board" onPick={tag => select(tag, undefined, desk.date)} />
    : <p className="tb-empty">还没选题材。</p> },
  chart: { chart: { reserve: 8, min: 160 }, render: ({ desk }) => desk.name && (desk.detail.all.length || desk.ladder.state === "loading")
    ? <ThemePriceChart key={`${desk.name}:${desk.date}`} day={desk.date} name={desk.identity ? desk.name : "当天涨停股"} members={desk.detail.all} compact />
    : <p className="tb-empty">{desk.name ? "当天没有涨停，没有走势可以对照。" : "还没选题材。"}</p> },
  members: { render: ({ desk }) => desk.name
    ? <div className="theme-desk-members tb-board-members"><ThemeMembers key={`${desk.date}:${desk.identity ?? desk.name}`} {...desk.detailProps} /></div>
    : <p className="tb-empty">还没选题材。</p> },
  drivers: { render: ({ desk }) => <DriversList key={`${desk.date}:${desk.identity ?? desk.name}`} desk={desk} variant="board" /> },
  news: { render: ({ desk }) => desk.name ? <ThemeNews key={`news:${desk.name}:${desk.date}`} day={desk.date} name={desk.name} members={desk.detail.all} /> : null },
  outlook: { render: ({ desk }) => desk.name ? <div className="theme-outlook-wrap">
    <ThemeExpectations key={`outlook:${desk.identity ?? desk.name}:${desk.date}`} name={desk.name} identity={desk.identity} tags={desk.tags} date={desk.date}
      dates={desk.dates.filter(d => d <= desk.date)} trend={desk.trend} notes={desk.notes} onSave={desk.setNotes} />
  </div> : null },
};

/** 面板头右侧：跟着所选题材变的面板写题材名和样本日；不随题材变的写一句读数 */
function tileMeta(id: string, ctx: ThemeTileContext): ReactNode {
  const meta = themePanelMeta(id);
  if (meta?.perTheme) return ctx.desk.name ? `${ctx.desk.name} · ${ctx.desk.date.slice(5)}` : null;
  if (id === "rotation") return `近 ${ctx.desk.dates.length} 个交易日`;
  if (id === "strength") return "按当日涨停只数";
  return null;
}
function tileAside(id: string, ctx: ThemeTileContext): ReactNode {
  const meta = themePanelMeta(id);
  const chapter = meta?.feed.at === "chapter" ? meta.feed.chapter : null;
  if (id === "members") return ctx.readouts.members.short || null;
  if (chapter === "outlook") return ctx.readouts.outlook.short || null;
  return null;
}

const TWELVE = "repeat(12, minmax(0, 1fr))";
function tile(id: string, key = id, at?: { column: string; row: string }): TileDef<ThemeTileContext> {
  const meta = themePanelMeta(id)!;
  const view = VIEWS[id]!;
  return {
    key, title: meta.title, focusId: meta.bare ? null : id, priority: meta.priority,
    column: at?.column ?? `${meta.grid.col} / span ${meta.grid.colSpan}`, row: at?.row ?? `${meta.grid.row} / span ${meta.grid.rowSpan}`,
    bare: meta.bare, flush: meta.flush, chart: view.chart,
    meta: ctx => tileMeta(id, ctx), aside: ctx => tileAside(id, ctx), render: view.render,
  };
}
export const THEME_SCENE_DEFS: GridScene<ThemeTileContext>[] = THEME_SCENES.map(s => ({
  id: s.id, columns: TWELVE, rows: s.rows,
  tiles: s.id === 0
    ? THEME_OVERVIEW.map(t => tile(t.panel, t.key, { column: t.column, row: t.row }))
    : THEME_PANELS.filter(p => p.scene === s.id).map(p => tile(p.id)),
}));

function managedList(catalog: ReturnType<typeof useThemeCatalog>): ThemeCatalogEntry[] {
  return catalog.themes.map(t => {
    const parent = t.parentId && catalog.themes.find(item => item.id === t.parentId);
    return { id: t.id, name: t.name, path: parent ? parent.name + " / " + t.name : t.name, members: t.stocks };
  });
}

/** settledText：题材读数都按复盘日（盘中时是上一个交易日）的收盘归因算，顶栏写「11-27 收盘」，不写「盘中」 */
function Board({ shell, day, td, settledText }: { shell: SceneShell; day: string; td: ReturnType<typeof useImmersiveDay>["td"]; settledText: string }) {
  const { state, dispatch, mode } = shell;
  const [params, setParams] = useSearchParams();
  const catalog = useThemeCatalog();
  const managedThemes = useMemo(() => managedList(catalog), [catalog]);
  const desk = useThemeDesk({
    day, longWindow: params.get("themeWindow") === "10", managedThemes,
    selectedTheme: params.get("theme") || undefined, selectedThemeId: params.get("themeId") || undefined, selectedDate: params.get("sampleDate") || undefined,
  });
  // 换题材时地址里的场景以看板当前的为准：刚切完场景、地址还没写回就按 J，不能把场景带回旧的
  const sceneRef = useRef(state.scene);
  sceneRef.current = state.scene;
  const select = useCallback((tag: string, id?: string, date?: string) => {
    setParams(prev => {
      const next = new URLSearchParams(prev);
      next.set("scene", String(sceneRef.current));
      next.set("theme", tag);
      if (id) next.set("themeId", id); else next.delete("themeId");
      if (date && date !== day) next.set("sampleDate", date); else next.delete("sampleDate");
      return next;
    }, { replace: true });
  }, [setParams, day]);

  const { book, expectationOf } = desk;
  const landscape = useMemo(() => landscapeReadout(book?.rows, book?.days.at(-1)), [book]);
  const strength = useMemo(() => strengthRows(book?.rows), [book]);
  const expectation = expectationOf(desk.name, desk.date, desk.identity) ?? null;
  const readouts = useMemo(() => Object.fromEntries(THEME_CHAPTERS.map(c => [c.id, themeChapterReadout(c.id, {
    facts: desk.facts, fresh: desk.fresh, follow: desk.follow,
    members: desk.detail.members, reasons: desk.detail.members.filter(s => desk.detail.reasons.get(s.code)).length, expectation,
  })])) as Record<ThemeChapterId, ThemeReadout>, [desk.detail, desk.facts, desk.fresh, desk.follow, expectation]);
  const ctx: ThemeTileContext = { desk, day, landscape, strength, readouts, managed: managedThemes, select, retry: desk.retryRotation };

  // J / K（或 ⇧↓ / ⇧↑）：按题材强度的顺序切题材；没有强度就按矩阵 / 目录的顺序
  const order = strength.length ? strength.map(r => r.tag) : desk.names;
  const step = (dir: 1 | -1) => {
    if (!order.length) return;
    const at = order.indexOf(desk.marked ?? "");
    const next = order[at < 0 ? 0 : Math.max(0, Math.min(order.length - 1, at + dir))];
    if (next && next !== desk.name) select(next);
  };
  useHotkey(["j", "shift+down"], () => { step(1); }, { description: "下一个题材", group: "题材看板" });
  useHotkey(["k", "shift+up"], () => { step(-1); }, { description: "上一个题材", group: "题材看板" });

  // 放大：记下从哪个格子长出来；收回先播缩回动画再卸载
  const origin = useRef<DOMRect | null>(null);
  const [closing, setClosing] = useState(false);
  const expand = (id: string, rect: DOMRect) => { origin.current = rect; setClosing(false); dispatch({ type: "focus", id }); };
  const collapse = useCallback(() => setClosing(true), []);
  useEffect(() => { if (!state.focus) setClosing(false); }, [state.focus]);
  shell.collapseRef.current = state.focus ? collapse : null;
  const focused = state.focus ? themePanelMeta(state.focus) : undefined;

  const pages = scenePages(THEME_SCENE_DEFS[state.scene]!, mode).length;
  shell.pagesRef.current = pages;

  const detailLoading = desk.ladder.state === "loading";
  const matrixStatus: SceneStatus = desk.matrix.state === "loading" ? "loading" : !desk.matrix.result ? "error" : "ready";
  const statuses: SceneStatus[] = [
    matrixStatus === "ready" && detailLoading ? "loading" : matrixStatus,
    matrixStatus,
    detailLoading ? "loading" : desk.name ? "ready" : "error",
    desk.name ? "ready" : "error",
  ];
  const items: SceneNavItem[] = [
    { status: statuses[0]!, reading: landscape.short || null },
    { status: statuses[1]!, reading: landscape.stats[0]?.text ?? null },
    { status: statuses[2]!, reading: readouts.trend.short || null },
    { status: statuses[3]!, reading: readouts.outlook.short || null },
  ];
  const switcher = (
    <div className="imm-day tb-theme-switch" role="group" aria-label="所选题材">
      <IconButton label="上一个题材" shortcut="K" icon={<ChevronLeft />} onClick={() => step(-1)} />
      <span className="imm-day-label tb-theme-name" aria-live="polite" title={desk.name}>{desk.name || "—"}{desk.status && <small>{shortStatus(desk.status)}</small>}</span>
      <IconButton label="下一个题材" shortcut="J" icon={<ChevronRight />} onClick={() => step(1)} />
    </div>
  );
  return <>
    <ImmersiveTopBar td={td} status={{ settled: true, text: settledText }} scene={state.scene} items={items} cruising={state.cruising}
      cruiseKey={`${state.scene}:${state.page}`} fullscreen={shell.fullscreen} pages={pages} page={state.page} compact={mode === "phone"}
      onPage={() => dispatch({ type: "page", dir: state.page + 1 < pages ? 1 : -1, pages })}
      scenes={THEME_SCENES} label="题材看板" slot={switcher}
      hints={<><span><kbd>J</kbd> <kbd>K</kbd> 题材</span><span><kbd>←</kbd> <kbd>→</kbd> 场景</span><span><kbd>Enter</kbd> 放大</span><span><kbd>{formatCombo("mod+j")}</kbd> 问 AI</span></>}
      onScene={scene => dispatch({ type: "goto", scene })} onCruise={() => dispatch({ type: "toggleCruise" })}
      onFullscreen={shell.toggleFullscreen} onExit={shell.exit} />
    <main className="imm-stage tb-stage" data-tone="neutral" aria-label={`${THEME_SCENES[state.scene]!.title}场景`}>
      {mountedScenes(state.scene, shell.keep, THEME_SCENE_COUNT).map(id => (
        <SceneSlide key={id} offset={sceneOffset(id, state.scene, THEME_SCENE_COUNT)} enterFrom={shell.dir} covered={Boolean(focused)}>
          <SceneGrid scene={THEME_SCENE_DEFS[id]!} mode={mode} page={id === state.scene ? state.page : 0} ctx={ctx} onExpand={expand} />
        </SceneSlide>
      ))}
      {focused && <FocusFrame key={focused.id} id={focused.id} title={focused.title} meta={tileMeta(focused.id, ctx) ?? THEME_SCENES[focused.scene]!.title}
        aside={tileAside(focused.id, ctx)} chart={VIEWS[focused.id]!.chart} origin={origin.current} closing={closing}
        onClose={collapse} onClosed={() => dispatch({ type: "blur" })}>
        {VIEWS[focused.id]!.render(ctx)}
      </FocusFrame>}
    </main>
  </>;
}

export function ThemeImmersive() {
  const day = useImmersiveDay();
  const rootRef = useRef<HTMLDivElement>(null);
  const shell = useSceneShell({ count: THEME_SCENE_COUNT, route: THEME_ROUTE, group: "题材看板", root: rootRef });
  const { state, dispatch, mode, fullscreen, toggleFullscreen, exit, right } = shell;
  // 复盘日先用本机日历估的（useReviewDay），不等页头回来
  const ready = !day.blocked && day.day;
  return (
    <div ref={rootRef} className="imm-root" style={{ right }} data-layout={mode}>
      {ready
        ? <Board shell={shell} day={day.day!}  td={day.td} settledText={`${day.day!.slice(5)} 收盘`} />
        : <>
          <ImmersiveTopBar td={day.td} status={null} scene={state.scene} items={[]} cruising={false} cruiseKey="" fullscreen={fullscreen} pages={1} page={0} compact={mode === "phone"}
            scenes={THEME_SCENES} label="题材看板"
            onScene={scene => dispatch({ type: "goto", scene })} onCruise={() => {}} onFullscreen={toggleFullscreen} onExit={exit} />
          <main className="imm-stage imm-stage-empty">
            {day.blocked
              ? <div className="imm-blocked" role="status">
                  <p className="text-title font-semibold text-1">{day.blocked}，这一天没有可复盘的题材。</p>
                  <p className="mt-2 text-body text-2">按 <kbd>[</kbd> <kbd>]</kbd> 换一个交易日，或
                    <button type="button" className="mx-1 text-1 underline underline-offset-2" onClick={() => day.td.goLatest()}>回到最近的复盘日</button>。</p>
                </div>
              : <div className="w-80"><DataState loading rows={3} source="复盘日" /></div>}
          </main>
        </>}
    </div>
  );
}
