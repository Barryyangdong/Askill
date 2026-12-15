import { isImeComposing } from "../../../core/lib/hotkeys";
import { createContext, useContext, useId, useState } from "react";
import type { Lens, Point } from "./model";

export const TimeCursor = createContext<{ day: string | null; move: (s: string | null) => void }>({
  day: null,
  move: () => {},
});
/** Null observations break the path. The cursor always reads a recorded sample. */
export function Plot({
  points,
  unit = "",
  bars,
  distribution,
  choose,
  label,
  highlight,
}: {
  points: Point[];
  unit?: string;
  bars?: boolean;
  distribution?: Lens["distribution"];
  choose?: (point: Point) => void;
  label: string;
  highlight?: Set<string>;
}) {
  const cursor = useContext(TimeCursor);
  const [at, setAt] = useState<number | null>(null);
  const fill = useId();
  const values = points.flatMap((p) => (p.y == null ? [] : [p.y]));
  if (!values.length) return null;
  const max = bars ? Math.max(0, ...values) : Math.max(...values),
    min = bars ? Math.min(0, ...values) : Math.min(...values);
  const y = (v: number) => (max === min ? (bars ? 96 : 52) : 96 - (88 * (v - min)) / (max - min));
  const x = (i: number) => (100 * (i + 0.5)) / points.length;
  const last = points.reduce((n, p, i) => (p.y == null ? n : i), 0);
  const peer = cursor.day ? points.findIndex((d) => d.day === cursor.day) : -1;
  const index = at != null && points[at] ? at : peer >= 0 ? peer : last;
  const move = (i: number | null) => {
    setAt(i);
    if (points[0]?.day) cursor.move(i == null ? null : (points[i]?.day ?? null));
  };
  const p = points[index]!;
  // Close each observed run separately so area shading never bridges a missing session.
  const runs: { line: string; start: number }[] = [];
  if (!bars) points.forEach((d, i) => {
    if (d.y == null) return;
    const point = x(i) + "," + y(d.y);
    if (points[i - 1]?.y == null) runs.push({ line: "M" + point, start: x(i) });
    else runs[runs.length - 1]!.line += " L" + point;
  });
  const tracking = at != null || peer >= 0;
  return (
    <div className="am-plot">
      {distribution && !tracking ? (
        <div className="am-read am-bins" title="按分档样本统计">
          <span>分档</span>
          <b data-tone="up">涨 {distribution.up ?? "—"}</b>
          <b data-tone="down">跌 {distribution.down ?? "—"}</b>
        </div>
      ) : (
        <div className="am-read">
          <b data-tone={p.tone}>{p.y == null ? "—" : p.y + unit}</b>
          <span>
            {p.label}　{p.extra}
          </span>
        </div>
      )}
      <div className="am-graph">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
          {[8, 52, 96].map((n) => (
            <path
              key={n}
              d={"M0 " + n + "H100"}
              stroke="var(--seam)"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {bars ? (
            points.map((d, i) =>
              d.y == null ? null : (
                <rect
                  key={i}
                  x={x(i) - 36 / points.length}
                  width={72 / points.length}
                  y={Math.min(y(0), y(d.y))}
                  height={Math.abs(y(0) - y(d.y))}
                  data-tone={d.tone}
                  fill="currentColor"
                  opacity={highlight?.size ? (highlight.has(d.label) ? 1 : 0.24) : tracking && i === index ? 1 : 0.82}
                />
              ),
            )
          ) : (
            <>
              <defs>
                <linearGradient id={fill} x1="0" x2="0" y1="0" y2="100" gradientUnits="userSpaceOnUse">
                  <stop stopColor="currentColor" stopOpacity=".28" />
                  <stop offset="1" stopColor="currentColor" stopOpacity=".01" />
                </linearGradient>
              </defs>
              {runs.map(({ line, start }) => (
                <g key={start}>
                  <path d={line + " V96 H" + start + " Z"} fill={"url(#" + fill + ")"} />
                  <path d={line} fill="none" stroke="currentColor" strokeWidth="1.7"
                    strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
                </g>
              ))}
            </>
          )}
          {tracking && <path
            d={"M" + x(index) + " 0V100"}
            stroke="currentColor"
            strokeDasharray="3 3"
            vectorEffect="non-scaling-stroke"
          />}
        </svg>
        {!bars && p.y != null && <i style={{ left: x(index) + "%", top: "clamp(.27em," + y(p.y) + "%,100% - .27em)" }} />}
        <input
          type="range"
          aria-label={label}
          min={0}
          max={points.length - 1}
          value={index}
          aria-valuetext={p.label + " " + (p.y ?? "缺数") + unit + " " + (p.extra ?? "")}
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            move(
              Math.max(0, Math.min(points.length - 1, Math.floor(((e.clientX - r.left) / r.width) * points.length))),
            );
          }}
          onPointerLeave={() => move(null)}
          onBlur={() => move(null)}
          onChange={(e) => move(Number(e.target.value))}
          onClick={(e) => choose?.(points[Number(e.currentTarget.value)]!)}
          onKeyDown={(e) => {
            if (!isImeComposing(e) && e.key === "Enter") choose?.(p);
          }}
        />
      </div>
      <div className="am-axis">
        <span>{points[0]?.label}</span>
        <span>{choose ? "点击联动" : label}</span>
        <span>{points.at(-1)?.label}</span>
      </div>
    </div>
  );
}
