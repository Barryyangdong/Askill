import type { InsightEvidence, MentorInsight } from "./mentor_insight.ts";
import type { MentorPlaybook } from "./mentor_playbook.ts";
import { readMarketThroughMentor, type MarketReadout } from "./mentor_market_readout.ts";
import { reviewMarketGroup, type ViewFact } from "./mentor_view_frames.ts";
import { buildCloseVerdict } from "./mentor_close_verdict.ts";

export interface CloseRuleApplication {
  ruleId:string;
  status:"observed"|"insufficient"|"conflicted";
  text:string;
  evidenceIds:string[];
}

type Rule = MentorPlaybook["rules"][number];
type Reading = Omit<CloseRuleApplication,"ruleId"|"evidenceIds"> & {facts:InsightEvidence[]};

function dailyReading(view:MentorInsight,rule:Rule):Reading {
  const facts = (...keys:string[]) => view.evidence.filter(e => e.kind==="market" && e.date===view.date && keys.some(k=>e.id.endsWith("/"+k)));
  if (rule.purpose==="theme") {
    const market=facts("theme-structure","themes");
    const window=view.marketWindow;
    const span=rule.window.sessions;
    const days=span ? window?.current.slice(-span).map(d=>d.date) : undefined;
    const topic=window?.themes.find(theme=>theme.days.some(d=>d.date===view.date && d.limitUp!==null));
    const latest=topic?.days.find(d=>d.date===view.date);
    const focus=latest && topic ? topic.name+"当天有 "+latest.limitUp+" 只涨停"+
      (latest.firstBoards!==null ? "，其中 "+latest.firstBoards+" 只为首板" : "")+
      (latest.previous!==null && latest.previous>0 && latest.continued!==null ? "。前一日涨停的 "+latest.previous+" 只里，"+(latest.continued===0?"没有一只续板":"有 "+latest.continued+" 只续板") : "")+"。" : "";
    if (topic && window) {
      const text=topic.days.map(d=>d.date+" 涨停 "+(d.limitUp===null?"未取得":d.limitUp+" 只")+
        (d.previous===null || d.continued===null?"，昨日样本与今日续板家数未完整取得":"，前一日 "+d.previous+" 只中 "+d.continued+" 只续板")).join("；");
      market.unshift({id:view.mentorId+"/market/"+view.date+"/playbook-theme-window",kind:"market",date:view.date,
        title:topic.name+"逐日涨停与续板",source:"本地定稿 · 同一题材标签的逐日统计",text:topic.name+"。"+text+"。"+window.note});
    }
    const missing=days?.filter(date=>!topic?.days.some(d=>d.date===date && d.limitUp!==null && d.previous!==null && d.continued!==null));
    if (!topic || !days?.length || days.length!==span || days.at(-1)!==view.date || missing?.length) {
      const gap=topic && missing?.length ? topic.name+"在 "+missing.join("、")+" 的涨停与续板家数未能完整核对。" :
        "要区分个股走强和题材持续带队，还缺同一题材连续各日的涨停与续板家数。";
      return {status:"insufficient",text:focus+gap+"单日的涨停数量只能说明当天的扩散。",facts:market};
    }
    const readings=days.map(date=>topic.days.find(d=>d.date===date)!);
    const prior=readings.at(-2);
    const delta=prior && latest ? (latest.limitUp??0)-(prior.limitUp??0) : null;
    const trend=delta===null ? "" : delta>0 ? "当天涨停家数比上一交易日多。" : delta<0 ? "当天涨停家数比上一交易日少。" : "涨停家数与上一交易日持平。";
    return {status:"observed",text:focus+trend+"把前排能否持续与同组是否跟上分开观察。这个标签的读数还不能单独给各方向排主次。",facts:market};
  }
  if (rule.purpose==="risk") {
    return {status:"insufficient",text:"昨日强势股的收盘反馈和炸板情况可核对风险环境。判断个股是否在分歧中得到承接，还缺带动个股当时的盘中价量和同组响应。",facts:facts("feedback","ladder","emotion")};
  }
  if (rule.purpose==="behavior") {
    const method=view.methodRules.find(m=>m.methodId===rule.id);
    if (method?.status==="matched") return {status:"observed",text:method.description+"今日读数满足观察条件，实际操作仍须由当时披露的记录核实。",
      facts:view.evidence.filter(e=>method.evidenceIds.includes(e.id))};
  }
  if (rule.purpose==="plan") return {status:"insufficient",text:"需要盘前已经写下的条件和盘中触发记录。只有收盘读数，还原不了当时为何等待或改变主意。",facts:[]};
  return {status:"insufficient",text:"当日缺少与这条打法对应的可核对记录。",facts:[]};
}

