/**
 * 战法编辑器：右侧抽屉。买入规则分层填，卖出规则列卖点和持有档；保存即生成新版本。
 * 填得对不对由服务端（Python 的 validate）判，错误逐条显示在对应的条件旁边。
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Floating } from "./Floating";
import { ChevronDown, Plus, Trash2, X } from "lucide-react";

import { cn } from "@/lib/utils";
import { isImeComposing } from "../../../core/lib/hotkeys";
import { DraftImpact } from "./ConditionStudy";
import type { PanelStatus, RunSettings, BuyGroupTemplate, Indicator, TacticAst, TacticError, TacticOp } from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/Field";
import { Notice } from "@/components/ui/Notice";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import {
  BUY_GROUP_ITEMS_MAX, BUY_GROUP_MAX, CUSTOM_EXIT_LAYERS, CUSTOM_EXIT_MAX, EXIT_MAX, EXIT_TYPES, HOLD_MAX, HOLD_RANGE, LAYERS, LAYER_MAX, OP_LABEL,
  astToForm, catalogOf, changeIndicator, conditionErrors, fieldErrors, formToAst, holdChoices, holdToAdd, indicatorCaveat, indicatorGroups, isDirty, itemErrors,
  isTimeIndicator, layerItems, looseErrors, newBuyGroup, timeFieldInput, timeFieldValue, unitText, TIME_MAX, TIME_MIN, newCondition, newExit, ownErrors, sessionOf, startHint, templateToGroup, valueKind, withLayerItems,
  type BuyGroupForm, type Catalog, type CondForm, type ExitForm, type LayerKey, type PickLayers, type TacticForm,
} from "./editorModel";
import "./tactics.css";

const OFFSETS: { key: string; label: string }[] = [{ key: "0", label: "T" }, { key: "-1", label: "T−1" }, { key: "-2", label: "T−2" }];

export function Errors({ items }: { items: string[] }) {
  if (!items.length) return null;
  return <div className="mt-1 space-y-0.5">{items.map((m) => <Notice key={m} tone="error" role="alert" className="text-caption text-2">{m}</Notice>)}</div>;
}

/** 目录里的小标记：近似、自定算法 */
function Tag({ children, title }: { children: ReactNode; title?: string }) {
  return <span title={title} className="shrink-0 rounded-sm border border-line-strong px-1 text-micro leading-4 text-2">{children}</span>;
}

/**
 * 指标列表：六层分组。这个位置能用的层在前面、可选；其余各层跟在后面，照样列出来但不能选，组头写明那一层能放在哪。
 * 每项写：盘后还是盘中的读数、本机数据从哪天起、是不是近似口径或自定算法；近似、自定算法、本机没有的，第二行写原因。
 */
export function IndicatorList({ indicators, layer, q, value, onPick, only, others = true }: {
  indicators: readonly Indicator[]; layer: PickLayers; q: string; value?: string; onPick: (ind: Indicator) => void; only?: (i: Indicator) => boolean;
  /** 这个位置不能用的层也列出来（不能选）；排序依据这类只挑一小部分的地方传 false */
  others?: boolean;
}) {
  const groups = indicatorGroups(indicators, layer, q, only, others);
  if (!groups.length) return <p className="px-2.5 py-3 text-caption text-3">{q.trim() ? "没有叫这个的指标" : "这一层没有可用的指标"}</p>;
  return <>
    {!groups.some((g) => !g.locked) && <p className="px-2.5 pt-2 text-caption text-3">{q.trim() ? "这个位置能用的指标里没有叫这个的；下面是别的层里搜到的，这里不能选。" : "这一层没有可用的指标"}</p>}
    {groups.map((g) => (
      <div key={g.layer} role="group" aria-label={`${g.title}${g.locked ? "（这里不能选）" : ""}`} className={g.locked ? "border-t border-line" : undefined}>
        <p className="flex flex-wrap items-baseline gap-x-2 px-2.5 pb-1 pt-2 text-micro text-3">
          <span className={g.locked ? "text-3" : "text-2"}>{g.title}</span>
          <span className="num">{g.items.length} 项</span>
          <span>{g.session}读数</span>
          {g.locked && <span className="basis-full">这里不能选：{g.where}</span>}
        </p>
        {g.items.map((i) => {
          const why = g.locked ? null : !i.available || i.approx || i.algo ? i.note : null;
          const off = !i.available;
          return (
            <button key={i.id} type="button" role="option" aria-selected={i.id === value} disabled={g.locked} className="tc-pop-item" title={i.note} onClick={() => onPick(i)}>
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-baseline gap-1.5">
                  <span className={cn("truncate", off && !g.locked && "text-3")}>{i.label}{i.unit && <span className="ml-1 text-3">{unitText(i)}</span>}</span>
                  {i.approx && <Tag title="近似口径，原因见说明">近似</Tag>}
                  {i.algo && <Tag title="我们自己定的确定性公式，不是行情源直接给的数">自定算法</Tag>}
                </span>
                {why && <span className="mt-0.5 block truncate text-micro text-3">{why}</span>}
              </span>
              <span className="shrink-0 text-micro text-3">{sessionOf(i).text}</span>
              <span className={cn("num shrink-0 text-micro", i.available ? "text-3" : "text-warn")}>{startHint(i)}</span>
            </button>
          );
        })}
      </div>
    ))}
  </>;
}

