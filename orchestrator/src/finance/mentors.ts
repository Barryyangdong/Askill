import fs from "node:fs";
import { renderPrompt } from "../prompt_catalog.ts";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { sha256Text } from "../fsutil.ts";
import { checkLlmShape, ServiceError, type ServiceContext } from "../service.ts";
import { userStore } from "../user_store.ts";
import { jsonText } from "./mentor_store.ts";
import { NO_ROUTE, segmentTable, type SegmentRequest, type SegmentRoute } from "../http/segment_table.ts";
import { lightChatTurn } from "../light_chat.ts";
import { mentorShortline } from "./mentor_shortline.ts";
import { mentorToday } from "./mentor_market.ts";
import { archiveMeasurements } from "./mentor_case_comparison.ts";
import { buildMethodReadings, methodCounts } from "./mentor_method_rules.ts";
import { buildMentorPlaybook } from "./mentor_playbook.ts";
import { distillMentorPlaybook, packWithLocalPlaybook } from "./mentor_playbook_study.ts";
import { mentorRetrievalFingerprint } from "./mentor_retrieval.ts";
import { mentorInsight } from "./mentor_insight.ts";
import { isHoldingsSnapshot, packEvidenceAtClose } from "./mentor_pack_evidence.ts";
import { archivePath, archiveRecordSchema, dialogueSchema, registerArchive } from "./mentor_archive_evidence.ts";
import { importMentorMaterial, listMentorMaterials, mentorMaterialEvidence } from "./mentor_materials.ts";
import { askMentor, savedSynthesis, synthesizeMentor, withMaterialEvidence } from "./mentor_interpretation.ts";
import { itemsByDate, LEDGER_KIND, shortlineVerifyAct } from "./shortline/verification.ts";
import { ledgerList } from "../service.ts";
import { askViewpoint, mentorViewpoint } from "./mentor_viewpoint.ts";
import { reviewIntradayWatches, updateViewWatch } from "./mentor_view_observations.ts";
import { trainingWindow, type TrainingAnswer } from "./mentor_training.ts";
import { hasMentorPersona, listMentorJournal, versionsOf, writeMentorJournal } from "./mentor_journal.ts";
import { mentorBoard, mentorLedger, mentorPersonaView } from "./mentor_board.ts";
import { mentorDeedImage, mentorDeeds, mentorDeedsMonth } from "./mentor_trades.ts";

const idPattern = /^[a-z][a-z0-9_-]{0,63}$/;
const sourceUrl = z.url({protocol: /^https?$/});
const isoDay = z.iso.date();
const publicationStamp=z.string().regex(/^\d{4}-\d{2}-\d{2}(?: (?:[01]\d|2[0-3]):[0-5]\d)?$/).refine(s=>isoDay.safeParse(s.slice(0,10)).success);
const marketSchema = z.object({pct:z.number(), d5:z.number(), d20:z.number()});
const revealSchema = z.object({
  action:z.enum(["open","no_open","unknown"]), summary:z.string().trim().min(1),
  sources:z.array(z.string().trim().min(1)).min(1),
  publishedAt:publicationStamp.optional(),
  sourcePosts:z.array(z.object({title:z.string().trim().min(1),url:sourceUrl,archivePath:archivePath.optional()})).optional(),
});
const label = z.string().trim().min(1);
const sceneSchema = z.object({
  asOf:label,
  metrics:z.array(z.object({key:label,label,value:z.number(),unit:z.string(),definition:label,source:label,
    members:z.array(z.string().regex(/^\d{6}$/)).max(4).optional()})),
  missing:z.array(z.object({label,reason:label})),
});
const exampleSchema = z.object({caseId:z.string().regex(idPattern),note:label});
const marketEvidenceNeeds = z.array(z.enum(["theme_followthrough","stock_price_volume","dragon_activity"])).optional();
const methodSchema = z.object({
  rule:z.object({input:z.enum(["breadth","premium","position"]),op:z.enum(["lt","lte","gt","gte"]),threshold:z.number(),expected:z.enum(["open","no_open"])}).optional(),
  id:z.string().regex(idPattern),title:label,principle:label,trigger:label,limits:label,quoteDate:label,
  quoteUrl:sourceUrl.optional(),support:exampleSchema.optional(),counter:exampleSchema.optional(),marketEvidenceNeeds,
  pairedEvidence:z.object({date:z.iso.date(),stock:label,source:label,note:label}).optional(),
  testResult:z.object({total:z.int().nonnegative(),known:z.int().nonnegative(),
    support:z.int().nonnegative(),counter:z.int().nonnegative()})
    .refine(r=>r.total>=r.known && r.support+r.counter===r.known).optional(),
});
const lessonSchema = z.object({
  id:z.string().regex(idPattern), date:z.iso.date(), nextDate:z.iso.date(), prompt:z.string().trim().min(1),
  evidenceType:z.literal("author_post").optional(),
  market:marketSchema, holdingCount:z.int().nonnegative().nullable(), positionPct:z.number().min(0).max(100).nullable(), reveal:revealSchema, scene:sceneSchema.optional(),
  context:z.object({text:label,source:label,url:sourceUrl,archivePath:archivePath.optional(),date:publicationStamp}).optional(),
}).refine(c => c.date < c.nextDate && (!c.scene || c.scene.asOf === c.date + "T15:00:00+08:00") &&
  (!c.context || packEvidenceAtClose(c.context.date,c.date)) && (!c.reveal.publishedAt || c.reveal.publishedAt.slice(0,10)>=c.nextDate) &&
  (c.evidenceType!=="author_post" || !!c.reveal.publishedAt));
