import { z } from "zod";
import { sha256Text } from "../fsutil.ts";
import { lightChatTurn } from "../light_chat.ts";
import { gateNumbers } from "../number_gate.ts";
import { checkLlmShape, ServiceError, type ServiceContext } from "../service.ts";
import type { MentorPack } from "./mentors.ts";
import { readMentorViewFrames, type ViewFrame, type ViewCandidate } from "./mentor_view_frames.ts";
import { viewpointEvidence, continuityLeader, pathEvidenceId, ruleEvidenceId, type ViewEvidence } from "./mentor_view_evidence.ts";
import { buildMentorPlaybook, type MentorPlaybook } from "./mentor_playbook.ts";
import { dimensionsFor, factGroup, readMarketThroughMentor } from "./mentor_market_readout.ts";
import { readMentorMarketWindow, type MentorMarketWindow } from "./mentor_market_window.ts";
import { directionConditions, saveVersion, versions, visibleWatches, type Direction, type Viewpoint } from "./mentor_view_observations.ts";

const rank=z.enum(["主攻观察","备选","等待","回避"]);
const roles=z.enum(["前排核心待核","容量中军待核","同组跟随","后排补涨待核","题材代表样本"]);
const copy=z.string().trim().min(2).max(700);
const cites=z.array(z.string().min(1).max(200)).min(1).max(32);
const schema=z.object({
  stance:z.enum(["偏进攻","有条件观察","等待","偏防守"]),headline:copy,summary:copy,reconsider:copy,evidenceIds:cites,
  directions:z.array(z.object({candidateId:z.string(),rank,role:roles,play:copy,evidenceIds:cites})).max(4),
});
const followSchema=z.object({answer:copy,evidenceIds:cites});
type Llm=NonNullable<ReturnType<typeof checkLlmShape>>;
const digest=(value:unknown)=>sha256Text(JSON.stringify(value)).slice(0,32);
const deskVersion=10;
const pending=new Map<string,Promise<Viewpoint>>();