export function IndicatorPicker({ indicators, layer, value, onPick, only, label, defaultOpen = false, others = true }: {
  indicators: readonly Indicator[]; layer: PickLayers; value: string; onPick: (ind: Indicator) => void;
  only?: (i: Indicator) => boolean; label: string; defaultOpen?: boolean; others?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [q, setQ] = useState("");
  const anchor = useRef<HTMLSpanElement>(null);
  const current = indicators.find((i) => i.id === value);
  const done = () => { setOpen(false); setQ(""); anchor.current?.querySelector("button")?.focus(); };
  return (
    <span className="tc-pop-anchor" ref={anchor}>
      <button type="button" aria-haspopup="listbox" aria-expanded={open} aria-label={label} onClick={() => setOpen(!open)}
        onKeyDown={(e) => { if (e.key === "ArrowDown" && !open) { e.preventDefault(); setOpen(true); } }}
        className="inline-flex h-7 max-w-[13rem] items-center gap-1 rounded border border-line-strong bg-selected px-2 text-caption text-1 hover:bg-layer">
        <span className="truncate">{current?.label ?? (value || "选指标")}</span><ChevronDown className="h-3 w-3 shrink-0 text-3" strokeWidth={1.75} />
      </button>
      <IndicatorFloat open={open} anchor={anchor} label={label} q={q} onQ={setQ} onClose={() => setOpen(false)}>
        <IndicatorList indicators={indicators} layer={layer} q={q} value={value} only={only} others={others} onPick={(i) => { onPick(i); done(); }} />
      </IndicatorFloat>
    </span>
  );
}

/** 指标列表的浮层：上面是搜索框（打开就落焦点，↓ 进列表），下面是分组的指标。画在 body 下，不被抽屉的滚动区裁掉 */
function IndicatorFloat({ open, anchor, label, q, onQ, onClose, children }: { open: boolean; anchor: React.RefObject<HTMLSpanElement | null>; label: string; q: string; onQ: (v: string) => void; onClose: () => void; children: ReactNode }) {
  return (
    <Floating open={open} anchor={anchor} onClose={onClose} label={label} role="listbox" width="28rem" maxHeight={360}>
      <div className="sticky top-0 z-10 border-b border-line bg-layer p-1.5">
        <Input size="sm" block autoFocus placeholder="搜指标（↓ 进列表，回车选中）" aria-label="搜指标" value={q} onChange={(e) => onQ(e.target.value)} />
      </div>
      {children}
    </Floating>
  );
}

/** 时刻类指标的值：显示和输入都是 09:25，限在交易时段；条件表单里仍存契约的 HHMM（925） */
function TimeField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return <Input size="sm" type="time" className="num w-24" min={TIME_MIN} max={TIME_MAX} aria-label={label} value={timeFieldValue(value)} onChange={(e) => onChange(timeFieldInput(e.target.value))} />;
}

