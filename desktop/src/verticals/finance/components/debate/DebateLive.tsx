/**
 * 进行中：把等待变成看点。顶上一条阶段线（不是耗时表），下面两栏实时摆出双方已经写出来的论点；
 * 质询出来了就在被质疑的那条下面写明「空方质疑了这一条」，回应里撤回的划掉。
 * 数据来自现有的事件流（状态 + 正文预览），不改协议。
 */
import "./debate.css";
import { Check, Square } from "lucide-react";

import { Button } from "@/components/ui/Button";
import {
  challengeOf, elapsedText, liveHeadline, openingPoints, phasesFor, selfChanges, stripVerdictBlock, dropCites, type Side,
} from "@/lib/debateModel";

export interface LiveStage { id: string; label: string; status: "pending" | "running" | "done" | "failed" | "cancelled"; text: string; error?: string }

const SIDE_NAME: Record<Side, string> = { pro: "多方", con: "空方" };
const STAGE_OF: Record<Side, { open: string; rebut: string; reply: string }> = {
  pro: { open: "bull", rebut: "bull_rebut", reply: "bull_reply" },
  con: { open: "bear", rebut: "bear_rebut", reply: "bear_reply" },
};

/** 阶段线：准备资料 → 立论 → 互相质询 → 回应与修正 → 综合判断 */
export function PhaseLine({ stages, dossierReady }: { stages: LiveStage[]; dossierReady: boolean }) {
  const phases = phasesFor(stages.map(s => s.id));
  const stateOf = (p: (typeof phases)[number]) => {
    if (p.key === "prepare") return dossierReady ? "done" : "running";
    const own = stages.filter(s => (p.stages as readonly string[]).includes(s.id));
    if (own.length && own.every(s => s.status === "done")) return "done";
    if (own.some(s => s.status === "running")) return "running";
    if (own.some(s => s.status === "failed" || s.status === "cancelled")) return "failed";
    return "pending";
  };
  return <ol className="dbt-phases" aria-label="辩论进度">
    {phases.map(p => { const st = stateOf(p); return <li key={p.key} data-state={st} aria-current={st === "running" ? "step" : undefined}>
      <span className="dbt-phase-dot">{st === "done" && <Check aria-hidden strokeWidth={2.25} />}</span>
      <span className="dbt-phase-label">{p.label}</span>
    </li>; })}
  </ol>;
}

function LiveColumn({ side, stages }: { side: Side; stages: LiveStage[] }) {
  const ids = STAGE_OF[side];
  const other: Side = side === "pro" ? "con" : "pro";
  const open = stages.find(s => s.id === ids.open);
  const points = open ? openingPoints(open.text) : [];
  // 对方的质询打的是我方哪一条；我方自己在质询 / 回应里改了哪条
  const challenged = challengeOf(stages.find(s => s.id === STAGE_OF[other].rebut)?.text ?? "");
  const changes = [...selfChanges(stages.find(s => s.id === ids.rebut)?.text ?? ""), ...selfChanges(stages.find(s => s.id === ids.reply)?.text ?? "")];
  const changeOf = (n: number) => changes.filter(c => c.n === n).at(-1);
  const writing = open?.status === "running";
  const plain = open && !points.length ? dropCites(stripVerdictBlock(open.text).replace(/^#+\s.*$/gm, "")).trim() : "";
  return <div className="dbt-live-side" data-side={side}>
    <h4 className="dbt-side-head"><span className="dbt-side-dot" data-side={side} />{SIDE_NAME[side]}<span className="dbt-side-sum">{!open || open.status === "pending" ? "等待开始" : writing ? "正在立论…" : open.status === "done" ? `${points.length || ""}${points.length ? " 条论点" : "立论完成"}` : "没完成"}</span></h4>
    {points.length > 0 ? <ol className="dbt-points">{points.map(p => {
      const ch = changeOf(p.n);
      const hit = challenged?.target === p.n;
      const status = ch?.change === "撤回" ? "refuted" : ch?.change === "缩小" ? "revised" : "stands";
      return <li key={p.n} className="dbt-point dbt-enter" data-status={status} data-challenged={hit || undefined}>
        <div className="dbt-point-head">
          <span className="dbt-point-n num">{p.n}</span>
          {status === "refuted" ? <del className="dbt-point-title">{p.title}</del> : <strong className="dbt-point-title">{p.title}</strong>}
          {ch && <span className="dbt-status" data-status={status}>{ch.change === "撤回" ? "已撤回" : ch.change === "缩小" ? "已缩小" : "维持"}</span>}
        </div>
        <p className="dbt-point-basis">{dropCites(p.basis)}</p>
        {hit && <p className="dbt-point-rebuttal dbt-enter"><span>{SIDE_NAME[other]}质疑了这一条{challenged.text ? `：${dropCites(challenged.text).slice(0, 70)}` : ""}</span></p>}
      </li>;
    })}</ol>
      : plain ? <p className="dbt-live-plain">{plain.slice(0, 220)}{plain.length > 220 ? "…" : ""}</p>
      : writing || !open || open.status === "pending" ? <div className="dbt-skeleton" aria-hidden><i /><i /><i /></div>
      : <p className="dbt-empty">{open.error ? "这一方没完成立论" : "没有返回正文"}</p>}
  </div>;
}

export function DebateLive({ name, symbol, stages, dossierReady, dossier, startedAt, now, quiet, onStop, depthLabel }: {
  name?: string; symbol: string; stages: LiveStage[]; dossierReady: boolean;
  /** 资料取到哪了（取数阶段） */
  dossier: { title: string; ok: boolean }[];
  startedAt: number; now: number;
  /** 太久没收到后台更新 */
  quiet?: boolean;
  onStop?: () => void;
  depthLabel?: string;
}) {
  const headline = liveHeadline(stages, dossierReady);
  const referee = stages.find(s => s.id === "referee");
  return <section className="dbt-live" aria-label="辩论进行中" aria-busy="true">
    <header className="dbt-hero-head">
      <div className="min-w-0">
        <span className="dbt-hero-name">{name || symbol}</span>{name && <span className="dbt-hero-code num">{symbol}</span>}
        <span className="dbt-hero-meta">{depthLabel ? `${depthLabel} · ` : ""}已用 <span className="num">{elapsedText(now - startedAt)}</span>{quiet ? " · 暂时没收到后台更新，还在等" : ""}</span>
      </div>
      {onStop && <Button size="sm" variant="ghost" onClick={onStop} icon={<Square strokeWidth={1.75} />}>中止</Button>}
    </header>
    <PhaseLine stages={stages} dossierReady={dossierReady} />
    <p className="dbt-live-now" role="status" aria-live="polite">{headline}</p>
    {!dossierReady && dossier.length > 0 && <p className="dbt-live-dossier">已取到 <span className="num">{dossier.filter(d => d.ok).length}</span> 类：{dossier.filter(d => d.ok).map(d => d.title).join("、")}{dossier.some(d => !d.ok) && <>；没取到：{dossier.filter(d => !d.ok).map(d => d.title).join("、")}</>}</p>}
    <div className="dbt-sides dbt-live-sides">
      <LiveColumn side="pro" stages={stages} />
      <LiveColumn side="con" stages={stages} />
    </div>
    {referee?.status === "running" && <div className="dbt-live-referee dbt-enter"><span className="dbt-pulse" aria-hidden />正在综合判断：权衡哪条被驳倒、哪条立住，写成立和作废的条件、接下来盯什么</div>}
  </section>;
}