const packSchema = z.object({
  formatVersion:z.literal(1).optional(),displayOrder:z.int().nonnegative().optional(),
  id:z.string().regex(idPattern),name:z.string().trim().min(1),summary:z.string(),version:z.string().trim().min(1),
  validationSummary:z.string().optional(),
  archiveEvidence:z.literal(true).optional(),
  sourceExercises:z.array(z.object({prompt:label,quoteUrl:sourceUrl,quoteDate:publicationStamp.optional()})).optional(),
  archiveResources:z.object({
    home:z.string().regex(/^\/mentor-archives\/people\/[a-z][a-z0-9_-]*\.html$/).optional(),
    dialogues:z.string().regex(/^\/mentor-dialogues\/[a-z][a-z0-9_-]*\.json$/).optional(),
  }).optional(),
  records:z.array(archiveRecordSchema).optional(),dialogues:z.array(dialogueSchema).optional(),
  referenceProfile:z.object({source:label,url:sourceUrl,asOf:z.iso.date(),scope:label,
    metrics:z.array(z.object({label,value:label})),rules:z.array(z.object({
      title:label,condition:label,observation:label.optional(),weight:z.number().optional(),marketEvidenceNeeds,
      limits:label.optional(),reversal:label.optional(),sourceLinks:z.array(z.object({date:isoDay,url:sourceUrl})).optional(),
    })),invalidation:label}).optional(),
  behavior:z.object({title:label,scope:label,interpretation:label,source:label,
    metrics:z.array(z.object({label,value:label,comparison:label})).min(1)}).optional(),
  quotes:z.array(z.object({origin:z.enum(["firsthand","secondary"]).optional(),date:publicationStamp,
    text:z.string().trim().min(1),source:z.string().trim().min(1),url:sourceUrl,archivePath:archivePath.optional()})),
  cases:z.array(lessonSchema),methods:z.array(methodSchema).default([]),
}).superRefine((p,ctx) => {
  const ids = new Set(p.cases.map(c=>c.id));
  const issue=(path:(string|number)[],message:string)=>ctx.addIssue({code:"custom",path,message});
  if (ids.size!==p.cases.length) issue(["cases"],"案例编号重复");
  if (new Set(p.methods.map(m=>m.id)).size!==p.methods.length) issue(["methods"],"方法编号重复");
  const dates=new Set<string>();
  const sources=new Map<string,number>();
  const datedSources=new Map<string,number>();
  for (const q of p.quotes) {
    if (q.origin==="secondary" || isHoldingsSnapshot(q.text)) continue;
    dates.add(q.date);
    sources.set(q.url,(sources.get(q.url) ?? 0)+1);
    const key=q.date+" "+q.url;
    datedSources.set(key,(datedSources.get(key) ?? 0)+1);
  }
  p.methods.forEach((m,i)=>{
    if (!(m.quoteUrl ? datedSources.has(m.quoteDate+" "+m.quoteUrl) : dates.has(m.quoteDate))) issue(["methods",i,"quoteDate"],"找不到匹配日期与出处的本人原话");
    for (const role of ["support","counter"] as const) if (m[role] && !ids.has(m[role].caseId)) issue(["methods",i,role],"引用了不存在的案例");
    if (m.support && m.support.caseId===m.counter?.caseId) issue(["methods",i,"counter"],"支持例与反例需要不同的案例");
  });
  p.sourceExercises?.forEach((exercise,i)=>{
    if ((exercise.quoteDate ? datedSources.get(exercise.quoteDate+" "+exercise.quoteUrl) : sources.get(exercise.quoteUrl))!==1) issue(["sourceExercises",i,"quoteUrl"],"请用链接及可选的 quoteDate 唯一定位本人原话");
  });
  p.dialogues?.forEach((d,i)=>{if (d.answerAuthor!==p.name) issue(["dialogues",i,"answerAuthor"],"答复人须与人物名称一致");});
});
type Pack = z.infer<typeof packSchema>;
export type MentorPack = Pack;
type Reveal = z.infer<typeof revealSchema>;
type Choice = Reveal["action"];
export type MentorCase = z.infer<typeof lessonSchema>;
interface Answer { packVersion: string; choice: Choice; reason: string; condition: string; at: string; hinted: boolean }
interface Attempt extends Answer {
  caseId: string; evidenceType?: "author_post"; hintSources?: string[]; reveal: Reveal; feedback: string; revision?: string; revisionAt?: string; coach?: string;
}
interface Plan extends Answer { date: string; market?: MentorCase["market"]; asOf?: string; review?: string; reviewAt?: string }
interface History { drills?:TrainingAnswer[]; attempts: Attempt[]; plans: Plan[]; hintedCases: string[]; hintedDates: string[]; hintSources?: Record<string,string[]> }
function hintsFor(state:History, caseId:string):string[] {
  return state.hintSources && Object.hasOwn(state.hintSources,caseId) ? state.hintSources[caseId] : [];
}
function markHint(state:History, caseId:string, source:string) {
  if (!state.hintedCases.includes(caseId)) state.hintedCases.push(caseId);
  state.hintSources ??= {};
  const sources = hintsFor(state,caseId);
  if (!sources.includes(source)) state.hintSources[caseId] = [...sources,source];
}
function invalid(message: string): never { throw new ServiceError("bad_request", message); }
function field(body: Record<string, unknown>, key: string, limit = 1200): string {
  const v = body[key];
  if (typeof v !== "string" || !v.trim() || v.trim().length > limit) invalid("内容缺失或过长：" + key);
  return v.trim();
}
function answer(body: Record<string, unknown>, hinted: boolean, packVersion: string): Answer {
  const choice = body.choice;
  if (choice !== "open" && choice !== "no_open" && choice !== "unknown") invalid("请选择出手判断");
  return {choice, packVersion, reason: field(body, "reason"), condition: field(body, "condition"), hinted, at: new Date().toISOString()};
}
/** 学习记录：文档 `mentor-study/<人物>.json` */
const parseHistory = (body: string | null): History => body === null ? { attempts: [], plans: [], hintedCases: [], hintedDates: [] } : JSON.parse(body) as History;
async function readHistory(ctx: ServiceContext, id: string): Promise<History> {
  return parseHistory((await userStore(ctx.dataRoot).docs.get("mentor-study", id))?.body ?? null);
}
/** 学习记录的读-改-写是一次原子更新（并发的作答不互相覆盖）：`fn` 同步，`keep: true` = 没改、不写 */
function updateHistory<R>(ctx: ServiceContext, id: string, fn: (state: History) => { result: R; keep?: boolean }): Promise<R> {
  return userStore(ctx.dataRoot).docs.update("mentor-study", id, (cur) => {
    const state = parseHistory(cur);
    const { result, keep } = fn(state);
    return { body: keep ? undefined : jsonText(state), result };
  });
}
const loadedPacks = new Map<string,{stamp:string;pack:Pack}>();
function fileStamp(file:string) {
  const stat=fs.statSync(file,{bigint:true});
  return [stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(":");
}
/** 解析一份人物包（按 stamp 缓存最近 32 份）；evidence = 内置人物包旁边的原始记录文件 */
function packFrom(cacheKey: string, id: string, stampOf: () => { stamp: string; evidence?: string; evidenceStamp: string }, read: () => string): Pack {
  try {
    const {stamp, evidence, evidenceStamp} = stampOf();
    const cached=loadedPacks.get(cacheKey);
    if (cached?.stamp===stamp) return cached.pack;
    const raw=read();
    const pack = packSchema.parse(JSON.parse(raw));
    const inline=!!(pack.records?.length || pack.dialogues?.length);
    if (pack.id === id && (!pack.archiveEvidence || evidenceStamp || inline)) {
      registerArchive(pack,sha256Text(raw)+"|"+evidenceStamp,pack.archiveEvidence && evidenceStamp ? evidence : undefined);
      if (inline) pack.archiveEvidence=true;
      loadedPacks.set(cacheKey,{stamp,pack});
      if (loadedPacks.size>32) loadedPacks.delete(loadedPacks.keys().next().value!);
      return pack;
    }
  } catch { /* Report a bounded user-facing error; never expose the raw source file. */ }
  return invalid("人物资料包格式异常：" + id);
}
/** 内置人物包（仓库 knowledge/mentors） */
function loadPack(dir: string, id: string): Pack {
  if (!idPattern.test(id)) invalid("人物编号无效");
  const file = path.join(dir, id + ".json");
  if (!fs.existsSync(file)) invalid("没有找到该人物资料包");
  const evidence=path.join(dir,"evidence",id+".json");
  return packFrom(file, id, () => {
    const evidenceStamp=fs.existsSync(evidence) ? fileStamp(evidence) : "";
    return {stamp:fileStamp(file)+"|"+evidenceStamp, evidence, evidenceStamp};
  }, () => fs.readFileSync(file,"utf8"));
}
/** 本机收录的人物包：文档 `mentor-profiles/<id>.json` */
async function loadCustomPack(ctx: ServiceContext, id: string): Promise<Pack> {
  if (!idPattern.test(id)) invalid("人物编号无效");
  const doc = await userStore(ctx.dataRoot).docs.get("mentor-profile", id);
  if (!doc) invalid("没有找到该人物资料包");
  return packFrom(`${path.resolve(ctx.dataRoot)}|mentor-profile|${id}`, id, () => ({stamp:String(doc.version), evidenceStamp:""}), () => doc.body);
}
async function studyMaterials(ctx: ServiceContext, pack: Pack) {
  const materials = await mentorMaterialEvidence(ctx, pack.id, new Date().toISOString());
  const quotes = pack.quotes.filter(q=>q.origin !== "secondary" && !isHoldingsSnapshot(q.text));
  const seen = new Set(materials.length ? quotes.map(q => JSON.stringify([q.text, q.url])) : []);
  const secondarySources = new Map<string,{title:string;date:string;url:string;text:string}>();
  for (const q of pack.quotes.filter(q=>q.origin === "secondary")) {
    secondarySources.set(JSON.stringify([q.source,q.url,q.date,q.text]),{title:q.source,date:q.date,url:q.url,text:q.text});
  }
  for (const item of materials) {
    if (item.kind === "secondary") {
      const key = JSON.stringify([item.title,item.sourceUrl,item.date]);
      const source = secondarySources.get(key);
      if (source) source.text += "\n" + item.excerpt;
      else secondarySources.set(key,{title:item.title,date:item.date,url:item.sourceUrl,text:item.excerpt});
      continue;
    }
    if (!item.selfReported || item.kind === "trades") continue;
    const key = JSON.stringify([item.excerpt, item.sourceUrl]);
    if (seen.has(key)) continue;
    seen.add(key);
    quotes.push({ date: item.date, text: item.excerpt, source: item.title, url: item.sourceUrl });
  }
  return {quotes,secondarySources:[...secondarySources.values()]};
}

function defaultExercises(quotes: Pack["quotes"]) {
  const counts = new Map<string,number>();
  for (const q of quotes) {
    const key=q.url+" "+q.date;
    counts.set(key,(counts.get(key) ?? 0)+1);
  }
  return quotes.filter(q=>counts.get(q.url+" "+q.date)===1).slice(0,3).map(q=>({
    quoteUrl:q.url,quoteDate:q.date,prompt:q.date+" 的发言中，作者怎样说明自己的判断？请结合原文核对。",
  }));
}

function localFeedback(item: MentorCase, a: Answer): string {
  const diff = item.reveal.action === "unknown" ? "历史记录不足以核定动作。" : a.choice === item.reveal.action ? "你的选择与这次记录一致。" : "你的选择与这次记录有差异。";
  const inquiry = item.evidenceType==="author_post" ? "复核哪些公开线索支持你对次日是否买入的判断。" : item.holdingCount===null ? "前一交易日的持仓未公开，复核你的判断是否有当时的公开依据。" :
    item.holdingCount > 0 ? "检查你的依据是否区分了原持仓与新开仓。" : "检查你的依据是否说明从空仓转为持仓需要观察什么。";
  return (item.evidenceType === "author_post" ? "本题依据作者公开帖中的自述核对。" : "") + diff + inquiry + "回看你写的条件“" + a.condition.slice(0,160) + "”，它在下一交易日能被哪一项数据证实或推翻？";
}

type MentorServices = {today: typeof mentorToday; coach: typeof lightChatTurn; shortline: typeof mentorShortline};
const DEFAULT_MENTOR_SERVICES: MentorServices = {today: mentorToday, coach: lightChatTurn, shortline: mentorShortline};

/** 人物接口每次处理都要的上下文:目录在命中路由时就解析(与原来一样,早于任何业务校验) */
interface MentorEnv {
  ctx: ServiceContext;
  services: MentorServices;
  /** 内置人物包目录 */
  dir: string;
  card: (p: Pack) => ReturnType<typeof mentorCard>;
}

async function mentorCard(ctx: ServiceContext, p: Pack) {
  return {id:p.id, name:p.name, summary:p.summary, version:p.version, caseCount:p.cases.length, quoteCount:(await studyMaterials(ctx,p)).quotes.length,...(p.displayOrder!==undefined && {displayOrder:p.displayOrder}),...(hasMentorPersona(ctx.repoRoot,p.id) && {persona:true})};
}

function mentorEnv(ctx: ServiceContext, services: MentorServices): MentorEnv {
  const dir = path.join(ctx.repoRoot, "knowledge", "mentors");
  return {ctx, services, dir, card: (p) => mentorCard(ctx, p)};
}

async function listMentors({ctx, dir, card}: MentorEnv) {
  const builtin = fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => /^[a-z][a-z0-9_-]*\.json$/.test(name)).sort().map(name => name.slice(0,-5)) : [];
  const custom = (await userStore(ctx.dataRoot).docs.list("mentor-profile")).map(d => d.id).filter(id => /^[a-z][a-z0-9_-]*$/.test(id)).sort();
  const mentors: Awaited<ReturnType<typeof mentorCard>>[] = [];
  for (const [id, isCustom] of [...builtin.map(id => [id, false] as const), ...custom.map(id => [id, true] as const)]) {
    try {
      mentors.push(await card(isCustom ? await loadCustomPack(ctx, id) : loadPack(dir, id)));
    } catch (error) {
      if (!(error instanceof ServiceError)) throw error;
    }
  }
  mentors.sort((a,b)=>(a.displayOrder??Number.MAX_SAFE_INTEGER)-(b.displayOrder??Number.MAX_SAFE_INTEGER));
  return mentors;
}

