import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';
import { Check, CircleDashed, Minus, TriangleAlert } from 'lucide-react';
import { Link } from 'react-router-dom';
import { AI_RUNTIME_CHANGED, readAiRuntime } from '@/lib/llmStore';
import { mentorRuntimeKey, type Mentor } from '@/lib/distillation';
import { attitudeOf, fitCounts, hallHref, proseBlocks, SCRIPTS } from '@/lib/mentorHall';
import {
  defaultMode, leadSentence, readJournal, resolveWatchCodes, shortModeTitle, splitPoints, writeJournal,
  type JournalDay, type JournalEntry, type JournalList, type JournalPersona, type JournalReading, type ModeFit,
} from '@/lib/mentorJournal';
import { openStock, useStockDrawer } from '@/lib/stockDrawer';
import { beijingToday } from '@/lib/tradingCalendar';
import { useRowNav } from '../../../core/lib/useRowNav';
import { isImeComposing } from '../../../core/lib/hotkeys';
import { DataState } from './ui/DataState';
import { InfoTip } from '../review/blocks/InfoTip';
import { Num } from './ui/Num';
import { StockLink } from './StockLink';
import { mentorTimeStamp } from './MentorResearchTime';
import { AttitudeTag, Block, ElapsedSince, Labeled, Prose, SimulatedTag, type ProseContext } from './mentorParts';
import { ResearchPath } from './ResearchPath';
import { useLiveQuotes } from '../hooks/useLiveQuotes';

const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
function shortDay(date: string) {
  const day = new Date(date + 'T00:00:00Z');
  return Number.isFinite(day.getTime()) ? date.slice(5) + ' ' + weekdays[day.getUTCDay()] : date;
}
const errorMessage = (e: unknown) => e instanceof Error ? e.message : '没生成出来，再试一次。';

/** 这只票当天的收盘价和涨幅；只在行情时间就是手记那天时才给，别的日子不显示 */
export interface WatchQuote { price: number | null; change_pct: number | null }

/** 结论区：阶段色块 + 态度 + 核心一句话 + 三个要点 + 阶段轨 */
function Hero({entry, persona, versions, ctx}: {entry: JournalEntry; persona: JournalPersona; versions: number; ctx: ProseContext}) {
  const r = entry.reading;
  const at = persona.stages.findIndex(s => s.id === r.stageId);
  const stage = at < 0 ? '档案里没有这个阶段' : persona.stages[at]!.name;
  const [coreLead, coreRest] = leadSentence(r.core);
  const {ready, near} = fitCounts(r.modes);
  return <section className="mh-hero" aria-label="结论">
    <div className="mh-hero-top">
      <span className="mh-stage-badge" title="他对这一天周期阶段的定性">{stage}</span>
      {at >= 0 && <span className="num mh-stage-at" title="档案里的周期阶段顺序">阶段 {at + 1}/{persona.stages.length}</span>}
      <AttitudeTag attitude={attitudeOf(r)}/>
      <SimulatedTag/>
      <span className="num mh-hero-when">{entry.date} · {entry.slot}{versions > 1 ? ` · 第 ${versions} 版` : ''}</span>
    </div>
    <p className="mh-core"><Prose text={coreLead} ctx={ctx}/></p>
    {coreRest && <p className="mh-sub"><Prose text={coreRest} ctx={ctx}/></p>}
    <ul className="mh-chips" aria-label="要点">
      <li><span className="num">{r.watch.length}</span> 只在盯</li>
      <li>{ready > 0 && <><span className="num">{ready}</span> 条打法条件齐{near > 0 && ' · '}</>}{near > 0 && <><span className="num">{near}</span> 条打法差一步</>}{!ready && !near && '没有用得上的常用打法'}</li>
      {entry.unverified.length
        ? <li data-tone="warn" role="note"><TriangleAlert size={12} strokeWidth={1.75} aria-hidden="true"/><span className="num">{entry.unverified.length}</span> 个数字没核对上</li>
        : <li><Check size={12} strokeWidth={1.75} aria-hidden="true"/>数字已逐个核对</li>}
    </ul>
    <ol className="mh-track" aria-label="周期阶段">
      {persona.stages.map((s, i) => <li key={s.id} aria-current={i === at ? 'step' : undefined} title={s.name}>
        <span className="num" aria-hidden="true">{i + 1}</span><span className="mh-track-name">{s.name}</span>
      </li>)}
    </ol>
    <div className="mh-kv mh-why"><span className="mh-tag" data-tone="plain">凭什么这么定</span><p><Prose text={r.stageWhy} ctx={ctx}/></p></div>
  </section>;
}

