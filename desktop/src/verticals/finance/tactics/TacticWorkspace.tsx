/** 独立战法库。左侧的浏览选择与模式里已引用的版本分别保存，只有明确加入才会改变草稿。 */
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight, Check, ChevronDown, ChevronUp, Copy, GripVertical, Library, LockKeyhole,
  Pencil, Play, Plus, Search, UserRound, X,
} from "lucide-react";
import { Notice } from "@/components/ui/Notice";
import { MoveButtons } from "@/components/ui/SortTh";
import {
  fmtPct, rangeLabel, tacticsApi, TACTIC_FOOTNOTE, toneOf,
  type ModeView, type RunOwner, type RunSummary, type StrategyRef, type TacticsView,
} from "@/lib/tactics";
import type { DeckAction } from "./DeckActions";
import { detailCells } from "./Detail";
import { TacticMark, TacticRules, UsageList } from "./ModeCombination";
import { MODE_MAX_STRATEGIES, refKey } from "./modeModel";
import { ReturnChart } from "./ReturnChart";
import type { ReturnPoint } from "./returnPath";
import { ruleSummaries, splitRuleText } from "./RuleFlow";
import { sameVersion } from "./runDesk";
import { useResearch } from "./studio";
import { cardsFor, defaultSearch, type DeckSearch } from "./TacticDeck";
import { TacticComparison } from "./TacticComparison";
import { TacticHistory, comparisonRows } from "./TacticHistory";
import { ReadingBasis, TacticReading } from "./TacticReading";
import { tacticVerdict } from "./runVerdict";
import { VerdictBlock } from "./VerdictBlock";
import { TrashList } from "./Trash";
import "./tacticWorkspace.css";

/** 把 from 拖到 to 那一行的位置：往下拖落在它后面，往上拖落在它前面 */
export function dragOrder(ids: readonly string[], from: string, to: string): string[] | null {
  const i = ids.indexOf(from), j = ids.indexOf(to);
  if (i < 0 || j < 0 || i === j) return null;
  const next = ids.filter((x) => x !== from);
  next.splice(j, 0, from);
  return next;
}

type Card = ReturnType<typeof cardsFor>[number];
type Props = {
  view: TacticsView;
  refs: StrategyRef[];
  search: DeckSearch;
  onSearch: (search: DeckSearch) => void;
  selected: StrategyRef | null;
  onSelect: (ref: StrategyRef) => void;
  open: (action: DeckAction) => void;
  origin?: string;
  hide: boolean;
  busy: boolean;
  full: boolean;
  draftName?: string;
  onAdd: (ref: StrategyRef, target: string) => void;
  onUse: (modeId: string, ref: StrategyRef) => void;
  onResume: () => void;
  onReorder: (ids: string[]) => void;
  onRestore: (id: string) => void;
  onPurge: (id: string) => void;
};

function PersonalTools({ view, busy, onReorder, onRestore, onPurge }: Props) {
  const [drag, setDrag] = useState<string | null>(null);
  const ids = view.tactics.map(t => t.id);
  const move = (from: string, to: string) => {
    const order = dragOrder(ids, from, to);
    if (!busy && order) onReorder(order);
  };
  return <>
    {ids.length > 1 && <details className="tw-order">
      <summary>调整战法顺序</summary>
      {view.tactics.map((t, i) => <div key={t.id}
        onDragOver={e => { if (drag && !busy) e.preventDefault(); }}
        onDrop={e => { e.preventDefault(); if (drag) move(drag, t.id); setDrag(null); }}>
        <span draggable={!busy} onDragStart={e => { e.dataTransfer.setData("text/plain", t.id); setDrag(t.id); }}
          onDragEnd={() => setDrag(null)}><GripVertical size={15}/>{t.name}</span>
        <MoveButtons name={t.name} first={busy || i === 0} last={busy || i === ids.length - 1}
          onMove={delta => move(t.id, ids[i + delta]!)} />
      </div>)}
    </details>}
    {view.trash && <TrashList kind="战法" items={view.trash.tactics} days={view.trash.days}
      busy={busy} onRestore={onRestore} onPurge={onPurge}/>}
  </>;
}

