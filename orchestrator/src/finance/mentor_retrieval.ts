import { createHash } from "node:crypto";
import type { InsightEvidence, MentorInsight } from "./mentor_insight.ts";
import type { MentorPack } from "./mentors.ts";
import { anchorsQuote, caseActionLabel, caseDisclosureDay, isHoldingsSnapshot, packEvidenceAtClose } from "./mentor_pack_evidence.ts";
import { archiveFingerprint, archiveRecords } from "./mentor_archive_evidence.ts";
import { marketReadingPassages } from "./mentor_reading_passages.ts";

const digest = (data:unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const isPerson = (e:InsightEvidence) => e.kind !== "market";

/** Content keys also work for packs reloaded from disk without a version bump. */
export function mentorRetrievalFingerprint(pack:MentorPack, view:MentorInsight):string {
  return digest(["sparse-mentor-v7",pack.id,view.mentorId,view.date,
    archiveFingerprint(pack) ?? [pack.quotes,pack.methods,pack.cases,pack.referenceProfile,pack.records,pack.dialogues],view.evidence.filter(isPerson)]);
}

function documents(pack:MentorPack, view:MentorInsight, includeArchiveRecords:boolean) {
  const result:InsightEvidence[] = [];
  const seen = new Set<string>();
  const ids = new Set<string>();
  function add(e:InsightEvidence) {
    const key = JSON.stringify([e.kind,e.origin,e.date,e.url ?? "",e.originalExcerpt ?? e.text]);
    if (seen.has(key) || ids.has(e.id)) return;
    seen.add(key); ids.add(e.id); result.push(e);
  }
  const prefix = pack.id + "/";
  const revealDates = new Map(pack.cases.map(c=>[c.id,caseDisclosureDay(c)]));
  for (const e of view.evidence) {
    if (!isPerson(e) || e.date.slice(0,10) > view.date || e.id.startsWith(prefix+"reference/")) continue;
    if (e.caseId && (revealDates.get(e.caseId) ?? "") > view.date) continue;
    if (e.date.length > 10 && e.kind === "quote" && !packEvidenceAtClose(e.date,view.date)) continue;
    if (e.kind === "quote" && isHoldingsSnapshot(e.originalExcerpt ?? e.text)) {
      const {origin:_origin,originalExcerpt:_excerpt,...snapshot}=e;
      add({...snapshot,kind:"behavior",title:"历史持仓截图",source:e.source+" · 持仓截图整理"});
    } else add(e);
  }
  const lastSession = pack.cases.map(caseDisclosureDay).sort().at(-1) ?? "";
  const methods = new Map<string,MentorPack["methods"]>();
  for (const m of pack.methods) methods.set(m.quoteDate,[...(methods.get(m.quoteDate) ?? []),m]);
  for (const q of pack.quotes) {
    if (!packEvidenceAtClose(q.date,view.date)) continue;
    const method = methods.get(q.date)?.find(m=>anchorsQuote(m,q));
    const snapshot = isHoldingsSnapshot(q.text);
    add({id:prefix+"archive-quote/"+digest([q.date,q.url,q.text]).slice(0,24),
      kind:snapshot || q.origin==="secondary"?"behavior":"quote",origin:snapshot?undefined:q.origin ?? "firsthand",date:q.date,
      title:snapshot?"历史持仓截图":q.origin==="secondary"?"转载材料":method?.title ?? "本人发言",text:q.text,
      source:snapshot?q.source+" · 持仓截图整理":q.source,url:q.url,...(q.archivePath && {archivePath:q.archivePath})});
  }
  for (const row of includeArchiveRecords ? archiveRecords(pack) : []) {
    if (!packEvidenceAtClose(row.date,view.date)) continue;
    const title={dialogue:"已核对的对话",image:"配图与图像识别记录",record:"原帖记录"}[row.kind];
    add({id:prefix+"archive-"+row.kind+"/"+digest([row.archivePath,row.source,row.text]).slice(0,24),
      kind:"behavior",origin:"secondary",date:row.date,title,text:row.text,source:row.source,url:row.url,archivePath:row.archivePath});
  }
  // The editorial lessons can contain retrospective counts inside free text.
  // Publish the full lesson only after all supporting archive sessions are known.
  for (const m of pack.methods) {
    if (!packEvidenceAtClose(m.quoteDate,view.date) || (m.pairedEvidence && m.pairedEvidence.date > view.date)) continue;
    const cohortDay = m.support || m.counter || m.testResult ? lastSession : "";
    if (cohortDay>view.date) continue;
    const anchor=pack.quotes.find(q=>anchorsQuote(m,q));
    if (!anchor) continue;
    add({id:prefix+"lesson/"+m.id,kind:"behavior",origin:"secondary",date:[cohortDay,m.quoteDate.slice(0,10),m.pairedEvidence?.date??""].sort().at(-1)!,title:m.title,
      source:"教学整理 · "+pack.name,text:[m.principle,m.trigger,m.limits].join("\n"),
      url:anchor.url,...(anchor.archivePath && {archivePath:anchor.archivePath})});
  }
  for (const c of pack.cases) {
    if (caseDisclosureDay(c) > view.date || c.date >= view.date) continue;
    add({id:prefix+"case/"+c.id,caseId:c.id,kind:"case",date:c.nextDate,title:c.date+" 收盘案例",
      text:c.nextDate+" "+caseActionLabel(c)+"："+c.reveal.summary,source:c.reveal.sources.join("；"),url:c.reveal.sourcePosts?.[0]?.url,...(c.reveal.sourcePosts?.[0]?.archivePath && {archivePath:c.reveal.sourcePosts[0].archivePath})});
  }
  const ref = pack.referenceProfile;
  if (ref) for (const [i,r] of ref.rules.entries()) {
    const links = r.sourceLinks ?? [];
    const published = links.map(s=>s.date).sort().at(-1) ?? ref.asOf;
    if (!packEvidenceAtClose(published,view.date)) continue;
    add({id:prefix+"reference-rule/"+i,kind:"behavior",origin:"secondary",date:published,title:r.title,
      source:"公开资料整理",url:links.length===1 ? links[0]!.url : ref.url,text:[r.observation,"适用条件："+r.condition,r.limits,
        r.weight !== undefined && "整理者设计的相对评分："+r.weight,"改判条件："+(r.reversal ?? ref.invalidation)].filter(Boolean).join("\n")});
  }
  return result;
}

// Chinese bigrams avoid a segmentation dictionary. Numbers and Latin tickers
// stay whole. Cosine uses sparse TF-IDF coordinates, with no external model.
const stop = new Set(["的是","是否","他的","什么","如何","怎么","为什","么说","有没","没有","哪些","这个","一个","那天","今天","当日","认为","本人","人物","资料","请问","有关","关系","理解","多少","怎样","评价","自己","描述"]);
function normalizeTickers(text:string) {
  return text.normalize("NFKC").toLowerCase().replace(/\b(?:sh|sz|bj)(\d{6})\b|\b(\d{6})\.(?:sh|sz|bj)\b/g,
    (_,prefix:string|undefined,suffix:string|undefined)=>prefix ?? suffix!);
}
function frequencies(text:string) {
  const result = new Map<string,number>();
  // Normalize two common expressions on both sides, without changing the source excerpt.
  // Match the full trading sequence; isolated words such as “次日” do not imply a trade.
  const normalized=normalizeTickers(text)
    .replace(/(?:当天|当日|今天)?买(?:入|进)(?:后)?[，,\s]*(?:次日|隔天|第二天|下一(?:个)?交易日)(?:就|再|即)?卖(?:出|掉)?/g," 隔日交易 ")
    .replace(/临场(?:起意|冲动)|临时(?:起意|冲进|追进)(?:去)?(?:下单)?|一时冲动/g," 临时起意 ");
  for (const word of normalized.match(/[\p{Script=Han}]+|[a-z0-9]+/gu) ?? []) {
    const terms = /^[a-z0-9]/.test(word) ? [word] : Array.from({length:word.length-1},(_,i)=>word.slice(i,i+2));
    for (const term of terms) if (!stop.has(term)) result.set(term,(result.get(term) ?? 0)+1);
  }
  return result;
}

type Passage = { evidence:InsightEvidence; terms:Map<string,number>; group:string };
type PostingList = {docs:Uint32Array; weights:Float64Array; used:number};
function buildIndex(docs:InsightEvidence[]) {
  const passages:Passage[] = [];
  for (const e of docs) {
    // Slice long passages before scoring, so a match near the end is actually sent.
    const body = e.kind==="quote" ? e.originalExcerpt ?? e.text : e.text;
    for (let offset=0;offset<body.length;offset+=680) {
      const fragment = body.slice(offset,offset+800);
      const chunked = body.length>800;
      const evidence = {...e,id:chunked ? e.id+"/chunk/"+offset : e.id,text:fragment,
        ...(e.origin==="firsthand" ? {originalExcerpt:fragment} : {})};
      const source = e.archivePath ? e.source : "";
      // OCR often inserts spaces between Chinese characters. Normalize only the search index.
      const isImage=e.id.includes("/archive-image/");
      const indexedText=isImage ? fragment.replace(/(?<=\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu,"") : fragment;
      const holdings=isImage && /证券名称|参考市值|持仓市值|持仓盈亏|股票余额/.test(indexedText) ? "持仓" : "";
      passages.push({evidence,group:e.id,terms:frequencies([e.title,e.title,source,holdings,indexedText].join(" "))});
      if (offset+800 >= body.length) break;
    }
  }
  const df = new Map<string,number>();
  for (const p of passages) for (const t of p.terms.keys()) df.set(t,(df.get(t) ?? 0)+1);
  const idf = new Map([...df].map(([t,n])=>[t,Math.log(1+(passages.length-n+0.5)/(n+0.5))]));
  const postings = new Map<string,PostingList>();
  let postingCount=0;
  for (const [doc,p] of passages.entries()) {
    const weights = [...p.terms].map(([term,tf])=>[term,(1+Math.log(tf))*idf.get(term)!] as const);
    const norm = Math.sqrt(weights.reduce((sum,[,w])=>sum+w*w,0));
    for (const [term,weight] of weights) {
      let list=postings.get(term);
      if (!list) {
        const length=df.get(term)!;
        list={docs:new Uint32Array(length),weights:new Float64Array(length),used:0};
        postings.set(term,list);
      }
      list.docs[list.used]=doc;
      list.weights[list.used++]=weight/norm;
      postingCount++;
    }
    p.terms.clear();
  }
  return {passages:passages.map(({evidence,group})=>({evidence,group})),postings,idf,postingCount};
}
const cache = new Map<string,ReturnType<typeof buildIndex>>();

export function requestsMentorQuotation(query:string) {
  if (/原文/.test(query) && /转载|报道|新闻|交割单|交易记录|整理者|二手/.test(query) && !/原话|原句|本人(?:发言)?原文/.test(query)) return false;
  return /原话|原句|原文|(?:他|本人)(?:当时|今天|今日|当天|当日|昨天|昨日|前天|前日)?(?:具体)?(?:说|写|讲)(?:了|过)(?:些)?什么/.test(query);
}
export function requestsArchiveDialogue(pack:MentorPack, query:string) {
  return pack.archiveEvidence && /对话|问答|提问者|对方.{0,5}原话|别人.{0,5}问|怎么回[复答]|如何回[复答]/.test(query);
}
export function requestsArchiveImage(pack:MentorPack, query:string) {
  return pack.archiveEvidence && /截图|配图|\bocr\b/i.test(query);
}

// A publication date in a quotation request is a constraint on the source.
// It must never score a different day's passage just because its text mentions that date.
function quotationRequest(query:string,reviewDay:string) {
  const dates:string[]=[];
  const withDates=query.replace(/(今天|今日|当天|当日|昨天|昨日|前天|前日)(?=(?:他|本人)?(?:当时|的|说|讲|写|谈|发言|原话|原文|原句))/g,(_,relative:string)=>{
    const offset=/^昨/.test(relative) ? 1 : /^前/.test(relative) ? 2 : 0;
    return new Date(Date.parse(reviewDay+"T00:00:00Z")-offset*86_400_000).toISOString().slice(0,10);
  });
  const normalized=withDates.replace(/(\d{4})(?:年|[-/.])(\d{1,2})(?:月|[-/.])(\d{1,2})日?/g,
    (_,year:string,month:string,day:string)=>{
      dates.push([year,month.padStart(2,"0"),day.padStart(2,"0")].join("-"));
      return "⟨日期⟩";
    });
  const spansRange=/⟨日期⟩\s*(?:到|至|[~—-])\s*⟨日期⟩/.test(normalized);
  const after=/⟨日期⟩(?:之|以)?后/.test(normalized);
  const before=/⟨日期⟩(?:之|以)?前/.test(normalized);
  const through=/截至⟨日期⟩/.test(normalized);
  const topic=normalized.replace(/(?:截至)?⟨日期⟩(?:之|以)?[前后]?|给我|找一下|找出|查一下|请问|请你|列出|提供|关于|有关|有没有|有无|本人|原话|原句|原文|发言|说过|说了|讲过|讲了|写过|写了|当时|什么|哪些|怎么说|[^\p{L}\p{N}]+/gu," ")
    .split(/\s+/).map(word=>word.replace(/^他(?:谈|对|就)?|的$/g,""))
    .filter(word=>word && !/^(?:是|的|在|吗|呢|有|请|些|至|到)$/.test(word)).join(" ");
  function matches(stamp:string) {
    const day=stamp.slice(0,10);
    if (!dates.length) return true;
    if (spansRange && dates.length===2) return day>=dates[0]! && day<=dates[1]!;
    if (dates.length===1 && through) return day<=dates[0]!;
    if (dates.length===1 && before) return day<dates[0]!;
    if (dates.length===1 && after) return day>dates[0]!;
    return dates.includes(day);
  }
  return {topic,matches};
}

export function retrieveMentorEvidence(pack:MentorPack, view:MentorInsight, query:string, limit=6, mode:"question"|"market"="question"):InsightEvidence[] {
  if (view.mentorId!==pack.id || !Number.isFinite(limit) || limit<1) return [];
  const normalized=normalizeTickers(query).replaceAll(pack.name," ");
  const dialogue=mode==="question" && requestsArchiveDialogue(pack,normalized);
  const images=mode==="question" && requestsArchiveImage(pack,normalized);
  const archiveKind=dialogue ? "dialogue" : images ? "image" : undefined;
  const archiveQuery=archiveKind ? quotationRequest(normalized,view.date) : undefined;
  const quotation=mode==="question" && !archiveKind && requestsMentorQuotation(normalized) ? quotationRequest(normalized,view.date) : undefined;
  const content=quotation?.topic ?? normalized.replace(/为什么|是(?:什么|多少)|有什么关系|请问|如何理解|怎么看|你认为|有什么看法|怎么描述|怎样评价/g," ");
  const terms = frequencies(archiveQuery ? archiveQuery.topic.replace(/对话|问答|提问者|(?:对方|别人|双方)(?:的)?原话|如何回[复答]|怎么回[复答]|请(?:找出|核对|查看)|楼层(?:编号|号|ID)?|截图|配图|ocr/gi," ").replace(/(?:^|\s)[的有在](?=\p{Script=Han})/gu," ") : content);
  const browseArchive=archiveKind && !terms.size;
  if (!terms.size && !browseArchive && (!quotation || content)) return [];
  const readings = mode==="market" ? marketReadingPassages(pack,query,stamp=>packEvidenceAtClose(stamp,view.date)) : [];
  // A transcribed image, including text pasted by a third party, is useful for
  // an image lookup. It must not outvote a relevant signed review in commentary.
  const includeArchiveRecords = !readings.length;
  const key = mentorRetrievalFingerprint(pack,view) + (includeArchiveRecords ? "/all" : "/reading");
  const index = cache.get(key) ?? buildIndex(documents(pack,view,includeArchiveRecords));
  cache.delete(key); cache.set(key,index);
  let totalPostings=Array.from(cache.values()).reduce((n,x)=>n+x.postingCount,0);
  while (cache.size>1 && (cache.size>6 || totalPostings>2_000_000)) {
    const oldest=cache.keys().next().value!;
    totalPostings-=cache.get(oldest)!.postingCount;
    cache.delete(oldest);
  }
  const scores = new Map<number,number>();
  const overlaps = new Map<number,number>();
  const codes = mode==="question" ? [...new Set(content.match(/(?<!\d)\d{6}(?!\d)/g) ?? [])] : [];
  for (const [term,tf] of terms) {
    const weight = (1+Math.log(tf))*(index.idf.get(term) ?? 0);
    const list=index.postings.get(term);
    if (!list) continue;
    for (let i=0;i<list.used;i++) {
      const doc=list.docs[i]!;
      scores.set(doc,(scores.get(doc) ?? 0)+weight*list.weights[i]!);
      overlaps.set(doc,(overlaps.get(doc) ?? 0)+1);
    }
  }
  // A pure date/source lookup has no lexical keywords. Browse the eligible original
  // passages in publication order, still applying the same source/date and result caps.
  if (quotation && !content) for (const [doc,{evidence}] of index.passages.entries()) {
    if (evidence.kind==="quote" && evidence.origin==="firsthand" && quotation.matches(evidence.date)) scores.set(doc,0);
  }
  // The query norm is constant across candidates and doesn't affect ordering.
  const maxHits = Math.min(12,Math.floor(limit));
  const groups = new Set<string>(), hits:InsightEvidence[]=readings.slice(0,maxHits).map(({quote:q,text,title})=>({
    id:pack.id+"/reading/"+digest([q.date,q.url,text]).slice(0,24), kind:"quote",origin:"firsthand",
    date:q.date, title,text,originalExcerpt:text,source:q.source,url:q.url,...(q.archivePath && {archivePath:q.archivePath}),
  }));
  if (hits.length>=maxHits) return hits;
  if (browseArchive) for (const [doc,p] of index.passages.entries()) {
    if (p.evidence.id.includes("/archive-"+archiveKind+"/")) scores.set(doc,0);
  }
  for (const [doc] of [...scores].sort((a,b)=>(archiveKind ? (overlaps.get(b[0])??0)-(overlaps.get(a[0])??0) : 0) || b[1]-a[1] || (quotation && !content
      ? index.passages[b[0]]!.evidence.date.localeCompare(index.passages[a[0]]!.evidence.date) : 0) || a[0]-b[0])) {
    const {evidence,group} = index.passages[doc]!;
    if (groups.has(group)) continue;
    if (readings.some(({quote:q,text})=>evidence.url===q.url && evidence.date===q.date
      && (evidence.text.includes(text) || text.includes(evidence.text)))) continue;
    if (archiveKind && (!evidence.id.includes("/archive-"+archiveKind+"/") || !archiveQuery!.matches(evidence.date))) continue;
    if (quotation && (evidence.kind!=="quote" || evidence.origin!=="firsthand" || !quotation.matches(evidence.date))) continue;
    if (mode==="question") {
      const haystack=evidence.title+" "+evidence.text;
      if (codes.length && !codes.every(code=>new RegExp("(?<!\\d)"+code+"(?!\\d)").test(normalizeTickers(haystack)))) continue;
      // Count unknown query terms in the denominator. An incidental shared word
      // in an unrelated subject must not become a cited source just by ranking first.
      const needed=Math.min(terms.size, Math.max(terms.size > 2 ? 2 : 1, Math.ceil(terms.size * 0.25)));
      if ((overlaps.get(doc) ?? 0)<needed) continue;
    }
    groups.add(group); hits.push(evidence);
    if (hits.length>=maxHits) break;
  }
  return hits;
}
