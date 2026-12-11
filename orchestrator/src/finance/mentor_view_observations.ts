import { sha256Text } from "../fsutil.ts";
import { ServiceError, type ServiceContext } from "../service.ts";
import { userStore } from "../user_store.ts";
import { jsonText, readJsonDoc, updateJsonDoc } from "./mentor_store.ts";
import { archivedIntradayFrames, type ViewCandidate, type ViewFrame } from "./mentor_view_frames.ts";
import type { ViewEvidence } from "./mentor_view_evidence.ts";
import type { MentorPlaybook } from "./mentor_playbook.ts";
import type { MentorMarketWindow } from "./mentor_market_window.ts";
import type { MarketReadout } from "./mentor_market_readout.ts";

export interface Direction {
  id: string; theme: string; role: string; rank: "主攻观察" | "备选" | "等待" | "回避";
  play: string; trigger: string; cancel: string; samples: string[]; evidenceIds: string[];
  check: { kind: "fixed-group" | "close-count"; candidateId:string; membershipId: string; base: number | null;
    rule?:"front"|"sustain"|"breadth"; frontCode?:string };
}
export interface Viewpoint {
  id: string; basis: string; runtime: string; frameId: string; date: string; asOf: string; mentorId: string; mentorName: string;
  mode: "rules" | "ai"; stance: string; headline: string; summary: string; notice: string; change: string; generatedAt:string;
  directions: Direction[]; evidence: ViewEvidence[]; evidenceIds:string[];
  playbook?: MentorPlaybook; marketWindow?: MentorMarketWindow; readout?:MarketReadout;
}
type Watch = Pick<Viewpoint,"mentorId"|"mentorName"|"frameId"|"date"|"asOf"> &
  Pick<Direction,"theme"|"role"|"play"|"trigger"|"cancel"|"check"> & {id:string; viewId:string; directionId:string; checks?:Check[]};
type Check={frameId:string;date:string;asOf:string;status:string;reason:string};

/** 观点按天一份文档：种类 `mentor-viewpoint`，编号 `<人物>/<日期>` */
const VIEWPOINT="mentor-viewpoint";
const versionsKey=(mentorId:string, date:string)=>`${mentorId}/${date}`;
export async function versions(ctx:ServiceContext, mentorId:string, date:string):Promise<Viewpoint[]> {
  return await readJsonDoc<Viewpoint[]>(ctx,VIEWPOINT,versionsKey(mentorId,date)) ?? [];
}
export function saveVersion(ctx:ServiceContext, v:Viewpoint):Promise<Viewpoint> {
  return updateJsonDoc<Viewpoint[],Viewpoint>(ctx,VIEWPOINT,versionsKey(v.mentorId,v.date),(cur)=>{
    const all=cur ?? [];
    const existing=all.find(row=>row.id===v.id);
    if (existing) return {result:existing};
    return {value:[...all,v],result:v};
  });
}
export function directionConditions(candidate: ViewCandidate, kind:ViewFrame["kind"], role:string) {
  if (kind==="close") return {
    check:{kind:"close-count" as const,candidateId:candidate.id,membershipId:candidate.membershipId,base:candidate.limitUp},
    trigger:"后续收盘的同口径题材涨停样本数多于本次；再核对代表股表现。",
    cancel:"后续收盘的同口径题材涨停样本数少于本次；缺题材数据时保留待核。",
  };
  const group={kind:"fixed-group" as const,candidateId:candidate.id,membershipId:candidate.membershipId,base:candidate.numerator};
  if (role==="前排核心待核" && candidate.frontCode && typeof candidate.frontAtLimit==="boolean") return {
    check:{...group,rule:"front" as const,frontCode:candidate.frontCode},
    trigger:"固定组报价齐全，高度居首的原观察股处于涨停价，且同组过半上涨。成交可行性仍需单独核实。",
    cancel:"原前排样本离开涨停价，且同组上涨不超过半数，两项同截面出现即撤销。",
  };
  if (role==="同组跟随") return {
    check:{...group,rule:"sustain" as const},
    trigger:"连续两个可比的完整截面，同一组上涨家数均过半，再核对跟随持续性。",
    cancel:"后续完整截面中上涨家数不足半数，群体持续跟随条件失效。",
  };
  return {
    check:{...group,rule:"breadth" as const},
    trigger:"下个有效截面，固定观察组报价齐全且上涨家数过半；角色与承接还需核实。",
    cancel:"后续有效截面中，同一完整观察组上涨家数不足半数，撤销群体跟随假设。",
  };
}

