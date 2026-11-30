import { HistoricalScene, ShortlineScene, MethodsPanel, MethodExamples } from '@/components/MentorLearning';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Check, ChevronDown, Upload, UserPlus } from 'lucide-react';
import { PageHeader } from '@/components/ui/PageHeader';
import { signClass } from '@/components/ui/numFormat';
import { cn } from '@/lib/utils';
import { PageTabs } from '@/components/ui/PageTabs';
import { MentorInsightDesk, MethodReadings } from '@/components/MentorInsight';
import { MentorViewpointDesk } from '@/components/MentorViewpoint';
import { MentorMaterials } from '@/components/MentorMaterials';
import { archiveResources, ArchiveLink, ForumPractice, MentorDialogues, MentorRecords } from '@/components/MentorArchive';
import { choices, mentorApi, type Attempt, type Choice, type Decision, type Lesson, type Market, type Mentor, type Plan, type Profile } from '@/lib/distillation';
import './mentorDesk.css';
import { isImeComposing } from '../../../core/lib/hotkeys';

const panel = 'panel p-4 space-y-3';
const field = 'w-full rounded border border-line-strong bg-selected px-3 py-2 text-body text-1';
const button = 'inline-flex min-h-7 items-center rounded border border-line-strong px-3 py-1 text-body font-medium text-1 transition-colors hover:bg-layer disabled:opacity-50';
const primary = 'inline-flex h-8 items-center rounded bg-accent px-3 text-body font-medium text-white transition-colors hover:bg-accent/90 disabled:opacity-50';
const muted = 'text-body leading-6 text-2';
const errorText = (e: unknown) => e instanceof Error ? e.message : '操作未完成，请重试。';
type SectionKey = 'desk' | 'insight' | 'archive' | 'study' | 'materials';
const studyTabs = ['方法研习', '历史盲练', '人物原话', '原帖对话', '今日盘面', '学习档案'] as const;
type Tab = typeof studyTabs[number];

function useLoad<T>(load: () => Promise<T>, identity: string) {
  const [value, setValue] = useState<T>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setValue(undefined); setError('');
    load().then(v => { if (active) setValue(v); }, e => { if (active) setError(errorText(e)); });
    return () => { active = false; };
  }, [identity, retry]);
  return { value, setValue, error, retry: () => setRetry(n => n + 1) };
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

