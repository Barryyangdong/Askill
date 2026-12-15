type Segment = { label: string; start: string; end: string; metrics?: Record<string, unknown> };

/** 时间轴用于解释先后关系。只有工具返回的实际区间才显示日期。 */
export function HoldoutTimeline({ segments }: { segments?: Segment[] }) {
  const items = segments ?? [
    { label: "开发区间", hint: "设定规则与参数" },
    { label: "留出验证", hint: "固定参数，独立复测" },
  ];
  if (!items.length) return null;
  return (
    <ol className="mt-2 grid gap-3 sm:grid-flow-col sm:auto-cols-fr" aria-label={segments ? "实际验证区间" : "留出验证示意"}>
      {items.map((s, i) => (
        <li key={s.label} className="min-w-0">
          <div aria-hidden="true" className={i === 0 ? "text-2" : "text-accent"}>
            <div className="flex items-center">
              <i className="h-2 w-2 rounded-full border-[2px] border-current" />
              <span className="mx-1 h-1 flex-1 rounded-full bg-current opacity-45" />
              <i className="h-2 w-2 rounded-full bg-current" />
            </div>
          </div>
          <div className="mt-1 flex flex-wrap justify-between gap-x-2 text-caption">
            <strong className="font-medium text-1">{s.label}</strong>
            <span className="num text-2">{"hint" in s ? s.hint : <>{s.start || "—"} 至 {s.end || "—"}</>}</span>
          </div>
        </li>
      ))}
    </ol>
  );
}

const fmt = (n: unknown, pct = false) => typeof n === "number" && Number.isFinite(n)
  ? pct ? `${(n * 100).toFixed(2)}%` : String(n)
  : "—";

export function BacktestHoldout({ value }: { value: unknown }) {
  if (!value || typeof value !== "object") return null;
  const v = value as { complete?: boolean; segments?: Segment[]; error?: string; note?: string };
  if (!Array.isArray(v.segments)) return null;
  return (
    <section aria-label="固定参数留出验证" className="mt-1 text-caption">
      <h3 className="text-body font-semibold text-1">固定参数 · 留出验证 {v.complete ? "" : "（未完成）"}</h3>
      <HoldoutTimeline segments={v.segments} />
      <div className="overflow-x-auto">
        <table className="mt-2 w-full text-left">
          <thead><tr>{["区间", "总收益", "最大回撤", "成交记录"].map(h =>
            <th key={h} className="bg-layer/60 p-2 text-micro font-normal text-3">{h}</th>)}</tr></thead>
          <tbody>{v.segments.map(s =>
            <tr key={s.label} className="border-t border-line">
              <th scope="row" className="p-2 font-normal text-1">{s.label}</th>
              <td className="p-2 num">{fmt(s.metrics?.total_return, true)}</td>
              <td className="p-2 num">{fmt(s.metrics?.max_drawdown, true)}</td>
              <td className="p-2 num">{fmt(s.metrics?.fill_count)}</td>
            </tr>)}</tbody>
        </table>
      </div>
      {v.error && <p role="alert" className="mt-2 text-warn">{v.error}</p>}
      <p className="mt-2 text-3">{v.note ?? "各段独立资金与预热，不拼接收益，不代表已经通过样本外检验。"}</p>
    </section>
  );
}