/** 手记正文：第一句做导语，其余一句一行；「一、二、三」拆成带序号的条目。拆不出来就原样一段 */
function Body({text, ctx}: {text: string; ctx: ProseContext}) {
  const blocks = proseBlocks(text);
  if (!blocks.length) return <p className="mh-line">{text}</p>;
  return <div className="mh-prose">{blocks.map((b, i) => b.kind === 'list'
    ? <ol key={i} className="mh-points">{b.items.map((item, n) => <li key={n}><span><Prose text={item} ctx={ctx}/></span></li>)}</ol>
    : <p key={i} className={b.kind === 'lead' ? 'mh-lead' : 'mh-line'}><Prose text={b.text} ctx={ctx}/></p>)}</div>;
}

type WatchRow = JournalReading['watch'][number];
/** 盯的票：一票一块。J / K 换块，Enter 打开个股抽屉；抽屉开着时跟着当前块换 */
function WatchCards({rows, date, codes, quotes, modeTitle, ctx}: {
  rows: WatchRow[]; date: string; codes: Record<string, string>; quotes: Record<string, WatchQuote>; modeTitle: (id: string) => string; ctx: ProseContext;
}) {
  const meta = (w: WatchRow) => ({name: w.stock, date});
  const nav = useRowNav({
    count: rows.length,
    onOpen: i => { const w = rows[i]; const code = w && codes[w.stock]; if (code) openStock(code, meta(w)); },
    onActiveChange: i => { const w = rows[i]; const code = w && codes[w.stock]; if (code) useStockDrawer.getState().follow(code, meta(w)); },
  });
  // 卡片里不把自己的名字再变成标签
  const inner = (w: WatchRow): ProseContext => ({...ctx, stocks: ctx.stocks?.filter(n => n !== w.stock)});
  return <ul className="mh-cards" {...nav.containerProps} aria-label="盯的票，J K 换一只，Enter 打开个股">{rows.map((w, i) => {
    const code = codes[w.stock];
    const quote = code ? quotes[code] : undefined;
    const full = modeTitle(w.modeId);
    return <li key={w.stock + w.modeId} className="mh-card" {...nav.rowProps(i)}>
      <header className="mh-card-head">
        <span className="mh-card-name">{code
          ? <StockLink code={code} name={w.stock} showCode meta={meta(w)}/>
          : <span className="mh-stock-plain">{w.stock}</span>}</span>
        {quote && quote.price != null && <span className="mh-card-quote">
          <Num value={quote.price} digits={2}/>
          {quote.change_pct != null && <Num value={quote.change_pct} digits={2} unit="%" signed colorBy="sign"/>}
        </span>}
        <span className="mh-tag" data-tone="plain" title={full}>{shortModeTitle(full)}</span>
      </header>
      <Labeled label="凭什么"><Prose text={w.why} ctx={inner(w)}/></Labeled>
      <Labeled label="要看到" tone="accent"><Prose text={w.need} ctx={inner(w)}/></Labeled>
      <Labeled label="就划掉" tone="warn"><Prose text={w.drop} ctx={inner(w)}/></Labeled>
    </li>;
  })}</ul>;
}

const FIT_ICON: Record<ModeFit, typeof Check> = {'条件齐': Check, '差一步': CircleDashed, '不适用': Minus};
function Conditions({label, mark, items, empty, ctx}: {label: string; mark: 'have' | 'lack'; items: string[]; empty: string; ctx: ProseContext}) {
  return <div data-kind={mark}>
    <h4>{label}<span className="num"> {items.length}</span></h4>
    {items.length ? <ul>{items.map((item, i) => <li key={i}>
      {mark === 'have' ? <Check size={13} strokeWidth={2} aria-hidden="true"/> : <span className="mh-dot" aria-hidden="true"/>}
      <span><Prose text={item} ctx={ctx}/></span></li>)}</ul> : <p className="mh-empty">{empty}</p>}
  </div>;
}

