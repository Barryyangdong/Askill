/**
 * 模式编辑器：右侧抽屉。战法分配、仓位档位、名额、候选、风控规则；保存即生成新版本。
 * 填得对不对由服务端（Python 的 mode_validate）判，错误逐条显示在对应位置。条件行和战法编辑器用同一个组件。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Trash2, X } from "lucide-react";

import { isImeComposing } from "../../../core/lib/hotkeys";
import type { Indicator, ModeSpec, MyTactic, PresetTactic, RiskAction, TacticError } from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/Field";
import { Notice } from "@/components/ui/Notice";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { MoveButtons } from "@/components/ui/SortTh";
import { Switch } from "@/components/ui/Switch";
import { AddCondition, ConditionRow, Errors, Row } from "./Editor";
import { catalogOf, newCondition, type Catalog, type CondForm, type PickLayers } from "./editorModel";
import {
  MODE_MAX_CONDITIONS, MODE_MAX_RISK, MODE_MAX_STRATEGIES, MODE_MAX_TIERS, RISK_TRAP_NOTE, THEME_LIMIT_NOTE,
  blockErrors, condErrorsAt, errorsAt, formToSpec, looseModeErrors, modeDirty, moved, newRisk, newStrategy, newTier, refChoices, refKey, specToForm,
  type ModeForm, type RiskForm, type StrategyForm, type TierForm,
} from "./modeModel";
import "./tactics.css";

const RISK_LAYERS: PickLayers = ["market", "account"];

/** 一组条件：仓位档位、启用条件、风控规则共用 */
function Conditions({ items, base, layer, indicators, catalog, errors, empty, onChange }: {
  items: CondForm[]; base: string; layer: PickLayers; indicators: readonly Indicator[]; catalog: Catalog; errors: readonly TacticError[]; empty: string;
  onChange: (next: CondForm[]) => void;
}) {
  return (
    <div>
      {items.map((c, j) => (
        <ConditionRow key={c.key} c={c} indicators={indicators} catalog={catalog} layer={layer} errors={condErrorsAt(errors, base, j)}
          onChange={(next) => onChange(items.map((x) => (x.key === c.key ? next : x)))} onRemove={() => onChange(items.filter((x) => x.key !== c.key))} />
      ))}
      {!items.length && <p className="text-caption text-3">{empty}</p>}
      <div className="mt-1 flex items-center gap-2">
        {items.length >= MODE_MAX_CONDITIONS ? <span className="text-caption text-3">已到 {MODE_MAX_CONDITIONS} 条上限</span>
          : <AddCondition indicators={indicators} layer={layer} onAdd={(ind) => onChange([...items, newCondition(ind)])} />}
      </div>
      <Errors items={errorsAt(errors, base)} />
    </div>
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

/** 抽屉里的表单本体（不含外壳和保存按钮），测试直接渲染它 */
export function ModeEditorForm({ form, indicators, tactics, presets, errors, onForm }: ModeEditorFormProps) {
  const catalog = useMemo(() => catalogOf(indicators), [indicators]);
  const loose = looseModeErrors(errors);
  const setStrategy = (i: number, next: StrategyForm) => onForm({ ...form, strategies: form.strategies.map((s, j) => (j === i ? next : s)) });
  const setTier = (i: number, next: TierForm) => onForm({ ...form, tiers: form.tiers.map((t, j) => (j === i ? next : t)) });
  const setRisk = (i: number, next: RiskForm) => onForm({ ...form, risk: form.risk.map((r, j) => (j === i ? next : r)) });
  const firstChoice = tactics[0] ? { kind: "tactic" as const, id: tactics[0].id, version: tactics[0].version } : presets.find((p) => p.valid) ? { kind: "preset" as const, id: presets.find((p) => p.valid)!.id } : null;
  const reserved = form.strategies.reduce((sum, s) => sum + (s.enabled && Number.isFinite(Number(s.reserve)) ? Number(s.reserve) : 0), 0);
  const drawdown = form.risk.some((r) => r.conditions.some((c) => c.ind === "acct_drawdown_pct"));
  return (
    <div>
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
                  {choices.presets.length > 0 && <optgroup label="预设（示例参数）">{choices.presets.map((c) => <option key={c.key} value={c.key} disabled={c.disabled}>{c.label}</option>)}</optgroup>}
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
            : <Button size="sm" variant="ghost" icon={<Plus />} disabled={!firstChoice} title={firstChoice ? undefined : "战法库里还没有能用的战法"} onClick={() => onForm({ ...form, strategies: [...form.strategies, newStrategy(firstChoice)] })}>加一条战法</Button>}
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
          <span className="text-caption text-3">每天收盘后判，条件全部满足时下一个交易日执行</span>
        </div>
        {form.risk.map((r, i) => {
          const base = `risk[${i}]`;
          return (
            <div key={r.key} className="tc-cond-wrap py-2" role="group" aria-label={`风控 ${i + 1}`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-caption text-2">风控 {i + 1} · 全部满足时</span>
                <Select size="sm" aria-label={`风控 ${i + 1} 的动作`} value={r.action} onChange={(e) => { const action = e.target.value as RiskAction; setRisk(i, { ...r, action, value: action === "no_new" ? "1" : action === "reduce_to" ? "3" : "" }); }}>
                  <option value="no_new">不开新仓</option><option value="reduce_to">减仓到</option><option value="clear_all">清仓</option>
                </Select>
                {r.action === "no_new" && <><Input size="sm" className="num w-14" inputMode="numeric" aria-label={`风控 ${i + 1}：不开新仓几个交易日`} value={r.value} onChange={(e) => setRisk(i, { ...r, value: e.target.value })} /><span className="text-caption text-3">个交易日（1 到 20）</span></>}
                {r.action === "reduce_to" && <><Input size="sm" className="num w-14" inputMode="decimal" aria-label={`风控 ${i + 1}：减仓到几成`} value={r.value} onChange={(e) => setRisk(i, { ...r, value: e.target.value })} /><span className="text-caption text-3">成</span></>}
                <span className="ml-auto"><RemoveButton label={`删掉风控 ${i + 1}`} onClick={() => onForm({ ...form, risk: form.risk.filter((x) => x.key !== r.key) })} /></span>
              </div>
              <Errors items={[...errorsAt(errors, `${base}.value`), ...errorsAt(errors, `${base}.action`)]} />
              <div className="pl-3"><Conditions items={r.conditions} base={`${base}.conditions`} layer={RISK_LAYERS} indicators={indicators} catalog={catalog} errors={errors} empty="还没有条件，至少要一条大盘层或账户层条件。" onChange={(conditions) => setRisk(i, { ...r, conditions })} /></div>
              <Errors items={blockErrors(errors, base, ["value", "action", "conditions"])} />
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
    </div>
  );
}

export interface ModeEditorProps {
  title: string;
  /** 新建时是 0 */
  version: number;
  initial: ModeSpec;
  indicators: readonly Indicator[];
  tactics: readonly MyTactic[];
  presets: readonly PresetTactic[];
  /** 这个模式正在记账：保存后账本会从开始记账日重算 */
  booking?: boolean;
  /** 保存：返回校验错误（空数组 = 存好了，由上层关抽屉） */
  onSave: (mode: ModeSpec) => Promise<TacticError[]>;
  onClose: () => void;
}

export function ModeEditor({ title, version, initial, indicators, tactics, presets, booking, onSave, onClose }: ModeEditorProps) {
  const catalog = useMemo(() => catalogOf(indicators), [indicators]);
  const start = useMemo(() => specToForm(initial), [initial]);
  const [form, setForm] = useState<ModeForm>(start);
  const [errors, setErrors] = useState<TacticError[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const [asking, setAsking] = useState(false);
  const dirty = modeDirty(start, form, catalog);
  const tryClose = () => { if (dirty && !busy) setAsking(true); else if (!busy) onClose(); };
  const closeRef = useRef(tryClose);
  closeRef.current = tryClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !isImeComposing(e)) closeRef.current(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const save = async () => {
    setBusy(true); setFailed(""); setAsking(false);
    try { setErrors(await onSave(formToSpec(form, catalog))); }
    catch (e) { setFailed(e instanceof Error ? e.message : "没存上"); }
    finally { setBusy(false); }
  };
  return (
    <>
      <div className="tc-scrim" onClick={tryClose} />
      <aside className="tc-drawer" role="dialog" aria-modal="true" aria-label={title}>
        <div className="tc-drawer-head">
          <h2>{title}</h2>
          <span className="num text-caption text-3">{version ? `v${version} → 保存为 v${version + 1}` : "保存为 v1"}</span>
          <button type="button" onClick={tryClose} aria-label="关上" title="关上（Esc）" className="ml-auto rounded p-1 text-3 hover:bg-layer hover:text-1"><X className="h-4 w-4" strokeWidth={1.75} /></button>
        </div>
        <div className="tc-drawer-body"><ModeEditorForm form={form} indicators={indicators} tactics={tactics} presets={presets} errors={errors} onForm={setForm} /></div>
        <div className="tc-drawer-foot">
          {asking ? <>
            <span role="alert" className="text-caption text-1">有没保存的改动。</span>
            <Button size="sm" variant="danger" icon={<Trash2 />} onClick={onClose}>放弃改动</Button>
            <Button size="sm" onClick={() => setAsking(false)}>接着改</Button>
          </> : <>
            <Button variant="primary" loading={busy} disabled={!dirty && version > 0} onClick={() => void save()}>保存为新版本</Button>
            <Button variant="ghost" disabled={busy} onClick={tryClose}>取消</Button>
            <span className="min-w-0 flex-1 text-caption text-3">{failed ? <Notice tone="error" as="span" role="alert">{failed}</Notice> : dirty ? `保存即生成新版本，旧版本的回测留着；规则变了要重新回测${booking ? "，账本会从开始记账日按新规则重算" : ""}。` : "没有改动。"}</span>
          </>}
        </div>
      </aside>
    </>
  );
}
