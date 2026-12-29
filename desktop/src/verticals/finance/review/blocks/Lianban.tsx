import type { PageResult } from "@/lib/backend";
import { yiText, type ShortTerm } from "@/lib/marketReview";
import { MarketBadge } from "@/components/ui/MarketBadge";
import { Panel } from "@/components/ui/Panel";
import { useFold } from "../useFold";
import { usePanelVariant } from "../panelVariant";
import { fmt } from "./common";
import { StockLink } from "@/components/StockLink";
import { sectorName } from "@/shortline/sectorName";

/** 涨停原因里的各个题材：单个加号隔开；连着两个以上的是名字里的（C++），不拆 */
export const reasonTags = (reason: string): string[] => (reason.match(/(?:[^+＋]|\+{2,})+/g) ?? []).map((t) => t.trim()).filter(Boolean);

function LianbanRows({ short: S, lianban }: { short: ShortTerm; lianban: ShortTerm["stocks"] }) {
  return <>
    <p className="mb-1.5 text-micro text-3">价格与成交额是业务日那天的 · 题材是同花顺的市场叙事，不是核验过的因果 · 非推荐 / 非预测{S.dates.zt ? ` · ${S.dates.zt}` : ""}</p>
    <div className="overflow-x-auto">
      <table className="data-table review-stock-table w-full text-body">
        <thead>
          <tr className="border-b border-line text-left text-caption text-3">
            {["名称", "连板", "首封", "价格", "成交额", "流通市值", "行业", "同花顺题材"].map((h) => <th key={h} className="whitespace-nowrap px-2 py-1.5 font-medium">{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {lianban.slice(0, 40).map((s) => (
            <tr key={s.code} className="border-b border-line">
              <td className="whitespace-nowrap px-2 py-1.5" data-label="名称"><StockLink code={s.code} name={s.name || s.code} meta={{ boards: s.boards }} /> <span className="font-mono text-micro text-3">{s.code}</span></td>
              <td className="whitespace-nowrap px-2 py-1.5" data-label="连板"><MarketBadge kind="board" n={s.boards} /></td>
              <td className="px-2 py-1.5 font-mono text-caption text-2" data-label="首封">{s.firstSeal ?? "—"}</td>
              <td className="px-2 py-1.5 num" data-label="价格">{fmt(s.price)}</td>
              <td className="whitespace-nowrap px-2 py-1.5 num text-2" data-label="成交额">{yiText(s.amount)}</td>
              <td className="whitespace-nowrap px-2 py-1.5 num text-2" data-label="流通市值">{yiText(s.floatCap)}</td>
              <td className="whitespace-nowrap px-2 py-1.5 text-caption text-2" data-label="行业">{sectorName(s.industry) || "—"}</td>
              <td className="min-w-[10rem] px-2 py-1.5 text-caption text-2" data-label="题材" title={s.reason ?? undefined}>{s.reason ? reasonTags(s.reason).join(" · ") : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </>;
}

/**
 * 连板股成交明细（2 板以上）：默认收起，展开状态跨日期保留。
 * flat = 不带自己的折叠外壳（信息流里折叠由外面的面板统一管）。
 */
export function LianbanTable({ short: S, flat = false }: { short: ShortTerm | null; page?: PageResult | null; flat?: boolean }) {
  const [folded, setOpen] = useFold("review:lianban", false);
  // 看板格里明细直接摊开（格子自己滚动），不再套一层折叠，标题由格子画
  const board = usePanelVariant() === "board";
  const open = board || folded;
  const lianban = S ? S.stocks.filter((x) => (x.boards ?? 0) >= 2) : [];
  if (!S || lianban.length === 0) return flat ? <p className="py-2 text-body text-3">{S ? "这一天没有 2 板及以上的连板股。" : "涨停池还没取到，连板明细暂时列不出来。"}</p> : null;
  if (flat) return <LianbanRows short={S} lianban={lianban} />;
  return (
    <Panel className="mb-2" dense>
      <details open={open} onToggle={e => { if (!board) setOpen(e.currentTarget.open); }}>
        <summary className={board ? "hidden" : "flex h-8 cursor-pointer items-center gap-2 px-3 text-body font-semibold text-1"}>
          连板股成交明细 <span className="num text-caption font-normal text-3">{lianban.length} 只 · {S.dates.zt}</span>
        </summary>
        <div className={board ? undefined : "border-t border-line p-3"}><LianbanRows short={S} lianban={lianban} /></div>
      </details>
    </Panel>
  );
}
