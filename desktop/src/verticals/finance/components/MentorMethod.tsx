import { MentorMatrix } from './MentorMatrix';
import { useRead } from '@/lib/query/useRead';
import { queryKeys } from '@/lib/query/keys';
// 「他的打法」：人格档案的可读版。周期观 → 常用打法 → 原则与禁区 → 交割单里的实际做法 → 打法演变 → 说话方式 → 档案缺口。
import { useId, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { hallApi, type Persona, type PersonaMode, type PersonaSources, type PersonaStage, type PersonaView } from '@/lib/mentorHall';
import { shortModeTitle } from '@/lib/mentorJournal';
import { InfoTip } from '../review/blocks/InfoTip';
import { DataState } from './ui/DataState';
import { Block, Labeled, Prose, Refs, SimulatedTag, Tag } from './mentorParts';

type Links = NonNullable<PersonaSources>['links'] | null;

/** 周期观：一条阶段轨，点一段看这个阶段的信号、做法、仓位，以及这个阶段用得上的常用打法 */
function Cycle({persona, links, stageId, onStage, onMode}: {persona: Persona; links: Links; stageId: string; onStage: (id: string) => void; onMode: (id: string) => void}) {
  const id = useId();
  const stages = persona.cycle.stages;
  const stage: PersonaStage = stages.find(s => s.id === stageId) ?? stages[0]!;
  const fits = persona.modes.filter(m => m.stages.includes(stage.id));
  return <Block title="他怎么看周期" count={stages.length + ' 个阶段'} tip={<InfoTip label="周期观说明">阶段是按他零散的盘面定性归纳出来的，名称是转述。「今天怎么看」里的周期定性就落在这条轨上。</InfoTip>}>
    <p className="mh-pad mh-line mh-note-text"><Prose text={persona.cycle.note}/></p>
    <div className="mh-stage-tabs" role="tablist" aria-label="周期阶段">
      {stages.map((s, i) => <button key={s.id} type="button" role="tab" id={id + s.id} aria-selected={s.id === stage.id} aria-controls={id + 'panel'}
        tabIndex={s.id === stage.id ? 0 : -1} onClick={() => onStage(s.id)}>
        <span className="num" aria-hidden="true">{i + 1}</span><span>{s.name}</span>
      </button>)}
    </div>
    <div className="mh-stage-panel" role="tabpanel" id={id + 'panel'} aria-labelledby={id + stage.id}>
      <div className="mh-stage-signs">
        <h4>看到这些，就是这个阶段</h4>
        <ul>{stage.signs.map((sign, i) => <li key={i}><span className="mh-dot" aria-hidden="true"/><span><Prose text={sign}/></span></li>)}</ul>
      </div>
      <div className="mh-stage-do">
        <Labeled label="做法"><Prose text={stage.stance}/></Labeled>
        <Labeled label="仓位" tone="accent"><Prose text={stage.position}/></Labeled>
        <div className="mh-kv"><span className="mh-tag" data-tone="plain">用得上</span><p className="mh-chip-line">
          {fits.length ? fits.map(m => <button key={m.id} type="button" className="mh-chip-button" onClick={() => onMode(m.id)} title={m.title}>{shortModeTitle(m.title)}</button>)
            : <span className="mh-empty">这个阶段没有适用的常用打法</span>}
        </p></div>
        <Refs refs={stage.refs} links={links}/>
      </div>
    </div>
  </Block>;
}

const MODE_ROWS: {key: 'setup' | 'pick' | 'entry' | 'exit' | 'size' | 'invalid'; label: string; tone?: 'accent' | 'warn'}[] = [
  {key: 'setup', label: '背景'}, {key: 'pick', label: '选股'}, {key: 'entry', label: '买点', tone: 'accent'},
  {key: 'exit', label: '卖点', tone: 'accent'}, {key: 'size', label: '仓位'}, {key: 'invalid', label: '失效', tone: 'warn'},
];

function ModeCard({mode, persona, links, onStage}: {mode: PersonaMode; persona: Persona; links: Links; onStage: (id: string) => void}) {
  const stageName = (id: string) => persona.cycle.stages.find(s => s.id === id)?.name ?? id;
  return <div className="mh-mode" id={'mode-' + mode.id}>
    <header className="mh-mode-head">
      <h4>{mode.title}</h4>
      <p className="mh-chip-line"><span className="mh-mode-when">适用阶段</span>
        {mode.stages.map(s => <button key={s} type="button" className="mh-chip-button" onClick={() => onStage(s)}>{stageName(s)}</button>)}</p>
    </header>
    <div className="mh-mode-body">
      <div className="mh-mode-rules">
        {MODE_ROWS.map(row => <Labeled key={row.key} label={row.label} tone={row.tone ?? 'plain'}><Prose text={mode[row.key]}/></Labeled>)}
        <Refs refs={mode.refs} links={links}/>
      </div>
      <div className="mh-mode-side">
        {!!mode.mistakes.length && <div className="mh-mistakes">
          <h5><TriangleAlert size={13} strokeWidth={1.75} aria-hidden="true"/>犯过的错<span className="num"> {mode.mistakes.length}</span></h5>
          <ul>{mode.mistakes.map((m, i) => <li key={i}><Prose text={m}/></li>)}</ul>
        </div>}
        {!!mode.cases.length && <div className="mh-cases">
          <h5>真实案例<span className="num"> {mode.cases.length}</span></h5>
          <ol>{[...mode.cases].sort((a, b) => a.date.localeCompare(b.date)).map((c, i) => <li key={i}>
            <p className="mh-case-head"><time className="num" dateTime={c.date}>{c.date}</time><strong>{c.stock}</strong></p>
            <p className="mh-case-what"><Prose text={c.what}/></p>
            <p className="mh-case-out"><span className="mh-tag" data-tone="plain">结果</span><span><Prose text={c.outcome}/></span></p>
            <Refs refs={c.refs} links={links}/>
          </li>)}</ol>
        </div>}
      </div>
    </div>
  </div>;
}

/** 常用打法（档案里叫 modes，旧称模式卡）：一排名字，点一条看全文。和「今天怎么看」里的模式适配是同一组、同一个顺序 */
function Modes({persona, links, modeId, onMode, onStage}: {persona: Persona; links: Links; modeId: string; onMode: (id: string) => void; onStage: (id: string) => void}) {
  const id = useId();
  const mode = persona.modes.find(m => m.id === modeId) ?? persona.modes[0]!;
  return <Block title="常用打法" count={persona.modes.length + ' 条'} tip={<InfoTip label="常用打法说明">每条是他反复用的一种做法：什么背景下用、选什么、怎么进怎么出、什么时候不算数。「今天怎么看」逐条拿去和当天盘面对。</InfoTip>}>
    <div className="mh-mode-tabs" role="tablist" aria-label="常用打法">
      {persona.modes.map((m, i) => <button key={m.id} type="button" role="tab" id={id + m.id} aria-selected={m.id === mode.id} aria-controls={id + 'panel'}
        tabIndex={m.id === mode.id ? 0 : -1} title={m.title} onClick={() => onMode(m.id)}>
        <span className="num" aria-hidden="true">{i + 1}</span>
        <span className="mh-mode-tab-name">{shortModeTitle(m.title)}</span>
        <span className="mh-mode-tab-meta num">{m.cases.length} 例{m.mistakes.length ? ` · ${m.mistakes.length} 错` : ''}</span>
      </button>)}
    </div>
    <div role="tabpanel" id={id + 'panel'} aria-labelledby={id + mode.id}><ModeCard mode={mode} persona={persona} links={links} onStage={onStage}/></div>
  </Block>;
}

function Lines({title, tone, items, links, tip}: {title: string; tone?: 'warn'; items: Persona['principles']; links: Links; tip: string}) {
  return <Block title={title} count={items.length} tone={tone} tip={<InfoTip label={title + '说明'}>{tip}</InfoTip>}>
    <ol className="mh-lines" data-tone={tone}>{items.map((line, i) => <li key={i}>
      <span className="num mh-line-no" aria-hidden="true">{String(i + 1).padStart(2, '0')}</span>
      <div><p><Prose text={line.text}/></p><Refs refs={line.refs} links={links}/></div>
    </li>)}</ol>
  </Block>;
}

interface FocusProps {
  onTrain?: (mode:string)=>void;
  initialStage?: string;
  initialMode?: string;
  onOpen?: (stage: string, mode: string) => void;
}

export function MentorMethodView({view, initialStage, initialMode, onOpen, onTrain}: {view: Extract<PersonaView, {available: true}>} & FocusProps) {
  const {persona, sources} = view;
  const links = sources?.links ?? null;
  const [pick, setPick] = useState<{ stage: string; mode: string }>();
  const stageId = pick?.stage ?? persona.cycle.stages.find(s => s.id === initialStage)?.id ?? persona.cycle.stages[0]?.id ?? '';
  const modeId = pick?.mode ?? persona.modes.find(m => m.id === initialMode && m.stages.includes(stageId))?.id
    ?? persona.modes.find(m => m.stages.includes(stageId))?.id ?? '';
  function choose(stage: string, mode: string) { setPick({ stage, mode }); }
  function changeStage(stage: string) {
    choose(stage, persona.modes.find(m => m.id === modeId && m.stages.includes(stage))?.id
      ?? persona.modes.find(m => m.stages.includes(stage))?.id ?? '');
  }
  function changeMode(mode: string) {
    const ids = persona.modes.find(m => m.id === mode)?.stages ?? [];
    choose(ids.includes(stageId) ? stageId : ids[0] ?? '', mode);
  }
  function reveal(id: "mh-modes" | "mh-cycle") {
    requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({block:"nearest"}));
  }
  const matrix = <MentorMatrix persona={persona} links={links} stageId={stageId} modeId={modeId}
    onPick={choose} onOpen={onOpen}/>;
  if (onOpen) return matrix;
  const behavior = persona.behavior ?? [];
  const conflicts = behavior.filter(b => b.conflict).length;

  return <article className="mh-method" aria-label={persona.name + '的打法'}>
    {onTrain&&modeId&&<div className="flex flex-wrap items-center gap-3 rounded-lg border border-line p-2">
      <button type="button" className="mentor-button is-primary" onClick={()=>onTrain(modeId)}>按「{shortModeTitle(persona.modes.find(m=>m.id===modeId)!.title)}」盲练 ↗</button>
      <span className="text-caption text-3">先写依据与失效条件，再核对次日市场事实</span>
    </div>}
    {matrix}
    <details className="mx-profile"><summary>人物画像与资料范围</summary>
    <section className="mh-hero mh-portrait" aria-label="人物画像">
      <div className="mh-hero-top">
        <span className="mh-stage-badge">{persona.name}</span>
        <SimulatedTag/>
        <span className="num mh-hero-when">依据 {persona.basis.quotes} 条公开发言 · {persona.basis.from} 至 {persona.basis.to}</span>
      </div>
      <p className="mh-sub mh-portrait-text"><Prose text={persona.portrait}/></p>
      <ul className="mh-chips" aria-label="档案里有什么">
        <li><span className="num">{persona.cycle.stages.length}</span> 个周期阶段</li>
        <li><span className="num">{persona.modes.length}</span> 条常用打法</li>
        <li><span className="num">{persona.principles.length}</span> 条原则 · <span className="num">{persona.taboos.length}</span> 条禁区</li>
        {conflicts > 0 && <li data-tone="warn"><TriangleAlert size={12} strokeWidth={1.75} aria-hidden="true"/><span className="num">{conflicts}</span> 处说的和做的不一样</li>}
        <li>{sources ? <>出处可点开原帖</> : <>出处 <span className="num">{view.refCount}</span> 条（本机没有原帖索引，不能点开）</>}</li>
      </ul>
    </section>
    </details>

    <div id="mh-cycle"><Cycle persona={persona} links={links} stageId={stageId} onStage={changeStage} onMode={id => {changeMode(id); reveal("mh-modes");}}/></div>
    <div id="mh-modes"><Modes persona={persona} links={links} modeId={modeId} onMode={changeMode} onStage={id => {changeStage(id); reveal("mh-cycle");}}/></div>

    <div className="mh-split mh-split-even">
      <Lines title="原则" items={persona.principles} links={links} tip="他反复说、也反复照做的话。"/>
      <Lines title="禁区" tone="warn" items={persona.taboos} links={links} tip="他明确说不做的事。「今天怎么看」里的「今天不碰」从这里来。"/>
    </div>

    {!!behavior.length && <Block title="交割单里的实际做法" count={behavior.length}
      tip={<InfoTip label="实际做法说明">由程序从他公开的交割单统计出来。和自述对不上的地方单独标出，看盘时按交割单算。</InfoTip>}
      extra={conflicts > 0 && <Tag tone="warn"><TriangleAlert size={11} strokeWidth={2} aria-hidden="true"/>{conflicts} 处说的和做的不一样</Tag>}>
      <ul className="mh-behavior">{behavior.map((b, i) => <li key={i} data-conflict={b.conflict ? '' : undefined}>
        <header><h4>{b.topic}</h4>{b.conflict && <Tag tone="warn"><TriangleAlert size={11} strokeWidth={2} aria-hidden="true"/>说的和做的不一样</Tag>}</header>
        <p><Prose text={b.observed}/></p>
        {b.conflict && <p className="mh-conflict"><Prose text={b.conflict}/></p>}
        <p className="mh-sample num">样本：{b.sample}</p>
      </li>)}</ul>
    </Block>}

    {!!persona.evolution.length && <Block title="打法是怎么变过来的" count={persona.evolution.length + ' 段'}>
      <ol className="mh-timeline">{persona.evolution.map((e, i) => <li key={i}>
        <p className="num mh-period">{e.period}</p>
        <div><p><Prose text={e.change}/></p><Refs refs={e.refs} links={links}/></div>
      </li>)}</ol>
    </Block>}

    <div className={persona.voice ? "mh-split mh-split-even" : undefined}>
      {persona.voice && <Block title="他怎么说话" count={persona.voice.traits.length} tip={<InfoTip label="说话方式说明">手记的口气照这几条写。</InfoTip>}>
        <ul className="mh-plain-list">{persona.voice.traits.map((t, i) => <li key={i}><span className="mh-dot" aria-hidden="true"/><span><Prose text={t}/></span></li>)}</ul>
      </Block>}
      <Block title="这份档案不知道的事" count={persona.gaps.length} tip={<InfoTip label="档案缺口说明">原帖没讲、或者资料不够的地方。碰到这些，手记不该说得很肯定。</InfoTip>}>
        {persona.gaps.length ? <ul className="mh-plain-list mh-gap-list">{persona.gaps.map((g, i) => <li key={i}><span className="mh-dot" aria-hidden="true"/><span><Prose text={g}/></span></li>)}</ul>
          : <p className="mh-empty mh-pad">没有记录缺口。</p>}
      </Block>
    </div>
  </article>;
}

export function MentorMethod({mentorId, ...focus}: {mentorId: string} & FocusProps) {
  // 查询层（kb，只在内存）：换个人物再换回来直接出
  const { data: view, error, retry } = useRead<PersonaView>(queryKeys.kb.any('mentor-persona', mentorId), signal => hallApi.persona(mentorId, signal), { staleTime: 10 * 60_000, fallbackError: '档案没读到' });
  if (!view) return <DataState loading={!error} error={error} errorTitle="档案没读到" onRetry={retry} skeleton="text" rows={6} className="mh-block mh-pad"/>;
  if (!view.available) return <DataState status="empty" emptyText="这位还没有蒸馏出档案。" className="mh-block mh-pad"/>;
  return <MentorMethodView key={mentorId} view={view} {...focus}/>;
}
