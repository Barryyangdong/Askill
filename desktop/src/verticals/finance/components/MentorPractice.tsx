// 历史盲练：按日期揭晓的真实案例。先独立作答，再看他当时怎么做的。
import { HistoricalScene, MethodExamples } from '@/components/MentorLearning';
import { useEffect, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query/keys';
import { signClass } from '@/components/ui/numFormat';
import { cn } from '@/lib/utils';
import { Block } from '@/components/mentorParts';
import { ArchiveLink, ForumPractice } from '@/components/MentorArchive';
import { InfoTip } from '../review/blocks/InfoTip';
import { choices, mentorApi, type Attempt, type Choice, type Decision, type InsightEvidence, type Lesson, type Market, type MethodReading, type Plan, type Profile } from '@/lib/distillation';
import { clearDraft, readDraft, useDraft, writeDraft } from '@/lib/useDraft';

const panel = 'panel p-4 space-y-3';
const field = 'w-full rounded border border-line-strong bg-selected px-3 py-2 text-body text-1';
const button = 'btn inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-line-strong/80 bg-panel font-medium text-1 hover:border-line-strong hover:bg-layer active:bg-selected disabled:pointer-events-none disabled:opacity-50 h-8 px-3 text-body';
const primary = 'btn inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 text-body font-medium text-white hover:bg-accent/90 active:bg-accent/80 disabled:pointer-events-none disabled:opacity-50';
const muted = 'text-body leading-6 text-2';
const errorText = (e: unknown) => e instanceof Error ? e.message : '操作未完成，请重试。';

/**
 * 游资页的读数走查询层（kb：人物列表、档案；圆桌在下面）：同一会话里再进来先摆上次的，不再从「正在读取」开始。
 * 列表里有自己导入的人物、档案里有自己的作答——只在内存，不进浏览器存储。
 */
function useLoad<T>(load: () => Promise<T>, identity: string) {
  const client = useQueryClient();
  const queryKey = queryKeys.kb.any('mentor-load', identity);
  const read = useQuery({ queryKey, queryFn: load, staleTime: 30_000, retry: false });
  const setValue = (next: T | ((prev: T | undefined) => T | undefined)) => client.setQueryData<T>(queryKey, next as T);
  return { value: read.data, setValue, error: read.isError ? errorText(read.error) : '', retry: () => { void read.refetch(); } };
}

function Status({ error, retry }: { error: string; retry: () => void }) {
  return error ? <div role="alert" className={panel}>{error} <button className={button} onClick={retry}>重新读取</button></div> :
    <p role="status" className={muted}>正在读取资料…</p>;
}

function useAction() {
  const [busy, pending] = useState(false);
  const [error, setError] = useState('');
  async function run(work: () => Promise<void>) {
    if (busy) return;
    pending(true); setError('');
    try { await work(); } catch (e) { setError(errorText(e)); } finally { pending(false); }
  }
  return { busy, run, errorNode: error && <p className="alert-error text-body" role="alert">{error}</p> };
}

const ruleLabel = {matched: '条件满足', not_matched: '条件未满足', unknown: '资料不足'};
function Sources({ids, evidence}: {ids: string[]; evidence: InsightEvidence[]}) {
  const items = evidence.filter(item => ids.includes(item.id));
  return items.length ? <ul className="mentor-note">{items.map(item => <li key={item.id}>{item.title}：{item.text}</li>)}</ul> : null;
}
export function MethodReadings({rules, evidence}: {rules?: MethodReading[]; evidence: InsightEvidence[]}) {
  if (!rules?.length) return null;
  return <section className="mentor-card">
    <h3>当日方法核对</h3>
    {rules.map(rule => <details className="mentor-disclosure" key={rule.methodId}>
      <summary>{rule.title} · {ruleLabel[rule.status]}</summary>
      <p>{rule.description}</p>
      <Sources ids={rule.evidenceIds} evidence={evidence}/>
    </details>)}
  </section>;
}

function MarketRow({ market }: { market: Market | null }) {
  if (!market) return <p className={muted}>缺少对应时点的指数数据。</p>;
  return <dl className="metric-strip">
    {([['pct', '上证当日'], ['d5', '近五日'], ['d20', '近二十日']] as const).map(([key, label]) =>
      <div key={key} className="metric-strip-cell"><dt className="text-micro text-3">{label}</dt><dd className={cn('num mt-0.5 text-title font-semibold', market[key] == null ? 'text-3' : signClass(market[key]))}>{market[key] == null ? '缺数据' : market[key] + '%'}</dd></div>)}
  </dl>;
}

function readLocal(key: string) {
  try { return sessionStorage.getItem('distillation:' + key) ?? ''; } catch { return ''; }
}

function writeLocal(key: string, value: string) {
  try {
    if (value) sessionStorage.setItem('distillation:' + key, value);
    else sessionStorage.removeItem('distillation:' + key);
  } catch { /* The form remains usable when browser storage is unavailable. */ }
}

/** 练习初答的草稿走全站统一的草稿保管（页面重开时才落到本标签页，读回即删） */
const decisionDraftKey = (key: string) => `distillation-decision:${key}`;

function initialDraft(key: string): Decision {
  try {
    const draft = JSON.parse(readDraft(decisionDraftKey(key)));
    if (Object.hasOwn(choices, draft.choice) && typeof draft.reason === 'string' && typeof draft.condition === 'string') return draft;
  } catch { /* No saved draft. */ }
  return { choice: 'unknown', reason: '', condition: '' };
}

export function PracticeGuide({ profile, open }: { profile: Profile; open: (id: string) => void }) {
  const independent = profile.attempts.filter(a => !a.hinted).sort((a,b) => b.at.localeCompare(a.at));
  const last = independent[0];
  const remaining = profile.cases.filter(c => !c.hinted && !profile.attempts.some(a => a.caseId === c.id));
  let next = remaining[0];
  let task = '先独立完成一题，留下判断依据和复核条件。';
  if (last) {
    const previous = profile.cases.find(c => c.id === last.caseId);
    if (previous && previous.holdingCount && !/持股|持仓|原仓|底仓|仓位/.test(last.reason)) {
      task = '上一次的依据里没有明确写出原持仓。下一题先区分继续持有和新增标的，再做决定。';
      next = remaining.find(c => (c.holdingCount ?? 0) > 0) ?? next;
    } else if (!/指数|涨跌|涨幅|跌幅|涨停|成交|量能|放量|缩量|均线|板块|仓位|持仓|突破|跌破|[%％\d]/.test(last.condition)) {
      task = '上一次的条件中没有识别到可观察的指标。下一题试着写出一项指标，以及它朝哪个方向变化时你会改主意。';
    } else {
      task = '上一题已留下可复核的线索。换一个持仓或市场条件不同的现场，检验原来的判断还适用吗。';
      next = remaining.find(c => previous && (c.holdingCount !== previous.holdingCount || Math.sign(c.market.pct ?? 0) !== Math.sign(previous.market.pct ?? 0))) ?? next;
    }
  }
  return <section className={panel}><h2 className="font-semibold">下一次练什么</h2>
    {last && <blockquote className="border-l border-line-strong pl-3 text-body text-2"><p>上次的依据 · {last.reason}</p><p>上次的条件 · {last.condition}</p></blockquote>}
    <p className={muted}>{task}</p>{next ? <button className={button} onClick={() => open(next.id)}>练习 {next.date} 的{next.evidenceType === 'author_post' ? '原帖案例' : '盘面'} →</button> : <p className={muted}>当前资料包的独立练习已完成或已看过对照，可以回看初答，补写复盘。</p>}
  </section>;
}
const postChoices: Record<Choice, string> = {open:'会买入', no_open:'暂不买入', unknown:'资料不足'};
function lessonChoices(lesson?: Lesson) {
  return lesson?.evidenceType === 'author_post' ? postChoices : choices;
}

function DecisionForm({ busy, submit, label, draftKey, lesson }: { draftKey: string; busy: boolean; submit: (value: Decision) => void; label: string; lesson?: Lesson }) {
  const [draft] = useState(() => initialDraft(draftKey));
  const [choice, choose] = useState<Choice>(draft.choice);
  const [reason, setReason] = useState(draft.reason);
  const [condition, setCondition] = useState(draft.condition);
  useEffect(() => writeDraft(decisionDraftKey(draftKey), reason || condition ? JSON.stringify({choice,reason,condition}) : ''), [draftKey,choice,reason,condition]);
  function send(event: FormEvent) {
    event.preventDefault();
    if (reason.trim() && condition.trim()) submit({ choice, reason: reason.trim(), condition: condition.trim() });
  }
  return <form onSubmit={send} className="space-y-3">
    <fieldset disabled={busy}><legend className="mb-2 text-body font-medium">我的判断</legend><div className="flex flex-wrap gap-2">
      {(Object.entries(lessonChoices(lesson)) as [Choice, string][]).map(([id, text]) => <label key={id} className={button}><input className="mr-2" type="radio" name="choice" checked={choice === id} onChange={() => choose(id)}/>{text}</label>)}
    </div></fieldset>
    <label className="block space-y-1 text-body text-2">判断依据<textarea className={field} required maxLength={500} rows={2} value={reason} onChange={e => setReason(e.target.value)} placeholder="你看到了哪条盘面或持仓证据？"/></label>
    <label className="block space-y-1 text-body text-2">改变判断的条件<textarea className={field} required maxLength={500} rows={2} value={condition} onChange={e => setCondition(e.target.value)} placeholder="下一交易日出现什么情况，你会调整计划？"/></label>
    <button className={primary} disabled={busy || !reason.trim() || !condition.trim()}>{busy ? '正在保存…' : label}</button>
  </form>;
}

function DecisionRead({ decision, lesson }: { decision: Decision; lesson?: Lesson }) {
  return <div className="space-y-1 border-l-2 border-accent pl-3 text-body"><strong>{lessonChoices(lesson)[decision.choice]}</strong><p>依据 · {decision.reason}</p><p>复核条件 · {decision.condition}</p></div>;
}

function NoteForm({ saved, label, busy, submit, draftKey }: { saved?: string; label: string; busy: boolean; submit: (v: string) => void; draftKey: string }) {
  const [text, setText] = useDraft(draftKey, saved ?? '');
  return <form className="space-y-2" onSubmit={e => { e.preventDefault(); if (text.trim()) submit(text.trim()); }}>
    <label className="block space-y-1 text-body text-2">{label}<textarea className={field} value={text} rows={2} maxLength={800} onChange={e => setText(e.target.value)}/></label>
    <button className={button} disabled={busy || !text.trim() || saved === text.trim()}>保存{label}</button>
  </form>;
}

export function LessonPanel({ id, lesson, answer, update }: { id: string; lesson: Lesson; answer?: Attempt; update: (a: Attempt) => void }) {
  const act = useAction();
  return <section className={panel}>
    <header><p className="num text-caption text-3">{lesson.date} · {lesson.evidenceType === 'author_post' ? '原帖案例' : '收盘现场'}</p><h2 className="mt-1 text-title font-semibold">{lesson.prompt}</h2></header>
    {lesson.context && <section className="rounded bg-layer p-3">
      <h3 className="font-medium">作答时可用的原帖</h3>
      <blockquote className="my-2 whitespace-pre-wrap text-body">{lesson.context.text}</blockquote>
      <p className={muted}>{lesson.context.date} · {lesson.context.source}</p>
      {answer && <><ArchiveLink path={lesson.context.archivePath}/>{/^https?:\/\//i.test(lesson.context.url) &&
        <a className="ml-3 text-caption text-2 underline underline-offset-2 hover:text-1" target="_blank" rel="noreferrer" href={lesson.context.url}>淘股吧来源页</a>}</>}
    </section>}
    <MarketRow market={lesson.market}/>
    <HistoricalScene lesson={lesson}/>
    <p className={muted}>起始持股 {lesson.holdingCount == null ? '未披露' : lesson.holdingCount + ' 只'} · 仓位 {lesson.positionPct == null ? '未披露' : lesson.positionPct + '%'} · 下一交易日 {lesson.nextDate}</p>
    {answer ? <>
      <h3 className="font-medium">我的初答</h3><DecisionRead decision={answer} lesson={lesson}/>
      <h3 className="font-medium">{lesson.evidenceType === 'author_post' ? '后续原帖揭晓' : '实盘揭晓'}</h3><p>{answer.reveal.summary}</p>
      <MethodReadings rules={lesson.methodRules} evidence={lesson.methodRuleEvidence ?? []}/>
      <details className={muted}>
        <summary>{lesson.evidenceType === 'author_post' ? '核对揭晓来源' : '核对成交来源'}</summary>
        <ul className="mt-2 list-disc pl-5">
          {answer.reveal.sources.map((s,i) => <li key={i}>{s}</li>)}
        </ul>
        {answer.reveal.sourcePosts?.map(p => <p key={p.archivePath ?? p.url}>
          {/^https?:\/\//i.test(p.url) ? <a className="text-2 underline underline-offset-2 hover:text-1" target="_blank" rel="noreferrer" href={p.url}>{p.title}</a> : p.title}
          <ArchiveLink path={p.archivePath}/>
        </p>)}
      </details>
      <h3 className="font-medium">练习反馈</h3><p className={muted}>{answer.feedback}</p>
      {answer.coach ? <div className="rounded bg-layer p-3"><strong className="text-body">AI 教练 · 案例与作答标签追问</strong><p className="whitespace-pre-wrap text-body">{answer.coach}</p></div> :
        <button className={button} disabled={act.busy} onClick={() => void act.run(async () => { const coach = await mentorApi.coach(id, lesson.id); update({ ...answer, coach: coach.text }); })}>请 AI 根据案例与作答标签追问</button>}
      <NoteForm draftKey={`distillation-revision:${id}:${lesson.id}`} saved={answer.revision} busy={act.busy} label="复盘笔记" submit={v => void act.run(async () => { update(await mentorApi.revise(id, lesson.id, v)); clearDraft(`distillation-revision:${id}:${lesson.id}`); })}/>
    </> : <DecisionForm draftKey={id + lesson.id} lesson={lesson} busy={act.busy} label="保存初答并揭晓" submit={v => void act.run(async () => { update(await mentorApi.answer(id, lesson.id, v)); clearDraft(decisionDraftKey(id + lesson.id)); })}/>}
    {act.errorNode}
  </section>;
}

function ArchivePlan({ id, plan, update }: { id: string; plan: Plan; update: (p: Plan) => void }) {
  const act = useAction();
  return <details className={panel}><summary>{plan.date} · {plan.hinted ? '看过对照' : '独立计划'}</summary><DecisionRead decision={plan}/>
    {plan.market && <MarketRow market={plan.market}/>}
    {plan.asOf && <p className={muted}>计划行情截至 {plan.asOf}</p>}
    <NoteForm draftKey={`distillation-review:${id}:${plan.date}`} label="执行复核" saved={plan.review} busy={act.busy} submit={v => void act.run(async () => { update(await mentorApi.review(id, plan.date, v)); clearDraft(`distillation-review:${id}:${plan.date}`); })}/>{act.errorNode}</details>;
}

/** 历史盲练：按日期揭晓的真实案例。先独立作答，再看他当时怎么做的。 */
export function HistoryPractice({id}: {id: string}) {
  const { value: profile, setValue, error, retry } = useLoad(() => mentorApi.profile(id), 'profile:' + id);
  const [active, select] = useState(() => readLocal(id + 'active'));
  useEffect(() => { writeLocal(id + 'active', active); }, [id, active]);
  if (!profile) return <Block title="历史盲练" label="历史盲练"><div className="mh-pad"><Status error={error} retry={retry}/></div></Block>;
  const lesson = profile.cases.find(c => c.id === active) ?? profile.cases[0];
  const updatePlan = (plan: Plan) => setValue(p => p && ({ ...p, plans: [plan, ...p.plans.filter(x => x.date !== plan.date)] }));
  const updateAttempt = (a: Attempt) => setValue(p => p && ({ ...p, attempts: [a, ...p.attempts.filter(x => x.caseId !== a.caseId)] }));
  const markHint = (caseId: string) => setValue(p => p && ({ ...p, cases: p.cases.map(c => c.id === caseId ? { ...c, hinted: true } : c) }));
  function caseStatus(c: Lesson) {
    const answer = profile?.attempts.find(a => a.caseId === c.id);
    if (answer) return answer.hinted ? '提示后作答' : '已独立作答';
    return c.hinted ? '看过对照' : '待练';
  }
  const firstAnswers=profile.attempts.filter(a=>!a.hinted);
  const independent=firstAnswers.length;
  const judged=firstAnswers.filter(a=>a.choice!=="unknown"&&["open","no_open"].includes(a.reveal.action));
  const same=judged.filter(a=>a.reveal.action===a.choice).length;
  return <>
    <Block title="历史盲练" count={profile.cases.length ? profile.cases.length + ' 题' : undefined} label="历史盲练"
      tip={<InfoTip label="历史盲练说明">拿他过去某一天的真实现场出题：你先答，再揭晓他当时实际怎么做的。作答记录存在本机。</InfoTip>}
      extra={profile.cases.length > 0 && <span className="mh-hidden-note">独立作答 <span className="num">{independent}</span> 次 · 写过复盘 <span className="num">{profile.attempts.filter(a => a.revision).length}</span> 次</span>}>
      {!!profile.cases.length&&<div className="mh-pad space-y-1 text-caption">
        <p className="num">独立初答与已披露行为 · 一致 {same} · 相反 {judged.length-same} · 资料不足或未判断 {independent-judged.length}</p>
        <p className="text-3">行为相似度不能衡量盈亏。提示后作答 {profile.attempts.length-independent} 题 · 只看对照 {profile.cases.filter(c=>c.hinted&&!profile.attempts.some(a=>a.caseId===c.id)).length} 题</p>
      </div>}
      {lesson ? <div className="mh-practice">
        <aside aria-label="历史案例">
          {profile.cases.map(c => <button key={c.id} type="button" aria-pressed={lesson.id === c.id} onClick={() => select(c.id)}>
            <span className="num">{c.date}</span><small>{caseStatus(c)}</small></button>)}
        </aside>
        <div className="space-y-3">
          <PracticeGuide profile={profile} open={select}/>
          <LessonPanel key={lesson.id} id={id} lesson={lesson} answer={profile.attempts.find(a => a.caseId === lesson.id)} update={updateAttempt}/>
          {profile.attempts.some(a => a.caseId === lesson.id) && profile.methods?.filter(m => m.exampleIds.includes(lesson.id)).map(m => (
            <section key={m.id + lesson.id} className={panel}><h3 className="font-semibold">核对方法 · {m.title}</h3>
              <MethodExamples profileId={id} method={m} cases={[lesson]} onHint={markHint}/>
            </section>
          ))}
        </div>
      </div> : <div className="mh-pad space-y-3">
        <p className="mh-empty">{profile.name}的资料里还没有能按日期揭晓的历史案例。档案中的事后整理缺少独立的作答时点及后续行为证据，可先按打法练习公开盘面。</p>
        <ForumPractice profile={profile}/>
      </div>}
    </Block>
    {(profile.plans.length > 0 || profile.cases.length > 0) && <ForumPractice profile={profile} savedOnly/>}
    {profile.plans.length > 0 && <Block title="以前存的收盘计划" count={profile.plans.length} label="以前存的收盘计划">
      <div className="mh-pad space-y-3">{profile.plans.map(p => <ArchivePlan key={p.date} id={id} plan={p} update={updatePlan}/>)}</div>
    </Block>}
  </>;
}

