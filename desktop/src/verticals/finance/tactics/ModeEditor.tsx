import { ContrastPicker } from "./ModeContrast";
import type { StrategyRef, TacticsView } from "@/lib/tactics";
import type { DeckAction } from "./DeckActions";
import { StrategyPicker } from "./ModeCombination";
import { ModeComposer, toggleCard } from "./ModeComposer";
/**
 * 模式编辑器：右侧抽屉。战法分配、仓位档位、名额、候选、风控规则；保存即生成新版本。
 * 填得对不对由服务端（Python 的 mode_validate）判，错误逐条显示在对应位置。条件行和战法编辑器用同一个组件。
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Layers3, Plus, Trash2, X } from "lucide-react";

import { isImeComposing } from "../../../core/lib/hotkeys";
import { DEFAULT_MODE_RUN_SETTINGS, type ModeRunSettings, type PanelStatus } from "@/lib/tactics";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { comparisonRows } from "./TacticHistory";
import { CreationRun, runBlocker } from "./CreationRun";
import type { Indicator, ModeSpec, MyTactic, OpenGateConfig, PresetTactic, RiskAction, TacticError } from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/Field";
import { Notice } from "@/components/ui/Notice";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { MoveButtons } from "@/components/ui/SortTh";
import { Switch } from "@/components/ui/Switch";
import { Tabs } from "@/components/ui/Tabs";
import { AddCondition, CondList, ConditionRow, Errors, IndicatorPicker, Row } from "./Editor";
import { astToForm, catalogOf, draftSummary, newCondition, unitText, type Catalog, type CondForm, type PickLayers } from "./editorModel";
import {
  GATE_MAX_ITEMS, GATE_OPS, GATE_STATEMENT, MODE_FOOTNOTE, MODE_MAX_CONDITIONS, MODE_MAX_RISK, MODE_MAX_STRATEGIES, MODE_MAX_TIERS, RISK_TRAP_NOTE, THEME_LIMIT_NOTE,
  firstModeRef, modeSource,
  blockErrors, condErrorsAt, errorsAt, formToSpec, gateErrors, gateItemOnly, gateRuleOnly, looseModeErrors, modeDirty, moved, newGateItem, newRisk, newStrategy, newTier, refChoices, refKey, riskActions, riskLayers, riskOnly, specToForm,
  type GateForm, type GateItemForm, type ModeForm, type RiskForm, type StrategyForm, type TierForm,
} from "./modeModel";
import { dailyAllowance, percentage as percent } from "./allocation";
import { ModeAllocation, StartCapital, validCapital, type CapitalProps } from "./ModeAllocation";
import "./tactics.css";

/** 一组条件：仓位档位、启用条件、风控规则共用 */
function Conditions({ items, base, layer, indicators, catalog, errors, empty, only, onChange }: {
  items: CondForm[]; base: string; layer: PickLayers; indicators: readonly Indicator[]; catalog: Catalog; errors: readonly TacticError[]; empty: string;
  only?: (i: Indicator) => boolean; onChange: (next: CondForm[]) => void;
}) {
  return (
    <div>
      {items.map((c, j) => (
        <ConditionRow key={c.key} c={c} indicators={indicators} catalog={catalog} layer={layer} only={only} errors={condErrorsAt(errors, base, j)}
          onChange={(next) => onChange(items.map((x) => (x.key === c.key ? next : x)))} onRemove={() => onChange(items.filter((x) => x.key !== c.key))} />
      ))}
      {!items.length && <p className="text-caption text-3">{empty}</p>}
      <div className="mt-1 flex items-center gap-2">
        {items.length >= MODE_MAX_CONDITIONS ? <span className="text-caption text-3">已到 {MODE_MAX_CONDITIONS} 条上限</span>
          : <AddCondition indicators={indicators} layer={layer} only={only} onAdd={(ind) => onChange([...items, newCondition(ind)])} />}
      </div>
      <Errors items={errorsAt(errors, base)} />
    </div>
  );
}

