import { useEffect, useRef, useState, type ReactNode } from "react";
import { Skeleton } from "@/components/ui/DataState";

/**
 * 滚到附近才挂载（挂载才发请求）：首屏只取首屏要的数，不让二十多个请求同时抢连接。
 * 挂上以后不再卸载。没有 IntersectionObserver 的环境（服务端渲染、老浏览器）直接挂。
 */
export function LazyMount({ children, minHeight = 200, margin = 320 }: { children: ReactNode; minHeight?: number; margin?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [on, setOn] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const el = ref.current;
    if (on || !el) return;
    const io = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setOn(true); io.disconnect(); }
    }, { root: el.closest("main"), rootMargin: `${margin}px 0px` });
    io.observe(el);
    return () => io.disconnect();
  }, [on, margin]);
  if (on) return <>{children}</>;
  return <div ref={ref} className="feed-lazy" style={{ minHeight }} aria-hidden="true"><Skeleton shape="text" rows={3} /></div>;
}
