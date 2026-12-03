/** 逐笔表和单笔详情共用的两格:当时情绪、金额 / 持有 */
import { hideIf } from "@/lib/privacy";
import { money, moneySigned, pctSigned, sharesText, tone, type EnvRow, type EnvView, type JournalRow } from "@/lib/journal";
import type { Load } from "./useJournal";

export function EnvCell({ e, env }: { e: EnvRow | undefined; env: Load<EnvView> }) {
  if (env.state === "loading") return <span className="text-3">…</span>;
  if (!e) return <span className="text-3">—</span>;
  if (e.regime === null) return <span className="text-3">当天未收盘</span>;
  // 读数取到了、只是你交易过的日子还太少,不三等分:别写成「环境未覆盖」又跟着一个赚钱效应
  const fewDays = e.regime === "环境未覆盖" && e.score !== null;
  return (
    <span className="text-muted-foreground" title={fewDays ? "取到情绪读数的交易日还太少,暂不分强中弱" : undefined}>
      {fewDays ? "天数少 · 不分强中弱" : e.regime}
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
        {ep.hold_days !== null && ` · 持 ${ep.hold_days} 天`}
        {ep.dividends > 0 && <span className="text-micro" title="现金分红单独记、没算进盈亏;点开这一笔看算上分红是多少"> · 另有分红</span>}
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
