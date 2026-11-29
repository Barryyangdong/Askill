import type { PlaybookRule, PlaybookSource } from "./mentor_playbook.ts";
import type { MentorCase, MentorPack } from "./mentors.ts";
import { anchorsQuote } from "./mentor_pack_evidence.ts";
import { matchingRuleCases, ruleDescription } from "./mentor_method_rules.ts";
import { archiveMeasurements } from "./mentor_case_comparison.ts";

export interface LedgerReview { splitDay: string; publicationDay: string; url: string }
const choice = {open:"次日新开标的",no_open:"次日未见新开标的",unknown:"资料未核定次日新开动作"};

/** A chronological replay of the pack's pre-existing, editorially chosen metrics.
 * Samples used as examples in the pack are excluded from the later review period.
 * Publication of the underlying ledger can lag its last trading date by months.
 */
export function measuredPlaybookRules(pack: MentorPack, review: LedgerReview, cutoff: number): PlaybookRule[] {
  if (!(Date.parse(review.publicationDay+"T23:59:59.999+08:00") <= cutoff)) return [];
  const cases=pack.cases.filter(c=>c.date<review.publicationDay && c.nextDate<=review.publicationDay &&
    c.reveal.sourcePosts?.some(p=>p.url===review.url));
  const result:PlaybookRule[]=[];
  for (const method of pack.methods) {
    const condition=method.rule;
    const anchor=pack.quotes.find(q=>anchorsQuote(method,q));
    if (!condition || !anchor || anchor.date.slice(0,10)>=review.splitDay) continue;
    const cohort=matchingRuleCases(cases,condition).sort((a,b)=>a.date.localeCompare(b.date));
    const training=cohort.filter(c=>c.nextDate<review.splitDay && c.reveal.action!=="unknown");
    if (new Set(training.map(c=>c.date)).size<2) continue;
    const label=ruleDescription(condition);
    const source = (c:MentorCase):PlaybookSource => ({
      date:c.nextDate,title:c.date+" 收盘后的次日交割记录",url:review.url,
      role:c.reveal.action!=="unknown" && c.reveal.action!==condition.expected?"counter":"action",text:c.reveal.summary,
    });
    const first=training[0];
    const other=training.find(c=>c.date!==first.date && c.reveal.action!==first.reveal.action) ?? training.find(c=>c.date!==first.date)!;
    const sources:PlaybookSource[]=[{date:anchor.date,title:anchor.source,text:anchor.text.slice(0,320),url:anchor.url,
      role:"principle",...(anchor.archivePath && {archivePath:anchor.archivePath})},source(first),source(other)];
    const examples=new Set([method.support?.caseId,method.counter?.caseId]);
    const checks=cohort.filter(c=>c.date>=review.splitDay && !examples.has(c.id)).map(c=>{
      const measurement=condition.input==="position"?c.positionPct:archiveMeasurements(c)[condition.input];
      return {date:c.date,question:label+"，收盘读数 "+measurement!.toFixed(2)+"%，次日是否新开标的？",
        expected:choice[condition.expected],observed:c.reveal.summary,
        result:c.reveal.action==="unknown"?"unknown" as const:c.reveal.action===condition.expected?"supported" as const:"counter" as const,
        sources:[source(c)]};
    });
    const contested=checks.some(c=>c.result==="counter") || training.some(c=>c.reveal.action!==condition.expected);
    result.push({id:method.id,title:method.title,question:method.trigger,logic:method.principle,
      limits:method.limits+" "+label+"是整理者设置的复核门槛。留段核对不代表独立盲测或盈利概率。",
      purpose:"behavior",window:{label:"当日收盘至下一交易日，核对已披露的实际动作",sessions:2},
      sources,checks,status:contested?"contested":checks.some(c=>c.result==="supported")?"tested":"candidate"});
  }
  return result;
}
