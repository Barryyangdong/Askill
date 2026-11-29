import { useCallback, useState } from "react";

/**
 * 展开 / 折叠状态：存在本次会话里（sessionStorage + 内存兜底），换复盘日、整页重挂都不丢。
 * 只存界面状态，不存数据。
 */
const memory = new Map<string, boolean>();
const PREFIX = "askill-fold:";

function read(key: string, initial: boolean): boolean {
  if (memory.has(key)) return memory.get(key)!;
  try {
    const raw = typeof sessionStorage === "undefined" ? null : sessionStorage.getItem(PREFIX + key);
    if (raw === "1" || raw === "0") return raw === "1";
  } catch { /* 隐私模式等读不到时用默认值 */ }
  return initial;
}

export function useFold(key: string, initial: boolean): [boolean, (open: boolean) => void] {
  const [open, setOpenState] = useState(() => read(key, initial));
  const setOpen = useCallback((next: boolean) => {
    memory.set(key, next);
    try { sessionStorage.setItem(PREFIX + key, next ? "1" : "0"); } catch { /* 存不了就只留在内存里 */ }
    setOpenState(next);
  }, [key]);
  return [open, setOpen];
}
