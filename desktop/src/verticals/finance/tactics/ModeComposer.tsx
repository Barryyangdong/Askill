import { useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ChevronRight, Layers3, Plus, Wallet, X } from "lucide-react";
import { fmtMoney, type StrategyRef, type ModeView, type TacticsView } from "@/lib/tactics";
import { Input } from "@/components/ui/Field";
import { validCapital } from "./ModeAllocation";
import { allocation, percentage } from "./allocation";
import { MODE_MAX_STRATEGIES, breadthBands, modeSource, moved, newStrategy, refKey, type ModeForm, type StrategyForm } from "./modeModel";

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

export function ModeComposer({form,view,onForm,capital,hide,onCapital,inspect,picker}:{
  form:ModeForm; view:Pick<TacticsView,"tactics"|"presets">; onForm:(f:ModeForm)=>void;
  capital:string; onCapital?:(s:string)=>void; hide:boolean; inspect:(ref:StrategyRef)=>void;
  picker?:ReactNode;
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
      {picker}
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
      {!picker && !strategies.length && <button type="button" className="td-slot" onClick={()=>{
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

/** 组合框与卡片共用取票顺序。草稿只展示当前输入，不套用上一个版本的仓位。 */
type CompositionProps = {
  inspect:(r:StrategyRef)=>void;
} & ({ mode:ModeView; adjust?:()=>void } | { form:ModeForm; view:Pick<TacticsView,"tactics"|"presets"> });

export function Composition(props: CompositionProps) {
  const saved = "mode" in props;
  const spec = saved ? props.mode.versions.at(-1)?.spec : null;
  const bands = spec && breadthBands(spec);
  const [preview, setPreview] = useState(1);
  const band = bands?.[preview];
  const name = saved ? props.mode.name : props.form.name.trim() || "新建模式";
  const items = saved ? (spec?.strategies ?? []).map((s,i) => {
    const r = props.mode.refs.find(v=>v.index===i);
    const unavailable = !r || r.state==="deleted" || r.state==="missing_version";
    const cap = band?.cap ?? spec?.default_tier ?? 0;
    const pct = spec ? Math.min(s.lot==="equal" ? cap/spec.max_holdings : s.lot,spec.max_per_stock,cap) : null;
    return { ref:s.ref, name:r?.name, unavailable, enabled:s.enabled && r?.state!=="disabled", pct };
  }) : props.form.strategies.map(s => {
    const src = modeSource(s.ref,props.view.tactics,props.view.presets);
    return { ref:s.ref, name:src?.tactic.name, unavailable:!src, enabled:s.enabled, pct:allocation(props.form,[s])?.each };
  });
  return <section className="td-composition" aria-label={name+"的战法组合"}>
    <header><Layers3 size={15}/><b title={name}>{name}</b>
      <span>{saved ? "" : "草稿 · "}{items.length} 条战法{spec && (bands ? <> · 单只上限 {percentage(spec.max_per_stock)}</> : <>{spec.tiers.length?" · 默认仓位 ":" · 总仓位 "}{percentage(spec.default_tier)}</>)}</span>
      {saved && props.adjust && <button type="button" onClick={props.adjust}>调仓位<ChevronRight size={14}/></button>}
    </header>
    {bands && band && <section className="td-breadth" aria-label="按收盘上涨占比预览次日仓位和战法">
      <p>收盘上涨占比 · 点选预览 <span>次日总仓上限</span></p>
      <div role="group" aria-label="预览行情">
        {bands.map(({label,range,cap},i)=><button type="button" key={label} aria-pressed={preview===i} onClick={()=>setPreview(i)}>
          <strong>{label}</strong><b className="num">{percentage(cap)}</b>
          <span>{range}</span><i aria-hidden="true" style={{width:percentage(cap)}}/>
        </button>)}
      </div>
      <p aria-live="polite">{band.label}时允许 {items.filter((s,i)=>s.enabled && !s.unavailable && band.active[i]).length} 条参与，仍需满足各自选股条件</p>
    </section>}
    <div aria-live={band ? "polite" : undefined}>{items.map(({ref,name,unavailable,enabled,pct},i)=>{
      const paused = band && !band.active[i];
      const active = enabled && !unavailable && !paused;
      return <button type="button" key={refKey(ref) || i} disabled={unavailable} data-active={active}
        onClick={()=>ref && props.inspect(ref)}>
        <i className="td-index">{i+1}</i>{name ?? "战法"}{ref?.kind==="tactic"?" v"+ref.version:""}
        <span>{unavailable?"不可用":!enabled?"已停用":paused?"本档暂停":pct==null?"待分配":"每只 "+percentage(pct)}</span>
      </button>;
    })}{!items.length && <span className="td-add-hint"><Plus size={14}/>勾选下方卡片加入模式</span>}</div>
  </section>;
}