/** 一条条件：指标 / 参数 / 比较符 / 值 / 取哪一天 / 删除。战法的四层和模式的仓位档位、启用条件、风控规则都用它 */
export function ConditionRow({ c, indicators, catalog, layer, errors, only, ops, plain, onChange, onRemove }: {
  c: CondForm; indicators: readonly Indicator[]; catalog: Catalog; layer: PickLayers; errors: string[];
  /** 这个位置只认其中几个比较符（开仓判定的判据没有「介于」） */
  ops?: readonly TacticOp[];
  /** 只取当天的读数：不给「取哪一天」，也不列别的层 */
  plain?: boolean;
  /** 这个位置能用的层里再挑一部分（盘中风控只能用四个账户读数） */
  only?: (i: Indicator) => boolean;
  onChange: (next: CondForm) => void; onRemove: () => void;
}) {
  const ind = catalog.get(c.ind);
  const caveat = ind ? indicatorCaveat(ind) : null;
  const kind = valueKind(ind, c.op);
  const name = ind?.label ?? c.ind;
  const num = "num w-20";
  const time = isTimeIndicator(ind);
  return (
    <div className="tc-cond-wrap">
      <div className="tc-cond">
        <IndicatorPicker indicators={indicators} layer={layer} only={only} others={!plain} value={c.ind} label="指标" onPick={(i) => onChange(changeIndicator(c, i))} />
        {ind?.param && (
          <label className="inline-flex items-center gap-1 text-caption text-3">N
            <Input size="sm" className="num w-14" inputMode="numeric" aria-label={`${name} 的参数 N（${ind.param.min} 到 ${ind.param.max}）`}
              title={`${ind.param.label}，${ind.param.min} 到 ${ind.param.max}`} value={c.param} onChange={(e) => onChange({ ...c, param: e.target.value })} />
          </label>
        )}
        {kind !== "bool" && (
          <Select size="sm" aria-label={`${name} 的比较符`} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as TacticOp })}>
            {(ind?.ops ?? [c.op]).filter((op) => !ops || ops.includes(op) || op === c.op).map((op) => <option key={op} value={op}>{OP_LABEL[op]}</option>)}
          </Select>
        )}
        {kind === "number" && (time
          ? <TimeField label={`${name} 的值（${TIME_MIN} 到 ${TIME_MAX}）`} value={c.a} onChange={(a) => onChange({ ...c, a })} />
          : <span className="inline-flex items-center gap-1"><Input size="sm" className={num} inputMode="decimal" aria-label={`${name} 的值`} value={c.a} onChange={(e) => onChange({ ...c, a: e.target.value })} />{ind?.unit && <span className="text-caption text-3">{unitText(ind)}</span>}</span>)}
        {kind === "range" && <span className="inline-flex items-center gap-1">
          {time ? <TimeField label={`${name} 的下限（${TIME_MIN} 到 ${TIME_MAX}）`} value={c.a} onChange={(a) => onChange({ ...c, a })} />
            : <Input size="sm" className={num} inputMode="decimal" aria-label={`${name} 的下限`} value={c.a} onChange={(e) => onChange({ ...c, a: e.target.value })} />}
          <span className="text-caption text-3">到</span>
          {time ? <TimeField label={`${name} 的上限（${TIME_MIN} 到 ${TIME_MAX}）`} value={c.b} onChange={(b) => onChange({ ...c, b })} />
            : <Input size="sm" className={num} inputMode="decimal" aria-label={`${name} 的上限`} value={c.b} onChange={(e) => onChange({ ...c, b: e.target.value })} />}
          {ind?.unit && !time && <span className="text-caption text-3">{unitText(ind)}</span>}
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
        {ind?.offsets && !plain && <SegmentedToggle label={`${name} 取哪一天`} value={String(c.offset)} options={OFFSETS} onChange={(v) => onChange({ ...c, offset: Number(v) as 0 | -1 | -2 })} />}
        <button type="button" onClick={onRemove} aria-label={`删掉条件：${name}`} title="删掉这条" className="ml-auto rounded p-1 text-3 hover:bg-layer hover:text-1"><X className="h-3.5 w-3.5" strokeWidth={1.75} /></button>
      </div>
      {caveat && <p className="pb-1 text-micro leading-5 text-3">{caveat}</p>}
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

export function AddCondition({ indicators, layer, disabled, only, others, text, onAdd }: { indicators: readonly Indicator[]; layer: PickLayers; disabled?: boolean; only?: (i: Indicator) => boolean; others?: boolean; text?: string; onAdd: (ind: Indicator) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const anchor = useRef<HTMLSpanElement>(null);
  return (
    <span className="tc-pop-anchor" ref={anchor}>
      <Button size="sm" variant="ghost" icon={<Plus />} disabled={disabled} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)}>{text ?? "加条件"}</Button>
      <IndicatorFloat open={open} anchor={anchor} label="选指标" q={q} onQ={setQ} onClose={() => setOpen(false)}>
        <IndicatorList indicators={indicators} layer={layer} q={q} only={only} others={others} onPick={(i) => { onAdd(i); setOpen(false); setQ(""); anchor.current?.querySelector("button")?.focus(); }} />
      </IndicatorFloat>
    </span>
  );
}

