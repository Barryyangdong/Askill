import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Bookmark, Clock3, FileText } from 'lucide-react';
import { Link } from 'react-router-dom';
import { ArchiveLink } from '@/components/MentorArchive';
import { AI_RUNTIME_CHANGED, readAiRuntime } from '@/lib/llmStore';
import { mentorRuntimeKey, type Mentor } from '@/lib/distillation';
import { readViewpoint, writeViewWatch, type Direction, type MarketGroup, type PersonView, type ViewpointResponse, type ViewEvidence, type ViewSelector } from '@/lib/mentorViewpoint';
import { MentorViewFollowUp } from './MentorViewFollowUp';
import { MarketWindowPanel, PlaybookPanel } from './MentorPlaybook';
import { MentorResearchBar, MentorResearchTime, mentorTimeStamp as stamp } from './MentorResearchTime';
import './mentorViewpoint.css';

const deskTabs = [
  {key:'overview', label:'出击方向'},
  {key:'compare', label:'同盘对照'},
  {key:'watch', label:'我的观察'},
] as const;
type DeskTab = typeof deskTabs[number]['key'];
const errorMessage = (e: unknown) => e instanceof Error ? e.message : '读取失败，请重试。';
function subscribeRuntime(update: () => void) {
  window.addEventListener(AI_RUNTIME_CHANGED, update);
  window.addEventListener('storage', update);
  return () => {
    window.removeEventListener(AI_RUNTIME_CHANGED, update);
    window.removeEventListener('storage', update);
  };
}

type ReadState = {key: string; data?: ViewpointResponse; error?: string; busy: boolean; generating?: boolean};
function useView(id: string, date: string, frameId: string, viewId: string, revision: number, runtime: string) {
  const key = JSON.stringify([id, date, frameId, viewId, runtime]);
  const [state, set] = useState<ReadState>({key, busy: true});
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const {signal} = controller;
    let interval: ReturnType<typeof setTimeout>;
    async function load() {
      set(old => ({key, data: old.key === key ? old.data : undefined, busy: true}));
      let data: ViewpointResponse | undefined;
      try {
        data = await readViewpoint(id, {date: date || undefined, frameId: frameId || undefined, viewId: viewId || undefined}, signal);
        if (signal.aborted) return;
        if (frameId && data.frame?.id !== frameId && data.view) throw new Error('返回的观点与所选截面不一致，请重新选择。');
        if (data.frame && data.view && !viewId && readAiRuntime().status === 'ok') {
          const expected = data.frame.id;
          // The quick read can hold a result from a different configured model.
          set({key, data: data.view.mode === 'ai' ? {...data,view:null} : data, busy: false, generating: true});
          data = await readViewpoint(id, {date: data.date, frameId: expected}, signal, true);
          if (data.frame?.id !== expected) throw new Error('生成结果所用截面已变化，请刷新。');
        }
        if (!signal.aborted) set({key, data, busy: false});
      } catch (error) {
        if (!signal.aborted) set(old => ({key, data: old.key === key ? old.data : undefined, error: errorMessage(error), busy: false}));
      } finally {
        if (!signal.aborted && !date && !frameId && !viewId) interval = setTimeout(load, 60_000);
      }
    }
    void load();
    return () => {controller.abort(); clearTimeout(interval);};
  }, [id, date, frameId, viewId, revision, runtime, key]);
  return state.key === key ? state : {key, busy: true} as ReadState;
}

