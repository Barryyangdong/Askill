/**
 * AI 侧栏开没开、多宽。顶栏按钮、⌘J、命令面板都改这里；开关和宽度记在本机。
 */
import { create } from "zustand";
import { flightOf } from "./flights.ts";

const KEY = "askill-ai-dock";
export const DOCK_MIN = 320;
export const DOCK_MAX = 560;
export const DOCK_DEFAULT = 400;
/** 宽屏并排的门槛（放这里：只想知道停在哪边的地方，不用把整个对话面板带进来） */
export const DOCK_SIDE_QUERY = "(min-width: 1280px)";

const clampWidth = (w: number) => Math.round(Math.min(DOCK_MAX, Math.max(DOCK_MIN, Number.isFinite(w) ? w : DOCK_DEFAULT)));

function read(): { open: boolean; width: number } {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as { open?: unknown; width?: unknown };
    return { open: raw.open === true, width: clampWidth(Number(raw.width ?? DOCK_DEFAULT)) };
  } catch { return { open: false, width: DOCK_DEFAULT }; }
}
function save(v: { open: boolean; width: number }) {
  try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* 不记也能用 */ }
}

/** 侧栏停在哪份对话上（不是当前页面的那份时才有意义）：对话的 key 和它在界面上的名字 */
export interface DockHold { key: string; title: string }

interface DockStore {
  open: boolean;
  /** 现在的开关是从本机记录里读回来的（刷新页面），这次还没人动过 */
  restored: boolean;
  width: number;
  /**
   * 侧栏按页面分对话，但问完一句等回答的时候用户会去别的页面：这时侧栏留在提问的那份对话上，
   * 等回答到了、用户看过了，再换页才跟着页面走（见 AiDock）。只在这次打开页面期间有效，不记到本机。
   */
  hold: DockHold | null;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  setWidth: (w: number) => void;
  setHold: (hold: DockHold | null) => void;
  /** 打开侧栏，并回到当前页面自己的对话（入口写的是「问这一页」时用）。留着的那份还在等回答就不动它 */
  openForPage: () => void;
}

export const useAiDockState = create<DockStore>((set, get) => ({
  ...(typeof window === "undefined" ? { open: false, width: DOCK_DEFAULT } : read()),
  restored: true,
  hold: null,
  setHold: (hold) => set({ hold }),
  openForPage: () => {
    const held = get().hold;
    set({ open: true, restored: false, ...(held && !flightOf(held.key) ? { hold: null } : {}) });
    save({ open: true, width: get().width });
  },
  setOpen: (open) => { set({ open, restored: false }); save({ open, width: get().width }); },
  toggle: () => get().setOpen(!get().open),
  setWidth: (w) => { const width = clampWidth(w); set({ width }); save({ open: get().open, width }); },
}));

export { clampWidth as clampDockWidth };
