/**
 * 战法编辑器：右侧抽屉。买入规则分层填，卖出规则列卖点和持有档；保存即生成新版本。
 * 填得对不对由服务端（Python 的 validate）判，错误逐条显示在对应的条件旁边。
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Plus, Trash2, X } from "lucide-react";

import { cn } from "@/lib/utils";
import { isImeComposing } from "../../../core/lib/hotkeys";
import type { Indicator, TacticAst, TacticError, TacticOp } from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/Field";
import { Notice } from "@/components/ui/Notice";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import {
  EXIT_MAX, EXIT_TYPES, HOLD_MAX, LAYERS, LAYER_MAX, OP_LABEL, astToForm, catalogOf, changeIndicator, conditionErrors, fieldErrors,
  formToAst, holdChoices, indicatorGroups, isDirty, layerItems, looseErrors, newCondition, startHint, valueKind, withLayerItems,
  type Catalog, type CondForm, type ExitForm, type LayerKey, type PickLayers, type TacticForm,
} from "./editorModel";
import "./tactics.css";

const OFFSETS: { key: string; label: string }[] = [{ key: "0", label: "T" }, { key: "-1", label: "T−1" }, { key: "-2", label: "T−2" }];

export function Errors({ items }: { items: string[] }) {
  if (!items.length) return null;
  return <div className="mt-1 space-y-0.5">{items.map((m) => <Notice key={m} tone="error" role="alert" className="text-caption text-2">{m}</Notice>)}</div>;
}

/** 指标列表：按层和数据来源分组，每项写数据起点；选择器弹层和测试都用它 */
export function IndicatorList({ indicators, layer, q, value, onPick, only }: {
  indicators: readonly Indicator[]; layer: PickLayers; q: string; value?: string; onPick: (ind: Indicator) => void; only?: (i: Indicator) => boolean;
}) {
  const groups = indicatorGroups(indicators, layer, q, only);
  if (!groups.length) return <p className="px-2.5 py-3 text-caption text-3">{q.trim() ? "没有叫这个的指标" : "这一层没有可用的指标"}</p>;
  return <>
    {groups.map((g) => (
      <div key={g.title} role="group" aria-label={g.title}>
        <p className="px-2.5 pb-1 pt-2 text-micro text-3">{g.title}</p>
        {g.items.map((i) => (
          <button key={i.id} type="button" role="option" aria-selected={i.id === value} className="tc-pop-item" title={i.note} onClick={() => onPick(i)}>
            <span className="min-w-0 flex-1 truncate">{i.label}{i.unit && <span className="ml-1 text-3">{i.unit}</span>}</span>
            {i.approx && <span className="shrink-0 text-micro text-warn">近似</span>}
            <span className={cn("num shrink-0 text-micro", i.available ? "text-3" : "text-warn")}>{startHint(i)}</span>
          </button>
        ))}
      </div>
    ))}
  </>;
}

export function IndicatorPicker({ indicators, layer, value, onPick, only, label, defaultOpen = false }: {
  indicators: readonly Indicator[]; layer: PickLayers; value: string; onPick: (ind: Indicator) => void;
  only?: (i: Indicator) => boolean; label: string; defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [q, setQ] = useState("");
  const anchor = useRef<HTMLSpanElement>(null);
  const current = indicators.find((i) => i.id === value);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!anchor.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);
  return (
    <span className="tc-pop-anchor" ref={anchor}>
      <button type="button" aria-haspopup="listbox" aria-expanded={open} aria-label={label} onClick={() => setOpen(!open)}
        className="inline-flex h-7 max-w-[13rem] items-center gap-1 rounded border border-line-strong bg-selected px-2 text-caption text-1 hover:bg-layer">
        <span className="truncate">{current?.label ?? (value || "选指标")}</span><ChevronDown className="h-3 w-3 shrink-0 text-3" strokeWidth={1.75} />
      </button>
      {open && (
        <div className="tc-pop" role="listbox" aria-label={label}
          onKeyDown={(e) => { if (e.key === "Escape" && !isImeComposing(e)) { e.stopPropagation(); setOpen(false); } }}>
          <div className="sticky top-0 border-b border-line bg-layer p-1.5">
            <Input size="sm" block autoFocus placeholder="搜指标" aria-label="搜指标" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <IndicatorList indicators={indicators} layer={layer} q={q} value={value} only={only} onPick={(i) => { onPick(i); setOpen(false); setQ(""); }} />
        </div>
      )}
    </span>
  );
}

