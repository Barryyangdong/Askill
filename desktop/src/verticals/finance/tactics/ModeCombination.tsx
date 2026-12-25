import { useMemo, useRef, useState } from "react";
import {
  ChartColumnIncreasing, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Library, LockKeyhole,
  Pencil, Plus, RefreshCw, Rocket, Search, SlidersHorizontal, Snowflake, TrendingUp, Waves, X,
  type LucideIcon,
} from "lucide-react";
import { isImeComposing } from "../../../core/lib/hotkeys";
import {
  fmtMoney, toneOf, type ModeSpec, type ModeStrategy, type ModeStrategyRow, type ModeView,
  type StrategyRef, type TacticsView,
} from "@/lib/tactics";
import { percentage } from "./allocation";
import type { DeckAction } from "./DeckActions";
import { breadthBands, MODE_FOOTNOTE, MODE_MAX_STRATEGIES, refKey, refStateText } from "./modeModel";
import { ruleSummaries, splitRuleText } from "./RuleFlow";
import { cardsFor } from "./TacticDeck";
import { comparisonRows } from "./TacticHistory";
import { ReadingBasis, TacticReading } from "./TacticReading";
import "./modeCombination.css";

type Card = ReturnType<typeof cardsFor>[number];
type Mark = [LucideIcon, string];
const marks: Record<string, Mark> = {
  wujiang_ipo: [Rocket, "blue"], wujiang_halfway_v2: [TrendingUp, "purple"],
  wujiang_reversal: [RefreshCw, "green"], wujiang_dip: [Waves, "gold"],
  wujiang_leader: [LockKeyhole, "purple"], wujiang_roll: [RefreshCw, "blue"],
  breadth_decline_narrow: [Waves, "green"], breadth_divergence_narrow: [ChartColumnIncreasing, "purple"],
};

/** 图标只用于辨认卡片，文字和预算均按实际引用的版本显示。 */
export function TacticMark({ strategy }: { strategy: StrategyRef }) {
  const [Icon, tone] = strategy.kind === "tactic" ? [ChartColumnIncreasing, "purple"] as const
    : marks[strategy.id] ?? [strategy.id.startsWith("ice_") ? Snowflake : TrendingUp, "blue"] as const;
  return <span className="mc-mark" data-tone={tone} aria-hidden="true"><Icon /></span>;
}

export function TacticRules({ rules }: { rules: readonly string[] }) {
  return <section className="mc-rules">
    <h3>战法规则</h3>
    {rules.length ? rules.map((line, index) => {
      const {section, text} = splitRuleText(line);
      return <div key={index}>{section && <strong>{section}</strong>}<p>{text}</p></div>;
    }) : <p>当前版本没有可用规则说明</p>}
  </section>;
}

function budget(spec: ModeSpec, strategy: ModeStrategy, cap = spec.default_tier) {
  const plan = strategy.lot === "equal" ? cap / spec.max_holdings : strategy.lot;
  return percentage(Math.min(plan, spec.max_per_stock, cap));
}

function refStatus(mode: ModeView, strategy: ModeStrategy, index: number) {
  const info = mode.refs.find(r => r.index === index);
  const missing = !info || info.state === "deleted" || info.state === "missing_version";
  const disabled = !strategy.enabled || !info?.enabled || info.state === "disabled";
  return {
    info, missing,
    note: info ? refStateText(info).text : "找不到战法引用",
    status: missing ? "不可用" : disabled ? "已停用" : "",
  };
}

