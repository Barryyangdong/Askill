import type { PageResult } from "@/lib/backend";
import { yiText, type Dragon, type ShortTerm } from "@/lib/marketReview";
import { MarketBadge } from "@/components/ui/MarketBadge";
import { Num } from "@/components/ui/Num";
import { Panel } from "@/components/ui/Panel";
import { useFold } from "../useFold";
import { usePanelVariant } from "../panelVariant";
import { BlockHead, Pending, fmt } from "./common";
import { StockLink } from "@/components/StockLink";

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
              <td className="whitespace-nowrap px-2 py-1.5 text-caption text-2" data-label="行业">{s.industry || "—"}</td>
              <td className="min-w-[10rem] px-2 py-1.5 text-caption text-2" data-label="题材" title={s.reason ?? undefined}>{s.reason ? s.reason.split(/(?<!\+)\+(?!\+)|＋/).map(t => t.trim()).filter(Boolean).join(" · ") : "—"}</td>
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

/** 龙虎榜净买卖摘要（收盘归档里有就显示） */
export function DragonSummary({ dragon: D, page, done }: { dragon: Dragon | null; page: PageResult | null; done: boolean }) {
  return (<>
    <BlockHead title="龙虎榜净买卖摘要" page={page} id="dragon" date={D?.date ?? null}
      extra={D && <span className="num text-caption text-3">{D.stocks} 只上榜</span>} />
    {!D ? <Pending page={page} id="dragon" done={done} skeleton="table" /> : (D.buy.length + D.sell.length === 0) ? <p className="py-2 text-body text-3">这一天的榜单还没出（龙虎榜收盘后才发布）或为空。</p> : (
      <div className="grid gap-4 md:grid-cols-2">
        {[{ title: "净买入居前", rows: D.buy }, { title: "净卖出居前", rows: D.sell }].map((col) => (
          <div key={col.title}>
            <h4 className="mb-1.5 text-caption font-medium text-2">{col.title}</h4>
            <ul>
              {col.rows.map((x) => (
                <li key={x.code} className="border-b border-line py-1.5 last:border-0">
                  <div className="flex items-center gap-2 text-body">
                    <span className="flex-1 truncate"><StockLink code={x.code} name={x.name || x.code} /> <span className="font-mono text-micro text-3">{x.code}</span></span>
                    <Num value={x.pct} unit="%" signed colorBy="sign" className="text-caption" />
                    <Num value={x.net == null ? null : x.net / 1e8} digits={2} unit=" 亿" signed colorBy="sign" className="w-24 text-right text-caption" />
                  </div>
                  <p className="truncate text-micro text-3" title={x.reason}>{x.reason}</p>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    )}
    <p className="mt-2 text-micro text-3">同一只可能因几条上榜理由各出现一次（统计区间不同），净额不相加，每只只列一条。</p>
  </>);
}
