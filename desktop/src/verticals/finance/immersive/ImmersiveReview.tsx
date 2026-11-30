/**
 * 沉浸式复盘（/shortline/immersive?date=&mode=&scene=）：盘面页的全部面板编排成 7 个场景的全屏看板。
 * ┌ 顶栏 52px：品牌 · 交易日 · 定稿状态 · 场景导航 · 巡航 · 退出
 * └ 场景：一屏看板，不滚整屏；只挂载当前和相邻场景，横向滑动切换
 * 面板放大（Enter / 双击 / 右上角）、自动巡航（空格）、换日联动（[ ]）、个股抽屉、⌘K / ⌘J 照常。
 * 面板清单和排布来自面板注册表（review/panelRegistry.ts），状态逻辑在 sceneState.ts。
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { readRhythm } from "@/components/ReviewSentimentRhythm";
import { DataState } from "@/components/ui/DataState";
import { useStockDrawer } from "@/lib/stockDrawer";
import { useAiDockState } from "../../../core/ai/dockState";
import { isImeComposing, useHotkey } from "../../../core/lib/hotkeys";
import { useMarketReview, type ReviewData } from "../pages/DailyReview";
import { exchangeHeadline } from "@/lib/marketReview";
import { breadthLabelOf } from "../review/conclusion";
import { SCENES, sectionReadout, type SceneId } from "../review/panelRegistry";
import { useFeedReadings } from "../review/feed/useFeedReadings";
import { reviewPanel, type PanelToday } from "../review/panels";
import "../review/review.css";
import "./immersive.css";
import { PanelFocus } from "./PanelFocus";
import { SceneGrid, scenePages } from "./SceneGrid";
import { ImmersiveTopBar, type SceneNavItem, type SceneStatus } from "./TopBar";
import { clearEntry, enterFullscreen, handBackAnchor, leaveFullscreen, readEntry } from "./entry";
import { useMarketTone } from "./overview";
import {
  CRUISE_MS, canGoBack, escapeTarget, exitHref, initialImmersive, layoutMode, mountedScenes, reduceImmersive, sceneFromSearch,
  sceneOffset, searchWithScene, type ImmersiveAction, type ImmersiveState, type LayoutMode,
} from "./sceneState";
import { SCENE_DEFS, allTakeaways, type TileContext } from "./scenes";
import { useImmersiveDay, type ImmersiveDay } from "./useImmersiveData";

const SLIDE_MS = 220;

/** 排布档位按看板自己的大小算（不是窗口）：AI 侧栏并排打开时看板变窄，该分页就分页 */
function useBoardMode(root: React.RefObject<HTMLElement | null>): LayoutMode {
  const [mode, setMode] = useState<LayoutMode>(() => layoutMode(window.innerWidth, window.innerHeight));
  useEffect(() => {
    const el = root.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const read = () => setMode(layoutMode(el.clientWidth, el.clientHeight));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [root]);
  return mode;
}

function useFullscreenFlag(): boolean {
  const [on, setOn] = useState(() => Boolean(document.fullscreenElement));
  useEffect(() => {
    const read = () => setOn(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", read);
    return () => document.removeEventListener("fullscreenchange", read);
  }, []);
  return on;
}

/** 情绪节奏当天的读数（和情绪节奏面板同一份缓存），顶栏「情绪 98」用 */
function useRhythmScore(day: string | null, refreshNonce: number): number | null {
  const [state, setState] = useState<{ day: string; score: number | null } | null>(null);
  useEffect(() => {
    if (!day) return;
    let active = true;
    void readRhythm(day, false).then(r => { if (active) setState({ day, score: r.series.find(p => p.date === day)?.score ?? null }); })
      .catch(() => { if (active) setState({ day, score: null }); });
    return () => { active = false; };
  }, [day, refreshNonce]);
  return state?.day === day ? state.score : null;
}

const panelStatus = (...list: PanelToday["panels"][keyof PanelToday["panels"]][]): SceneStatus =>
  list.some(p => p.state === "loading") ? "loading" : list.some(p => p.state === "done" && !p.result) ? "error" : "ready";

/** 各场景的加载状态：看这个场景主要吃的那几份数据 */
function sceneStatuses(data: ReviewData, today: PanelToday): SceneStatus[] {
  const P = today.panels;
  const page: SceneStatus = !data.ovDone ? "loading" : data.pageErr && !data.page && data.variant !== "historical" ? "error" : "ready";
  const worst = (...s: SceneStatus[]): SceneStatus => (s.includes("loading") ? "loading" : s.includes("error") ? "error" : "ready");
  return [
    worst(page, panelStatus(P.emotion, P.ladder, P.themes, P.facts)),
    page,
    panelStatus(P.emotion, P.cycle, P.facts),
    worst(page, panelStatus(P.ladder, P.firstboard, P.facts)),
    worst(panelStatus(P.themes, P.facts), data.fundsDone ? "ready" : "loading"),
    panelStatus(P.facts),
    worst(page, data.indicatorsDone ? (data.indicatorsError ? "error" : "ready") : "loading"),
  ];
}

interface Shell {
  state: ImmersiveState;
  dispatch: (a: ImmersiveAction) => void;
  mode: LayoutMode;
  fullscreen: boolean;
  onFullscreen: () => void;
  onExit: () => void;
  day: ImmersiveDay;
  /** 场景切换的方向（+1 往后、−1 往前），新挂载的场景从那一侧滑进来 */
  dir: number;
  /** 切换动画期间留着的上一个场景 */
  keep: SceneId | null;
}

function Board({ shell }: { shell: Shell }) {
  const { state, dispatch, mode, day } = shell;
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { data } = useMarketReview({ day: day.date, recentDay: day.recentDay, refreshNonce: day.refreshNonce, mode: day.mode, section: "overview" });
  const leave = useCallback((path: string) => {
    void leaveFullscreen();
    clearEntry();
    const next = new URLSearchParams();
    for (const key of ["date", "mode"]) { const v = params.get(key); if (v) next.set(key, v); }
    const q = next.toString();
    navigate(q ? `${path}?${q}` : path);
  }, [navigate, params]);
  const today: PanelToday = useMemo(() => ({
    day: day.day, panels: day.panels, refreshNonce: day.refreshNonce,
    onThemes: () => leave("/shortline/themes"), onVerify: () => leave("/shortline/verify"),
  }), [day.day, day.panels, day.refreshNonce, leave]);
  const rhythmScore = useRhythmScore(data.day, day.refreshNonce);
  const takeaways = useMemo(() => allTakeaways({ data, today, rhythmScore }), [data, today, rhythmScore]);
  const ctx: TileContext = useMemo(() => ({ data, today, takeaways, rhythmScore }), [data, today, takeaways, rhythmScore]);
  const tone = useMarketTone(data);
  const { readings } = useFeedReadings(data, day.panels);

  const head = exchangeHeadline(data.breadth) ?? data.breadth;
  const statuses = sceneStatuses(data, today);
  const items: SceneNavItem[] = SCENES.map((s, i) => ({
    status: statuses[i]!,
    // 场景读数 = 信息流里同一章导航上的短读数（面板注册表的 sectionReadout，一条规则两处用）
    reading: s.section == null ? head?.label ?? breadthLabelOf(head?.upShare) : sectionReadout(s.section, readings).short || null,
  }));

  // 放大的面板：记下它从哪个格子长出来；收回时先播缩回动画再卸载
  const origin = useRef<DOMRect | null>(null);
  const [closing, setClosing] = useState(false);
  const expand = (id: string, rect: DOMRect) => { origin.current = rect; setClosing(false); dispatch({ type: "focus", id }); };
  const collapse = useCallback(() => setClosing(true), []);
  useEffect(() => { if (!state.focus) setClosing(false); }, [state.focus]);
  const focused = state.focus ? reviewPanel(state.focus) : undefined;
  collapseRef.current = state.focus ? collapse : null;

  const pages = scenePages(SCENE_DEFS[state.scene]!, mode).length;
  pagesRef.current = pages;
  const live = data.page?.context.live;
  const settled = data.variant !== "live" || live === false;
  const fetched = day.panels.emotion.state === "done" ? day.panels.emotion.fetched_at : null;
  const clock = fetched ? new Date(fetched).toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit", timeZone: "Asia/Shanghai" }) : "";
  // 整屏没取到（也不是只能按日取的历史日）：不谎报「定稿」
  const missing = data.ovDone && !data.page && data.variant !== "historical";
  const status = day.headBusy && !data.day ? null
    : !data.ovDone ? { settled: false, text: "加载中" }
    : missing ? { settled: false, text: "这一屏没取全" }
    : { settled: !live && settled, text: `${live ? "盘中" : settled ? "收盘定稿" : "收盘"}${clock ? ` ${clock}` : ""}` };

  return <>
    <ImmersiveTopBar td={day.td} status={status} scene={state.scene} items={items} cruising={state.cruising}
      cruiseKey={`${state.scene}:${state.page}`} fullscreen={shell.fullscreen} pages={pages} page={state.page}
      onScene={scene => dispatch({ type: "goto", scene })} onCruise={() => dispatch({ type: "toggleCruise" })}
      onFullscreen={shell.onFullscreen} onExit={shell.onExit} />
    <main className="imm-stage" data-tone={tone} aria-label={`${SCENES[state.scene]!.title}场景`}>
      {mountedScenes(state.scene, shell.keep).map(id => (
        <SceneSlide key={id} offset={sceneOffset(id, state.scene)} enterFrom={shell.dir} covered={Boolean(focused)}>
          <SceneGrid scene={SCENE_DEFS[id]!} mode={mode} page={id === state.scene ? state.page : 0} ctx={ctx} onExpand={expand} />
        </SceneSlide>
      ))}
      {focused && <PanelFocus key={focused.id} panel={focused} origin={origin.current} ctx={ctx} closing={closing}
        onClose={collapse} onClosed={() => dispatch({ type: "blur" })} />}
    </main>
  </>;
}
/** Board 里的两样东西要给外层的按键处理用（收回放大的面板、当前场景有几屏） */
const collapseRef: { current: (() => void) | null } = { current: null };
const pagesRef = { current: 1 };

/** 一个场景的滑轨位置：当前 0，相邻 ±1（屏外）。新挂载到当前位置的场景先放在来的那一侧，下一帧滑进来。屏外的、被放大面板盖住的不接收焦点 */
function SceneSlide({ offset, enterFrom, covered, children }: { offset: number; enterFrom: number; covered: boolean; children: React.ReactNode }) {
  const clamp = (n: number) => Math.max(-1, Math.min(1, n));
  const [pos, setPos] = useState(() => (offset === 0 && enterFrom ? clamp(enterFrom) : clamp(offset)));
  useEffect(() => {
    const frame = requestAnimationFrame(() => setPos(clamp(offset)));
    return () => cancelAnimationFrame(frame);
  }, [offset]);
  return <div className="imm-scene" style={{ transform: `translateX(calc(${pos} * (100% + 20px)))` }} inert={offset !== 0 || covered} aria-hidden={offset !== 0 || undefined}>{children}</div>;
}

export function ImmersiveReview() {
  const navigate = useNavigate();
  const { search } = useLocation();
  const [params, setParams] = useSearchParams();
  const day = useImmersiveDay();
  const rootRef = useRef<HTMLDivElement>(null);
  const mode = useBoardMode(rootRef);
  const fullscreen = useFullscreenFlag();
  const urlScene = sceneFromSearch(params);
  const [state, rawDispatch] = useReducer(reduceImmersive, urlScene, initialImmersive);
  const [dir, setDir] = useState(0);
  const [keep, setKeep] = useState<SceneId | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const dispatch = useCallback((action: ImmersiveAction) => {
    const before = stateRef.current;
    const after = reduceImmersive(before, action);
    if (after.scene !== before.scene) {
      setDir(sceneOffset(after.scene, before.scene) >= 0 ? 1 : -1);
      setKeep(before.scene);
    }
    rawDispatch(action);
  }, []);
  useEffect(() => {
    if (keep == null) return;
    const timer = window.setTimeout(() => setKeep(null), SLIDE_MS + 60);
    return () => window.clearTimeout(timer);
  }, [keep, state.scene]);

  // 隐藏侧栏和常规顶栏（样式在 immersive.css）；离开时恢复
  useEffect(() => {
    document.documentElement.dataset.immersive = "1";
    return () => { delete document.documentElement.dataset.immersive; };
  }, []);

  // 场景 ⇄ 地址：?scene= 可分享、可刷新恢复；浏览器前进后退也跟
  const synced = useRef(urlScene);
  useEffect(() => {
    if (urlScene === synced.current) return;
    synced.current = urlScene;
    if (urlScene !== stateRef.current.scene) dispatch({ type: "goto", scene: urlScene });
  }, [urlScene, dispatch]);
  useEffect(() => {
    if (state.scene === synced.current && params.get("scene") != null) return;
    synced.current = state.scene;
    setParams(prev => searchWithScene(prev, state.scene), { replace: true });
    // 只在场景变了时写地址
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.scene]);

  // 退出：回到原页面原位置（来路没变就后退，滚动位置由外壳恢复；换过日子就回带新日期的盘面）
  const leaving = useRef(false);
  const exit = useCallback(() => {
    if (leaving.current) return;
    leaving.current = true;
    const entry = readEntry();
    clearEntry();
    handBackAnchor(entry);
    void leaveFullscreen();
    if (canGoBack(entry, search) && window.history.length > 1) navigate(-1);
    else navigate(exitHref(search), { replace: true });
  }, [navigate, search]);
  // 浏览器自己退出了全屏（长按 Esc、系统手势）：跟着退出沉浸式。自己点的「退出浏览器全屏」不算
  const wasFullscreen = useRef(fullscreen);
  const manualFullscreen = useRef(false);
  useEffect(() => {
    if (wasFullscreen.current && !fullscreen && !manualFullscreen.current) exit();
    wasFullscreen.current = fullscreen;
    manualFullscreen.current = false;
  }, [fullscreen, exit]);
  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) { manualFullscreen.current = true; void leaveFullscreen(); }
    else void enterFullscreen();
  }, []);

  // 自动巡航：每个场景停 CRUISE_MS；任意按键 / 点击暂停
  useEffect(() => {
    if (!state.cruising || state.focus) return;
    const timer = window.setTimeout(() => dispatch({ type: "tick", pages: pagesRef.current }), CRUISE_MS);
    return () => window.clearTimeout(timer);
  }, [state.cruising, state.focus, state.scene, state.page, dispatch]);
  useEffect(() => {
    if (!state.cruising) return;
    const pause = (e: Event) => {
      if (e instanceof KeyboardEvent) {
        if (isImeComposing(e)) return;
        if (e.key === " " || ["Shift", "Control", "Alt", "Meta"].includes(e.key)) return;
        // 这一下只用来暂停：不再触发场景切换、键盘精灵、退出（带 ⌘ / Ctrl 的组合键照常，如 ⌘K、⌘J）
        if (!e.metaKey && !e.ctrlKey) { e.preventDefault(); e.stopPropagation(); }
      }
      if (e instanceof MouseEvent && (e.target as HTMLElement | null)?.closest?.(".imm-top-btn")) return;
      dispatch({ type: "pause" });
    };
    document.addEventListener("keydown", pause, true);
    document.addEventListener("pointerdown", pause, true);
    return () => { document.removeEventListener("keydown", pause, true); document.removeEventListener("pointerdown", pause, true); };
  }, [state.cruising, dispatch]);

  // 快捷键（后登记的先拿到：盖住键盘精灵的数字键）
  const drawerOpen = useStockDrawer(s => Boolean(s.current));
  useHotkey(["left", "right"], e => { dispatch({ type: e.key === "ArrowLeft" ? "prev" : "next" }); }, { description: "上一个 / 下一个场景", group: "沉浸式" });
  useHotkey(["0", "1", "2", "3", "4", "5", "6"], e => { dispatch({ type: "goto", scene: Number(e.key) }); }, { description: "直达场景 0–6（输代码用 ⌘K 或敲字母）", group: "沉浸式" });
  useHotkey(["up", "down"], e => {
    if (pagesRef.current < 2 || stateRef.current.focus) return false;
    dispatch({ type: "page", dir: e.key === "ArrowUp" ? -1 : 1, pages: pagesRef.current });
  }, { description: "场景内翻屏（小屏）", group: "沉浸式" });
  useHotkey("space", () => { dispatch({ type: "toggleCruise" }); }, { description: "自动巡航 / 暂停", group: "沉浸式" });
  useHotkey("f", () => toggleFullscreen(), { description: "浏览器全屏", group: "沉浸式" });
  useHotkey("enter", () => {
    const tile = document.activeElement?.closest<HTMLElement>(".imm-tile");
    if (!tile || document.activeElement !== tile) return false;
    tile.querySelector<HTMLButtonElement>(".imm-tile-expand")?.click();
  }, { description: "放大选中的面板", group: "沉浸式" });
  useHotkey("escape", () => {
    const target = escapeTarget({ overlayOpen: Boolean(document.querySelector("[data-overlay-open]")), drawerOpen, focus: stateRef.current.focus });
    if (target === "overlay" || target === "drawer") return false;
    if (target === "collapse") { (collapseRef.current ?? (() => dispatch({ type: "blur" })))(); return; }
    exit();
  }, { description: "收起面板 / 退出沉浸式", group: "沉浸式" });

  // AI 侧栏并排开着时让出右边
  const dockOpen = useAiDockState(s => s.open);
  const dockWidth = useAiDockState(s => s.width);
  const right = dockOpen && window.innerWidth >= 1280 ? dockWidth : 0;
  const shell: Shell = { state, dispatch, mode, fullscreen, onFullscreen: toggleFullscreen, onExit: exit, day, dir, keep };

  return (
    <div ref={rootRef} className="imm-root" style={{ right }} data-layout={mode}>
      {day.blocked || !day.marketReady
        ? <>
          <ImmersiveTopBar td={day.td} status={null} scene={state.scene} items={[]} cruising={false} cruiseKey="" fullscreen={fullscreen} pages={1} page={0}
            onScene={scene => dispatch({ type: "goto", scene })} onCruise={() => {}} onFullscreen={toggleFullscreen} onExit={exit} />
          <main className="imm-stage imm-stage-empty">
            {day.blocked
              ? <div className="imm-blocked" role="status">
                  <p className="text-title font-semibold text-1">{day.blocked}，这一天没有可复盘的盘面。</p>
                  <p className="mt-2 text-body text-2">按 <kbd>[</kbd> <kbd>]</kbd> 换一个交易日，或
                    <button type="button" className="mx-1 text-1 underline underline-offset-2" onClick={() => day.td.goLatest()}>回到最近的复盘日</button>。</p>
                </div>
              : <div className="w-80"><DataState loading rows={3} source="复盘日" /></div>}
          </main>
        </>
        : <Board shell={shell} />}
    </div>
  );
}
