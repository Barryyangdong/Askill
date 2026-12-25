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

/**
 * 一块看板的来回地址：board = 看板路由，page = 退出回到的页面，keys = 进出时带过去、带回来的地址参数
 * （在看板里改过其中任何一个，退出就不再「后退」，而是跳到带新参数的页面）。
 */
export interface BoardRoute { board: string; page: string; keys: readonly string[] }
export const REVIEW_ROUTE: BoardRoute = { board: IMMERSIVE_PATH, page: REVIEW_PATH, keys: ["date", "mode"] };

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

/** 看板里直达场景的数字键：0 … 场景数 − 1（盘面 0–6，题材看板 0–3；其余数字仍交给键盘精灵） */
export const sceneDigits = (count: number = SCENE_COUNT): string[] => Array.from({ length: count }, (_, i) => String(i));

/** 场景总数不写 = 盘面的 7 个场景；别的看板（题材）传自己的场景数 */
export function toScene(value: unknown, count: number = SCENE_COUNT): SceneId | null {
  const n = typeof value === "string" && /^\d$/.test(value) ? Number(value) : typeof value === "number" ? value : NaN;
  return Number.isInteger(n) && n >= 0 && n < count ? (n as SceneId) : null;
}

const wrapIn = (count: number) => (n: number): SceneId => (((n % count) + count) % count) as SceneId;

export function reduceImmersive(state: ImmersiveState, action: ImmersiveAction): ImmersiveState {
  return reduceScenes(state, action, SCENE_COUNT);
}
/** 同一套状态机，场景数可变（reduceImmersive = 盘面 7 个场景） */
export function sceneReducer(count: number) {
  return (state: ImmersiveState, action: ImmersiveAction): ImmersiveState => reduceScenes(state, action, count);
}

function reduceScenes(state: ImmersiveState, action: ImmersiveAction, count: number): ImmersiveState {
  const wrap = wrapIn(count);
  switch (action.type) {
    case "goto": {
      const scene = toScene(action.scene, count);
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
export function sceneOffset(scene: number, current: number, count: number = SCENE_COUNT): number {
  const half = Math.floor(count / 2);
  return ((scene - current + count + half) % count) - half;
}
/** 只挂载当前场景和相邻场景；切换动画期间上一个场景再留一会儿（keep） */
export function mountedScenes(current: number, keep: number | null = null, count: number = SCENE_COUNT): SceneId[] {
  const w = wrapIn(count);
  const set = new Set<number>([w(current - 1), current, w(current + 1)]);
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
export function sceneFromSearch(search: string | URLSearchParams, count: number = SCENE_COUNT): SceneId {
  const params = typeof search === "string" ? new URLSearchParams(search) : search;
  return toScene(params.get("scene"), count) ?? 0;
}
/** 把场景写进地址（只动 scene，不动 date / mode 和别的参数） */
export function searchWithScene(search: string | URLSearchParams, scene: SceneId): URLSearchParams {
  const next = new URLSearchParams(typeof search === "string" ? search : search.toString());
  next.set("scene", String(scene));
  return next;
}
/** 从盘面进沉浸式的地址：带上当前的 date / mode，从总览开始 */
export function immersiveHref(search: string | URLSearchParams, scene: SceneId = 0, route: BoardRoute = REVIEW_ROUTE): string {
  const from = new URLSearchParams(typeof search === "string" ? search : search.toString());
  const next = new URLSearchParams();
  for (const key of route.keys) { const v = from.get(key); if (v) next.set(key, v); }
  next.set("scene", String(scene));
  return `${route.board}?${next}`;
}
/** 退出沉浸式回盘面的地址：带回 date / mode（在沉浸式里换过日子就回到新的那天），丢掉 scene */
export function exitHref(search: string | URLSearchParams, route: BoardRoute = REVIEW_ROUTE): string {
  const from = new URLSearchParams(typeof search === "string" ? search : search.toString());
  const next = new URLSearchParams();
  for (const key of route.keys) { const v = from.get(key); if (v) next.set(key, v); }
  const q = next.toString();
  return q ? `${route.page}?${q}` : route.page;
}
/**
 * 退出时能不能直接「后退」回原页面（保留原来的滚动位置）：
 * 进来时记下了来路，且日期 / 时态没在沉浸式里改过；否则跳到带新日期的盘面。
 */
export function canGoBack(entry: { from: string } | null, search: string | URLSearchParams, route: BoardRoute = REVIEW_ROUTE): boolean {
  if (!entry) return false;
  const [path, q = ""] = entry.from.split("?");
  if (path !== route.page) return false;
  const a = new URLSearchParams(q), b = new URLSearchParams(typeof search === "string" ? search : search.toString());
  return route.keys.every(key => (a.get(key) ?? "") === (b.get(key) ?? ""));
}

/**
 * 排布档位：按 1920×1080 设计，1440×900 同一套栅格（grid）；再小就每个场景分两屏（paged）。
 * short = 够宽但矮（1280×720、1280×800 这类）：大多数场景照栅格排；上面有两条以上通栏、下面还要分两行的场景，
 * 每格只剩一百多像素高，图和表都被截掉，这种场景改成分两屏（见 SceneGrid.tsx 的 sceneMode）。
 * phone = 手机：不分屏（没有方向键可翻），一个场景的格子排成一列往下滚。
 */
export type LayoutMode = "grid" | "short" | "paged" | "phone";
export const SHORT_BELOW = 900;
export const PHONE_BELOW = 760;
export function layoutMode(width: number, height: number): LayoutMode {
  if (width < PHONE_BELOW) return "phone";
  return width >= 1280 && height >= 720 ? (height < SHORT_BELOW ? "short" : "grid") : "paged";
}
/**
 * 这个场景实际怎么排。矮屏（short）上：行模板里按内容高的行（auto）有两条以上、等分的行也有两条以上时，
 * 等分行里的格子只剩一百多像素高（图表、表格被截掉），改成分两屏；其余场景照栅格排。
 */
export function sceneMode(scene: { rows: string }, mode: LayoutMode): Exclude<LayoutMode, "short"> {
  if (mode !== "short") return mode;
  const tracks = scene.rows.match(/minmax\([^)]*\)|\S+/g) ?? [];
  const auto = tracks.filter(t => t === "auto").length;
  return auto >= 2 && tracks.length - auto >= 2 ? "paged" : "grid";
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


/** 结论区光晕的颜色：强 = 涨色，弱 = 跌色，震荡 = 中性（按上涨占比，和结论行的涨跌面标签同一套分界） */
export type MarketTone = "strong" | "weak" | "neutral";
export function marketTone(upShare: number | null | undefined, label?: string | null): MarketTone {
  if (typeof upShare === "number" && Number.isFinite(upShare)) return upShare >= 0.55 ? "strong" : upShare < 0.45 ? "weak" : "neutral";
  if (label === "普涨" || label === "偏强") return "strong";
  if (label === "冰点" || label === "偏弱") return "weak";
  return "neutral";
}
