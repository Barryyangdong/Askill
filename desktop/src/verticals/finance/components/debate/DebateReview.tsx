import { useMemo } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ledgerQuery } from "@/lib/query/personal";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { type Note } from "@/lib/notes";
import { type DebateView, type EvidenceMeta, evidenceCard, snapshotFromArchive } from "@/lib/debateModel";
import { beijingText } from "../../../../core/lib/beijingTime";
import { verdictLabel } from "@/lib/verdicts";
import { linkedConditions, favorLabel } from "./DebateObservation";

/** 只对齐来源明确且唯一的证据。同字段名的不同期财务数据、同类多条新闻都不能机械相减。 */
export function matchingEvidence(old:EvidenceMeta,current:Record<string,EvidenceMeta>) {
  if(!old?.script||!old.field||old.value==null)return undefined;
  const matches=Object.values(current).filter(x=>x.field===old.field && x.script===old.script && x.source===old.source &&
    x.value!=null && (x.period===old.period || (old.script==="tx_quote" && !!x.period && !!old.period)));
  return matches.length===1?matches[0]:undefined;
}

export function DebateReview({symbol,notes,current}:{symbol:string;notes:Note[];current?:DebateView}) {
  const ledger=useQuery(ledgerQuery);
  const {on:hide}=usePrivacyMode();
  const prior=useMemo(()=>{
    const same=notes.filter(n=>n.kind==="多空辩论" && n.title===`多空辩论 · ${symbol}` && (!n.symbol||n.symbol===symbol)).sort((a,b)=>b.ts-a.ts);
    const index=current?.session?same.findIndex(n=>n.content.trimEnd().endsWith(`<!-- run:${current.session} -->`)):-1;
    for(const note of same.slice(index+1)){
      if(!note.content.includes("## 综合判断"))continue;
      const before=snapshotFromArchive(symbol,note.content);
      if(!before.id||!Array.isArray(before.verdict?.watch)||!before.verdict.watch.length)return;
      return {note,before};
    }
  },[symbol,notes,current?.session]);
  if(!prior||hide)return null;
  const {note,before}=prior;
  const watch=before.verdict!.watch;
  const rows=ledger.data?.records.criterion??[];
  const valid=!!ledger.data&&!ledger.isError&&!ledger.data.issues?.criterion?.length;
  const links=watch.map((_,i)=>linkedConditions(rows,symbol,before.id!,i)[0]);
  const tracked=links.filter(Boolean);
  const confirmed=tracked.filter(r=>r?.status==="met"||r?.status==="broken");
  return <section className="panel p-3 text-caption" aria-label="上次分歧跟踪">
    <div className="mb-2 flex flex-wrap items-center gap-3">
      <h3 className="text-body font-medium text-1">上次分歧 · {beijingText(note.ts,"datetime")}</h3>
      <span className="num text-3">{valid?`采纳 ${tracked.length}/${watch.length} · 完成核验 ${confirmed.length}/${tracked.length||"—"}`:"观察记录未核实"}</span>
      <Link className="ml-auto underline" to={`/notes?id=${encodeURIComponent(note.id)}`}>查看原文 →</Link>
    </div>
    {watch.map((w,i)=>{
      const item=links[i];
      const old=(Array.isArray(w.ev)?w.ev:[]).map(id=>before.evidence?.[id]).filter((x):x is EvidenceMeta=>!!x);
      return <div key={i} className="grid gap-2 border-t border-line py-2 md:grid-cols-[1.25fr_1fr_1fr]">
        <div className="min-w-0 break-words"><p className="text-1">{w.what}</p><span className="text-3">{w.metric} {w.threshold} · {favorLabel(w.favors)}</span></div>
        {item&&valid?<Link className="break-words text-2" to={`/observations?id=${encodeURIComponent(item.id)}`}>{item.first_hit?"曾触达 · ":""}{verdictLabel(item.type,item.status)} {String(item.judged_at||item.due||"")} ↗</Link>:<span className="text-3">{valid?"尚未采纳":"待核实"}</span>}
        <div className="break-words text-2">{old.length?old.map((ev,j)=>{
          const next=current?matchingEvidence(ev,current.evidence):null;
          return <p key={j}>{evidenceCard(ev)?.title}{current&&` → ${next?evidenceCard(next)?.title:"本轮缺同口径引用"}`}</p>;
        }):"上次未附可对照的证据"}</div>
      </div>;
    })}
  </section>;
}
