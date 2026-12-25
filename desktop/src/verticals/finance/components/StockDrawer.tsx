/**
 * 个股抽屉的外壳：右侧滑出，宽 480，非模态（不加遮罩，列表照常能点、能 J/K）。手机上是底部弹出的卡片。
 * 正文按需加载（StockDrawerBody.tsx），图表库跟着正文走，不进首屏；
 * 外壳挂上后趁空闲先把正文的代码取好，点股票时已经在手。万一还没到，抽屉先出来：名称、代码、关闭、页脚都能用，正文到了原地换上。
 * 状态在 lib/stockDrawer.ts；`StockLink`、命令面板、表格 Enter 都从那里打开。
 * 关：右上角叉号、Esc、点抽屉外面任何地方（点的是另一只股票就换成那只，不关；点在弹窗、AI 侧栏里不关；拖动选字不关）、切到别的页面。
 * 关的时候淡出一下（CLOSE_MS），不是一下子没了。
 */
import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Plus, X } from "lucide-react";

import { cn } from "@/lib/utils";
import { stockPageHref, useStockDrawer, type StockMeta } from "@/lib/stockDrawer";
import { queryClient } from "@/lib/query/client";
import { whenIdle } from "@/lib/query/idle";
import { STOCK_TARGET, useStockHoverWarm } from "@/lib/stockCharts";
import { useDrawerFrame } from "@/lib/drawerFrame";
import { StockDrawerFooter } from "./StockDrawerFooter";
import { IconButton } from "./ui/IconButton";
import { isImeComposing } from "../../../core/lib/hotkeys";
import { preloadable } from "../../../core/lib/preloadable";
import { useLingering } from "../../../core/lib/useLingering";

const Body = preloadable(() => import("./StockDrawerBody").then((m) => m.StockDrawerBody));
const preloadBody = () => { void Body.preload(); };

/** 关的时候淡出多久（和 index.css 的 drawer-out 一致） */
export const CLOSE_MS = 140;

/** 点在这些东西上不算「点了抽屉外面」：会打开另一只股票的（由它换只）、弹窗和浮层、AI 侧栏 */
export const KEEP_OPEN = `${STOCK_TARGET},[data-stock-keep],#ai-dock,[data-overlay-open],[role="dialog"],[role="menu"],[role="listbox"],[data-radix-popper-content-wrapper]`;
/** 按下到松开挪了这么多像素就是在拖（选字、拖面板），不关 */
const DRAG_PX = 6;

/**
 * 这一下点击该不该关抽屉：点在抽屉里、点在 KEEP_OPEN 上、拖动了、这一下点击里又打开了一只（seq 变了），都不关。
 * 纯函数，测试直接调。
 */
export function shouldCloseOnClick(o: { insideDrawer: boolean; keep: boolean; moved: number; seqAtDown: number; seqNow: number }): boolean {
  return !o.insideDrawer && !o.keep && o.moved <= DRAG_PX && o.seqAtDown === o.seqNow;
}

export function StockDrawer() {
  const current = useStockDrawer((s) => s.current);
  const close = useStockDrawer((s) => s.close);
  const location = useLocation();
  useStockHoverWarm(queryClient, preloadBody);
  // 页面画完、浏览器闲下来就先取正文的代码
  useEffect(() => whenIdle(preloadBody), []);
  const frame = useDrawerFrame();
  const ref = useRef<HTMLElement>(null);

  // Esc 关；但别抢走输入框、浮层自己的 Esc
  useEffect(() => {
    if (!current) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || isImeComposing(e)) return;
      if (document.querySelector("[data-overlay-open]")) return;
      e.preventDefault();
      close();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [current, close]);

  // 点抽屉外面关：按下时记下位置和「打开了几次」，这一下点击的处理都跑完以后再看 —— 点的是另一只股票，它已经换只了，就不关
  useEffect(() => {
    if (!current) return;
    let down: { x: number; y: number; seq: number; keep: boolean; inside: boolean } | null = null;
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) { down = null; return; }
      const t = e.target instanceof Element ? e.target : null;
      down = { x: e.clientX, y: e.clientY, seq: useStockDrawer.getState().seq,
        inside: Boolean(t && ref.current?.contains(t)), keep: Boolean(t?.closest(KEEP_OPEN)) || !t?.isConnected };
    };
    const onClick = (e: MouseEvent) => {
      const d = down;
      down = null;
      if (!d) return;
      const moved = Math.hypot(e.clientX - d.x, e.clientY - d.y);
      // 等这一下点击里别的处理（打开另一只、换页）跑完
      window.setTimeout(() => {
        const s = useStockDrawer.getState();
        if (s.current && shouldCloseOnClick({ insideDrawer: d.inside, keep: d.keep, moved, seqAtDown: d.seq, seqNow: s.seq })) s.close();
      }, 0);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("click", onClick, true);
    return () => { document.removeEventListener("pointerdown", onDown, true); document.removeEventListener("click", onClick, true); };
  }, [Boolean(current)]);

  // 切到别的页面就关（同一页里换分页、换参数不关）
  const path = useRef(location.pathname);
  useEffect(() => {
    if (path.current === location.pathname) return;
    path.current = location.pathname;
    if (useStockDrawer.getState().current) close();
  }, [location.pathname, close]);

  // 关的时候留一小会儿做淡出：接着画原来那个抽屉，不先拆掉再装回来
  const shown = useLingering(current, CLOSE_MS);
  if (!shown) return null;
  return (
    <aside ref={ref} aria-label={`${shown.meta.name || shown.symbol} 个股抽屉`} data-stock-drawer aria-hidden={current ? undefined : true}
      style={frame.style}
      className={cn(
        "stock-drawer floating fixed z-30 flex flex-col overflow-hidden",
        !current && "stock-drawer-out pointer-events-none",
        frame.className,
      )}>
      <Body key={shown.symbol} symbol={shown.symbol} meta={shown.meta} onClose={close}
        fallback={<Waiting symbol={shown.symbol} meta={shown.meta} onClose={close} />}
        failed={<Waiting failed symbol={shown.symbol} meta={shown.meta} onClose={close} />} />
    </aside>
  );
}

/** 正文的代码还没到（或没取到）时的抽屉：页头、页脚的位置和正文一致，去整页、去研究照样能点 */
function Waiting({ symbol, meta, onClose, failed }: { symbol: string; meta: StockMeta; onClose: () => void; failed?: boolean }) {
  const navigate = useNavigate();
  return <>
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line/70 pl-4 pr-2">
      <h2 className="min-w-0 truncate text-title font-semibold text-1">{meta.name || symbol}</h2>
      <span className="num text-caption tracking-wide text-3">{symbol}</span>
      <IconButton className="ml-auto" label="关闭个股抽屉" shortcut="Esc" icon={<X />} tooltipAlign="end" onClick={onClose} />
    </header>
    <div className="min-h-0 flex-1 overflow-hidden p-3">
      {failed ? <p role="alert" className="text-body text-2">内容没打开成，可能是网络断了。关掉再点一次试试。</p>
        : <div className="space-y-3" role="status" aria-label="正在打开">
          <span className="skeleton block h-9 w-32" /><span className="skeleton block h-56 w-full" /><span className="skeleton block h-5 w-2/3" />
        </div>}
    </div>
    <StockDrawerFooter symbol={symbol} meta={meta} onFull={() => { onClose(); navigate(stockPageHref(symbol)); }}>
      <button type="button" disabled><Plus />加入自选</button>
    </StockDrawerFooter>
  </>;
}