/** 一条条件：指标 / 参数 / 比较符 / 值 / 取哪一天 / 删除。战法的四层和模式的仓位档位、启用条件、风控规则都用它 */
export function ConditionRow({ c, indicators, catalog, layer, errors, onChange, onRemove }: {
  c: CondForm; indicators: readonly Indicator[]; catalog: Catalog; layer: PickLayers; errors: string[];
  onChange: (next: CondForm) => void; onRemove: () => void;
}) {
  const ind = catalog.get(c.ind);
  const kind = valueKind(ind, c.op);
  const name = ind?.label ?? c.ind;
  const num = "num w-20";
  return (
    <div className="tc-cond-wrap">
      <div className="tc-cond">
        <IndicatorPicker indicators={indicators} layer={layer} value={c.ind} label="指标" onPick={(i) => onChange(changeIndicator(c, i))} />
        {ind?.param && (
          <label className="inline-flex items-center gap-1 text-caption text-3">N
            <Input size="sm" className="num w-14" inputMode="numeric" aria-label={`${name} 的参数 N（${ind.param.min} 到 ${ind.param.max}）`}
              title={`${ind.param.label}，${ind.param.min} 到 ${ind.param.max}`} value={c.param} onChange={(e) => onChange({ ...c, param: e.target.value })} />
          </label>
        )}
        {kind !== "bool" && (
          <Select size="sm" aria-label={`${name} 的比较符`} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as TacticOp })}>
            {(ind?.ops ?? [c.op]).map((op) => <option key={op} value={op}>{OP_LABEL[op]}</option>)}
          </Select>
        )}
        {kind === "number" && <span className="inline-flex items-center gap-1"><Input size="sm" className={num} inputMode="decimal" aria-label={`${name} 的值`} value={c.a} onChange={(e) => onChange({ ...c, a: e.target.value })} />{ind?.unit && <span className="text-caption text-3">{ind.unit}</span>}</span>}
        {kind === "range" && <span className="inline-flex items-center gap-1">
          <Input size="sm" className={num} inputMode="decimal" aria-label={`${name} 的下限`} value={c.a} onChange={(e) => onChange({ ...c, a: e.target.value })} />
          <span className="text-caption text-3">到</span>
          <Input size="sm" className={num} inputMode="decimal" aria-label={`${name} 的上限`} value={c.b} onChange={(e) => onChange({ ...c, b: e.target.value })} />
          {ind?.unit && <span className="text-caption text-3">{ind.unit}</span>}
        </span>}
        {kind === "bool" && <SegmentedToggle label={`${name}：是或否`} value={c.flag ? "y" : "n"} options={[{ key: "y", label: "是" }, { key: "n", label: "否" }]} onChange={(v) => onChange({ ...c, flag: v === "y" })} />}
        {kind === "enum_one" && (
          <Select size="sm" aria-label={`${name} 的值`} value={c.picks[0] ?? ""} onChange={(e) => onChange({ ...c, picks: e.target.value ? [e.target.value] : [] })}>
            <option value="">选一个</option>
            {(ind?.values ?? []).map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
          </Select>
        )}
        {kind === "enum_many" && (
          <span role="group" aria-label={`${name} 的值（可多选）`} className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
            {(ind?.values ?? []).map((v) => (
              <label key={v.value} className="inline-flex items-center gap-1 text-caption text-1">
                <input type="checkbox" checked={c.picks.includes(v.value)} onChange={(e) => onChange({ ...c, picks: e.target.checked ? [...c.picks, v.value] : c.picks.filter((x) => x !== v.value) })} />{v.label}
              </label>
            ))}
          </span>
        )}
        {kind === "text" && <Input size="sm" className="w-48" aria-label={`${name} 的值`} placeholder={c.op === "is" ? "一个题材词" : "多个用顿号隔开"} value={c.a} onChange={(e) => onChange({ ...c, a: e.target.value })} />}
        {ind?.offsets && <SegmentedToggle label={`${name} 取哪一天`} value={String(c.offset)} options={OFFSETS} onChange={(v) => onChange({ ...c, offset: Number(v) as 0 | -1 | -2 })} />}
        <button type="button" onClick={onRemove} aria-label={`删掉条件：${name}`} title="删掉这条" className="ml-auto rounded p-1 text-3 hover:bg-layer hover:text-1"><X className="h-3.5 w-3.5" strokeWidth={1.75} /></button>
      </div>
      {ind && (!ind.available || ind.group === "pool" || ind.approx) && (
        <p className="pb-1 text-micro text-3">
          {!ind.available ? "本机没有这个指标的数据，用了它的条件一律按缺数据处理。" : ind.group === "pool" ? `快照类指标，本机从 ${ind.effective_start} 起才有，且只有当日涨停的股票有值；更早的交易日按缺数据处理。` : "近似口径。"}
        </p>
      )}
      <Errors items={errors} />
    </div>
  );
}