function Shelf({ props, cards, active }: { props: Props; cards: Card[]; active?: Card }) {
  const { view, search, onSearch, refs, open, busy, onSelect, hide } = props;
  const basis = useMemo(() => comparisonRows(view.presets), [view.presets]);
  const [expanded, setExpanded] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const activeKey = refKey(active?.ref ?? null);
  useLayoutEffect(() => {
    const list = scroll.current;
    const control = list?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!list || !control || !list.clientHeight) return;
    const item = control.getBoundingClientRect(), frame = list.getBoundingClientRect();
    if (item.top < frame.top || item.bottom > frame.bottom) {
      list.scrollTop += item.top - frame.top - (frame.height - item.height) / 2;
    }
  }, [activeKey, expanded, search.filter, search.text]);
  const group = (system: boolean) => {
    const entries = cards.filter(c => (c.ref.kind === "preset") === system);
    if (!entries.length) return null;
    return <section className="tw-group">
      <h3>{system ? <LockKeyhole size={15}/> : <UserRound size={15}/>}
        {system ? "系统战法" : "我的战法"}<small>{entries.length} 条</small></h3>
      {system && !hide && <ReadingBasis rows={basis}/>}
      {entries.map((card) => {
        const { ast, ref, kind, status } = card;
        const key = refKey(ref);
        return <button type="button" className="tw-item" key={key} aria-pressed={activeKey === key}
          onClick={() => {
            onSelect(ref);
            if (expanded) { setExpanded(false); toggle.current?.focus({ preventScroll: true }); }
          }}>
          <TacticMark strategy={ref}/><span>{ast.name}
            {kind !== "预设" && <small>{kind.replace(/^(?:我的 |预设 · )/, "")}</small>}
            {status && <small>{status}</small>}
            <TacticReading card={card} hide={hide}/>
          </span>
          {activeKey === key && <Check size={16}/>}
        </button>;
      })}
    </section>;
  };
  return <aside className="mw-shelf tw-shelf" aria-label="战法列表" id="trading-deck">
    <button className="tw-mobile tw-button" ref={toggle} type="button" aria-expanded={expanded} onClick={() => setExpanded(v => !v)}>
      <Library size={16}/>{expanded ? "收起战法列表" : "切换战法"} · {cards.length}
      {expanded ? <ChevronUp size={16}/> : <ChevronDown size={16}/>}
    </button>
    <div className="tw-browser" data-expanded={expanded}>
      <div className="tw-filters" role="group" aria-label="筛选战法来源">
        {(["all", "preset", "mine", "selected"] as const).map(key =>
          <button key={key} type="button" aria-pressed={search.filter === key}
            title={key === "selected" ? (props.draftName === undefined ? "当前模式中的战法" : "当前草稿中的战法") : undefined}
            onClick={() => onSearch({ ...search, filter: key })}>
            {{ all: "全部", preset: "系统", mine: "我的", selected: "已选 " + refs.length }[key]}
          </button>)}
      </div>
      <label className="tw-search"><Search size={15}/>
        <input type="search" aria-label="搜索战法名称和规则" placeholder="搜索名称、规则" value={search.text}
          onChange={e => onSearch({ ...search, text: e.currentTarget.value })}/>
      </label>
      <button type="button" className="tw-button tw-create" disabled={busy} onClick={() => open({ kind: "new" })}>
        <Plus size={16}/>新建战法
      </button>
      <div ref={scroll} className="tw-scroll">
        {search.filter === "mine" && <PersonalTools {...props}/>}
        {group(true)}{group(false)}
        {!cards.length && <div className="tw-empty">
          {search.text.trim() ? "没有匹配的战法" : search.filter === "mine" ? "还没有自建战法"
            : search.filter === "selected" ? "尚未选择战法" : "暂无可用战法"}
          {(search.filter !== "all" || search.text) &&
            <button type="button" className="tw-link" onClick={() => onSearch(defaultSearch)}>查看全部</button>}
        </div>}
      </div>
    </div>
  </aside>;
}

