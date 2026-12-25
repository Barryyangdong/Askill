/** 情绪复盘各分页共用的小件:加载中、没取到、缺口与来源、窗口选择 */
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { ContextHelp } from "@/components/ui/ContextHelp";
import type { ViewState } from "./useView";
import { Notice } from "@/components/ui/Notice";
import { zhText } from "@/lib/zhText";

export function ViewSlot<T>({ st, label, slow, children }: { st: ViewState<T>; label: string; slow?: string; children: (d: T) => ReactNode }) {
  if (st.state === "loading") {
    return (
      <div aria-busy="true" className="panel space-y-3 p-4">
        <p role="status" className="text-body text-2">{label}加载中…</p>
        {slow && <p className="text-caption text-3">{slow}</p>}
        <div className="space-y-2" aria-hidden="true">
          <span className="skeleton block h-3 w-2/3" /><span className="skeleton block h-3 w-1/2" /><span className="skeleton block h-3 w-3/5" />
        </div>
      </div>
    );
  }
  if (st.state === "failed") {
    return (
      <div className="panel p-4">
        <p role="status" className="err-icon text-body text-2">{label}这次没取到：{st.why || "原因不明"}。不代表没有，可点右上角刷新重试。</p>
      </div>
    );
  }
  return (
    <>
      {st.stale !== undefined && (
        <p role="status" className="mb-2 text-caption text-warn">{label}最近一次刷新没取到：{st.stale || "原因不明"}。下面是上一次取到的内容。</p>
      )}
      {children(st.data)}
    </>
  );
}

/** 缺口(哪些天没取到、哪项没算)和来源,放在每个分页最下面。都是服务端原话,标点按页面的写法 */
export function GapsAndSource({ gaps, source }: { gaps: string[]; source: string }) {
  if (!gaps.length && !source) return null;
  return (
    <div className="space-y-1 text-micro leading-relaxed">
      {gaps.map((g) => <Notice key={g} role="status" className="text-2">{zhText(g)}</Notice>)}
      {source && <ContextHelp label="数据来源">来源：{zhText(source)}</ContextHelp>}
    </div>
  );
}

/** 看多少个交易日 */
export function WindowPicker({ value, options, onChange, label }: { value: number; options: number[]; onChange: (n: number) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex items-center gap-0.5 rounded bg-layer p-0.5 text-caption">
      {options.map((n) => (
        <button key={n} type="button" aria-pressed={value === n} onClick={() => onChange(n)}
          className={cn("num h-6 rounded-[3px] px-2 transition-colors", value === n ? "bg-selected font-medium text-1" : "text-2 hover:text-1")}>
          近 {n} 天
        </button>
      ))}
    </div>
  );
}
