import { z } from "zod";
import { readJsonIfExists, sha256Text, writeJson } from "../fsutil.ts";
import { withLock } from "../ledger.ts";
import { lightChatTurn } from "../light_chat.ts";
import { gateNumbers } from "../number_gate.ts";
import { checkLlmShape, safePath, ServiceError, type ServiceContext } from "../service.ts";
import { archiveFingerprint, shareArchive } from "./mentor_archive_evidence.ts";
import { listMentorMaterials, mentorMaterialEvidence } from "./mentor_materials.ts";
import { buildMentorPlaybook, compileMentorPlaybookDraft, registerPlaybookCandidates, type PlaybookCandidate, type PlaybookSource } from "./mentor_playbook.ts";
import type { MentorPack } from "./mentors.ts";

interface Revision {version:number; basis:string; generatedAt:string; rules:PlaybookCandidate[]; materialVersion:number}
const active=new Map<string,Promise<{version:number;count:number}>>();
const fileFor=(ctx:ServiceContext,id:string)=>safePath(ctx,"mentor-playbooks",id,"revisions.json");
const purpose=z.enum(["theme","risk","plan","behavior"]);
const dimension=z.enum(["index","breadth","emotion","themes","flows","leaders","intraday","events"]);
const phrase=z.string().trim().min(2).max(300);
const answer=z.object({rules:z.array(z.object({title:phrase.optional(),logic:phrase,limits:phrase,
  purpose,windowLabel:phrase.optional(),question:phrase.optional(),dimensions:z.array(dimension).min(1).max(4).optional(),
  basisKind:z.enum(["判断方法","执行习惯","反省守则"]),
  events:z.array(z.string()).min(2).max(6)})).max(3)});
function imports(ctx:ServiceContext,pack:MentorPack) {
  return mentorMaterialEvidence(ctx,pack.id,new Date().toISOString()).filter(e=>e.selfReported && !e.fromHoldingsImage && (e.kind==="statement" || e.kind==="interview"))
    .map(e=>({date:e.date,title:e.title,text:e.excerpt,url:e.sourceUrl,role:"principle" as const}));
}
const knownImports=(sources:PlaybookSource[],rules:PlaybookCandidate[])=>rules.flatMap(r=>r.sources.filter(s=>
  sources.some(full=>full.date===s.date && full.url===s.url && full.text.includes(s.text))));
