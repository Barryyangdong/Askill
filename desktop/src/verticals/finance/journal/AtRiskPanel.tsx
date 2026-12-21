/** 手上还没卖的:按自己写下的计划止损估算的在险资金(进门的「最近做了什么」里) */
import { cn } from "@/lib/utils";
import { hideIf } from "@/lib/privacy";
import { maskJournalText, money, priceText, sharesText, type AtRisk, type JournalSettings } from "@/lib/journal";
import { Panel, Tile, Tiles } from "./bits";
import { EquityBaseEditor, type Act } from "./forms";
import { stockLabel } from "../lib/stockNames";

export const pctOf = (v: number | null | undefined) => (typeof v === "number" ? `账户 ${v}%` : undefined);
/** 已经是正数的金额,前面加负号显示(回撤、在险) */
export const minus = (v: number | null | undefined, hide: boolean) => (typeof v === "number" && v > 0 ? `−${hideIf(hide, money(v))}` : hideIf(hide, money(v)));

export function AtRiskPanel({ a, settings, hide, act }: { a: AtRisk; settings: JournalSettings; hide: boolean; act: Act }) {
  const hint = "按你自己写下的计划止损算：（成本 − 止损价）× 股数。这是按计划价成交的估算；跳空、跌停卖不出时，实际亏损可能更大。";
  if (!a.available) {
    return (
      <Panel title="按计划止损估算的在险资金" hint={hint}>
        <p className="text-xs text-muted-foreground">{a.reason}。</p>
        <EquityBaseEditor value={settings.equity_base} hide={hide} hint={null} act={act} />
      </Panel>
    );
  }
  return (
    <Panel title="按计划止损估算的在险资金" hint={hint}>
      <Tiles>
        <Tile k="有止损的合计在险（元）" v={minus(a.total_at_risk, hide)} cls={a.total_at_risk > 0 ? "text-success" : undefined} sub={pctOf(a.at_risk_of_equity_pct)} />
        <Tile k="在场" v={`${a.position_count} 笔`} sub={`你的上限 ${a.rules.max_positions} 只${a.rules.is_default ? "（初值）" : ""}`} />
        <Tile k="占用本金（元）" v={hideIf(hide, money(a.total_capital))} sub={pctOf(a.capital_of_equity_pct)} />
        <Tile k="没写止损" v={`${a.unbounded_count} 笔`} cls={a.unbounded_count > 0 ? "text-warning" : undefined} />
      </Tiles>
      {a.unbounded_note && <p className="mt-3 rounded-lg bg-warning/10 px-3 py-2 text-micro leading-relaxed text-warning">{maskJournalText(a.unbounded_note, hide)}</p>}
      {a.over_position_limit && (
        <p className="mt-2 text-xs text-warning">在场 {a.over_position_limit.actual} 只，超过你自己写的上限 {a.over_position_limit.limit} 只。</p>
      )}
      {!!a.over_per_trade_limit?.length && (
        <p className="mt-1 text-xs text-warning">
          单笔在险超过你的上限（{a.rules.max_loss_per_trade_pct}%）：{a.over_per_trade_limit.map((o) => `${stockLabel(o.name, o.code)} ${o.pct_of_equity}%`).join("、")}
        </p>
      )}
      <div className="mt-3"><EquityBaseEditor value={a.equity_base} hide={hide} hint={a.equity_base_hint} act={act} /></div>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[560px] text-xs tabular-nums">
          <thead>
            <tr className="border-b border-border text-micro text-muted-foreground">
              {["买入日", "标的", "股数", "成本", "计划止损", "在险（元）"].map((h, i) => (
                <th key={h} className={cn("px-2 py-1.5 font-normal", i < 2 ? "text-left" : "text-right")}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {a.positions.map((p) => (
              <tr key={p.key} className="border-b border-border/40 last:border-0">
                <td className="px-2 py-1.5 text-muted-foreground">{p.date}</td>
                <td className="px-2 py-1.5">{p.name || p.symbol}{p.name && p.name !== p.symbol && <span className="ml-1 text-micro text-muted-foreground">{p.symbol}</span>}</td>
                <td className="px-2 py-1.5 text-right">{hideIf(hide, sharesText(p.shares))}</td>
                <td className="px-2 py-1.5 text-right">{hideIf(hide, priceText(p.avg_cost))}</td>
                <td className={cn("px-2 py-1.5 text-right", !p.bounded && "text-warning")}>
                  {p.planned_stop === null ? "没写" : hideIf(hide, priceText(p.planned_stop))}
                  {p.plan_late && <span className="ml-1 text-micro text-warning">事后补</span>}
                  {p.stop_before_split && <span className="ml-1 text-micro text-warning" title="送转之后股数变了、成本变低，这个止损价是送转前的价位；按送转后的价位重写一次才算得出在险">送转前写的</span>}
                </td>
                <td className={cn("px-2 py-1.5 text-right font-semibold", p.bounded ? "text-2" : "text-warning")}>
                  {p.at_risk === null ? "不知道" : minus(p.at_risk, hide)}
                  {p.at_risk_pct !== null && <span className="ml-1 text-micro font-normal opacity-70">−{p.at_risk_pct}%</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