function inputString(input:Record<string,unknown>, key:string, max:number) {
  const s=input[key];
  if (s===undefined) return undefined;
  if (typeof s!=="string" || !s.length || s.length>max) throw new ServiceError("bad_request","请求字段无效："+key);
  return s;
}
function measured(c: ViewCandidate, frame: ViewFrame) {
  if (frame.kind==="close") return c.limitUp!==null && c.limitUp>0;
  return !c.firstSeen && c.denominator!==null && c.denominator>0 && c.denominator===c.expected && c.numerator!==null;
}
function sampleLine(c:ViewCandidate, frame:ViewFrame) {
  if (frame.kind==="close") return c.name+"的收盘涨停样本 "+(c.limitUp ?? "未知")+" 只";
  return c.name+"的固定组有 "+(c.numerator ?? "未知")+"/"+(c.denominator ?? "未知")+" 只高于昨收，组内共 "+(c.expected ?? "未知")+" 只";
}
function candidateMenuFor(frame:ViewFrame, limit:number) {
  const regular=frame.candidates.filter(c=>c.firstSeen===undefined);
  const emerging=frame.candidates.filter(c=>c.firstSeen!==undefined);
  if (!emerging.length || frame.candidates.length<=limit) return frame.candidates.slice(0,limit);
  const slots=Math.min(emerging.length,Math.max(limit-regular.length,Math.floor(limit/2)));
  return [...regular.slice(0,limit-slots),...emerging.slice(0,slots)];
}
function makeDirection(c:ViewCandidate, frame:ViewFrame, role:string, r:Direction["rank"], play:string, evidenceIds:string[]):Direction {
  return {id:digest([c.id,role]),theme:c.name,role,rank:r,play,evidenceIds,
    samples:c.members.slice(0,6).map(m=>m.name+"（"+m.code+"）"),...directionConditions(c,frame.kind,role)};
}
function delta(frame:ViewFrame, prev:ViewFrame|undefined, chosen:Direction|undefined) {
  if (!prev) return "该交易日首份可用截面，尚无更早的同日快照可作对照。";
  if (!chosen) return "本截面未形成可跟踪的题材方向。";
  const id=chosen.check.candidateId, a=prev.candidates.find(c=>c.id===id), b=frame.candidates.find(c=>c.id===id);
  if (a && b && frame.kind===prev.kind && a.membershipId===b.membershipId && measured(a,prev) && measured(b,frame)) {
    return prev.slot+"："+sampleLine(a,prev)+"；"+frame.slot+"："+sampleLine(b,frame)+"。";
  }
  return "本次可核对"+chosen.theme+"；上版与本版缺少可直接比较的同口径样本。";
}
function baseline(pack:MentorPack, frame:ViewFrame, prev:ViewFrame|undefined, evidence:ViewEvidence[], basis:string,
  book:MentorPlaybook, window?:MentorMarketWindow):Viewpoint {
  const leader=continuityLeader(frame,window,evidence);
  const menu=candidateMenuFor(frame,3);
  if (leader && !menu.includes(leader)) menu[menu.length-1]=leader;
  const readout=readMarketThroughMentor(book,frame.facts);
  const rule=evidence.find(e=>e.ruleId && e.ruleId===readout.ruleId);
  const ruleData=book.rules.find(r=>r.id===rule?.ruleId);
  const directions=menu.map(c=>{
    const citePath=evidence.some(e=>e.id===pathEvidenceId(c.id));
    const path=citePath?window?.themes.find(t=>t.name===c.name)?.days.find(d=>d.date===frame.date):undefined;
    const newBoards=path?.firstBoards!=null?"，其中 "+path.firstBoards+" 只是首板":"";
    const carry=path?.previous!=null && path.continued!=null && path.previous>0
      ? "昨天涨停的 "+path.previous+" 只，今天"+(path.continued===0?"一只也没续上":path.continued===path.previous?"都续了板":"有 "+path.continued+" 只续板")+"。" : "";
    const facts=sampleLine(c,frame)+newBoards+"。"+carry;
    const themeRule=leader===c?book.rules.find(r=>r.id==="theme-continuity"):ruleData?.purpose==="theme"?ruleData:undefined;
    const reasoning=themeRule
      ? frame.kind==="intraday"?"这批股票能不能持续跟上，还要对照后续同组报价。":leader===c
        ?"连续两次交接，这一组延续涨停的比例都领先其余可比组，先跟踪这批股票能否继续带队。"
        :(path?.previous!=null && path.previous>0 && path.previous<=2?"昨天那组样本很少。":"")+"接下来看先走强的股票能否继续带动同题材。"
      :"";
    const ids=[...c.factIds,...(citePath?[pathEvidenceId(c.id)]:[]),...(themeRule?[ruleEvidenceId(themeRule.id)]:[])];
    if (leader===c) ids.push(...frame.candidates.filter(other=>other!==c).map(other=>pathEvidenceId(other.id)));
    return makeDirection(c,frame,"题材代表样本",leader===c?"主攻观察":"等待",facts+reasoning,ids);
  });
  directions.sort((a,b)=>Number(b.rank==="主攻观察")-Number(a.rank==="主攻观察"));
  const first=directions[0];
  const headline=leader && ruleData?.id==="theme-continuity"?leader.name+"的连续接力领先":readout.headline;
  const lead=leader && first?.rank==="主攻观察"?first:undefined;
  return {id:digest([basis,"rules"]),basis,runtime:"rules",mentorId:pack.id,mentorName:pack.name,frameId:frame.id,
    date:frame.date,asOf:frame.asOf,mode:"rules",stance:leader?"有条件观察":readout.level==="tested"?"待确认":readout.level==="none"?"仅行情":"条件待核",headline,
    summary:readout.summary+(lead?" "+lead.play:""),notice:readout.notice,readout,
    directions,evidence,evidenceIds:[...new Set([...(rule?[rule.id]:[]),...readout.factIds,...(lead?.evidenceIds??[])])],playbook:book,marketWindow:window,
    generatedAt:new Date().toISOString(),change:delta(frame,prev,first)};
}

function validateClaims(text:string, ids:string[], evidence:ViewEvidence[], marketIds?:string[]) {
  const refs=ids.map(id=>evidence.find(e=>e.id===id));
  if (refs.some(e=>!e) || !refs.some(e=>e?.kind==="盘面事实" && (!marketIds || marketIds.includes(e.id))) ||
    !refs.some(e=>e?.kind!=="盘面事实")) throw new Error("每条观点须同时引用对应题材事实与本版人物依据。");
  const personalTrade=/我(?:的(?:仓位|持仓|成交)|(?:(?:今天|今日|刚才|已经|刚刚|昨天|早盘|尾盘|当年|以前|曾经)){0,3}(?:买入了?|卖出了?|买了|卖了|打了板|进了场|加了仓|减了仓|持有|满仓|空仓))|我(?:当年|以前|曾经|上次)[^，。！？]{0,14}(?:买过|卖过|做过|吃过亏|亏过|赚过|被套)/;
  if (personalTrade.test(text) || /[“”「」]|本人(?:今天|今日|当日此刻)|他(?:今天|今日)(?:会|将|买|卖)|保证收益|必涨|必跌/.test(text))
    throw new Error("可以用我来表达观察和取舍，请勿杜撰本人的引语、经历、仓位或成交。");
  if (gateNumbers(text,refs.map(e=>e!.text)).masked) throw new Error("有数字无法从该条引用核实。");
  return refs.filter((e):e is ViewEvidence=>!!e);
}

