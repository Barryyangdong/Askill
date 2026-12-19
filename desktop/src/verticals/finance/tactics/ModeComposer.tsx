import { ArrowDown, ArrowUp, Check, ChevronRight, Layers3, Plus, Wallet, X } from "lucide-react";
import { fmtMoney, type StrategyRef, type ModeView, type TacticsView } from "@/lib/tactics";
import { Input } from "@/components/ui/Field";
import { validCapital } from "./ModeAllocation";
import { allocation, percentage } from "./allocation";
import { MODE_MAX_STRATEGIES, modeSource, moved, newStrategy, refKey, type ModeForm, type StrategyForm } from "./modeModel";

export function toggleCard(form: ModeForm, ref: StrategyRef): ModeForm {
  const present = form.strategies.some(s => refKey(s.ref)===refKey(ref));
  if (!present && form.strategies.length>=MODE_MAX_STRATEGIES) return form;
  return {...form,strategies:present ? form.strategies.filter(s=>refKey(s.ref)!==refKey(ref)) : [...form.strategies,newStrategy(ref)]};
}

function Slider({label,value,change,min=0}: {label:string;value:number;change:(v:string)=>void;min?:number}) {
  return <input type="range" style={{background:"linear-gradient(to right,var(--td-accent) "+percentage(value)+",hsl(var(--line-strong)) "+percentage(value)+")"}} aria-label={label} aria-valuetext={percentage(value)} min={min} max={100} step={1}
    value={Number.isFinite(value)? Math.round(value*10) : min}
    onChange={e=>change(String(e.currentTarget.valueAsNumber/10))}/>;
}

