/**
 * 面板放大：从格子的位置长到整屏（共享元素过渡，220ms），Esc / 点「收回」缩回去。
 * 放大后是这个面板的完整内容：明细全部摊开，图表吃满高度。
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Minimize2 } from "lucide-react";
import { PanelHeadSlotContext } from "@/components/ui/headSlot";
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
  const View = panel.component;
  return <FocusFrame id={panel.id} title={panel.title} meta={SCENES[panel.scene]!.title} aside={ctx.takeaways[panel.id]} chart={panel.chart}
    origin={origin} closing={closing} onClose={onClose} onClosed={onClosed}>
    <View data={ctx.data} today={ctx.today} variant="board" />
  </FocusFrame>;
}

/** 放大的外框（盘面、题材看板共用）：从格子的位置长出来，收回时缩回去 */
export function FocusFrame({ id, title, meta, aside, chart, origin, closing, onClose, onClosed, children }: {
  id: string; title: string; meta?: ReactNode; aside?: ReactNode; chart?: { reserve: number };
  origin: DOMRect | null; closing: boolean; onClose: () => void; onClosed: () => void; children: ReactNode;
}) {
  const root = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [infoSlot, setInfoSlot] = useState<HTMLElement | null>(null);
  const chartHeight = useChartHeight(body, chart ? { reserve: chart.reserve, min: 240 } : undefined, 40);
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
  return <>
    <div className="imm-focus-scrim" data-closing={closing || undefined} onClick={onClose} aria-hidden="true" />
    <section ref={root} role="dialog" aria-label={`${title}（放大）`} tabIndex={-1} className="imm-focus" data-focus-panel={id}>
      <header className="imm-tile-head">
        <h2 className="imm-tile-title">{title}</h2>
        <span ref={setInfoSlot} className="imm-tile-info" />
        {meta != null && <span className="imm-tile-meta">{meta}</span>}
        {aside != null && aside !== "" && <span className="imm-tile-aside">{aside}</span>}
        <button type="button" className="imm-focus-close" onClick={onClose}>
          <Minimize2 className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" /><span className="imm-key">Esc </span>收回
        </button>
      </header>
      <div ref={body} className="imm-body imm-focus-body">
        <PanelVariantContext.Provider value="board">
          <BoardChartHeightContext.Provider value={chartHeight}>
            <BoardExpandedContext.Provider value><PanelHeadSlotContext.Provider value={infoSlot}><div className="imm-content">{children}</div></PanelHeadSlotContext.Provider></BoardExpandedContext.Provider>
          </BoardChartHeightContext.Provider>
        </PanelVariantContext.Provider>
      </div>
    </section>
  </>;
}
