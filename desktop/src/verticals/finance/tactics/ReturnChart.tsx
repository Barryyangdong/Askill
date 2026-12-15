import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { isImeComposing } from "../../../core/lib/hotkeys";
import { formatPoints, type ReturnPoint } from "./returnPath";
import "./returnChart.css";

type Props = {
  points: ReturnPoint[];
  index: number;
  onPreview: (index: number | null) => void;
  onPick: (index: number) => void;
  focusCodeDates?: string[];
};

const LEFT = 9, TOP = 12, BOTTOM = 141, TRADES = 158, DD = 174, DD_END = 202, HEIGHT = 229;
const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));
const px = (value: number) => Math.round(value * 100) / 100;
const pct = (value: number) => `${formatPoints(value)}%`;
const signed = (value: number) => value === 0 ? "flat" : value > 0 ? "up" : "down";

function chartGeometry(days: ReturnPoint[], width: number) {
  // 保留 0 基线。截取日期只改变坐标范围，不用区间首日重新计算收益与回撤。
  let low = 0, high = 0, maxDrawdown = 0, maxCount = 1;
  for (const day of days) {
    low = Math.min(low, day.return_pct);
    high = Math.max(high, day.return_pct);
    maxDrawdown = Math.max(maxDrawdown, -day.drawdown_pct);
    maxCount = Math.max(maxCount, day.buys, day.sells);
  }
  if (low === high) { low = -.5; high = .5; }
  const unit = Math.max(.0001, 10 ** Math.floor(Math.log10((high - low) / 4)));
  const multiple = [1, 2, 2.5, 5].find(n => n * unit >= (high - low) / 4) ?? 10;
  const step = multiple * unit;
  const from = Math.floor(low / step), to = Math.ceil(high / step);
  const decimals = Math.max(0, -Math.floor(Math.log10(step))) + (multiple === 2.5 && unit <= 1 ? 1 : 0);
  const y = (value: number) => px(TOP + (BOTTOM - TOP) * (to - value / step) / (to - from));
  const ticks = Array.from({ length: to - from + 1 }, (_, i) => {
    const n = from + i;
    return { y: y(n * step), text: n ? `${n > 0 ? "+" : ""}${(n * step).toFixed(decimals)}%` : "0%" };
  });
  const right = width - Math.max(57, Math.max(pct(-maxDrawdown).length, ...ticks.map(t => t.text.length)) * 7 + 11);
  const last = days.length - 1;
  const x = (i: number) => px(LEFT + (right - LEFT) * (last ? i / last : .5));
  const ddY = (value: number) => px(DD - (DD_END - DD) * value / (maxDrawdown || 1));
  const count = Math.min(days.length, Math.max(2, Math.floor((right - LEFT) / 80) + 1));
  const crossYear = days[0]!.date.slice(0, 4) !== days[last]!.date.slice(0, 4);
  const dates = Array.from({ length: count }, (_, i) => {
    const j = Math.round(i * last / Math.max(count - 1, 1));
    return { x: x(j), text: days[j]!.date.slice(crossYear ? 2 : 5).replaceAll("-", "/") };
  });
  let line = "", drawdown = "", buys = "", sells = "";
  days.forEach((day, i) => {
    const coord = `${i ? "L" : "M"}${x(i)},`;
    line += coord + y(day.return_pct);
    drawdown += coord + ddY(day.drawdown_pct);
    if (day.buys) buys += `M${x(i)},${TRADES - 1}v-${px(3 + 7 * day.buys / maxCount)}`;
    if (day.sells) sells += `M${x(i)},${TRADES + 1}v${px(3 + 7 * day.sells / maxCount)}`;
  });
  const fill = (path: string, baseline: number) => `${path}L${x(last)},${baseline}H${x(0)}Z`;
  return {
    ticks, dates, x, y, right, ddY, line, drawdown, buys, sells, maxDrawdown,
    area: fill(line, y(0)), ddArea: fill(drawdown, DD),
    barWidth: clamp((right - LEFT) / days.length * .55, 1, 4),
  };
}

function useChartWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.max(190, Math.round(entry.contentRect.width)));
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

export function ReturnChart(props: Props) {
  if (!props.points.length) return <p className="ts-curve-empty">暂无可绘制的回测路径</p>;
  return <Chart {...props} />;
}

