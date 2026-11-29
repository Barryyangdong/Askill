/** 外壳级浮层的开关：命令面板（带入的第一个字符）、快捷键速查。全站一份。 */
import { create } from "zustand";

interface ShellStore {
  palette: { open: boolean; query: string; seq: number };
  help: boolean;
  openPalette: (query?: string) => void;
  closePalette: () => void;
  setHelp: (open: boolean) => void;
}

export const useShell = create<ShellStore>((set, get) => ({
  palette: { open: false, query: "", seq: 0 },
  help: false,
  openPalette: (query = "") => set({ palette: { open: true, query, seq: get().palette.seq + 1 }, help: false }),
  closePalette: () => set({ palette: { ...get().palette, open: false } }),
  setHelp: (help) => set({ help }),
}));