function evaluate(w:Watch, frame:ViewFrame, previous:ViewFrame|undefined) {
  const c=frame.candidates.find(c=>c.id===w.check.candidateId);
  if (w.check.kind==="close-count" && (frame.kind!=="close" || frame.date===w.date))
    return {status:"待确认",reason:"等待后续收盘核验同口径题材样本。"};
  if (w.check.kind==="fixed-group" && frame.date>w.date)
    return {status:"到期待复核",reason:"该观察只覆盖建档当日的盘中固定组。"};
  if (!c) return {status:"数据不足",reason:"该截面缺少同题材的可核对样本。"};
  if (w.check.kind==="close-count") {
    if (c.limitUp===null || w.check.base===null) return {status:"数据不足",reason:"收盘涨停样本数缺失。"};
    return {status:c.limitUp>w.check.base?"条件满足":c.limitUp<w.check.base?"条件失效":"待确认",
      reason:`收盘涨停样本由 ${w.check.base} 只变为 ${c.limitUp} 只。只核对本次方向的样本变化。`};
  }
  if (frame.kind!=="intraday" || c.membershipId!==w.check.membershipId || c.denominator!==c.expected || !c.denominator || c.numerator===null)
    return {status:"数据不足",reason:"固定组成员或有效报价与原条件不一致。"};
  const balance=c.numerator*2-c.denominator;
  if (w.check.rule==="front") {
    if (c.frontCode!==w.check.frontCode || typeof c.frontAtLimit!=="boolean")
      return {status:"数据不足",reason:"缺少同一前排样本当时的涨停价状态。"};
    const status=c.frontAtLimit && balance>0?"条件满足":!c.frontAtLimit && balance<=0?"条件失效":"待确认";
    return {status,reason:`原前排样本此刻${c.frontAtLimit?"处于":"未在"}涨停价，同组 ${c.numerator}/${c.denominator} 只上涨。`};
  }
  if (w.check.rule==="sustain" && balance>0) {
    const p=previous?.candidates.find(row=>row.id===w.check.candidateId);
    if (!p || p.membershipId!==c.membershipId || !p.denominator || p.expected!==p.denominator || p.numerator===null)
      return {status:"数据不足",reason:"本帧上涨过半，上个同组完整截面不足，连续性待核。"};
    return {status:p.numerator*2>p.denominator?"条件满足":"待确认",
      reason:`相邻两个有效截面的同组上涨分别为 ${p.numerator}/${p.denominator}、${c.numerator}/${c.denominator}。`};
  }
  return {status:balance>0?"条件满足":balance<0?"条件失效":"待确认",
    reason:`同一固定组 ${c.denominator} 只中有 ${c.numerator} 只上涨；只核验群体条件，承接与成交另查。`};
}

/** 钉住的观察：文档 `mentor-viewpoints/observations.json` */
const WATCH:[string,string]=["mentor-view-watch","observations"];
const watchesOf=(body:string|null):Watch[]=>body===null ? [] : JSON.parse(body) as Watch[];
/** 原子地改钉住的观察：`fn` 同步，返回新列表（不给 = 不改） */
function updateWatches<R>(ctx:ServiceContext, fn:(all:Watch[])=>{value?:Watch[];result:R}):Promise<R> {
  return userStore(ctx.dataRoot).docs.update(...WATCH,(cur)=>{
    const {value,result}=fn(watchesOf(cur));
    return {body:value===undefined?undefined:jsonText(value),result};
  });
}

