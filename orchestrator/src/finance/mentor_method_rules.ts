import type { MentorPack, MentorCase } from "./mentors.ts";
import { caseDisclosureDay, packEvidenceAtClose } from "./mentor_pack_evidence.ts";
import { archiveMeasurements } from "./mentor_case_comparison.ts";

export type RuleStatus = "matched" | "not_matched" | "unknown";
type Method = MentorPack["methods"][number];
type Rule = NonNullable<Method["rule"]>;
type Inputs = Record<Rule["input"], number|null>;
const metricNames = {breadth:"上涨家数占涨跌家数",premium:"昨日近涨停组平均涨幅",position:"收盘仓位"};
const missing = {breadth:"缺少当日涨跌家数。",premium:"缺少昨日近涨停组平均涨幅；今日涨停股中位数与历史平均值口径不同。",position:"缺少该人物的当日收盘仓位。"};
const operators = {lt:"低于",lte:"不超过",gt:"高于",gte:"至少"};

export function ruleDescription(rule:Rule) {
  return metricNames[rule.input]+operators[rule.op]+rule.threshold+"%";
}

export function evaluateMethodRule(rule:Rule, inputs:Inputs):RuleStatus {
  const value=inputs[rule.input];
  if (value===null) return "unknown";
  const met = {lt:value<rule.threshold,lte:value<=rule.threshold,gt:value>rule.threshold,gte:value>=rule.threshold};
  return met[rule.op] ? "matched" : "not_matched";
}

export function matchingRuleCases(cases:MentorCase[],rule:Rule,asOf?:string) {
  return cases.filter(c=>c.evidenceType!=="author_post" && (!asOf || caseDisclosureDay(c)<=asOf) &&
    evaluateMethodRule(rule,{...archiveMeasurements(c),position:c.positionPct})==="matched");
}

export function methodCounts(pack:MentorPack, methodId:string, asOf?:string) {
  const rule=pack.methods.find(m=>m.id===methodId)?.rule;
  if (!rule) return undefined;
  const rows=matchingRuleCases(pack.cases,rule,asOf);
  const known=rows.filter(c=>c.reveal.action!=="unknown");
  const support=known.filter(c=>c.reveal.action===rule.expected).length;
  return {total:rows.length,known:known.length,support,counter:known.length-support};
}

export function buildMethodReadings(pack:MentorPack,date:string,inputs:Inputs,evidence:{breadth?:string;premium?:string;position?:string}) {
  return pack.methods.flatMap(method=>{
    const rule=method.rule;
    if (!rule || !packEvidenceAtClose(method.quoteDate,date)) return [];
    const status=evaluateMethodRule(rule,inputs);
    const id=evidence[rule.input];
    return [{methodId:method.id,title:method.title,status,description:ruleDescription(rule)+"。"+(status==="unknown" ? missing[rule.input] : ""),evidenceIds:id && status!=="unknown" ? [id] : []}];
  });
}
