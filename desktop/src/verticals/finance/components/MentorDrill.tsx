import {beijingText} from "../../../core/lib/beijingTime.ts";
import { useRead } from '@/lib/query/useRead';
import { queryKeys } from '@/lib/query/keys';
// 「跟他练」：先猜再看。对所选交易日先写下自己的阶段判断、一句结论和明天预案，提交后才揭开他的手记做对照。
// 写的内容只存在这台电脑的浏览器里，不发给服务，也不进任何 AI 数据包。
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Check, Lock, Minus } from 'lucide-react';
import { roomHref } from '@/lib/mentorWorld';
import { attitudeOf, hallApi, lockDrill, readDrill, SCRIPTS, writeDrill, type DrillGuess } from '@/lib/mentorHall';
import { leadSentence, readJournal, writeJournal, type JournalEntry, type JournalList } from '@/lib/mentorJournal';
import { DataState } from './ui/DataState';
import { InfoTip } from '../review/blocks/InfoTip';
import { clearDraft, useDraft } from '@/lib/useDraft';
import { AttitudeTag, Block, Labeled, Prose, SimulatedTag, Tag } from './mentorParts';

const UNSURE = 'unsure';

function Compare({guess, entry, stages, defend, mentorId, mentorName, aiReady, busy, onGenerate, onRedo}: {
  guess: DrillGuess; entry?: JournalEntry; stages: {id: string; name: string}[]; defend?: string[]; mentorId: string; mentorName: string;
  aiReady: boolean; busy?: boolean; onGenerate: () => void; onRedo: () => void;
}) {
  const mine = stages.find(s => s.id === guess.stageId)?.name ?? '说不准';
  const his = entry ? stages.find(s => s.id === entry.reading.stageId)?.name ?? '档案里没有这个阶段' : '';
  const same = !!entry && guess.stageId === entry.reading.stageId;
  return <div className="mh-compare">
    <section className="mh-compare-side" aria-label="你写的">
      <header><h4>你写的</h4><Tag tone="plain">{mine}</Tag><button type="button" className="mh-text-button" onClick={onRedo}>重写一遍</button></header>
      <Labeled label="判断"><Prose text={guess.judgment}/></Labeled>
      <Labeled label="预案"><Prose text={guess.plan}/></Labeled>
      {guess.first&&guess.first.at!==guess.at&&<div className="rounded-md border border-line p-2 text-caption">
        <h5>锁定初答 · {stages.find(s=>s.id===guess.first?.stageId)?.name??'说不准'}</h5>
        <p>{guess.first.judgment}</p><p>{guess.first.plan}</p><time className="num text-3">{beijingText(guess.first.at,"datetime")}</time>
      </div>}
    </section>
    <section className="mh-compare-side" data-side="his" aria-label={mentorName + '写的'}>
      {entry ? <>
        <header><h4>{mentorName}写的</h4><Tag tone="plain">{his}</Tag><AttitudeTag attitude={attitudeOf(entry.reading, new Set(defend))}/>
          {guess.stageId === UNSURE ? null : same
            ? <Tag tone="solid"><Check size={11} strokeWidth={2} aria-hidden="true"/>阶段和你一致</Tag>
            : <Tag tone="warn"><Minus size={11} strokeWidth={2} aria-hidden="true"/>阶段和你不同</Tag>}
          <SimulatedTag/></header>
        <p className="text-caption text-3">{!guess.refId&&'旧答未锁定版本 · 当前稿仅供参考 · '}AI 模拟 · {entry.slot} · {entry.id?.slice(0,8)} · 阶段相似度不代表市场验证</p>
        <Labeled label="核心"><Prose text={leadSentence(entry.reading.core)[0]}/></Labeled>
        <Labeled label="凭什么"><Prose text={entry.reading.stageWhy}/></Labeled>
        <ul className="mh-compare-scripts">{SCRIPTS.map(s => <li key={s.key} data-tone={s.tone}>
          <span className="mh-tag" data-tone={s.tone === 'flat' ? 'plain' : s.tone}>{s.label}</span><p><Prose text={entry.reading.plan[s.key]}/></p></li>)}</ul>
        {guess.refId?<details><summary className="cursor-pointer">查看锁定的手记原稿</summary>
          <time className="num text-caption text-3">{beijingText(entry.generatedAt,"datetime")}</time><Prose text={entry.reading.journal}/>
          <p>{entry.gaps?.join(" · ")}</p>
        </details>:<p><Link className="link" to={roomHref(mentorId, 'today', {date: entry.date})}>看他这一天的完整判断</Link></p>}
      </> : <>
        <header><h4>{mentorName}写的</h4><SimulatedTag/></header>
        <p className="mh-empty">他这一天还没看盘，暂时没得对照。你写的已经存好。</p>
        {aiReady ? <button type="button" className="mentor-button is-primary" disabled={busy} onClick={onGenerate}>{busy ? '他正在看盘…' : '让他看这一天的盘'}</button>
          : <p className="mh-setup"><Link className="link" to="/settings">接入 AI</Link> 后可以让他看这一天。</p>}
      </>}
    </section>
  </div>;
}

