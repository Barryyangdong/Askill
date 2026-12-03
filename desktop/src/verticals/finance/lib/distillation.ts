import { callBackend, selectedAiRuntime } from './backend';
import { readAiRuntime } from './llmStore';
import { cachedQuery, reviewTtl } from './query/cached';
import { queryKeys } from './query/keys';
import { queryClient } from './query/client';
import type { ViewWatch } from './mentorViewpoint';
import type { MentorCard, MentorCreateRequest, MentorList } from '../../../../../orchestrator/src/finance/contract/mentors.ts';

export const choices = { open: '考虑新开仓', no_open: '暂缓新开仓', unknown: '资料不足' } as const;
export type Choice = keyof typeof choices;
export interface Decision { choice: Choice; reason: string; condition: string }
/** 人物卡片:形状与后端共用契约(orchestrator/src/finance/contract/mentors.ts);有人格档案时 persona 为 true,盘面研判默认看手记 */
export type Mentor = MentorCard;
export interface Market { pct: number | null; d5: number | null; d20: number | null }
export interface Scene { asOf: string; metrics: {key: string; label: string; members?: string[]; value: number; unit: string; definition: string; source: string}[]; missing: {label: string; reason: string}[] }
export interface Method { pairedEvidence?: { date: string; stock: string; source: string; note: string }; testResult?: { total: number; known: number; support: number; counter: number }; id: string; title: string; principle: string; trigger: string; limits: string; quoteDate: string; quoteUrl?: string; exampleIds: string[] }
export interface Example { caseId: string; date: string; methodId: string; role: "support" | "counter"; note: string; reveal: Attempt["reveal"] }
export interface MethodReading { methodId: string; title: string; status: 'matched' | 'not_matched' | 'unknown'; description: string; evidenceIds: string[] }
export interface Lesson { evidenceType?: 'author_post'; context?: {text:string; source:string; url:string; archivePath?:string; date:string}; scene?: Scene; methodRules?: MethodReading[]; methodRuleEvidence?: InsightEvidence[]; hintSources?: string[]; hinted?: boolean; id: string; date: string; nextDate: string; prompt: string; market: Market; holdingCount: number | null; positionPct: number | null }
export interface Attempt extends Decision { caseId: string; at: string; reveal: { action: string; summary: string; sources: string[]; sourcePosts?: { title: string; url: string; archivePath?:string }[] }; feedback: string; revision?: string; coach?: string; hinted: boolean }
export interface Plan extends Decision { market?: Market | null; asOf?: string | null; date: string; at: string; review?: string; hinted: boolean }
export interface Dialogue {
  date: string; questionAuthor: string; answerAuthor: string; question: string; answer: string;
  questionReplyId?: string; answerReplyId?: string; archivePath?: string; url?: string;
}
export interface SourceRecord {
  kind:'image'|'record'|'dialogue'; date:string; source:string; text:string; url:string; archivePath?:string; imageUrl?:string;
}
export interface Profile extends Mentor { playbook?: import('./mentorPlaybook').MentorPlaybook; recordCount?:number; archiveEvidence?: boolean; archiveResources?: {home?:string; dialogues?:string}; sourceExercises?: {prompt:string; quoteUrl:string; quoteDate?:string}[]; secondarySources?: {title:string; date:string; url:string; text:string}[]; capabilities: {methods:boolean; practice:boolean; quotes:boolean; plans:boolean}; referenceProfile?: {source:string; url:string; asOf:string; scope:string; metrics:{label:string;value:string}[]; rules:{title:string;condition:string;observation?:string;weight?:number;limits?:string;reversal?:string;sourceLinks?:{date:string;url:string}[]}[]; invalidation:string}; behavior?: {title: string; scope: string; metrics: {label: string; value: string; comparison: string}[]; interpretation: string; source: string}; methods?: Method[]; quotes: { date: string; text: string; source: string; url: string; archivePath?: string }[]; cases: Lesson[]; attempts: Attempt[]; plans: Plan[] }
export interface Today { shortline?: {date: string; groups: {title: string; source: string; rows: {label:string;value:string}[];gap:string|null}[]}; date: string | null; asOf: string | null; status: 'ready' | 'unavailable' | 'stale'; summary: string; market: Market | null; matches: { caseId: string; date: string; action: string; summary: string }[] }
const path = (id: string) => '/mentors/' + encodeURIComponent(id);
const post = <T,>(id: string, route: string, body: unknown, signal?: AbortSignal) =>
  callBackend<T>(path(id) + route, { method: 'POST', body: JSON.stringify(body), signal });