export function ModeComposer({form,view,onForm,capital,hide,onCapital,inspect}:{
  form:ModeForm; view:Pick<TacticsView,"tactics"|"presets">; onForm:(f:ModeForm)=>void;
  capital:string; onCapital?:(s:string)=>void; hide:boolean; inspect:(ref:StrategyRef)=>void;
}) {
  const {strategies}=form;
  const active=strategies.filter(s=>s.enabled && modeSource(s.ref,view.tactics,view.presets));
  const plan=allocation(form,active);
  const money=(weight:number)=>hide?"••••":validCapital(capital) && Number.isFinite(weight) ? fmtMoney(Number(capital)*weight/10)+" 元":"—";
  const cap=Number(form.max_per_stock), tier=Number(form.default_tier), slots=Number(form.max_holdings);
  const update=(patch:Partial<ModeForm>)=>onForm({...form,...patch});
  const change=(s:StrategyForm,patch:Partial<StrategyForm>)=>update({strategies:strategies.map(t=>t===s?{...s,...patch}:t)});
  return <>
    <section className="td-setup panel">
      <label className="td-name">模式名称<Input block maxLength={40} value={form.name} placeholder="选一张卡片自动命名" onChange={e=>update({name:e.target.value})}/></label>
      <div className="td-money">
        <label>模拟本金（元）<Input block className="num" type={hide?"password":"text"} inputMode="decimal" autoComplete="off"
          value={capital} disabled={!onCapital} onChange={e=>onCapital?.(e.target.value)}/></label>
        <div className="td-tabs" role="group" aria-label="快速设置本金">{[5,10,20,50,100].map(v=>
          <button key={v} type="button" disabled={!onCapital} aria-pressed={!hide && Number(capital)===v*10000} onClick={()=>onCapital?.(String(v*10000))}>{v}万</button>)}</div>
      </div>
      <div className="td-sizing">
        <label>同时持有 <span><button type="button" aria-label="减少持股名额" disabled={slots<=1} onClick={()=>update({max_holdings:String(slots-1)})}>−</button>
          <input aria-label="最多持有几只" value={form.max_holdings} inputMode="numeric" onChange={e=>update({max_holdings:e.target.value.replace(/\D/g,"").slice(0,2)})}/>
          <button type="button" aria-label="增加持股名额" disabled={slots>=50} onClick={()=>update({max_holdings:String(slots+1)})}>+</button></span></label>
        <label>{form.tiers.length?"默认总仓位":"总仓位上限"} <b>{percentage(tier)}</b>
          <Slider label="总仓位上限" value={tier} change={default_tier=>update({default_tier})}/></label>
        <label>单只上限 <b>{percentage(cap)}</b>
          <Slider label="单只仓位上限" min={1} value={cap} change={max_per_stock=>update({max_per_stock})}/></label>
      </div>
      {plan && <div className="td-budget">
        <div><Wallet size={15}/>{plan.mixed?"按最高单只预算":"默认档满额示意"}<b>最多 {money(plan.total)}</b><span>留现金 {percentage(10-plan.total)}</span></div>
        <div className="td-meter" aria-hidden="true">{plan.parts.map((p,i)=><i key={i} style={{width:percentage(p)}}/>)}</div>
      </div>}
      {(slots<1 || slots>50 || !Number.isInteger(slots)) && <p role="alert">持股名额为 1 至 50 只</p>}
      {!tier && <p className="text-warn">当前默认仓位为 0%，不新开仓。</p>}
    </section>
    <section className="td-members panel">
      <header><Layers3 size={17}/><b>已选战法</b><span className="num">{strategies.length} / {MODE_MAX_STRATEGIES}</span>
        {strategies.length>1 && <div className="td-tabs">{(["by_order","round_robin"] as const).map(v=><button key={v} type="button"
          aria-pressed={form.take_order===v} onClick={()=>update({take_order:v})}>{v==="by_order"?"按顺序":"轮流选"}</button>)}</div>}</header>
      {!strategies.length && <button type="button" className="td-slot" onClick={()=>{
        const deck=document.getElementById("trading-deck");
        deck?.scrollIntoView({block:"nearest"});
        deck?.querySelector<HTMLElement>(".td-pick:not(:disabled)")?.focus({preventScroll:true});
      }}>
        <Plus size={18}/>勾选战法卡片，加入这个模式<ChevronRight size={16}/></button>}
      {strategies.map((s,i)=>{
        const src=modeSource(s.ref,view.tactics,view.presets);
        const name=src?.tactic.name ?? "战法不可用";
        const own=allocation(form,[s]);
        const pct=own?.plan ?? 0;
        return <div key={s.key} className="td-member">
          <div><span className="td-index">{i+1}</span>
            <button className="td-link" type="button" disabled={!src} onClick={()=>s.ref && inspect(s.ref)}>{name}{s.ref?.kind==="tactic"?" v"+s.ref.version:""}</button>
            <button className="td-toggle" type="button" aria-pressed={s.enabled} onClick={()=>change(s,{enabled:!s.enabled})}>{s.enabled?"已启用":"已停用"}</button>
            {strategies.length>1 && <>
              <button type="button" aria-label={"上移"+name} disabled={!i} onClick={()=>update({strategies:moved(strategies,i,-1)})}><ArrowUp size={15}/></button>
              <button type="button" aria-label={"下移"+name} disabled={i===strategies.length-1} onClick={()=>update({strategies:moved(strategies,i,1)})}><ArrowDown size={15}/></button>
            </>}
            <button type="button" aria-label={"从模式移除"+name} onClick={()=>update({strategies:strategies.filter(t=>t!==s)})}><X size={16}/></button>
          </div>
          {src && s.enabled && <>
            <div className="td-weight"><button type="button" aria-pressed={s.lotEqual} onClick={()=>change(s,{lotEqual:true})}>按名额平分</button>
              <span>每只 <b>{percentage(pct)}</b></span>
              <Slider label={name+"每只计划投入"} min={1} value={pct} change={lot=>change(s,{lotEqual:false,lot})}/>
              <span>{own && own.each<pct?"按上限 ":""}约 {own ? money(own.each):"—"}</span></div>
            <details><summary>每日最多 {Math.min(src.tactic.rank.top,s.pickAuto?Infinity:Number(s.pickCap),Number(form.pick_cap))} 只 · 预留 {percentage(Number(s.reserve))}{s.gateMode!=="always"?" · 有启动条件":""}</summary>
              <div className="td-weight"><span>为该战法预留</span><Slider label={name+"预留仓位"} value={Number(s.reserve)} change={reserve=>change(s,{reserve})}/><span>{money(Number(s.reserve))}</span></div>
              <label>每日候选 <select aria-label={name+"每日候选"} value={s.pickAuto?"auto":s.pickCap} onChange={e=>change(s,{pickAuto:e.target.value==="auto",pickCap:e.target.value==="auto"?"":e.target.value})}>
                <option value="auto">跟随战法</option>{Array.from({length:Math.min(100,Math.max(src.tactic.rank.top,Number(s.pickCap)||0))},(_,j)=><option key={j} value={j+1}>{j+1} 只</option>)}
              </select></label>
            </details>
          </>}
        </div>;
      })}
      {active.reduce((n,s)=>n+Number(s.reserve),0)>10.000000001 && <p role="alert" className="text-warn">预留总额超过 100%，请调低。</p>}
    </section>
  </>;
}

export function Composition({ mode, inspect, adjust }: { mode:ModeView; inspect:(r:StrategyRef)=>void; adjust?:()=>void }) {
  const spec=mode.versions.at(-1)?.spec;
  if (!spec) return null;
  return <section className="td-composition panel" aria-label="当前模式的战法">
    <header><Layers3 size={16}/><b>战法组合</b><span>最多 {spec.max_holdings} 只 · {spec.tiers.length?"默认":"总仓位"} {percentage(spec.default_tier)}</span>
      {adjust && <button type="button" onClick={adjust}>调仓位<ChevronRight size={14}/></button>}</header>
    <div>{spec.strategies.map((s,i)=>{
      const r=mode.refs.find(v=>v.index===i);
      const weight=Math.min(s.lot==="equal"?spec.default_tier/spec.max_holdings:s.lot,spec.max_per_stock,spec.default_tier);
      return <button type="button" key={i} disabled={!r || r.state==="deleted"} onClick={()=>inspect(s.ref)}>
        <Check size={13}/>{r?.name ?? "战法不可用"}{r?.kind==="tactic"?" v"+r.version:""}<span>{s.enabled?"每只 "+percentage(weight):"停用"}</span>
      </button>;
    })}</div>
  </section>;
}