/** 只列可编辑的个人模式。命中相同 ID 的另一历史版时，仍按具体版本判重。 */
export function TacticTargets({ strategy, modes, busy, full, onAdd, close }: {
  strategy: StrategyRef; modes: ModeView[]; close: () => void;
} & Pick<Props, "busy" | "full" | "onAdd">) {
  return <section className="tw-targets" aria-label="选择要加入的模式">
    <header><h3>选择我的模式</h3>
      <button type="button" className="tw-link" aria-label="关闭模式选择" onClick={close}><X size={18}/></button>
    </header>
    <div>
      {modes.filter(m => !m.example).map(mode => {
        const strategies = mode.versions.at(-1)?.spec.strategies;
        const included = strategies?.some(s => refKey(s.ref) === refKey(strategy));
        const blocked = !strategies ? "当前版本不可用" : included ? "已包含这条战法"
          : strategies.length >= MODE_MAX_STRATEGIES ? "已满 " + MODE_MAX_STRATEGIES + " 条" : "";
        return <button key={mode.id} type="button" disabled={!!blocked || busy} onClick={() => onAdd(strategy, mode.id)}>
          <span><strong>{mode.name}</strong><small>{blocked || strategies?.length + " 条战法 · 加入草稿"}</small></span>
          {included ? <Check size={16}/> : <Plus size={16}/>}
        </button>;
      })}
      <button type="button" className="tw-create" disabled={full || busy} onClick={() => onAdd(strategy, "new")}>
        <Plus size={17}/>{full ? "个人模式已满" : "用它新建模式"}
      </button>
    </div>
    <p>在草稿里调整预算和顺序，保存模式后生效。</p>
  </section>;
}

function RecentPlot({ points }: { points: ReturnPoint[] }) {
  const [pin, setPin] = useState(points.length - 1);
  const [preview, setPreview] = useState<number | null>(null);
  const index = preview ?? pin;
  const day = points[index]!;
  return <div>
    <p className="num">{day.date}　累计收益 <b className={toneOf(day.return_pct)}>{fmtPct(day.return_pct, 2, true)}</b></p>
    <ReturnChart points={points} index={index} onPreview={setPreview} onPick={setPin}/>
  </div>;
}

function RecentRun({ run, hide, origin, onAdd }: { run: RunSummary; hide: boolean; origin?: string; onAdd?: () => void }) {
  const ready = run.status === "done";
  const report = "/modes/report/" + encodeURIComponent(run.run_id) + (origin ? "?" + origin : "");
  const record = useResearch(!hide && ready && run.stats?.nav_return_pct != null ? run.run_id : null,
    signal => tacticsApi.runGet(run.run_id, signal, { samples: false }));
  const nav = record.data && sameVersion(record.data.owner, run.owner) ? record.data.report?.nav : undefined;
  const verdict = tacticVerdict(run, nav);
  const execution = run.provenance?.execution ?? run.settings.execution;
  const scope = run.forward ? "前向验证" : execution === "explore" ? "历史探索" : execution === "strict" ? "严格执行" : "旧版口径";
  return <div className="tw-recent">
    <header><strong>我的最近回测</strong>
      <span>{scope} · {rangeLabel(run.range ?? run.settings.range)}</span>
      {ready && <a className="tw-link" target="_blank" rel="noopener noreferrer" href={report}>
        完整报告<ArrowUpRight size={15}/>
      </a>}
    </header>
    {ready && run.stats ? <>
      <dl className="num">{detailCells(run).map(cell =>
        <div key={cell.label}><dt>{cell.label}</dt><dd className={cell.tone}>{cell.value}</dd></div>)}</dl>
      {verdict ? <VerdictBlock verdict={verdict}>
        <a target="_blank" rel="noopener noreferrer" href={report + "#tactic-samples"}>逐笔样本<ArrowUpRight size={13}/></a>
        {onAdd && <button type="button" onClick={onAdd}>加入模式</button>}
      </VerdictBlock> : run.stats.low_sample && <p className="text-warn">{run.stats.low_sample_reason || "平仓样本少，结果可能波动较大"}</p>}
      {!hide && (record.loading ? <p role="status">正在读取回测曲线…</p> :
        record.error ? <p role="alert">曲线读取失败 · {record.error} <button className="tw-link" type="button" onClick={record.retry}>重试</button></p> :
        nav?.available && nav.points.length ? <>
          <RecentPlot key={run.run_id} points={nav.points}/>
          {nav.partial && <p className="text-warn">部分条件或行情缺失，按可用数据模拟。</p>}
        </> : <p>{nav?.reason || run.stats.nav_reason || "本次回测没有可用的净值曲线。"}</p>)}
    </> : <p role="status">{run.status === "cancelled" ? "回测已取消" : run.status === "running" ? "正在回测"
      : run.refused ? [run.refused.reason, run.refused.remedy].join(" ") : run.error || "没有可用的回测结果"}</p>}
  </div>;
}