/** 只按 props 渲染：guess 有了就是揭开后的对照，没有就是作答表单 */
export function MentorDrillView({mentorId, mentorName, date, stages, defend, entry, guess, past = [], aiReady, busy, error, onSubmit, onRedo, onGenerate, children}: {
  mentorId: string; mentorName: string; date: string; stages: {id: string; name: string}[]; defend?: string[]; entry?: JournalEntry; guess: DrillGuess | null;
  /** 以前练过的日子 */
  past?: {date: string; same: boolean | null}[];
  aiReady: boolean; busy?: boolean; error?: string;
  onSubmit: (guess: DrillGuess) => void; onRedo: () => void; onGenerate: () => void; children?: ReactNode;
}) {
  const [stageId, setStage] = useState('');
  // 判断、预案没交之前留草稿，键带人物和交易日，不串到别的日子；交了就删
  const draftKey = `mentor-drill:${mentorId}:${date}`;
  const [judgment, setJudgment] = useDraft(`${draftKey}:judgment`);
  const [plan, setPlan] = useDraft(`${draftKey}:plan`);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!stageId || !judgment.trim() || !plan.trim()) return;
    onSubmit({stageId, judgment: judgment.trim(), plan: plan.trim(), at: new Date().toISOString()});
    clearDraft(`${draftKey}:judgment`); clearDraft(`${draftKey}:plan`);
  }
  return <article className="mh-drill" aria-label={'跟' + mentorName + '练'}>
    <section className="mh-hero" aria-label="先猜再看">
      <div className="mh-hero-top">
        <span className="mh-stage-badge">先猜再看</span>
        <InfoTip label="先猜再看怎么练">先按自己的理解给这一天定个阶段、写一句判断和明天的预案，交了再揭开{mentorName}的看法。差在哪，比看十篇手记记得牢。</InfoTip>
        <span className="num mh-hero-when">{date || '还没选交易日'}</span>
        <Tag tone="plain"><Lock size={11} strokeWidth={2} aria-hidden="true"/>你写的只存在这台电脑，不发给 AI</Tag>
      </div>
      {!!past.length && <ul className="mh-chips" aria-label="练过的日子">{past.map(p => <li key={p.date} data-tone={p.same === false ? 'warn' : undefined}>
        <span className="num">{p.date.slice(5)}</span> {p.same == null ? '已写' : p.same ? '阶段一致' : '阶段不同'}</li>)}</ul>}
    </section>

    {!date ? <div className="mh-block mh-blank"><p className="mh-blank-title">先在右上角选一个交易日。</p></div>
      : guess ? <Block title={<><span className="num">{date}</span> 的对照</>} label="对照">
        <Compare guess={guess} entry={entry} stages={stages} defend={defend} mentorId={mentorId} mentorName={mentorName} aiReady={aiReady} busy={busy} onGenerate={onGenerate} onRedo={onRedo}/>
        {error && <p className="mh-warn mh-pad" role="alert">{error}</p>}
      </Block>
      : <Block title={<><span className="num">{date}</span> 你怎么看</>} label="我的判断"
        extra={<span className="mh-hidden-note"><Lock size={12} strokeWidth={1.75} aria-hidden="true"/>{entry ? '他的看法已经写好，交了才揭开' : '他这一天还没看盘，你先写'}</span>}>
        <form className="mh-form" onSubmit={submit}>
          <fieldset><legend>这一天走到了他周期里的哪个阶段</legend>
            <div className="mh-choice">{[...stages, {id: UNSURE, name: '说不准'}].map((s, i) => <label key={s.id} data-on={stageId === s.id ? '' : undefined}>
              <input type="radio" name="drill-stage" value={s.id} checked={stageId === s.id} onChange={() => setStage(s.id)}/>
              {s.id !== UNSURE && <span className="num" aria-hidden="true">{i + 1}</span>}<span>{s.name}</span></label>)}</div>
          </fieldset>
          <label className="mh-field">一句话判断<textarea required maxLength={200} rows={2} value={judgment} onChange={e => setJudgment(e.target.value)}
            placeholder="今天谁是核心，行情是真是假，凭什么"/></label>
          <label className="mh-field">明天的预案<textarea required maxLength={300} rows={3} value={plan} onChange={e => setPlan(e.target.value)}
            placeholder="哪些信号支持判断？什么条件出现时判断失效？"/></label>
          <div className="mh-form-foot">
            <button className="mentor-button is-primary" disabled={!stageId || !judgment.trim() || !plan.trim()}>写好了，揭开他的看法</button>
            <span className="mh-empty">这里练的是判断，不是下单；不用写价位和数量。</span>
          </div>
        </form>
      </Block>}
    {children}
  </article>;
}

