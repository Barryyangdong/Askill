/** 逐笔表和单笔详情共用的两格:当时情绪、金额 / 持有 */
import { hideIf } from "@/lib/privacy";
import { holdText, money, moneySigned, pctSigned, sharesText, tone, type EnvRow, type EnvView, type JournalRow } from "@/lib/journal";
import type { Load } from "./useJournal";

export function EnvCell({ e, env }: { e: EnvRow | undefined; env: Load<EnvView> }) {
  if (env.state === "loading") return <span className="text-3">…</span>;
  if (!e) return <span className="text-3">—</span>;
  if (e.why === "opening") return <span className="text-3" title="从期初持仓记起，不知道真实买入日">—</span>;
  if (e.mood === null) return <span className="text-3" title="收盘数据每个交易日 17:30 更新，更新后自动补上">收盘后补上</span>;
  return (
    <span className="text-muted-foreground" title={e.score === null ? undefined : `入场那天收盘后情绪 ${e.score} 分（0–100）；赚钱效应是前一天涨停的票，这天涨跌幅的中位数`}>
      {e.mood}
      {e.money_effect !== null && <> · 赚钱效应 <span className={tone(e.money_effect)}>{pctSigned(e.money_effect)}</span></>}
    </span>
  );
}

export function MoneyCell({ r, hide }: { r: JournalRow; hide: boolean }) {
  const ep = r.episode;
  if (!ep) return <span className="text-3">补记</span>;
  const est = ep.fees_are_estimated ? " · 费估" : "";
  if (ep.closed) {
    return (
      <span className="text-muted-foreground" title={ep.gross_pnl !== null && ep.fees !== null && !hide ? `毛 ${money(ep.gross_pnl)} − 费用 ${money(ep.fees)}` : undefined}>
        <b className={tone(ep.realized_pnl)}>{hideIf(hide, moneySigned(ep.realized_pnl))}</b>
        <span className="text-micro">{est}</span>
        {ep.hold_days !== null && ` · ${ep.hold_days <= 1 ? `${holdText(ep.hold_days)}卖` : `持 ${holdText(ep.hold_days)}`}`}
        {ep.dividends > 0 && <span className="text-micro" title="现金分红单独记、没算进盈亏；点开这一笔看算上分红是多少"> · 另有分红</span>}
        {ep.settlement_warning && <span className="text-warning" title={ep.settlement_warning}> · 底仓未核</span>}
      </span>
    );
  }
  return (
    <span className="text-muted-foreground">
      <span className="text-warning">没卖完</span> · {hideIf(hide, sharesText(ep.open_shares))} 股
      {ep.realized_pnl !== null
        ? <> · 已卖部分 <b className={tone(ep.realized_pnl)}>{hideIf(hide, moneySigned(ep.realized_pnl))}</b></>
        : <> · 占用 {hideIf(hide, money(ep.amount))}</>}
    </span>
  );
}
