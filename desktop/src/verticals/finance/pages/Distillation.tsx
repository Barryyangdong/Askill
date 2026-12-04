import { HistoricalScene, MethodExamples } from '@/components/MentorLearning';
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Check, ChevronDown, Upload, UserPlus } from 'lucide-react';
import { PageHeader } from '@/components/ui/PageHeader';
import { signClass } from '@/components/ui/numFormat';
import { cn } from '@/lib/utils';
import { MethodReadings } from '@/components/MentorInsight';
import { MentorJournalDesk } from '@/components/MentorJournal';
import { MentorBoardView, type RoundProgress } from '@/components/MentorBoard';
import { MentorMethod } from '@/components/MentorMethod';
import { MentorLedger } from '@/components/MentorLedger';
import { MentorDeeds } from '../components/MentorDeeds';
import { MentorDrill } from '@/components/MentorDrill';
import { MentorSources } from '@/components/MentorSources';
import { MentorResearchTime } from '@/components/MentorResearchTime';
import { AttitudeTag, Block, SimulatedTag, Tag } from '@/components/mentorParts';
import { ArchiveLink, ForumPractice } from '@/components/MentorArchive';
import { InfoTip } from '../review/blocks/InfoTip';
import { choices, mentorApi, mentorRuntimeKey, type Attempt, type Choice, type Decision, type Lesson, type Market, type Mentor, type Plan, type Profile } from '@/lib/distillation';
import { defaultMentorId, hallApi, hallLocation, HALL_TABS, lastMentor, rememberMentor, type Board, type HallTab, type SourceSeg } from '@/lib/mentorHall';
import { writeJournal } from '@/lib/mentorJournal';
import { AI_RUNTIME_CHANGED, readAiRuntime } from '@/lib/llmStore';
import './mentorDesk.css';
import './mentorHall.css';
import { isImeComposing } from '../../../core/lib/hotkeys';

const isNewTab = (v: string | null) => HALL_TABS.some(t => t.key === v);
const panel = 'panel p-4 space-y-3';
const field = 'w-full rounded border border-line-strong bg-selected px-3 py-2 text-body text-1';
const button = 'inline-flex min-h-7 items-center rounded border border-line-strong px-3 py-1 text-body font-medium text-1 transition-colors hover:bg-layer disabled:opacity-50';
const primary = 'inline-flex h-8 items-center rounded bg-accent px-3 text-body font-medium text-white transition-colors hover:bg-accent/90 disabled:opacity-50';
const muted = 'text-body leading-6 text-2';
const errorText = (e: unknown) => e instanceof Error ? e.message : '操作未完成，请重试。';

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

function ArchivePlan({ id, plan, update }: { id: string; plan: Plan; update: (p: Plan) => void }) {
  const act = useAction();
  return <details className={panel}><summary>{plan.date} · {plan.hinted ? '看过对照' : '独立计划'}</summary><DecisionRead decision={plan}/>
    {plan.market && <MarketRow market={plan.market}/>}
    {plan.asOf && <p className={muted}>计划行情截至 {plan.asOf}</p>}
    <NoteForm label="执行复核" saved={plan.review} busy={act.busy} submit={v => void act.run(async () => update(await mentorApi.review(id, plan.date, v)))}/>{act.errorNode}</details>;
}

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
    function onEscape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !isImeComposing(event)) { setMenu(null); trigger.current?.focus(); }
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', onEscape);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', onEscape); };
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
    <button ref={trigger} className="mentor-button mh-others" type="button" aria-label="没有档案的人物，以及添加人物"
      aria-expanded={!!menu} aria-controls="mentor-person-menu" aria-busy={busy}
      onClick={() => { if (!busy) open(menu ? null : 'list'); }}>
      <span>{current?.name ?? '其他人物'}</span>{items.length > 0 && !current && <span className="num">{items.length}</span>}<ChevronDown size={14} aria-hidden="true"/>
    </button>
    <div id="mentor-person-menu" className="mentor-person-menu" hidden={!menu}>
      <div hidden={menu !== 'list'}>
        {items.length > 0 && <p className="mh-others-note">公开原帖太少，还没蒸馏出档案，只能看原帖</p>}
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