/** 模式适配：每条常用打法一块，按档案顺序；块里是状态和「已满足 n / 共 m」的分段进度，点一块在下面对照 */
function ModeBand({modes, modeTitle, ctx}: {modes: JournalReading['modes']; modeTitle: (id: string) => string; ctx: ProseContext}) {
  const [picked, setPicked] = useState(() => defaultMode(modes)?.modeId ?? '');
  const id = useId();
  const current = modes.find(m => m.modeId === picked) ?? modes[0];
  if (!current) return <p className="mh-empty mh-pad">这篇没过常用打法。</p>;
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (isImeComposing(e)) return;
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = modes[(modes.indexOf(current!) + step + modes.length) % modes.length]!;
    setPicked(next.modeId);
    e.currentTarget.querySelector<HTMLElement>(`[data-mode="${next.modeId}"]`)?.focus();
  }
  return <>
    <div className="mh-fits" role="tablist" aria-label="常用打法" onKeyDown={onKeyDown}>
      {modes.map(m => {
        const Icon = FIT_ICON[m.fit];
        const on = m === current;
        const total = m.have.length + m.lack.length;
        return <button key={m.modeId} type="button" role="tab" id={id + m.modeId} data-mode={m.modeId} data-fit={m.fit}
          aria-selected={on} aria-controls={id + 'panel'} tabIndex={on ? 0 : -1} title={modeTitle(m.modeId)} onClick={() => setPicked(m.modeId)}>
          <span className="mh-fit-state"><Icon size={13} strokeWidth={2} aria-hidden="true"/>{m.fit}</span>
          <span className="mh-fit-name">{shortModeTitle(modeTitle(m.modeId))}</span>
          {total > 0 && <span className="mh-fit-progress">
            <span className="mh-seg" aria-hidden="true">{Array.from({length: total}, (_, i) => <i key={i} data-on={i < m.have.length ? '' : undefined}/>)}</span>
            <span className="num">已满足 {m.have.length} / 共 {total}</span>
          </span>}
        </button>;
      })}
    </div>
    <div className="mh-fit-detail" role="tabpanel" id={id + 'panel'} aria-labelledby={id + current.modeId}>
      <p className="mh-fit-title">{modeTitle(current.modeId)}</p>
      {current.have.length || current.lack.length
        ? <div className="mh-fit-cols">
          <Conditions label="已满足" mark="have" items={current.have} empty="一条都没满足。" ctx={ctx}/>
          <Conditions label="还差" mark="lack" items={current.lack} empty="不差了。" ctx={ctx}/>
        </div>
        : <p className="mh-empty">没写条件。</p>}
    </div>
  </>;
}

function Reading({entry, persona, versions, codes, quotes}: {
  entry: JournalEntry; persona: JournalPersona; versions: number; codes: Record<string, string>; quotes: Record<string, WatchQuote>;
}) {
  const r = entry.reading;
  const ctx: ProseContext = {flagged: new Set(entry.unverified), codes, stocks: r.watch.map(w => w.stock), date: entry.date};
  const modeTitle = (id: string) => persona.modes.find(m => m.id === id)?.title ?? '档案里没有这条打法';
  // 模式块按档案里的顺序排，每天位置不变；档案外的卡排最后
  const rank = (id: string) => { const i = persona.modes.findIndex(m => m.id === id); return i < 0 ? persona.modes.length : i; };
  const modes = [...r.modes].sort((a, b) => rank(a.modeId) - rank(b.modeId));
  const avoid = splitPoints(r.avoid);
  return <>
    <Hero entry={entry} persona={persona} versions={versions} ctx={ctx}/>

    <div className="mh-split">
      <Block title="他的手记" label="手记正文" className="mh-journal">
        <div className="mh-pad">
          {r.review && <div className="mh-kv mh-review"><span className="mh-tag" data-tone="accent">对昨天的账</span><p><Prose text={r.review} ctx={ctx}/></p></div>}
          <Body text={r.journal} ctx={ctx}/>
        </div>
      </Block>
      <div className="mh-stack">
        <Block title="今天不碰" tone="warn" count={avoid ? avoid.items.length : undefined}>
          {avoid ? <div className="mh-pad">
            {avoid.lead && <p className="mh-line"><Prose text={avoid.lead} ctx={ctx}/></p>}
            <ol className="mh-points" data-tone="warn">{avoid.items.map((item, i) => <li key={i}><span><Prose text={item} ctx={ctx}/></span></li>)}</ol>
          </div> : <p className="mh-pad mh-line"><Prose text={r.avoid} ctx={ctx}/></p>}
        </Block>
        {(!!entry.unverified.length || !!entry.gaps.length) && <Block title="这篇的出入" label="这篇的出入">
          <div className="mh-pad mh-notes">
            {!!entry.unverified.length && <p className="mh-warn" role="note"><TriangleAlert size={14} strokeWidth={1.75} aria-hidden="true"/><span>以下数字没在当日数据里找到：<span className="num">{entry.unverified.join('、')}</span></span></p>}
            {!!entry.gaps.length && <div className="mh-gaps"><p>这篇缺的资料</p><ul>{entry.gaps.map(g => <li key={g}>{g}</li>)}</ul></div>}
          </div>
        </Block>}
      </div>
    </div>

    <Block title="盯的票" count={r.watch.length} tip={<InfoTip label="盯的票说明">观察条件，不是买卖建议。{!!r.watch.length && <span className="mh-keys"><kbd>J</kbd><kbd>K</kbd> 换一只 <kbd>Enter</kbd> 看个股</span>}</InfoTip>}>
      {r.watch.length ? <WatchCards rows={r.watch} date={entry.date} codes={codes} quotes={quotes} modeTitle={modeTitle} ctx={ctx}/>
        : <p className="mh-empty mh-pad">一只都没看上。</p>}
    </Block>

    <Block title="模式适配" count={`${modes.filter(m => m.fit !== '不适用').length}/${modes.length}`}
      tip={<InfoTip label="模式适配说明">把他的每条常用打法拿到今天的盘面上过一遍：条件齐、差一步，还是不适用。</InfoTip>}>
      <ModeBand key={entry.id} modes={modes} modeTitle={modeTitle} ctx={ctx}/>
    </Block>

    <section className="mh-scripts" aria-label="明天的三种剧本">
      <header className="mh-block-head"><h3>明天的三种剧本</h3><InfoTip label="三种剧本说明">他给下一个交易日写的三种走法和各自的应对，下一个交易日在「说过的对不对」里对账。</InfoTip></header>
      <div className="mh-script-row">{SCRIPTS.map(s => <div key={s.key} className="mh-script" data-tone={s.tone}>
        <span className="mh-tag" data-tone={s.tone === 'flat' ? 'plain' : s.tone}>{s.label}</span>
        <p><Prose text={r.plan[s.key]} ctx={ctx}/></p>
      </div>)}</div>
    </section>

    <p className="num mh-foot">盘面截至 {mentorTimeStamp(entry.asOf)} · 生成于 {mentorTimeStamp(entry.generatedAt)}（北京时间）</p>
  </>;
}

