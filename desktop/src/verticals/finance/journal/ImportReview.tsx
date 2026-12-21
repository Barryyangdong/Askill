import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { moneySigned, pctSigned, ratePct, tone } from "@/lib/journal";
import { hideIf } from "@/lib/privacy";
import { INPUT, SMALL_SAMPLE } from "./bits";
import { TagEditor, type Act } from "./forms";
import type { ImportReviewData } from "./importReviewModel";
import { stockLabel } from "../lib/stockNames";

export type ReviewEditing = { act: Act; playbooks: readonly string[] };

function Groups({ title, groups, hide }: {
  title: string; groups: ImportReviewData["periods"]; hide: boolean;
}) {
  if (!groups.length) return null;
  return (
    <details className="border-t border-line">
      <summary className="cursor-pointer py-2 font-medium text-1">{title} · {groups.length} 组</summary>
      <table aria-label={title} className="num mb-2 w-full text-right [overflow-wrap:anywhere]">
        <thead className="text-micro text-3">
          <tr><th className="text-left">分组</th><th>轮数</th><th>胜率</th><th>净盈亏（元）</th></tr>
        </thead>
        <tbody>
          {groups.map(g => <tr key={g.label} className="border-t border-line">
            <th scope="row" className="py-1.5 text-left font-normal">{g.label}</th>
            <td>{g.count}</td><td>{ratePct(g.rate)}</td>
            <td className={hide ? "" : tone(g.net)}>{hideIf(hide, moneySigned(g.net))}</td>
          </tr>)}
        </tbody>
      </table>
      {groups.some(g => g.count < SMALL_SAMPLE) && <p className="mb-2 text-micro text-3">部分分组样本少，只作历史记录。</p>}
    </details>
  );
}

/** 复用交易记录的标注表单，保存后从刷新过的真实日志重新分组。 */
function Annotate({ review, editing }: { review: ImportReviewData; editing: ReviewEditing }) {
  const [key, setKey] = useState<string | null>(null);
  const [choice, setChoice] = useState<string | null>(null);
  const picked = review.complete.find(r => r.key === key);
  const selected = review.pending.findIndex(r => r.key === choice);
  const next = review.pending[Math.max(selected, 0)];
  return (
    <div className="space-y-2 border-t border-line pt-2">
      {picked ? <>
        <p className="font-medium text-1">{stockLabel(picked.name, picked.symbol)} · {picked.date} 入场 · {pctSigned(picked.pnl_pct)}</p>
        <TagEditor key={picked.key} row={picked} {...editing} hide={false} onDone={() => setKey(null)} />
      </> : next ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>{review.pending.length} 轮标注不全，可选填</span>
          {review.pending.length > 1 && (
            <select aria-label="待标注的交易" className={INPUT + " max-w-full"}
              value={Math.max(selected, 0)} onChange={e => setChoice(review.pending[e.target.selectedIndex]!.key)}>
              {review.pending.map((r, i) => <option key={r.key} value={i}>{r.date} · {stockLabel(r.name, r.symbol)} · {pctSigned(r.pnl_pct)}</option>)}
            </select>
          )}
          <Button size="sm" variant="link" onClick={() => setKey(next.key)}>补充打法和执行情况</Button>
        </div>
      ) : <p>这批完整交易已标注打法和执行情况。</p>}
    </div>
  );
}

export function ImportReview({ review: v, hide, editing }: {
  review: ImportReviewData; hide: boolean; editing?: ReviewEditing;
}) {
  const excluded = Object.entries(v.excluded).filter(([, n]) => n).map(([reason, n]) => reason + " " + n + " 轮");
  return (
    <section aria-label="本次导入复盘" className="min-w-0 space-y-2 border-t border-line pt-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <h3 className="text-body font-semibold text-1">本次导入复盘</h3>
        <span className="text-2">完整清仓 {v.count} 轮{v.count > 0 && v.count < SMALL_SAMPLE && " · 样本少"}</span>
      </div>
      {v.count > 0 ? <>
        <dl className="grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] gap-x-2 rounded-lg bg-panel p-3">
          <div>
            <dt>净盈亏（元）</dt>
            <dd className={"num break-all text-xl font-semibold " + (hide ? "text-1" : tone(v.net))}>{hideIf(hide, moneySigned(v.net))}</dd>
          </div>
          <div>
            <dt>胜率</dt>
            <dd className="num text-xl font-semibold text-1">{ratePct(v.rate)}</dd>
          </div>
          <div className="col-span-2 mt-1 text-micro text-2">
            <dt className="sr-only">盈亏分布</dt>
            <dd>{v.wins} 胜 · {v.losses} 负 · {v.flat} 平。{v.rate == null ? "全部持平，无胜率。" : "胜率不计持平。"}</dd>
            {!hide && v.gain > 0 && v.loss < 0 && <dd className="mt-1">盈利合计 {moneySigned(v.gain)} 元 · 亏损合计 {moneySigned(v.loss)} 元</dd>}
          </div>
        </dl>
        <p className="text-micro leading-relaxed text-2">只算本次从买入到清仓的完整交易，已扣费用，不含现金分红。{v.estimated > 0 && `其中 ${v.estimated} 轮含估算费用。`}</p>
      </> : <p>没有在本次导入中完整买入并清仓的交易，暂不计算本批盈亏和胜率。</p>}
      {excluded.length > 0 && <p className="text-caption text-2">{excluded.join("、")}，未计入本次复盘。</p>}
      {v.unmatched > 0 && <p>另有 {v.unmatched} 条流水未匹配到 A 股股票交易，请在持仓页核对。</p>}
      {!hide && v.largest && v.count > 1 && (
        <div className="flex flex-wrap gap-x-2 gap-y-1 break-words">
          <span>单笔影响最大</span>
          <span className="font-medium text-1">{stockLabel(v.largest.name, v.largest.symbol)} · {v.largest.date} 入场</span>
          <span className={"num " + tone(v.largest.realized_pnl)}>{moneySigned(v.largest.realized_pnl)} 元</span>
          <span>其余 {v.count - 1} 轮合计 {moneySigned(v.withoutLargest)} 元</span>
        </div>
      )}
      {!!v.count && (
        <div>
          <Groups title="按持有天数" groups={v.periods} hide={hide} />
          <Groups title="按打法" groups={v.playbooks} hide={hide} />
          <Groups title="按规矩执行情况" groups={v.plans} hide={hide} />
          {!hide && editing ? <Annotate review={v} editing={editing} /> : v.pending.length > 0 && <p>可在交易记录中补充打法和执行情况。</p>}
        </div>
      )}
    </section>
  );
}
