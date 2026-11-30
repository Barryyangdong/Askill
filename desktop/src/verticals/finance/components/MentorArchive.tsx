import { useEffect, useMemo, useState } from 'react';
import { mentorApi, type Dialogue, type Profile, type SourceRecord } from '@/lib/distillation';

export function ArchiveLink({ path }: { path?: string }) {
  if (!path || !path.startsWith('/mentor-archives/')) return null;
  return <a className="ml-3 text-xs text-2 underline underline-offset-2 hover:text-1" href={path} target="_blank" rel="noreferrer">查看本地原帖与配图</a>;
}

function savedNote(key: string, legacyKeys: string[] = []) {
  try {
    for (const candidate of [key, ...legacyKeys]) {
      const value = localStorage.getItem(candidate);
      if (value !== null) return value;
    }
  } catch { /* Storage can be unavailable in private browsing. */ }
  return '';
}

export function archiveResources(profile: Profile) {
  if (profile.archiveResources) {
    const {home,dialogues} = profile.archiveResources;
    return {home:localResource(home) ? home : undefined, dialogues:localResource(dialogues) ? dialogues : undefined};
  }
  if (!profile.archiveEvidence) return {};
  const id = encodeURIComponent(profile.id);
  return {home:'/mentor-archives/people/' + id + '.html', dialogues:'/mentor-dialogues/' + id + '.json'};
}

function localResource(url?: string): url is string {
  return !!url && /^\/(?!\/)/.test(url) && !/[\\\s\u0000-\u001f]/.test(url);
}

export function ForumPractice({profile,savedOnly=false}: {profile: Profile; savedOnly?: boolean}) {
  const [index, setIndex] = useState(0);
  const reference = profile.referenceProfile;
  const useReference = !profile.sourceExercises?.length && !!(reference?.source && reference.url && reference.rules.length);
  const items = useMemo(() => {
    if (useReference && reference) {
      return reference.rules.flatMap(rule => {
        const prompt = '根据整理资料，观察“' + rule.title + '”时要留意什么？';
        const quote: Profile['quotes'][number] = {date:reference.asOf,source:reference.source,url:reference.url,text:rule.observation?.trim() || rule.condition};
        const noteKey = 'mentor-reference-question:' + JSON.stringify([profile.id,reference.url,rule.title]);
        const note = savedOnly ? savedNote(noteKey) : '';
        if (!quote.text || (savedOnly && !note.trim())) return [];
        return [{exercise:{prompt},quote,noteKey,legacyKeys:[] as string[],note}];
      });
    }
    const byUrl = new Map<string, Profile['quotes'][number]>();
    const byDateAndUrl = new Map<string, Profile['quotes'][number]>();
    for (const quote of profile.quotes) {
      if (!byUrl.has(quote.url)) byUrl.set(quote.url, quote);
      byDateAndUrl.set(JSON.stringify([quote.date,quote.url]), quote);
    }
    const seenQuestions = new Set<string>();
    const seenUrls = new Set<string>();
    return (profile.sourceExercises ?? []).flatMap(exercise => {
      const quote = exercise.quoteDate ? byDateAndUrl.get(JSON.stringify([exercise.quoteDate,exercise.quoteUrl])) : byUrl.get(exercise.quoteUrl);
      if (!quote) return [];
      const undated = 'mentor-source-question:' + JSON.stringify([profile.id, quote.url, exercise.prompt]);
      const noteKey = 'mentor-source-question:' + JSON.stringify([profile.id, quote.url, quote.date, exercise.prompt]);
      const legacyKeys: string[] = [];
      if (!seenQuestions.has(undated)) legacyKeys.push(undated);
      if (!seenUrls.has(quote.url)) legacyKeys.push('mentor-source-note:' + quote.url);
      seenQuestions.add(undated);
      seenUrls.add(quote.url);
      const note = savedOnly ? savedNote(noteKey, legacyKeys) : '';
      return savedOnly && !note.trim() ? [] : [{exercise,quote,note,noteKey,legacyKeys}];
    });
  }, [profile.id, profile.quotes, profile.sourceExercises, reference, useReference, savedOnly]);
  if (!items.length) return null;
  const current = Math.min(index, items.length - 1);
  const {exercise,quote,note,noteKey,legacyKeys} = items[current]!;
  return <section className="panel p-4 space-y-3">
    <h2 className="font-semibold">{useReference ? (savedOnly ? '参考资料练习笔记' : '参考资料对照练习') : (savedOnly ? '原帖练习笔记' : '原帖对照练习')}</h2>
    {items.length > 1 && <nav className="flex items-center gap-3 text-sm" aria-label="切换练习题">
      <button type="button" className="mentor-button" disabled={!current} onClick={() => setIndex(current-1)}>上一题</button>
      <span aria-live="polite">{current + 1} / {items.length}</span>
      <button type="button" className="mentor-button" disabled={current+1 === items.length} onClick={() => setIndex(current+1)}>下一题</button>
    </nav>}
    {savedOnly ? <><p className="text-sm">{exercise.prompt}</p><p className="whitespace-pre-wrap">{note}</p>
      <SourceLinks url={quote.url} archivePath={quote.archivePath}/></> :
      <PracticeNote key={noteKey} reference={useReference} noteKey={noteKey} legacyKeys={legacyKeys} prompt={exercise.prompt} quote={quote} name={profile.name}/>}
  </section>;
}