/**
 * 生成中的等待说明：已经等了多久、通常要多久、离开这页会怎样。
 * 不画进度条：模型写到哪一步无从得知，只报真实的已用时间。
 */
export function JournalWait({since, brain, now}: {since: number; brain?: string; now?: number}) {
  return <p className="mh-wait" role="status">
    已用 <ElapsedSince since={since} now={now}/>。
    {brain === 'WorkBuddy' ? 'WorkBuddy 写一篇通常要 2–4 分钟' : '写一篇通常要几分钟'}，数字没核对上会重写一稿，时间会更长。
    离开这页也会接着写完，回来就能看到。
  </p>;
}

export interface JournalViewProps {
  mentorName: string;
  archive?: ReactNode;
  mentor?: Pick<Mentor, "id" | "quoteCount" | "caseCount">;
  list: JournalList;
  /** 页面选的交易日；空 = 跟着最新 */
  date: string;
  /** 跟着最新时看哪一天（圆桌上的那天）；不给就是他最近写的那天 */
  latestDate?: string;
  aiReady: boolean;
  busy?: boolean;
  /** 这次生成从什么时候开始（毫秒时间戳）；给了才显示已用时间 */
  busySince?: number;
  /** 当前接入的 AI 名字，如 WorkBuddy；用来说通常要多久 */
  brain?: string;
  error?: string;
  /** 盯的票：股票名 → 代码。查到的才能点开个股抽屉 */
  codes?: Record<string, string>;
  /** 代码 → 当天收盘价和涨幅；没有就不显示 */
  quotes?: Record<string, WatchQuote>;
  onGenerate: () => void;
  onDate: (date: string) => void;
}

const NO_CODES: Record<string, string> = {};
const NO_QUOTES: Record<string, WatchQuote> = {};