function checkAttribution(text:string,secondary:boolean) {
  if (secondary && /我(?!国)/.test(text))
    throw new Error("二手线索须用中性观察语气，不可代当事人用第一人称表态。");
}
function checkSpokenCopy(text:string, secondary=false) {
  checkAttribution(text,secondary);
  if (/(?:昨|今)(?:样本|批)|昨\d+今\d+/.test(text))
    throw new Error("发言须把速记还原成能听懂的话，例如昨天涨停的那两只，今天都封住了。");
  if (/整理者(?:记录|指出|认为)|配图文字|图像识别|二手整理|历史自述|(?:本人|他)(?:曾说|说过|表示)|(?:据|按|根据)(?:该人物|这位人物|本人自述|其自述|公开资料)|(?:该人物|这位人物)的(?:方法|思路)|人工智能推演|AI推演|不预测.{0,12}的操作|来源编号|(?:^|[^\w])[PMT]\d+\b/i.test(text))
    throw new Error("正文须直接讲眼前的选择；删去来源解说、资料代号和写作说明，出处写进 evidenceIds。");
}

function checkDeskConclusion(text:string, canPrioritize:boolean) {
  if (canPrioritize) return;
  const ordering=/主攻|首选|首要方向|优先(?:看|盯|关注|考虑)|最值得|排(?:在.{1,14}前面|第?一|首位)|比.{1,14}更值得|(?:确定|锁定|确立)(?:了)?主线|胜率更高/g;
  for(const clause of text.split(/[，,。；;！？]/)) {
    for(const match of clause.matchAll(ordering)) {
      const before=clause.slice(0,match.index);
      const after=clause.slice(match.index+match[0].length);
      if (/^优先(?:看|盯|关注|考虑)$/.test(match[0]) && /^(?:大盘|指数|封板|炸板|连板|晋级|市场|承接|溢价|亏钱|成交|量能|涨跌家数)/.test(after)) continue;
      if (/(?:没有|无法|不能|不宜|不该|不够|不足以|不算|不列|不作|不急|谈不上|还谈不到|排不出|定不下|看不出|先不|暂不|不当作|还轮不到)(?:把|列|为|在|当|作|定|给|判|出|说|成|确定|哪一个|哪个|谁|题材|它){0,8}$/.test(before) ||
        /^(?:方向)?(?:仍|还|暂时)?(?:不明确|看不出|排不出|缺依据|定不下|尚未形成|不能确定)/.test(after)) continue;
      throw new Error("当前只支持并列等待。正文不要排序或提主攻，直接讲这个题材呈现的事实与下一步核对条件。");
    }
  }
}
function checkThemePath(text:string,candidates:ViewCandidate[],ids:string[],base:Viewpoint) {
  // A conditional question about persistence is valid even with a single snapshot.
  const claim=/(?:连续(?:三|3|几|多)(?:个交易)?[日天]|(?:最近|这|近)(?:三|3|几)(?:个交易)?[日天]).{0,18}(?:扩散|带动|延续|走强|领先|晋级|回落|转弱|续板)/;
  if (!text.split(/[。！？；]/).some(sentence=>claim.test(sentence) && !/若|如果|接下来|需要|有待|还要|不能确认|无法确认/.test(sentence))) return;
  const window=base.marketWindow;
  if (!candidates.length || candidates.some(c=>{
    const days=window?.themes.find(t=>t.name===c.name)?.days;
    return !ids.includes(pathEvidenceId(c.id)) || days?.length!==3 || days.some(d=>d.limitUp===null || d.previous===null || d.continued===null);
  })) throw new Error("题材连续多日的判断须有完整逐日来源，单次收盘不能确认。");
}