function Chart({ points, index, onPreview, onPick, focusCodeDates }: Props) {
  const { ref, width } = useChartWidth();
  const id = useId().replace(/:/g, "");
  const [range, setRange] = useState({ span: 0, start: 0 });
  const current = clamp(index, 0, points.length - 1);
  const span = range.span >= points.length ? 0 : range.span;
  const length = span || points.length;
  const centered = (size: number) => clamp(current - Math.floor(size / 2), 0, points.length - size);
  // 外部交易列表也能选日期。越出当前窗口时平移，窗口内悬停时保持坐标固定。
  const start = !span ? 0 : current < range.start || current >= range.start + span
    ? centered(span) : Math.min(range.start, points.length - span);
  if (range.start !== start || range.span !== span) setRange({ start, span });
  const days = useMemo(() => points.slice(start, start + length), [points, start, length]);
  const g = useMemo(() => chartGeometry(days, width), [days, width]);
  const marks = useMemo(() => {
    const dates = new Set(focusCodeDates);
    return days.flatMap((d, i) => dates.has(d.date) ? [i] : []);
  }, [days, focusCodeDates]);
  const t = current - start, day = points[current]!;
  const x = g.x(t), y = g.y(day.return_pct), zero = g.y(0);
  const active = signed(day.return_pct);
  const press = useRef<{ id: number; x: number; y: number } | null>(null);
  const pointAt = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const fraction = ((e.clientX - rect.left) * width / rect.width - LEFT) / (g.right - LEFT);
    return start + Math.round(clamp(fraction, 0, 1) * (length - 1));
  };
  const commit = (i: number) => { onPreview(null); onPick(clamp(i, 0, points.length - 1)); };
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (isImeComposing(e) || e.altKey || e.metaKey || e.ctrlKey) return;
    const page = span || 20;
    const destinations: Record<string, number> = {
      ArrowLeft: current - 1, ArrowDown: current - 1, ArrowRight: current + 1, ArrowUp: current + 1,
      Home: 0, End: points.length - 1, PageUp: current + page, PageDown: current - page,
      Enter: current, " ": current,
    };
    const target = destinations[e.key];
    if (target === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    commit(target);
  }
  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !e.isPrimary) return;
    press.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || (e.pointerType === "touch" && !press.current)) return;
    if (e.pointerType === "touch" && press.current &&
      Math.abs(e.clientX - press.current.x) < Math.abs(e.clientY - press.current.y)) return;
    onPreview(pointAt(e));
  }
  function onPointerUp(e: PointerEvent<HTMLDivElement>) {
    const down = press.current;
    if (down?.id !== e.pointerId) return;
    press.current = null;
    const dx = Math.abs(e.clientX - down.x), dy = Math.abs(e.clientY - down.y);
    if (dy > 8 && dy > dx) onPreview(null);
    else commit(pointAt(e));
  }
  const aria = `${day.date}，累计收益 ${pct(day.return_pct)}，回撤 ${pct(day.drawdown_pct)}，买入 ${day.buys}，卖出 ${day.sells}`;
  return <div className="ts-curve num">
    <div className="ts-curve-tools">
      <div className="ts-curve-legend">
        <span><i className="dd" />回撤 {pct(day.drawdown_pct)}</span>
        <span><i className="up" />买 {day.buys}</span>
        <span><i className="down" />卖 {day.sells}</span>
        {!!focusCodeDates?.length && <span><i className="mark" />个股成交</span>}
      </div>
      {points.length > 20 && <div className="ts-curve-range" role="group" aria-label="图表显示范围">
        {[0, 60, 20].filter(n => n < points.length).map(n =>
          <button key={n} type="button" aria-pressed={n === span}
            title={n ? `以选中日为中心显示 ${n} 个交易日，累计收益仍从回测起点计算` : "显示全部交易日"}
            onClick={() => setRange({ span:n, start:n ? centered(n) : 0 })}>
            {n ? `${n}日` : "全部"}
          </button>)}
      </div>}
    </div>
    <div className="ts-curve-plot" ref={ref} role="slider" aria-label="选择回测交易日" tabIndex={0}
      aria-valuemin={1} aria-valuemax={points.length} aria-valuenow={current + 1} aria-valuetext={aria}
      onPointerMove={onPointerMove} onPointerDown={onPointerDown} onPointerUp={onPointerUp}
      onPointerLeave={() => { if (!press.current) onPreview(null); }}
      onPointerCancel={() => { press.current = null; onPreview(null); }} onKeyDown={onKeyDown}>
      <svg width="100%" height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={zero - .8} y2={zero + .8}>
            <stop offset="0" className="up"/><stop offset=".5" className="flat"/><stop offset="1" className="down"/>
          </linearGradient>
        </defs>
        {g.dates.map(({ x, text }, i) => <g key={x}>
          <line className="grid-x" x1={x} x2={x} y1={TOP} y2={DD_END}/>
          <text x={x} y={222} textAnchor={!i && length > 1 ? "start" : "middle"}>{text}</text>
        </g>)}
        {g.ticks.map(tick => <g key={tick.y}>
          <line className={tick.y === zero ? "baseline" : "grid-y"} x1={LEFT} x2={g.right} y1={tick.y} y2={tick.y}/>
          <text x={width - 2} y={tick.y + 4} textAnchor="end">{tick.text}</text>
        </g>)}
        <path d={g.area} fill={`url(#${id})`} opacity=".09"/>
        <path d={g.line} fill="none" stroke={`url(#${id})`} strokeWidth="2" strokeLinejoin="round"/>
        <line className="grid-y" x1={LEFT} x2={g.right} y1={TRADES} y2={TRADES}/>
        <g strokeWidth={g.barWidth}>
          <path className="up" d={g.buys}/><path className="down" d={g.sells}/>
        </g>
        <text x={width - 2} y={TRADES + 4} textAnchor="end">买 / 卖</text>
        <line className="grid-y" x1={LEFT} x2={g.right} y1={DD} y2={DD}/>
        <path d={g.ddArea} className="dd" fill="currentColor" opacity=".16"/>
        <path d={g.drawdown} className="dd" fill="none" stroke="currentColor" strokeLinejoin="round"/>
        <text x={width - 2} y={DD_END} textAnchor="end">{g.maxDrawdown ? pct(-g.maxDrawdown) : "0%"}</text>
        <path d={`M${LEFT},${y}H${g.right}M${x},${TOP}V${DD_END}`} className="crosshair" fill="none"/>
        {marks.map(i => <circle key={i} className="mark" cx={g.x(i)} cy={g.y(days[i]!.return_pct)} r={i === t ? 6.5 : 3}/>)}
        <circle className={`cursor ${active}`} cx={x} cy={y} r="4.5"/>
        <circle className="cursor dd" cx={x} cy={g.ddY(day.drawdown_pct)} r="3"/>
      </svg>
    </div>
  </div>;
}