export function packWithLocalPlaybook(ctx:ServiceContext,pack:MentorPack):MentorPack {
  const revisions=readJsonIfExists<Revision[]>(fileFor(ctx,pack.id));
  if (!revisions?.length) return pack;
  const copy={...pack};
  shareArchive(pack,copy);
  const history=listMentorMaterials(ctx,pack.id);
  function restore(revision:Revision,version:number,at:string) {
    const latest=new Map<string,typeof history.materials[number]>();
    for (const m of history.materials) {
      const key=JSON.stringify([m.title,m.sourceUrl,m.kind]);
      if (m.version<=version && (!latest.has(key) || m.version>latest.get(key)!.version)) latest.set(key,m);
    }
    const materialSources=[...latest.values()].flatMap(m=>m.evidence.filter(e=>e.selfReported && !e.fromHoldingsImage && (e.kind==="statement" || e.kind==="interview"))
      .map(e=>({date:e.date,title:e.title,text:e.excerpt,url:e.sourceUrl,role:"principle" as const})));
    registerPlaybookCandidates(copy,revision.rules,knownImports(materialSources,revision.rules),at);
  }
  for (const [i,revision] of revisions.entries()) {
    restore(revision,revision.materialVersion,revision.generatedAt);
    // Retire a candidate when an original excerpt is corrected. Earlier replays
    // can still see the evidence that was present before the correction was imported.
    const nextVersion=revisions[i+1]?.materialVersion ?? history.version;
    for (const m of history.materials) {
      if (m.previousVersion!==null && m.version>revision.materialVersion && m.version<=nextVersion &&
          revision.rules.some(rule=>rule.sources.some(s=>s.url===m.sourceUrl))) restore(revision,m.version,m.importedAt);
    }
  }
  return copy;
}
export async function distillMentorPlaybook(ctx:ServiceContext,pack:MentorPack,input:Record<string,unknown>,run=lightChatTurn) {
  const llm=checkLlmShape(input.llm);
  if (!llm) throw new ServiceError("bad_request","请先在「接入 AI」中选择用于提炼打法的模型。");
  const materialVersion=listMentorMaterials(ctx,pack.id).version;
  const materials=imports(ctx,pack);
  const merged={...pack,quotes:[...pack.quotes,...materials.map(m=>({date:m.date,text:m.text,source:m.title,url:m.url}))]};
  const draft=compileMentorPlaybookDraft(merged);
  if (!draft.groups.length) throw new ServiceError("bad_request","还缺同一问题下、来自不同日期的两次独立记录。可先补充本人的发言或访谈。");
  const basis=sha256Text(JSON.stringify([6,draft.version,materialVersion,archiveFingerprint(pack),llm.provider,llm.model]));
  const file=fileFor(ctx,pack.id);
  const prior=readJsonIfExists<Revision[]>(file)?.at(-1);
  if (prior?.basis===basis) return {version:prior.version,count:prior.rules.length};
  const key=file+"|"+basis;
  const pending=active.get(key);
  if (pending) return pending;
  const job=(async()=>{
    const episodes=new Map<string,PlaybookSource[]>();
    const groups=draft.groups.map(g=>{
      const count=Math.min(5,g.episodes.length);
      const selected=Array.from({length:count},(_,i)=>g.episodes[Math.round(i*(g.episodes.length-1)/(count-1))]);
      return {purpose:g.purpose,question:g.question,episodes:selected.map(e=>{
        const id="E"+(episodes.size+1);episodes.set(id,e.sources);
        return {id,day:e.day,notes:e.sources.map(s=>({text:s.text,role:s.role}))};
      })};
    });
    const ruleShape=answer.shape.rules.element.required().extend({events:z.array(z.enum([...episodes.keys()])).min(2).max(6)});
    const menu=z.toJSONSchema(z.object({rules:z.array(ruleShape).max(3)}));
    const example=JSON.stringify({rules:[{title:"<中文短标题>",logic:"<他先看什么，再看什么，限一两句话>",limits:"<成立的条件、反例或未知之处>",
      purpose:groups[0].purpose,windowLabel:"<核对这条判断应覆盖的时段>",basisKind:"判断方法",question:"<用这条方法优先核对的盘面问题>",
      dimensions:["themes","leaders"],events:groups[0].episodes.slice(0,2).map(e=>e.id)}]});
    let parsed:z.infer<typeof answer>|undefined;
    let correction="";
    for (let attempt=0;attempt<2;attempt++) {
      const response=await run({...ctx,numberGate:false,timeoutMs:240_000,contextText:JSON.stringify({mentor:pack.name,groups}),outputSchema:menu},
        {llm,session:"mentor-playbook-distill",message:playbookDistillMessage(example)+correction});
      if (response.redacted || response.numbers_masked) {
        correction=" "+playbookCorrection("unsafe");
        continue;
      }
      try {
        const envelope=JSON.parse(response.reply.trim().replace(/^\x60\x60\x60(?:json)?\s*/i,"").replace(/\s*\x60\x60\x60$/,""));
        const rows=z.object({rules:z.array(z.unknown()).max(3)}).parse(envelope).rules;
        const valid=rows.flatMap(row=>{
          const result=answer.shape.rules.element.safeParse(row);
          return result.success?[result.data]:[];
        });
        parsed=valid.length?{rules:valid}:answer.parse(envelope);
        break;
      } catch(error) {
        const issue=error instanceof z.ZodError?error.issues.slice(0,3).map(i=>i.path.join(".")+" "+i.code).join("、"):"JSON 格式";
        correction=" "+playbookCorrection("structure",issue);
      }
    }
    if (!parsed) throw new ServiceError("bad_request","本次没有写入手册。"+correction.trim());
    const rules:PlaybookCandidate[]=[];
    for (const item of parsed.rules) {
      const ids=[...new Set(item.events)];
      const group=groups.find(g=>g.purpose===item.purpose);
      if (!group || ids.some(id=>!episodes.has(id)) || !ids.some(id=>group.episodes.some(e=>e.id===id))) continue;
      const sources=ids.flatMap(id=>episodes.get(id)!);
      const title=item.title ?? group.question;
      const question=item.question ?? group.question;
      const windowLabel=item.windowLabel ?? "该组记录尚未给出可重复核对的时间窗口";
      if (new Set(sources.map(s=>s.date.slice(0,10))).size<2 || new Set(sources.map(s=>s.text.replace(/\s+/g,""))).size<2 ||
        (sources.every(s=>s.role==="mistake") && item.basisKind!=="反省守则") ||
        (item.basisKind==="执行习惯" && sources.filter(s=>s.role==="action").length<2) ||
        /[<>]/.test(item.logic+item.limits+title+windowLabel+question) ||
        gateNumbers([title,item.logic,item.limits,windowLabel,question].join("\n"),sources.map(s=>s.text)).masked) continue;
      rules.push({id:"draft-"+sha256Text(JSON.stringify([title,sources])).slice(0,14),purpose:item.purpose,title,question,logic:item.logic,limits:item.limits,
        ...(item.dimensions && {reading:{basis:"firsthand",dimensions:[...new Set(item.dimensions)],question}}),
        window:{label:windowLabel,sessions:null},sources:sources.map(s=>({...s,title:s.title+" · "+item.basisKind}))});
    }
    if (!rules.length) throw new ServiceError("bad_request","这批材料尚未提炼出可由独立事件共同支持的规则。上次手册仍可查看。");
    const probe={...pack};
    registerPlaybookCandidates(probe,rules,knownImports(materials,rules));
    const accepted=new Set(buildMentorPlaybook(probe,new Date().toISOString()).rules.map(r=>r.id));
    const verified=rules.filter(r=>accepted.has(r.id));
    if (!verified.length) throw new ServiceError("bad_request","原稿引用无法核对，请检查公开资料的日期和出处。");
    return withLock(file,()=>{
      const revisions=readJsonIfExists<Revision[]>(file) ?? [],latest=revisions.at(-1);
      if (latest?.basis===basis) return {version:latest.version,count:latest.rules.length};
      if (listMentorMaterials(ctx,pack.id).version!==materialVersion || latest?.version!==prior?.version)
        throw new ServiceError("bad_request","研究期间资料或手册已更新，请按新资料重新提炼。");
      const version=(latest?.version ?? 0)+1;
      writeJson(file,[...revisions,{version,basis,materialVersion,generatedAt:new Date().toISOString(),rules:verified}]);
      return {version,count:verified.length};
    });
  })();
  active.set(key,job);
  try {return await job;} finally {active.delete(key);}
}