function SourceLinks({url,archivePath}: {url?:string; archivePath?:string}) {
  return <>{url && /^https?:\/\//i.test(url) && <a href={url} target="_blank" rel="noreferrer" className="text-xs text-2 underline underline-offset-2 hover:text-1">查看原始出处</a>}
    <ArchiveLink path={archivePath}/></>;
}

function PracticeNote({prompt,quote,name,noteKey,legacyKeys,reference}: {prompt:string;quote:Profile['quotes'][number];name:string;noteKey:string;legacyKeys:string[];reference:boolean}) {
  const [draft,setDraft] = useState(() => savedNote(noteKey, legacyKeys));
  const [revealed,setRevealed] = useState(false);
  return <div className="space-y-3">
    <p className="text-sm">{prompt}</p>
    <textarea aria-label={reference ? "我的参考资料练习笔记" : "我的原帖练习笔记"} placeholder={reference ? "先写下你的理解，再核对整理资料" : "先写下你的判断，再核对楼主原话"} maxLength={2400} value={draft}
      className="w-full rounded border border-line-strong bg-selected p-2 text-sm" onChange={e => {
        const next=e.target.value; setDraft(next);
        try {
          if (next) localStorage.setItem(noteKey,next); else localStorage.removeItem(noteKey);
          for (const key of legacyKeys) localStorage.removeItem(key);
        } catch { /* Keep the in-page draft. */ }
      }}/>
    <button type="button" className="mentor-button" aria-expanded={revealed}
      disabled={!revealed && !draft.trim()} onClick={() => setRevealed(!revealed)}>
      {reference ? (revealed ? '收起资料' : '核对整理资料') : (revealed ? '收起原话' : '核对'+name+'当时的原话')}
    </button>
    {revealed && <div>
      <p className="mt-2 text-xs text-muted-foreground">{quote.date} · {reference && '整理资料 · '}{quote.source}</p>
      <blockquote className="my-2 whitespace-pre-wrap text-sm">{quote.text}</blockquote><SourceLinks url={quote.url} archivePath={quote.archivePath}/>
    </div>}
  </div>;
}

export function MentorDialogues({ id, path }: { id: string; path: string }) {
  const [rows, setRows] = useState<Dialogue[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(12);
  useEffect(() => {
    const controller = new AbortController();
    setRows(undefined); setFailed(false);
    async function load() {
      if (!localResource(path)) throw new Error();
      let data: unknown;
      if (path === '/api/mentors/' + encodeURIComponent(id) + '/dialogues') {
        data = await mentorApi.dialogues(id, controller.signal);
      } else {
        const response = await fetch(path, {signal:controller.signal});
        if (!response.ok) throw new Error();
        data = await response.json();
      }
      if (!Array.isArray(data)) throw new Error();
      if (!controller.signal.aborted) setRows(data);
    }
    load().catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [id, path, attempt]);
  if (failed) return <div role="alert">对话未能读取。 <button className="mentor-button" onClick={() => setAttempt(n => n + 1)}>重试</button></div>;
  if (!rows) return <p role="status">正在读取原帖对话…</p>;
  const needle = query.trim().toLowerCase();
  const matches = needle ? rows.filter(r => [r.date,r.questionAuthor,r.answerAuthor,r.question,r.answer,r.answerReplyId,r.questionReplyId]
    .some(value => String(value).toLowerCase().includes(needle))) : rows;
  return <section className="panel p-4 space-y-3">
    <h2 className="font-semibold">已核对的原帖对话</h2>
    <input className="w-full rounded border border-line-strong bg-selected px-3 py-2 text-sm" type="search" aria-label="搜索原帖对话"
      placeholder="搜索原话、发言人或回复 ID" value={query} onChange={e => { setQuery(e.target.value); setLimit(12); }}/>
    <p className="text-xs text-muted-foreground" role="status">{matches.length} 组对话</p>
    {matches.slice(0,limit).map((r,i) => <article key={r.answerReplyId && r.questionReplyId ? r.answerReplyId+'-'+r.questionReplyId : i} className="border-t border-line pt-3 text-sm">
      <p className="text-xs text-muted-foreground">{r.date} · {r.questionAuthor}</p>
      <p className="my-2 whitespace-pre-wrap">{r.question || '这条发言含配图，可在原帖查看。'}</p>
      <details><summary className="cursor-pointer text-2 hover:text-1">看{r.answerAuthor}的回复</summary>
        <blockquote className="my-2 whitespace-pre-wrap">{r.answer || '这条回复含配图，可在原帖查看。'}</blockquote>
        <SourceLinks archivePath={r.archivePath} url={r.url}/></details>
    </article>)}
    {matches.length > limit && <button className="mentor-button" onClick={() => setLimit(n => n + 12)}>查看更多对话</button>}
  </section>;
}

export function MentorRecords({id,count}: {id:string;count:number}) {
  const [records,setRecords] = useState<SourceRecord[]>();
  const [error,setError] = useState('');
  const [attempt,retry] = useState(0);
  const [limit,more] = useState(12);
  useEffect(() => {
    const controller = new AbortController();
    setError(''); setRecords(undefined);
    mentorApi.records(id,controller.signal).then(rows => {
      if (!controller.signal.aborted) setRecords(rows);
    }, e => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '读取资料失败。'); });
    return () => controller.abort();
  },[id,attempt]);
  return <section className="space-y-3 border-t border-line pt-4">
    <h3 className="font-semibold">图片、OCR 与原始资料 · {count} 条</h3>
    {error ? <p role="alert">{error} <button className="mentor-button" onClick={() => retry(n=>n+1)}>重试</button></p> :
      !records ? <p role="status">正在读取资料…</p> : <>
        {records.slice(0,limit).map((row,i) => <article key={i} className="space-y-2 rounded bg-layer p-3">
          <p className="text-xs text-muted-foreground">{row.date} · {row.source}</p>
          {row.imageUrl && (localResource(row.imageUrl) || /^https?:\/\//i.test(row.imageUrl)) && <a href={row.imageUrl} target="_blank" rel="noreferrer">
            <img src={row.imageUrl} alt={row.source + ' 原图'} loading="lazy" referrerPolicy="no-referrer" className="max-h-60 max-w-full object-contain"/>
            <span className="text-xs text-2 underline underline-offset-2 hover:text-1">打开原图</span></a>}
          {row.text && <p className="whitespace-pre-wrap text-sm">{row.text}</p>}
          <SourceLinks url={row.url} archivePath={row.archivePath}/>
        </article>)}
        {records.length > limit && <button className="mentor-button" onClick={() => more(n=>n+12)}>查看更多原始资料</button>}
      </>}
  </section>;
}