export interface InsightEvidence {
  id: string; kind: 'market' | 'behavior' | 'quote' | 'case';
  title: string; text: string; source: string; date: string; url?: string; caseId?: string; citationId?: string; archivePath?: string;
  origin?: 'firsthand' | 'secondary' | 'unconfirmed';
}
export interface InsightClaim { title: string; text: string; evidenceIds: string[] }
export interface MentorInsight {
  playbook?: import('./mentorPlaybook').MentorPlaybook;
  marketWindow?: import('./mentorPlaybook').MarketWindow;
  playbookApplications?:{ruleId:string;status:'observed'|'insufficient'|'conflicted';text:string;evidenceIds:string[]}[];
  methodRules?: MethodReading[];
  referenceChecks?: {title:string; observation:string}[];
  mentorId: string; mentorName: string; version: string; date: string; asOf: string; basis: string;
  status: 'ready' | 'partial' | 'unavailable'; headline: string; summary: string;
  observations: InsightClaim[]; counterpoints: InsightClaim[]; evidence: InsightEvidence[]; gaps: string[];
  reasoning?: InsightClaim;
  closeVerdict?: {judgment: InsightClaim; focus: InsightClaim; reversal: InsightClaim};
  closeVoice?: 'editorial';
  conditions: {metric: string; direction: 'up' | 'down' | 'flat'; reason: string}[]; savedMetrics: string[];
  synthesis?: MentorAnswer;
}
export interface MentorAnswer {
  text: string; evidenceIds: string[]; evidence?: InsightEvidence[]; mode: 'local' | 'ai'; note?: string;
  issue?: 'model_unavailable' | 'verification_failed' | 'insufficient_evidence';
}
export type MaterialKind = 'statement' | 'interview' | 'trades' | 'secondary';
export interface MaterialInput { kind: MaterialKind; title: string; sourceUrl: string; publishedAt: string; text: string; publicSource: boolean }
export interface MaterialRevision {
  id: string; version: number; kind: MaterialKind; title: string; sourceUrl: string; publishedAt: string; importedAt: string;
  previousVersion: number | null; added: string[]; removed: string[];
  evidence: {id: string; summary: string; excerpt: string; date: string}[];
}
export interface MentorMaterials { version: number; materials: MaterialRevision[] }

