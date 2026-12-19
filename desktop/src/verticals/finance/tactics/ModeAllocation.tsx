import { Minus, Plus } from "lucide-react";
import { Input, Select } from "@/components/ui/Field";
import { allocation, percentage } from "./allocation";
import type { ModeForm, StrategyForm } from "./modeModel";

export interface CapitalProps { capital?: string; onCapital?: (amount: string) => void; hide?: boolean }
export const validCapital = (s: string) => Number(s) >= 10000 && Number(s) <= 1e9;

export function StartCapital({ capital, onCapital, hide }: CapitalProps) {
  return <label>模拟初始资金（元）
    <Input block inputMode="decimal" type={hide ? "password" : "text"} autoComplete="off" disabled={!onCapital}
      className="num" value={capital} onChange={e => onCapital?.(e.target.value)} />
  </label>;
}

const weights = Array.from({ length: 10 }, (_, i) => String(i + 1));

function WeightOptions({ value, onChange, label, equal }: {
  value: string; onChange: (v: string) => void; label: string; equal?: boolean;
}) {
  return <label>{label}
    <Select block value={value} onChange={e => onChange(e.target.value)}>
      {equal && <option value="equal">按名额平分</option>}
      {!weights.includes(value) && value !== "equal" && <option value={value}>
        {value.trim() && Number(value) > 0 && Number(value) <= 10 ? percentage(Number(value)) : "请检查仓位"}
      </option>}
      {weights.map(n => <option key={n} value={n}>{percentage(Number(n))}</option>)}
    </Select>
  </label>;
}

interface AllocationProps extends CapitalProps {
  form: ModeForm;
  onForm: (next: ModeForm) => void;
  active: StrategyForm[];
}

/** 从同一份表单推导图和预算。只有用户主动修改比例时才会更新明细里的分配。 */
export function ModeAllocation({ form, onForm, active, capital = "200000", onCapital, hide }: AllocationProps) {
  const slots = Number(form.max_holdings), weight = Number(form.default_tier);
  const validSlots = Number.isInteger(slots) && slots >= 1 && slots <= 50;
  const changeSlots = (max_holdings: string) => onForm({ ...form, max_holdings });
  const a = allocation(form, active);
  const money = (n: number) => hide ? "••••" :
    (Number(capital) * n / 10).toLocaleString("zh-CN", { maximumFractionDigits: 2 }) + " 元";
  const capped = a && a.plan > a.cap && a.weight > a.cap;
  const single = active.length === 1 ? active[0] : null;
  const setCap = (max_per_stock: string) => onForm({ ...form, max_per_stock });
  const setLot = (v: string) => onForm({ ...form, strategies: form.strategies.map(s => active.includes(s)
    ? { ...s, lotEqual: v === "equal", lot: v === "equal" ? s.lot : v } : s) });
  const lot = active[0];

  return <>
    <div className="tc-quick-fields tc-money-inputs">
      <StartCapital capital={capital} onCapital={onCapital} hide={hide} />
      <div>
        <span>最多同时持有几只</span>
        <div className="tc-counter">
          <button type="button" aria-label="减少持股名额" disabled={slots <= 1}
            onClick={() => changeSlots(String(validSlots ? slots - 1 : 1))}><Minus /></button>
          <Input block type="number" aria-label="最多同时持有几只" min={1} max={50} value={form.max_holdings}
            onChange={e => changeSlots(e.target.value)} />
          <button type="button" aria-label="增加持股名额" disabled={slots >= 50}
            onClick={() => changeSlots(String(validSlots ? slots + 1 : 1))}><Plus /></button>
        </div>
      </div>
      {!hide && onCapital && <div className="tc-money-shortcuts" role="group" aria-label="快速选择本金">
        {[5, 10, 20, 50].map(n => <button key={n} type="button" aria-pressed={Number(capital) === n * 10000}
          onClick={() => onCapital(String(n * 10000))}>{n} 万</button>)}
      </div>}
      <label className="tc-exposure">
        <span>{form.tiers.length ? "默认总仓位上限" : "总投入上限"} <b>{percentage(weight)}</b></span>
        <input type="range" min="0" max="10" step="0.5" value={form.default_tier} aria-label="总投入上限"
          aria-valuetext={percentage(weight)} onChange={e => onForm({ ...form, default_tier: e.target.value })} />
      </label>
      {lot && !a?.mixed
        ? <WeightOptions label={single ? "每只计划投入" : "各战法每只计划投入"} equal value={lot.lotEqual ? "equal" : lot.lot} onChange={setLot} />
        : <span className="tc-compact">{lot ? "各战法比例不同，可在「完整设置」修改。" : "请先启用战法。"}</span>}
    </div>
    {!validSlots && <p className="tc-compact text-warn">持股名额请填 1 到 50 的整数。</p>}
    {a && validCapital(capital) && <div className="tc-purse" aria-live="polite">
      <div className="tc-purse-label">
        <strong>{a.mixed ? "按单只最高预算示意" : "空仓时的资金分配"}</strong>
        <span>计划投入 {percentage(a.total)} · 现金 {percentage(10 - a.total)}</span>
      </div>
      <div className="tc-purse-bar" aria-hidden="true">
        {a.parts.map((part, i) => <span key={i} style={{ width: percentage(part) }}>
          {part >= 1.3 && percentage(part)}
        </span>)}
        {10 - a.total >= 1.3 && <b>现金</b>}
      </div>
      <dl className="tc-create-preview" aria-label="按初始资金和默认仓位估算">
        <div><dt>单只预算最高</dt><dd>{money(a.each)}</dd></div>
        <div><dt>合计最多投入</dt><dd>{money(a.total)}</dd></div>
        <div><dt>预留现金</dt><dd>{money(10 - a.total)}</dd></div>
      </dl>
      {a.weight === 0 && <p className="text-warn">此档位不买入。</p>}
      {capped && <p className="text-warn">每只计划 {percentage(a.plan)}，受单只上限限制，按 {percentage(a.cap)} 计算。
        <button type="button" className="ts-link" onClick={() => setCap(String(Math.min(a.plan, a.weight)))}>
          将上限调至 {percentage(Math.min(a.plan, a.weight))}
        </button></p>}
      {!a.mixed && a.each * slots > a.weight + 1e-8 && <p>总投入先到上限，最后的名额可能只分到部分资金或空着。</p>}
    </div>}
    <details className="tc-cap">
      <summary>单只上限 {percentage(Number(form.max_per_stock))} · 调整与计算说明</summary>
      <div className="tc-quick-fields mt-2">
        <WeightOptions label="每只最多占总资产" value={form.max_per_stock} onChange={setCap} />
      </div>
      {single?.lotEqual && a && <p>按 {slots} 只等分，每只计划投入总资产的 {percentage(a.plan)}，单只上限 {percentage(a.cap)}。</p>}
      <p>按初始资金和默认仓位估算。实际买入还受可用现金、整手及风控限制。</p>
    </details>
  </>;
}