function initialDraft(key: string): Decision {
  try {
    const draft = JSON.parse(readLocal(key));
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
  useEffect(() => writeLocal(draftKey, JSON.stringify({choice,reason,condition})), [draftKey,choice,reason,condition]);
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

function NoteForm({ saved, label, busy, submit }: { saved?: string; label: string; busy: boolean; submit: (v: string) => void }) {
  const [text, setText] = useState(saved ?? '');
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
      <NoteForm saved={answer.revision} busy={act.busy} label="复盘笔记" submit={v => void act.run(async () => update(await mentorApi.revise(id, lesson.id, v)))}/>
    </> : <DecisionForm draftKey={id + lesson.id} lesson={lesson} busy={act.busy} label="保存初答并揭晓" submit={v => void act.run(async () => { update(await mentorApi.answer(id, lesson.id, v)); writeLocal(id + lesson.id, ''); })}/>}
    {act.errorNode}
  </section>;
}

function TodayPanel({ profile, update, open, onHint }: { onHint: (ids: string[]) => void; profile: Profile; update: (p: Plan) => void; open: (id: string) => void }) {
  const { value, setValue, error, retry } = useLoad(() => mentorApi.today(profile.id), profile.id);
  const [revealed, reveal] = useState(false);
  const act = useAction();
  if (!value) return <Status error={error} retry={retry}/>;
  const date = value.date;
  const plan = profile.plans.find(p => p.date === date);
  async function compare() { const current = await mentorApi.compare(profile.id); setValue(current); reveal(true); onHint(current.matches.map(m => m.caseId)); }
  return <section className={panel}><header><p className="num text-caption text-3">{date ?? '行情日期待确认'} · 收盘复盘</p><h2 className="mt-1 text-title font-semibold">下一交易日要考虑新开仓吗？</h2></header>
    <MarketRow market={value.market}/><ShortlineScene today={value}/><p className={muted}>{value.summary}</p>
    {value.asOf && <p className="text-caption text-3">数据截至 {value.asOf}</p>}
    {date && value.status === 'ready' && <>
      {plan ? <DecisionRead decision={plan}/> : <DecisionForm draftKey={profile.id + date} label="保存我的计划" busy={act.busy} submit={v => void act.run(async () => { update(await mentorApi.plan(profile.id, date, v, revealed)); writeLocal(profile.id + date, ''); if (profile.cases.length) await compare(); })}/>}
      {!profile.cases.length ? <p className={muted}>这位人物暂无可供对照的历史案例。</p> : !revealed ? <button className={button} disabled={act.busy} onClick={() => void act.run(compare)}>查看历史对照</button> :
        <div className="space-y-2"><h3 className="font-medium">相似历史盘面</h3>{value.matches.map(m => <button key={m.caseId} className={`${button} block w-full text-left`} onClick={() => open(m.caseId)}>{m.date} · {m.summary} →</button>)}{!value.matches.length && <p className={muted}>当前没有可比案例。</p>}</div>}
    </>}{act.errorNode}</section>;
}

function ArchivePlan({ id, plan, update }: { id: string; plan: Plan; update: (p: Plan) => void }) {
  const act = useAction();
  return <details className={panel}><summary>{plan.date} · {plan.hinted ? '看过对照' : '独立计划'}</summary><DecisionRead decision={plan}/>
    {plan.market && <MarketRow market={plan.market}/>}
    {plan.asOf && <p className={muted}>计划行情截至 {plan.asOf}</p>}
    <NoteForm label="执行复核" saved={plan.review} busy={act.busy} submit={v => void act.run(async () => update(await mentorApi.review(id, plan.date, v)))}/>{act.errorNode}</details>;
}

function Workspace({ id, tab, setTab }: { id: string; tab: Tab; setTab: (tab: Tab) => void }) {
  const { value: profile, setValue, error, retry } = useLoad(() => mentorApi.profile(id), id);
  const [active, select] = useState(() => readLocal(id + 'active'));
  useEffect(() => { writeLocal(id + 'active', active); }, [id, active]);
  const [methodId, selectMethod] = useState('');
  const [quoteLimit, more] = useState(12);
  const [quoteSearch, setQuoteSearch] = useState('');
  if (!profile) return <Status error={error} retry={retry}/>;
  const lesson = profile.cases.find(c => c.id === active) ?? profile.cases[0];
  const open = (caseId: string) => { select(caseId); setTab('历史盲练'); };
  const updatePlan = (plan: Plan) => setValue(p => p && ({ ...p, plans: [plan, ...p.plans.filter(x => x.date !== plan.date)] }));
  const updateAttempt = (a: Attempt) => setValue(p => p && ({ ...p, attempts: [a, ...p.attempts.filter(x => x.caseId !== a.caseId)] }));
  const method = profile.methods?.find(m => m.id === methodId && lesson && m.exampleIds.includes(lesson.id));
  const markHint = (caseId: string) => setValue(p => p && ({ ...p, cases: p.cases.map(c => c.id === caseId ? { ...c, hinted: true } : c) }));
  const resources = archiveResources(profile);
  const archiveLink = resources.home && <a className="text-body text-2 underline underline-offset-2 hover:text-1"
    href={resources.home} target="_blank" rel="noreferrer">打开本地原帖与截图档案</a>;

  function caseStatus(c: Lesson) {
    const answer = profile?.attempts.find(a => a.caseId === c.id);
    if (answer) return answer.hinted ? '提示后作答' : '已独立作答';
    return c.hinted ? '看过对照' : '待独立练习';
  }

  let body: ReactNode;
  if (tab === '方法研习') {
    body = <MethodsPanel profile={profile} onHint={markHint} practice={(caseId, selectedMethod) => {
      selectMethod(selectedMethod); open(caseId);
    }}/>;
  } else if (tab === '历史盲练' && lesson) {
    body = (
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(160px,240px)_1fr]">
        <aside className={panel}>
          <h2 className="font-semibold">历史案例</h2>
          <div className="max-h-52 space-y-1 overflow-auto lg:max-h-[64vh]">
            {profile.cases.map(c => (
              <button key={c.id} aria-pressed={lesson.id === c.id} onClick={() => select(c.id)}
                className={'block w-full rounded p-2 text-left text-body transition-colors hover:bg-layer ' + (lesson.id === c.id ? 'bg-selected font-medium text-1' : 'text-2')}>
                <span className="num">{c.date}</span><span className="ml-2 text-caption text-3">{caseStatus(c)}</span>
              </button>
            ))}
          </div>
        </aside>
        <div className="space-y-3">
          {method && <p className={muted}>本题练习 · {method.title} · {method.trigger}</p>}
          <LessonPanel key={lesson.id} id={id} lesson={lesson}
          answer={profile.attempts.find(a => a.caseId === lesson.id)} update={updateAttempt}/>
          {profile.attempts.some(a => a.caseId === lesson.id) && profile.methods?.filter(m => m.exampleIds.includes(lesson.id)).map(m => (
            <section key={m.id + lesson.id} className={panel}><h3 className="font-semibold">核对方法 · {m.title}</h3>
              <MethodExamples profileId={id} method={m} cases={[lesson]} onHint={markHint}/>
            </section>
          ))}
        </div>
      </div>
    );
  } else if (tab === '历史盲练') {
    body = <section className={panel}><h2 className="font-semibold">历史案例</h2>
      <p className={muted}>{profile.name}的资料中暂无可按日期揭晓的历史案例。</p>
      <ForumPractice profile={profile}/></section>;
  } else if (tab === '原帖对话') {
    body = <section className={panel}>{archiveLink}{resources.dialogues ? <MentorDialogues id={id} path={resources.dialogues}/> : <>
      <h2 className="font-semibold">已核对的原帖对话</h2>
      <p className={muted}>现有资料尚未收录能核对双方发言的对话。</p>
      {!!profile.quotes.length && <button className={button} onClick={() => setTab('人物原话')}>查看本人发言</button>}</>}</section>;
  } else if (tab === '人物原话') {
    const term = quoteSearch.trim().toLowerCase();
    const matches = term ? profile.quotes.filter(q => [q.date,q.text,q.source,q.url].some(v => v.toLowerCase().includes(term))) : profile.quotes;
    body = (
      <section className={panel}>
        <h2 className="font-semibold">成长时间线</h2>
        {archiveLink}
        {!!profile.recordCount && <MentorRecords id={id} count={profile.recordCount}/>}
        <input type="search" className={field} aria-label="搜索人物原话" placeholder="搜索原话、日期或回复 ID"
          value={quoteSearch} onChange={e => {setQuoteSearch(e.target.value); more(12);}}/>
        <p role="status" className="text-caption text-3">{matches.length} 条发言</p>
        {matches.slice(0, quoteLimit).map((q, i) => (
          <article className="border-t border-line pt-3" key={i}>
            <time className="num text-caption text-3">{q.date} · 本人发言</time>
            <blockquote className="my-2 whitespace-pre-wrap text-body">{q.text}</blockquote>
            {/^https?:\/\//i.test(q.url)
              ? <a className="text-caption text-2 underline underline-offset-2 hover:text-1" target="_blank" rel="noreferrer" href={q.url}>{q.source}</a>
              : <small>{q.source}</small>}<ArchiveLink path={q.archivePath}/>
          </article>
        ))}
        {matches.length > quoteLimit && (
          <button className={button} onClick={() => more(n => n + 12)}>查看更多发言</button>
        )}
      </section>
    );
  } else if (tab === '今日盘面') {
    body = <TodayPanel profile={profile} update={updatePlan} open={open}
      onHint={ids => setValue(p => p && ({
        ...p, cases: p.cases.map(c => ids.includes(c.id) ? { ...c, hinted: true } : c),
      }))}/>;
  } else if (tab === '学习档案') {
    body = (
      <div className="space-y-4">
        {profile.cases.length > 0 && <PracticeGuide profile={profile} open={open}/>}
        <ForumPractice profile={profile} savedOnly/>
        <section className={panel}>
          <h2 className="font-semibold">练习记录</h2>
          <p className={muted}>
            独立初答 {profile.attempts.filter(a => !a.hinted).length} 次 ·
            看过提示 {profile.attempts.filter(a => a.hinted).length} 次 ·
            已写复盘 {profile.attempts.filter(a => a.revision).length} 次
          </p>
          {profile.attempts.map(a => {
            const practiced = profile.cases.find(c => c.id === a.caseId);
            return <button className={button + ' block w-full text-left'} key={a.caseId} onClick={() => open(a.caseId)}>
              {practiced?.date} · {lessonChoices(practiced)[a.choice]} ·
              {a.hinted ? '提示后作答' : '独立初答'} · 查看初答与反馈 →
            </button>;
          })}
          {profile.capabilities.practice && !profile.attempts.length && <button className={button} onClick={() => setTab('历史盲练')}>开始第一堂练习</button>}
        </section>
        <h2 className="font-semibold">收盘计划与复核</h2>
        {profile.plans.map(p => <ArchivePlan key={p.date} id={id} plan={p} update={updatePlan}/>)}
        {!profile.plans.length && <p className={muted}>在今日盘面保存计划后，可在这里记录条件是否出现。</p>}
      </div>
    );
  } else {
    body = <p className={muted}>当前人物暂无可展示的资料。</p>;
  }

  return body;
}