function Layer({ layerKey, form, indicators, catalog, errors, onForm }: {
  layerKey: LayerKey; form: TacticForm; indicators: readonly Indicator[]; catalog: Catalog; errors: readonly TacticError[]; onForm: (f: TacticForm) => void;
}) {
  const def = LAYERS.find((l) => l.key === layerKey)!;
  const items = layerItems(form, layerKey);
  const locked = layerKey === "theme" && form.scope !== "theme";
  const full = items.length >= LAYER_MAX;
  const setItems = (next: CondForm[]) => onForm(withLayerItems(form, layerKey, next));
  const mode = layerKey === "pool_exclude" ? null : form[layerKey].mode;
  return (
    <section className="tc-section" aria-label={def.title}>
      <div className="tc-section-head">
        <h4 className="text-body font-semibold text-1">{def.title}</h4>
        <span className="num text-caption text-3">{items.length}/{LAYER_MAX}</span>
        {mode && <SegmentedToggle label={`${def.title}：条件之间的关系`} value={mode} disabled={locked}
          options={[{ key: "all", label: "全部满足" }, { key: "any", label: "任一满足" }]}
          onChange={(v) => onForm({ ...form, [layerKey]: { ...form[layerKey as "timing"], mode: v } })} />}
        <span className="text-caption text-3">{def.hint}</span>
      </div>
      {locked && !items.length ? <p className="text-caption text-3">选股范围是「独立个股」，这一层不用填。</p> : <>
        {items.map((c, i) => (
          <ConditionRow key={c.key} c={c} indicators={indicators} catalog={catalog} layer={def.layer} errors={conditionErrors(errors, layerKey, i)}
            onChange={(next) => setItems(items.map((x) => (x.key === c.key ? next : x)))} onRemove={() => setItems(items.filter((x) => x.key !== c.key))} />
        ))}
        {!items.length && <p className="text-caption text-3">{layerKey === "timing" ? "不限，每个交易日都选。" : "还没有条件。"}</p>}
        <div className="mt-1.5 flex items-center gap-2">
          {full ? <span className="text-caption text-3">已到 {LAYER_MAX} 条上限</span> : (
            <AddCondition indicators={indicators} layer={def.layer} disabled={locked} onAdd={(ind) => setItems([...items, newCondition(ind)])} />
          )}
        </div>
      </>}
      <Errors items={fieldErrors(errors, layerKey)} />
    </section>
  );
}

export function AddCondition({ indicators, layer, disabled, onAdd }: { indicators: readonly Indicator[]; layer: PickLayers; disabled?: boolean; onAdd: (ind: Indicator) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const anchor = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!anchor.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);
  return (
    <span className="tc-pop-anchor" ref={anchor}>
      <Button size="sm" variant="ghost" icon={<Plus />} disabled={disabled} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)}>加条件</Button>
      {open && (
        <div className="tc-pop" role="listbox" aria-label="选指标" onKeyDown={(e) => { if (e.key === "Escape" && !isImeComposing(e)) { e.stopPropagation(); setOpen(false); } }}>
          <div className="sticky top-0 border-b border-line bg-layer p-1.5">
            <Input size="sm" block autoFocus placeholder="搜指标" aria-label="搜指标" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <IndicatorList indicators={indicators} layer={layer} q={q} onPick={(i) => { onAdd(i); setOpen(false); setQ(""); }} />
        </div>
      )}
    </span>
  );
}

