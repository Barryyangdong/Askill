/** 当前环节来自实际预览状态，不模拟进度，最终保存始终由用户确认。 */
export function ImportSteps({ steps, active }: { steps: readonly string[]; active: number }) {
  return (
    <ol className="flex items-center gap-1 text-micro" aria-label="导入进度">
      {steps.map((label, i) => (
        <li key={label} className="flex items-center gap-1">
          {i > 0 && <span aria-hidden className="text-3">→</span>}
          <span aria-current={active === i ? "step" : undefined}
            className={active === i ? "rounded bg-accent/10 px-1.5 py-1 font-medium text-accent" : i < active ? "text-2" : "text-3"}>
            {label}
          </span>
        </li>
      ))}
    </ol>
  );
}