/** 情绪指数、开仓打分的分项：读数从「记 0 分」到「记 100 分」线性折算，两头截断，再按权重平均 */
function GateItems({ title, items, base, indicators, catalog, errors, onChange }: {
  title: string; items: GateItemForm[]; base: string; indicators: readonly Indicator[]; catalog: Catalog; errors: readonly TacticError[];
  onChange: (next: GateItemForm[]) => void;
}) {
  const set = (key: string, patch: Partial<GateItemForm>) => onChange(items.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const total = items.reduce((sum, x) => sum + (Number.isFinite(Number(x.weight)) ? Number(x.weight) : 0), 0);
  return (
    <div role="group" aria-label={title}>
      {items.map((x, j) => {
        const ind = catalog.get(x.ind);
        const name = ind?.label ?? x.ind;
        return (
          <div key={x.key} className="tc-cond-wrap">
            <div className="tc-cond">
              <IndicatorPicker indicators={indicators} layer="market" only={gateItemOnly} others={false} value={x.ind} label={`${title}第 ${j + 1} 项的指标`} onPick={(i) => set(x.key, { ind: i.id })} />
              <label className="inline-flex items-center gap-1 text-caption text-3">记 0 分
                <Input size="sm" className="num w-16" inputMode="decimal" aria-label={`${name}：记 0 分的读数`} value={x.lo} onChange={(e) => set(x.key, { lo: e.target.value })} />
              </label>
              <label className="inline-flex items-center gap-1 text-caption text-3">记 100 分
                <Input size="sm" className="num w-16" inputMode="decimal" aria-label={`${name}：记 100 分的读数`} value={x.hi} onChange={(e) => set(x.key, { hi: e.target.value })} />
              </label>
              {ind?.unit && <span className="text-caption text-3">{unitText(ind)}</span>}
              <label className="inline-flex items-center gap-1 text-caption text-3">权重
                <Input size="sm" className="num w-14" inputMode="decimal" aria-label={`${name}：权重`} value={x.weight} onChange={(e) => set(x.key, { weight: e.target.value })} />
              </label>
              <span className="ml-auto"><RemoveButton label={`删掉分项：${name}`} onClick={() => onChange(items.filter((y) => y.key !== x.key))} /></span>
            </div>
            <Errors items={gateErrors(errors, `${base}[${j}]`)} />
          </div>
        );
      })}
      <div className="mt-1 flex items-center gap-2">
        {items.length >= GATE_MAX_ITEMS ? <span className="text-caption text-3">已到 {GATE_MAX_ITEMS} 项上限</span>
          : <AddCondition indicators={indicators} layer="market" only={gateItemOnly} others={false} text="加一项" onAdd={(ind) => onChange([...items, newGateItem(ind.id)])} />}
        <span className="num text-caption text-3">权重合计 {total}</span>
      </div>
      <Errors items={errors.filter((e) => e.path === base).map((e) => e.message)} />
    </div>
  );
}

const TIER_NAMES = ["冰点", "低迷", "中性", "活跃", "高潮"];

/** 开仓判定：情绪指数、多空日、开仓打分、绝对规则、风险档。都是把已经发生的读数按固定公式折成分数，不经模型 */
function GateSection({ gate, indicators, catalog, errors, onGate }: {
  gate: GateForm; indicators: readonly Indicator[]; catalog: Catalog; errors: readonly TacticError[]; onGate: (g: GateForm) => void;
}) {
  const sub = "mt-3 text-caption font-semibold text-2";
  return (
    <section className="tc-section" aria-label="开仓判定">
      <div className="tc-section-head">
        <h4 className="text-body font-semibold text-1">开仓判定</h4>
        <span className="text-caption text-3">每天收盘后把当天的大盘读数按固定公式折成情绪指数、多空日、开仓打分和风险档</span>
      </div>
      {!gate.editable ? <p className="text-caption text-3">开仓判定的默认配置这次没读到，这一块先不能改；{gate.raw ? "原来配的保持不变。" : "这个模式没有配。"}</p> : <>
        <Row label="这个模式" errors={errors.filter((e) => e.path === "open_gate").map((e) => e.message)}>
          <Switch on={gate.on} onChange={(v) => onGate({ ...gate, on: v })}><span className="text-caption text-2">{gate.on ? "自己配公式" : "不配"}</span></Switch>
          <span className="text-caption text-3">{gate.on ? "下面的权重和阈值可以改；没改过的部分跟默认公式走" : "账本和次日计划里的开仓读数按默认公式算，只列出来，不影响开仓"}</span>
        </Row>
        {gate.on && <>
          <Row label="高风险时" errors={gateErrors(errors, "open_gate.enforce")}>
            <SegmentedToggle label="高风险时" value={gate.enforce ? "y" : "n"} options={[{ key: "n", label: "只列读数" }, { key: "y", label: "下一个交易日不开新仓" }]} onChange={(v) => onGate({ ...gate, enforce: v === "y" })} />
            <span className="text-caption text-3">{gate.enforce ? "只拦新开仓，已有持仓照各战法的卖点走；在模式回测和账本里生效" : "不影响回测和账本"}</span>
          </Row>
          <Row label="风险档" errors={gateErrors(errors, "open_gate.risk")}>
            <span className="text-caption text-3">开仓打分 ≥</span>
            <Input size="sm" className="num w-14" inputMode="decimal" aria-label="低风险：开仓打分不低于" value={gate.low_min} onChange={(e) => onGate({ ...gate, low_min: e.target.value })} />
            <span className="text-caption text-3">记低风险，≤</span>
            <Input size="sm" className="num w-14" inputMode="decimal" aria-label="高风险：开仓打分不高于" value={gate.high_max} onChange={(e) => onGate({ ...gate, high_max: e.target.value })} />
            <span className="text-caption text-3">记高风险，中间是中风险；绝对规则触发直接记高风险</span>
          </Row>

          <h5 className={sub}>情绪指数（0 到 100）</h5>
          <GateItems title="情绪指数" items={gate.emotion} base="open_gate.emotion.items" indicators={indicators} catalog={catalog} errors={errors} onChange={(emotion) => onGate({ ...gate, emotion })} />
          <Row label="五档分界" errors={gateErrors(errors, "open_gate.emotion.tiers")}>
            {gate.tiers.map((t, i) => (
              <span key={i} className="inline-flex items-center gap-1">
                <span className="text-caption text-3">{TIER_NAMES[i]}</span>
                <Input size="sm" className="num w-12" inputMode="decimal" aria-label={`${TIER_NAMES[i]}和${TIER_NAMES[i + 1]}的分界`} value={t} onChange={(e) => onGate({ ...gate, tiers: gate.tiers.map((x, j) => (j === i ? e.target.value : x)) })} />
              </span>
            ))}
            <span className="text-caption text-3">{TIER_NAMES[4]}</span>
          </Row>

          <h5 className={sub}>多空日</h5>
          <CondList items={gate.criteria} base="open_gate.long_short.criteria" layer="market" max={GATE_MAX_ITEMS} indicators={indicators} catalog={catalog} errors={errors} empty="还没有判据，至少要一条。"
            only={gateRuleOnly} ops={GATE_OPS} plain addText="加一条判据" onChange={(criteria) => onGate({ ...gate, criteria })} />
          <Row label="判定" errors={[...errors.filter((e) => e.path === "open_gate.long_short" || e.path === "open_gate.long_short.criteria").map((e) => e.message)]}>
            <span className="text-caption text-3">满足</span>
            <Input size="sm" className="num w-12" inputMode="numeric" aria-label="多头日：至少满足几条" value={gate.long_min} onChange={(e) => onGate({ ...gate, long_min: e.target.value })} />
            <span className="text-caption text-3">条以上记多头日，</span>
            <Input size="sm" className="num w-12" inputMode="numeric" aria-label="空头日：至多满足几条" value={gate.short_max} onChange={(e) => onGate({ ...gate, short_max: e.target.value })} />
            <span className="text-caption text-3">条以下记空头日，中间是中性日</span>
          </Row>

          <h5 className={sub}>开仓打分（0 到 100）</h5>
          <GateItems title="开仓打分" items={gate.score} base="open_gate.score.items" indicators={indicators} catalog={catalog} errors={errors} onChange={(score) => onGate({ ...gate, score })} />

          <h5 className={sub}>绝对规则（任一条满足就记高风险）</h5>
          <CondList items={gate.rules} base="open_gate.rules" layer="market" max={GATE_MAX_ITEMS} indicators={indicators} catalog={catalog} errors={errors} empty="没有绝对规则。"
            only={gateRuleOnly} ops={GATE_OPS} plain addText="加一条规则" onChange={(rules) => onGate({ ...gate, rules })} />
          <Errors items={errors.filter((e) => e.path === "open_gate.rules").map((e) => e.message)} />
        </>}
        <p className="mt-2 text-micro leading-5 text-3">{GATE_STATEMENT}。</p>
      </>}
    </section>
  );
}

const RemoveButton = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <button type="button" onClick={onClick} aria-label={label} title="删掉" className="rounded p-1 text-3 hover:bg-layer hover:text-1"><X className="h-3.5 w-3.5" strokeWidth={1.75} /></button>
);

export interface ModeEditorFormProps {
  form: ModeForm;
  indicators: readonly Indicator[];
  tactics: readonly MyTactic[];
  presets: readonly PresetTactic[];
  errors: readonly TacticError[];
  onForm: (f: ModeForm) => void;
}

