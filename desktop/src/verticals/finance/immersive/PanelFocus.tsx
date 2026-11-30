/**
 * 面板放大：从格子的位置长到整屏（共享元素过渡，220ms），Esc / 点「收回」缩回去。
 * 放大后是这个面板的完整内容：明细全部摊开，图表吃满高度。
 */
import { useEffect, useLayoutEffect, useRef } from "react";
import { Minimize2 } from "lucide-react";
import { SCENES } from "../review/panelRegistry";
import { BoardChartHeightContext, BoardExpandedContext, PanelVariantContext } from "../review/panelVariant";
import type { ReviewPanel } from "../review/panels";
import { useChartHeight } from "./PanelFrame";
import type { TileContext } from "./scenes";

const EASE = "cubic-bezier(.2, 0, 0, 1)";
const reduced = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export function PanelFocus({ panel, origin, ctx, closing, onClose, onClosed }: {
  panel: ReviewPanel; origin: DOMRect | null; ctx: TileContext;
  /** 正在收回：播完缩回动画后调 onClosed */
  closing: boolean; onClose: () => void; onClosed: () => void;
}) {
  const root = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const chartHeight = useChartHeight(body, panel.chart ? { reserve: panel.chart.reserve, min: 240 } : undefined, 40);
  const from = () => {
    const el = root.current;
    if (!el || !origin) return null;
    const to = el.getBoundingClientRect();
    if (!to.width || !to.height) return null;
    return `translate(${origin.left - to.left}px, ${origin.top - to.top}px) scale(${origin.width / to.width}, ${origin.height / to.height})`;
  };
  useLayoutEffect(() => {
    const el = root.current;
    const start = from();
    if (!el || !start || reduced() || !el.animate) return;
    el.animate([{ transform: start, opacity: 0.4 }, { transform: "none", opacity: 1 }], { duration: 220, easing: EASE });
    // 只在打开时播一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { root.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    if (!closing) return;
    const el = root.current;
    const end = from();
    if (!el || !end || reduced() || !el.animate) { onClosed(); return; }
    const anim = el.animate([{ transform: "none", opacity: 1 }, { transform: end, opacity: 0 }], { duration: 180, easing: EASE, fill: "forwards" });
    anim.onfinish = onClosed;
    return () => { anim.onfinish = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closing]);
  const View = panel.component;
  const takeaway = ctx.takeaways[panel.id];
  return <>
    <div className="imm-focus-scrim" data-closing={closing || undefined} onClick={onClose} aria-hidden="true" />
    <section ref={root} role="dialog" aria-label={`${panel.title}（放大）`} tabIndex={-1} className="imm-focus" data-focus-panel={panel.id}>
      <header className="imm-tile-head">
        <h2 className="imm-tile-title">{panel.title}</h2>
        <span className="imm-tile-meta">{SCENES[panel.scene]!.title}</span>
        {takeaway && <span className="imm-tile-aside">{takeaway}</span>}
        <button type="button" className="imm-focus-close" onClick={onClose}>
          <Minimize2 className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />Esc 收回
        </button>
      </header>
      <div ref={body} className="imm-body imm-focus-body">
        <PanelVariantContext.Provider value="board">
          <BoardChartHeightContext.Provider value={chartHeight}>
            <BoardExpandedContext.Provider value><div className="imm-content"><View data={ctx.data} today={ctx.today} variant="board" /></div></BoardExpandedContext.Provider>
          </BoardChartHeightContext.Provider>
        </PanelVariantContext.Provider>
      </div>
    </section>
  </>;
}
