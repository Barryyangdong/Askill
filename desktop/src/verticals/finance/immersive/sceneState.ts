/**
 * 沉浸式复盘的状态逻辑（纯函数，有单测）：场景导航、分页、面板放大、自动巡航、Esc 分层、地址同步。
 * 组件只负责把按键 / 点击翻译成动作，和把状态画出来。
 */
import { SCENE_COUNT, type SceneId } from "../review/panelRegistry.ts";

/** 巡航：每个场景停多久 */
export const CRUISE_MS = 20_000;
export const IMMERSIVE_PATH = "/shortline/immersive";
/** 退出后回到的页面（盘面） */
export const REVIEW_PATH = "/shortline";

export interface ImmersiveState {
  scene: SceneId;
  /** 小屏分页：场景内第几屏（0 / 1）；大屏恒为 0 */
  page: number;
  /** 放大到全屏的面板 id */
  focus: string | null;
  cruising: boolean;
}

export type ImmersiveAction =
  | { type: "goto"; scene: number }
  | { type: "next" } | { type: "prev" }
  /** 场景内翻屏（小屏分页）；pages = 这个场景一共几屏 */
  | { type: "page"; dir: 1 | -1; pages: number }
  | { type: "focus"; id: string } | { type: "blur" }
  | { type: "toggleCruise" }
  /** 任意按键 / 点击：暂停巡航 */
  | { type: "pause" }
  /** 巡航到点：翻到下一屏（小屏先翻完本场景的屏，再进下一个场景） */
  | { type: "tick"; pages: number };

export const initialImmersive = (scene: SceneId = 0): ImmersiveState => ({ scene, page: 0, focus: null, cruising: false });

export function toScene(value: unknown): SceneId | null {
  const n = typeof value === "string" && /^\d$/.test(value) ? Number(value) : typeof value === "number" ? value : NaN;
  return Number.isInteger(n) && n >= 0 && n < SCENE_COUNT ? (n as SceneId) : null;
}

const wrap = (n: number): SceneId => (((n % SCENE_COUNT) + SCENE_COUNT) % SCENE_COUNT) as SceneId;

export function reduceImmersive(state: ImmersiveState, action: ImmersiveAction): ImmersiveState {
  switch (action.type) {
    case "goto": {
      const scene = toScene(action.scene);
      if (scene == null) return state;
      // 手动切场景：收起放大的面板，巡航停下
      return { scene, page: 0, focus: null, cruising: false };
    }
    case "next": return { scene: wrap(state.scene + 1), page: 0, focus: null, cruising: false };
    case "prev": return { scene: wrap(state.scene - 1), page: 0, focus: null, cruising: false };
    case "page": {
      const page = Math.min(Math.max(state.page + action.dir, 0), Math.max(action.pages - 1, 0));
      return page === state.page ? state : { ...state, page, cruising: false };
    }
    case "focus": return { ...state, focus: action.id, cruising: false };
    case "blur": return state.focus ? { ...state, focus: null } : state;
    case "toggleCruise": return state.cruising ? { ...state, cruising: false } : { ...state, cruising: true, focus: null };
    case "pause": return state.cruising ? { ...state, cruising: false } : state;
    case "tick": {
      if (!state.cruising || state.focus) return state;
      if (state.page + 1 < action.pages) return { ...state, page: state.page + 1 };
      return { ...state, scene: wrap(state.scene + 1), page: 0 };
    }
  }
}

/** 相对当前场景的位置（−3…3，环形最短路）：0 当前，±1 相邻，其余不挂载 */
export function sceneOffset(scene: number, current: number): number {
  const half = Math.floor(SCENE_COUNT / 2);
  return ((scene - current + SCENE_COUNT + half) % SCENE_COUNT) - half;
}
/** 只挂载当前场景和相邻场景；切换动画期间上一个场景再留一会儿（keep） */
export function mountedScenes(current: number, keep: number | null = null): SceneId[] {
  const set = new Set<number>([wrap(current - 1), current, wrap(current + 1)]);
  if (keep != null) set.add(keep);
  return [...set].sort((a, b) => a - b) as SceneId[];
}

/** Esc 按层收：先让开着的浮层（命令面板 / 速查）自己关，再关个股抽屉，再收起放大的面板，最后才退出沉浸式 */
export function escapeTarget(s: { overlayOpen: boolean; drawerOpen: boolean; focus: string | null }): "overlay" | "drawer" | "collapse" | "exit" {
  if (s.overlayOpen) return "overlay";
  if (s.drawerOpen) return "drawer";
  if (s.focus) return "collapse";
  return "exit";
}