function IndependentRuns({ card, view, open, hide, origin, busy, onJoin }: Pick<Props, "view" | "open" | "hide" | "origin" | "busy"> & { card: Card; onJoin?: () => void }) {
  const { ref, fixed } = card;
  const [comparing, setComparing] = useState(false);
  const preset = ref.kind === "preset" && view.presets.find(p => p.id === ref.id);
  const mine = ref.kind === "tactic" ? view.tactics.find(t => t.id === ref.id) : undefined;
  const owner: RunOwner = ref.kind === "preset" ? { ...ref, version: null } : ref;
  const running = view.running?.some(job => sameVersion(owner, job.owner));
  // 最新一次可能属于同一条战法的另一个版本，不能把它的结果套到当前版本。
  const check = mine && mine.run_count > 0 && !card.last && !running;
  const history = useResearch(check && mine ? JSON.stringify([refKey(ref), mine.run_count, mine.last_run?.run_id]) : null,
    signal => tacticsApi.runs({ tactic_id: ref.id }, signal));
  const latest = card.last ?? history.data?.runs.find(run => sameVersion(owner, run.owner));
  return <section className="tw-runs" aria-label="独立回测">
    <header><h3>独立回测</h3>
      {!comparing && <button type="button" className="tw-link" onClick={() => setComparing(true)}>对比回测</button>}
      <button type="button" className="tw-button" disabled={!card.valid || busy} onClick={() => open({ kind: "run", ref })}>
        <Play size={14}/>{running ? "回测中" : "回测战法"}
      </button>
    </header>
    {comparing && <TacticComparison view={view} onClose={() => setComparing(false)}/>}
    {fixed && preset && !hide && <TacticHistory result={fixed} experimental={preset.experimental} note={preset.note}/>}
    {latest ? <RecentRun run={latest} hide={hide} origin={origin} onAdd={onJoin}/> :
      running ? <p role="status">正在回测…</p> :
      history.loading ? <p role="status">正在核对当前版本的回测…</p> :
      history.error ? <p role="alert">{history.error} <button type="button" className="tw-link" onClick={history.retry}>重试</button></p> :
      !fixed && <p>{check ? "最近 20 次回测中暂无这个版本的记录。" : "这条战法尚未回测。"}</p>}
    {hide && (fixed || latest?.stats) && <p>隐私模式已隐藏净值曲线。</p>}
    <small>独立回测只计算这一条战法。组合内的战法共享资金和持仓名额。</small>
  </section>;
}