/** 同一份草稿支持单条与组合。替换引用保留该位置的分配、条件和顺序，增删只作用于明确选择的条目。 */
export function QuickModeForm({ form, tactics, presets, indicators, errors, onForm, fromTactic, ...money }: ModeEditorFormProps & CapitalProps & { fromTactic?: boolean }) {
  const catalog = useMemo(() => catalogOf(indicators), [indicators]);
  const strategies = form.strategies;
  const first = strategies[0];
  const options = (ref: StrategyForm["ref"]) => {
    const choices = refChoices(tactics, presets, ref);
    return [...choices.mine, ...choices.presets].filter(c => modeSource(c.ref, tactics, presets)
      && (c.key === refKey(ref) || !strategies.some(s => refKey(s.ref) === c.key)));
  };
  const additional = options(null);
  const multiple = strategies.length > 1;
  const advanced = multiple || form.tiers.length || form.risk.length || form.gate.on || form.themeLimited
    || form.max_turnover_pct?.trim() || (first && (!first.enabled || first.gateMode !== "always" || !first.pickAuto || Number(first.reserve) > 0));
  const cap = Number(form.max_per_stock);
  const active = strategies.filter(s => s.enabled && modeSource(s.ref, tactics, presets));
  const selected = first && modeSource(first.ref, tactics, presets);
  return <div className="tc-quick">
    <Errors items={[...new Set(errors.map(e => e.message))]} />
    <section>
      <h3>{multiple ? "组合战法" : "选一条战法"} <small>选哪些股票、何时买卖</small></h3>
      {multiple && <p>已选 {strategies.length} 条战法，{form.take_order === "by_order" ? "按顺序优先选股" : "各条轮流选一只"}，同一只股票只算一次。</p>}
      <div className="tc-strategy-list">
        {strategies.map((s, i) => {
          const source = modeSource(s.ref, tactics, presets);
          const refs = options(s.ref);
          const name = source?.tactic.name || `第 ${i + 1} 条战法`;
          const plan = s.lotEqual ? "按名额等分" : `每只计划 ${percent(Number(s.lot))}` + (Number(s.lot) > cap ? ` · 单只上限 ${percent(cap)}` : "");
          return <div key={s.key}>
            <div className="tc-strategy">
              {multiple && <span className="tc-strategy-index">{i + 1}</span>}
              <label><span className="sr-only">{multiple ? `第 ${i + 1} 条战法` : "使用的战法"}</span>
                <Select block value={source ? refKey(s.ref) : ""} onChange={e => {
                  const hit = refs.find(c => c.key === e.target.value);
                  if (hit) onForm({ ...form, strategies: strategies.map(x => x === s ? { ...x, ref: hit.ref } : x) });
                }}>
                  {!source && <option value="">请选择可用战法</option>}
                  {refs.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
                </Select>
              </label>
              {multiple && <>
                <MoveButtons name={name} first={!i} last={i === strategies.length - 1} onMove={d => onForm({ ...form, strategies: moved(strategies, i, d) })} />
                <RemoveButton label={`从模式移除${name}`} onClick={() => onForm({ ...form, strategies: strategies.filter(x => x !== s) })} />
              </>}
            </div>
            {source ? <>
              <details>
                <summary>{!s.enabled ? "已停用" : `${plan} · 每天最多选 ${Math.min(source.tactic.rank.top, s.pickAuto ? Infinity : Number(s.pickCap), Number(form.pick_cap))} 只`} · 查看规则</summary>
                <dl className="tc-quick-summary mt-2">{draftSummary(astToForm(source.tactic), catalog, true).map(([label, text]) => <div key={label}><dt>{label}</dt><dd>{text}</dd></div>)}</dl>
                {source.preset?.experimental && <p className="tc-compact mt-1 text-3">{source.preset.note}</p>}
              </details>
            </> : <Notice>这条战法未启用或版本不可用，请更换战法。</Notice>}
          </div>;
        })}
      </div>
      {strategies.length < MODE_MAX_STRATEGIES && additional.length > 0 && <div className="tc-optional">
        <Select size="sm" aria-label="添加战法到模式" value="" onChange={e => {
          const hit = additional.find(c => c.key === e.target.value);
          if (hit) onForm({ ...form, strategies: [...strategies, newStrategy(hit.ref)] });
        }}>
          <option value="" disabled>{strategies.length ? "＋ 再加一条战法（可选）" : "＋ 选择战法"}</option>
          {additional.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
        </Select>
      </div>}
      {!strategies.length && !additional.length && <Notice>暂无可用战法。请在「我的」中启用战法，或检查预设是否加载成功。</Notice>}
    </section>
    <section>
      <h3>设置模拟仓位 <small>资金和名额由模式分配</small></h3>
      {fromTactic && !multiple && selected && <div className="tc-comparison">
        <span><b>战法验证</b>每日最多新买入 {dailyAllowance(selected.tactic.default_hold)}，按委托均分</span>
        <span><b>模式回测</b>按下方资金、名额和比例模拟</span>
      </div>}
      <ModeAllocation form={form} active={active} onForm={onForm} {...money} />
    </section>
    <section>
      <h3>确认模式 <small>{multiple ? "多条战法共用一个账户" : "一条战法就能运行"}</small></h3>
      <div className="tc-quick-fields">
        <label className="tc-wide">模式名称
          <Input block maxLength={40} placeholder="为模式取个名字，最多 40 字" value={form.name} onChange={e => onForm({ ...form, name: e.target.value })} />
        </label>
      </div>
      <p className="tc-compact">本次按账户仓位模拟，收益可能与单条战法不同。</p>
      {advanced ? <p className="tc-compact">已保留「完整设置」中的其他规则。</p> : selected && <details className="tc-cap">
        <summary>查看每日候选和买卖安排</summary>
        <dl className="tc-quick-summary mt-2">
          <div><dt>每日候选</dt><dd>按战法排序取前 {Math.min(selected.tactic.rank.top, Number(form.pick_cap))} 只，有空位才买</dd></div>
          <div><dt>模拟买卖</dt><dd>下一交易日{{ open: "开盘", close: "收盘", intraday: "盘中满足条件的下一分钟" }[selected.tactic.fill.at]}尝试买入。{selected.tactic.exits?.length ? "触发卖点或" : ""}持有满 {selected.tactic.default_hold} 个交易日时尝试卖出。</dd></div>
          <div><dt>额外限制</dt><dd>未另设账户风控。需要时可在「完整设置」添加。</dd></div>
        </dl>
      </details>}
      <p className="tc-compact text-3">{MODE_FOOTNOTE}。</p>
    </section>
  </div>;
}

/** 只读取表单里的配置数量。点节点定位相应规则，不触发计算或保存。 */
function RuleIndex({ form }: { form: ModeForm }) {
  const steps = [
    ["战法分配", "战法", form.strategies.filter(s => s.ref && s.enabled).length + " 条启用"],
    ["仓位档位", "仓位", form.tiers.length ? form.tiers.length + " 个条件档" : "默认档"],
    ["名额", "名额", "持有上限"],
    ["候选", "候选", form.take_order === "round_robin" ? "轮流" : "按顺序"],
    ["风控规则", "风控", form.risk.length + " 条"],
    ["开仓判定", "判定", form.gate.editable ? form.gate.on && form.gate.enforce ? "拦高风险" : "只列读数" : "只读"],
  ] as const;
  return (
    <nav className="tc-rule-index" aria-label="跳转到模式规则">
      {steps.map(([target, title, detail]) => (
        <button key={target} type="button" aria-label={target + " · " + detail} onClick={(event) => {
          const section = event.currentTarget.closest("nav")?.parentElement?.querySelector<HTMLElement>('section[aria-label="' + target + '"]');
          if (!section) return;
          section.tabIndex = -1;
          section.focus({ preventScroll: true });
          section.scrollIntoView({ block: "start", inline: "nearest" });
        }}>
          <strong>{title}</strong><span>{detail}</span>
        </button>
      ))}
    </nav>
  );
}

/** 抽屉里的表单本体（不含外壳和保存按钮），测试直接渲染它 */
export function ModeEditorForm({ form, indicators, tactics, presets, errors, onForm }: ModeEditorFormProps) {
  const catalog = useMemo(() => catalogOf(indicators), [indicators]);
  const loose = looseModeErrors(errors);
  const setStrategy = (i: number, next: StrategyForm) => onForm({ ...form, strategies: form.strategies.map((s, j) => (j === i ? next : s)) });
  const setTier = (i: number, next: TierForm) => onForm({ ...form, tiers: form.tiers.map((t, j) => (j === i ? next : t)) });
  const setRisk = (i: number, next: RiskForm) => onForm({ ...form, risk: form.risk.map((r, j) => (j === i ? next : r)) });
  const used = new Set(form.strategies.map(s => refKey(s.ref)));
  const firstChoice = firstModeRef(tactics.filter(t => !used.has(`tactic:${t.id}@${t.version}`)), presets.filter(p => !used.has(`preset:${p.id}`)));
  const reserved = form.strategies.reduce((sum, s) => sum + (s.enabled && Number.isFinite(Number(s.reserve)) ? Number(s.reserve) : 0), 0);
  const drawdown = form.risk.some((r) => r.conditions.some((c) => c.ind === "acct_drawdown_pct"));
  return (
    <div>
      <RuleIndex form={form} />
      {errors.length > 0 && <Notice tone="error" role="alert" className="mt-3 text-caption text-2">有 {errors.length} 处没通过校验，已标在对应位置，改完再保存。</Notice>}
      {loose.length > 0 && <Errors items={loose.map((e) => (e.path ? `${e.path}：${e.message}` : e.message))} />}

      <section className="tc-section" aria-label="基本信息">
        <div className="tc-section-head"><h4 className="text-body font-semibold text-1">基本信息</h4></div>
        <Row label="名称" errors={errorsAt(errors, "name")}>
          <Input size="sm" className="w-64" maxLength={40} aria-label="模式名称" placeholder="最多 40 字" value={form.name} onChange={(e) => onForm({ ...form, name: e.target.value })} />
        </Row>
      </section>

      <section className="tc-section" aria-label="战法分配">
        <div className="tc-section-head">
          <h4 className="text-body font-semibold text-1">战法分配</h4><span className="num text-caption text-3">{form.strategies.length}/{MODE_MAX_STRATEGIES}</span>
          <span className="text-caption text-3">按从上到下的顺序取票；卖点和最长持有按每条战法自己的规则</span>
        </div>
        {form.strategies.map((s, i) => {
          const base = `strategies[${i}]`;
          const choices = refChoices(tactics, presets, s.ref);
          const name = [...choices.mine, ...choices.presets].find((c) => c.key === refKey(s.ref))?.label ?? `第 ${i + 1} 条`;
          return (
            <div key={s.key} className="tc-cond-wrap py-2" role="group" aria-label={`战法 ${i + 1}`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="num w-5 shrink-0 text-caption text-3">{i + 1}</span>
                <Select size="sm" aria-label={`第 ${i + 1} 条用哪条战法`} className="max-w-[16rem]" value={refKey(s.ref)}
                  onChange={(e) => { const hit = [...choices.mine, ...choices.presets].find((c) => c.key === e.target.value); if (hit) setStrategy(i, { ...s, ref: hit.ref }); }}>
                  {!s.ref && <option value="">选一条战法</option>}
                  {choices.mine.length > 0 && <optgroup label="我的战法">{choices.mine.map((c) => <option key={c.key} value={c.key} disabled={c.disabled}>{c.label}</option>)}</optgroup>}
                  {choices.presets.length > 0 && <optgroup label="预设">{choices.presets.map((c) => <option key={c.key} value={c.key} disabled={c.disabled}>{c.label}</option>)}</optgroup>}
                </Select>
                <Switch on={s.enabled} onChange={(v) => setStrategy(i, { ...s, enabled: v })}><span className="text-caption text-2">{s.enabled ? "启用" : "不启用"}</span></Switch>
                <span className="ml-auto inline-flex items-center gap-1">
                  <MoveButtons name={name} first={i === 0} last={i === form.strategies.length - 1} onMove={(d) => onForm({ ...form, strategies: moved(form.strategies, i, d) })} />
                  <RemoveButton label={`移除战法：${name}`} onClick={() => onForm({ ...form, strategies: form.strategies.filter((x) => x.key !== s.key) })} />
                </span>
              </div>
              <div className="mt-1 pl-7">
                <Row label="每天最多候选" errors={errorsAt(errors, `${base}.pick_cap`)}>
                  <SegmentedToggle label={`${name}：每天最多候选`} value={s.pickAuto ? "auto" : "n"} options={[{ key: "auto", label: "按战法自己的" }, { key: "n", label: "指定" }]} onChange={(v) => setStrategy(i, { ...s, pickAuto: v === "auto", pickCap: s.pickCap || "3" })} />
                  {!s.pickAuto && <><Input size="sm" className="num w-14" inputMode="numeric" aria-label={`${name}：每天最多几只候选`} value={s.pickCap} onChange={(e) => setStrategy(i, { ...s, pickCap: e.target.value })} /><span className="text-caption text-3">只</span></>}
                </Row>
                <Row label="每只" errors={errorsAt(errors, `${base}.lot`)}>
                  <SegmentedToggle label={`${name}：每只买多少`} value={s.lotEqual ? "equal" : "n"} options={[{ key: "equal", label: "等分" }, { key: "n", label: "指定几成" }]} onChange={(v) => setStrategy(i, { ...s, lotEqual: v === "equal" })} />
                  {s.lotEqual ? <span className="text-caption text-3">当天仓位上限 ÷ 最多持有只数</span>
                    : <><Input size="sm" className="num w-14" inputMode="decimal" aria-label={`${name}：每只几成`} value={s.lot} onChange={(e) => setStrategy(i, { ...s, lot: e.target.value })} /><span className="text-caption text-3">成</span></>}
                </Row>
                <Row label="预留" errors={errorsAt(errors, `${base}.reserve`)}>
                  <Input size="sm" className="num w-14" inputMode="decimal" aria-label={`${name}：预留几成`} value={s.reserve} onChange={(e) => setStrategy(i, { ...s, reserve: e.target.value })} />
                  <span className="text-caption text-3">成（留给这条战法、别的战法不能占；0 = 不预留）</span>
                </Row>
                <Row label="启用条件" errors={errorsAt(errors, `${base}.gate`)}>
                  <SegmentedToggle label={`${name}：启用条件`} value={s.gateMode} options={[{ key: "always", label: "一直启用" }, { key: "all", label: "全部满足" }, { key: "any", label: "任一满足" }]} onChange={(v) => setStrategy(i, { ...s, gateMode: v })} />
                  <span className="text-caption text-3">{s.gateMode === "always" ? "每个交易日都参与" : "大盘层条件，当天不满足这条战法就不出候选"}</span>
                </Row>
                {s.gateMode !== "always" && <Conditions items={s.gate} base={`${base}.gate.items`} layer="market" indicators={indicators} catalog={catalog} errors={errors} empty="还没有条件。" onChange={(gate) => setStrategy(i, { ...s, gate })} />}
                <Errors items={blockErrors(errors, base, ["pick_cap", "lot", "reserve", "gate"])} />
              </div>
            </div>
          );
        })}
        {!form.strategies.length && <p className="text-caption text-3">还没有战法。至少要有一条启用的。</p>}
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          {form.strategies.length >= MODE_MAX_STRATEGIES ? <span className="text-caption text-3">已到 {MODE_MAX_STRATEGIES} 条上限</span>
            : <Button size="sm" variant="ghost" icon={<Plus />} disabled={!firstChoice} title={firstChoice ? undefined : "没有其他可添加的战法"} onClick={() => onForm({ ...form, strategies: [...form.strategies, newStrategy(firstChoice)] })}>加一条战法</Button>}
          {reserved > 0 && <span className="num text-caption text-3">预留合计 {reserved} 成</span>}
        </div>
        <Errors items={errorsAt(errors, "strategies")} />
      </section>

      <section className="tc-section" aria-label="仓位档位">
        <div className="tc-section-head">
          <h4 className="text-body font-semibold text-1">仓位档位</h4><span className="num text-caption text-3">{form.tiers.length}/{MODE_MAX_TIERS}</span>
          <span className="text-caption text-3">每天收盘后从上往下判，先满足的一档是明天的仓位上限；「成」= 总资产的十分之一</span>
        </div>
        {form.tiers.map((t, i) => {
          const base = `tiers[${i}]`;
          return (
            <div key={t.key} className="tc-cond-wrap py-2" role="group" aria-label={`第 ${i + 1} 档`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-caption text-2">第 {i + 1} 档 · 全部满足时仓位上限</span>
                <Input size="sm" className="num w-14" inputMode="decimal" aria-label={`第 ${i + 1} 档的仓位（成）`} value={t.weight} onChange={(e) => setTier(i, { ...t, weight: e.target.value })} />
                <span className="text-caption text-3">成（0 = 空仓）</span>
                <span className="ml-auto inline-flex items-center gap-1">
                  <MoveButtons name={`第 ${i + 1} 档`} first={i === 0} last={i === form.tiers.length - 1} onMove={(d) => onForm({ ...form, tiers: moved(form.tiers, i, d) })} />
                  <RemoveButton label={`删掉第 ${i + 1} 档`} onClick={() => onForm({ ...form, tiers: form.tiers.filter((x) => x.key !== t.key) })} />
                </span>
              </div>
              <Errors items={errorsAt(errors, `${base}.weight`)} />
              <div className="pl-3"><Conditions items={t.conditions} base={`${base}.conditions`} layer="market" indicators={indicators} catalog={catalog} errors={errors} empty="还没有条件，这一档至少要一条大盘层条件。" onChange={(conditions) => setTier(i, { ...t, conditions })} /></div>
              <Errors items={blockErrors(errors, base, ["weight", "conditions"])} />
            </div>
          );
        })}
        <Row label="默认档" errors={errorsAt(errors, "default_tier")}>
          <Input size="sm" className="num w-14" inputMode="decimal" aria-label="默认仓位（成）" value={form.default_tier} onChange={(e) => onForm({ ...form, default_tier: e.target.value })} />
          <span className="text-caption text-3">成（上面各档都不满足时用它）</span>
        </Row>
        <div className="mt-1.5">
          {form.tiers.length >= MODE_MAX_TIERS ? <span className="text-caption text-3">已到 {MODE_MAX_TIERS} 档上限</span>
            : <Button size="sm" variant="ghost" icon={<Plus />} onClick={() => onForm({ ...form, tiers: [...form.tiers, newTier()] })}>加一档</Button>}
        </div>
        <Errors items={errorsAt(errors, "tiers")} />
      </section>

      <section className="tc-section" aria-label="名额">
        <div className="tc-section-head"><h4 className="text-body font-semibold text-1">名额</h4></div>
        <Row label="最多持有" errors={errorsAt(errors, "max_holdings")}>
          <Input size="sm" className="num w-14" inputMode="numeric" aria-label="最多同时持有几只" value={form.max_holdings} onChange={(e) => onForm({ ...form, max_holdings: e.target.value })} />
          <span className="text-caption text-3">只（1 到 50）</span>
        </Row>
        <Row label="单票上限" errors={errorsAt(errors, "max_per_stock")}>
          <Input size="sm" className="num w-14" inputMode="decimal" aria-label="单票上限（成）" value={form.max_per_stock} onChange={(e) => onForm({ ...form, max_per_stock: e.target.value })} />
          <span className="text-caption text-3">成</span>
        </Row>
        <Row label="流动性上限" errors={errorsAt(errors, "max_turnover_pct")}>
          <Input size="sm" className="num w-20" inputMode="decimal" placeholder="不限制" aria-label="单次买入占前日成交额上限（%）"
            value={form.max_turnover_pct ?? ""} onChange={(e) => onForm({ ...form, max_turnover_pct: e.target.value })} />
          <span className="text-caption text-3">% · 前日成交额占比，超限缩量，缺数据暂停该笔</span>
        </Row>
        <Row label="同题材上限" errors={errorsAt(errors, "max_per_theme")}>
          <SegmentedToggle label="同题材上限" value={form.themeLimited ? "y" : "n"} options={[{ key: "n", label: "不限" }, { key: "y", label: "限制" }]} onChange={(v) => onForm({ ...form, themeLimited: v === "y" })} />
          {form.themeLimited && <><Input size="sm" className="num w-14" inputMode="numeric" aria-label="同题材最多几只" value={form.max_per_theme} onChange={(e) => onForm({ ...form, max_per_theme: e.target.value })} /><span className="text-caption text-3">只</span></>}
        </Row>
        {form.themeLimited && <p className="mt-1 text-micro leading-5 text-3">{THEME_LIMIT_NOTE}</p>}
      </section>

      <section className="tc-section" aria-label="候选">
        <div className="tc-section-head"><h4 className="text-body font-semibold text-1">候选</h4></div>
        <Row label="模式候选上限" errors={errorsAt(errors, "pick_cap")}>
          <Input size="sm" className="num w-14" inputMode="numeric" aria-label="模式每天候选上限" value={form.pick_cap} onChange={(e) => onForm({ ...form, pick_cap: e.target.value })} />
          <span className="text-caption text-3">只（各战法的候选合起来，每天最多这么多）</span>
        </Row>
        <Row label="取票方式" errors={errorsAt(errors, "take_order")}>
          <SegmentedToggle label="取票方式" value={form.take_order} options={[{ key: "by_order", label: "按战法顺序" }, { key: "round_robin", label: "各战法轮流" }]} onChange={(v) => onForm({ ...form, take_order: v })} />
          <span className="text-caption text-3">{form.take_order === "by_order" ? "先取完第 1 条的，再取第 2 条的" : "每条战法轮流各取一只"}；几条战法选中同一只只算一次</span>
        </Row>
      </section>

      <section className="tc-section" aria-label="风控规则">
        <div className="tc-section-head">
          <h4 className="text-body font-semibold text-1">风控规则</h4><span className="num text-caption text-3">{form.risk.length}/{MODE_MAX_RISK}</span>
          <span className="text-caption text-3">收盘后判的下一个交易日执行；盘中判的在选定时刻按当时的价格估算账户读数，当场执行</span>
        </div>
        {form.risk.map((r, i) => {
          const base = `risk[${i}]`;
          return (
            <div key={r.key} className="tc-cond-wrap py-2" role="group" aria-label={`风控 ${i + 1}`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-caption text-2">风控 {i + 1}</span>
                <SegmentedToggle label={`风控 ${i + 1} 的判定时点`} value={r.when} options={[{ key: "close", label: "收盘后判" }, { key: "intraday", label: "盘中判" }]}
                  onChange={(when) => setRisk(i, { ...r, when, ...(when === "intraday" && r.action === "sell_matched" ? { action: "no_new" as RiskAction, value: "1" } : {}) })} />
                {r.when === "intraday" && <label className="inline-flex items-center gap-1 text-caption text-3">判定时点
                  <Input size="sm" type="time" className="num w-24" min="09:31" max="14:55" aria-label={`风控 ${i + 1} 的判定时点（09:31 到 14:55）`} value={r.at} onChange={(e) => setRisk(i, { ...r, at: e.target.value })} />
                </label>}
                <span className="text-caption text-3">全部满足时</span>
                <Select size="sm" aria-label={`风控 ${i + 1} 的动作`} value={r.action} onChange={(e) => { const action = e.target.value as RiskAction; setRisk(i, { ...r, action, value: action === "no_new" ? "1" : action === "reduce_to" ? "3" : "" }); }}>
                  {riskActions(r.when).map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
                </Select>
                {r.action === "no_new" && <><Input size="sm" className="num w-14" inputMode="numeric" aria-label={`风控 ${i + 1}：不开新仓几个交易日`} value={r.value} onChange={(e) => setRisk(i, { ...r, value: e.target.value })} /><span className="text-caption text-3">个交易日（1 到 20）</span></>}
                {r.action === "reduce_to" && <><Input size="sm" className="num w-14" inputMode="decimal" aria-label={`风控 ${i + 1}：减仓到几成`} value={r.value} onChange={(e) => setRisk(i, { ...r, value: e.target.value })} /><span className="text-caption text-3">成</span></>}
                <span className="ml-auto"><RemoveButton label={`删掉风控 ${i + 1}`} onClick={() => onForm({ ...form, risk: form.risk.filter((x) => x.key !== r.key) })} /></span>
              </div>
              <p className="text-micro leading-5 text-3">{r.when === "intraday"
                ? "盘中只能用四个账户读数（持仓只数、仓位、当日盈亏、回撤），按开盘前持仓和对应分钟价估算，不含当日买卖。缺少必要行情时，暂停该时点之后的新仓。"
                : r.action === "sell_matched" ? "逐只持仓判：大盘层、账户层条件对所有持仓相同，持仓层条件各算各的；满足的那几只下一个交易日开盘卖。至少要一条持仓层条件。"
                  : "可以用大盘层和账户层条件；持仓层条件只配「卖出满足条件的持仓」。"}</p>
              <Errors items={[...errorsAt(errors, `${base}.value`), ...errorsAt(errors, `${base}.action`), ...errorsAt(errors, `${base}.at`), ...errorsAt(errors, `${base}.when`)]} />
              <div className="pl-3"><Conditions items={r.conditions} base={`${base}.conditions`} layer={riskLayers(r.when)} only={riskOnly(r.when)} indicators={indicators} catalog={catalog} errors={errors}
                empty={r.when === "intraday" ? "还没有条件，至少要一条账户读数条件。" : "还没有条件，至少要一条大盘层、账户层或持仓层条件。"} onChange={(conditions) => setRisk(i, { ...r, conditions })} /></div>
              <Errors items={blockErrors(errors, base, ["value", "action", "conditions", "at", "when"])} />
            </div>
          );
        })}
        {!form.risk.length && <p className="text-caption text-3">没有风控规则。</p>}
        <div className="mt-1.5">
          {form.risk.length >= MODE_MAX_RISK ? <span className="text-caption text-3">已到 {MODE_MAX_RISK} 条上限</span>
            : <Button size="sm" variant="ghost" icon={<Plus />} onClick={() => onForm({ ...form, risk: [...form.risk, newRisk()] })}>加一条风控</Button>}
        </div>
        {drawdown ? <Notice className="mt-2 text-caption leading-5 text-2">{RISK_TRAP_NOTE}</Notice> : <p className="mt-2 text-micro leading-5 text-3">{RISK_TRAP_NOTE}</p>}
        <Errors items={errorsAt(errors, "risk")} />
      </section>

      <GateSection gate={form.gate} indicators={indicators} catalog={catalog} errors={errors} onGate={(gate) => onForm({ ...form, gate })} />
    </div>
  );
}

export interface ModeEditorProps {
  desk?: {
    view:TacticsView; firstToggle?:StrategyRef; overlay:boolean;
    inspect:(ref:StrategyRef)=>void; open:(action:DeckAction)=>void; expanded?:boolean;
    render:(panel:ReactNode,refs:StrategyRef[],toggle:(ref:StrategyRef)=>void,busy:boolean,draftName:string)=>ReactNode;
  };
  title: string;
  /** 新建时是 0 */
  version: number;
  initial: ModeSpec;
  indicators: readonly Indicator[];
  tactics: readonly MyTactic[];
  presets: readonly PresetTactic[];
  /** 这个模式正在记账：保存后账本会从开始记账日重算 */
  booking?: boolean;
  /** 战法带入的草稿显示两种资金口径。 */
  fromTactic?: boolean;
  /** 给已有模式带入一条战法。initial 已是新草稿，需与原模式比较。 */
  addedTactic?: string;
  onRunOnly?: (next: ModeRunSettings) => Promise<void>;
  /** 开仓判定的默认配置（服务端视图里带着）；没读到就只读 */
  gateDefault?: OpenGateConfig | null;
  /** 保存：返回校验错误（空数组 = 存好了，由上层关抽屉） */
  onSave: (mode: ModeSpec, settings: ModeRunSettings, runNow: boolean) => Promise<TacticError[]>;
  settings?: ModeRunSettings;
  panel?: PanelStatus | null;
  hide?: boolean;
  onClose: () => void;
}

export function ModeEditor({ desk, title, version, initial, indicators, tactics, presets: allPresets, booking, fromTactic, addedTactic, onRunOnly, gateDefault, settings = DEFAULT_MODE_RUN_SETTINGS, panel, hide, onSave, onClose }: ModeEditorProps) {
  // refChoices 和 firstModeRef 隐藏未引用的旧预设。仍保留原版定义，供战法库带入的引用校验。
  const presets = useMemo(() => [
    ...comparisonRows(allPresets).map(row => row.preset), ...allPresets.filter(p => p.archived),
  ], [allPresets]);
  const privacy = usePrivacyMode().on;
  const [run, setRun] = useState(settings);
  const [capital, setCapital] = useState(String(settings.capital));
  const moneyProps = { capital, hide: hide ?? privacy, onCapital: version && !onRunOnly && !addedTactic ? undefined : setCapital };
  const invalidAmount = !validCapital(capital);
  const blocked = runBlocker(run, panel);
  const catalog = useMemo(() => catalogOf(indicators), [indicators]);
  const [start] = useState(() => {
    const draft = specToForm(initial, gateDefault);
    if (desk || version || draft.strategies.length) return draft;
    const ref = firstModeRef(tactics, presets);
    return ref ? { ...draft, name: draft.name || modeSource(ref, tactics, presets)!.name, strategies: [newStrategy(ref)] } : draft;
  });
  const named = (previous:ModeForm,next:ModeForm) => {
    const before = previous.strategies[0]?.ref ?? null, after = next.strategies[0]?.ref ?? null;
    if (!version && before !== after && next.name === (modeSource(before,tactics,presets)?.name ?? "")) {
      return { ...next, name:modeSource(after,tactics,presets)?.name ?? "" };
    }
    return next;
  };
  const [form, setForm] = useState<ModeForm>(()=>desk?.firstToggle ? named(start,toggleCard(start,desk.firstToggle)) : start);
  const [expanded, setExpanded] = useState(desk?.expanded ?? !start.strategies.length);
  const [slots, setSlots] = useState(form.strategies);
  const [tab, setTab] = useState<"quick" | "full">("quick");
  const body = useRef<HTMLDivElement>(null);
  const [errors, setErrors] = useState<TacticError[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const [asking, setAsking] = useState(false);
  // appendStrategy 将新引用放在末尾。移除它后可回到未修改状态，避免无意重算账本。
  const original = addedTactic ? { ...start, strategies: start.strategies.slice(0, -1) } : start;
  const addedRef = addedTactic && start.strategies.at(-1)?.ref;
  const dirty = modeDirty(original, form, catalog, gateDefault);
  const unsaved = dirty || capital !== String(settings.capital) || JSON.stringify(run) !== JSON.stringify(settings);
  const runOnly = !!version && !dirty && !!onRunOnly;
  const canStart = form.strategies.some(s => s.enabled && modeSource(s.ref, tactics, presets));
  const onForm = (next: ModeForm) => {
    // 暂时取消的条目仍占据原顺位。调序只改可见条目，新添加的排在最后。
    if (desk && next.strategies !== form.strategies) {
      const visible = new Set(next.strategies.map(s => s.key));
      const rows = [...next.strategies];
      setSlots([...slots.map(s => visible.has(s.key) ? rows.shift()! : s), ...rows]);
    }
    setForm(named(form,next));
    setFailed("");
  };
  const tryClose = () => { if (unsaved && !busy) setAsking(true); else if (!busy) onClose(); };
  const closeRef = useRef(tryClose);
  closeRef.current = desk?.overlay ? () => {} : tryClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !isImeComposing(e)) closeRef.current(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (!body.current || !errors.length) return;
    const field = body.current.querySelector<HTMLElement>("[data-field-error]");
    if (!field) { body.current.scrollTop = 0; return; }
    field.focus({ preventScroll: true });
    field.scrollIntoView({ block: "center" });
  }, [errors]);
  const save = async (runNow: boolean) => {
    if (busy) return;
    setBusy(true); setFailed(""); setAsking(false);
    try {
      const settings = { ...run, capital: Number(capital) };
      if (runOnly && runNow) return await onRunOnly(settings);
      const issues = await onSave(formToSpec(form, catalog, gateDefault), settings, runNow);
      if (issues.some(e => !["name", "max_holdings", "default_tier"].includes(e.path))) setTab("full");
      setErrors(issues);
    }
    catch (e) { setFailed(e instanceof Error ? e.message : "没存上"); }
    finally { setBusy(false); }
  };
  if (desk) {
    const enabled = form.strategies.filter(s => s.enabled);
    const unavailable = enabled.some(s=>!modeSource(s.ref,tactics,presets));
    const invalid = !canStart || !form.name.trim() || invalidAmount || unavailable ||
      !Number.isInteger(Number(form.max_holdings)) || Number(form.max_holdings)<1 || Number(form.max_holdings)>50 ||
      enabled.reduce((n,s)=>n+Number(s.reserve),0)>10.000000001;
    const refs = form.strategies.flatMap(s => s.ref ? [s.ref] : []);
    const toggle = (ref: StrategyRef) => {
      const same = (s: StrategyForm) => refKey(s.ref) === refKey(ref);
      if (form.strategies.some(same) || !slots.some(same)) {
        onForm(toggleCard(form, ref));
        return;
      }
      // 保留原版本、预留仓位与启动条件。同一版本占多个位置时按原顺序恢复。
      const visible = new Set(form.strategies.map(s => s.key));
      let remaining = MODE_MAX_STRATEGIES - visible.size;
      const strategies = slots.filter(s => visible.has(s.key) || (same(s) && remaining-- > 0));
      onForm({ ...form, strategies });
    };
    const picker = <StrategyPicker view={desk.view} refs={refs} onToggle={toggle} open={desk.open}
      previousRefs={slots.flatMap(s => s.ref ? [s.ref] : [])}
      expanded={expanded} onExpand={setExpanded} busy={busy || asking}/>;
    const panelNode = <section className="td-draft" aria-label="模式草稿">
      <header className="td-title"><Layers3 size={18}/><h2>{title}</h2>
        <span>{version ? dirty ? "保存为 v"+(version+1) : "v"+version : "草稿"}</span>
        <button type="button" aria-label="关闭模式草稿" onClick={tryClose}><X size={18}/></button></header>
      <div ref={body} inert={busy || asking}>
        <div className="td-edit-head"><Tabs<"quick"|"full"> variant="segment" size="sm" value={tab} label="模式设置"
          options={[{key:"quick",label:"组合分配"},{key:"full",label:"高级规则"}]} onChange={setTab}/>
          <small>{form.tiers.length} 档择时 · {form.risk.length} 条风控</small>
        </div>
        {addedRef && form.strategies.some(s=>refKey(s.ref)===refKey(addedRef)) && <p role="status">已加入「{addedTactic}」，保存后生效。</p>}
        {tab==="quick" ? <ModeComposer form={form} picker={picker} view={desk.view} onForm={onForm} {...moneyProps} inspect={desk.inspect}/> :
          <div className="td-advanced"><ModeEditorForm form={form} indicators={indicators} tactics={tactics} presets={presets} errors={errors} onForm={onForm}/></div>}
        <ContrastPicker value={run.contrast} change={contrast=>setRun({...run,contrast})}/>
        <CreationRun settings={run} panel={panel} onChange={value=>setRun({...run,...value})}/>
      </div>
      <div className="td-confirm">
        {asking ? <><span role="alert">放弃未保存的改动？</span>
          <Button variant="danger" size="sm" onClick={onClose}>放弃改动</Button><Button size="sm" onClick={()=>setAsking(false)}>接着改</Button></> : <>
          {failed && <Notice role="alert" tone="error">{failed}</Notice>}
          {errors.length>0 && <Errors items={[...new Set(errors.map(e=>e.message))]}/>}
          {(invalidAmount || unavailable || blocked || booking) && <p role="status">{invalidAmount?"本金范围为 1 万至 10 亿元":unavailable?"请移除或停用不可用的战法":blocked ?? "保存新版本将从起始日重算模拟账本"}</p>}
          <Button size="sm" variant="ghost" disabled={busy} onClick={tryClose}>取消</Button>
          <Button size="sm" variant={blocked?"primary":"secondary"} disabled={busy || invalid || (!!version && !dirty)} onClick={()=>void save(false)}>{version?"保存为新版本":"保存模式"}</Button>
          {!blocked && <Button size="sm" variant="primary" loading={busy} disabled={busy || invalid || (!!version && !dirty && !runOnly)} onClick={()=>void save(true)}>{runOnly?"按当前设置回测":"保存并回测模式"}</Button>}
        </>}
      </div>
      <small>{MODE_FOOTNOTE}</small>
    </section>;
    return desk.render(panelNode, refs, toggle, busy || asking, form.name);
  }
  return (
    <>
      <div className="tc-scrim" onClick={tryClose} />
      <aside className="tc-drawer" role="dialog" aria-modal="true" aria-label={title}>
        <div className="tc-drawer-head">
          <h2>{title}</h2>
          <span className="num text-caption text-3">{version ? dirty ? `v${version} → 保存为 v${version + 1}` : `v${version}` : "保存为 v1"}</span>
          <button type="button" onClick={tryClose} aria-label="关上" title="关上（Esc）" className="ml-auto rounded p-1 text-3 hover:bg-layer hover:text-1"><X className="h-4 w-4" strokeWidth={1.75} /></button>
        </div>
        <div className="tc-create-switch" inert={busy || asking}>
          <Tabs<"quick" | "full"> variant="segment" size="sm" label="模式创建方式" value={tab}
            options={[{ key: "quick", label: version ? "快捷调整" : "快速创建" }, { key: "full", label: "完整设置" }]}
            onChange={next => { setTab(next); body.current?.scrollTo(0, 0); }} />
          <span>战法选股买卖 · 模式管理资金</span>
        </div>
        <div className="tc-drawer-body" ref={body} inert={busy || asking}>
          {addedRef && form.strategies.some(s => refKey(s.ref) === refKey(addedRef)) && <p className="tc-added" role="status">已将「{addedTactic}」带入草稿，保存后才生效。</p>}
          {tab === "quick"
            ? <QuickModeForm fromTactic={fromTactic} form={form} tactics={tactics} presets={presets} indicators={indicators} errors={errors} onForm={onForm} {...moneyProps} />
            : <ModeEditorForm form={form} indicators={indicators} tactics={tactics} presets={presets} errors={errors} onForm={onForm} />}
          {(!version || unsaved || onRunOnly) && <>
            {tab === "full" && <div className="tc-quick-fields mt-3"><StartCapital {...moneyProps} /></div>}
            <CreationRun settings={run} panel={panel} onChange={value => setRun({ ...run, ...value })} />
          </>}
        </div>
        <div className="tc-drawer-foot">
          {asking ? <>
            <span role="alert" className="text-caption text-1">有没保存的改动。</span>
            <Button size="sm" variant="danger" icon={<Trash2 />} onClick={onClose}>放弃改动</Button>
            <Button size="sm" onClick={() => setAsking(false)}>接着改</Button>
          </> : <>
            {!blocked && <Button variant="primary" loading={busy} disabled={invalidAmount || !canStart || !form.name.trim() || (!!version && !dirty && !runOnly)} onClick={() => void save(true)}>{runOnly ? "按当前设置回测" : "保存并回测模式"}</Button>}
            <Button variant={blocked ? "primary" : "secondary"} loading={busy && !!blocked} disabled={busy || invalidAmount || (version ? !dirty : !canStart || !form.name.trim())} onClick={() => void save(false)}>{version ? "保存为新版本" : "保存模式"}</Button>
            <Button variant="ghost" disabled={busy} onClick={tryClose}>取消</Button>
            <span className="min-w-0 flex-1 text-caption text-3">{failed ? <Notice tone="error" as="span" role="alert">{failed}</Notice>
              : invalidAmount ? "模拟初始资金请填 1 万到 10 亿元。"
              : runOnly ? blocked ?? "仅用于本次回测，原账本不变。"
              : version > 0 && !dirty ? "仅改本金或日期，请在模式页打开回测设置。"
              : !version ? !canStart ? "请选用一条已启用的战法。" : !form.name.trim() ? "请填写模式名称。" : blocked ?? "仅模拟。回测后可开启每日记账。"
              : `旧版本和回测记录会保留。${booking ? "模拟账本会从开始记账日按新规则重算。" : ""}${blocked ?? ""}`}</span>
          </>}
        </div>
      </aside>
    </>
  );
}