function referenceMenu(evidence:ViewEvidence[], chars:number) {
  let market=0, person=0;
  const byAlias=new Map<string,ViewEvidence>();
  const aliasOf=new Map<string,string>();
  const sources=evidence.map(e=>{
    const id=e.kind==="盘面事实" ? "M"+(++market) : "P"+(++person);
    const clipped={...e,text:e.text.slice(0,chars)};
    byAlias.set(id,clipped);
    aliasOf.set(e.id,id);
    return {id,kind:e.kind,group:e.group,methodLevel:e.methodLevel,title:e.title,text:clipped.text,source:e.source};
  });
  function resolve(ids:string[]) {
    return [...new Set(ids)].map(id=>{
      const item=byAlias.get(id);
      if (!item) throw new Error("引用了未提供的来源编号 "+id.slice(0,18)+"。");
      return item.id;
    });
  }
  return {sources,aliasOf,resolve,provided:[...byAlias.values()],ids:[...byAlias.keys()]};
}
function resultOf(raw:string, base:Viewpoint, frame:ViewFrame, prev:ViewFrame|undefined, runtime:string,
  refs:ReturnType<typeof referenceMenu>, menu:{candidateId:string;candidate:ViewCandidate}[]) {
  const stripped=raw.trim().replace(/^\x60\x60\x60(?:json)?\s*/i,"").replace(/\s*\x60\x60\x60$/,"");
  const model=schema.parse(JSON.parse(stripped));
  const overallRefs=refs.resolve(model.evidenceIds);
  const headline=model.headline;
  const summary=[model.summary,model.reconsider].map(s=>/[。？！!?]$/.test(s)?s:s+"。").join("");
  const judgement=headline+"。"+summary;
  const overallEvidence=validateClaims(judgement,overallRefs,refs.provided);
  const leader=base.directions.find(d=>d.rank==="主攻观察");
  checkDeskConclusion(judgement,!!leader && judgement.includes(leader.theme));
  checkSpokenCopy(judgement,base.readout?.level==="secondary");
  const usedRules=base.playbook?.rules.filter(r=>overallEvidence.some(e=>e.ruleId===r.id)) ?? [];
  if (!usedRules.length) throw new Error("总观点须引用本版适用的打法依据。");
  if (!usedRules.some(r=>r.id===base.readout?.ruleId)) throw new Error("总观点须引用本次人物观察问题对应的方法。");
  const groups=new Set(overallEvidence.filter(e=>e.group).map(e=>e.group));
  const available=new Set(frame.facts.map(factGroup).filter(Boolean));
  if (available.size>1 && groups.size<2) throw new Error("总观点须同时引用至少两个已采集的盘面维度，说明它们怎样影响判断。");
  if (available.size>1 && !overallEvidence.filter(e=>e.kind==="盘面事实").some(e=>{
    const terms=e.text.match(/\d+(?:\.\d+)?%?|[\p{Script=Han}]{2,}/gu) ?? [];
    return terms.some(term=>/^\d/.test(term)?judgement.includes(term):
      Array.from({length:term.length-1},(_,i)=>term.slice(i,i+2)).some(x=>judgement.includes(x) && !/今日|今天|收盘|当前|下一|个股|样本|昨日|昨天/.test(x)));
  })) throw new Error("总观点须写出当日盘面的可辨认表现，不能只附行情引用。");
  if (available.size && !usedRules.some(r=>dimensionsFor(r).some(g=>groups.has(g))))
    throw new Error("总观点须核对所用人物方法关注的盘面维度。");
  if (model.directions.some(d=>d.rank==="主攻观察") && leader && !leader.evidenceIds.every(id=>overallRefs.includes(id)))
    throw new Error("总观点须一并引用支持主攻比较的各题材逐日证据。");
  // Remove longer names first: 人形机器人 also contains 机器人, a different candidate.
  let remaining=judgement;
  const topics=menu.map(m=>m.candidate).sort((a,b)=>b.name.length-a.name.length);
  const named=topics.filter(c=>{
    if (!c.name || !remaining.includes(c.name)) return false;
    remaining=remaining.split(c.name).join("");
    return true;
  });
  if (named.some(c=>!c.factIds.some(id=>overallRefs.includes(id)) && !overallEvidence.some(e=>e.group==="themes" && (e.text.includes(c.name) || e.title.includes(c.name)))))
    throw new Error("总观点提到多个题材时，每个题材都须引用自己的盘面事实。");
  checkThemePath(judgement,named,overallRefs,base);
  if (available.size===1 && available.has("themes") && topics.length && !named.length && !topics.some(c=>c.members.some(m=>m.name && judgement.includes(m.name)) && c.factIds.some(id=>overallRefs.includes(id))))
    throw new Error("总观点须点出本截面的实际题材或代表样本，并引用其题材事实，说明先看它或舍弃它的原因。");
  if (model.stance==="偏进攻" && !leader)
    throw new Error("缺少可比较的连续行情依据，仅支持等待、有条件观察或偏防守。");
  if (model.directions.filter(d=>d.rank==="主攻观察").length>1) throw new Error("主攻方向最多一条。");
  const directions=model.directions.map(d=>{
    const c=menu.find(row=>row.candidateId===d.candidateId)?.candidate;
    if (!c) throw new Error("题材不在该截面的候选集合中。");
    const ids=refs.resolve(d.evidenceIds);
    const play=d.play;
    const used=validateClaims(play,ids,refs.provided,c.factIds);
    checkThemePath(play,[c],ids,base);
    checkSpokenCopy(play,used.some(e=>e.methodLevel==="secondary"));
    checkDeskConclusion(play,leader?.theme===c.name);
    if (!used.some(e=>e.ruleId)) throw new Error("方向须引用本版人物方法。");
    if ((d.rank==="回避" || d.rank==="备选") && !used.some(e=>e.methodLevel==="tested"))
      throw new Error("备选或回避方向须引用经过检验的人物方法和该题材的盘面事实。");
    if (d.rank==="主攻观察" && (!leader || leader.theme!==c.name || !leader.evidenceIds.every(id=>ids.includes(id))))
      throw new Error("主攻观察须与本版规则结果一致，并引用作比较的逐日行情与接力规则。");
    return makeDirection(c,frame,d.role,d.rank,play,ids);
  });
  if (new Set(directions.map(d=>d.id)).size!==directions.length) throw new Error("同一题材与角色重复。");
  const order:Record<Direction["rank"],number>={"主攻观察":0,"备选":1,"等待":2,"回避":3};
  directions.sort((a,b)=>order[a.rank]-order[b.rank]);
  // Keep the headline's subject available to pin even when the model uses all
  // of its direction cards on other themes. Reuse its already grounded reading.
  const subject=named.find(c=>headline.includes(c.name));
  const subjectCard=subject && base.directions.find(d=>d.theme===subject.name);
  if (subjectCard && !directions.some(d=>d.theme===subjectCard.theme)) {
    const insertAt=subjectCard.rank==="主攻观察"?0:directions.filter(d=>d.rank==="主攻观察").length;
    directions.splice(insertAt,0,subjectCard);
    if (directions.length>4) directions.pop();
  }
  const main=directions.find(d=>d.rank==="主攻观察") ?? directions[0];
  return {...base,id:digest([base.basis,runtime]),runtime,mode:"ai" as const,stance:model.stance,
    headline,summary,evidenceIds:overallRefs,directions,change:delta(frame,prev,main),
    notice:base.readout?.notice ?? base.notice};
}
/** 看盘台研判的提问;correction = 上一稿没通过时的修正要求 */
export function viewpointQuestion(mentorName:string, fullWindow:boolean, correction?:string):string {
  return [
        "你在短线王看盘台，根据"+mentorName+"的打法手册研读截至所选时点当天能够取得的整份盘面。观察依据用 P，行情用 M。用短线选手看盘能直接听懂的语言，不模仿口头禅、不冒充本人，不虚构操作、资金流或经历。",
        "先审视提供的指数、涨跌分布、情绪、题材、核心股、资金、盘中过程及异动记录。选与这位人物的方法最有关的事实，并找一个能印证或质疑它的不同盘面维度。说明两者合在一起意味着什么，哪个信号尚缺，什么具体变化会改判。标题写当日判断，正文两三句。",
        "methodLevel 决定判断口气：tested 可按检验范围推断；candidate 只提出有待验证的条件；contested 必须说清分歧；secondary 只用中性语气提出待核问题，不用第一人称。禁止把候选、反例和二手线索写成稳定打法或本人真实意见。",
        "有对应事实才写方向卡，没有值得单独跟踪的题材可以返回空数组。allowedLead 为真的方向才可主攻，并在总观点与方向卡中引用全部 leadIds。备选、回避仅允许有 tested 规则支持的条件判断，其余只能等待。题材排序需要逐日证据。",
        "用逐日证据才可断言持续多日。市场的连续数据不能代替这个题材的逐日数据。对于没有给出的确认信号，只能说明仍要等什么。",
        ...(fullWindow?[]:["本次缺少连续三个交易日的完整题材对照。只描述当天已经看到的现象；昨日涨停组在当日的反馈可以使用。改判用「如果下个交易日……」描述未来条件。不要用「近三日」「这几天」「连续多日」描述题材或重复手册的观察窗。"]),
        "总观点引用本次人物方法和支撑判断的 M 编号，有多个盘面维度时至少引用两个维度。引用中应看得到正文使用的实际数字和名称。点名题材时给出该题材的证据；方向卡的 play 同时引用其题材事实与方法。",
        "提交 JSON，含 stance、headline、summary、reconsider、evidenceIds，以及 directions（0 到 4 条，各含 candidateId、rank、role、play、evidenceIds）。candidateId 只填 T 编号，evidenceIds 只填 P/M 编号。",
        "以下字段逐字使用一个中文值，不翻译，不增添说明。stance 选「偏进攻」「有条件观察」「等待」「偏防守」；每条方向的 rank 选「主攻观察」「备选」「等待」「回避」；role 选「前排核心待核」「容量中军待核」「同组跟随」「后排补涨待核」「题材代表样本」。",
        "headline、summary、reconsider、play 是直接展示给读者的正文。只讲眼前判断，禁止在正文附来源、编号、括号引用、P/M/T 代号或解释写法。来源编号只放 evidenceIds，题材编号只放 candidateId。没有独立于总观点的判断，directions 返回 []，不必凑足四条。",
        ...(correction===undefined?[]:["修正上一稿指定字段："+correction]),
  ].join("\n");
}