/** 历史盲练：按日期揭晓的真实案例。先独立作答，再看他当时怎么做的。 */
function HistoryPractice({id}: {id: string}) {
  const { value: profile, setValue, error, retry } = useLoad(() => mentorApi.profile(id), id);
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
  const independent = profile.attempts.filter(a => !a.hinted).length;
  return <>
    <Block title="历史盲练" count={profile.cases.length ? profile.cases.length + ' 题' : undefined} label="历史盲练"
      tip={<InfoTip label="历史盲练说明">拿他过去某一天的真实现场出题：你先答，再揭晓他当时实际怎么做的。作答记录存在本机。</InfoTip>}
      extra={profile.cases.length > 0 && <span className="mh-hidden-note">独立作答 <span className="num">{independent}</span> 次 · 写过复盘 <span className="num">{profile.attempts.filter(a => a.revision).length}</span> 次</span>}>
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
        <p className="mh-empty">{profile.name}的资料里还没有能按日期揭晓的历史案例。</p>
        <ForumPractice profile={profile}/>
      </div>}
    </Block>
    {(profile.plans.length > 0 || profile.cases.length > 0) && <ForumPractice profile={profile} savedOnly/>}
    {profile.plans.length > 0 && <Block title="以前存的收盘计划" count={profile.plans.length} label="以前存的收盘计划">
      <div className="mh-pad space-y-3">{profile.plans.map(p => <ArchivePlan key={p.date} id={id} plan={p} update={updatePlan}/>)}</div>
    </Block>}
  </>;
}

function subscribeRuntime(update: () => void) {
  window.addEventListener(AI_RUNTIME_CHANGED, update);
  window.addEventListener('storage', update);
  return () => { window.removeEventListener(AI_RUNTIME_CHANGED, update); window.removeEventListener('storage', update); };
}

/** 没有人格档案的人物：说明为什么只有原帖 */
export function NoPersonaNote({mentor}: {mentor: Mentor}) {
  return <section className="mh-block mh-blank mh-nopersona" aria-label="还没有档案">
    <p className="mh-blank-title">{mentor.name}还没有蒸馏出档案<Tag tone="ghost">只有原帖</Tag></p>
    <p className="mh-empty">这位的公开原帖太少（现有 <span className="num">{mentor.quoteCount}</span> 条发言、<span className="num">{mentor.caseCount}</span> 个可核对的案例），
      还凑不出他的周期观和常用打法，所以没有「今天怎么看」「他的打法」「说过的对不对」「跟他练」这几栏。能看的是下面的原帖；素材补够以后会出现在圆桌上。</p>
  </section>;
}

