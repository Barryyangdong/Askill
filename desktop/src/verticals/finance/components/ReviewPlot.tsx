import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import type { ECharts } from "echarts/core";
import { ChevronLeft, ChevronRight, Pin, PinOff } from "lucide-react";
import { useMarketSelection } from "./MarketSelection";
import { EChart } from "./ui/EChart";
import { usePalette } from "./ui/chartPalette";
import "./reviewPlot.css";

export function wash(color: string, strength = .26) {
  const tint = (a: number) => color.startsWith("hsl(")
    ? color.replace("hsl(", "hsla(").replace(")", ", " + a + ")")
    : color + Math.round(255 * a).toString(16).padStart(2, "0");
  return { type: "linear", x: 0, y: 0, x2: 0, y2: 1, colorStops: [
    { offset: 0, color: tint(strength) }, { offset: 1, color: tint(.01) },
  ] };
}

type Props = Pick<ComponentProps<typeof EChart>, "height" | "option"> & {
  label: string;
  dates: string[];
  read: (index: number) => ReactNode;
  intraday?: boolean;
  initial?: number;
};

const cursorEvent = "review-inspect-day";

/** 行情与历史图按日历值对齐。没有该日期的曲线显示缺测，不能用数组下标把相邻交易日当成同一天。 */
export function ReviewPlot({ label, dates, read, option, height, intraday, initial }: Props) {
  const day = useMarketSelection()?.day;
  const root = useRef<HTMLDivElement>(null);
  const chart = useRef<ECharts | null>(null);
  const caret = useRef<HTMLElement>(null);
  const [hover, setHover] = useState<string>();
  const [locked, setLocked] = useState<string>();
  const p = usePalette();
  const styled = useMemo(() => ({
    ...option,
    animation: false,
    tooltip: {
      confine: true, transitionDuration: 0, borderColor: p.axis, backgroundColor: p.tooltipBg,
      textStyle: { color: p.tooltipText, fontSize: 12 }, axisPointer: { type: "line", lineStyle: { color: p.primary, opacity: .55 } },
      ...(typeof option.tooltip === "object" ? option.tooltip : {}),
    },
  }), [option, p]);
  const date = hover ?? locked ?? dates[initial ?? dates.length - 1];
  const index = date == null ? -1 : dates.indexOf(date);
  const active = !!(locked || hover);
  const position = useCallback(() => {
    const bar = caret.current;
    if (!bar || chart.current?.isDisposed()) return;
    const x = active && index !== -1 ? chart.current?.convertToPixel({ xAxisIndex: 0 }, index) : null;
    bar.hidden = typeof x !== "number" || !Number.isFinite(x);
    if (!bar.hidden) bar.style.left = x + "px";
  }, [active, index]);
  useEffect(() => {
    position();
    const el = root.current;
    if (!el || !active) return;
    const observer = new ResizeObserver(position);
    observer.observe(el);
    return () => observer.disconnect();
  }, [active, position, styled]);
  const group = () => intraday ? null : root.current?.closest<HTMLElement>(".review-feed");
  useEffect(() => {
    setLocked(undefined);
    setHover(undefined);
    const host = root.current?.closest<HTMLElement>(".review-feed");
    if (host && day && host.dataset.plotDay !== day) {
      host.dataset.plotDay = day;
      delete host.dataset.pinnedDate;
      delete host.dataset.hoverDate;
      host.dispatchEvent(new Event(cursorEvent));
    }
  }, [day]);
  useEffect(() => {
    const host = intraday ? null : root.current?.closest<HTMLElement>(".review-feed");
    if (!host) return;
    const receive = () => {
      setHover(host.dataset.hoverDate);
      setLocked(host.dataset.pinnedDate);
    };
    receive();
    host.addEventListener(cursorEvent, receive);
    return () => host.removeEventListener(cursorEvent, receive);
  }, [intraday,day]);
  function inspect(value?: string, pin = false) {
    const host = group();
    if (host) {
      const key = pin ? "pinnedDate" : "hoverDate";
      if (host.dataset[key] === value && (!pin || !host.dataset.hoverDate)) return;
      if (value) host.dataset[key] = value;
      else delete host.dataset[key];
      if (pin) delete host.dataset.hoverDate;
      host.dispatchEvent(new Event(cursorEvent));
    } else if (pin) {
      setLocked(value);
      setHover(undefined);
    } else setHover(value);
  }
  function seek(clientX: number, clientY: number) {
    const plot = root.current;
    if (!plot || !chart.current || chart.current.isDisposed()) return;
    const rect = plot.getBoundingClientRect();
    const coord = [clientX-rect.left,clientY-rect.top];
    if (!chart.current.containPixel({gridIndex:0},coord) && !(intraday && chart.current.containPixel({gridIndex:1},coord))) return;
    const point = chart.current.convertFromPixel({ xAxisIndex: 0 }, coord[0]!);
    if (typeof point === "number") return dates[Math.round(point)];
  }
  const prev = dates[index - 1], next = dates[index + 1];
  const suffix = intraday ? "分钟" : "交易日";
  return <div className="rv-plot" data-pinned={!!locked || undefined}>
    <div className="rv-read" role="group" aria-label={label + "逐点读数"}>
      <div className="rv-cursor">
        <button type="button" title={"上一" + suffix} aria-label={label + "上一" + suffix}
          disabled={!prev} onClick={() => inspect(prev, true)}><ChevronLeft /></button>
        <button type="button" aria-pressed={!!locked} aria-label={label + (locked ? "解除固定" : "固定读数")}
          title={locked ? "解除固定" : intraday ? "固定此分钟" : "固定该日，联动其他历史图"}
          onClick={() => inspect(locked ? undefined : date, true)}>
          {locked ? <PinOff/> : <Pin/>}<time>{date?.slice(-5)}</time>
        </button>
        <button type="button" title={"下一" + suffix} aria-label={label + "下一" + suffix}
          disabled={!next || index < 0} onClick={() => inspect(next, true)}><ChevronRight /></button>
      </div>
      <div className="rv-values">{index < 0 ? "该日缺测" : read(index)}</div>
    </div>
    <div className="rv-plane" ref={root}
      onPointerMove={e => { if (e.pointerType !== "touch") inspect(seek(e.clientX,e.clientY)); }}
      onClick={e => {
        if (!root.current?.closest(".review-feed,.am-native")) return;
        const found = seek(e.clientX,e.clientY);
        if (found) inspect(found === locked ? undefined : found,true);
      }}
      onPointerLeave={() => inspect()}
      onPointerCancel={() => inspect()}>
      <EChart option={styled} height={height} chartRef={chart} />
      <i aria-hidden="true" hidden ref={caret} />
    </div>
  </div>;
}
