import fs from "node:fs";
import type { MentorPack } from "./mentors.ts";
import { sha256Text } from "../fsutil.ts";
import { isHoldingsSnapshot } from "./mentor_pack_evidence.ts";
import { measuredPlaybookRules, type LedgerReview } from "./mentor_playbook_ledger.ts";

export type PlaybookPurpose = "theme" | "risk" | "plan" | "behavior";
export type PlaybookDimension = "index" | "breadth" | "emotion" | "themes" | "flows" | "leaders" | "intraday" | "events";
export interface PlaybookReading {
  dimensions: PlaybookDimension[];
  basis: "firsthand" | "secondary";
  question: string;
}
export interface PlaybookSource {
  date: string;
  title: string;
  text: string;
  url: string;
  archivePath?: string;
  role: "principle" | "action" | "mistake" | "counter";
}
export interface PlaybookCandidate {
  id: string;
  title: string;
  question: string;
  logic: string;
  limits: string;
  purpose: PlaybookPurpose;
  reading?: PlaybookReading;
  window: { label: string; sessions: number | null };
  sources: PlaybookSource[];
}
export interface PlaybookCheck {
  date: string;
  question: string;
  expected: string;
  observed: string;
  result: "supported" | "counter" | "unknown";
  sources: PlaybookSource[];
}
export interface PlaybookRule extends PlaybookCandidate {
  status: "tested" | "candidate" | "contested";
  checks: PlaybookCheck[];
}
interface PlaybookEpisode { id: string; title: string; summary: string; sources: PlaybookSource[] }
export interface MentorPlaybook {
  mentorId: string;
  version: string;
  rules: PlaybookRule[];
  episodes: PlaybookEpisode[];
}

type ReviewedRule = PlaybookCandidate & {
  branches: Record<string, { outcome: string; expected: string }>;
  checks: {
    question: string; input: PlaybookSource; branch: string;
    outcome: PlaybookSource; actual: string; observed: string;
  }[];
};
interface ReferenceReading {
  id: string;
  title: string;
  url: string;
  observation: string;
  purpose: PlaybookPurpose;
  reading: PlaybookReading;
  limits: string;
  window?: PlaybookCandidate["window"];
  checks?: PlaybookCheck[];
}
interface Edition {
  edition: string;
  mentorId: string;
  rules: ReviewedRule[];
  episodes: PlaybookEpisode[];
  ledgerReview?: LedgerReview;
  ledgerReadings?: Record<string, PlaybookReading>;
  referenceReadings?: ReferenceReading[];
}
interface CorpusQuote { date: string; text: string; url: string; archivePath?: string }
const books = new WeakMap<MentorPack, Edition | null>();
const corpora = new WeakMap<MentorPack, Map<string, CorpusQuote[]>>();
interface Revision { rules: PlaybookCandidate[]; starts: number }
const supplements = new WeakMap<MentorPack, Revision[]>();

function editionFor(pack: MentorPack): Edition | null {
  if (books.has(pack)) return books.get(pack)!;
  let book: Edition | null = null;
  if (/^[a-z][a-z0-9_-]{0,63}$/.test(pack.id)) {
    const url = new URL("../../../knowledge/mentors/playbooks/" + pack.id + ".json", import.meta.url);
    if (fs.existsSync(url)) {
      const data: Edition = JSON.parse(fs.readFileSync(url, "utf8").replace(/^\uFEFF/,""));
      if (data.mentorId === pack.id) book = data;
    }
  }
  books.set(pack, book);
  return book;
}
const sourceKey = (source: CorpusQuote) => source.date + "|" + source.url;
function addQuote(index: Map<string, CorpusQuote[]>, source: CorpusQuote) {
  const key = sourceKey(source);
  const entries = index.get(key);
  if (entries) entries.push(source);
  else index.set(key, [source]);
}
function corpus(pack: MentorPack) {
  let index = corpora.get(pack);
  if (index) return index;
  index = new Map<string, CorpusQuote[]>();
  for (const q of pack.quotes) {
    if (q.origin !== "secondary" && !isHoldingsSnapshot(q.text)) addQuote(index, q);
  }
  corpora.set(pack, index);
  return index;
}
function grounded(source: PlaybookSource, index: Map<string, CorpusQuote[]>): PlaybookSource | undefined {
  if (!source.text.trim()) return;
  const match = index.get(sourceKey(source))?.find(q => q.text.includes(source.text));
  if (!match) return;
  const {date,title,role,text,url} = source;
  return {date,title,role,text,url,...(match.archivePath && {archivePath:match.archivePath})};
}
function independent(sources: PlaybookSource[]) {
  const passages=new Set<string>(), days=new Set<string>();
  for (const source of [...sources].sort((a,b)=>a.date.localeCompare(b.date))) {
    const text=source.text.replace(/[\s\p{P}]/gu,"");
    if (passages.has(text)) continue;
    passages.add(text);
    days.add(source.date.slice(0,10));
  }
  return days.size >= 2;
}
function instant(stamp: string, endOfDay: boolean) {
  if (/^\d{4}-\d\d-\d\d$/.test(stamp))
    return Date.parse(stamp + (endOfDay ? "T23:59:59.999+08:00" : "T15:00:00+08:00"));
  if (/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(stamp))
    return Date.parse(stamp.replace(" ","T") + ":00+08:00");
  return Date.parse(stamp);
}
export function registerPlaybookCandidates(pack: MentorPack, candidates: PlaybookCandidate[], reviewedSources: PlaybookSource[] = [], availableFrom?:string) {
  // Supplemental evidence is from human-confirmed material at the API boundary.
  const index = new Map(corpus(pack));
  for (const source of reviewedSources) {
    const key = sourceKey(source);
    index.set(key,[...(index.get(key) ?? []),source]);
  }
  const accepted: PlaybookCandidate[] = [];
  const edition = editionFor(pack);
  const ids = new Set([...(edition?.rules ?? []), ...(edition?.referenceReadings ?? [])].map(r => r.id));
  if (edition?.ledgerReview) for (const method of pack.methods) if (method.rule) ids.add(method.id);
  for (const rule of candidates) {
    if (ids.has(rule.id)) continue;
    const sources = rule.sources.map(s => grounded(s,index));
    if (!sources.every(s => s !== undefined) || !independent(sources)) continue;
    const {id,title,question,logic,limits,purpose,window} = rule;
    accepted.push({id,title,question,logic,limits,purpose,window,sources,
      ...(rule.reading?.basis === "firsthand" && {reading:rule.reading})});
    ids.add(id);
  }
  const starts=availableFrom ? instant(availableFrom,true) : Number.NEGATIVE_INFINITY;
  if (Number.isNaN(starts)) return;
  const revisions=(supplements.get(pack) ?? []).filter(r=>r.starts!==starts);
  revisions.push({rules:accepted,starts});
  supplements.set(pack,revisions.sort((a,b)=>a.starts-b.starts));
}