export function UsageList({ strategy, view, except, onViewMode }: {
  strategy: StrategyRef; view: TacticsView; except?: string;
  onViewMode?: (mode: ModeView, ref: StrategyRef) => void;
}) {
  const uses = [...(view.examples ?? []), ...(view.modes ?? [])].flatMap(mode => {
    const spec = mode.versions.at(-1)?.spec;
    if (!spec || mode.id === except) return [];
    const positions = spec.strategies.flatMap((s,i) => refKey(s.ref) === refKey(strategy) ? [i] : []);
    const index = positions[0];
    if (index === undefined) return [];
    const s = spec.strategies[index];
    if (!s) return [];
    const {status, note} = refStatus(mode, s, index);
    const body = <>
      <span>{mode.name}<small>{mode.example ? "系统" : "我的"}</small></span>
      <span>{positions.length > 1 ? "第 " + positions.map(i => i + 1).join("、") + " 位" :
        status || (spec.tiers.length ? "默认档单只 " : "单只 ") + budget(spec, s)}
        {onViewMode && <ChevronRight size={15} />}</span>
      {positions.length === 1 && note && <small>{note}</small>}
    </>;
    return onViewMode
      ? <button key={mode.id} type="button" onClick={() => onViewMode(mode, s.ref)}>{body}</button>
      : <div key={mode.id}>{body}</div>;
  });
  return <section className="mc-uses">
    <h3>{except ? "也在这些模式中使用" : "使用这条战法的模式"} <span>{uses.length}</span></h3>
    {uses.length ? uses : <p>{except ? "暂无其他模式引用这条战法。" : "暂无模式引用这条战法。"}</p>}
  </section>;
}

interface CombinationProps {
  view: TacticsView;
  mode: ModeView;
  hide: boolean;
  contributions?: ModeStrategyRow[];
  open: (a: DeckAction) => void;
  onLibrary: (ref: StrategyRef) => void;
  onAdd?: () => void;
  onAdjust?: () => void;
  onUse: (modeId: string, ref: StrategyRef) => void;
  detail: StrategyRef | null;
  /** 战法库按版本跳转到首次引用。组合内同版可有多个顺位，需定位到具体一条。 */
  detailIndex?: number;
  onDetail: (ref: StrategyRef | null, index?: number) => void;
}

type Bands = NonNullable<ReturnType<typeof breadthBands>>;

function Scene({spec, bands, preview, onPreview}: {
  spec: ModeSpec; bands: Bands | null; preview: number; onPreview: (index: number) => void;
}) {
  const band = bands?.[preview];
  if (!band || !bands) return <div className="mc-limits">
    <span>{spec.tiers.length ? "默认档总仓上限" : "总仓上限"}<strong>{percentage(spec.default_tier)}</strong></span>
    <span>持仓上限<strong>{spec.max_holdings} <small>只</small></strong></span>
    <span>单只上限<strong>{percentage(spec.max_per_stock)}</strong></span>
    <span>每日候选<strong>{spec.pick_cap} <small>只</small></strong></span>
  </div>;
  return <section className="mc-scene" aria-label="按收盘上涨占比预览次日仓位和战法">
    <div>
      <div className="mc-line">
        <strong>行情预览</strong>
        <div role="group" className="mc-segments" aria-label="预览行情">
          {bands.map((b, i) => <button key={b.label} type="button" aria-pressed={i === preview}
            title={b.range + " · 总仓上限 " + percentage(b.cap)} onClick={() => onPreview(i)}>{b.label}</button>)}
        </div>
      </div>
      <p>收盘上涨家数占比 {band.range}</p>
    </div>
    <div className="mc-line" aria-live="polite">
      <span className="mc-meter">
        <svg viewBox="0 0 80 80" fill="none" strokeWidth="6.5" aria-hidden="true">
          <circle cx="40" cy="40" r="34" stroke="var(--mw-line)" />
          {band.cap > 0 && <circle cx="40" cy="40" r="34" pathLength="100" stroke="currentColor" strokeLinecap="round"
            strokeDasharray={band.cap * 10 + " 100"} transform="rotate(-90 40 40)" />}
        </svg>
        <b>{percentage(band.cap)}</b>
      </span>
      <div><strong>总仓上限</strong><small>最多持有 {spec.max_holdings} 只</small></div>
    </div>
  </section>;
}

function subtitle(card: Card) {
  const [, shape,, fill] = ruleSummaries(card.ast, card.rules.map(splitRuleText));
  return [shape, fill].filter(Boolean).join(" · ") || card.kind;
}

/** plain：系统示例的读数只陈述、不标红绿 */
function Contribution({row, hide, plain}: {row?: ModeStrategyRow; hide: boolean; plain: boolean}) {
  if (!row) return null;
  return <span className="mc-share">
    <span>组合内 · 买入 {row.bought} 笔</span>
    <b className={hide || plain ? "" : toneOf(row.pnl)}>{hide ? "••••" : row.pnl == null ? "盈亏待算" : fmtMoney(row.pnl, 0, true) + " 元"}</b>
  </span>;
}