async function importPack({ctx, dir, card}: MentorEnv, body: SegmentRequest["body"]) {
  const input=await body(32*1024*1024);
  const parsed=packSchema.safeParse(input);
  if (!parsed.success) invalid("人物包校验失败："+parsed.error.issues.slice(0,4).map(e=>e.path.join(".")+" "+e.message).join("；"));
  const incoming=parsed.data;
  const extra=Object.keys(input).filter(k=>!Object.hasOwn(incoming,k));
  if (extra.length) invalid("人物包含有未识别的字段："+extra.join("、"));
  if (["import-pack","pack-schema","board"].includes(incoming.id)) invalid("该人物编号用于人物包接口，请更换编号");
  const filename=incoming.id+".json";
  if (fs.existsSync(path.join(dir,filename))) invalid("此编号属于内置人物。请在素材管理追加资料，或为新人物使用独立编号");
  if (incoming.archiveEvidence && !incoming.records?.length && !incoming.dialogues?.length) invalid("单文件导入需要在 records 或 dialogues 中提供配套原始记录");
  for (const resource of Object.values(incoming.archiveResources ?? {})) {
    if (!["public","dist"].some(folder=>fs.existsSync(path.join(ctx.repoRoot,"desktop",folder,resource.slice(1))))) invalid("本机没有安装人物包引用的静态档案："+resource);
  }
  // 比对旧版和写入是一次原子更新：同时导入同一编号不会互相覆盖
  await userStore(ctx.dataRoot).docs.update("mentor-profile", incoming.id, (cur) => {
    if (cur !== null) {
      const previous=packSchema.parse(JSON.parse(cur));
      if (isDeepStrictEqual(previous,incoming)) return {result:null};
      if (previous.name!==incoming.name) invalid("该编号已经属于其他人物");
      const empty=!previous.quotes.length && !previous.cases.length && !previous.methods.length && !previous.records?.length && !previous.dialogues?.length && !previous.referenceProfile && !previous.behavior;
      if (!empty && previous.version===incoming.version) invalid("同版本的内容不同。追加资料请更新 version");
      for (const key of ["cases","quotes","methods","records","dialogues","sourceExercises"] as const) {
        const entries=new Set((incoming[key] ?? []).map(row=>JSON.stringify(row)));
        if (previous[key]?.some(row=>!entries.has(JSON.stringify(row)))) invalid("追加版本需要保留原有的 "+key+" 记录");
      }
    }
    return {body:jsonText(incoming),result:null};
  });
  return card(await loadCustomPack(ctx,incoming.id));
}

