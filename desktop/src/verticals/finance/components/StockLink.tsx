/**
 * 全站股票名的统一写法：点一下打开右侧个股抽屉（不离开当前列表），⌘ / Ctrl 点击或中键打开完整个股页。
 * 来源页已经知道的东西（板位、涨停原因、题材）通过 meta 带给抽屉，抽屉先显示，不用再取一遍。
 *
 *   <StockLink code="002579" name="中京电子" />                 // 中京电子
 *   <StockLink code="002579" name="中京电子" showCode />        // 中京电子 002579
 *   <StockLink code={r.code} name={r.name} meta={{ boards: 3, reason, themes: ["PCB"] }} />
 */
import type { MouseEvent, ReactNode } from "react";

import { cn } from "@/lib/utils";
import { openStock, stockPageHref, useStockDrawer, type StockMeta } from "@/lib/stockDrawer";
import { useNavigate } from "react-router-dom";

export interface StockLinkProps {
  code: string;
  name?: string | null;
  meta?: StockMeta;
  /** 名称后面跟代码（三级文字、等宽） */
  showCode?: boolean;
  className?: string;
  children?: ReactNode;
}

export function StockLink({ code, name, meta, showCode, className, children }: StockLinkProps) {
  const navigate = useNavigate();
  const active = useStockDrawer((s) => s.current?.symbol === code);
  const label = children ?? (name || code);
  // 带着来源的日子去完整页（历史样本看那一天的走势），/s/:symbol 会把查询参数转给个股页
  const href = stockPageHref(code) + (meta?.date ? `?date=${encodeURIComponent(meta.date)}` : "");
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.altKey || e.shiftKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.metaKey || e.ctrlKey) { navigate(href); return; }
    openStock(code, { ...meta, name: name || meta?.name });
  };
  return (
    <span className="inline-flex min-w-0 items-baseline gap-1 whitespace-nowrap">
      <a href={href} onClick={onClick} data-stock-link={code} aria-current={active ? "true" : undefined}
        title={`${name || code} ${code} · 点击看个股抽屉，⌘ 点击打开完整页`}
        className={cn("min-w-0 truncate font-medium text-1 underline-offset-2 hover:underline", active && "underline decoration-accent", className)}>
        {label}
      </a>
      {showCode && <span className="font-mono text-micro text-3">{code}</span>}
    </span>
  );
}