function modeItems(spec: ModeSpec, band: Bands[number] | undefined, props: CombinationProps) {
  const cards = cardsFor(props.view, spec.strategies.map(s => s.ref));
  return spec.strategies.map((strategy, index) => {
    const {ref} = strategy;
    const {info, missing, status, note} = refStatus(props.mode, strategy, index);
    const card = missing ? undefined : cards.find(c => refKey(c.ref) === refKey(ref));
    const unavailable = status || (!card ? "不可用" : card.status);
    const paused = band && !band.active[index];
    const row = props.contributions?.find(r => r.index === index &&
      r.id === (ref.kind === "preset" ? "preset:" + ref.id : ref.id) &&
      r.version === (ref.kind === "tactic" ? ref.version : null));
    return {
      ref, strategy, index, card, row, unavailable,
      name: card?.ast.name ?? info?.name ?? "战法",
      note: note || (!card ? "未找到这个版本的战法" : ""),
      problem: info?.problem ?? "",
      budget: budget(spec, strategy, band?.cap),
      active: !unavailable && !paused,
      flag: unavailable || (paused ? "本档暂停" : band ? "本档参与" : "已启用"),
    };
  });
}

type ModeItems = ReturnType<typeof modeItems>;

function StrategyDetail({props, spec, bands, preview, items, item}: {
  props: CombinationProps; spec: ModeSpec; bands: Bands | null; preview: number; items: ModeItems; item: ModeItems[number];
}) {
  const {mode, view, hide, onDetail, onLibrary, onUse, open} = props;
  const {card, ref, index, strategy, name, note, unavailable} = item;
  const edit = ref.kind === "tactic" && view.tactics.some(t => t.id === ref.id && t.version === ref.version);
  const scope = unavailable || (bands ? bands.filter(b => b.active[index]).map(b => b.label).join("、") || "无适用档位"
    : strategy.gate?.mode && strategy.gate.mode !== "always" ? "按启动条件" : "全部");
  const band = bands?.[preview];
  const prev = items[index - 1], next = items[index + 1];
  const version = mode.versions.at(-1);
  const rules = version?.rules?.length ? version.rules : version?.rules_text?.map(splitRuleText);
  const gate = !bands && strategy.gate && strategy.gate.mode !== "always"
    && rules?.find(r => r.section === "战法 " + (index + 1))?.text.match(/(?:全部满足|任一满足)才启用：.+?(?=；(?:不预留|预留)|$)/)?.[0];
  return <section className="mc-detail" aria-label="战法详情" onKeyDown={e => {
    if (e.key === "Escape" && !isImeComposing(e)) { e.stopPropagation(); onDetail(null); }
  }}>
    <div className="mc-between">
      <div className="mc-line">
        <strong>战法详情</strong>
        <button type="button" className="mc-icon" aria-label="上一条战法" disabled={!prev}
          onClick={() => prev && onDetail(prev.ref, prev.index)}><ChevronLeft size={16} /></button>
        <span>{index + 1} / {items.length}</span>
        <button type="button" className="mc-icon" aria-label="下一条战法" disabled={!next}
          onClick={() => next && onDetail(next.ref, next.index)}><ChevronRight size={16} /></button>
      </div>
      <button className="mc-link" type="button" autoFocus onClick={() => onDetail(null)}><X size={15} />关闭详情</button>
    </div>
    <div className="mc-between">
      <div className="mc-title" aria-live="polite">
        <TacticMark strategy={ref} />
        <span><strong>{name} <small>{card?.kind ?? (ref.kind === "tactic" ? "v" + ref.version : "预设")}</small></strong>
          {card && <small>{subtitle(card)}</small>}</span>
      </div>
      {card && <button className="mc-link" type="button" onClick={() => onLibrary(ref)}><Library size={15} />在战法库查看</button>}
    </div>
    <div className="mc-policy">
      <div className="mc-between"><h3>在当前模式中</h3><small>{mode.name} · v{mode.version}</small></div>
      <div className="mc-between">
        <span>{band ? band.label + "档" : spec.tiers.length ? "默认档" : ""}单只预算 <b>{item.budget}</b></span>
        <span>候选顺位 <b>第 {index + 1} 位</b></span>
        <span>适用档位 <b>{scope}</b></span>
      </div>
      <p>{strategy.lot === "equal" ? "按名额平分" : "计划单只 " + percentage(strategy.lot)} · 单只上限 {percentage(spec.max_per_stock)}
        {" · 预留 "}{percentage(strategy.reserve)} · {spec.take_order === "round_robin" ? "轮流选" : "按顺序"}
        {card?.ast.rank && <> · 每日最多 {Math.min(card.ast.rank.top, strategy.pick_cap === "auto" ? Infinity : strategy.pick_cap, spec.pick_cap)} 只候选</>}</p>
      {gate && <p>{gate}</p>}
      {note && <p className="mc-warning">{item.problem ? `${note}。${item.problem}。` : note}</p>}
      <Contribution row={item.row} hide={hide} plain={!!mode.example} />
    </div>
    {card && <>
      <TacticRules rules={card.rules} />
      <div className="mc-line">
        <button className="mc-action" type="button" disabled={!card.valid} onClick={() => open({kind:"run", ref})}>回测战法</button>
        <button className="mc-action" type="button" onClick={() => open({kind:"edit", ref})}>
          {edit ? <><Pencil size={14} />编辑战法</> : <><Copy size={14} />复制并编辑</>}
        </button>
        <button className="mc-link" type="button" onClick={() => open({kind:"inspect", ref})}>更多操作<ChevronRight size={15} /></button>
      </div>
    </>}
    <UsageList strategy={ref} view={view} except={mode.id} onViewMode={(other, r) => onUse(other.id, r)} />
    <p className="mc-hint">同一条战法可由多个模式复用，预算、顺位与启用状态各自独立。</p>
  </section>;
}

