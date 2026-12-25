/**
 * 上一场辩论的观察点，现在到没到。放在个股辩论页最上面：回来的人先看到「上次说要盯的，结果怎样」，再决定要不要再辩一场。
 * 到没到由程序拿下一个交易日的公开读数逐条核对（lib/debateFollowup.ts），不调模型、不读持仓成交；认不出的写明要自己看。
 */
import "./debate.css";
import { useMemo, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { dataDayOf, followupSummary, outcomeLabel, type Outcome } from "@/lib/debateFollowup";
import { floatCapOf, leanOf, snapshotFromArchive, type DebateSnapshot, type DebateView, type VerdictWatch } from "@/lib/debateModel";
import type { Note } from "@/lib/notes";
import { ledgerQuery } from "@/lib/query/personal";
import { verdictLabel } from "@/lib/verdicts";
import { beijingText } from "../../../../core/lib/beijingTime";
import { linkedConditions } from "./DebateObservation";
import { useWatchOutcomes } from "./useWatchOutcomes";

const SIDE_TEXT = { pro: "达到则支持多方", con: "达到则支持空方", neutral: "方向待确认" } as const;

/** 这只票更早的一场、带观察点的辩论（正在显示某一场时，找它之前的那场） */
export function priorDebate(notes: readonly Note[], symbol: string, currentSession?: string): { note: Note; before: DebateSnapshot } | undefined {
  const same = notes.filter(n => n.kind === "多空辩论" && n.title === `多空辩论 · ${symbol}` && (!n.symbol || n.symbol === symbol)).sort((a, b) => b.ts - a.ts);
  const index = currentSession ? same.findIndex(n => n.content.trimEnd().endsWith(`<!-- run:${currentSession} -->`)) : -1;
  for (const note of same.slice(index + 1)) {
    if (!note.content.includes("## 综合判断")) continue;
    const before = snapshotFromArchive(symbol, note.content);
    if (!before.id || !Array.isArray(before.verdict?.watch) || !before.verdict.watch.length) return undefined;
    return { note, before };
  }
  return undefined;
}

/** 核对结果的一行字：「12-24 收盘 8.31% · 到了，支持空方」；盘中有读数写「12-24 盘中 10:32 +3.2%」，给不出数的写为什么 */
export function OutcomeLine({ o, favors }: { o: Outcome; favors: VerdictWatch["favors"] }) {
  const tone = o.state === "met" ? (favors === "pro" ? "pro" : favors === "con" ? "con" : "met") : o.state;
  const md = "day" in o ? o.day.slice(5) : "";
  const detail = o.state === "manual" || o.state === "missing" ? o.why
    : o.state === "waiting" ? "下一个交易日的读数还没出来"
    : o.state === "live" ? (o.reading === null ? o.why : `${md} 盘中 ${o.reading}`)
    : `${md} 收盘 ${o.reading}${o.note ? `（${o.note}）` : ""}`;
  return <p className="dbt-fu-line"><span className="dbt-fu-chip" data-state={tone}>{outcomeLabel(o, favors)}</span><span className="dbt-fu-detail num">{detail}</span></p>;
}

/** 逐条列出（纯展示：读数由上层取好传进来）。`outcomes` 为空 = 这一场没有程序核对得了的条目，或还在取读数（`pending`） */
export function FollowupList({ watch, outcomes, links, pending }: { watch: readonly VerdictWatch[]; outcomes: readonly Outcome[] | null; links?: readonly (ReactNode | undefined)[]; pending?: boolean }) {
  return <ul className="dbt-fu-list">{watch.map((w, i) => {
    const target = [w.metric, w.threshold].filter(Boolean).join(" ");
    const o = outcomes?.[i];
    // 还在等下一个交易日的、整场都核对不了的，不逐条重复同一句话，上面汇总那一句说过了
    const waiting = o ? o.state === "waiting" : !pending;
    return <li key={i} className="dbt-fu-row" data-plain={waiting || undefined}>
      <div className="min-w-0">
        <p className="dbt-fu-what">{w.what}</p>
        <p className="dbt-fu-target">{target && <span className="num">{target}</span>}<span>{SIDE_TEXT[w.favors]}</span>{links?.[i]}</p>
      </div>
      {waiting ? null : o ? <OutcomeLine o={o} favors={w.favors} /> : <p className="dbt-fu-line"><span className="dbt-fu-detail">正在拿读数核对…</span></p>}
    </li>;
  })}</ul>;
}

export function DebateFollowup({ symbol, notes, current }: { symbol: string; notes: Note[]; current?: DebateView }) {
  const ledger = useQuery(ledgerQuery);
  const { on: hide } = usePrivacyMode();
  const prior = useMemo(() => priorDebate(notes, symbol, current?.session), [symbol, notes, current?.session]);
  const watch = useMemo(() => (prior?.before.verdict?.watch ?? []).map(w => ({ ...w, favors: w.favors === "pro" || w.favors === "con" ? w.favors : "neutral" as const })), [prior]);
  // 老记录没存数据日：按保存时刻推（开盘前辩的用的是前一天的数据）
  const asOf = prior ? dataDayOf(prior.before.as_of, prior.note.ts) : undefined;
  const { outcomes, day, loading } = useWatchOutcomes(symbol, asOf, watch, { price: prior?.before.as_of_value, floatCap: floatCapOf(prior?.before.as_of_also) });
  if (!prior) return null;
  const { note, before } = prior;
  const lean = leanOf(before.verdict?.lean);
  // 观察条件是自己的记录：隐私模式下不带出来
  const rows = !hide && ledger.data && !ledger.isError && !ledger.data.issues?.criterion?.length ? ledger.data.records.criterion ?? [] : [];
  const links = watch.map((_, i) => {
    const item = linkedConditions(rows, symbol, before.id!, i)[0];
    return item ? <Link key="c" className="dbt-fu-link" to={`/observations?id=${encodeURIComponent(item.id)}`}>已加进观察条件 · {item.status === "pending" && item.first_hit ? "已触达待复核" : verdictLabel(item.type, item.status)}</Link> : undefined;
  });
  // 一条都核对不了、也没到核对日：只说明，不占一整块
  const summary = outcomes ? followupSummary(outcomes, watch) : loading ? "正在拿读数核对…" : `这 ${watch.length} 条的写法程序核对不了，要自己对着盘面看`;
  return <section className="dbt-fu" aria-label="上一场的观察点">
    <header className="dbt-fu-head">
      <h3>上一场的观察点</h3>
      <span className="dbt-fu-meta">{beijingText(note.ts, "md-time")} 辩的{lean ? `，当时${lean.label}` : ""}</span>
      <Link className="dbt-fu-open" to={`/notes?id=${encodeURIComponent(note.id)}`}>看那一场</Link>
    </header>
    <p className="dbt-fu-sum">{summary}</p>
    <FollowupList watch={watch} outcomes={outcomes} links={links} pending={loading} />
    {(outcomes || loading) && <p className="dbt-fu-foot">{day ? `程序按 ${day.slice(5)} 的公开读数核对` : "程序按下一个交易日的公开读数核对"}，只说条件到没到，不是买卖建议。</p>}
  </section>;
}