/** 一组条件（盘中买点组、自定义卖出条件用）：逐条的错误挂在各自下面，到上限就不让再加 */
export function CondList({ items, base, layer, max, indicators, catalog, errors, empty, only, ops, plain, addText, onChange }: {
  items: CondForm[]; base: string; layer: PickLayers; max: number; indicators: readonly Indicator[]; catalog: Catalog; errors: readonly TacticError[]; empty: string;
  only?: (i: Indicator) => boolean; ops?: readonly TacticOp[]; plain?: boolean; addText?: string; onChange: (next: CondForm[]) => void;
}) {
  return (
    <div>
      {items.map((c, j) => (
        <ConditionRow key={c.key} c={c} indicators={indicators} catalog={catalog} layer={layer} only={only} ops={ops} plain={plain} errors={itemErrors(errors, base, j)}
          onChange={(next) => onChange(items.map((x) => (x.key === c.key ? next : x)))} onRemove={() => onChange(items.filter((x) => x.key !== c.key))} />
      ))}
      {!items.length && <p className="text-caption text-3">{empty}</p>}
      <div className="mt-1 flex items-center gap-2">
        {items.length >= max ? <span className="text-caption text-3">已到 {max} 条上限</span>
          : <AddCondition indicators={indicators} layer={layer} only={only} others={plain ? false : undefined} text={addText}
              onAdd={(ind) => { const c = newCondition(ind); onChange([...items, ops && !ops.includes(c.op) ? { ...c, op: ind.type === "bool" ? "is" : ">=" } : c]); }} />}
      </div>
    </div>
  );
}

