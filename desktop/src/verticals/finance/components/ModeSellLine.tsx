import { Link } from "react-router-dom";
import { hideIf } from "@/lib/privacy";
import type { ModeSellItem } from "@/lib/myModes";
import { cn } from "@/lib/utils";

const px = (v: number) => v.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * 持仓页每只票下面一行「按我的模式」：止损价、已拿几天 / 最多拿几天、按最近一个已收盘交易日的日线触发了哪条卖法（没触发写「没到卖点」）。
 * 由程序按规矩算出，不经过模型。🔴 止损价由自己的成本算出：隐私模式遮成 ••••；这一行不进 AI 页面上下文。
 */
export function ModeSellLine({ item, hide }: { item: ModeSellItem; hide: boolean }) {
  const parts: string[] = [];
  if (item.stop_price !== null) parts.push(`止损 ${hideIf(hide, px(item.stop_price))}`);
  if (item.trail_price !== null) parts.push(`移动止损 ${hideIf(hide, px(item.trail_price))}`);
  if (item.target_price !== null) parts.push(`止盈 ${hideIf(hide, px(item.target_price))}`);
  if (item.hold_days !== null) parts.push(item.max_hold !== null ? `已拿 ${item.hold_days} 天 / 最多 ${item.max_hold} 天` : `已拿 ${item.hold_days} 天`);
  const source = item.mode_name ? `${item.mode_name} 第 ${item.version} 版` : null;
  const fired = item.fired.length > 0;
  return <div className="ms-sell-line text-caption" data-testid="mode-sell-line">
    <span className="text-3">按我的模式</span>
    {source && <Link className="text-2 hover:underline" to={`/modes?m=${encodeURIComponent(item.mode_id)}`}>{source}</Link>}
    {parts.map((p) => <span key={p} className="num text-2">{p}</span>)}
    <span className={cn(fired ? "font-medium text-warning" : "text-2")}>{item.state}</span>
    {(item.note || item.unchecked.length > 0 || item.as_of) && <span className="text-micro text-3">
      {[item.as_of && `按 ${item.as_of} 日线`, item.note, ...item.unchecked].filter(Boolean).join("；")}
    </span>}
  </div>;
}
