import { MarketWindowPanel, PlaybookPanel } from './MentorPlaybook';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, BookmarkPlus, Check, ChevronDown, FileText, MessageCircle, ScanLine, Search } from 'lucide-react';
import { mentorApi, mentorRuntimeKey, type InsightEvidence, type MentorAnswer, type MentorInsight, type MethodReading } from '@/lib/distillation';
import { ApiError } from '@/lib/backend';
import { ArchiveLink } from '@/components/MentorArchive';
import { AI_RUNTIME_CHANGED, readAiRuntime } from '@/lib/llmStore';
import type { ViewWatch } from '@/lib/mentorViewpoint';
import { MentorResearchBar, MentorResearchTime } from './MentorResearchTime';

const kindLabel = { market: '盘面', behavior: '方法与统计', quote: '人物材料', case: '历史案例' };
function evidenceLabel(item: InsightEvidence) {
  if (item.id.includes('/playbook/')) return '人物方法';
  if (item.origin === 'secondary') return '整理资料';
  if (item.origin === 'unconfirmed') return '说话人待核对';
  if (item.origin === 'firsthand' && item.kind === 'quote') return '本人发言';
  return kindLabel[item.kind];
}
const statusLabel = {ready: '数据可核对', partial: '部分数据待补', unavailable: '资料待补'};
const ruleLabel = {matched: '条件满足', not_matched: '条件未满足', unknown: '资料不足'};
function message(error: unknown) {
  if (error instanceof ApiError && (error.status >= 500 || ['network', 'bad_response'].includes(error.code))) {
    return '研判服务暂时无法读取，请稍后重试。';
  }
  return error instanceof Error ? error.message : '读取失败，请重试。';
}
const staleBasis = (error: unknown) => error instanceof ApiError && error.code === 'stale_mentor_basis';
const metricLabels: Record<string, string> = {
  money_effect_median: '赚钱效应中位数', deep_loss_count: '昨日强势股跌超 5% 家数', promotion_1to2: '首板晋级率',
  limit_up_count: '涨停家数', market_limit_down: '全市场跌停家数', highest_board: '最高连板高度',
  broken_rate: '炸板率', theme_concentration: '头部题材集中度',
};
const directionLabel = {up: '上升', down: '下降', flat: '持平'};
function shanghaiTime(value: string) {
  const instant = new Date(value);
  if (!Number.isFinite(instant.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(instant);
}

function SourceDetail({item}: {item: InsightEvidence}) {
  return <div className="mentor-source-detail">
    <strong>{item.title}</strong>
    <p>{item.text}</p>
    <small>{item.date} · {item.source}</small>
    {item.url && /^https?:\/\//i.test(item.url) && <a href={item.url} rel="noreferrer" target="_blank">查看资料出处 <ArrowUpRight size={13}/></a>}
    <ArchiveLink path={item.archivePath}/>
  </div>;
}

function Sources({ids, evidence}: {ids: string[]; evidence: InsightEvidence[]}) {
  const [active, setActive] = useState('');
  const items = [...new Set(ids)].map(id => evidence.find(item => item.id === id)).filter((item): item is InsightEvidence => !!item);
  const selected = items.find(e => e.id === active);
  if (!items.length) return null;
  return <div className="mentor-citations">
    <div className="mentor-source-links">{items.map(item => <button key={item.id} type="button"
      className="mentor-source-link" data-kind={item.kind} aria-expanded={active === item.id}
      onClick={() => setActive(active === item.id ? '' : item.id)}>
      <FileText size={12}/><span>{evidenceLabel(item)} · {item.title}</span><ChevronDown size={12}/>
    </button>)}</div>
    {selected && <SourceDetail item={selected}/>}
  </div>;
}

const closeSections = [
  ['judgment','收盘判断'], ['focus','重点观察'], ['reversal','改判条件'],
] as const;

function CloseVerdict({verdict,evidence}: {verdict:NonNullable<MentorInsight['closeVerdict']>;evidence:InsightEvidence[]}) {
  return <div className="mentor-close-reading">{closeSections.map(([key,label])=>{
    const claim=verdict[key];
    return <section key={key} aria-label={label}>
      <h3>{label}</h3><div><p>{claim.text}</p>
        {!!claim.evidenceIds.length && <details className="mentor-voice-sources"><summary>查看{label}依据</summary>
          <Sources ids={claim.evidenceIds} evidence={evidence}/></details>}
      </div>
    </section>;
  })}</div>;
}

export function AnswerText({reply, evidence, showReferences = true, close = false}: {reply: MentorAnswer; evidence: InsightEvidence[]; showReferences?: boolean; close?: boolean}) {
  const [active, setActive] = useState('');
  const paragraphs = reply.text.trim().split(/\r?\n\s*/).filter(Boolean)
    .map(line => line.split(/(\[资料:[a-f\d]{32}(?: p\.(?:\d+|-))?\])/ig));
  const cited = [...new Set(paragraphs.flatMap(parts => parts.filter((_, index) => index % 2 === 1)))];
  const selectedId = active.slice(4, 36);
  const selected = evidence.find(e => e.citationId === selectedId || e.id === selectedId);
  const structured = close && paragraphs.length===closeSections.length;
  return <div className={structured ? 'mentor-answer mentor-close-reading' : 'mentor-answer'}>
    {paragraphs.map((parts, line) => {
      const body=<p key={line}>{parts.map((part, i) => {
        if (i % 2 === 0) return part;
        if (!showReferences) return null;
        const n = cited.indexOf(part) + 1;
        return <button key={i} className="mentor-inline-cite" type="button" aria-expanded={active === part}
          aria-label={'核对引用 ' + n} onClick={() => setActive(active === part ? '' : part)}>[{n}]</button>;
      })}</p>;
      return structured ? <section key={line} aria-label={closeSections[line]![1]}><h3>{closeSections[line]![1]}</h3>{body}</section> : body;
    })}
    {showReferences && active && <div className="mentor-citation-original">{selected ? <SourceDetail item={selected}/> : <code>{active}</code>}</div>}
  </div>;
}

function Synthesis({data, refreshStale}: {data: MentorInsight; refreshStale?: () => boolean}) {
  const {status} = readAiRuntime();
  const hasMarket = data.evidence.some(source => source.kind === 'market' && source.date === data.date);
  const hasPerson = data.evidence.some(source => source.kind !== 'market');
  const hasRule = !data.playbook || !!data.playbookApplications?.some(a=>a.evidenceIds.some(id=>data.evidence.some(e=>e.id===id && e.kind==='market' && e.date===data.date)));
  const local = hasRule && hasMarket ? data.reasoning : undefined;
  const verdict = hasRule && hasMarket ? data.closeVerdict : undefined;
  const selectedRule=data.playbook?.rules.find(r=>data.reasoning?.evidenceIds.includes(data.mentorId+'/playbook/'+r.id));
  const secondary=selectedRule?.reading?.basis==='secondary';
  const editorial = data.closeVoice === 'editorial';
  const eligible = status === 'ok' && hasMarket && hasPerson && hasRule && (!secondary || editorial);
  const cached = data.synthesis?.mode === 'ai' ? data.synthesis : mentorApi.cachedSynthesis(data.mentorId, data.date, data.basis);
  const [reply, setReply] = useState(cached);
  const [archive, setArchive] = useState<MentorAnswer>();
  const [showArchive, setShowArchive] = useState(false);
  const [busy, setBusy] = useState(eligible && !cached);
  const [error, setError] = useState('');
  const [issue,setIssue] = useState<MentorAnswer['issue']>();
  const [attempt, setAttempt] = useState(0);
  const [showReferences, setShowReferences] = useState(false);
  useEffect(() => {
    if (cached?.mode === 'ai' || !eligible) return;
    let current = true;
    setBusy(true); setError(''); setIssue(undefined);
    // The in-flight request is shared across views. Only the active view displays its result.
    Promise.resolve().then(() => mentorApi.synthesize(data.mentorId, data.date, data.basis)).then(result => {
      if (!current) return;
      if (result.mode === 'ai') {
        setReply(result);
        setShowArchive(false);
      } else {
        setArchive(result.archivedSynthesis);
        setIssue(result.issue);
        setError(result.note ?? '本次研判未能核验完整，可重新生成。');
      }
    }, err => {
      if (!current) return;
      if (staleBasis(err) && refreshStale?.()) return;
      setIssue('model_unavailable'); setError(message(err));
    }).finally(() => {if (current) setBusy(false);});
    return () => {current = false;};
  }, [attempt, cached, eligible, data.mentorId, data.date, data.basis, refreshStale]);
  const currentAnswer = cached ?? reply;
  const viewingArchive = !currentAnswer && showArchive && archive?.mode === 'ai';
  const answer = currentAnswer ?? (viewingArchive ? archive : undefined);
  const retry = () => {setBusy(true); setError(''); setAttempt(n => n + 1);};
  const evidence = [...(answer?.evidence ?? []), ...data.evidence];
  const ids = [...new Set(answer?.evidenceIds ?? [])];
  const personSources = evidence.filter(item => ids.includes(item.id) && item.kind !== 'market');
  const ruleBasis = editorial ? '依据公开方法归纳' : secondary ? '二手整理' : selectedRule ? {tested:'经历史案例核对',candidate:'候选方法',contested:'历史案例有分歧'}[selectedRule.status] : '';
  const basisLabel = ruleBasis || (personSources.length && personSources.every(item => item.origin === 'secondary') ? '二手整理' : '');
  const generationLabel = answer?.mode==='ai' ? 'AI 收盘推演' : (local || verdict) ? '按人物方法复盘' : '收盘资料';
  const retryButton = <button type="button" className="mentor-button" disabled={busy} onClick={retry}>重试 AI 研判</button>;
  const failureLabel = issue==='insufficient_evidence' ? 'AI 推演尚缺依据' : issue==='model_unavailable' ? 'AI 生成未完成' : 'AI 稿未采用';
  return <section className="mentor-verdict">
    <header className="mentor-voice-byline">
      <h2>{data.mentorName}视角</h2>
      <span>{generationLabel}{basisLabel && ' · '+basisLabel}</span>
      <time dateTime={data.date}>{data.date} 收盘</time>
    </header>
    <div className="mentor-synthesis">
      {answer?.mode!=='ai' && (verdict ? <CloseVerdict verdict={verdict} evidence={data.evidence}/> : local && <><strong>{local.title}</strong><p>{local.text}</p>
        <details className="mentor-voice-sources"><summary>核对人物方法和当日行情</summary><Sources ids={local.evidenceIds} evidence={data.evidence}/></details></>)}
      {answer?.mode === 'ai' ? <>{viewingArchive && <p className="mentor-note">已核验存档 · 使用相同的收盘数据和人物资料</p>}
        <AnswerText reply={answer} evidence={evidence} showReferences={showReferences} close/>
        {ids.length > 0 && <details className="mentor-voice-sources" onToggle={e => setShowReferences(e.currentTarget.open)}>
          <summary>核对这段判断的依据（{ids.length}）</summary><Sources ids={ids} evidence={evidence}/></details>}
        {answer.note && <p className="mentor-note">{answer.note}</p>}
        {viewingArchive && <>{error && <p role="status" className="mentor-note">{error}</p>}
          <button type="button" className="mentor-button" disabled={busy} onClick={retry}>{busy ? '当前模型正在生成…' : '重试当前模型'}</button></>}</>
        : busy ? <p role="status" className="mentor-generation-status">AI 正在根据当天行情核对收盘研判…</p>
        : error && verdict ? <div className="mentor-generation-status">
          <details><summary>{failureLabel} · 查看原因</summary><p>{error}</p></details>
          {archive?.mode === 'ai' && <button type="button" className="mentor-button" onClick={() => setShowArchive(true)}>查看同一盘面的已核验存档</button>}
          {issue!=='insufficient_evidence' && retryButton}</div>
        : error ? <><p role="alert" className="mentor-error">{error}</p><div className="mentor-toolbar">
            {archive?.mode === 'ai' && <button type="button" className="mentor-button" onClick={() => setShowArchive(true)}>查看同一盘面的已核验存档</button>}
            {retryButton}
          </div></>
        : secondary && !editorial ? null
        : !hasMarket || !hasPerson ? <p className="mentor-note">{!hasMarket ? '该日尚缺可核对的盘面数据。' : '缺少该日期前可引用的游资资料，可在「素材管理」补充。'}</p>
        : !hasRule ? <p className="mentor-note">截至本日，现有盘面数据还不能回答这位人物方法里的观察问题。</p>
        : <div className="mentor-generation-status"><Link to="/settings">{status==='none'?'接入 AI 生成收盘口述':'检查 AI 配置'}</Link></div>}
    </div>
  </section>;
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

function ObservationRow({watch}: {watch:ViewWatch}) {
  const checked = watch.events?.at(-1);
  const outcome = checked?.status === '条件满足' ? 'confirmed' : checked?.status === '条件失效' ? 'cancelled' : 'pending';
  const query = new URLSearchParams({mentor:watch.mentorId,view:'desk',date:watch.date,frame:watch.frameId,version:watch.viewId});
  return <details className="mentor-disclosure mentor-observation-row">
    <summary className="mentor-observation-heading">
      <span>{watch.theme} · {watch.role}</span>
      <span className="mentor-observation-status" data-outcome={outcome}>{outcome === 'confirmed' ? '条件已确认' : outcome === 'cancelled' ? '条件已撤销' : '待核对'}</span>
    </summary>
    <small>原观察 {shanghaiTime(watch.asOf)}{checked && ' · 核验于 '+shanghaiTime(checked.asOf)}</small>
    <p>{checked?.reason || '截至本次复盘，还没有后续截面的核验记录。'}</p>
    <p>确认条件　{watch.trigger}</p><p>撤销条件　{watch.cancel}</p>
    <Link className="mentor-source-link" to={'/distillation?'+query}>回看当时观点 <ArrowUpRight size={13}/></Link>
  </details>;
}

function IntradayObservations({data}: {data:MentorInsight}) {
  const [rows,setRows] = useState<ViewWatch[]>();
  const [error,setError] = useState('');
  const [retry,setRetry] = useState(0);
  const {mentorId,date,asOf} = data;
  useEffect(() => {
    if (!asOf) return;
    const request = new AbortController();
    setError('');
    mentorApi.reviewObservations(mentorId,date,asOf,request.signal).then(result => {
      if (!request.signal.aborted) setRows(result);
    },err => {
      if (request.signal.aborted) return;
      const unsupported=err instanceof ApiError && (err.status === 404 || (err.status === 400 && err.message === '未找到历史案例'));
      setError(unsupported
        ? '当前服务尚不支持盘中观察核对，请更新工作台服务。' : message(err));
    });
    return () => request.abort();
  },[mentorId,date,asOf,retry]);
  return <section className="mentor-card mentor-observation-review">
    <h3>盘中观察核对</h3>
    {error ? <p className="mentor-note" role="status">{error} <button className="mentor-button" onClick={()=>setRetry(n=>n+1)}>重试</button></p>
      : !asOf ? <p className="mentor-note">复盘数据时间待核实。</p>
      : !rows ? <p className="mentor-note" role="status">正在读取已保存的盘中观察…</p>
      : rows.length ? rows.map(w=><ObservationRow key={w.id} watch={w}/>)
      : <p className="mentor-note">{data.mentorName}在该交易日没有已保存的盘中观察。</p>}
  </section>;
}

export function InsightReport({data, refreshStale,revision=0}: {data: MentorInsight; refreshStale?: () => boolean; revision?:number}) {
  return <div className="mentor-report">
    <Synthesis data={data} refreshStale={refreshStale}/>
    {data.playbook && !!data.playbookApplications?.length && <details className="mentor-card mentor-disclosure"><summary>逐条核对判断条件</summary>
      {data.playbookApplications.map(a=><div key={a.ruleId}><strong>{data.playbook?.rules.find(r=>r.id===a.ruleId)?.title}</strong><p>{a.text}</p><Sources ids={a.evidenceIds} evidence={data.evidence}/></div>)}</details>}
    <PlaybookPanel compact book={data.playbook}/><MarketWindowPanel data={data.marketWindow}/>
    <IntradayObservations key={JSON.stringify([data.mentorId,data.date,data.asOf,revision])} data={data}/>
    <section className="mentor-card">
      <div className="mentor-heading-line"><ScanLine size={17}/><span>收盘事实</span>
        <span className="mentor-status" data-status={data.status}>{statusLabel[data.status]}</span>
      </div>
      <h2>{data.headline}</h2><p>{data.summary}</p>
      <small>复盘日 {data.date}{data.asOf && ' · 截至 ' + shanghaiTime(data.asOf) + '（北京时间）'}</small>
    </section>
    <EvidenceIndex data={data}/>
  </div>;
}

function EvidenceIndex({data}: {data: MentorInsight}) {
  const groups = [
    {label: '当日盘面', items: data.evidence.filter(item => item.kind === 'market' && item.date === data.date)},
    {label: '历史盘面对照', items: data.evidence.filter(item => item.kind === 'market' && item.date !== data.date)},
    {label: '人物材料与历史成交', items: data.evidence.filter(item => item.kind !== 'market')},
  ];
  return <section className="mentor-card mentor-index"><h3><FileText size={17}/>核对引用资料</h3>
    {groups.filter(group => group.items.length).map(group => <details className="mentor-disclosure" key={group.label}>
      <summary>{group.label}（{group.items.length}）</summary>
      {group.items.map(item => <SourceDetail key={item.id} item={item}/>)}
    </details>)}
    {!data.evidence.length && <p className="mentor-note">该时点暂无记录。</p>}
    {data.gaps.length > 0 && <details className="mentor-disclosure"><summary>数据缺口（{data.gaps.length}）</summary>
      <ul>{data.gaps.map((gap, i) => <li key={i}>{gap}</li>)}</ul></details>}
  </section>;
}

function Conditions({data, refreshStale}: {data: MentorInsight; refreshStale?: (userAction?: boolean) => boolean}) {
  const [stored, setStored] = useState<string[]>(data.savedMetrics ?? []);
  useEffect(() => setStored(data.savedMetrics ?? []), [data.savedMetrics]);
  const [saving, setSaving] = useState('');
  const [error, setError] = useState('');
  async function save(metric: string) {
    if (saving || stored.includes(metric)) return;
    setSaving(metric); setError('');
    try { await mentorApi.condition(data.mentorId, data.date, data.basis, metric); setStored(prev => [...prev, metric]); }
    catch(e) { if (!(staleBasis(e) && refreshStale?.(true))) setError(message(e)); } finally { setSaving(''); }
  }
  return <section className="mentor-card"><div className="mentor-card-header">
    <h3><BookmarkPlus size={17}/>次日验证</h3>
    <Link to={'/shortline/verify?date=' + encodeURIComponent(data.date)}>查看验证 <ArrowUpRight size={13}/></Link>
  </div>
    {data.conditions.map(row => <div className="mentor-condition" key={row.metric}><div>
      <strong>{metricLabels[row.metric] ?? '观察指标'} · {directionLabel[row.direction]}</strong><p>{row.reason}</p></div>
      <button className="mentor-button" disabled={!!saving || stored.includes(row.metric)} onClick={() => void save(row.metric)}>
        {stored.includes(row.metric) && <Check size={13}/>}
        {stored.includes(row.metric) ? '已加入' : saving === row.metric ? '保存中…' : '加入验证'}</button>
    </div>)}
    {!data.conditions.length && <p className="mentor-note">当前证据尚不足以提出可核对的次日条件。</p>}
    {error && <p role="alert" className="mentor-error">{error}</p>}
  </section>;
}

interface Turn {question: string; reply: MentorAnswer}
function FollowUp({data, question, setQuestion, refreshStale}: {
  data: MentorInsight; question: string; setQuestion: (value: string) => void; refreshStale: (userAction?: boolean) => boolean;
}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function ask(e: FormEvent) {
    e.preventDefault();
    const text = question.trim();
    if (!text || pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(true); setError('');
    try {
      const reply = await mentorApi.ask(data.mentorId, data.date, data.basis, text, turns.map(t => t.question), request.signal);
      if (request.signal.aborted) return;
      setTurns(prev => [...prev, {question: text, reply}]); setQuestion('');
    } catch(err) {
      if (!request.signal.aborted && !(staleBasis(err) && refreshStale(true))) setError(message(err));
    } finally {
      pending.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }
  return <section className="mentor-card"><h3><MessageCircle size={17}/>追问这次研判</h3>
    <div aria-live="polite">{turns.map(({question: q, reply}, i) => <article className="mentor-reply" key={i}>
      <strong>{q}</strong><small>{reply.mode === 'ai' ? 'AI 证据解读' : '本地证据检索'}</small>
      <AnswerText reply={reply} evidence={[...(reply.evidence ?? []), ...data.evidence]}/><Sources ids={reply.evidenceIds} evidence={[...(reply.evidence ?? []), ...data.evidence]}/>
      {reply.note && <p className="mentor-note">{reply.note}</p>}
    </article>)}</div>
    <form className="mentor-ask" onSubmit={e => void ask(e)}>
      <label htmlFor="mentor-question">关于 {data.date} 的问题</label>
      <textarea id="mentor-question" placeholder="比如：有哪些历史反例？它们与这次盘面哪里不同？"
        maxLength={1200} rows={2} value={question} disabled={busy} onChange={e => setQuestion(e.target.value)}/>
      <button className="mentor-button is-primary" disabled={!question.trim() || busy}>{busy ? '正在核对…' : '发送追问'}</button>
    </form>{error && <p className="mentor-error" role="alert">{error}</p>}
  </section>;
}

interface ReviewProps {id: string; name: string; date: string; onDate: (date: string) => void; toolbarNav?:ReactNode}

export function MentorInsightDesk(props: ReviewProps) {
  const {id, date} = props;
  const runtimeKey = useSyncExternalStore(subscribeRuntime, mentorRuntimeKey, () => 'none');
  return <MentorReview key={JSON.stringify([id, date, runtimeKey])} {...props}/>;
}

function subscribeRuntime(listener: () => void) {
  window.addEventListener(AI_RUNTIME_CHANGED, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(AI_RUNTIME_CHANGED, listener);
    window.removeEventListener('storage', listener);
  };
}

export function DailyChecks({data, refreshStale, loading}: {data: MentorInsight; refreshStale?: (userAction?: boolean) => boolean; loading?: boolean}) {
  const reference = data.referenceChecks ?? [];
  return <aside className="mentor-my-verdict mentor-desk" inert={loading || undefined}>
    <h2>本日核对</h2>
    <p className="mentor-note">{data.mentorName} · {data.date}</p>
    <MethodReadings rules={data.methodRules} evidence={data.evidence}/>
    {reference.length > 0 && <section className="mentor-card"><h3>个股观察条件</h3>
      <p className="mentor-note">以下条件需要逐只股票核对。</p>
      {reference.map(rule => <details className="mentor-disclosure" key={rule.title}><summary>{rule.title} · 待核对</summary><p>{rule.observation}</p></details>)}
    </section>}
    <Conditions data={data} refreshStale={refreshStale}/>
    <Link className="mentor-button" to={'/distillation?' + new URLSearchParams({mentor:data.mentorId, date:data.date, view:'study',tab:'方法研习'})}>查看方法与历史</Link>
  </aside>;
}

function MentorReview({id, date, onDate, toolbarNav}: ReviewProps) {
  const [data, setData] = useState(() => mentorApi.cachedInsight(id, date));
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(!data);
  const [draft, setDraft] = useState({date: '', text: ''});
  const [notice, setNotice] = useState('');
  const refreshedStale = useRef(false);
  const refreshStale = useCallback((userAction = false) => {
    if (!userAction && refreshedStale.current) return false;
    refreshedStale.current = true;
    setNotice('研判依据已更新，请核对最新资料后再提交。');
    setData(undefined);
    setLoading(true);
    setReload(n => n + 1);
    return true;
  }, []);
  useEffect(() => {
    let current = true;
    setError(''); setLoading(true);
    Promise.resolve().then(() => mentorApi.insight(id, date, reload > 0)).then(value => {if (current) setData(value);}, err => {
      if (current) {setData(undefined); setError(message(err));}
    })
      .finally(() => {if (current) setLoading(false);});
    return () => { current = false; };
  }, [id, date, reload]);
  return <div className="mentor-desk">
    <MentorResearchBar toolbarNav={toolbarNav}>
      <MentorResearchTime date={date || data?.date || ''} dateLabel="复盘日期" slot="收盘" following={!date} asOf={data?.asOf}
        onDate={onDate} onLatest={()=>onDate('')} busy={loading} onRefresh={() => {
          refreshedStale.current = false; setNotice(''); setLoading(true); setReload(n => n + 1);
        }}/>
    </MentorResearchBar>
    <div className="mentor-compare-grid"><div className="mentor-desk">
    {notice && <p role="status" className="mentor-note">{notice}</p>}
    {error && <p role="alert" className="mentor-error">{error}</p>}
    {!data && loading && <p role="status" className="mentor-loading"><Search size={18}/>正在核对复盘数据与人物资料…</p>}
    {data && !error && <div className="mentor-desk" key={data.date + data.basis} inert={loading || undefined}>
      <InsightReport data={data} refreshStale={refreshStale} revision={reload}/>
      <FollowUp data={data} refreshStale={refreshStale} question={draft.date === data.date ? draft.text : ''}
        setQuestion={text => setDraft({date: data.date, text})}/>
    </div>}
  </div>
    {data && !error ? <DailyChecks key={data.date + data.basis} data={data} refreshStale={refreshStale} loading={loading}/> :
      <aside className="mentor-my-verdict"><h2>本日核对</h2>
        <p className="mentor-note">{error ? '所选日期的研判暂时无法读取。' : '正在读取所选人物和复盘日。'}</p>
        <Link className="mentor-button" to={'/distillation?' + new URLSearchParams({mentor:id, view:'study',tab:'方法研习', ...(date ? {date} : {})})}>查看方法与历史</Link>
      </aside>}
  </div></div>;
}