const sections: SectionKey[] = ['desk', 'insight', 'archive', 'study', 'materials'];
const marketViews = [{key: 'desk', label: '观点跟踪'}, {key: 'insight', label: '收盘复盘'}] as const;
const archiveViews = [{key:'methods', label:'方法与历史'}, {key:'sources', label:'原帖与截图'}, {key:'materials', label:'素材管理'}] as const;
const isSourceTab = (tab: Tab) => tab === '人物原话' || tab === '原帖对话';

export async function importPackFile(file: File) {
  if (file.size > 32 * 1024 * 1024) throw new Error('标准 JSON 人物包最大为 32 MiB。');
  const text = await file.text();
  let pack: unknown;
  try { pack = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch { throw new Error('无法解析 JSON，请检查人物包文件格式。'); }
  return mentorApi.importPack(pack);
}

export function MentorPicker({items, current, onSelect, onCreate, onImported}: {items: Mentor[]; current?: Mentor; onSelect: (id: string) => void; onCreate: (item: Mentor) => void; onImported: (item: Mentor) => void}) {
  const [menu, setMenu] = useState<'list' | 'create' | 'import' | null>(null);
  const picker = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const chooseFile = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const importButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (menu === 'import') importButton.current?.focus(); }, [menu]);
  const close = () => { setMenu(null); trigger.current?.focus(); };
  const open = (next: typeof menu) => { setError(''); setMenu(next); };
  useEffect(() => {
    if (!menu || busy) return;
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !picker.current?.contains(event.target)) setMenu(null);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !isImeComposing(event)) { setMenu(null); trigger.current?.focus(); }
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape); };
  }, [menu, busy]);
  async function save(load: () => Promise<Mentor>, done: (person: Mentor) => void) {
    if (busy) return;
    setBusy(true); setError('');
    try { const person = await load(); done(person); setName(''); close(); }
    catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  }
  return <div ref={picker} className="mentor-person-picker" onBlur={event => {
    if (!busy && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setMenu(null);
  }}>
    <h1><button ref={trigger} className="mentor-person-trigger" type="button" aria-label="选择研判人物"
      aria-describedby="mentor-current-name" aria-expanded={!!menu} aria-controls="mentor-person-menu" aria-busy={busy}
      onClick={() => { if (!busy) open(menu ? null : 'list'); }}>
      <span id="mentor-current-name">{current?.name ?? '选择人物'}</span><ChevronDown size={18} aria-hidden="true"/>
    </button></h1>
    <div id="mentor-person-menu" className="mentor-person-menu" hidden={!menu}>
      <div hidden={menu !== 'list'}>
        <div className="mentor-person-list" role="group" aria-label="人物名单">
          {items.map(m => <button key={m.id} type="button" aria-pressed={current?.id === m.id}
            onClick={() => { if (current?.id !== m.id) onSelect(m.id); close(); }}>
            <span>{m.name}</span>{current?.id === m.id && <Check size={14} aria-hidden="true"/>}
          </button>)}
        </div>
        <div className="mentor-person-actions">
          <button type="button" onClick={() => open('create')}><UserPlus size={15}/>添加人物</button>
          <button type="button" onClick={() => open('import')}><Upload size={15}/>导入人物包</button>
        </div>
      </div>
      {menu === 'create' && <form className="mentor-person-form" onSubmit={e => {
        e.preventDefault(); if (name.trim()) void save(() => mentorApi.create(name.trim()), onCreate);
      }}>
        <label>人物名称<input autoFocus required maxLength={36} value={name} onChange={e => setName(e.target.value)}/></label>
        <div className="mentor-toolbar"><button className="mentor-button is-primary" disabled={busy || !name.trim()}>{busy ? '正在创建…' : '创建'}</button>
          <button className="mentor-button" type="button" disabled={busy} onClick={close}>取消</button></div>
      </form>}
      <div hidden={menu !== 'import'} className="mentor-person-form">
        <h2>导入人物包</h2>
        <button ref={importButton} type="button" className="mentor-button" disabled={busy} onClick={() => chooseFile.current?.click()}>{busy ? '正在导入…' : '选择 JSON 文件'}</button>
        <input type="file" hidden ref={chooseFile} accept=".json,application/json" aria-label="选择标准 JSON 人物包" onChange={e => {
          const file = e.currentTarget.files?.[0]; e.currentTarget.value = '';
          if (file) void save(() => importPackFile(file), onImported);
        }}/>
        <a className="text-caption text-3 underline underline-offset-2 hover:text-1" href="/mentor-pack-format.md" target="_blank" rel="noreferrer">人物包格式</a>
      </div>
      {error && <p className="mentor-error" role="alert">{error}</p>}
    </div>
  </div>;
}

