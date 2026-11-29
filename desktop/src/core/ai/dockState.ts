/**
 * AI 侧栏开没开、多宽。顶栏按钮、⌘J、命令面板都改这里；开关和宽度记在本机。
 */
import { create } from "zustand";

const KEY = "askill-ai-dock";
export const DOCK_MIN = 320;
export const DOCK_MAX = 560;
export const DOCK_DEFAULT = 400;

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

interface DockStore {
  open: boolean;
  width: number;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  setWidth: (w: number) => void;
}

export const useAiDockState = create<DockStore>((set, get) => ({
  ...(typeof window === "undefined" ? { open: false, width: DOCK_DEFAULT } : read()),
  setOpen: (open) => { set({ open }); save({ open, width: get().width }); },
  toggle: () => get().setOpen(!get().open),
  setWidth: (w) => { const width = clampWidth(w); set({ width }); save({ open: get().open, width }); },
}));

export { clampWidth as clampDockWidth };