async function createMentor(env: MentorEnv, body: SegmentRequest["body"]) {
  const {ctx, card} = env;
  const mentors = await listMentors(env);
  const name = field(await body(), "name", 36).normalize("NFKC").trim();
  if (!name || /[\u0000-\u001f<>]/u.test(name)) invalid("人物名称含有无效字符");
  const existing = mentors.find(p => p.name === name);
  if (existing) return existing;
  const id = "person-" + sha256Text(name).slice(0, 20);
  await userStore(ctx.dataRoot).docs.update("mentor-profile", id, (cur) =>
    cur === null ? {body:jsonText({id,name,version:"1",summary:"由本地收录的公开资料建立人物档案。",methods:[],quotes:[],cases:[]}),result:null} : {result:null});
  return card(await loadCustomPack(ctx, id));
}

/** 某一位人物之下的接口:base 只有原始人物包;其余接口拿合并了本机方法沉淀的 pack 与学习记录文件 */
interface PersonEnv extends MentorEnv { basePack: Pack }
interface StudyEnv extends PersonEnv { pack: Pack }

/** 只用原始人物包的接口(在合并本机沉淀之前处理) */
const BASE_PERSON_ROUTES: readonly SegmentRoute<PersonEnv>[] = [
  {method:"POST", path:"distill", handle: async ({body}, {ctx,basePack,services}) => distillMentorPlaybook(ctx,basePack,await body(),services.coach)},
];