/** 地址里的 ?scene=：缺失或不合法都回到总览 */
export function sceneFromSearch(search: string | URLSearchParams): SceneId {
  const params = typeof search === "string" ? new URLSearchParams(search) : search;
  return toScene(params.get("scene")) ?? 0;
}
/** 把场景写进地址（只动 scene，不动 date / mode 和别的参数） */
export function searchWithScene(search: string | URLSearchParams, scene: SceneId): URLSearchParams {
  const next = new URLSearchParams(typeof search === "string" ? search : search.toString());
  next.set("scene", String(scene));
  return next;
}
/** 从盘面进沉浸式的地址：带上当前的 date / mode，从总览开始 */
export function immersiveHref(search: string | URLSearchParams, scene: SceneId = 0): string {
  const from = new URLSearchParams(typeof search === "string" ? search : search.toString());
  const next = new URLSearchParams();
  for (const key of ["date", "mode"]) { const v = from.get(key); if (v) next.set(key, v); }
  next.set("scene", String(scene));
  return `${IMMERSIVE_PATH}?${next}`;
}
/** 退出沉浸式回盘面的地址：带回 date / mode（在沉浸式里换过日子就回到新的那天），丢掉 scene */
export function exitHref(search: string | URLSearchParams): string {
  const from = new URLSearchParams(typeof search === "string" ? search : search.toString());
  const next = new URLSearchParams();
  for (const key of ["date", "mode"]) { const v = from.get(key); if (v) next.set(key, v); }
  const q = next.toString();
  return q ? `${REVIEW_PATH}?${q}` : REVIEW_PATH;
}
/**
 * 退出时能不能直接「后退」回原页面（保留原来的滚动位置）：
 * 进来时记下了来路，且日期 / 时态没在沉浸式里改过；否则跳到带新日期的盘面。
 */
export function canGoBack(entry: { from: string } | null, search: string | URLSearchParams): boolean {
  if (!entry) return false;
  const [path, q = ""] = entry.from.split("?");
  if (path !== REVIEW_PATH) return false;
  const a = new URLSearchParams(q), b = new URLSearchParams(typeof search === "string" ? search : search.toString());
  return (a.get("date") ?? "") === (b.get("date") ?? "") && (a.get("mode") ?? "") === (b.get("mode") ?? "");
}

/** 排布档位：按 1920×1080 设计，1440×900 同一套栅格；再小就每个场景分两屏 */
export type LayoutMode = "grid" | "paged";
export function layoutMode(width: number, height: number): LayoutMode {
  return width >= 1280 && height >= 720 ? "grid" : "paged";
}
/** 小屏分页：按优先级排（核心在前），前一半第一屏、后一半第二屏；不丢任何一格 */
export function pageTiles<T extends { priority: number }>(tiles: T[], pages = 2): T[][] {
  const sorted = tiles.map((t, i) => ({ t, i })).sort((a, b) => a.t.priority - b.t.priority || a.i - b.i).map(x => x.t);
  if (sorted.length <= 2) return [sorted];
  const size = Math.ceil(sorted.length / pages);
  const out: T[][] = [];
  for (let i = 0; i < sorted.length; i += size) out.push(sorted.slice(i, i + size));
  return out;
}

/** 顶栏每个场景的关键读数：按 keyPanels 的顺序取第一个有数的 */
export function sceneReading(keyPanels: string[], takeaways: Record<string, string | null | undefined>): string | null {
  for (const id of keyPanels) { const t = takeaways[id]; if (t) return t; }
  return null;
}

/** 结论区光晕的颜色：强 = 涨色，弱 = 跌色，震荡 = 中性（按上涨占比，和结论行的涨跌面标签同一套分界） */
export type MarketTone = "strong" | "weak" | "neutral";
export function marketTone(upShare: number | null | undefined, label?: string | null): MarketTone {
  if (typeof upShare === "number" && Number.isFinite(upShare)) return upShare >= 0.55 ? "strong" : upShare < 0.45 ? "weak" : "neutral";
  if (label === "普涨" || label === "偏强") return "strong";
  if (label === "冰点" || label === "偏弱") return "weak";
  return "neutral";
}