/** 打法手册蒸馏的任务说明 + 字段格式;example = 结构示例 JSON */
export function playbookDistillMessage(example:string):string {
  const message="将不同日期、独立决策提炼成人物打法候选。选依据最扎实的一至三条，每条简明写清取舍、观察时间、例外和未知处。events只填写两个到六个资料中已列出的事件编号，同一操作的复述只能算一次。结合反例写limits。区分判断方法、执行习惯、反省守则，不能把失误学成习惯，不能替未解释的矛盾补一个动机。证据不足返回空rules。正文只回顾他观察到的市场现象、等待或参与的理由；仓位词、买卖口号、具体股票与行情数字都留在服务端的原文卡片。不要复述证券操作建议。";
  const format=" 请原样使用下列英文字段名。每个中文说明替换成2至100字的字符串。purpose可选theme、risk、plan、behavior。dimensions按该人物资料支持的观察顺序选一至四项：index指数与成交、breadth涨跌广度、emotion盈亏反馈、themes题材、flows资金、leaders个股与连板、intraday日内先后、events公告异动。events是本轮编号字符串数组。只输出一个对象，结构示例："+example;
  return message+format;
}

/** 蒸馏上一稿没通过时的修正要求(调用方在前面加一个空格) */
export function playbookCorrection(kind:"unsafe"|"structure",issue=""):string {
  return kind==="unsafe"
    ?"上一稿含无法核对或不适合展示的表述。请重新用中性的过去时写事实和分歧，删除行情数字、股票名和交易术语口号。"
    :"上一稿的结构未通过核对（"+issue+"）。按规定字段重写，events 仅填写本轮事件编号。";
}
