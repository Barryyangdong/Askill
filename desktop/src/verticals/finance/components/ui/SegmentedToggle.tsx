import { useSwitch } from "@/lib/useSwitch";

/** 几个互斥选项的小切换条（图表的周期 / 指标切换用）。外观和 <Tabs variant="segment"> 一致，语义保留 aria-pressed。 */
export function SegmentedToggle<T extends string>({ value, options, onChange, disabled, label }: {
  value: T; options: { key: T; label: string }[]; onChange: (v: T) => void; disabled?: boolean; label?: string;
}) {
  // 点了按钮马上换，新内容在后台渲染（lib/useSwitch.ts）
  const { shown, change } = useSwitch(value, onChange);
  return (
    <div role="group" aria-label={label} className="inline-flex gap-0.5 rounded bg-layer p-0.5 text-caption">
      {options.map((o) => (
        <button key={o.key} type="button" onClick={() => change(o.key)} disabled={disabled} aria-pressed={shown === o.key}
          className={`h-6 rounded-[3px] px-2.5 transition-colors disabled:text-4 ${shown === o.key ? "bg-selected font-medium text-1" : "text-2 hover:text-1"}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