type SynthesisResult = MentorAnswer & {archivedSynthesis?: MentorAnswer};
const revisions = new Map<string, number>();
export function mentorRuntimeKey() {
  const {status, config} = readAiRuntime();
  if (!config) return status;
  const {provider, model, baseURL} = config.source;
  return JSON.stringify([provider, model, baseURL]);
}
function optionalRuntime() {
  const runtime = readAiRuntime();
  return runtime.status === 'ok' && runtime.config ? selectedAiRuntime(runtime.config.source) : {};
}
type InsightParams = { id: string; date: string; revision: number; runtime: string };
/** 游资盘面研判：资料版本、所选 AI 变了就是另一份；研判就绪按复盘日定新鲜期，没就绪 30 秒 */
export const mentorInsightQuery = cachedQuery<MentorInsight, InsightParams>({
  key: p => queryKeys.kb.any('mentor-insight', p.id, p.revision, p.date, p.runtime),
  id: p => JSON.stringify([p.id, p.revision, p.date, p.runtime]),
  fetch: (p, { signal, refresh }) => post<MentorInsight>(p.id, '/insight', {date: p.date || undefined, refresh: refresh || undefined, ...optionalRuntime()}, signal),
  ttl: (value, p) => value.status === 'ready' ? reviewTtl(p.date) : 30_000,
});
export const insightParams = (id: string, date: string): InsightParams => ({ id, date, revision: revisions.get(id) ?? 0, runtime: mentorRuntimeKey() });
type SynthesisParams = { id: string; date: string; basis: string; runtime: string };
const synthesisQuery = cachedQuery<SynthesisResult, SynthesisParams>({
  key: p => queryKeys.kb.any('mentor-synthesis', p.id, p.date, p.basis, p.runtime),
  id: p => JSON.stringify([p.id, p.date, p.basis, p.runtime]),
  fetch: (p, { signal }) => post<SynthesisResult>(p.id, '/synthesis', {date: p.date, basis: p.basis, ...selectedAiRuntime()}, signal),
  ttl: (value, p) => value.mode === 'ai' ? reviewTtl(p.date) : 0,
});
const synthesisParams = (id: string, date: string, basis: string): SynthesisParams => ({ id, date, basis, runtime: mentorRuntimeKey() });
export const mentorApi = {
  async importPack(pack: unknown) {
    const mentor = await callBackend<Mentor>('/mentors/import-pack', {method: 'POST', body: JSON.stringify(pack)});
    revisions.set(mentor.id, (revisions.get(mentor.id) ?? 0) + 1);
    return mentor;
  },
  records: (id: string, signal?: AbortSignal) => callBackend<SourceRecord[]>(path(id) + '/records', {signal}),
  dialogues: (id: string, signal?: AbortSignal) => callBackend<Dialogue[]>(path(id) + '/dialogues', {signal}),
  list: () => callBackend<MentorList>('/mentors'),
  create: (name: string) => callBackend<Mentor>('/mentors', {method: 'POST', body: JSON.stringify({ name } satisfies MentorCreateRequest)}),
  insight(id: string, date: string, refresh = false) {
    return mentorInsightQuery.read(insightParams(id, date), refresh);
  },
  cachedInsight: (id: string, date: string) => mentorInsightQuery.peek(insightParams(id, date)),
  reviewObservations: (id: string,date:string,asOf:string,signal:AbortSignal) =>
    post<ViewWatch[]>(id, '/review-observations', {date,asOf}, signal),
  ask: (id: string, date: string, basis: string, question: string, history: string[], signal?: AbortSignal) =>
    post<MentorAnswer>(id, '/ask', {date, basis, question, history: history.slice(-3), ...optionalRuntime()}, signal),
  cachedSynthesis: (id: string, date: string, basis: string) => synthesisQuery.peek(synthesisParams(id, date, basis)),
  synthesize(id: string, date: string, basis: string) {
    // 没选 AI 时当场报错（和以前一样在发请求前抛）
    selectedAiRuntime();
    return synthesisQuery.read(synthesisParams(id, date, basis));
  },
  async condition(id: string, date: string, basis: string, metric: string) {
    const result = await post<{date: string; metric: string}>(id, '/condition', {date, basis, metric});
    // 判据存了以后研判要重取：这位游资所有日子的研判都作废
    void queryClient.invalidateQueries({ queryKey: queryKeys.kb.any('mentor-insight', id) });
    return result;
  },
  materials: (id: string) => callBackend<MentorMaterials>(path(id) + '/materials'),
  async distill(id:string) {
    const result=await post<{version:number;count:number}>(id,'/distill',optionalRuntime());
    revisions.set(id,(revisions.get(id) ?? 0)+1);
    return result;
  },
  async importMaterial(id: string, input: MaterialInput) {
    const result = await post<MentorMaterials>(id, '/materials', input);
    revisions.set(id, (revisions.get(id) ?? 0) + 1);
    return result;
  },
  profile: (id: string) => callBackend<Profile>(path(id)),
  today: (id: string) => callBackend<Today>(path(id) + '/today'),
  compare: (id: string) => post<Today>(id, '/today', {}),
  example: (id: string, methodId: string, caseId: string) => post<Example>(id, '/example', { methodId, caseId }),
  answer: (id: string, caseId: string, answer: Decision) => post<Attempt>(id, '/attempt', { caseId, ...answer }),
  revise: (id: string, caseId: string, revision: string) => post<Attempt>(id, '/revise', { caseId, revision }),
  coach: (id: string, caseId: string) => post<{ text: string }>(id, '/coach', { caseId, ...selectedAiRuntime() }),
  plan: (id: string, date: string, answer: Decision, hinted: boolean) => post<Plan>(id, '/plan', { date, ...answer, hinted }),
  review: (id: string, date: string, review: string) => post<Plan>(id, '/review', { date, review }),
};







