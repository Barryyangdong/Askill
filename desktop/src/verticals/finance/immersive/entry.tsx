/**
 * 进出沉浸式复盘：信息流吸顶条右侧的入口按钮「沉浸式 F」和快捷键 F（输入框里不触发，见 core/lib/hotkeys）；
 * 进来时记下来路（退出时回到原页面原位置），顺手请求浏览器真全屏（要在点击 / 按键这一下里请求）。
 */
import { useCallback, useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Maximize2 } from "lucide-react";
import { formatCombo, isImeComposing, useHotkey } from "../../../core/lib/hotkeys";
import { REVIEW_ROUTE, immersiveHref, type BoardRoute } from "./sceneState";

const ENTRY_KEY = "askill-immersive-entry";
type KeyboardLock = { lock?: (keys: string[]) => Promise<void>; unlock?: () => void };

const RESTORE_KEY = "askill-immersive-restore";
const MAIN_ID = "workspace-main";

/** 进来时页面停在哪：滚动位置，加上当时所在的章节和它离顶部多远（内容异步加载、高度会变，按章节对位比按像素准） */
export interface ScrollAnchor { scrollTop: number; id: string | null; offset: number }
export interface ImmersiveEntryRecord { from: string; anchor?: ScrollAnchor }

function readAnchor(): ScrollAnchor | undefined {
  const main = document.getElementById(MAIN_ID);
  if (!main) return undefined;
  const top = main.getBoundingClientRect().top;
  let id: string | null = null, offset = 0;
  for (const el of main.querySelectorAll<HTMLElement>("section[id^='review-']")) {
    const at = el.getBoundingClientRect().top - top;
    if (at <= 96 || id == null) { id = el.id; offset = at; }
  }
  return { scrollTop: main.scrollTop, id: main.scrollTop > 0 ? id : null, offset };
}

export function rememberEntry(from: string): void {
  try { sessionStorage.setItem(ENTRY_KEY, JSON.stringify({ from, anchor: readAnchor() })); } catch { /* 存不了就退出时跳回盘面 */ }
}
/** 退出时把进来时的位置交给盘面页去恢复 */
export function handBackAnchor(entry: ImmersiveEntryRecord | null): void {
  try {
    if (entry?.anchor) sessionStorage.setItem(RESTORE_KEY, JSON.stringify(entry.anchor));
    else sessionStorage.removeItem(RESTORE_KEY);
  } catch { /* 无妨 */ }
}

/**
 * 从沉浸式回到盘面：回到进去之前的位置。各块是陆续加载的，页面高度会变，
 * 所以在头几秒里每次内容变高都重新对位（对到当时所在的章节），用户一动滚轮 / 键盘 / 触屏就停。
 */
let pendingRestore: { anchor: ScrollAnchor; until: number } | null = null;
const RESTORE_WINDOW_MS = 5000;
/** 取出要恢复的位置：从会话存储里拿一次，之后留在内存里（开发模式下 effect 会跑两遍，第二遍也要拿得到），过了时限作废 */
function takeRestore(): ScrollAnchor | null {
  try {
    const raw = JSON.parse(sessionStorage.getItem(RESTORE_KEY) ?? "null") as ScrollAnchor | null;
    sessionStorage.removeItem(RESTORE_KEY);
    if (raw && typeof raw.scrollTop === "number") pendingRestore = { anchor: raw, until: Date.now() + RESTORE_WINDOW_MS };
  } catch { /* 读不了就不恢复 */ }
  if (pendingRestore && Date.now() > pendingRestore.until) pendingRestore = null;
  return pendingRestore?.anchor ?? null;
}

export function useRestoreAfterImmersive(): void {
  useEffect(() => {
    const saved = takeRestore();
    const main = document.getElementById(MAIN_ID);
    if (!saved || !main || saved.scrollTop <= 0) return;
    const apply = () => {
      const el = saved.id ? document.getElementById(saved.id) : null;
      if (el) main.scrollTop += el.getBoundingClientRect().top - main.getBoundingClientRect().top - saved.offset;
      else main.scrollTop = saved.scrollTop;
    };
    const events = ["wheel", "touchstart", "pointerdown", "keydown"];
    const stop = () => {
      observer?.disconnect();
      window.clearTimeout(timer);
      for (const type of events) main.removeEventListener(type, finish);
    };
    // 用户自己动了，或者时限到了：这次恢复结束
    const finish = (e?: Event) => {
      if (e instanceof KeyboardEvent && isImeComposing(e)) return;
      pendingRestore = null; stop();
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(apply);
    if (main.firstElementChild) observer?.observe(main.firstElementChild);
    const timer = window.setTimeout(() => finish(), Math.max(0, (pendingRestore?.until ?? 0) - Date.now()));
    for (const type of events) main.addEventListener(type, finish, { passive: true });
    apply();
    return stop;
  }, []);
}

export function readEntry(): ImmersiveEntryRecord | null {
  try {
    const raw = JSON.parse(sessionStorage.getItem(ENTRY_KEY) ?? "null") as ImmersiveEntryRecord | null;
    return raw && typeof raw.from === "string" ? raw : null;
  } catch { return null; }
}
export function clearEntry(): void {
  try { sessionStorage.removeItem(ENTRY_KEY); } catch { /* 无妨 */ }
}

/** 进真全屏；全屏时把 Esc 留给页面（按层收起），长按 Esc 仍由浏览器退出全屏。不支持就算了，页面本身已铺满窗口 */
export async function enterFullscreen(): Promise<boolean> {
  const el = document.documentElement;
  if (document.fullscreenElement || !el.requestFullscreen) return Boolean(document.fullscreenElement);
  try {
    await el.requestFullscreen({ navigationUI: "hide" });
    void (navigator as Navigator & { keyboard?: KeyboardLock }).keyboard?.lock?.(["Escape"])?.catch(() => {});
    return true;
  } catch { return false; }
}
export async function leaveFullscreen(): Promise<void> {
  (navigator as Navigator & { keyboard?: KeyboardLock }).keyboard?.unlock?.();
  if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
}

export function useEnterImmersive(route: BoardRoute = REVIEW_ROUTE) {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  return useCallback(() => {
    rememberEntry(pathname + search);
    void enterFullscreen();
    navigate(immersiveHref(search, 0, route));
  }, [navigate, pathname, search, route]);
}

/**
 * 信息流吸顶条上的入口（经 ReviewBoard 的 actions 传进去）：克制的次级按钮 + 快捷键 Shift+F。
 * 不用裸 F：F 是拼音首字母（fd、fl…），裸 F 留给键盘精灵唤起搜索。
 */
export function ImmersiveEntry({ route = REVIEW_ROUTE, group = "盘面", description = "沉浸式复盘", title = "全屏看板：7 个场景，←/→ 切换，空格自动巡航" }: {
  route?: BoardRoute; group?: string; description?: string; title?: string;
} = {}) {
  const enter = useEnterImmersive(route);
  useRestoreAfterImmersive();
  useHotkey("shift+f", () => enter(), { description, group });
  return (
    <button type="button" onClick={enter} aria-keyshortcuts="Shift+F" title={`${title}（${formatCombo("shift+f")}）`}
      className="feed-action">
      <Maximize2 size={13} strokeWidth={1.75} aria-hidden="true" /><span className="feed-action-label">沉浸式</span>
      <kbd>{formatCombo("shift+f")}</kbd>
    </button>
  );
}
