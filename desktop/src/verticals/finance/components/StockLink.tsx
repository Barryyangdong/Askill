/**
 * 全站股票名的统一写法：点一下打开右侧个股抽屉（不离开当前列表），⌘ / Ctrl 点击或中键打开完整个股页。
 * 来源页已经知道的东西（板位、涨停原因、题材）通过 meta 带给抽屉，抽屉先显示，不用再取一遍。
 * 鼠标在名字上停一下就先取抽屉要的分时和日 K（lib/stockCharts.ts），点开时多半已经到了。
 *
 *   <StockLink code="002579" name="中京电子" />                 // 中京电子
 *   <StockLink code="002579" name="中京电子" showCode />        // 中京电子 002579
 *   <StockLink code={r.code} name={r.name} meta={{ boards: 3, reason, themes: ["PCB"] }} />
 */
import type { MouseEvent, ReactNode } from "react";

import { useMarketSelection } from "./MarketSelection";
import { cn } from "@/lib/utils";
import { openStock, stockPageHref, useStockDrawer, type StockMeta } from "@/lib/stockDrawer";
import { useInRouterContext, useNavigate, type NavigateFunction } from "react-router-dom";
import { queryClient } from "@/lib/query/client";
import { coolStock, prefetchStockCharts, warmStock } from "@/lib/stockCharts";

export interface StockLinkProps {
  code: string;
  name?: string | null;
  meta?: StockMeta;
  /** 名称后面跟代码（三级文字、等宽） */
  showCode?: boolean;
  className?: string;
  children?: ReactNode;
}

export function StockLink(props: StockLinkProps) {
  // 不在路由里（静态渲染、测试）也能画：⌘ 点击交给浏览器按链接打开
  return useInRouterContext() ? <RoutedStockLink {...props} /> : <StockLinkView {...props} navigate={null} />;
}

function RoutedStockLink(props: StockLinkProps) {
  return <StockLinkView {...props} navigate={useNavigate()} />;
}

function StockLinkView({ code, name, meta, showCode, className, children, navigate }: StockLinkProps & { navigate: NavigateFunction | null }) {
  const active = useStockDrawer((s) => s.current?.symbol === code);
  const label = children ?? (name || code);
  const selection = useMarketSelection();
  const date = meta?.date ?? selection?.day ?? null;
  const mark = selection?.stock?.code === code ? "stock" : selection?.related.has(code) ? "theme" : undefined;
  // 带着来源的日子去完整页（历史样本看那一天的走势），/s/:symbol 会把查询参数转给个股页
  const href = stockPageHref(code) + (date ? `?date=${encodeURIComponent(date)}` : "");
  // 鼠标停一下 / 键盘移上来就先取分时和日 K：点开抽屉时多半已经到了
  const warm = () => warmStock(queryClient, code, date ?? undefined);
  const cool = coolStock;
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    cool();
    prefetchStockCharts(queryClient, code, date ?? undefined);
    if (e.button !== 0 || e.altKey || e.shiftKey || ((e.metaKey || e.ctrlKey) && !navigate)) return;
    e.preventDefault();
    e.stopPropagation();
    if (navigate && (e.metaKey || e.ctrlKey)) { navigate(href); return; }
    selection?.chooseStock({ code, name: name || meta?.name || code });
    openStock(code, { ...meta, ...(date ? {date} : {}), name: name || meta?.name });
  };
  return (
    <span className="stock-link-wrap inline-flex min-w-0 items-baseline gap-1 whitespace-nowrap">
      <a href={href} onClick={onClick} onPointerEnter={warm} onPointerLeave={cool} onFocus={warm} onBlur={cool} data-stock-link={code} data-stock-day={date ?? undefined} data-market-hit={mark} aria-current={active ? "true" : undefined}
        title={`${name || code} ${code} · 点击看个股抽屉，⌘ 点击打开完整页`}
        className={cn("stock-link min-w-0 truncate", className)}>
        {label}
      </a>
      {showCode && <span className="font-mono text-micro text-3">{code}</span>}
    </span>
  );
}
