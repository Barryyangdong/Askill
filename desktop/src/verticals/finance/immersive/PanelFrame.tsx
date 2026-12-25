/**
 * 看板格：面板的外框。36px 面板头（标题 · 元信息 · 一句话读数 · 放大），正文内部滚动，左上角细角标。
 * 正文里的面板组件按 board 容器渲染（Panel / EChart 读上下文）：外框、标题由这里画，图表高度跟着格子走。
 * 正文里的 ⓘ 画到标题后面（PanelHeadSlotContext），不单占一行。
 * fit 的格子不出滚动条：正文比格子高时底部写一句「没显示完」，点它放大看全。
 * 选中：点面板头或 Tab；放大：选中后回车、双击，或点右上角。
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { Maximize2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { PanelHeadSlotContext } from "@/components/ui/headSlot";
import { isImeComposing } from "../../../core/lib/hotkeys";
import { BoardChartHeightContext, PanelVariantContext } from "../review/panelVariant";
import { MoreButton, TileFitContext } from "./fitRows";

export interface ChartFit { reserve: number; min?: number }

/** 正文高度里留给图表的像素：格子高度 − 内边距 − 图表以外的内容 */
export function useChartHeight(body: RefObject<HTMLElement | null>, chart: ChartFit | undefined, padding: number): number | null {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const el = body.current;
    if (!el || !chart || typeof ResizeObserver === "undefined") return;
    const read = () => setHeight(el.clientHeight);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [body, chart]);
  if (!chart) return null;
  return Math.max(chart.min ?? 120, Math.floor(height - padding - chart.reserve));
}

/** 正文是不是比格子高（不出滚动条的格子用）；内容或格子变了重新量 */
function useOverflow(body: RefObject<HTMLElement | null>, on: boolean): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const el = body.current;
    if (!el || !on || typeof ResizeObserver === "undefined") { setOver(false); return; }
    const read = () => setOver(el.scrollHeight > el.clientHeight + 2);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [body, on]);
  return over;
}

const INTERACTIVE = "a,button,input,select,textarea,summary,label,[role=button],[contenteditable=true]";

export function PanelFrame({ tileId, title, meta, aside, bare, flush, fit, phone = false, chart, index = 0, style, className, onExpand, children }: {
  tileId: string;
  title: string;
  /** 标题后的次要信息（口径、对比日） */
  meta?: ReactNode;
  /** 面板头右侧（一句话读数、最新值） */
  aside?: ReactNode;
  bare?: boolean;
  flush?: boolean;
  fit?: boolean;
  /** 手机：格子按内容高 */
  phone?: boolean;
  chart?: ChartFit;
  /** 栅格顺序：进入时按它依次浮现 */
  index?: number;
  style?: CSSProperties;
  className?: string;
  onExpand?: (origin: DOMRect) => void;
  children: ReactNode;
}) {
  const root = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const chartHeight = useChartHeight(body, chart, flush ? 0 : 24);
  const [infoSlot, setInfoSlot] = useState<HTMLElement | null>(null);
  const over = useOverflow(body, Boolean(fit) && !phone && !bare);
  const expand = () => { if (onExpand && root.current) onExpand(root.current.getBoundingClientRect()); };
  // 「还有 N 行」的点开走最新的 expand，context 本身不随每次渲染变
  const expandRef = useRef(expand);
  expandRef.current = expand;
  const canExpand = Boolean(onExpand);
  const fitContext = useMemo(() => ({ phone, onMore: canExpand ? () => expandRef.current() : undefined }), [phone, canExpand]);
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (isImeComposing(e)) return;
    if (e.key === "Enter" && e.target === e.currentTarget && onExpand) { e.preventDefault(); e.stopPropagation(); expand(); }
  };
  const onDoubleClick = (e: MouseEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest(INTERACTIVE)) return;
    expand();
  };
  return (
    <section ref={root} data-tile={tileId} tabIndex={0} aria-label={title} onKeyDown={onKeyDown} onDoubleClick={onDoubleClick}
      className={cn("imm-tile", bare && "imm-tile-bare", fit && "imm-tile-fit", chart && "imm-tile-chart", className)} style={{ ...style, ["--i" as string]: index }}>
      {!bare && (
        <header className="imm-tile-head" onClick={e => { if (!(e.target as HTMLElement).closest("button,a")) root.current?.focus(); }}>
          <h2 className="imm-tile-title">{title}</h2>
          <span ref={setInfoSlot} className="imm-tile-info" />
          {meta != null && <span className="imm-tile-meta">{meta}</span>}
          {aside != null && <span className="imm-tile-aside">{aside}</span>}
          {onExpand && (
            <button type="button" className="imm-tile-expand" aria-label={`放大${title}`} title="放大（选中后回车，或双击）" onClick={expand}>
              <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            </button>
          )}
        </header>
      )}
      <div ref={body} className={cn("imm-body", flush && "imm-body-flush")}>
        <PanelVariantContext.Provider value="board">
          <BoardChartHeightContext.Provider value={chartHeight}>
            <PanelHeadSlotContext.Provider value={infoSlot}>
              <TileFitContext.Provider value={fitContext}><div className="imm-content">{children}</div></TileFitContext.Provider>
            </PanelHeadSlotContext.Provider>
          </BoardChartHeightContext.Provider>
        </PanelVariantContext.Provider>
      </div>
      {over && <MoreButton onClick={onExpand && expand}>这一格没显示完，点开看全</MoreButton>}
    </section>
  );
}