export function Distillation() {
  const { value, setValue, error, retry } = useLoad(mentorApi.list, 'all');
  const [params, setParams] = useSearchParams();
  const items = value?.mentors ?? [];
  const rawDate = params.get('date') ?? '';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : '';
  const {tab: wantedTab, seg: wantedSeg} = hallLocation(params);
  useSyncExternalStore(subscribeRuntime, mentorRuntimeKey, () => 'none');
  const aiReady = readAiRuntime().status === 'ok';

  // 圆桌：跟着所选交易日；手记写完（revision 变了）重读
  const [board, setBoard] = useState<Board>();
  const [boardError, setBoardError] = useState('');
  const [boardSettled, setBoardSettled] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setBoardError('');
    hallApi.board(date, controller.signal).then(
      data => { if (!controller.signal.aborted) { setBoard(data); setBoardSettled(true); } },
      e => { if (!controller.signal.aborted) { setBoardError(errorText(e)); setBoardSettled(true); } });
    return () => controller.abort();
  }, [date, revision]);

  const selected = params.get('mentor');
  // 地址里没点名：等圆桌回来再定默认看谁（上次选的 → 当天已看盘的第一位 → 退学炒股）
  const fallbackId = selected ? undefined : boardSettled || !items.some(m => m.persona) ? defaultMentorId(items, board, lastMentor()) : undefined;
  const mentor = items.find(m => m.id === (selected ?? fallbackId));
  const deciding = !!value && !selected && !mentor && items.length > 0 && !boardSettled;
  const tab: HallTab = mentor?.persona ? wantedTab : 'sources';
  const seg: SourceSeg = wantedSeg ?? 'quotes';
  const seat = board?.mentors.find(s => s.id === mentor?.id);

  function change(updates: Record<string, string>) {
    setParams(prev => {
      const next = new URLSearchParams(prev);
      // 旧结构的参数不再带着走
      for (const key of ['view', 'frame', 'version', 'theme']) next.delete(key);
      if (!isNewTab(next.get('tab'))) next.delete('tab');
      for (const [k, v] of Object.entries(updates)) { if (v) next.set(k, v); else next.delete(k); }
      if (next.get('tab') === 'today') next.delete('tab');
      if (next.get('tab') !== 'sources') next.delete('seg');
      return next;
    });
  }
  function selectMentor(id: string) {
    rememberMentor(id);
    const target = items.find(m => m.id === id);
    change({mentor: id, tab: target?.persona ? tab : ''});
  }
  function added(item: Mentor) {
    setValue(prev => ({ mentors: [...(prev?.mentors ?? []).filter(m => m.id !== item.id), item] }));
    rememberMentor(item.id);
    change({mentor: item.id, tab: 'sources', seg: 'materials'});
  }
  const written = () => setRevision(n => n + 1);

  // 全部看一遍：一位写完再到下一位；停下只是不再开始下一位，正在写的那位让它写完
  const [round, setRound] = useState<RoundProgress | null>(null);
  const [roundNote, setRoundNote] = useState('');
  const stopRound = useRef<AbortController | null>(null);
  useEffect(() => () => stopRound.current?.abort(), []);
  async function runRound() {
    if (stopRound.current || !board?.mentors.length) return;
    const controller = new AbortController();
    stopRound.current = controller;
    const seats = board.mentors, failed: string[] = [];
    setRoundNote('');
    let done = 0;
    for (const s of seats) {
      if (controller.signal.aborted) break;
      setRound({done, total: seats.length, name: s.name, failed, since: Date.now()});
      try { await writeJournal(s.id, date || undefined, controller.signal); written(); }
      catch (e) { if (!controller.signal.aborted) failed.push(`${s.name}（${errorText(e)}）`); }
      if (!controller.signal.aborted) done++;
    }
    const stopped = controller.signal.aborted;
    stopRound.current = null;
    setRound(null);
    setRoundNote((stopped ? `已停下，看完 ${done}/${seats.length} 位。` : `${seats.length} 位都看过了。`) + (failed.length ? ' 没看成：' + failed.join('；') : ''));
    written();
  }

  const others = items.filter(m => !m.persona);
  const picker = <MentorPicker items={others} current={mentor && !mentor.persona ? mentor : undefined} onSelect={selectMentor} onCreate={added} onImported={added}/>;
  return <div className="mentor-page mh-page">
    {value ? <>
      <MentorBoardView board={board} loading={!boardSettled} error={boardError} currentId={mentor?.id} aiReady={aiReady} round={round} others={picker}
        onSelect={selectMentor} onRound={() => void runRound()} onStop={() => stopRound.current?.abort()}/>
      {roundNote && <p className="mh-round-note" role="status">{roundNote}</p>}
    </> : <PageHeader title="游资"/>}
    {mentor ? <>
      <header className="mh-person">
        <div className="mh-person-id">
          <h1>{mentor.name}</h1>
          {mentor.persona ? <SimulatedTag/> : <Tag tone="ghost">只有原帖</Tag>}
          {seat?.stageName && <span className="mh-person-now"><Tag tone="plain">{seat.stageName}</Tag><AttitudeTag attitude={seat.attitude}/></span>}
        </div>
        {mentor.persona && (tab === 'today' || tab === 'drill') && <MentorResearchTime date={date || board?.date || ''} slot={seat?.slot} following={!date} dateLabel="看盘交易日"
          onDate={day => change({date: day})} onLatest={() => change({date: ''})} onRefresh={written} busy={!!round}/>}
      </header>
      {mentor.persona && <nav className="mh-tabs" aria-label={mentor.name + '的栏目'}>
        {HALL_TABS.map(t => <button key={t.key} type="button" aria-current={tab === t.key ? 'page' : undefined} title={t.hint}
          data-minor={t.key === 'sources' ? '' : undefined} onClick={() => change({mentor: mentor.id, tab: t.key})}>{t.label}</button>)}
      </nav>}
      {mentor.persona && <p className="mh-tab-hint">{HALL_TABS.find(t => t.key === tab)!.hint}</p>}
      {!mentor.persona && <NoPersonaNote mentor={mentor}/>}
      {tab === 'today' && <MentorJournalDesk key={mentor.id} mentor={mentor} date={date} latestDate={board?.date} revision={revision} onWritten={written}
        onDate={day => change({date: day})}/>}
      {tab === 'playbook' && <MentorMethod mentorId={mentor.id}/>}
      {tab === 'deeds' && <MentorDeeds key={mentor.id} mentorId={mentor.id}/>}
      {tab === 'ledger' && <MentorLedger key={mentor.id} mentorId={mentor.id} aiReady={aiReady} revision={revision} onWritten={written}/>}
      {tab === 'drill' && <MentorDrill mentorId={mentor.id} mentorName={mentor.name} date={date} latestDate={board?.date} aiReady={aiReady} revision={revision} onWritten={written}>
        <HistoryPractice key={JSON.stringify([mentor.id, mentor.version])} id={mentor.id}/>
      </MentorDrill>}
      {tab === 'sources' && <MentorSources mentor={mentor} seg={seg} onSeg={next => change({mentor: mentor.id, tab: 'sources', seg: next})}/>}
    </> : value ? (deciding ? <Status error="" retry={retry}/> : selected && items.length > 0
      ? <p role="alert" className="mh-block mh-pad">找不到链接里的人物，从上面的圆桌重新选一位。</p>
      : <p className="mh-block mh-pad">还没有人物。点右上角「其他人物」添加，再导入他的公开材料。</p>) : <Status error={error} retry={retry}/>}
  </div>;
}