export function buildMentorPlaybook(pack: MentorPack, asOf: string): MentorPlaybook {
  const cutoff = instant(asOf, false);
  const visible = (s: PlaybookSource) => instant(s.date,true) <= cutoff;
  const edition = editionFor(pack);
  const index = corpus(pack);
  const rules: PlaybookRule[] = [];
  const episodes: PlaybookEpisode[] = [];
  if (edition?.ledgerReview) {
    for (const rule of measuredPlaybookRules(pack,edition.ledgerReview,cutoff)) {
      const reading = edition.ledgerReadings?.[rule.id];
      rules.push(reading ? {...rule,reading} : rule);
    }
  }
  for (const rule of edition?.rules ?? []) {
    const sources = rule.sources.map(s => grounded(s,index));
    // The authored synthesis depends on *all* its formation events; partial disclosure
    // must never expose a conclusion derived from the later source.
    if (!sources.every(s => !!s && visible(s)) || !independent(sources as PlaybookSource[])) continue;
    const formed = sources.map(s => s!.date.slice(0,10)).sort().at(-1)!;
    const checks: PlaybookCheck[] = [];
    for (const check of rule.checks) {
      const branch = rule.branches[check.branch];
      const input = grounded(check.input,index);
      if (!branch || !input || !visible(input) || input.date.slice(0,10) <= formed) continue;
      if (instant(input.date,true) >= instant(check.outcome.date,true) || sourceKey(input) === sourceKey(check.outcome)) continue;
      const output = visible(check.outcome) ? grounded(check.outcome,index) : undefined;
      checks.push({date:input.date,question:check.question,expected:branch.expected,
        observed:output ? check.observed : "截至此时，缺少可核对的后续公开记录。",
        result:!output || check.actual === "unknown" ? "unknown" : check.actual === branch.outcome ? "supported" : "counter",
        sources:output ? [input,output] : [input]});
    }
    const {id,title,question,logic,limits,purpose,window} = rule;
    const status = checks.some(c=>c.result==="counter") ? "contested" :
      checks.some(c=>c.result==="supported") ? "tested" : "candidate";
    rules.push({id,title,question,logic,limits,purpose,window,status,sources:sources as PlaybookSource[],checks,
      ...(rule.reading && {reading:rule.reading})});
  }
  const reference = pack.referenceProfile;
  if (reference && instant(reference.asOf,true) <= cutoff) {
    for (const entry of edition?.referenceReadings ?? []) {
      const source = reference.rules.find(r => r.title === entry.title && r.observation === entry.observation);
      if (!source || reference.url !== entry.url || entry.reading.basis !== "secondary") continue;
      const limits=source.reversal ? entry.limits+" 改判条件："+source.reversal : entry.limits;
      const checks = (entry.checks ?? []).filter(check => check.sources.length===2 && check.sources.every(visible));
      rules.push({id:entry.id,title:entry.title,question:entry.reading.question,logic:entry.observation,limits,
        purpose:entry.purpose,reading:entry.reading,window:entry.window ?? {label:"当日披露与同题材表现",sessions:1},status:"candidate",checks,
        sources:[{date:reference.asOf,title:reference.source,text:entry.observation,url:reference.url,role:"principle"}]});
    }
  }
  const supplement=supplements.get(pack)?.filter(revision=>revision.starts<=cutoff).at(-1);
  if (supplement) {
    for (const rule of supplement.rules) {
      if (rule.sources.every(visible)) rules.push({...rule,status:"candidate",checks:[]});
    }
  }
  for (const episode of edition?.episodes ?? []) {
    const sources = episode.sources.map(s=>grounded(s,index));
    if (sources.every(s=>s && visible(s))) episodes.push({...episode,sources:sources as PlaybookSource[]});
  }
  const version = (edition?.edition ?? "0") + "-" + sha256Text(JSON.stringify([pack.id,rules,episodes])).slice(0,14);
  return {mentorId:pack.id,version,rules,episodes};
}

