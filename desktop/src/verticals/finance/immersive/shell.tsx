/**
 * 全屏看板的外壳（盘面沉浸式、题材看板共用）：场景状态机、横向滑动、真全屏、自动巡航、快捷键、Esc 分层、退出回原位。
 * 看板自己只管画顶栏和场景里的格子。
 */
import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode, type RefObject } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useStockDrawer } from "@/lib/stockDrawer";
import { useAiDockState } from "../../../core/ai/dockState";
import { isImeComposing, useHotkey } from "../../../core/lib/hotkeys";
import type { SceneId } from "../review/panelRegistry";
import { clearEntry, enterFullscreen, handBackAnchor, leaveFullscreen, readEntry } from "./entry";
import {
  CRUISE_MS, canGoBack, escapeTarget, exitHref, initialImmersive, layoutMode, sceneFromSearch, sceneOffset, sceneReducer,
  sceneDigits, searchWithScene, type BoardRoute, type ImmersiveAction, type ImmersiveState, type LayoutMode,
} from "./sceneState";

export const SLIDE_MS = 220;

/** 排布档位按看板自己的大小算（不是窗口）：AI 侧栏并排打开时看板变窄，该分页就分页 */
export function useBoardMode(root: RefObject<HTMLElement | null>): LayoutMode {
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

export function useFullscreenFlag(): boolean {
  const [on, setOn] = useState(() => typeof document !== "undefined" && Boolean(document.fullscreenElement));
  useEffect(() => {
    const read = () => setOn(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", read);
    return () => document.removeEventListener("fullscreenchange", read);
  }, []);
  return on;
}

/** 一个场景的滑轨位置：当前 0，相邻 ±1（屏外）。新挂载到当前位置的场景先放在来的那一侧，下一帧滑进来。屏外的、被放大面板盖住的不接收焦点 */
export function SceneSlide({ offset, enterFrom, covered, children }: { offset: number; enterFrom: number; covered: boolean; children: ReactNode }) {
  const clamp = (n: number) => Math.max(-1, Math.min(1, n));
  const [pos, setPos] = useState(() => (offset === 0 && enterFrom ? clamp(enterFrom) : clamp(offset)));
  useEffect(() => {
    const frame = requestAnimationFrame(() => setPos(clamp(offset)));
    return () => cancelAnimationFrame(frame);
  }, [offset]);
  return <div className="imm-scene" style={{ transform: `translateX(calc(${pos} * (100% + 20px)))` }} inert={offset !== 0 || covered} aria-hidden={offset !== 0 || undefined}>{children}</div>;
}

export interface SceneShell {
  state: ImmersiveState;
  dispatch: (a: ImmersiveAction) => void;
  mode: LayoutMode;
  fullscreen: boolean;
  toggleFullscreen: () => void;
  exit: () => void;
  /** 场景切换的方向（+1 往后、−1 往前），新挂载的场景从那一侧滑进来 */
  dir: number;
  /** 切换动画期间留着的上一个场景 */
  keep: SceneId | null;
  /** 看板把「收回放大的面板」和「当前场景有几屏」交给外壳的按键处理 */
  collapseRef: { current: (() => void) | null };
  pagesRef: { current: number };
  /** AI 侧栏并排开着时让出的右边距 */
  right: number;
}

/**
 * count = 场景数；route = 进出地址（退出回哪个页面、带哪些参数）；group = 快捷键速查里的分组名。
 * 场景写进地址 ?scene=，可分享、可刷新恢复。
 */
export function useSceneShell({ count, route, group, root }: { count: number; route: BoardRoute; group: string; root: RefObject<HTMLElement | null> }): SceneShell {
  const navigate = useNavigate();
  const { search } = useLocation();
  const [params, setParams] = useSearchParams();
  const mode = useBoardMode(root);
  const fullscreen = useFullscreenFlag();
  const reducer = useRef(sceneReducer(count)).current;
  const urlScene = sceneFromSearch(params, count);
  const [state, rawDispatch] = useReducer(reducer, urlScene, initialImmersive);
  const [dir, setDir] = useState(0);
  const [keep, setKeep] = useState<SceneId | null>(null);
  const collapseRef = useRef<(() => void) | null>(null);
  const pagesRef = useRef(1);
  const stateRef = useRef(state);
  stateRef.current = state;
  const dispatch = useCallback((action: ImmersiveAction) => {
    const before = stateRef.current;
    const after = reducer(before, action);
    if (after.scene !== before.scene) {
      setDir(sceneOffset(after.scene, before.scene, count) >= 0 ? 1 : -1);
      setKeep(before.scene);
    }
    rawDispatch(action);
  }, [reducer, count]);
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

  // 场景 ⇄ 地址：浏览器前进后退也跟
  const synced = useRef(urlScene);
  useEffect(() => {
    if (urlScene === synced.current) return;
    synced.current = urlScene;
    if (urlScene !== stateRef.current.scene) dispatch({ type: "goto", scene: urlScene });
  }, [urlScene, dispatch]);
  useEffect(() => {
    if (count === 1) return;
    if (state.scene === synced.current && params.get("scene") != null) return;
    synced.current = state.scene;
    setParams(prev => searchWithScene(prev, state.scene), { replace: true });
    // 只在场景变了时写地址
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.scene]);

  // 退出：回到原页面原位置（来路没变就后退，滚动位置由外壳恢复；改过带过来的参数就跳到带新参数的页面）
  const leaving = useRef(false);
  const exit = useCallback(() => {
    if (leaving.current) return;
    leaving.current = true;
    const entry = readEntry();
    clearEntry();
    handBackAnchor(entry);
    void leaveFullscreen();
    if (canGoBack(entry, search, route) && window.history.length > 1) navigate(-1);
    else navigate(exitHref(search, route), { replace: true });
  }, [navigate, search, route]);
  // 浏览器自己退出了全屏（长按 Esc、系统手势）：跟着退出。自己点的「退出浏览器全屏」不算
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
  useHotkey(["left", "right"], e => { dispatch({ type: e.key === "ArrowLeft" ? "prev" : "next" }); }, { description: "上一个 / 下一个场景", enabled: count > 1, group });
  useHotkey(sceneDigits(count), e => { dispatch({ type: "goto", scene: Number(e.key) }); }, { enabled: count > 1, description: `直达场景 0–${count - 1}`, group });
  useHotkey(["up", "down"], e => {
    if (pagesRef.current < 2 || stateRef.current.focus) return false;
    dispatch({ type: "page", dir: e.key === "ArrowUp" ? -1 : 1, pages: pagesRef.current });
  }, { description: "场景内翻屏（小屏）", enabled: count > 1, group });
  useHotkey("space", () => { dispatch({ type: "toggleCruise" }); }, { description: "自动巡航 / 暂停", enabled: count > 1, group });
  useHotkey("f", () => toggleFullscreen(), { description: "浏览器全屏", group });
  useHotkey("enter", () => {
    const tile = document.activeElement?.closest<HTMLElement>(".imm-tile");
    if (!tile || document.activeElement !== tile) return false;
    tile.querySelector<HTMLButtonElement>(".imm-tile-expand")?.click();
  }, { description: "放大选中的面板", group });
  useHotkey("escape", () => {
    const target = escapeTarget({ overlayOpen: Boolean(document.querySelector("[data-overlay-open]")), drawerOpen, focus: stateRef.current.focus });
    if (target === "overlay" || target === "drawer") return false;
    if (target === "collapse") { (collapseRef.current ?? (() => dispatch({ type: "blur" })))(); return; }
    exit();
  }, { description: "收起面板 / 退出", group });

  const dockOpen = useAiDockState(s => s.open);
  const dockWidth = useAiDockState(s => s.width);
  const right = dockOpen && window.innerWidth >= 1280 ? dockWidth : 0;
  return { state, dispatch, mode, fullscreen, toggleFullscreen, exit, dir, keep, collapseRef, pagesRef, right };
}