export function ModeCombination(props: CombinationProps) {
  const {mode, hide, detail, onDetail, onAdjust, onAdd} = props;
  const [preview, setPreview] = useState(1);
  const spec = mode.versions.at(-1)?.spec;
  if (!spec) return <p role="alert">找不到模式规则，无法显示战法组合。</p>;
  const bands = breadthBands(spec), band = bands?.[preview];
  const items = modeItems(spec, band, props);
  const selected = detail && items.find(s => (props.detailIndex === undefined || s.index === props.detailIndex) &&
    refKey(s.ref) === refKey(detail));
  return <section className="mc-combo" aria-label={mode.name + "的战法组合"}>
    {selected ? <StrategyDetail props={props} spec={spec} bands={bands} preview={preview} items={items} item={selected} /> : <>
      <Scene spec={spec} bands={bands} preview={preview} onPreview={setPreview} />
      <div className="mc-between mc-caption">
        <div className="mc-line">
          <strong>组合内战法</strong>
          <span aria-live="polite">{band ? "本档可参与" : "启用"} <b>{items.filter(s => s.active).length}</b> / {items.length} 条</span>
        </div>
        {mode.example ? <span className="mc-line"><LockKeyhole size={13} />系统模式只读</span> :
          <div className="mc-line">
            {onAdjust && <button type="button" className="mc-link" onClick={onAdjust}><SlidersHorizontal size={14} />调仓位</button>}
            {onAdd && <button type="button" className="mc-link" onClick={onAdd}><Plus size={15} />添加战法</button>}
          </div>}
      </div>
      <div className="mc-grid" data-few={items.length < 3}>
        {items.map(({ref, index, name, card, row, note, flag, active, budget}) =>
          <button key={index + ":" + refKey(ref)} type="button" className="mc-tile" data-active={active} onClick={() => onDetail(ref, index)}>
            <span className="mc-title"><TacticMark strategy={ref} />
              <span><strong>{name}{ref.kind === "tactic" && " v" + ref.version}</strong>
                {card && <small>{subtitle(card)}</small>}</span>
              <ChevronRight size={16} />
            </span>
            <span className="mc-between"><span className="mc-flag">{flag}</span>
              <span className="mc-amount">{!band && spec.tiers.length ? "默认档" : ""}单只预算 <b>{budget}</b></span>
            </span>
            {note && <small className="mc-warning">{note}</small>}
            <Contribution row={row} hide={hide} plain={!!mode.example} />
          </button>)}
      </div>
      {!items.length && <p className="mc-hint">暂未添加战法。</p>}
      {items.length === 1 && items[0]?.card && <TacticRules rules={items[0].card.rules} />}
      <p className="mc-hint">{band ? "行情预览只改变参与资格和仓位上限，实际入选还需满足战法自身条件。" :
        "各战法共用账户资金和持仓名额，单只预算按空仓估算。"}</p>
    </>}
    <p className="mc-footnote">{MODE_FOOTNOTE}</p>
  </section>;
}