export function Row({ label, children, errors = [] }: { label: ReactNode; children: ReactNode; errors?: string[] }) {
  return (
    <div className="py-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5"><span className="w-24 shrink-0 text-caption text-2">{label}</span>{children}</div>
      <Errors items={errors} />
    </div>
  );
}

const Check = ({ on, onChange, children }: { on: boolean; onChange: (v: boolean) => void; children: ReactNode }) => (
  <label className="inline-flex items-center gap-1.5 text-caption text-1"><input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />{children}</label>
);

export interface TacticEditorFormProps {
  form: TacticForm;
  indicators: readonly Indicator[];
  errors: readonly TacticError[];
  onForm: (f: TacticForm) => void;
}

/** 抽屉里的表单本体（不含抽屉外壳和保存按钮），测试直接渲染它 */
export function TacticEditorForm({ form, indicators, errors, onForm }: TacticEditorFormProps) {
  const catalog = useMemo(() => catalogOf(indicators), [indicators]);
  const rankInd = catalog.get(form.rank.by);
  const usedExits = new Set(form.exits.map((e) => e.type));
  const freeExits = EXIT_TYPES.filter((t) => !usedExits.has(t.type));
  const setExit = (i: number, next: ExitForm) => onForm({ ...form, exits: form.exits.map((e, j) => (j === i ? next : e)) });
  const holds = holdChoices(form.hold_days);
  const toggleHold = (d: number, on: boolean) => {
    const next = on ? [...form.hold_days, d].sort((a, b) => a - b) : form.hold_days.filter((x) => x !== d);
    onForm({ ...form, hold_days: next, default_hold: next.includes(form.default_hold) ? form.default_hold : (next.at(-1) ?? form.default_hold) });
  };
  const loose = looseErrors(errors);
  return (
    <div>
      {errors.length > 0 && <Notice tone="error" role="alert" className="mt-3 text-caption text-2">有 {errors.length} 处没通过校验，已标在对应位置，改完再保存。</Notice>}
      {loose.length > 0 && <Errors items={loose.map((e) => `${e.path}：${e.message}`)} />}

      <section className="tc-section" aria-label="基本信息">
        <div className="tc-section-head"><h4 className="text-body font-semibold text-1">基本信息</h4></div>
        <Row label="名称" errors={fieldErrors(errors, "name")}>
          <Input size="sm" className="w-64" maxLength={40} aria-label="战法名称" placeholder="最多 40 字" value={form.name} onChange={(e) => onForm({ ...form, name: e.target.value })} />
        </Row>
        <Row label="选股范围" errors={fieldErrors(errors, "scope")}>
          <SegmentedToggle label="选股范围" value={form.scope} options={[{ key: "stock", label: "独立个股" }, { key: "theme", label: "看题材" }]} onChange={(v) => onForm({ ...form, scope: v })} />
          <span className="text-caption text-3">{form.scope === "theme" ? "题材 = 当日涨停原因拆出的题材词" : "不看题材，只按个股条件选"}</span>
        </Row>
      </section>

      <p className="tc-part">买入规则 · T 日收盘后选股</p>
      {LAYERS.map((l) => <Layer key={l.key} layerKey={l.key} form={form} indicators={indicators} catalog={catalog} errors={errors} onForm={onForm} />)}

      <section className="tc-section" aria-label="每天取前几只">
        <div className="tc-section-head"><h4 className="text-body font-semibold text-1">每天取前几只</h4></div>
        <Row label="排序依据" errors={[...fieldErrors(errors, "rank.by"), ...fieldErrors(errors, "rank.param")]}>
          <IndicatorPicker indicators={indicators} layer="stock" value={form.rank.by} label="排序依据" only={(i) => i.rankable}
            onPick={(i) => onForm({ ...form, rank: { ...form.rank, by: i.id, param: i.param ? String(i.param.default) : "" } })} />
          {rankInd?.param && <label className="inline-flex items-center gap-1 text-caption text-3">N<Input size="sm" className="num w-14" inputMode="numeric" aria-label="排序依据的参数 N" value={form.rank.param} onChange={(e) => onForm({ ...form, rank: { ...form.rank, param: e.target.value } })} /></label>}
          <SegmentedToggle label="排序方向" value={form.rank.dir} options={[{ key: "desc", label: "从大到小" }, { key: "asc", label: "从小到大" }]} onChange={(v) => onForm({ ...form, rank: { ...form.rank, dir: v } })} />
        </Row>
        <Row label="取前" errors={[...fieldErrors(errors, "rank.top"), ...fieldErrors(errors, "rank.dir")]}>
          <Input size="sm" className="num w-14" inputMode="numeric" aria-label="每天取前几只" value={form.rank.top} onChange={(e) => onForm({ ...form, rank: { ...form.rank, top: e.target.value } })} />
          <span className="text-caption text-3">只（1 到 50）</span>
          <Check on={form.rank.skip_prev_selected} onChange={(v) => onForm({ ...form, rank: { ...form.rank, skip_prev_selected: v } })}>先去掉前一交易日已入选的</Check>
        </Row>
      </section>

      <section className="tc-section" aria-label="回测成交">
        <div className="tc-section-head"><h4 className="text-body font-semibold text-1">回测成交</h4></div>
        <Row label="买入" errors={fieldErrors(errors, "fill.at")}>
          <SegmentedToggle label="买入时点" value={form.fill.at} options={[{ key: "open", label: "T+1 开盘" }, { key: "close", label: "T+1 收盘" }]} onChange={(v) => onForm({ ...form, fill: { ...form.fill, at: v } })} />
          <Check on={form.fill.skip_limit_open} onChange={(v) => onForm({ ...form, fill: { ...form.fill, skip_limit_open: v } })}>{form.fill.at === "open" ? "开盘涨停视为买不进" : "收盘涨停视为买不进"}</Check>
        </Row>
        <Row label="买不进顺延" errors={fieldErrors(errors, "fill.defer_days")}>
          <Input size="sm" className="num w-14" inputMode="numeric" aria-label="买不进顺延几个交易日" value={form.fill.defer_days} onChange={(e) => onForm({ ...form, fill: { ...form.fill, defer_days: e.target.value } })} />
          <span className="text-caption text-3">个交易日（0 到 5，0 = 不顺延，这一笔不计入）</span>
        </Row>
      </section>

      <p className="tc-part">卖出规则 · 买入当天不能卖</p>
      <section className="tc-section" aria-label="卖点">
        <div className="tc-section-head">
          <h4 className="text-body font-semibold text-1">卖点</h4><span className="num text-caption text-3">{form.exits.length}/{EXIT_MAX}</span>
          <span className="text-caption text-3">任一触发即卖，同一类只能一条</span>
        </div>
        {form.exits.map((e, i) => {
          const def = EXIT_TYPES.find((t) => t.type === e.type);
          return (
            <div key={e.type} className="tc-cond-wrap">
              <div className="tc-cond">
                <span className="w-20 shrink-0 text-caption font-medium text-1">{def?.label ?? e.type}</span>
                {e.type === "board_break" && <SegmentedToggle label="断板后什么时候卖" value={e.when} options={[{ key: "same_day", label: "当天收盘卖" }, { key: "observe", label: "次日开盘卖" }]} onChange={(v) => setExit(i, { ...e, when: v })} />}
                {def?.hasPct && <span className="inline-flex items-center gap-1"><Input size="sm" className="num w-16" inputMode="decimal" aria-label={`${def.label} 的百分比`} value={e.pct} onChange={(ev) => setExit(i, { ...e, pct: ev.target.value })} /><span className="text-caption text-3">%</span></span>}
                <span className="text-caption text-3">{def?.hint}</span>
                <button type="button" aria-label={`删掉卖点：${def?.label ?? e.type}`} title="删掉这条" onClick={() => onForm({ ...form, exits: form.exits.filter((_, j) => j !== i) })} className="ml-auto rounded p-1 text-3 hover:bg-layer hover:text-1"><X className="h-3.5 w-3.5" strokeWidth={1.75} /></button>
              </div>
              <Errors items={fieldErrors(errors, `exits[${i}]`)} />
            </div>
          );
        })}
        {!form.exits.length && <p className="text-caption text-3">没有卖点，只按最长持有到期卖。</p>}
        {freeExits.length > 0 && form.exits.length < EXIT_MAX && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5"><span className="text-caption text-3">加卖点</span>
            {freeExits.map((t) => <Button key={t.type} size="sm" variant="secondary" onClick={() => onForm({ ...form, exits: [...form.exits, { type: t.type, when: "same_day", pct: t.type === "stop_loss" ? "7" : t.type === "take_profit" ? "20" : t.type === "trailing" ? "8" : "" }] })}>{t.label}</Button>)}
          </div>
        )}
        <p className="mt-2 text-micro text-3">「跌破分时均价」「题材退潮」这一期不支持：前者要分时数据，后者要题材定级历史。</p>
        <Errors items={errors.filter((e) => e.path === "exits").map((e) => e.message)} />
      </section>

      <section className="tc-section" aria-label="最长持有">
        <div className="tc-section-head"><h4 className="text-body font-semibold text-1">最长持有</h4><span className="num text-caption text-3">{form.hold_days.length}/{HOLD_MAX}</span><span className="text-caption text-3">勾上的各档同时回测</span></div>
        <Row label="持有档" errors={fieldErrors(errors, "hold_days")}>
          <span role="group" aria-label="持有档（交易日）" className="inline-flex flex-wrap gap-x-3 gap-y-1">
            {holds.map((d) => <Check key={d} on={form.hold_days.includes(d)} onChange={(v) => toggleHold(d, v)}><span className="num">{d}</span> 日</Check>)}
          </span>
        </Row>
        <Row label="默认看" errors={fieldErrors(errors, "default_hold")}>
          <Select size="sm" aria-label="默认看哪一档" value={String(form.default_hold)} onChange={(e) => onForm({ ...form, default_hold: Number(e.target.value) })}>
            {form.hold_days.map((d) => <option key={d} value={d}>{d} 日</option>)}
          </Select>
          <span className="text-caption text-3">报告的主统计、样本去向和明细按这一档</span>
        </Row>
        <Row label="到期" errors={fieldErrors(errors, "expire_at")}>
          <SegmentedToggle label="到期怎么卖" value={form.expire_at} options={[{ key: "open", label: "开盘卖" }, { key: "close", label: "收盘卖" }]} onChange={(v) => onForm({ ...form, expire_at: v })} />
          <Check on={form.defer_on_limit_down} onChange={(v) => onForm({ ...form, defer_on_limit_down: v })}>跌停卖不出顺延</Check>
        </Row>
      </section>
    </div>
  );
}