export function Distillation() {
  const { value, setValue, error, retry } = useLoad(mentorApi.list, 'all');
  const [params, setParams] = useSearchParams();
  const selected = params.get('mentor');
  const items = value?.mentors ?? [];
  const date = params.get('date') ?? '';
  const view = sections.find(s => s === params.get('view')) ?? 'desk';
  const market = view === 'desk' || view === 'insight';
  const lastMarketView = useRef<'desk' | 'insight'>('desk');
  useEffect(() => { if (view === 'desk' || view === 'insight') lastMarketView.current = view; }, [view]);
  const deskDefault = items.find(m => m.id === readLocal('desk-person')) ?? items.find(m => m.id === 'tgb-464623');
  const mentor = selected ? items.find(m => m.id === selected) : (view === 'desk' ? deskDefault : undefined) ?? items[0];
  const activeFrame = useRef({mentor:'',date:'',frame:''});
  const rememberFrame = useCallback((next: typeof activeFrame.current) => {activeFrame.current = next;}, []);
  function change(updates: Record<string, string>) {
    setParams(prev => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(updates)) {
        if (v) next.set(k, v); else next.delete(k);
      }
      return next;
    });
  }
  const tabParam = params.get('tab') ?? (readLocal('study-tab') || readLocal((mentor?.id ?? '') + 'tab'));
  const tab = view === 'archive' ? '方法研习' : studyTabs.find(t => t === tabParam) ?? '方法研习';
  const archiveView = view === 'materials' ? 'materials' : isSourceTab(tab) ? 'sources' : 'methods';
  function openTab(next: Tab) {
    writeLocal('study-tab', next);
    change({ mentor: mentor?.id ?? '', view: 'study', tab: next });
  }
  function added(item: Mentor, imported: boolean) {
    setValue(prev => ({ mentors: [...(prev?.mentors ?? []).filter(m => m.id !== item.id), item] }));
    writeLocal('desk-person', item.id);
    change({mentor:item.id, view:imported ? 'study' : 'materials', tab:imported ? '方法研习' : '', frame:'', version:''});
  }
  function selectMentor(id: string) {
    writeLocal('desk-person', id);
    const last = activeFrame.current;
    const frame = params.get('frame');
    const sameFrame = last.mentor === mentor?.id && last.frame && (!frame || last.frame === frame) && (!date || last.date === date);
    change({mentor:id, version:'', ...(view === 'desk' && sameFrame ? {date:last.date, frame:last.frame} : {})});
  }
  function go(next: SectionKey) { change({view:next, mentor:mentor?.id ?? ''}); }
  const toolbarNav = <PageTabs label="研判视图" className="mentor-mode-nav" options={[...marketViews]}
    value={view === 'insight' ? 'insight' : 'desk'} onChange={go}/>;
  return <div className="mentor-page">
    {value ? <header className="mentor-workspace-header">
      <div className="mentor-identity"><div className="mentor-kicker">游资研判</div>
        <MentorPicker items={items} current={mentor} onSelect={selectMentor} onCreate={item=>added(item,false)} onImported={item=>added(item,true)}/>
      </div>
      {mentor && <nav className="mentor-primary-nav" aria-label="人物栏目">
        <button type="button" aria-pressed={market} onClick={() => { if (!market) go(lastMarketView.current); }}>盘面研判</button>
        <button type="button" aria-pressed={!market} onClick={() => { if (market) go('archive'); }}>人物档案</button>
      </nav>}
    </header> : <PageHeader title="游资研判"/>}
    {mentor ? <>
      {view === 'desk' && <MentorViewpointDesk mentor={mentor} mentors={items} date={date} frameId={params.get('frame') ?? ''} viewId={params.get('version') ?? ''} theme={params.get('theme') ?? ''} onSelect={change} onFrame={rememberFrame} toolbarNav={toolbarNav}/>}
      {view === 'insight' && <MentorInsightDesk id={mentor.id} name={mentor.name} date={date} onDate={day => change({view:'insight',date:day,frame:'',version:''})} toolbarNav={toolbarNav}/>}
      {!market && <div className="mentor-archive-bar">
        <PageTabs label="人物档案分类" className="mentor-archive-nav" options={[...archiveViews]} value={archiveView}
          onChange={next => {
            if (next === archiveView) return;
            if (next === 'materials') go('materials');
            else openTab(next === 'sources' ? '人物原话' : '方法研习');
          }}/>
        {archiveView !== 'materials' && <label className="mentor-archive-content">
          {archiveView === 'sources' ? '原帖内容' : '研习内容'}
          <select value={tab} onChange={event => openTab(event.target.value as Tab)}>
            {studyTabs.filter(t => isSourceTab(t) === isSourceTab(tab)).map(t => <option key={t}>{t}</option>)}
          </select>
        </label>}
      </div>}
      {(view === 'archive' || view === 'study') && <Workspace key={JSON.stringify([mentor.id,mentor.version])} id={mentor.id} tab={tab} setTab={openTab}/>}
      {view === 'materials' && <MentorMaterials key={mentor.id} mentor={mentor}/>}
    </> : value ? (selected && items.length > 0
      ? <p role="alert">找不到链接中的人物，请重新选择。</p>
      : <p>添加人物后，可以导入其公开材料。</p>) : <Status error={error} retry={retry}/>}
  </div>;
}