const INSIGHT_ACTIONS = ["insight","ask","condition","synthesis"] as const;

async function insightAction(action: (typeof INSIGHT_ACTIONS)[number], body: SegmentRequest["body"], {ctx,pack,services}: StudyEnv) {
  const input = await body();
  const date = action === "insight" && input.date === undefined ? undefined : field(input, "date", 10);
  const result = await mentorInsight(ctx, pack, date, undefined, action === "insight" && input.refresh === true);
  const insight = withMaterialEvidence(result, result.asOf ? await mentorMaterialEvidence(ctx, pack.id, result.asOf, pack.cases) : [], pack);
  // A later wall clock on the same evening is not a change of evidence.
  const basis = sha256Text(JSON.stringify({...insight,retrieval:mentorRetrievalFingerprint(pack,insight),asOf:undefined,evidence:insight.evidence.map(e=>({
    ...e,source:e.source.replace(/ · \d{4}-\d{2}-\d{2}T[\d:.+-]+Z?$/, ""),
  }))})).slice(0, 24);
  if (input.basis !== undefined && input.basis !== basis) throw new ServiceError("stale_mentor_basis","研判依据已更新，请刷新研判后重试。");
  async function noteHints(caseIds: string[]) {
    if (!caseIds.length) return;
    await updateHistory(ctx, pack.id, (state) => {
      const added = caseIds.filter(id => !hintsFor(state,id).includes("人物研判对照"));
      for (const id of added) markHint(state,id,"人物研判对照");
      return {result:null, keep:!added.length};
    });
  }
  if (action === "ask" || action === "synthesis") {
    const reply = action === "ask" ? await askMentor(ctx, pack, insight, input, services.coach)
      : await synthesizeMentor(ctx,pack,insight,basis,input,services.coach);
    if (action === "synthesis" && reply.mode !== "ai") {
      const archivedSynthesis = await savedSynthesis(ctx,pack,insight.date,basis);
      if (archivedSynthesis) return {...reply,archivedSynthesis};
    }
    await noteHints(reply.evidence.flatMap(item => item.caseId ? [item.caseId] : []));
    return reply;
  }
  if (action === "condition") {
    const condition = insight.conditions.find(item => item.metric === input.metric);
    if (!condition) invalid("本次研判没有这条可验证的条件");
    await shortlineVerifyAct(ctx, {action:"append",date:insight.date,items:[condition]}, AbortSignal.timeout(60_000));
    return {date:insight.date,metric:condition.metric};
  }
  await noteHints(insight.hintedCaseIds);
  const stored = insight.conditions.length ? itemsByDate((await ledgerList(ctx, LEDGER_KIND))[LEDGER_KIND] ?? []).byDate.get(insight.date) ?? [] : [];
  const referenceChecks = pack.referenceProfile && packEvidenceAtClose(pack.referenceProfile.asOf,insight.date)
    ? pack.referenceProfile.rules.map(rule => ({title:rule.title, observation:rule.observation ?? rule.condition}))
    : [];
  return {...insight,basis,referenceChecks,synthesis:await savedSynthesis(ctx,pack,insight.date,basis,input.llm),savedMetrics:insight.conditions.filter(c => stored.some(s => s.metric === c.metric && s.direction === c.direction)).map(c => c.metric)};
}

/** 人物学习页的整份档案(GET /mentors/:id) */
export type MentorStudyProfile = Awaited<ReturnType<typeof studyProfile>>;

