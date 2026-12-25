/**
 * 个股抽屉的页脚：多空辩论、深度研究、完整个股页，最右边由调用方放（加入自选）。
 * 单独一个文件：正文的代码还没到时外壳也画它（StockDrawer.tsx 的 Waiting），正文到了原地换上，按钮不挪位置。
 */
import type { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { ArrowUpRight, FileSearch, Scale } from "lucide-react";

import { stockTaskHref, type StockTask } from "@/lib/researchTools";
import type { StockMeta } from "@/lib/stockDrawer";
import { recordTool } from "@/lib/toolAccess";
import { useTradingDay } from "@/lib/tradingDay";
import "./toolLauncher.css";

export function StockDrawerFooter({ symbol, meta, onFull, fullTitle, children }: { symbol: string; meta: StockMeta; onFull: () => void; fullTitle?: string; children: ReactNode }) {
  const location = useLocation();
  const td = useTradingDay();
  const href = (task: StockTask) => stockTaskHref(task, { symbol, meta }, location, td.verified ? td.latest : undefined);
  return <footer className="stock-actions">
    <Link to={href("debate")} onClick={() => recordTool("debate", "drawer")}><Scale />多空辩论</Link>
    <Link to={href("research")} onClick={() => recordTool("research", "drawer")}><FileSearch />深度研究</Link>
    <button type="button" onClick={onFull} title={fullTitle}><ArrowUpRight />完整个股页</button>
    {children}
  </footer>;
}