function EvidenceRows({items}: {items: ViewEvidence[]}) {
  return <div className="mv-evidence">{items.map(item => <article key={item.id}>
    <strong>{item.title}</strong> <small>{item.kind}</small>
    <p>{item.text}</p><small>{item.source}</small>
    {item.url && /^https?:\/\//i.test(item.url) && <a href={item.url} target="_blank" rel="noreferrer">查看来源 ↗</a>}
    <ArchiveLink path={item.archivePath}/>
  </article>)}</div>;
}
function DirectionCard({direction: d, view, saved, busy, onPin}: {
  direction: Direction; view: PersonView; saved: boolean; busy: boolean; onPin: () => void;
}) {
  const evidence = view.evidence.filter(item => d.evidenceIds.includes(item.id));
  return <article className="mv-direction" data-rank={d.rank}>
    <div className="mv-direction-head">
      <span className="mv-rank">{d.rank}</span>
      <h3>{d.theme}{d.role && <> · {d.role}</>}</h3>
    </div>
    <p>{d.play}</p>
    {d.samples.length > 0 && <p className="mv-samples">观察样本　{d.samples.join('、')}</p>}
    <dl className="mv-criteria"><div><dt>确认</dt><dd>{d.trigger}</dd></div><div><dt>撤销</dt><dd>{d.cancel}</dd></div></dl>
    {evidence.length > 0 && <details className="mv-cites"><summary>方向依据 · {evidence.length}</summary><EvidenceRows items={evidence}/></details>}
    <button className="mentor-button mv-pin" disabled={busy} onClick={onPin}><Bookmark size={14}/>{saved ? '已加入 · 查看观察' : '加入我的观察'}</button>
  </article>;
}
function viewAttribution(v: PersonView) {
  if (v.readout) {
    const basis = {tested:'经案例核对的人物打法',candidate:'本人资料提炼 · 待验证',secondary:'依据二手资料推演',contested:'历史做法存在分歧',none:'暂无可用的人物依据'}[v.readout.level];
    return v.mode==='ai' && v.readout.level!=='none' ? 'AI 推演 · '+basis : basis;
  }
  if (v.playbook?.rules.length) return v.mode==='ai'?'AI 依据人物打法推演':'按人物打法核对';
  if (v.mode !== 'ai') return '规则观察';
  const used = v.evidence.filter(item => v.evidenceIds.includes(item.id) && item.kind !== '盘面事实');
  return used.length && used.every(item => item.kind === '二手整理')
    ? 'AI 依据他人整理的方法推演' : 'AI 依据历史资料推演';
}
function Brief({v}: {v: PersonView}) {
  const d = v.readout && v.readout.level!=='tested' ? undefined : v.directions[0];
  const sources = v.evidence.filter(item => v.evidenceIds.includes(item.id) || d?.evidenceIds.includes(item.id));
  return <article className="mv-box mv-brief">
    <span className="mv-eyebrow">{viewAttribution(v)} · {stamp(v.asOf)}</span>
    <h3>{v.mentorName}</h3><strong>{v.headline}</strong><p>{v.summary}</p>
    {d && <><p className="mv-rank">{d.rank}　{d.theme} · {d.role}</p><p>{d.play}</p>
      <dl className="mv-criteria"><div><dt>确认</dt><dd>{d.trigger}</dd></div><div><dt>撤销</dt><dd>{d.cancel}</dd></div></dl></>}
    {sources.length > 0 && <details className="mv-cites"><summary>核对这段判断的依据 · {sources.length}</summary><EvidenceRows items={sources}/></details>}
  </article>;
}
const marketGroups: Record<MarketGroup | 'archive', string> = {
  index:'指数与量能', breadth:'涨跌分布', emotion:'情绪与接力', themes:'题材结构',
  flows:'行业与资金', leaders:'核心个股', intraday:'盘中演变', events:'异动与披露', archive:'留档行情',
};
function DayFacts({data}: {data: ViewpointResponse}) {
  const frame = data.frame;
  if (!frame?.facts.length) return null;
  const groups = (Object.keys(marketGroups) as (keyof typeof marketGroups)[]).map(key=>({
    key, label:marketGroups[key], rows:frame.facts.filter(f=>(f.group ?? 'archive')===key),
  })).filter(g=>g.rows.length);
  const title = frame.marketScope==='full-day' ? '全日盘面' : frame.marketScope==='as-of' ? '截至所选时点的盘面' : '历史快照数据';
  return <details className="mv-box mv-day">
    <summary><strong>{title} · {groups.length} 类</strong><span>{groups.map(g=>g.label).join(' · ')}</span></summary>
    <div className="mv-day-groups">{groups.map(({key,label,rows})=><section key={key}>
      <h3>{label}</h3><dl>{rows.map((f,i)=><div key={f.id ?? i}><dt>{f.label}</dt><dd>{f.value}<small>{f.source}</small></dd></div>)}</dl>
    </section>)}</div>
  </details>;
}
function ViewSummary({v}: {v: PersonView}) {
  const showSetup = v.mode === 'rules' && readAiRuntime().status !== 'ok';
  const cited = v.evidence.filter(item=>v.evidenceIds.includes(item.id));
  const market = cited.filter(item=>item.kind==='盘面事实');
  const methods = cited.filter(item=>item.kind!=='盘面事实');
  const hasPerspective = v.readout?.level !== 'none';
  return <section className="mv-hero">
    <div className="mv-hero-header">
      <div className="mv-byline"><span>{v.mentorName}{hasPerspective ? '视角' : ''}</span> · {viewAttribution(v)}</div>
      {v.stance && hasPerspective && <span className="mv-stance">{v.stance}</span>}
    </div>
    <h2>{v.headline}</h2><p className="mv-hero-summary">{v.summary}</p>
    <div className="mv-hero-footer">
      {!!cited.length && <details className="mv-hero-evidence">
        <summary><FileText size={14} aria-hidden="true"/>查看观点依据</summary>
        <div className="mv-hero-sources">
          {!!methods.length && <><h3>人物方法出处</h3><EvidenceRows items={methods}/></>}
          {!!market.length && <><h3>本次判断引用的盘面</h3><EvidenceRows items={market}/></>}
        </div>
      </details>}
      {v.notice && <p className="mv-basis-note">{v.notice}</p>}
      {showSetup && hasPerspective && <Link to="/settings" className="mv-basis-note underline">接入 AI</Link>}
    </div>
  </section>;
}
type UrlUpdate = (params: Record<string,string>) => void;
export function MentorViewpointDesk({mentor, mentors, date, frameId, viewId, theme, onSelect, onFrame, toolbarNav}: {
  mentor: Mentor; mentors: Mentor[]; date: string; frameId: string; viewId: string; theme: string; onSelect: UrlUpdate;
  onFrame: (selector: {mentor: string; date: string; frame: string}) => void;
  toolbarNav?: ReactNode;
}) {
  const [tab, setTab] = useState<DeskTab>('overview');
  const [watchScope, setWatchScope] = useState<'person' | 'all'>('person');
  const [revision, setRevision] = useState(0);
  const [preferred, choose] = useState('');
  const [pending, setPending] = useState(false);
  const writing = useRef(false);
  const [message, setMessage] = useState('');
  const runtime = useSyncExternalStore(subscribeRuntime, mentorRuntimeKey, () => 'none');
  const primary = useView(mentor.id, date, frameId, viewId, revision, runtime);
  const data = primary.data;
  const view = data?.view;
  const frame = data?.frame;
  const watches = data?.watches.filter(watch => watchScope === 'all' || watch.mentorId === mentor.id) ?? [];
  const shownDirections = view?.directions.filter(d => !theme || d.theme === theme) ?? [];
  const alternatives = mentors.filter(m => m.id !== mentor.id);
  const compare = alternatives.find(m => m.id === preferred) ?? alternatives.find(m => m.id === (mentor.id === 'tuixue' ? 'tgb-464623' : 'tuixue')) ?? alternatives[0];
  const other = useView(tab === 'compare' && frame && compare ? compare.id : '', data?.date ?? '', frame?.id ?? '', '', revision, runtime);
  const compareView = frame && other.data?.view?.frameId === frame.id ? other.data.view : undefined;
  useEffect(() => {
    onFrame({mentor: mentor.id, date: data?.date ?? '', frame: frame?.id ?? ''});
  }, [mentor.id, data?.date, frame?.id, onFrame]);
  useEffect(() => {setMessage('');}, [mentor.id, date, frameId, viewId, tab]);
  function selectFrame(selector: ViewSelector) {
    onSelect({view:'desk', date: selector.date ?? '', frame: selector.frameId ?? '', version:selector.viewId ?? ''});
  }
  function openVersion(id: string, date: string, frameId: string, version: string) {
    onSelect({mentor:id,view:'desk',date,frame:frameId,version});setTab('overview');
  }
  async function mutate(action: Parameters<typeof writeViewWatch>[2]) {
    if (writing.current || !frame || !data) return;
    writing.current = true; setPending(true); setMessage('');
    try {
      await writeViewWatch(mentor.id,{date:data.date, frameId:frame.id},action);
      setMessage(action.action === 'pin' ? '已保存当时的观点和核验条件。' : '已移出我的观察。');
      setRevision(n => n+1);
    } catch (error) { setMessage(errorMessage(error)); }
    finally {writing.current = false; setPending(false);}
  }
  const gaps = [...new Set([...(data?.gaps ?? []), ...(frame?.gaps ?? [])])];
  return <div className="mv-desk">
    <MentorResearchBar toolbarNav={toolbarNav}>
      <MentorResearchTime date={date || data?.date || ''} slot={frame?.slot} following={!date && !frameId && !viewId}
        onDate={day => selectFrame({date: day})} onLatest={() => selectFrame({})} onRefresh={() => setRevision(n => n+1)}
        busy={primary.busy || primary.generating} asOf={frame?.asOf} frames={data?.frames} selectedFrame={frame?.id}
        onFrame={id => selectFrame({date:data?.date, frameId:id})}/>
    </MentorResearchBar>
    {primary.error && <p role="alert" className="mentor-error">{primary.error} <button className="mentor-button" onClick={()=>setRevision(n=>n+1)}>重试</button></p>}
    {primary.busy && <p role="status" className="mentor-note">正在读取交易日行情和人物方法…</p>}
    {primary.generating && <p role="status" className="mentor-note">正在结合当天盘面和人物方法生成研判…</p>}
    {message && <p role="status" className="mv-message">{message}</p>}
    {data && !frame && <section className="mv-box"><h3>暂无可用行情截面</h3><p>可选择其他交易日查看已保存的行情，或进入收盘复盘。</p>
      <button className="mentor-button" onClick={()=>onSelect({view:'insight',frame:'',version:''})}>查看收盘复盘</button></section>}
    {tab === 'overview' && data && <>{view && <ViewSummary v={view}/>}<DayFacts data={data}/></>}
    {tab==='overview' && frame?.kind==='close' && !frame.marketScope && (frameId || viewId) &&
      <div className="mv-tools"><button className="mentor-button" onClick={()=>selectFrame({date:data?.date})}>查看该交易日最新盘面</button></div>}
    {tab === 'overview' && view && <><PlaybookPanel compact book={view.playbook}/><MarketWindowPanel data={view.marketWindow}/></>}
    {(frame || !!data?.watches.length || tab !== 'overview') && <nav className="mv-local-head" aria-label="观点内容">
      {deskTabs.map(({key,label}) => <button key={key} type="button" className="mv-local-tab"
        aria-pressed={tab === key} disabled={key === 'compare' && !frame} onClick={() => setTab(key)}>{label}</button>)}
    </nav>}
    {tab === 'overview' && data && <>
      {view && <>
        {theme && <div className="mv-tools"><span>来自题材复盘 · {theme}</span><button className="mentor-button" onClick={()=>onSelect({theme:''})}>查看全部方向</button></div>}
        {!!shownDirections.length && view.readout && view.readout.level!=='tested' && <h3 className="mv-section-title">可跟踪的行情样本</h3>}
        <div className="mv-directions">{shownDirections.map(d => {
          const saved = data.watches.some(w=>w.viewId === view.id && w.directionId === d.id);
          return <DirectionCard key={d.id} direction={d} view={view} saved={saved} busy={pending} onPin={()=>saved ? setTab('watch') : void mutate({action:'pin',viewId:view.id,directionId:d.id})}/>;
        })}</div>{!shownDirections.length && <p className="mentor-note">{theme ? '本截面的人物观点未将该题材列入方向。' : '尚无满足条件的方向，等待新的盘面证据。'}</p>}
        <section className="mv-box"><h3><Clock3 size={16}/> 观点变化</h3><p>{view.change || '当前截面是首份记录。'}</p>
          {!!data.history.length && <details className="mv-cites"><summary>历次观点 · {data.history.length}</summary>{data.history.map(h => <button className="mv-history" key={h.id} onClick={()=>openVersion(mentor.id,data.date,h.frameId,h.id)} disabled={h.id===view.id}>{stamp(h.asOf)} · {h.headline}</button>)}</details>}
        </section>
        <MentorViewFollowUp key={view.id} view={view} date={data.date}/>
      </>}
    </>}
    {tab === 'compare' && frame && <><div className="mv-tools"><label>对照人物 <select aria-label="对照人物" value={compare?.id ?? ''} onChange={e=>choose(e.target.value)}>
        {alternatives.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
      <small>共用 {data?.date} · {frame.slot} 行情</small></div>
      {data && <DayFacts data={data}/>}
      <div className="mv-compare">{view && <Brief v={view}/>}
        {compareView ? <Brief v={compareView}/> : <section className="mv-box" role="status">{!compare ? '还没有其他人物可对照。' : other.error || (other.busy ? '正在读取同一截面的对照观点…' : '该人物在此截面暂无可比较的观点。')}</section>}</div>
      {other.generating && <p role="status" className="mentor-note">正在生成对照人物的 AI 观点…</p>}
      {other.error && compareView && <p role="alert" className="mentor-error">{other.error}</p>}</>}
    {tab === 'watch' && data && <>
      <div className="mv-tools"><label>观察范围 <select value={watchScope} onChange={e => setWatchScope(e.target.value === 'all' ? 'all' : 'person')}>
        <option value="person">当前人物 · {mentor.name}</option><option value="all">全部人物</option>
      </select></label></div>
      <div className="mv-watches">{watches.length ? watches.map(w => <article className="mv-box" key={w.id}>
      <span className="mv-eyebrow">{w.mentorName} · 建立于 {stamp(w.asOf)}</span><h3>{w.theme} · {w.role}</h3><p>{w.play}</p>
      <dl className="mv-criteria"><div><dt>原确认条件</dt><dd>{w.trigger}</dd></div><div><dt>原撤销条件</dt><dd>{w.cancel}</dd></div></dl>
      <p className="mv-result"><strong>{w.status}</strong>　{w.reason}</p>
      {!!w.events?.length && <details className="mv-cites"><summary>历次核验 · {w.events.length}</summary>{w.events.map(event => <p key={event.frameId}>{stamp(event.asOf)} · {event.status}　{event.reason}</p>)}</details>}
      <div className="mv-tools">
        <button className="mentor-button" onClick={()=>openVersion(w.mentorId,w.date,w.frameId,w.viewId)}>回看当时观点</button>
        <button className="mentor-button" disabled={pending || !frame} onClick={()=>void mutate({action:'remove',watchId:w.id})}>移出观察</button>
      </div></article>) : <section className="mv-box"><h3>{watchScope === 'person' ? mentor.name + '在此截面暂无已保存的观察' : '此截面暂无已保存的观察'}</h3><p>从出击方向选择「加入我的观察」，下一截面可核对原条件。</p></section>}</div>
    </>}
    {!!gaps.length && <details className="mv-box" open={!frame}><summary>待补充的数据 · {gaps.length}</summary><ul className="mv-gaps">{gaps.map(g=><li key={g}>{g}</li>)}</ul></details>}
  </div>;
}