export function applyClosePlaybook(view:MentorInsight) {
  const marketFacts:ViewFact[]=view.evidence.filter(e=>e.kind==="market" && e.date===view.date).map(e=>({
    id:e.id,label:e.title,text:e.text,source:e.source,group:reviewMarketGroup(e.id.split("/").at(-1)!),
  }));
  const leadReading=readMarketThroughMentor(view.playbook,marketFacts);
  function observation(reading:MarketReadout):Reading {
    return {status:reading.level==="contested"?"conflicted":"insufficient",text:reading.summary+" "+reading.notice,
      facts:view.evidence.filter(e=>reading.factIds.includes(e.id))};
  }
  // A method developed from the archive is never represented as a literal quotation.
  for (const rule of view.playbook.rules) {
    const id=view.mentorId+"/playbook/"+rule.id;
    const date=[...rule.sources,...rule.checks.flatMap(c=>c.sources)].map(s=>s.date).sort().at(-1);
    if (!date) continue;
    const tested=rule.status==="tested";
    const label=tested?"已有留出案例核对":rule.reading?.basis==="secondary"?"二手资料整理":rule.status==="contested"?"有相反的历史记录":"本人资料提炼 · 待验证";
    const source=rule.sources.find(s=>s.role==="principle") ?? rule.sources[0];
    view.evidence.push({id,kind:"behavior",origin:"secondary",title:rule.title,date,
      source:"人物打法手册 · "+label,text:[rule.question,rule.logic,rule.limits,"观察窗口："+rule.window.label].join("\n"),
      url:source?.url,...(source?.archivePath && {archivePath:source.archivePath})});
    const counter=rule.checks.find(check=>check.result==="counter");
    const readout=rule.id===leadReading.ruleId ? leadReading : readMarketThroughMentor({...view.playbook,rules:[rule]},marketFacts);
    const reading:Reading=tested ? dailyReading(view,rule) : readout.factIds.length ? observation(readout) : {
      status:rule.status==="contested"?"conflicted":"insufficient",
      text:counter ? counter.observed+" 这一例限定了规则的适用范围，不能据此推断今天的操作。":"这条观察仍待独立案例检验，今天只保留为研究问题。",facts:[]};
    for (const fact of reading.facts) if (!view.evidence.some(e=>e.id===fact.id)) view.evidence.push(fact);
    view.playbookApplications.push({ruleId:rule.id,status:reading.status,text:reading.text,evidenceIds:[id,...reading.facts.map(f=>f.id)]});
  }
  const lead=view.playbookApplications.find(r=>r.ruleId===leadReading.ruleId && r.evidenceIds.length>1) ??
    view.playbookApplications.find(r=>r.status==="observed") ??
    view.playbookApplications.find(r=>r.evidenceIds.length>1) ?? view.playbookApplications[0];
  if (lead) {
    const rule=view.playbook.rules.find(r=>r.id===lead.ruleId)!;
    const readout=lead.ruleId===leadReading.ruleId ? leadReading : readMarketThroughMentor({...view.playbook,rules:[rule]},marketFacts);
    const verdict=buildCloseVerdict(rule,view.mentorId+"/playbook/"+rule.id,marketFacts,readout);
    if (verdict) {
      view.closeVerdict=verdict;
      if (view.version.startsWith("public-methods-") && rule.reading?.basis==="secondary") view.closeVoice="editorial";
      lead.evidenceIds=[...new Set([...lead.evidenceIds,...Object.values(verdict).flatMap(part=>part.evidenceIds)])];
    }
    view.reasoning={title:leadReading.ruleId===lead.ruleId ? leadReading.headline : view.playbook.rules.find(r=>r.id===lead.ruleId)!.question,text:lead.text,evidenceIds:lead.evidenceIds};
    view.observations.unshift(view.reasoning);
  } else {
    delete view.reasoning;
    view.gaps.unshift("截至所选时点，该人物尚无可应用的跨案例打法。当前只展示盘面事实和可追溯资料。");
  }
}
