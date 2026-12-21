/**
 * 守规矩了吗 · 页底：以前手写的「我的打法」（内部叫 mode_card）只读查看。
 * 「我的打法」页签 2026-12-21 删掉了（打法定成规矩去「模式」），旧数据不删：有的人在这里还能看到原文和按版本分段的统计。
 * 成交标注里的「打法」下拉照旧（分析页按打法分段还在用）。
 */
import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";
import { pctSigned, rateDelta, ratePct, tone, type ModeCardPerf, type Modes } from "@/lib/journal";

const TEXT_FIELDS = [
  ["setup", "什么情况下做"], ["entry", "怎么进"], ["exit", "怎么出"], ["sizing", "仓位"], ["phase", "适用的情绪阶段"],
] as const;

function CardView({ c, minPer }: { c: ModeCardPerf; minPer: number }) {
  const cmp = c.latest_vs_prev;
  const latest = c.by_version.at(-1);
  return (
    <div className="rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <b>{c.name}</b>
        <span className="rounded bg-muted px-1.5 py-0.5 text-micro">{c.playbook}</span>
        <span className="text-muted-foreground">{c.version_count} 个版本 · 对上 {c.matched_trades} 笔</span>
      </div>
      {latest && <dl className="mt-2 grid gap-1 text-caption sm:grid-cols-2">
        {TEXT_FIELDS.filter(([k]) => latest[k]).map(([k, label]) => <div key={k}><dt className="text-3">{label}</dt><dd className="whitespace-pre-wrap text-1">{latest[k]}</dd></div>)}
      </dl>}
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[520px] text-xs tabular-nums">
          <thead>
            <tr className="border-b border-border text-micro text-muted-foreground">
              {["版本", "生效", "打法", "笔数", "胜率", "中位", "改了什么"].map((h, i) => (
                <th key={h} className={cn("px-2 py-1.5 font-normal", i >= 3 && i <= 5 ? "text-right" : "text-left")}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {c.by_version.map((v) => (
              <tr key={v.version} className="border-b border-border/40 align-top last:border-0">
                <td className="px-2 py-1.5">v{v.version}</td>
                <td className="whitespace-nowrap px-2 py-1.5 text-muted-foreground">{v.since}</td>
                <td className="px-2 py-1.5 text-muted-foreground">{v.playbook}</td>
                <td className={cn("px-2 py-1.5 text-right", v.enough ? "font-semibold" : "text-3")}>{v.trades}{!v.enough && "*"}</td>
                <td className="px-2 py-1.5 text-right">{ratePct(v.win_rate)}</td>
                <td className={cn("px-2 py-1.5 text-right", tone(v.median_pct))}>{pctSigned(v.median_pct)}</td>
                <td className="px-2 py-1.5 text-micro text-muted-foreground">{v.changes}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {c.by_version.some((v) => !v.enough) && <p className="mt-1 text-micro text-warning">* 不到 {minPer} 笔（或历史没载全），这个版本的读数单看没意义，也不拿来比较。</p>}
      {c.compare_blocked && <p className="mt-1 text-micro text-warning">版本样本不够或历史不完整，<b>暂不比较</b>：3 笔对 12 笔的「变差了」没有意义。</p>}
      {cmp && (
        <p className="mt-1 text-xs">
          v{cmp.from_version} → v{cmp.to_version}：胜率 <b className={tone(cmp.win_rate_delta)}>{rateDelta(cmp.win_rate_delta)}</b>，
          中位收益 <b className={tone(cmp.median_delta)}>{pctSigned(cmp.median_delta)}</b>
          <span className="ml-1 text-micro text-muted-foreground">（你自己的历史统计，不是对下一笔的预测）</span>
        </p>
      )}
      {c.before_card && c.before_card.trades > 0 && (
        <p className="mt-1 text-micro text-muted-foreground">
          另有 {c.before_card.trades} 笔发生在写下这条打法之前（胜率 {ratePct(c.before_card.win_rate)}、中位 {pctSigned(c.before_card.median_pct)}），<b>不进任何版本</b>：否则等于拿现在的规则评价更早的操作。
        </p>
      )}
    </div>
  );
}

export function OldModes({ modes }: { modes: Modes }) {
  if (!modes.available || !modes.cards.length) return null;
  return (
    <section aria-label="以前手写的打法" className="panel px-4 py-3">
      <details>
        <summary className="cursor-pointer text-body text-2">你以前手写过 {modes.cards.length} 套打法<span className="ml-2 text-caption text-3">只读</span></summary>
        <div className="mt-3 space-y-3">
          {modes.truncated && <p role="status" className="text-micro text-warning">只载入了最近一部分交易，历史样本不完整，暂停版本比较。</p>}
          {modes.cards.map((c) => <CardView key={c.id} c={c} minPer={modes.min_per_version} />)}
        </div>
      </details>
      <p className="mt-2 text-caption text-3">想让程序按一套规矩每天记下计划？<Link className="link" to="/modes">去定成模式</Link></p>
    </section>
  );
}