/** 上一稿为什么要重写(喂回模型);null = 不是可修正的输出问题,不再重试 */
export function viewpointRetryError(e:unknown):string|null {
  if (e instanceof z.ZodError) return e.issues.slice(0,3).map(issue=>issue.path.join(".")+
    (issue.code==="invalid_value"?" 应从前述对应字段的合法中文值中选一个，须逐字一致。":" "+issue.message)).join("；").slice(0,220);
  if (e instanceof SyntaxError) return "输出无法解析为 JSON 对象，请直接提交结构化对象。";
  if (e instanceof Error && /须|方向|数字|重复|候选|杜撰|校验|主攻|来源编号/.test(e.message)) return e.message.slice(0,150);
  return null;
}

/** 追问已发布观点的提问;repair 为空或以换行开头的修正说明 */
export function followupMessage(question:string, repair:string):string {
  return "沿用这一版推演的取舍与证据上限，直接回答用户问的条件。询问依据时可解释此版规则及检验范围。只用冻结的观点与证据，不增加原稿没有的主攻排序、不代本人编造经历、交易或原话。返回含 answer 和 evidenceIds 的 JSON，引用须覆盖人物与行情。资料缺失时说清哪一点还看不出来。用户问题："+question+repair;
}

/** 追问回答没通过时的修正说明 */
export function followupRepair(e:unknown):string {
  return "\n修正上一稿："+(e instanceof z.ZodError?e.issues.map(i=>i.path.join(".")).slice(0,2).join("、")+"字段不符合约定。":
    e instanceof SyntaxError?"直接返回一个完整JSON对象。":e instanceof Error?e.message.slice(0,150):"请核对引用。");
}

