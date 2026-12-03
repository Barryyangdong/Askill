/**
 * 一页里有几份视图各自取数时,页头「刷新」的转圈要等它们都回来:
 * 每份视图拿到自己的 onBusy,任何一份还在取就算忙。
 */
import { useMemo, useRef } from "react";

export function useBusyAll<K extends string>(keys: readonly K[], onBusy?: (busy: boolean) => void): Record<K, (busy: boolean) => void> {
  const flags = useRef<Partial<Record<K, boolean>>>({});
  const parent = useRef(onBusy);
  parent.current = onBusy;
  // keys 是组件里写死的常量数组,按内容算一次就够
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => Object.fromEntries(keys.map((k) => [k, (busy: boolean) => {
    flags.current[k] = busy;
    parent.current?.(Object.values(flags.current).some(Boolean));
  }])) as Record<K, (busy: boolean) => void>, [keys.join("|")]);
}
