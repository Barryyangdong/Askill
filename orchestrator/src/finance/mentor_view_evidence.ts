import type { MentorPlaybook } from "./mentor_playbook.ts";
import type { MentorMarketWindow } from "./mentor_market_window.ts";
import type { ViewFrame, ViewFact } from "./mentor_view_frames.ts";
import { factGroup, methodLevel, orderedReadings, type ReadoutLevel } from "./mentor_market_readout.ts";

// Legacy kinds are retained so pinned historical publications can be read verbatim.
export interface ViewEvidence {
  id: string; kind: "人物打法" | "本人自述" | "历史记录" | "二手整理" | "历史反例" | "盘面事实" | "待核发言";
  title: string; text: string; source: string; url?: string; archivePath?: string; ruleId?: string;
  group?:ViewFact["group"]; methodLevel?:ReadoutLevel;
}

export const ruleEvidenceId=(id:string)=>"playbook/"+id;
export const pathEvidenceId=(candidateId:string)=>candidateId+"/sessions";

export function viewpointEvidence(book: MentorPlaybook, frame: ViewFrame, window?: MentorMarketWindow): ViewEvidence[] {
  const facts:ViewEvidence[]=frame.facts.map(f=>({id:f.id,kind:"盘面事实",group:factGroup(f),title:f.label,text:f.text,source:f.source}));
  const evidence:ViewEvidence[]=orderedReadings(book,frame.facts).map(r=>({id:ruleEvidenceId(r.id),ruleId:r.id,
    kind:methodLevel(r)==="secondary"?"二手整理":"人物打法",methodLevel:methodLevel(r),
    title:r.title,text:[r.reading?.question ?? r.question,r.logic,r.limits,r.window.label].join("。"),
    source:"人物打法手册 · "+book.version,url:r.sources[0]?.url,archivePath:r.sources[0]?.archivePath}));
  for (const c of frame.candidates) {
    const series=window?.themes.find(t=>t.name===c.name);
    if (!series || series.days.at(-1)?.limitUp!==c.limitUp || !series.days.some(d=>d.limitUp!==null)) continue;
    const line=series.days.map(d=>d.date+"："+(d.limitUp===null?"缺题材定稿":
      "涨停 "+d.limitUp+" 只，首板 "+(d.firstBoards??"未知")+" 只，昨日组 "+(d.previous??"未知")+" 只，续板 "+(d.continued??"未知")+" 只")).join("；");
    facts.push({id:pathEvidenceId(c.id),kind:"盘面事实",group:"themes",title:c.name+" · 逐日接力",text:line,source:"同口径题材事件树 · 逐日收盘记录"});
  }
  return [...evidence,...facts];
}

// This compares only measured continuation, never the person's purported trades.
// A single different outcome in either cohort must not reverse the ordering.
export function continuityLeader(frame:ViewFrame, window:MentorMarketWindow|undefined, evidence:ViewEvidence[]) {
  if (!window || frame.kind!=="close" || frame.candidates.length<2 || !evidence.some(e=>e.ruleId==="theme-continuity" && e.methodLevel==="tested")) return;
  const dates=window.current.map(d=>d.date);
  if (dates.length!==3 || dates[2]!==frame.date) return;
  const candidates=frame.candidates.map(c=>{
    const days=window.themes.find(t=>t.name===c.name)?.days;
    if (!days || days.length!==3 || days[2].limitUp!==c.limitUp ||
      days.some((d,i)=>d.date!==dates[i] || d.limitUp===null || d.limitUp<=0)) return;
    const transitions=days.slice(1).map((d,i)=>{
      if (!d.previous || d.previous!==days[i].limitUp || d.continued===null || d.continued<0 || d.continued>d.previous) return;
      return {total:d.previous,continued:d.continued};
    });
    if (!transitions[0] || !transitions[1]) return;
    return {candidate:c,transitions:[transitions[0],transitions[1]]};
  });
  if (candidates.some(c=>!c)) return;
  const complete=candidates.filter(c=>!!c);
  return complete.find(c=>complete.every(peer=>c===peer || c.transitions.every((d,i)=>
    (d.continued-1)/d.total > (peer.transitions[i].continued+1)/peer.transitions[i].total
  )))?.candidate;
}