async function generate(ctx:ServiceContext, base:Viewpoint, frame:ViewFrame, prev:ViewFrame|undefined, llm:Llm, runtime:string, run:typeof lightChatTurn) {
  const leader=base.directions.find(d=>d.rank==="主攻观察");
  const candidates=frame.candidates;
  if (!base.readout?.ruleId || !frame.facts.length) return base;
  const refs=referenceMenu(base.evidence,800);
  const candidateMenu=candidates.map((candidate,i)=>({candidateId:"T"+(i+1),candidate}));
  const menu=candidateMenu.map(({candidateId,candidate:c})=>({candidateId,theme:c.name,scope:c.scope,complete:measured(c,frame),
    factIds:c.factIds.map(id=>refs.aliasOf.get(id)),pathId:refs.aliasOf.get(pathEvidenceId(c.id)),
    allowedLead:leader?.theme===c.name,leadIds:leader?.theme===c.name?leader.evidenceIds.map(id=>refs.aliasOf.get(id)):undefined}));
  const allowedRefs=z.array(z.enum(refs.ids)).min(1).max(refs.ids.length);
  const shape=schema.extend({evidenceIds:allowedRefs,directions:z.array(schema.shape.directions.element.extend({
    candidateId:menu.length?z.enum(menu.map(m=>m.candidateId)):z.string(),evidenceIds:allowedRefs})).max(menu.length?4:0)});
  const outputSchema=z.toJSONSchema(shape);
  const contextText=JSON.stringify({交易日:frame.date,实际可知时刻:frame.asOf,资料时点:frame.kind,候选:menu,来源:refs.sources,缺口:frame.gaps,
    人物观察问题:base.readout.notice,本次人物方法:refs.aliasOf.get(ruleEvidenceId(base.readout.ruleId)),人物观察示例:base.summary,优先观察:leader?.theme??null,比较限制:base.marketWindow?.note});
  let error="模型输出未通过校验。";
  for (let attempt=0;attempt<2;attempt++) {
    try {
      const question=viewpointQuestion(base.mentorName,base.marketWindow?.current.length===3,attempt?error:undefined);
      const response=await run({...ctx,contextText,numberGate:false,outputSchema},{llm,session:"mentor-viewpoint",message:question});
      if (response.redacted || response.numbers_masked) throw new Error("内容或数字未通过校验。");
      return resultOf(response.reply,base,frame,prev,runtime,refs,candidateMenu);
    } catch (e) {
      const next=viewpointRetryError(e);
      if (next===null) return {...base,notice:"模型调用未完成，已保留本次真实行情和规则候选，可重试。"};
      error=next;
    }
  }
  return {...base,notice:"模型观点未发布："+error+" 当前显示规则候选。"};
}

