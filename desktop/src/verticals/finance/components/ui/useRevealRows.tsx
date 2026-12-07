import { useEffect, useRef, useState } from "react";

/**
 * 长表格分批画：先画前 step 行，滚到底附近再接着画下一批。
 * 面板里的表格是自己滚动的小框，一次只看得见十几行；几百行一次全画，开看板、切换时光这一张表就要卡上百毫秒。
 * 画过的不收回（轮询刷新不会缩回去）；服务端渲染（测试）里也只画第一批。
 */
export function useRevealRows(total: number, step = 80) {
  const [limit, setLimit] = useState(step);
  const sentinel = useRef<HTMLTableRowElement>(null);
  const more = total > limit;
  useEffect(() => {
    const el = sentinel.current;
    if (!more || !el || typeof IntersectionObserver === "undefined") return;
    // 滚动框 = 表格往上第一个真在滚的框（能滚、内容比框高）；只写了 overflow 却被内容撑开的那层不算。找不到就按视口算
    let root: Element | null = el.parentElement;
    while (root && !(/(auto|scroll)/.test(getComputedStyle(root).overflowY) && root.scrollHeight > root.clientHeight + 1)) root = root.parentElement;
    const io = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) setLimit(l => l + step);
    }, { root, rootMargin: "0px 0px 400px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [more, limit, step]);
  /** 放在 tbody 最后：还有没画的行时占一行，滚到它附近就画下一批 */
  const tail = (colSpan: number) => more
    ? <tr ref={sentinel} data-reveal-more><td colSpan={colSpan} className="wp-empty">还有 {total - limit} 行，往下滚接着显示</td></tr>
    : null;
  return { limit, tail };
}