/** 「今天怎么看」的展示部分：只按 props 渲染，取数和生成在 MentorJournalDesk 里。没有人格档案时不渲染。 */
export function MentorJournalView({mentorName, mentor, archive, list, date, latestDate, aiReady, busy, busySince, brain, error, codes = NO_CODES, quotes = NO_QUOTES, onGenerate, onDate}: JournalViewProps) {
  if (!list.available) return null;
  const {persona, days} = list;
  const shownDate = date || latestDate || days[0]?.date || '';
  const day: JournalDay | undefined = days.find(d => d.date === shownDate);
  const entry = day?.latest;
  const now = beijingToday();
  const weekend = [0, 6].includes(new Date(now + 'T00:00:00Z').getUTCDay());
  // 不选日子时，生成的是最近一个有盘面的交易日，不一定是眼前这篇的日子
  const action = date ? (entry ? '重新生成' : date === now ? '让他看今天的盘' : '让他看这一天的盘')
    : entry && (entry.date === now || weekend) ? '重新生成' : weekend ? '让他看最近一个交易日' : '让他看今天的盘';
  const timeline = shownDate && !day ? [...days, {date: shownDate, versions: 0}].sort((a, b) => b.date.localeCompare(a.date)) : days;
  return <article className="mh-today" aria-label={mentorName + '今天怎么看'}>
    <header className="mh-today-bar">
      {days.length > 0 && <nav className="mh-rail" aria-label="他看过的交易日">
        <span className="mh-rail-label">看过的日子</span>
        <ol>{timeline.map(d => <li key={d.date}>
          <button type="button" className="num" aria-current={d.date === shownDate ? 'date' : undefined} disabled={!d.versions}
            title={d.versions ? `${d.date} 的手记${d.versions > 1 ? `，共 ${d.versions} 版` : ''}` : `${d.date} 没写手记`} onClick={() => onDate(d.date)}>
            <span>{shortDay(d.date)}</span>
            {d.versions !== 1 && <small>{d.versions ? d.versions + ' 版' : '没写'}</small>}
          </button>
        </li>)}</ol>
        <span className="num mh-rail-total">共 {days.length} 天</span>
      </nav>}
      <div className="mh-actions">
        {!aiReady && <span className="mh-setup"><Link className="link" to="/settings">接入 AI</Link> 后才能让他看盘。</span>}
        <button type="button" className={'mentor-button' + (entry ? '' : ' is-primary')} disabled={busy || !aiReady} onClick={onGenerate}>{action}</button>
      </div>
    </header>

    {busy && <section className="mh-block mh-pad mh-pending" aria-label="正在生成">
      <p>{mentorName}正在看{date ? <> <span className="num">{date}</span> </> : '最近一个交易日'}的盘：读当日盘面，逐条过常用打法，写完再核对数字。</p>
      {busySince !== undefined && <JournalWait since={busySince} brain={brain}/>}
      <DataState loading skeleton="text" rows={4} source="AI"/>
    </section>}
    {!busy && error && <section className="mh-block mh-pad"><DataState error={error} errorTitle="这次没看成" onRetry={aiReady ? onGenerate : undefined}/></section>}
    {entry ? <div className={'mh-reading' + (busy ? ' data-stale' : '')}><Reading entry={entry} persona={persona} versions={day!.versions} codes={codes} quotes={quotes}/></div>
      : !busy && <>
        {archive && <div className="mx-blank"><span>{shownDate ? <><span className="num">{shownDate}</span> {mentorName}还没看盘。</> : <>{mentorName}还没看过盘。</>}</span></div>}
        {archive}
        <div className="mh-block mh-blank">
        {!archive && <p className="mh-blank-title">{shownDate ? <><span className="num">{shownDate}</span> {mentorName}还没看盘。</> : <>{mentorName}还没看过盘。</>}<SimulatedTag/></p>}
        <div className="mt-3">
          <ResearchPath label="游资模拟视角的依据" steps={[
            { scene: "query", title: "公开资料", detail: mentor
              ? <Link className="link" to={hallHref({mentor: mentor.id, tab: 'sources', date})}>{mentor.quoteCount || mentor.caseCount ? <>{mentor.quoteCount} 条原话 · {mentor.caseCount} 个案例 ↗</> : '查看原帖与资料 ↗'}</Link>
              : "原帖与历史案例" },
            { scene: "board", title: "分析框架", detail: mentor
              ? <Link className="link" to={hallHref({mentor: mentor.id, tab: 'playbook', date})}>{persona.stages.length} 个阶段 · {persona.modes.length} 种打法 ↗</Link>
              : "周期与常用打法" },
            { scene: "compare", title: "模拟看盘", detail: "对照盘面，核对数字" },
          ]}/>
        </div>
        <p className="mt-3 text-caption text-3">{!aiReady
          ? <>先去<Link className="link" to="/settings">接入 AI</Link>，接好后回来让他看盘。</>
          : 'AI 根据公开资料模拟分析，观点不代表本人。'}</p>
      </div>
      </>}
  </article>;
}