/** A pinned version is read verbatim, and a model switch can never rewrite it. */
export async function mentorViewpoint(ctx:ServiceContext, pack:MentorPack,input:Record<string,unknown>,
  run=lightChatTurn, readFrames=readMentorViewFrames, buildBook=buildMentorPlaybook) {
  const date=inputString(input,"date",10), frameId=inputString(input,"frameId",160), viewId=inputString(input,"viewId",64);
  if (date && !z.iso.date().safeParse(date).success) throw new ServiceError("bad_request","交易日格式不正确。");
  const llm=checkLlmShape(input.llm);
  const data=await readFrames(ctx,{date,frameId},AbortSignal.timeout(60_000));
  const frame=data.selected;
  const result={date:data.date,frames:data.available,gaps:data.gaps};
  if (!frame) {
    if (viewId || frameId) throw new ServiceError("bad_request","所选截面已不可用。");
    return {...result,frame:null,view:null,history:[],watches:[]};
  }
  const frames=data.frames.filter(f=>Date.parse(f.asOf)<=Date.parse(frame.asOf));
  const prev=frames.filter(f=>Date.parse(f.asOf)<Date.parse(frame.asOf)).sort((a,b)=>Date.parse(b.asOf)-Date.parse(a.asOf))[0];
  const published=versions(ctx,pack.id,frame.date);
  let current:Viewpoint|undefined;
  if (viewId) {
    current=published.find(v=>v.id===viewId && v.frameId===frame.id);
    if (!current) throw new ServiceError("bad_request","该版本与所选人物、交易日或截面不对应。");
  } else {
    const cutoff=new Date(Math.min(Date.parse(frame.asOf),Date.parse(frame.date+"T23:59:59.999+08:00"))).toISOString();
    const book=buildBook(pack,cutoff);
    const window=frame.kind==="close"?readMentorMarketWindow(ctx,frame.date,Date.parse(frame.asOf)):undefined;
    const evidence=viewpointEvidence(book,frame,window);
    const basis=digest([deskVersion,pack.id,pack.version,frame.id,book,window,evidence]);
    const runtime=llm?digest([llm.provider,llm.model,llm.baseURL]):undefined;
    current=published.filter(v=>v.basis===basis && v.mode==="ai" && (!runtime || v.runtime===runtime)).at(-1);
    if (!current) {
      const base=baseline(pack,frame,prev,evidence,basis,book,window);
      if (llm && runtime) {
        const key=JSON.stringify([ctx.dataRoot,basis,runtime]);
        let task=pending.get(key);
        if (!task) {
          task=generate(ctx,base,frame,prev,llm,runtime,run).finally(()=>pending.delete(key));
          pending.set(key,task);
        }
        current=await task;
      } else current=base;
      const prior=published.filter(v=>v.playbook && Date.parse(v.asOf)<Date.parse(frame.asOf) && v.mode===current!.mode && v.runtime===current!.runtime)
        .sort((a,b)=>Date.parse(b.asOf)-Date.parse(a.asOf))[0];
      if (prior) {
        const before=prior.directions.find(d=>d.rank==="主攻观察"), after=current.directions.find(d=>d.rank==="主攻观察");
        if (before?.id!==after?.id) current={...current,change:(after?"主攻转为"+after.theme+" · "+after.role:"撤销原主攻 "+before?.theme)+"。"+current.change};
      }
      const saved=saveVersion(ctx,current.mode==="rules"?{...current,notice:base.notice}:current);
      // A transient provider failure describes this request, never the cached rules.
      current={...saved,notice:current.notice};
    }
  }
  const history=versions(ctx,pack.id,frame.date).filter(v=>Date.parse(v.asOf)<=Date.parse(frame.asOf))
    .sort((a,b)=>Date.parse(b.asOf)-Date.parse(a.asOf))
    .map(v=>({id:v.id,frameId:v.frameId,asOf:v.asOf,mode:v.mode,headline:v.headline,change:v.change,hasPlaybook:!!v.playbook}));
  return {...result,frame:{id:frame.id,slot:frame.slot,asOf:frame.asOf,kind:frame.kind,gaps:frame.gaps,
    marketScope:!viewId || current.readout?frame.marketScope:undefined,
    facts:viewId?current.evidence.filter(e=>e.kind==="盘面事实" && !e.id.endsWith("/sessions")).map(e=>({id:e.id,label:e.title,value:e.text,source:e.source,group:e.group})):
      frame.facts.map(f=>({id:f.id,label:f.label,value:f.text,source:f.source,group:factGroup(f)}))},
    view:!current.playbook?{...current,notice:"历史稿 · 使用当时的原文检索依据生成。"+current.notice}:
      viewId && !current.readout?{...current,notice:"历史稿 · 按发布时保存的行情与手册回放。"+current.notice}:current,history,watches:visibleWatches(ctx,frame,frames)};
}