const filters = ["全部", "预设", "我的", "已选"] as const;

export function StrategyPicker({view, refs, previousRefs, onToggle, open, busy, expanded, onExpand, hide}: {
  view: TacticsView; refs: StrategyRef[]; previousRefs?: StrategyRef[];
  onToggle: (ref: StrategyRef) => void; open: (a: DeckAction) => void;
  busy: boolean; expanded: boolean; onExpand: (v: boolean) => void; hide?: boolean;
}) {
  const [filter, setFilter] = useState<typeof filters[number]>("全部");
  const [query, setQuery] = useState("");
  const opener = useRef<HTMLButtonElement>(null);
  const collapse = () => { onExpand(false); opener.current?.focus(); };
  const picked = new Set(refs.map(refKey));
  // 暂时移出的旧版也留到本次编辑结束，重新勾选时不会换成最新版。
  const all = useMemo(() => expanded ? cardsFor(view, [...refs, ...(previousRefs ?? [])]) : [],
    [expanded, view, refs, previousRefs]);
  const basis = useMemo(() => expanded ? comparisonRows(view.presets) : [], [expanded, view.presets]);
  const search = query.trim().toLowerCase();
  const cards = all.filter(c =>
    (filter === "全部" || (filter === "已选" ? picked.has(refKey(c.ref)) : c.ref.kind === (filter === "预设" ? "preset" : "tactic"))) &&
    (!search || [c.ast.name, c.kind, ...c.rules].some(s => s.toLowerCase().includes(search)))
  );
  const full = refs.length >= MODE_MAX_STRATEGIES;
  return <section className="mc-picker" aria-label="战法组合" onKeyDown={e => {
    if (expanded && e.key === "Escape" && !isImeComposing(e)) { e.stopPropagation(); collapse(); }
  }}>
    <div className="mc-between">
      <div className="mc-line"><strong>战法组合</strong><span aria-live="polite">{refs.length} / {MODE_MAX_STRATEGIES} 条</span></div>
      <button ref={opener} type="button" className="mc-link" aria-expanded={expanded} onClick={() => onExpand(!expanded)}>
        {expanded ? <><ChevronDown size={15} />收起</> : <><Plus size={15} />添加战法</>}
      </button>
    </div>
    {expanded && <div className="mc-pickbox">
      <div className="mc-between">
        <div className="mc-segments" role="group" aria-label="筛选战法">{filters.map(f =>
          <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>{f}</button>)}</div>
        <label className="mc-search"><Search size={15} /><input type="search" aria-label="搜索战法" placeholder="搜索战法"
          value={query} onChange={e => setQuery(e.target.value)} /></label>
      </div>
      {full && <p role="status">已选满 {MODE_MAX_STRATEGIES} 条，可先取消勾选再添加。</p>}
      {!hide && cards.some(c => c.fixed) && <ReadingBasis rows={basis}/>}
      <div className="mc-pickgrid">{cards.map((card) => {
        const {ref, ast, kind, valid, status} = card;
        const selected = picked.has(refKey(ref));
        return <button type="button" key={refKey(ref)} aria-pressed={selected}
          disabled={busy || (!selected && (!valid || full))} onClick={() => onToggle(ref)}>
          <TacticMark strategy={ref} />
          <span>{ast.name}<small>{kind}{status && " · " + status}</small>
            <TacticReading card={card} hide={hide}/></span>
          {selected ? <Check size={16} /> : <Plus size={15} />}
        </button>;
      })}</div>
      {!cards.length && <p>没有符合条件的战法。</p>}
      <div className="mc-between">
        <button type="button" className="mc-link" disabled={busy} onClick={() => open({kind:"new"})}><Plus size={15} />新建战法</button>
        <button type="button" className="mc-action" onClick={collapse}>完成选择</button>
      </div>
    </div>}
  </section>;
}