function subscribeRuntime(update: () => void) {
  window.addEventListener(AI_RUNTIME_CHANGED, update);
  window.addEventListener('storage', update);
  return () => {
    window.removeEventListener(AI_RUNTIME_CHANGED, update);
    window.removeEventListener('storage', update);
  };
}

/** 「今天怎么看」：跟随页面选的交易日。revision 变了就重新读一遍（圆桌「全部看一遍」写完之后）。 */
export function MentorJournalDesk({mentor, date, latestDate, onDate, revision = 0, onWritten, archive}: {
  archive?: ReactNode;
  mentor: Mentor; date: string; latestDate?: string; onDate: (date: string) => void; revision?: number; onWritten?: () => void;
}) {
  const [list, setList] = useState<JournalList>();
  const [loadError, setLoadError] = useState('');
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [busySince, setBusySince] = useState<number>();
  const [error, setError] = useState('');
  const writing = useRef<AbortController | null>(null);
  useSyncExternalStore(subscribeRuntime, mentorRuntimeKey, () => 'none');
  const runtime = readAiRuntime();
  const aiReady = runtime.status === 'ok';
  const brain = runtime.config?.source.provider === 'cli-codebuddy' ? 'WorkBuddy' : undefined;

  useEffect(() => {
    const controller = new AbortController();
    setLoadError(''); setError('');
    readJournal(mentor.id, controller.signal).then(
      data => { if (!controller.signal.aborted) setList(data); },
      e => { if (!controller.signal.aborted) setLoadError(errorMessage(e)); });
    return () => controller.abort();
  }, [mentor.id, revision, retry]);
  useEffect(() => () => writing.current?.abort(), [mentor.id]);
  useEffect(() => { setError(''); }, [date]);

  async function generate() {
    if (writing.current) return;
    const controller = new AbortController();
    writing.current = controller;
    setBusy(true); setBusySince(Date.now()); setError('');
    try {
      const {entry, versions} = await writeJournal(mentor.id, date || undefined, controller.signal);
      if (controller.signal.aborted) return;
      setList(old => old?.available ? {...old, days: [{date: entry.date, versions, latest: entry}, ...old.days.filter(d => d.date !== entry.date)]
        .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 20)} : old);
      onWritten?.();
    } catch (e) {
      if (!controller.signal.aborted) setError(errorMessage(e));
    } finally {
      if (writing.current === controller) { writing.current = null; setBusy(false); }
    }
  }

  const days = list?.available ? list.days : [];
  const shownDate = date || latestDate || days[0]?.date || '';
  const shown = days.find(d => d.date === shownDate)?.latest;
  // 手记里只有股票名：对成代码后才能点开个股抽屉。查不到就保持纯文字
  const [codes, setCodes] = useState<Record<string, string>>({});
  const names = shown?.reading.watch.map(w => w.stock).join('\n') ?? '';
  useEffect(() => {
    if (!names) return;
    const controller = new AbortController();
    resolveWatchCodes(names.split('\n'), controller.signal).then(
      found => { if (!controller.signal.aborted) setCodes(old => ({...old, ...found})); }, () => {});
    return () => controller.abort();
  }, [names]);
  // 现价和涨幅：只取盯的这几只；行情时间不是手记那天的不显示（历史手记旁边放今天的价会误导）
  const watchCodes = useMemo(() => names ? names.split('\n').flatMap(n => codes[n] ? [codes[n]!] : []) : [], [names, codes]);
  const live = useLiveQuotes(watchCodes, watchCodes.length > 0);
  const quotes = useMemo(() => {
    const day = shown?.date.replaceAll('-', '');
    const out: Record<string, WatchQuote> = {};
    if (day) for (const [code, q] of Object.entries(live.quotes)) {
      if (q.price != null && (q.quote_time ?? '').replace(/\D/g, '').startsWith(day)) out[code] = {price: q.price, change_pct: q.change_pct};
    }
    return out;
  }, [live.quotes, shown?.date]);

  if (list && !list.available) return null;
  return list ? <MentorJournalView archive={archive} mentorName={mentor.name} mentor={mentor} list={list} date={date} latestDate={latestDate} aiReady={aiReady} busy={busy} busySince={busySince} brain={brain} error={error}
    codes={codes} quotes={quotes} onGenerate={() => void generate()} onDate={onDate}/>
    : <DataState loading={!loadError} error={loadError} errorTitle="手记没读到" onRetry={() => setRetry(n => n + 1)} skeleton="text" rows={4} className="mh-block mh-pad"/>;
}
