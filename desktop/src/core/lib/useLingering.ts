/**
 * 关掉以后再留一小会儿（给淡出用）：`current` 变成空的那一次渲染接着给出原来那个值，过了 `ms` 才真的没有。
 * 状态在渲染期间就调好，不等 effect：等 effect 的话中间会先画一次「没有」——整块内容拆掉，下一拍又原样装回来
 * （里面的图重新建、数据重新取），只为了播那一小段淡出。
 */
import { useEffect, useState } from "react";

export function useLingering<T>(current: T | null, ms: number): T | null {
  const [seen, setSeen] = useState(current);
  const [left, setLeft] = useState<T | null>(null);
  // 渲染期间按上一次的值调整（React 会丢掉这一次、马上按新状态重画，不会提交中间那一拍）
  if (seen !== current) { setSeen(current); setLeft(current ? null : seen); }
  useEffect(() => {
    if (!left) return;
    const t = window.setTimeout(() => setLeft(null), ms);
    return () => window.clearTimeout(t);
  }, [left, ms]);
  return current ?? left;
}