async function studyProfile({ctx,pack}: StudyEnv) {
  const state = await readHistory(ctx, pack.id);
  const {quotes,secondarySources} = await studyMaterials(ctx,pack);
  const playbook=buildMentorPlaybook(pack,new Date().toISOString());
  const capabilities = {methods:playbook.rules.length>0 || !!pack.referenceProfile || pack.methods.length > 0 || secondarySources.length > 0, practice:pack.cases.length > 0,
    quotes:quotes.length > 0, plans:true};
  const archiveResources=pack.archiveResources ?? (pack.archiveEvidence && !pack.records && !pack.dialogues ? {home:"/mentor-archives/people/"+pack.id+".html",dialogues:"/mentor-dialogues/"+pack.id+".json"} : {});
  return {id:pack.id,name:pack.name,summary:pack.summary,version:pack.version,caseCount:pack.cases.length,quoteCount:quotes.length,archiveEvidence:pack.archiveEvidence === true,capabilities,quotes,secondarySources,behavior:pack.behavior,referenceProfile:pack.referenceProfile,
    playbook,sourceExercises:pack.sourceExercises ?? defaultExercises(quotes),recordCount:pack.records?.length ?? 0,
    archiveResources:{...archiveResources,...(pack.dialogues?.length && {dialogues:"/api/mentors/"+pack.id+"/dialogues"})},
    methods:pack.methods.map(({support,counter,...method}) => ({
      ...method,testResult:methodCounts(pack,method.id) ?? method.testResult,exampleIds:[support,counter].flatMap(e=>e?[e.caseId]:[]).sort(),
    })),
    cases:pack.cases.map(({id,date,nextDate,prompt,market,holdingCount,positionPct,scene,context,evidenceType}) => {
      const facts=archiveMeasurements({date,market,scene});
      const prefix=pack.id+"/market/"+date+"/";
      const evidence = [
        ...(facts.breadth===null ? [] : [{id:prefix+"breadth",kind:"market",date,title:"市场广度",text:`历史涨跌幅样本中上涨占涨跌家数的 ${facts.breadth.toFixed(2)}%，分母剔除平盘。`,source:scene!.metrics.find(m=>m.key==="up")!.source}]),
        ...(facts.premium===null ? [] : [{id:prefix+"feedback",kind:"market",date,title:"昨日近涨停组平均涨幅",text:`昨日近涨停组平均涨幅 ${facts.premium.toFixed(2)}%`,source:scene!.metrics.find(m=>m.key==="premium")!.source}]),
        ...(positionPct===null ? [] : [{id:pack.id+"/position/"+date,kind:"behavior",date,title:"历史收盘仓位",text:`${positionPct}%`,source:"人物资料包 · 收盘仓位"}]),
      ];
      const rules=buildMethodReadings(pack,date,{...facts,position:positionPct},{breadth:facts.breadth===null?undefined:prefix+"breadth",premium:facts.premium===null?undefined:prefix+"feedback",position:pack.id+"/position/"+date});
      const ids = new Set(rules.flatMap(rule=>rule.evidenceIds));
      return {id,date,nextDate,prompt,market,holdingCount,positionPct,scene,...(context && {context}),...(evidenceType && {evidenceType}),hinted:state.hintedCases.includes(id),hintSources:hintsFor(state,id),
        methodRules:rules,methodRuleEvidence:evidence.filter(e=>ids.has(e.id))};
    }),
    attempts:state.attempts, plans:state.plans};
}

async function todayView(method: string, {ctx,pack,services}: StudyEnv) {
  const today = await services.today(ctx, pack.cases);
  const shortline = today.date && today.status !== "unavailable"
    ? await services.shortline(ctx,today.date) : null;
  const validation = typeof pack.validationSummary === "string" ? pack.validationSummary : "";
  if (method === "GET") {
    const summary = today.matches.length ? "可展开历史对照，或先写下自己的判断。" : today.summary;
    return {...today, shortline, summary:summary + validation, matches:[]};
  }
  if (today.status === "ready" && today.date) {
    const date = today.date;
    await updateHistory(ctx, pack.id, (state) => {
      state.hintedDates = [...new Set([...state.hintedDates, date])];
      for (const match of today.matches) markHint(state,match.caseId,"今日盘面对照");
      return {result:null};
    });
  }
  return {...today, shortline, summary:today.summary + validation};
}

async function planAction(action: "plan" | "review", body: SegmentRequest["body"], {ctx,pack,services}: StudyEnv) {
  const input = await body();
  const date = field(input,"date",10);
  const today = await services.today(ctx,pack.cases);
  return updateHistory(ctx, pack.id, (state) => {
    let plan = state.plans.find(p=>p.date === date);
    if (action === "plan") {
      if (plan) return {result:plan, keep:true};
      if (today.date !== date || today.status !== "ready" || !today.asOf || !today.market) invalid("请使用已更新的完整收盘数据保存计划");
      plan = {date,market:today.market,asOf:today.asOf,...answer(input,state.hintedDates.includes(date),pack.version)};
      state.plans.push(plan);
    } else {
      if (!plan || today.status === "unavailable" || !today.date || today.date <= date) invalid("需要下一交易日的收盘数据后再复核计划");
      plan.review = field(input,"review"); plan.reviewAt = new Date().toISOString();
    }
    return {result:plan};
  });
}

/** 练习类接口的公共前置:读请求体、找题(顺序与报错同原来);改学习记录的在各自的原子更新里再找初答 */
async function practice(body: SegmentRequest["body"], {pack}: StudyEnv) {
  const input = await body();
  const item = pack.cases.find(c=>c.id === input.caseId);
  if (!item) invalid("未找到历史案例");
  return {input, item};
}
const entryOf = (state: History, caseId: string) => state.attempts.find(a=>a.caseId === caseId);

/** 需要先有初答的练习接口(只读) */
async function answered(body: SegmentRequest["body"], env: StudyEnv) {
  const p = await practice(body, env);
  const entry = entryOf(await readHistory(env.ctx, env.pack.id), p.item.id);
  if (!entry) invalid("请先独立提交这道练习");
  return {...p, entry};
}