export async function askViewpoint(ctx:ServiceContext, pack:MentorPack, input:Record<string,unknown>, run=lightChatTurn) {
  const date=inputString(input,"date",10), viewId=inputString(input,"viewId",64), frameId=inputString(input,"frameId",160);
  const question=inputString(input,"question",1200)?.trim();
  const llm=checkLlmShape(input.llm);
  if (!question || !llm || !date || !z.iso.date().safeParse(date).success)
    throw new ServiceError("bad_request","请选择模型、已保存的观点并输入问题。");
  const v=versions(ctx,pack.id,date).find(row=>row.id===viewId && row.frameId===frameId);
  if (!v) throw new ServiceError("bad_request","找不到当前人物、日期和截面对应的观点。");
  if (v.playbook && !v.evidence.some(e=>e.ruleId || e.kind==="人物打法")) {
    return {answer:"这一版只有共用盘面记录。手册在当前时点没有可应用的人物方法，无法据此判断这位游资会怎样取舍。",evidenceIds:v.evidenceIds};
  }
  const prioritized=[...v.evidence].sort((a,b)=>Number(v.evidenceIds.includes(b.id))-Number(v.evidenceIds.includes(a.id)));
  const refs=referenceMenu(prioritized,800);
  if (!refs.sources.some(e=>e.kind==="盘面事实") || refs.sources.every(e=>e.kind==="盘面事实"))
    throw new ServiceError("bad_request","本版缺少可同时引用的人物资料或盘面事实。");
  const outputSchema=z.toJSONSchema(followSchema.extend({evidenceIds:z.array(z.enum(refs.ids)).min(1).max(refs.ids.length)}));
  const contextText=JSON.stringify({date,asOf:v.asOf,mentor:pack.name,mode:v.mode,headline:v.headline,summary:v.summary,
    versionType:v.playbook?"打法手册推演":"历史原文检索稿",methodLevel:v.readout?.level,methodScope:v.readout?.notice,
    rules:v.playbook?.rules.filter(r=>refs.provided.some(e=>e.ruleId===r.id)).map(r=>({id:r.id,title:r.title,logic:r.logic,limits:r.limits,
      sources:r.sources.map(s=>({date:s.date,title:s.title,role:s.role})),status:r.status,basis:r.reading?.basis,
      checks:r.checks.map(c=>({date:c.date,expected:c.expected,observed:c.observed,result:c.result}))})),
    directions:v.directions.map(d=>({theme:d.theme,role:d.role,rank:d.rank,play:d.play,trigger:d.trigger,cancel:d.cancel})),sources:refs.sources});
  let repair="";
  for (let attempt=0;attempt<2;attempt++) {
    const response=await run({...ctx,numberGate:false,contextText,outputSchema},{llm,session:"mentor-viewpoint-followup",
      message:followupMessage(question,repair)});
    try {
      if (response.redacted || response.numbers_masked) throw new Error("内容或数字未通过校验。");
      const raw=response.reply.trim().replace(/^\x60\x60\x60(?:json)?\s*/i,"").replace(/\s*\x60\x60\x60$/,"");
      const reply=followSchema.parse(JSON.parse(raw)),ids=refs.resolve(reply.evidenceIds);
      validateClaims(reply.answer,ids,refs.provided);
      if (v.playbook) {
        checkAttribution(reply.answer,v.readout?.level==="secondary");
        const leader=v.directions.find(d=>d.rank==="主攻观察");
        checkDeskConclusion(reply.answer,!!leader && reply.answer.includes(leader.theme));
      }
      return {answer:reply.answer,evidenceIds:ids};
    } catch (e) {
      repair=followupRepair(e);
    }
  }
  throw new ServiceError("bad_request","这次答复未能通过当前截面的引用核对，请查看原始资料或重试。");
}
