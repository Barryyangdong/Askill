/** 交易日志各分页共用的小件:面板、读数格、分组表、提示行、慢视图的加载与失败 */
import { Children, isValidElement, useEffect, type ReactNode } from "react";
import { X } from "lucide-react";
import { isImeComposing } from "../../../core/lib/hotkeys";
import { InfoButton } from "@/components/ui/InfoButton";
import { MetricStrip } from "@/components/ui/MetricStrip";
import { cn } from "@/lib/utils";
import { hideIf } from "@/lib/privacy";
import { moneySigned, pctSigned, ratePct, tone, type Group } from "@/lib/journal";
import type { Load } from "./useJournal";
import { Notice } from "@/components/ui/Notice";
import { fieldClass } from "../components/ui/Field";
import "./journal.css";

/** 少于这么多笔有盈亏,分组读数只是噪声(VA 同) */
export const SMALL_SAMPLE = 10;

/** 面板：标题 + 可选的 ⓘ（hint：口径、规则这类长说明，点开才看）+ 右侧操作 */
export function Panel({ title, hint, actions, children, className, hintOpen }: { title: ReactNode; hint?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; /** 一进来就展开说明（测试用） */ hintOpen?: boolean }) {
  return (
    <section className={cn("panel min-w-0", className)}>
      <header className="flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-4 py-1.5">
        <h3 className="text-body font-semibold text-1">{title}</h3>
        {hint && <InfoButton label={typeof title === "string" ? `${title}的说明` : "说明"} defaultOpen={hintOpen}>{hint}</InfoButton>}
        {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      <div className="p-4">{children}</div>
    </section>
  );
}

export interface TileProps { k: string; v: string; sub?: ReactNode; cls?: string; title?: string }
/** 一格读数，只在 <Tiles> 里用：它自己不画东西，由 Tiles 收成一排指标卡 */
export function Tile(_props: TileProps) { return null; }
/** 一排读数（全站同一套指标卡 MetricStrip）：小标签 + 大数字 + 次级读数 */
export function Tiles({ children, className, label }: { children: ReactNode; className?: string; label?: string }) {
  const tiles = Children.toArray(children).filter(isValidElement).map((el) => el.props as TileProps);
  return (
    <MetricStrip aria-label={label} className={cn("jr-tiles", className)}
      items={tiles.map((t) => ({ key: t.k, label: t.k, value: <span className={cn("num", t.cls)}>{t.v}</span>, delta: t.sub, hint: t.title }))} />
  );
}

/** 一组分组读数。净盈亏是金额,隐私模式遮;百分比不遮 */
export function GroupTable({ title, hint, groups, hide, empty }: { title: string; hint: string; groups: readonly Group[]; hide: boolean; empty?: string }) {
  const rows = groups.filter((g) => g.count > 0);
  return (
    <Panel title={title} hint={<><p>{hint}</p><p>笔数写成「有盈亏的 / 全部」；胜率不算持平；净盈亏只加有成交明细的、已卖出的部分。</p></>}>
      {!rows.length ? <p className="text-caption text-3">{empty ?? "还没有可分组的交易"}</p> : (
        <div className="overflow-x-auto">
          <table className="num w-full text-caption sm:min-w-[460px]">
            <thead>
              <tr className="border-b border-line text-micro text-3">
                <th className="py-1.5 pr-2 text-left font-normal">分组</th>
                <th className="px-2 py-1.5 text-right font-normal">笔数</th>
                <th className="px-2 py-1.5 text-right font-normal">平均每笔</th>
                <th className="px-2 py-1.5 text-right font-normal">胜率</th>
                <th className="px-2 py-1.5 text-right font-normal max-sm:hidden">最好 / 最差</th>
                <th className="px-2 py-1.5 text-right font-normal">净盈亏（元）</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((g) => (
                <tr key={g.key} className="border-b border-line last:border-0 hover:bg-layer">
                  <td className="py-1.5 pr-2 font-medium text-1">{g.key}</td>
                  <td className="px-2 py-1.5 text-right">
                    {g.scored}/{g.count}
                    {g.scored > 0 && g.scored < SMALL_SAMPLE && <span className="ml-1 text-micro text-warn">样本少</span>}
                  </td>
                  <td className={cn("px-2 py-1.5 text-right font-semibold", tone(g.avg))}>{pctSigned(g.avg)}</td>
                  <td className="px-2 py-1.5 text-right">{ratePct(g.win_rate)}</td>
                  <td className="px-2 py-1.5 text-right max-sm:hidden">
                    <span className={tone(g.best)}>{pctSigned(g.best)}</span>
                    <span className="mx-1 text-4">/</span>
                    <span className={tone(g.worst)}>{pctSigned(g.worst)}</span>
                  </td>
                  <td className={cn("px-2 py-1.5 text-right", tone(g.net_pnl))}>
                    {hideIf(hide, moneySigned(g.net_pnl))}
                    {g.net_pnl !== null && g.money_scored < g.count && <span className="ml-1 text-micro text-3">{g.money_scored} 笔</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
          </Panel>
  );
}

/** 一串提示:warn 黄色、muted 灰色 */
export function Notes({ items, kind = "muted" }: { items: readonly (string | null | undefined | false)[]; kind?: "warn" | "muted" }) {
  const xs = items.filter((x): x is string => typeof x === "string" && !!x.trim());
  if (!xs.length) return null;
  return (
    <div className={cn("mt-2 space-y-1 text-caption leading-relaxed", kind === "warn" ? "text-2" : "text-3")}>
      {xs.map((x) => kind === "warn" ? <Notice key={x} role="status">{x}</Notice> : <p key={x}>{x}</p>)}
    </div>
  );
}

/** 慢视图的三种状态 */
export function Slot<T>({ st, label, slow, children }: { st: Load<T>; label: string; slow?: string; children: (d: T) => ReactNode }) {
  if (st.state === "loading") {
    return (
      <div className="panel space-y-2 p-4">
        <p role="status" className="text-caption text-3">{label}加载中…{slow && <span className="ml-2 text-4">{slow}</span>}</p>
        <div className="skeleton h-4 w-2/3" /><div className="skeleton h-4 w-1/2" /><div className="skeleton h-4 w-3/5" />
      </div>
    );
  }
  if (st.state === "failed") {
    return <div className="panel p-4"><p role="status" className="alert-error text-caption">{label}这次没取到：{st.why || "原因不明"}。可点右上角刷新重试。</p></div>;
  }
  return <>{children(st.data)}</>;
}

/** 按计划 / 计划外 / 不填 三态切换 */
export function PlannedToggle({ value, onChange }: { value: boolean | null; onChange: (v: boolean | null) => void }) {
  return (
    <div role="group" aria-label="按不按计划" className="inline-flex items-center gap-0.5 rounded bg-layer p-0.5">
      {([["按计划", true], ["计划外", false]] as const).map(([label, v]) => (
        <button key={label} type="button" aria-pressed={value === v} onClick={() => onChange(value === v ? null : v)}
          className={cn("h-6 rounded-[3px] px-2.5 text-caption transition-colors", value === v ? "bg-selected font-medium text-1" : "text-2 hover:text-1")}>
          {label}
        </button>
      ))}
    </div>
  );
}

/** 输入框的类名（和 components/ui/Field 同一套）；按钮一律用 components/ui/Button */
export const INPUT = fieldClass("md");

/**
 * 右侧抽屉:导入、记一笔、费率、单笔详情。Esc 或点遮罩关;关着就不渲染里面的表单(后台写动作照常走完,完成后页面刷新)。
 * 里面开着原生确认框时 Esc 不关抽屉。
 */
export function Drawer({ title, open, onClose, children, actions }: { title: ReactNode; open: boolean; onClose: () => void; children: ReactNode; actions?: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !isImeComposing(e) && !document.querySelector("dialog[open]")) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <>
      <div className="jr-scrim" onClick={onClose} />
      <aside className="jr-drawer" role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : undefined}>
        <div className="jr-drawer-head">
          <h2>{title}</h2>
          <div className="ml-auto flex items-center gap-2">
            {actions}
            <button type="button" onClick={onClose} aria-label="关上" title="关上（Esc）" className="rounded p-1 text-3 hover:bg-layer hover:text-1"><X className="h-4 w-4" strokeWidth={1.75} /></button>
          </div>
        </div>
        <div className="jr-drawer-body">{children}</div>
      </aside>
    </>
  );
}

/** 筛选 Chip 一排 */
export function Chips<T extends string>({ value, options, onChange, label }: { value: T; options: readonly { key: T; label: string; count?: number }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="jr-chips">
      {options.map((o) => (
        <button key={o.key} type="button" aria-pressed={value === o.key} onClick={() => onChange(o.key)} className="jr-chip">
          {o.label}{o.count !== undefined && <span className="num text-3">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}