export interface TacticEditorProps {
  /** 标题里的名字和版本：新增时 version 为 0 */
  title: string;
  version: number;
  initial: TacticAst;
  indicators: readonly Indicator[];
  /** 保存：返回校验错误（空数组 = 存好了，由上层关抽屉） */
  onSave: (tactic: TacticAst) => Promise<TacticError[]>;
  onClose: () => void;
}

export function TacticEditor({ title, version, initial, indicators, onSave, onClose }: TacticEditorProps) {
  const catalog = useMemo(() => catalogOf(indicators), [indicators]);
  const start = useMemo(() => astToForm(initial), [initial]);
  const [form, setForm] = useState<TacticForm>(start);
  const [errors, setErrors] = useState<TacticError[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const [asking, setAsking] = useState(false);
  const dirty = isDirty(start, form, catalog);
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
    try { setErrors(await onSave(formToAst(form, catalog))); }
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
        <div className="tc-drawer-body"><TacticEditorForm form={form} indicators={indicators} errors={errors} onForm={setForm} /></div>
        <div className="tc-drawer-foot">
          {asking ? <>
            <span role="alert" className="text-caption text-1">有没保存的改动。</span>
            <Button size="sm" variant="danger" icon={<Trash2 />} onClick={onClose}>放弃改动</Button>
            <Button size="sm" onClick={() => setAsking(false)}>接着改</Button>
          </> : <>
            <Button variant="primary" loading={busy} disabled={!dirty && version > 0} onClick={() => void save()}>保存为新版本</Button>
            <Button variant="ghost" disabled={busy} onClick={tryClose}>取消</Button>
            <span className="text-caption text-3">{failed ? <Notice tone="error" as="span" role="alert">{failed}</Notice> : dirty ? "保存即生成新版本，旧版本和它的回测留着；规则变了要重新回测。" : "没有改动。"}</span>
          </>}
        </div>
      </aside>
    </>
  );
}
