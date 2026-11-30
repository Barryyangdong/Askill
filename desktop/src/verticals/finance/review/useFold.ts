import { useCallback, useState } from "react";

/**
 * 展开 / 折叠状态：存在本次会话里（sessionStorage + 内存兜底），换复盘日、整页重挂都不丢。
 * 只存界面状态，不存数据。
 */
const memory = new Map<string, boolean>();
const PREFIX = "askill-fold:";

type Scope = "session" | "local";
const storeOf = (scope: Scope) => (scope === "local" ? (typeof localStorage === "undefined" ? null : localStorage) : (typeof sessionStorage === "undefined" ? null : sessionStorage));

function read(key: string, initial: boolean, scope: Scope): boolean {
  if (memory.has(key)) return memory.get(key)!;
  try {
    const raw = storeOf(scope)?.getItem(PREFIX + key) ?? null;
    if (raw === "1" || raw === "0") return raw === "1";
  } catch { /* 隐私模式等读不到时用默认值 */ }
  return initial;
}

/** scope = "local"：记在本机（下次打开还在），信息流的面板折叠和「只看变化」用；默认只记本次会话 */
export function useFold(key: string, initial: boolean, scope: Scope = "session"): [boolean, (open: boolean) => void] {
  const [open, setOpenState] = useState(() => read(key, initial, scope));
  const setOpen = useCallback((next: boolean) => {
    memory.set(key, next);
    try { storeOf(scope)?.setItem(PREFIX + key, next ? "1" : "0"); } catch { /* 存不了就只留在内存里 */ }
    setOpenState(next);
  }, [key, scope]);
  return [open, setOpen];
}