export function MentorDrill({mentorId, mentorName, date, latestDate, aiReady, revision = 0, onWritten, children}: {
  mentorId: string; mentorName: string; date: string; latestDate?: string; aiReady: boolean; revision?: number; onWritten?: () => void; children?: ReactNode;
}) {
  // 手记列表（kb，只在内存）：写过手记（revision 变了）重取
  const { data: list, error: loadError, retry } = useRead<JournalList>(queryKeys.kb.any('mentor-journal', mentorId), signal => readJournal(mentorId, signal), { revision, fallbackError: '没读到' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const [redo,setRedo]=useState("");
  const day = date || latestDate || (list?.available?list.days[0]?.date:undefined) || '';
  const key=mentorId+":"+day;
  const saved=day?readDrill(mentorId,day):null;
  const live=list?.available?list.days.find(d=>d.date===day)?.latest:undefined;
  const ref=saved?.refId;
  // 提交时尚无原稿，之后由圆桌生成时只绑定一次。旧版未记录时点的答案不追认。
  useEffect(()=>{
    if(!day||!live||ref)return;
    const original=readDrill(mentorId,day);
    if(!original?.first||original.refId)return;
    writeDrill(mentorId,day,lockDrill(original,original,live));
    setVersion(v=>v+1);
  },[mentorId,day,live,ref]);
  const pinned=useRead<JournalEntry>(queryKeys.own.any('mentor-original',mentorId,day,ref||''),signal=>hallApi.original(mentorId,day,ref!,signal),{enabled:!!ref&&live?.id!==ref});
  if (!list) return <DataState loading={!loadError} error={loadError} errorTitle="没读到" onRetry={retry} skeleton="text" rows={4} className="mh-block mh-pad"/>;
  if (!list.available) return <>{children}</>;
  const entry=ref&&live?.id!==ref?pinned.data:live;
  if(ref&&!entry)return <DataState loading={!pinned.error} error={pinned.error} errorTitle="原稿暂不可用，未替换为新版" onRetry={pinned.retry} skeleton="text"/>;
  const guess=redo===key?null:saved;
  const past = list.days.flatMap(d => {
    const g = d.date === day ? null : readDrill(mentorId, d.date);
    const stage=g?.first?.stageId??g?.stageId;
    return g ? [{date:d.date,same:stage===UNSURE||!g.refStageId?null:stage===g.refStageId}] : [];
  }).slice(0, 8);
  async function generate() {
    if (busy || !day) return;
    setBusy(true); setError('');
    try {
      const result=await writeJournal(mentorId, day);
      const answer=readDrill(mentorId,day);
      if(answer&&!answer.refId)writeDrill(mentorId,day,lockDrill(answer,answer,result.entry));
      retry();onWritten?.();
    }
    catch (e) { setError(e instanceof Error ? e.message : '这次没看成，再试一次。'); }
    finally { setBusy(false); }
  }
  return <MentorDrillView key={mentorId + day + version} mentorId={mentorId} mentorName={mentorName} date={day} stages={list.persona.stages} defend={list.persona.defend} entry={entry} guess={guess} past={past}
    aiReady={aiReady} busy={busy} error={error}
    onSubmit={g => { writeDrill(mentorId,day,lockDrill(readDrill(mentorId,day),g,entry)); setRedo(""); setVersion(n => n + 1); }}
    onRedo={() => { setRedo(key); setVersion(n => n + 1); }}
    onGenerate={() => void generate()}>{children}</MentorDrillView>;
}
