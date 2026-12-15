import { useEffect, useRef, useState, type ReactNode } from "react";
import { Skeleton } from "@/components/ui/DataState";
import { enqueueMount } from "@/components/ui/MountInTurn";

/**
 * 滚到附近才挂载（挂载才发请求）：首屏只取首屏要的数，不让二十多个请求同时抢连接。
 * eager = 本机已有这块的数据（内存缓存里的、浏览器记住的）：不等滚到附近，排进 MountInTurn 的队直接挂（一帧挂几块，不卡），
 * 挂上不发请求或只在后台换新的；没有现成数据的才按需挂。
 * 挂上以后不再卸载。没有 IntersectionObserver 的环境（服务端渲染、老浏览器）直接挂。
 */
/** root = 哪个滚动框（默认页面主区 main；题材页右栏自己滚，传它的选择器） */
export function LazyMount({ children, minHeight = 200, margin = 320, root = "main", eager = false }: { children: ReactNode; minHeight?: number; margin?: number; root?: string; eager?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [on, setOn] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (on || !eager) return;
    return enqueueMount(() => setOn(true));
  }, [on, eager]);
  useEffect(() => {
    const el = ref.current;
    if (on || !el) return;
    const io = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setOn(true); io.disconnect(); }
    }, { root: el.closest(root), rootMargin: `${margin}px 0px` });
    io.observe(el);
    return () => io.disconnect();
  }, [on, margin, root]);
  if (on) return <>{children}</>;
  return <div ref={ref} className="feed-lazy" style={{ minHeight }} aria-hidden="true"><Skeleton shape="text" rows={3} /></div>;
}
