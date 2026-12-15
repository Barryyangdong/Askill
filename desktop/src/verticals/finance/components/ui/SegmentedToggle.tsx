import { useSwitch } from "@/lib/useSwitch";

/** 几个互斥选项的小切换条（图表的周期 / 指标切换用）。外观和 <Tabs variant="segment"> 一致，语义保留 aria-pressed。 */
export function SegmentedToggle<T extends string>({ value, options, onChange, disabled, label, size = "sm", className }: {
  value: T; options: { key: T; label: string }[]; onChange: (v: T) => void; disabled?: boolean; label?: string;
  /** sm = 28px（面板头、图表上的默认）；md = 32px（和页头、筛选条的控件同高；放进页头工具栏时自动是 32px） */
  size?: "sm" | "md"; className?: string;
}) {
  // 点了按钮马上换，新内容在后台渲染（lib/useSwitch.ts）
  const { shown, change } = useSwitch(value, onChange);
  return (
    <div role="group" aria-label={label} className={className ? `seg ${className}` : "seg"} data-size={size}>
      {options.map((o) => (
        <button key={o.key} type="button" onClick={() => change(o.key)} disabled={disabled} aria-pressed={shown === o.key}
          className="seg-item">
          {o.label}
        </button>
      ))}
    </div>
  );
}