async function coachAction(body: SegmentRequest["body"], env: StudyEnv) {
  const {pack,services,ctx} = env;
  const {input,item,entry} = await answered(body, env);
  if (entry.coach) return {text:entry.coach};
  if (entry.packVersion !== pack.version) invalid("此练习来自较早的资料版本，请查看保存的历史反馈");
  const llm = checkLlmShape(input.llm);
  const reasoning = {
    choice: entry.choice,
    practice: entry.hinted ? "提示后作答" : "独立作答",
    reasonCategory: /指数|涨跌|涨幅|跌幅/.test(entry.reason) ? "提及指数" :
      /仓位|空仓|持仓/.test(entry.reason) ? "提及仓位" : "其他依据",
    conditionCategory: /如果|若|一旦|突破|跌破|超过|低于|高于/.test(entry.condition) ? "提及条件或阈值" : "其他表述",
  };
  const methods = pack.methods.flatMap(m=>[m.support,m.counter].flatMap(e=>e?.caseId===item.id ?
    [{title:m.title,principle:m.principle,limits:m.limits,example:e.note}] : []));
  const message = coachMessage(item.evidenceType === "author_post", JSON.stringify({date:item.date,prompt:item.prompt,action:item.reveal.action,summary:entry.reveal.summary,context:item.context,scene:item.scene,holdingCount:item.holdingCount,positionPct:item.positionPct,methods,reasoning}));
  let text: string;
  try { text = (await services.coach(ctx,{llm,message,session:"mentor-coach"})).reply; }
  catch { throw new ServiceError("mentor_coach_unavailable","AI 教练暂不可用，请检查接入 AI。初答和本地反馈已保存。"); }
  if (item.evidenceType==="author_post" && /交割单|账户验证|新开仓|开新仓|加仓|满仓|重仓|轻仓/.test(text)) {
    text = "本题依据作者对次日买入情况的公开自述。回到前一天收盘，你写下的哪个条件能用当时的资料核对？";
  }
  return updateHistory(ctx, pack.id, (latest) => {
    const saved = entryOf(latest, item.id);
    if (!saved) invalid("初答已不存在，请刷新");
    saved.coach ??= text;
    return {result:{text:saved.coach}};
  });
}

/**
 * 某一位人物之下(`/mentors/:id/...`)的接口,路径相对人物编号之后。按顺序匹配;
 * 最后几条兜底给出与原来相同的报错(方法不对 / 手记、资料、实盘记录的无效操作 / 无效的学习操作)。
 */
const STUDY_ROUTES: readonly SegmentRoute<StudyEnv>[] = [
  {method:"POST", path:"viewpoint", handle: async ({body}, {ctx,pack,services}) => mentorViewpoint(ctx,pack,await body(),services.coach)},
  {method:"GET", path:"training/:mode", handle: async ({params},{ctx,pack}) => {
    const window=await trainingWindow(ctx,pack.id,params.mode!);
    return window.view((await readHistory(ctx,pack.id)).drills??[]);
  }},
  {method:"POST", path:"training/:mode", handle: async ({params,body},{ctx,pack}) => {
    const input=await body(), window=await trainingWindow(ctx,pack.id,params.mode!);
    return updateHistory(ctx,pack.id,state=>{
      const answers=state.drills??=[];
      const count=answers.length;
      const answer=window.answer(answers,input);
      return {result:{...window.view(answers),answer},keep:answers.length===count};
    });
  }},
  {method:"GET", path:"journal/:date/:entry", handle: async ({params},{ctx,pack}) => {
    if(!isoDay.safeParse(params.date).success)invalid("手记日期无效");
    const row=(await versionsOf(ctx,pack.id,params.date!)).find(v=>v.id===params.entry);
    if(!row)throw new ServiceError("not_found","这版手记暂不可用。");
    return row;
  }},
  {method:"GET", path:"journal", handle: (_req, {ctx,pack}) => listMentorJournal(ctx,pack.id)},
  {method:"POST", path:"journal", handle: async ({body}, {ctx,pack,services}) => writeMentorJournal(ctx,pack.id,await body(),{run:services.coach})},
  {method:"*", path:"journal", handle: () => invalid("手记操作无效")},
  {method:"GET", path:"persona", handle: (_req, {ctx,pack}) => mentorPersonaView(ctx,pack.id)},
  {method:"GET", path:"ledger", handle: (_req, {ctx,pack}) => mentorLedger(ctx,pack.id)},
  {method:"GET", path:"deeds", handle: (_req, {ctx,pack}) => mentorDeeds(ctx,pack.id)},
  {method:"GET", path:"deeds/:month", handle: ({params}, {ctx,pack}) => mentorDeedsMonth(ctx,pack.id,params.month!)},
  {method:"GET", path:"deeds/image/:name", handle: ({params}, {ctx,pack}) => mentorDeedImage(ctx,pack.id,params.name!)},
  {method:"*", path:"deeds/*", handle: ({method}) => invalid(method!=="GET" ? "实盘记录只读" : "无效的实盘记录路径")},
  {method:"POST", path:"view-ask", handle: async ({body}, {ctx,pack,services}) => askViewpoint(ctx,pack,await body(),services.coach)},
  {method:"POST", path:"view-watch", handle: async ({body}, {ctx,pack}) => updateViewWatch(ctx,pack.id,await body())},
  {method:"POST", path:"review-observations", handle: async ({body}, {ctx,pack}) => {
    const input=await body();
    const date=field(input,"date",10), asOf=field(input,"asOf",40);
    if (!isoDay.safeParse(date).success || !z.iso.datetime({offset:true}).safeParse(asOf).success) invalid("复盘日期或数据时间无效。");
    return reviewIntradayWatches(ctx,pack.id,date,asOf);
  }},
  {method:"GET", path:"dialogues", handle: (_req, {pack}) => pack.dialogues ?? []},
  {method:"GET", path:"records", handle: (_req, {pack}) => pack.records ?? []},
  {method:"GET", path:"materials", handle: (_req, {ctx,pack}) => listMentorMaterials(ctx, pack.id)},
  {method:"POST", path:"materials", handle: async ({body}, {ctx,pack}) => importMentorMaterial(ctx, pack.id, await body(256 * 1024))},
  {method:"*", path:"materials", handle: () => invalid("资料操作无效")},
  ...INSIGHT_ACTIONS.map((action): SegmentRoute<StudyEnv> => ({method:"POST", path:action, handle: ({body}, env) => insightAction(action, body, env)})),
  {method:"GET", path:"", handle: (_req, env) => studyProfile(env)},
  {method:["GET","POST"], path:"today", handle: ({method}, env) => todayView(method, env)},
  {method:"POST", path:"plan", handle: ({body}, env) => planAction("plan", body, env)},
  {method:"POST", path:"review", handle: ({body}, env) => planAction("review", body, env)},
  {method:"POST", path:"example", handle: async ({body}, env) => {
    const {input,item} = await practice(body, env);
    const {pack,ctx} = env;
    const method = pack.methods.find(m=>m.id === input.methodId);
    if (!method) invalid("未找到方法");
    const role = method.support?.caseId === item.id ? "support" : method.counter?.caseId === item.id ? "counter" : null;
    if (!role) invalid("此题不属于该方法");
    // The two linked exercises form an explicit support/counter pair.
    // Opening either role also tells the learner the remaining exercise's role.
    const paired = role === "support" ? method.counter : method.support;
    await updateHistory(ctx, pack.id, (state) => {
      markHint(state,item.id,"方法案例 · " + method.title);
      if (paired) markHint(state,paired.caseId,"已看配对案例 · " + method.title);
      return {result:null};
    });
    return {caseId:item.id,date:item.date,note:method[role]!.note,role,reveal:item.reveal,methodId:method.id,...(item.evidenceType && {evidenceType:item.evidenceType})};
  }},
  {method:"POST", path:"attempt", handle: async ({body}, env) => {
    const {input,item} = await practice(body, env);
    return updateHistory<Attempt>(env.ctx, env.pack.id, (state) => {
      const entry = entryOf(state, item.id);
      if (entry) return {result:entry, keep:true};
      const a = answer(input,state.hintedCases.includes(item.id),env.pack.version);
      const created = {...a,caseId:item.id,...(item.evidenceType && {evidenceType:item.evidenceType}),hintSources:[...hintsFor(state,item.id)],reveal:item.reveal,feedback:localFeedback(item,a)};
      state.attempts.push(created);
      return {result:created};
    });
  }},
  {method:"POST", path:"revise", handle: async ({body}, env) => {
    const {input,item} = await practice(body, env);
    return updateHistory(env.ctx, env.pack.id, (state) => {
      const entry = entryOf(state, item.id);
      if (!entry) invalid("请先独立提交这道练习");
      entry.revision = field(input,"revision"); entry.revisionAt = new Date().toISOString();
      return {result:entry};
    });
  }},
  {method:"POST", path:"coach", handle: ({body}, env) => coachAction(body, env)},
  {method:"POST", path:"*", handle: async ({body}, env) => { await answered(body, env); return invalid("无效的学习操作"); }},
  {method:"*", path:"*", handle: () => invalid("请求方法无效")},
];