/** 盘中买点组：T+1 盘中逐分钟判，任一组满足即买，组内要同一分钟全部满足；只能用盘中层指标 */
function BuyGroups({ form, indicators, catalog, errors, templates, onForm }: {
  form: TacticForm; indicators: readonly Indicator[]; catalog: Catalog; errors: readonly TacticError[]; templates: readonly BuyGroupTemplate[]; onForm: (f: TacticForm) => void;
}) {
  const groups = form.buy_groups;
  const full = groups.length >= BUY_GROUP_MAX;
  const set = (next: BuyGroupForm[]) => onForm({ ...form, buy_groups: next, fill: { ...form.fill, at: next.length ? "intraday" : form.fill.at === "intraday" ? "open" : form.fill.at } });
  const usable = templates.filter((t) => t.valid);
  return (
    <section className="tc-section" aria-label="盘中买点组">
      <div className="tc-section-head">
        <h4 className="text-body font-semibold text-1">盘中买点组</h4><span className="num text-caption text-3">{groups.length}/{BUY_GROUP_MAX}</span>
        <span className="text-caption text-3">不填就按下面的开盘或收盘买；填了就在 T+1 盘中逐分钟判，任一组满足即买，组内要同一分钟全部满足</span>
      </div>
      {groups.map((g, i) => {
        const base = `buy_groups[${i}]`;
        const label = g.name.trim() || `第 ${i + 1} 组`;
        return (
          <div key={g.key} className="tc-cond-wrap py-2" role="group" aria-label={`买点组 ${i + 1}`}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-caption text-2">第 {i + 1} 组 · 同一分钟全部满足</span>
              <Input size="sm" className="w-44" maxLength={20} aria-label={`第 ${i + 1} 组的名称`} placeholder="名称（可不填）" value={g.name} onChange={(e) => set(groups.map((x) => (x.key === g.key ? { ...g, name: e.target.value } : x)))} />
              <span className="num text-caption text-3">{g.items.length}/{BUY_GROUP_ITEMS_MAX}</span>
              <button type="button" aria-label={`删掉买点组：${label}`} title="删掉这一组" onClick={() => set(groups.filter((x) => x.key !== g.key))} className="ml-auto rounded p-1 text-3 hover:bg-layer hover:text-1"><X className="h-3.5 w-3.5" strokeWidth={1.75} /></button>
            </div>
            <div className="pl-3">
              <CondList items={g.items} base={`${base}.items`} layer="intraday" max={BUY_GROUP_ITEMS_MAX} indicators={indicators} catalog={catalog} errors={errors}
                empty="还没有条件，这一组至少要一条盘中指标的条件。" onChange={(items) => set(groups.map((x) => (x.key === g.key ? { ...g, items } : x)))} />
            </div>
            <Errors items={ownErrors(errors, base)} />
          </div>
        );
      })}
      {!groups.length && <p className="text-caption text-3">没有买点组：按下面「回测成交」里选的开盘或收盘买。</p>}
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        {full ? <span className="text-caption text-3">已到 {BUY_GROUP_MAX} 组上限</span> : <>
          <Button size="sm" variant="ghost" icon={<Plus />} onClick={() => set([...groups, newBuyGroup()])}>加一组</Button>
          {usable.length > 0 && <span className="ml-1 text-caption text-3">套用模板</span>}
          {usable.map((t) => <Button key={t.id} size="sm" variant="secondary" title={`${t.description}（${t.text}）`} onClick={() => set([...groups, templateToGroup(t)])}>{t.name}</Button>)}
        </>}
      </div>
      {usable.length > 0 && (
        <details className="mt-2 text-caption">
          <summary className="cursor-pointer text-2 hover:text-1">模板是什么（<span className="num">{usable.length}</span> 个，示例参数，非推荐）</summary>
          <ul className="mt-1 space-y-1.5">
            {usable.map((t) => (
              <li key={t.id} className="leading-5">
                <span className="text-1">{t.name}</span><span className="ml-2 text-2">{t.text}</span>
                <span className="block text-3">{t.description}</span>
                <span className="block text-micro text-3">{t.note}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <p className="mt-2 text-micro leading-5 text-3">买点在某一分钟满足，按下一分钟的开盘价成交（不用同一分钟的收盘价）；14:57 起不再买。盘中指标只覆盖分钟池（当日或前两个交易日触及过涨停的沪深股票），买入日没有分钟数据的记「缺分钟数据」，不计入统计。</p>
      <Errors items={errors.filter((e) => e.path === "buy_groups").map((e) => e.message)} />
    </section>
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
  /** 盘中买点组的模板（第一条是「竞价弱转强」）；不给就没有一键套用 */
  templates?: readonly BuyGroupTemplate[];
  onForm: (f: TacticForm) => void;
}

const DAY_WHEN: { key: "same_day" | "observe"; label: string }[] = [{ key: "same_day", label: "当天收盘卖" }, { key: "observe", label: "次日开盘卖" }];

/** 加一档持有天数（1 到 60 的整数） */
function HoldAdd({ current, onAdd }: { current: readonly number[]; onAdd: (d: number) => void }) {
  const [text, setText] = useState("");
  const result = text.trim() === "" ? null : holdToAdd(text, current);
  const add = () => { if (typeof result === "number") { onAdd(result); setText(""); } };
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Input size="sm" className="num w-14" inputMode="numeric" aria-label={`加一档持有天数（${HOLD_RANGE[0]} 到 ${HOLD_RANGE[1]}）`} placeholder="天数" value={text}
        onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
      <Button size="sm" variant="ghost" icon={<Plus />} disabled={typeof result !== "number"} onClick={add}>加一档</Button>
      {typeof result === "string" && <span className="text-caption text-3">{result}</span>}
    </span>
  );
}

/** 抽屉里的表单本体（不含抽屉外壳和保存按钮），测试直接渲染它 */
export function TacticEditorForm({ form, indicators, errors, templates = [], onForm }: TacticEditorFormProps) {
  const catalog = useMemo(() => catalogOf(indicators), [indicators]);
  const rankInd = catalog.get(form.rank.by);
  const usedExits = new Set(form.exits.map((e) => e.type));
  const freeExits = EXIT_TYPES.filter((t) => !usedExits.has(t.type));
  const setExit = (i: number, next: ExitForm) => onForm({ ...form, exits: form.exits.map((e, j) => (j === i ? next : e)) });
  const holds = holdChoices(form.hold_days);
  const intraday = form.buy_groups.length > 0 || form.fill.at === "intraday";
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
          <span className="text-caption text-3">{form.scope === "theme" ? "题材 = 腾讯概念板块（成分 5 到 300 只）加申万二级行业，一只股票可以属于几个题材；本机没有题材成分快照时退回当日涨停原因拆出的题材词" : "不看题材，只按个股条件选"}</span>
        </Row>
      </section>

      <p className="tc-part">买入规则 · T 日收盘后选股</p>
      {LAYERS.map((l) => <Layer key={l.key} layerKey={l.key} form={form} indicators={indicators} catalog={catalog} errors={errors} onForm={onForm} />)}

      <section className="tc-section" aria-label="每天取前几只">
        <div className="tc-section-head"><h4 className="text-body font-semibold text-1">每天取前几只</h4></div>
        <Row label="排序依据" errors={[...fieldErrors(errors, "rank.by"), ...fieldErrors(errors, "rank.param")]}>
          <IndicatorPicker indicators={indicators} layer="stock" value={form.rank.by} label="排序依据" only={(i) => i.rankable} others={false}
            onPick={(i) => onForm({ ...form, rank: { ...form.rank, by: i.id, param: i.param ? String(i.param.default) : "" } })} />
          {rankInd?.param && <label className="inline-flex items-center gap-1 text-caption text-3">N<Input size="sm" className="num w-14" inputMode="numeric" aria-label="排序依据的参数 N" value={form.rank.param} onChange={(e) => onForm({ ...form, rank: { ...form.rank, param: e.target.value } })} /></label>}
          <SegmentedToggle label="排序方向" value={form.rank.dir} options={[{ key: "desc", label: "从大到小" }, { key: "asc", label: "从小到大" }]} onChange={(v) => onForm({ ...form, rank: { ...form.rank, dir: v } })} />
        </Row>
        <Row label="取前" errors={[...fieldErrors(errors, "rank.top"), ...fieldErrors(errors, "rank.dir")]}>
          <Input size="sm" className="num w-14" inputMode="numeric" aria-label="每天取前几只" value={form.rank.top} onChange={(e) => onForm({ ...form, rank: { ...form.rank, top: e.target.value } })} />
          <span className="text-caption text-3">只（1 到 50）</span>
          <Select size="sm" aria-label="连续去重" value={form.rank.dedupe ?? (form.rank.skip_prev_selected ? "passed" : "none")}
            onChange={e => onForm({ ...form, rank: { ...form.rank, dedupe: e.target.value as TacticAst["rank"]["dedupe"], skip_prev_selected: e.target.value !== "none" } })}>
            <option value="passed">排除昨日曾达标</option>
            <option value="ranked">排除昨日原始前 {form.rank.top} 名</option>
            <option value="none">不去重</option>
          </Select>
        </Row>
      </section>

      <BuyGroups form={form} indicators={indicators} catalog={catalog} errors={errors} templates={templates} onForm={onForm} />

      <section className="tc-section" aria-label="回测成交">
        <div className="tc-section-head"><h4 className="text-body font-semibold text-1">回测成交</h4></div>
        <Row label="买入" errors={fieldErrors(errors, "fill.at")}>
          <SegmentedToggle label="买入时点" value={intraday ? "intraday" : form.fill.at} disabled={form.buy_groups.length > 0}
            options={[{ key: "open", label: "T+1 开盘" }, { key: "close", label: "T+1 收盘" }, { key: "intraday", label: "盘中触发后下一分钟成交" }]}
            onChange={(v) => onForm({ ...form, fill: { ...form.fill, at: v } })} />
          <Check on={form.fill.skip_limit_open} onChange={(v) => onForm({ ...form, fill: { ...form.fill, skip_limit_open: v } })}>{intraday ? "下一分钟开在涨停价视为买不进，继续等下一次触发" : form.fill.at === "open" ? "开盘涨停视为买不进" : "收盘涨停视为买不进"}</Check>
        </Row>
        {form.buy_groups.length > 0 && <p className="text-caption text-3">填了盘中买点组，就按盘中买点成交；要改回开盘或收盘买，先删掉上面的买点组。</p>}
        {intraday && !form.buy_groups.length && <p className="text-caption text-warn">盘中成交要有买点组：在上面「盘中买点组」里至少加一组。</p>}
        <Row label="买不进顺延" errors={fieldErrors(errors, "fill.defer_days")}>
          <Input size="sm" className="num w-14" inputMode="numeric" aria-label="买不进顺延几个交易日" value={form.fill.defer_days} onChange={(e) => onForm({ ...form, fill: { ...form.fill, defer_days: e.target.value } })} />
          <span className="text-caption text-3">个交易日（0 到 5，0 = 不顺延，这一笔不计入{intraday ? "；买点没触发也按这个顺延，缺分钟数据的不顺延" : ""}）</span>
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
          const base = `exits[${i}]`;
          return (
            <div key={e.type} className="tc-cond-wrap" role="group" aria-label={`卖点：${def?.label ?? e.type}`}>
              <div className="tc-cond">
                <span className="w-24 shrink-0 text-caption font-medium text-1">{def?.label ?? e.type}</span>
                {e.type === "board_break" && <>
                  <SegmentedToggle label="断板后什么时候卖" value={e.when} options={[...DAY_WHEN, { key: "watch", label: "断板后观察" }]} onChange={(v) => setExit(i, { ...e, when: v })} />
                  {e.when === "watch" && <span className="inline-flex items-center gap-1"><Input size="sm" className="num w-12" inputMode="numeric" aria-label="断板后观察几个交易日（1 到 5）" value={e.days} onChange={(ev) => setExit(i, { ...e, days: ev.target.value })} /><span className="text-caption text-3">个交易日</span></span>}
                </>}
                {def?.hasPct && <span className="inline-flex items-center gap-1"><Input size="sm" className="num w-16" inputMode="decimal" aria-label={`${def.label} 的百分比`} value={e.pct} onChange={(ev) => setExit(i, { ...e, pct: ev.target.value })} /><span className="text-caption text-3">%</span></span>}
                {e.type === "below_vwap" && <>
                  <span className="inline-flex items-center gap-1"><span className="text-caption text-3">低于均价</span><Input size="sm" className="num w-14" inputMode="decimal" aria-label="低于分时均价百分之几才算跌破（0 到 5）" value={e.pct} onChange={(ev) => setExit(i, { ...e, pct: ev.target.value })} /><span className="text-caption text-3">%（0 = 一跌破就算）</span></span>
                  <span className="inline-flex items-center gap-1"><span className="text-caption text-3">从</span><Input size="sm" type="time" className="num" aria-label="从几点起判（北京时间，09:30 到 14:55）" min="09:30" max="14:55" value={e.after} onChange={(ev) => setExit(i, { ...e, after: ev.target.value })} /><span className="text-caption text-3">起判</span></span>
                </>}
                {e.type === "theme_fade" && <>
                  <span className="inline-flex items-center gap-1"><span className="text-caption text-3">天梯等级一天降</span><Input size="sm" className="num w-12" inputMode="numeric" aria-label="题材天梯等级一天降几级以上（1 到 5）" value={e.drop} onChange={(ev) => setExit(i, { ...e, drop: ev.target.value })} /><span className="text-caption text-3">级以上，或退出龙头池</span></span>
                  <SegmentedToggle label="题材退潮后什么时候卖" value={e.when === "same_day" ? "same_day" : "observe"} options={DAY_WHEN} onChange={(v) => setExit(i, { ...e, when: v })} />
                </>}
                {e.type === "custom" && <>
                  <SegmentedToggle label="自定义条件之间的关系" value={e.mode} options={[{ key: "all", label: "全部满足" }, { key: "any", label: "任一满足" }]} onChange={(v) => setExit(i, { ...e, mode: v })} />
                  <SegmentedToggle label="自定义条件满足后什么时候卖" value={e.when === "observe" ? "observe" : "same_day"} options={DAY_WHEN} onChange={(v) => setExit(i, { ...e, when: v })} />
                  <span className="num text-caption text-3">{e.items.length}/{CUSTOM_EXIT_MAX}</span>
                </>}
                <button type="button" aria-label={`删掉卖点：${def?.label ?? e.type}`} title="删掉这条" onClick={() => onForm({ ...form, exits: form.exits.filter((_, j) => j !== i) })} className="ml-auto rounded p-1 text-3 hover:bg-layer hover:text-1"><X className="h-3.5 w-3.5" strokeWidth={1.75} /></button>
              </div>
              <p className="pb-1 text-micro leading-5 text-3">{def?.hint}{e.type === "board_break" && e.when === "watch" && "；断板后观察：这几个交易日内重新涨停就不卖，否则最后一天收盘卖"}</p>
              {e.type === "custom" && (
                <div className="pb-1 pl-3">
                  <CondList items={e.items} base={`${base}.items`} layer={CUSTOM_EXIT_LAYERS} max={CUSTOM_EXIT_MAX} indicators={indicators} catalog={catalog} errors={errors}
                    empty="还没有条件，至少要一条（持仓浮盈亏、自峰值回撤、持有天数，或个股盘后、大盘的读数）。" onChange={(items) => setExit(i, { ...e, items })} />
                </div>
              )}
              <Errors items={ownErrors(errors, base)} />
            </div>
          );
        })}
        {!form.exits.length && <p className="text-caption text-3">没有卖点，只按最长持有到期卖。</p>}
        {freeExits.length > 0 && form.exits.length < EXIT_MAX && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5"><span className="text-caption text-3">加卖点</span>
            {freeExits.map((t) => <Button key={t.type} size="sm" variant="secondary" onClick={() => onForm({ ...form, exits: [...form.exits, newExit(t.type)] })}>{t.label}</Button>)}
          </div>
        )}
        <p className="mt-2 text-micro leading-5 text-3">「跌破分时均价」要读分钟线，只覆盖分钟池；「题材退潮」看入选当天的主题材，没有题材成分的日子不判。严格执行按可成交时序处理。收盘后才确认的退出条件，最早于下一交易日执行。</p>
        <Errors items={errors.filter((e) => e.path === "exits").map((e) => e.message)} />
      </section>

      <section className="tc-section" aria-label="最长持有">
        <div className="tc-section-head"><h4 className="text-body font-semibold text-1">最长持有</h4><span className="num text-caption text-3">{form.hold_days.length}/{HOLD_MAX}</span><span className="text-caption text-3">勾上的各档同时回测</span></div>
        <Row label="持有档" errors={fieldErrors(errors, "hold_days")}>
          <span role="group" aria-label="持有档（交易日）" className="inline-flex flex-wrap gap-x-3 gap-y-1">
            {holds.map((d) => <Check key={d} on={form.hold_days.includes(d)} onChange={(v) => toggleHold(d, v)}><span className="num">{d}</span> 日</Check>)}
          </span>
        </Row>
        <Row label="别的天数">
          <HoldAdd current={form.hold_days} onAdd={(d) => toggleHold(d, true)} />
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
  panel?: PanelStatus | null;
  settings?: RunSettings;
  /** 标题里的名字和版本：新增时 version 为 0 */
  title: string;
  version: number;
  initial: TacticAst;
  indicators: readonly Indicator[];
  /** 盘中买点组的模板 */
  templates?: readonly BuyGroupTemplate[];
  /** 保存：返回校验错误（空数组 = 存好了，由上层关抽屉） */
  onSave: (tactic: TacticAst) => Promise<TacticError[]>;
  onClose: () => void;
}

export function TacticEditor({ panel, settings, title, version, initial, indicators, templates, onSave, onClose }: TacticEditorProps) {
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
        <DraftImpact panel={panel} settings={settings} initial={initial} current={formToAst(form, catalog)} />
        <div className="tc-drawer-body"><TacticEditorForm form={form} indicators={indicators} errors={errors} templates={templates} onForm={setForm} /></div>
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