function TacticPane({ card, props }: { card: Card; props: Props }) {
  const { refs, view, draftName, busy, full, open, onAdd, onResume, onUse } = props;
  const { ref, ast, valid, status, problem, rules = [] } = card;
  const [targeting, setTargeting] = useState(false);
  const head = useRef<HTMLElement>(null);
  const draft = draftName !== undefined;
  const included = refs.some(item => refKey(item) === refKey(ref));
  const filled = refs.length >= MODE_MAX_STRATEGIES;
  const preset = ref.kind === "preset" ? view.presets.find(p => p.id === ref.id) : null;
  const editable = ref.kind === "tactic" && view.tactics.some(t => t.id === ref.id && t.version === ref.version);
  const label = ref.kind === "preset" ? (preset?.archived ? "旧版系统战法" : "系统战法") : card.kind;
  const blocked = !valid ? "战法" + status
    : draft && included ? "已在草稿" : draft && filled ? "草稿已满" : "";
  const summary = ruleSummaries(ast, rules.map(splitRuleText)).filter(Boolean).join(" · ");
  return <div className="tw-pane">
    <header className="tw-head" ref={head}>
      <div><TacticMark strategy={ref}/><div>
        <div className="tw-title"><h2>{ast.name}</h2><span>{label}</span></div>
        <p>{summary}</p>
      </div></div>
      <button className="tw-button tw-primary" type="button" disabled={busy || !!blocked}
        aria-expanded={draft ? undefined : targeting} onClick={() => draft ? onAdd(ref, "draft") : setTargeting(v => !v)}>
        {draft && included ? <Check size={16}/> : <Plus size={16}/>}
        {blocked || (draft ? "加入当前草稿" : "加入模式")}
        {!draft && !blocked && (targeting ? <ChevronUp size={14}/> : <ChevronDown size={14}/>)}
      </button>
    </header>
    {draft && <div className="tw-resume">
      <span>当前草稿　<strong>{draftName.trim() || "未命名模式"}</strong>　{refs.length} / {MODE_MAX_STRATEGIES} 条</span>
      <button className="tw-link" type="button" onClick={onResume}>继续编辑</button>
    </div>}
    {targeting && !draft && valid && <TacticTargets strategy={ref} modes={view.modes ?? []} busy={busy} full={full}
      onAdd={onAdd} close={() => setTargeting(false)}/>}
    {problem && <Notice>要先改规则才能用。{problem}。</Notice>}
    <div className="tw-rules">
      <div className="tw-actions">
        <button type="button" className="tw-link" onClick={() => open({ kind: "inspect", ref })}>完整详情</button>
        <button type="button" className="tw-link" disabled={busy} onClick={() => open({ kind: "edit", ref })}>
          {editable ? <><Pencil size={14}/>编辑战法</> : <><Copy size={14}/>复制并编辑</>}
        </button>
      </div>
      <TacticRules rules={rules}/>
      {preset?.explore && <p className="text-warn">样本极少，仅供探索。</p>}
    </div>
    <UsageList strategy={ref} view={view} onViewMode={draft ? undefined : (mode, strategy) => onUse(mode.id, strategy)}/>
    <IndependentRuns {...props} card={card} onJoin={blocked ? undefined : () => {
      if (draft) onAdd(ref, "draft"); else { setTargeting(true); head.current?.scrollIntoView?.({ block: "start" }); }
    }}/>
    <small>{TACTIC_FOOTNOTE}。</small>
  </div>;
}

export function TacticWorkspace(props: Props) {
  const { view, refs, search, selected } = props;
  const { cards, active } = useMemo(() => {
    const all = cardsFor(view, selected ? [...refs, selected] : refs);
    const picked = new Set(refs.map(refKey));
    const term = search.text.trim().toLowerCase();
    const cards = all.filter(c => {
      const match = search.filter === "all" || (search.filter === "selected" ? picked.has(refKey(c.ref))
        : search.filter === "mine" ? c.ref.kind === "tactic" : c.ref.kind === "preset");
      return match && (!term || [c.ast.name, ...c.rules ?? []].some(s => s.toLowerCase().includes(term)));
    });
    const active = cards.find(c => refKey(c.ref) === refKey(selected)) ??
      cards.find(c => c.ref.kind === "preset") ?? cards[0];
    return { cards, active };
  }, [view, refs, search, selected]);
  return <>
    <Shelf props={props} cards={cards} active={active}/>
    <section className="mw-main" aria-label="战法详情">
      {view.errors?.map((message, i) => <p className="tw-error" role="alert" key={i}>{message}</p>)}
      {active ? <TacticPane key={refKey(active.ref)} card={active} props={props}/> : <div className="tw-empty">
        <Library size={26}/><p>{search.text.trim() ? "没有匹配的战法" : "请从战法列表中选择一条战法"}</p>
        <button type="button" className="tw-link" onClick={() => props.onSearch(defaultSearch)}>查看全部</button>
      </div>}
    </section>
  </>;
}
