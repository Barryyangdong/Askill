/** 几个互斥选项的小切换条（图表的周期 / 指标切换用）。外观和 <Tabs variant="segment"> 一致，语义保留 aria-pressed。 */
export function SegmentedToggle<T extends string>({ value, options, onChange, disabled, label }: {
  value: T; options: { key: T; label: string }[]; onChange: (v: T) => void; disabled?: boolean; label?: string;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex gap-0.5 rounded bg-layer p-0.5 text-caption">
      {options.map((o) => (
        <button key={o.key} type="button" onClick={() => onChange(o.key)} disabled={disabled} aria-pressed={value === o.key}
          className={`h-6 rounded-[3px] px-2.5 transition-colors disabled:text-4 ${value === o.key ? "bg-selected font-medium text-1" : "text-2 hover:text-1"}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
