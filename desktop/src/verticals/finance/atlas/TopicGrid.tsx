import type { CSSProperties } from "react";
import type { Row } from "./model";

export function TopicGrid({
  rows,
  select,
  match,
  dim,
  selected,
}: {
  rows: Row[];
  select: (name: string) => void;
  match?: (row: Row) => boolean;
  dim?: boolean;
  selected?: string;
}) {
  const max = Math.max(1, ...rows.map((r) => r.weight ?? 0));
  return (
    <div className="am-topics">
      {rows.map((r) => (
        <button
          type="button"
          key={r.label}
          aria-pressed={selected === r.label}
          data-dim={(dim && !match?.(r)) || undefined}
          title={[r.label, r.value + " 家涨停", r.note].join(" · ")}
          data-level={r.highest}
          style={r.highest != null
            ? { "--level": Math.min(5, Math.max(1, r.highest)) } as CSSProperties
            : { backgroundColor: "hsl(var(--map) / " + (0.07 + (0.35 * (r.weight ?? 0)) / max) + ")" }}
          onClick={() => select(r.label)}
        >
          <span>{r.label}</span>
          <b>{r.value}</b>
          <small>{r.note}</small>
        </button>
      ))}
    </div>
  );
}