const baseTable = segmentTable(BASE_PERSON_ROUTES);
const studyTable = segmentTable(STUDY_ROUTES);

/** `/mentors/:id/...`:先校验人物路径与编号、读人物包,再交给上面两张表 */
async function personRoute(req: SegmentRequest, env: MentorEnv) {
  const {ctx, dir} = env;
  const parts = req.parts;
  const limit=parts[1]==="deeds" || (parts[1]==="journal"&&req.method==="GET"&&parts.length===4) ? 4 :
    parts[1]==="training" ? 3 : 2;
  if (!parts[0] || parts.length > limit) invalid("无效的人物路径");
  if (!idPattern.test(parts[0])) invalid("人物编号无效");
  const isCustom = !fs.existsSync(path.join(dir, parts[0]+".json"));
  const basePack = isCustom ? await loadCustomPack(ctx, parts[0]) : loadPack(dir, parts[0]);
  const sub = {method: req.method, parts: parts.slice(1), body: req.body};
  const base = await baseTable(sub, {...env, basePack});
  if (base !== NO_ROUTE) return base;
  const pack = await packWithLocalPlaybook(ctx,basePack);
  return studyTable(sub, {...env, basePack, pack});
}

/** `/mentors/...` 的路由表(路径相对 `mentors`)。顺序即优先级,最后一条把其余路径都交给某位人物 */
const MENTOR_ROUTES: readonly SegmentRoute<MentorEnv>[] = [
  {method:"GET", path:"pack-schema", handle: () => ({...z.toJSONSchema(packSchema,{io:"input"}),title:"Askill 人物包 v1",additionalProperties:false})},
  {method:"POST", path:"import-pack", handle: ({body}, env) => importPack(env, body)},
  {method:"GET", path:"board/:date?", handle: async ({params}, env) => mentorBoard(env.ctx,await listMentors(env),params.date)},
  {method:"GET", path:"", handle: async (_req, env) => ({mentors: await listMentors(env)})},
  {method:"POST", path:"", handle: ({body}, env) => createMentor(env, body)},
  {method:"*", path:"*", handle: (req, env) => personRoute(req, env)},
];

/** 插件挂载用:把人物路由表绑定到服务上下文(services 只在单测里替换) */
export function mentorRoutes(services: MentorServices = DEFAULT_MENTOR_SERVICES): SegmentRoute<ServiceContext>[] {
  return MENTOR_ROUTES.map(r => ({...r, handle: (req, ctx) => r.handle(req, mentorEnv(ctx, services))}));
}

/** 直接按方法与路径段调用人物接口(单测与旧调用方用;本机 API 走 Plugin.apiMounts) */
export async function mentorRoute(ctx: ServiceContext, method: string, parts: string[], body: (maxBytes?: number) => Promise<Record<string, unknown>>,
  services: MentorServices = DEFAULT_MENTOR_SERVICES) {
  const out = await segmentTable(mentorRoutes(services))({method, parts, body}, ctx);
  return out === NO_ROUTE ? invalid("无效的人物路径") : out;
}

/** 学习练习的 AI 教练提问;authorPost = 历史操作只有作者公开自述 */
export function coachMessage(authorPost: boolean, material: string): string {
  const focus = renderPrompt(authorPost ? "finance.mentor.coach-focus-author-post" : "finance.mentor.coach-focus-default");
  return renderPrompt("finance.mentor.coach", { focus, material });
}
