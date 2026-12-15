import { sha256Text } from "../fsutil.ts";
import { localClock } from "../notify.ts";
import { ServiceError, type ServiceContext } from "../service.ts";
import { readMentorPersona } from "./mentor_persona.ts";
import { readingCells } from "./mentor_board.ts";
import { dailySeries, type DayRow } from "./shortline/history.ts";

type Expectation="正溢价"|"零溢价"|"负溢价"|"证据不足"|"只看对照";
interface Scene {
  id:string; date:string; title:string; method:string; setup:string; edition:string;
  readings:ReturnType<typeof readingCells>; holdout:boolean;
}
export interface TrainingAnswer extends Scene {
  at:string; expectation:Expectation; reason:string; condition:string; invalid:string;
  next:string; actual:number; matched:boolean|null; mistake?:string;
}
const isSettled=(row:DayRow)=>row.settled===true&&row.status!=="missing";
function regime(scene:Scene){
  const premium=scene.readings.find(c=>c.key==="money_effect")?.value;
  return premium==null?null:Math.sign(premium);
}

/** 训练的是对当时环境的独立判断。只验证次日的一个市场事实，不给打法或人物评胜率。 */
export async function trainingWindow(ctx:ServiceContext,mentorId:string,method:string,deps:{now?:Date;series?:typeof dailySeries}={}){
  const persona=readMentorPersona(ctx.repoRoot,mentorId);
  const mode=persona?.modes.find(m=>m.id===method);
  if(!persona||!mode)throw new ServiceError("bad_query","找不到档案里的这条打法。");
  const now=deps.now??new Date(), today=localClock(now,"Asia/Shanghai").day;
  const {series,gaps}=await (deps.series??dailySeries)(ctx,today,15,false,AbortSignal.timeout(45_000),now);
  const samples=series.flatMap((row,i)=>{
    const next=series[i+1];
    if(!next||!isSettled(row)||!isSettled(next)||next.date>today||next.date<=row.date)return [];
    const actual=readingCells(next,undefined).find(c=>c.key==="money_effect")?.value;
    if(actual==null)return [];
    const readings=readingCells(row,undefined);
    if(readings.filter(c=>c.value!=null).length<2)return [];
    const id=sha256Text(JSON.stringify([mentorId,mode,persona.edition,row.date,readings,next.date,actual]));
    const scene:Scene={id,date:row.date,title:mode.title,method,setup:mode.setup,edition:persona.edition,readings,
      holdout:!!persona.basis.holdoutFrom&&row.date>=persona.basis.holdoutFrom&&row.date>persona.basis.to};
    return [{scene,actual,next:next.date}];
  });
  return {
    view(stored:TrainingAnswer[]){
      const history=stored.filter(a=>a.method===method);
      // 同一人物先前见过的试题及揭晓日都不算新的留出题。
      const seen=new Set(stored.flatMap(a=>[a.date,a.next]));
      const unused=samples.filter(s=>!seen.has(s.scene.date)&&!seen.has(s.next));
      const wrong=history.filter(a=>a.matched===false);
      const priority=(scene:Scene)=>wrong.filter(a=>regime(a)!==null&&regime(a)===regime(scene)).length;
      const pick=unused.sort((a,b)=>Number(b.scene.holdout)-Number(a.scene.holdout)||priority(b.scene)-priority(a.scene)||b.scene.date.localeCompare(a.scene.date))[0];
      return {history,scene:pick?.scene??null,similar:pick?priority(pick.scene):0,available:unused.length,
        gap:samples.length?"":gaps[0]||"近 15 个交易日没有连续两日已定稿且含次日溢价的盘面。"};
    },
    answer(stored:TrainingAnswer[],input:Record<string,unknown>){
      const existing=stored.find(a=>a.method===method&&a.id===input.id);
      if(existing)return existing;
      const sample=samples.find(s=>s.scene.id===input.id);
      if(!sample||stored.some(a=>a.date===sample.scene.date||a.next===sample.scene.date||a.date===sample.next||a.next===sample.next))
        throw new ServiceError("bad_query","题目、行情或作答记录有变化，请刷新后再试。");
      const {scene,actual,next}=sample;
      const expectation=input.expectation as Expectation;
      if(!["正溢价","零溢价","负溢价","证据不足","只看对照"].includes(expectation))
        throw new ServiceError("bad_query","请选择判断。");
      const field=(v:unknown)=>{
        if(expectation==="只看对照")return "";
        if(typeof v!=="string"||!v.trim()||v.length>300)throw new ServiceError("bad_query","请填写依据和失效条件，每项至多 300 字。");
        return v.trim();
      };
      const matched=expectation==="只看对照"||expectation==="证据不足"?null:
        expectation===(actual>0?"正溢价":actual<0?"负溢价":"零溢价");
      const answer:TrainingAnswer={...scene,actual,next,at:now.toISOString(),reason:field(input.reason),condition:field(input.condition),
        expectation,matched,invalid:mode.invalid,mistake:mode.mistakes[0]};
      stored.unshift(answer);
      return answer;
    }
  };
}
