/**
 * 单笔详情(抽屉里):这一轮每一笔成交、价位小图、钱怎么算出来的、当时的盘面、自己的标注,改标注 / 补成交 / 删也在这里。
 * 🔴 金额、股数、成交价、费用、止损价都是自己的,隐私模式下遮;价位小图的高低就是自己的成交价,隐私模式下不画。
 */
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { hideIf, maskPrivateText } from "@/lib/privacy";
import {
  boardText, maskJournalText, money, moneySigned, pctSigned, priceText, rowState, sharesText, tone, withDividends,
  type EnvRow, type EnvView, type EpisodeFill, type JournalRow, type JournalView,
} from "@/lib/journal";
import { Tile, Tiles } from "./bits";
import { EnvCell } from "./cells";
import { AppendFill, ManualEditor, TagEditor, type Act } from "./forms";
import { verdictOf } from "./PlanReview";
import type { Load } from "./useJournal";

type Ready = Extract<JournalView, { available: true }>;
const FILL_LABEL: Record<EpisodeFill["type"], string> = { opening: "期初", buy: "买", sell: "卖" };

/** 成交价位小图:横轴是成交先后,买点涨色、卖点跌色,虚线是买入均价。只画形状,不标数 */
/** avg = null:中间有送转,前后价位不在一个尺度上,不画均价线 */
export function FillsChart({ fills, avg }: { fills: readonly EpisodeFill[]; avg: number | null }) {
  if (fills.length < 2) return null;
  const W = 520, H = 96, PAD = 10;
  const prices = [...fills.map((f) => f.price), ...(avg === null ? [] : [avg])];
  const lo = Math.min(...prices), hi = Math.max(...prices);
  const span = hi - lo || hi * 0.01 || 1;
  const x = (i: number) => PAD + (i * (W - PAD * 2)) / (fills.length - 1);
  const y = (p: number) => PAD + ((hi - p) * (H - PAD * 2)) / span;
  const path = fills.map((f, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(f.price).toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="这一轮成交价位的先后" className="h-24 w-full">
      {avg !== null && <line x1={PAD} x2={W - PAD} y1={y(avg)} y2={y(avg)} stroke="hsl(var(--text-3))" strokeDasharray="3 3" strokeWidth={1} />}
      <path d={path} fill="none" stroke="hsl(var(--line-strong))" strokeWidth={1} />
      {fills.map((f, i) => (
        <circle key={f.trade_id} cx={x(i)} cy={y(f.price)} r={3.5}
          fill={f.type === "sell" ? "hsl(var(--success))" : "hsl(var(--danger))"}>
          <title>{`${f.date} ${FILL_LABEL[f.type]}`}</title>
        </circle>
      ))}
    </svg>
  );
}

export function TradeDetail({ r, v, env, hide, act, onDone }: { r: JournalRow; v: Ready; env: Load<EnvView>; hide: boolean; act: Act; onDone?: () => void }) {
  const [editing, setEditing] = useState<"tag" | "manual" | "fill" | null>(null);
  const [msg, setMsg] = useState("");
  const ep = r.episode;
  const state = rowState(r);
  const e: EnvRow | undefined = env.state === "done" && env.data.available ? env.data.rows.find((x) => x.key === r.key) : undefined;
  const withDiv = withDividends(ep);
  const drop = async () => {
    if (!r.tag_id) return;
    const ask = r.kind === "manual" ? "删掉这条补记？删了不能恢复。" : "清掉这笔交易的标注（打法、按不按规矩、备注、止损）？成交流水不受影响。";
    if (!window.confirm(ask)) return;
    setMsg("");
    try { await act({ action: "delete_tag", id: r.tag_id }); if (r.kind === "manual") onDone?.(); } catch (err) { setMsg(err instanceof Error ? err.message : String(err)); }
  };
  const note = hide ? maskPrivateText(maskJournalText(r.note, true)) : r.note;
  return (
    <div className="space-y-4 text-caption">
      <div className="flex flex-wrap items-baseline gap-2">
        <b className="text-title font-semibold text-1">{r.name || r.symbol}</b>
        {r.name && r.name !== r.symbol && <span className="font-mono text-3">{r.symbol}</span>}
        <span className={cn("num text-metric font-medium", tone(r.pnl_pct))}>{pctSigned(r.pnl_pct)}</span>
        <span className="text-3">{state === "manual" ? "补记 · 没有成交明细" : state === "open" ? "还没卖完" : "已卖完"}</span>
      </div>

      {ep && (
        <Tiles>
          <Tile k={ep.closed ? "净盈亏（元）" : "已卖部分（元）"} v={hideIf(hide, moneySigned(ep.realized_pnl))} cls={tone(ep.realized_pnl)}
            sub={ep.gross_pnl !== null && ep.fees !== null ? <>毛 {hideIf(hide, moneySigned(ep.gross_pnl))} − 费 {hideIf(hide, money(ep.fees))}{ep.fees_are_estimated ? "（估）" : ""}</> : undefined} />
          <Tile k="最多占用（元）" v={hideIf(hide, money(ep.amount))} sub="不含费用" />
          <Tile k="持有" v={ep.hold_days === null ? "—" : `${ep.hold_days} 天`} sub={ep.closed ? `${ep.first_buy} → ${ep.last_sell}` : `${ep.first_buy} 起`} />
          {!ep.closed && <Tile k="还剩（股）" v={hideIf(hide, sharesText(ep.open_shares))} />}
        </Tiles>
      )}

      {ep && (
        <section>
          <h3 className="mb-1.5 text-micro text-3">成交（{ep.fills.length} 笔）</h3>
          {hide ? <p className="text-3">隐私模式下不画价位图：点的高低就是你的成交价。</p> : <FillsChart fills={ep.fills} avg={ep.has_split ? null : ep.avg_cost} />}
          <table className="num mt-1 w-full text-caption">
            <thead>
              <tr className="border-b border-line text-micro text-3">
                {["日期", "", "成交价", "股数", "费用"].map((h, i) => <th key={i} className={cn("py-1 font-normal", i >= 2 ? "text-right" : "text-left")}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {ep.fills.map((f) => (
                <tr key={f.trade_id} className="border-b border-line last:border-0">
                  <td className="py-1 text-2">{f.date}</td>
                  <td className={cn("py-1", f.type === "sell" ? "text-success" : f.type === "buy" ? "text-danger" : "text-2")}>{FILL_LABEL[f.type]}</td>
                  <td className="py-1 text-right">{hideIf(hide, priceText(f.price))}</td>
                  <td className="py-1 text-right">{hideIf(hide, sharesText(f.shares))}</td>
                  <td className="py-1 text-right text-2">{f.type === "opening" ? "—" : hideIf(hide, money(f.fee))}{f.fee_estimated && <span className="ml-0.5 text-micro text-3">估</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-2 space-y-1 text-micro text-2">
            {ep.dividends > 0 && (
              <p>这一轮到账现金分红 {hideIf(hide, money(ep.dividends))} 元，没算进上面的盈亏（和持仓页同口径）。除权让卖价变低，
                {withDiv !== null ? <>算上分红是 <b className={tone(withDiv)}>{hideIf(hide, moneySigned(withDiv))}</b> 元。</> : "卖完后算上分红再看。"}</p>
            )}
            {ep.has_split && <p>中间有送转：股数按比例变，总成本不变。</p>}
            {ep.from_opening && <p>从期初持仓开始记：第一天不是真实买入日，持有天数偏短。</p>}
            {ep.settlement_warning && <p className="text-warning">{ep.settlement_warning}。</p>}
          </div>
        </section>
      )}

      <section className="grid gap-1.5 border-t border-line pt-3">
        <p><span className="text-3">当时情绪 </span><EnvCell e={e} env={env} /></p>
        <p><span className="text-3">当时板位 </span><span className="text-2">{env.state === "loading" ? "…" : boardText(e)}</span></p>
        <p><span className="text-3">打法 </span><span className="text-1">{r.playbook ?? "没填"}</span>
          {!r.mode_check && r.as_planned === false && <span className="ml-2 text-warning">规矩外</span>}
          {!r.mode_check && r.as_planned === true && <span className="ml-2 text-2">按规矩</span>}</p>
        {r.mode_check && (() => { const m = verdictOf(r); return (
          <p><span className="text-3">模式 </span><span className="text-1">{r.mode_check.mode_name ?? "已删的模式"}{r.mode_check.version ? ` 第 ${r.mode_check.version} 版` : ""}</span>
            <span className={cn("ml-2", m.tone)}>{m.text}</span>{m.why && <span className="ml-1 text-3">（{m.why}）</span>}</p>
        ); })()}
        {(r.planned_stop !== null || r.planned_target !== null) && (
          <p><span className="text-3">计划 </span>止损 {r.planned_stop === null ? "没写" : hideIf(hide, String(r.planned_stop))}
            {r.planned_target !== null && ` · 目标 ${hideIf(hide, String(r.planned_target))}`}
            {r.plan_late && <span className="ml-1 text-warning">事后补</span>}
            {r.plan_before_split && <span className="ml-1 text-warning">送转前写的，价位要按送转后的重写</span>}</p>
        )}
        {r.note && <p className="whitespace-pre-wrap"><span className="text-3">备注 </span><span className="text-2">{note}</span></p>}
      </section>

      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
        {state === "open" && <Button size="sm" onClick={() => setEditing(editing === "fill" ? null : "fill")} aria-pressed={editing === "fill"}>补成交</Button>}
        <Button size="sm" onClick={() => setEditing(editing ? null : r.kind === "manual" ? "manual" : "tag")} aria-pressed={editing === "tag" || editing === "manual"}>
          {r.kind === "manual" ? "改这条补记" : "改标注"}
        </Button>
        {r.tag_id && (
          <Button size="sm" onClick={drop} className="hover:text-destructive">
            <Trash2 className="h-3.5 w-3.5" />{r.kind === "manual" ? "删掉这条补记" : "清掉标注"}
          </Button>
        )}
        <span className="text-micro text-3">成交要改要删去「我的票」持仓页的交易流水。</span>
      </div>
      {msg && <p role="status" className="text-destructive err-icon">{msg}</p>}
      {editing === "tag" && <TagEditor row={r} playbooks={v.playbooks} modes={v.my_modes ?? []} hide={hide} act={act} onDone={() => setEditing(null)} />}
      {editing === "manual" && <ManualEditor row={r} playbooks={v.playbooks} act={act} onDone={() => setEditing(null)} />}
      {editing === "fill" && <AppendFill row={r} today={v.today} hide={hide} act={act} onDone={() => setEditing(null)} />}
    </div>
  );
}