export interface PlaybookDraftGroup {
  purpose: PlaybookPurpose;
  question: string;
  episodes: {day:string;sources:PlaybookSource[]}[];
}
const axes: {purpose:PlaybookPurpose;question:string;match:RegExp}[] = [
  {purpose:"theme",question:"什么情况下他认定有持续的主线，什么情况只算个股表现？",match:/主线|主流|板块.{0,12}(带动|持续|跟风)|龙头.{0,8}(带动|跟随)/},
  {purpose:"risk",question:"什么情况让他收缩风险、等待或改变仓位？",match:/风险|承接|控制仓位|空仓|回撤/},
  {purpose:"plan",question:"什么条件下坚持预案或转向，他如何判断执行失误？",match:/计划|预案|预判|条件不满足|冲动|临时起意/},
  {purpose:"behavior",question:"他在哪些条件下改变了原来的做法，哪些动作被他自己判为失误？",match:/复盘|事后|操作|模式|心态|卖出|买入/}
];
const mistake = /失误|错误|太不应该|忍不住|冲动|买错|做错|不该|有问题/;
const contrast = /例外|除非|但是|不过|反过来|相反|原本|原来以为/;
const reasoning = /如果|因为|所以|前提|除非|条件|关键|只有|风险|才会|否则/;
function draftPassage(q: MentorPack["quotes"][number], match: RegExp) {
  const at=q.text.search(match);
  if (at < 0) return;
  const start=Math.max(0,q.text.lastIndexOf("。",at-1)+1,at-130);
  const end=q.text.indexOf("。",at+45);
  const text=q.text.slice(start,Math.min(start+320,end<0 ? q.text.length : end+1)).trim();
  if (text.length<18 || !reasoning.test(text) && !mistake.test(text) && !contrast.test(text)) return;
  const role:PlaybookSource["role"]=mistake.test(text) ? "mistake" :
    /我(买|卖|进|出)|买入|卖出|清仓|加仓|减仓/.test(text) ? "action" : "principle";
  const score=Number(reasoning.test(text))+Number(contrast.test(text))+Number(mistake.test(text));
  return {score,source:{date:q.date,title:q.source,text,url:q.url,archivePath:q.archivePath,role}};
}
/** Offline discovery only: the model receives independent dated episodes for synthesis.
 * The excerpt tags are reading aids, not established rules or confirmed counterexamples.
 */
export function compileMentorPlaybookDraft(pack: MentorPack, asOf = new Date().toISOString()) {
  const cutoff=instant(asOf,false);
  const groups:PlaybookDraftGroup[]=[];
  for (const axis of axes) {
    const days=new Map<string,{score:number;source:PlaybookSource}[]>();
    const seen=new Set<string>();
    for (const q of pack.quotes) {
      if (q.origin==="secondary" || isHoldingsSnapshot(q.text) || instant(q.date,true)>cutoff) continue;
      const hit=draftPassage(q,axis.match);
      if (!hit) continue;
      const normalized=hit.source.text.replace(/\s+/g,"");
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      const day=q.date.slice(0,10);
      const list=days.get(day) ?? [];
      list.push(hit); days.set(day,list);
    }
    // Distribute the limited reading budget across the person's history, then pick
    // contrasting first-hand accounts inside each day (not 20 copies of one trade).
    const entries=[...days].sort(([a],[b])=>a.localeCompare(b));
    const count=Math.min(entries.length,8);
    const episodes:Array<{day:string;sources:PlaybookSource[]}>=[];
    for (let i=0;i<count;i++) {
      const first=Math.floor(i*entries.length/count);
      const last=Math.floor((i+1)*entries.length/count);
      const choices=entries.slice(first,last).map(([day,items])=>{
        const ordered=items.sort((a,b)=>b.score-a.score || a.source.date.localeCompare(b.source.date));
        const lead=ordered[0];
        const second=ordered.find(x=>x.source.role!==lead.source.role && x.source.url!==lead.source.url);
        return {day,sources:second ? [lead.source,second.source] : [lead.source],score:lead.score+Number(!!second)};
      });
      choices.sort((a,b)=>b.score-a.score||a.day.localeCompare(b.day));
      episodes.push({day:choices[0].day,sources:choices[0].sources});
    }
    if (episodes.length>=2) groups.push({purpose:axis.purpose,question:axis.question,episodes});
  }
  return {mentorId:pack.id,version:sha256Text(JSON.stringify(groups)).slice(0,16),groups};
}