function checkWatch(w:Watch, frames:ViewFrame[], date:string, cutoff:number) {
  const checks=[...(w.checks ?? [])];
  const start=Date.parse(w.asOf);
  for (const f of frames) {
    const time=Date.parse(f.asOf);
    if (!(time>start && time<=cutoff) || f.date<w.date || f.date>date || checks.some(e=>e.frameId===f.id)) continue;
    if (w.check.kind==="fixed-group" ? f.date!==w.date || f.kind!=="intraday" : f.date===w.date || f.kind!=="close") continue;
    const prev=frames.filter(row=>row.kind==="intraday" && row.date===f.date && Date.parse(row.asOf)>=start && Date.parse(row.asOf)<time).at(-1);
    checks.push({frameId:f.id,date:f.date,asOf:f.asOf,...evaluate(w,f,prev)});
  }
  const events=checks.filter(e=>e.date>=w.date && e.date<=date && Date.parse(e.asOf)>start && Date.parse(e.asOf)<=cutoff)
    .sort((a,b)=>Date.parse(a.asOf)-Date.parse(b.asOf));
  const failure=events.find(e=>e.status==="条件失效");
  const verdict=failure ?? (w.check.kind==="fixed-group" && w.date<date
    ? {status:"到期待复核",reason:"该方向的盘中核验期限已结束。"} : events.at(-1)) ??
    {status:"待确认",reason:"已保存当时的方向和条件，等待下一次有效观察。"};
  const {checks:_history,...original}=w;
  return {checks,view:{...original,status:verdict.status,reason:verdict.reason,events:failure?events.slice(0,events.indexOf(failure)+1):events}};
}

/** Replay the selected person's intraday observations from the same archived evidence, without changing the ledger. */
export async function reviewIntradayWatches(ctx:ServiceContext, mentorId:string, date:string, asOf:string, archive=archivedIntradayFrames) {
  const cutoff=Math.min(Date.parse(asOf),Date.now());
  const watches=watchesOf((await userStore(ctx.dataRoot).docs.get(...WATCH))?.body ?? null).filter(w=>w.mentorId===mentorId && w.date===date
    && w.check.kind==="fixed-group" && Date.parse(w.asOf)<=cutoff);
  if (!watches.length) return [];
  const frames=archive(ctx,date,cutoff);
  return watches.map(w=>checkWatch(w,frames,date,cutoff).view).reverse();
}

export async function visibleWatches(ctx:ServiceContext, frame:ViewFrame, frames:ViewFrame[], archive=archivedIntradayFrames) {
  const cutoff=Date.parse(frame.asOf);
  if (!(await userStore(ctx.dataRoot).docs.get(...WATCH))) return [];
  return updateWatches(ctx,(all)=>{
    let changed=false;
    const sourceDays=new Map<string,ViewFrame[]>();
    const result=all.filter(w=>w.date<=frame.date && Date.parse(w.asOf)<=cutoff).map(w=>{
      let scope=frames;
      if (w.check.kind==="fixed-group" && w.date<frame.date) {
        if (!sourceDays.has(w.date)) sourceDays.set(w.date,archive(ctx,w.date,cutoff));
        scope=sourceDays.get(w.date)!;
      }
      const {checks,view}=checkWatch(w,scope,frame.date,cutoff);
      if (checks.length!==(w.checks?.length ?? 0)) {w.checks=checks;changed=true;}
      return view;
    });
    return {value:changed?all:undefined,result:result.reverse()};
  });
}

export async function updateViewWatch(ctx:ServiceContext, mentorId:string, input:Record<string,unknown>) {
  if (input.action==="remove" && typeof input.watchId==="string") return updateWatches(ctx,(all)=>
    ({value:all.filter(w=>w.id!==input.watchId),result:{ok:true}}));
  if (input.action!=="pin" || typeof input.date!=="string" || !/^\d{4}-\d\d-\d\d$/.test(input.date))
    throw new ServiceError("bad_request","请指定观察操作及原观点日期。");
  const view=(await versions(ctx,mentorId,input.date)).find(v=>v.id===input.viewId && v.frameId===input.frameId);
  const dir=view?.directions.find(d=>d.id===input.directionId);
  if (!view || !dir) throw new ServiceError("bad_request","没有找到所选观点版本或方向，请刷新。");
  const watch:Watch={id:sha256Text(view.id+"|"+dir.id).slice(0,32),viewId:view.id,
    directionId:dir.id,theme:dir.theme,role:dir.role,play:dir.play,trigger:dir.trigger,cancel:dir.cancel,check:dir.check,
    date:view.date,frameId:view.frameId,asOf:view.asOf,mentorId,mentorName:view.mentorName};
  return updateWatches(ctx,(all)=>({value:all.some(w=>w.id===watch.id)?undefined:[...all,watch],result:{ok:true}}));
}
