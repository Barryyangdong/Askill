import { useSearchParams } from "react-router-dom";
import {useEffect,useState} from 'react';
import { JourneyLink as Link } from "@/components/JourneyLink";
import {backend} from '../lib/backend';
import {MODE_METRICS,SAMPLE_LABELS,describeModeQuery,latestRules,type ModeStore,type ModeCombination,type ModeRun} from '../lib/modeStudio';
import {PageHeader} from '../components/ui/PageHeader';
import {Panel} from '../components/ui/Panel';
import {Tabs} from '../components/ui/Tabs';
import {PatternLab} from '../components/PatternLab';
import {TacticsTab} from '../tactics/TacticsTab';
import {ModesTab} from '../tactics/ModesTab';
import {storageGet,storageSet} from '../lib/storage';

const control='h-8 rounded border border-line-strong bg-selected px-3 text-caption text-1';
const btn='inline-flex h-7 items-center rounded border border-line-strong px-2.5 text-caption text-1 hover:bg-layer disabled:opacity-50';
const link='text-caption text-2 underline-offset-2 hover:text-1 hover:underline disabled:opacity-50';
const VIEW_KEY='research-modes-view';
type View='tactics'|'modes'|'watch';

export function ModeRunReport({run}:{run:ModeRun}){
 return <section className="panel p-4"><div className="flex flex-wrap justify-between gap-2"><h3 className="text-body font-semibold text-1">{run.combination.name} · v{run.combination.version}</h3><time className="num text-caption text-3">{new Date(run.created_at).toLocaleString('zh-CN')}</time></div>
 <p className="my-2 text-caption text-3">当前观察快照 · 按组合顺序、同规则内按代码分配观察名额 · 不代表模拟成交</p>
 <div className="metric-strip my-3 grid-cols-2 rounded bg-layer sm:grid-cols-5">{Object.entries(SAMPLE_LABELS).map(([key,label])=><div key={key} className="metric-strip-cell text-micro text-3">{label}<strong className="num mt-0.5 block text-metric font-semibold text-1">{run.samples.filter(s=>s.status===key).length}</strong></div>)}</div>
 <p className="mb-3 text-caption text-2">{run.previous_id?`较同版本上次：新增 ${run.added.length} · 移出 ${run.removed.length} · 无法确认 ${run.uncertain?.length??0}`:'该版本首次留存，尚无可比观察'}</p>
 <details className="mb-3 text-caption text-2"><summary className="cursor-pointer text-3 hover:text-1">数据覆盖与冻结规则</summary>{run.results.map((r,i)=><div key={i} className="mt-2"><p>{run.rules[i]?.name} v{run.rules[i]?.version} · {r.universe.label} · {r.quotes.source} · 获取 {r.quotes.fetched_at??'时间未知'}{r.quotes.cached?' · 缓存':''}</p>{r.gaps.map((g,j)=><p key={j} className="text-warn">{g}</p>)}{run.rules[i]&&<p className="text-3">{describeModeQuery(run.rules[i]!.query)}</p>}</div>)}</details>
 <div className="overflow-auto"><table className="w-full text-left text-caption"><thead><tr className="text-micro text-3">{['标的','规则','去向','逐项依据'].map(h=><th key={h} className="py-1.5 pr-3 font-normal">{h}</th>)}</tr></thead><tbody>{run.samples.map((s,i)=><tr key={i} className="border-t border-line align-top"><td className="py-2 pr-3"><Link className="text-1 underline-offset-2 hover:underline" to={`/workbench?symbol=${encodeURIComponent(s.symbol)}`}>{s.name} <span className="font-mono text-3">{s.symbol}</span></Link></td><td className="py-2 pr-3 text-2">{run.rules.find(r=>`${r.id}@${r.version}`===s.rule)?.name}</td><td className="whitespace-nowrap py-2 pr-3 text-1">{SAMPLE_LABELS[s.status]}</td><td className="py-2 text-2">{s.checks.map(c=><span key={c.id} className={`mr-3 inline-block ${c.state==='missing'?'text-warn':''}`}>{MODE_METRICS.find(m=>m[0]===c.id)?.[1]??({st:'ST 标记',halted:'停牌状态'} as Record<string,string>)[c.id]??c.id}：{c.shown} · {({met:'满足',unmet:'不满足',missing:'缺失'} as Record<string,string>)[c.state]}</span>)}</td></tr>)}</tbody></table>{!run.samples.length&&<p className="py-6 text-body text-3">范围内没有可核对的标的；请检查自选或上面的数据缺口。</p>}</div>
 </section>;
}

/**
 * 模式研究：战法（分层写买卖规则，程序按规则回测，见 ../tactics/）、模式（几条战法配上仓位、名额和风控，回测、模拟账本和次日计划，同一个目录）和观察（我的规则的组合、观察快照、盘中自动留存，加三条经典战法的当天样本）。
 * 观察里写条件只在「条件筛选」一个地方：那里核对完点「存成模式规则」，这里只组合和留存，不再有第二套条件表单。
 * 进门落到战法；带 m 的链接落到模式；旧地址的 view=patterns / view=rules、带 run / mode / pattern 的链接都落到观察。
 */
export function ModeStudio(){
 const [data,setData]=useState<ModeStore>({rules:[],combinations:[],runs:[]});const [ready,setReady]=useState(false);const [busy,setBusy]=useState(false);const [error,setError]=useState('');
 const [comboName,setComboName]=useState('');const [refs,setRefs]=useState<string[]>([]);const [limit,setLimit]=useState('10');const [comboEditing,setComboEditing]=useState<ModeCombination|null>(null);const [params,setParams]=useSearchParams();const selected=params.get('run')??'';
 const asked=params.get('view');
 const stored=storageGet(VIEW_KEY);
 const view:View=asked==='tactics'?'tactics':asked==='modes'?'modes':asked==='watch'||asked==='rules'||asked==='patterns'?'watch':params.get('tactic')||params.get('preset')?'tactics':params.get('m')?'modes':params.get('run')||params.get('mode')||params.get('pattern')?'watch':stored==='watch'||stored==='modes'?stored:'tactics';
 const setView=(next:View)=>{storageSet(VIEW_KEY,next);setParams(previous=>{const out=new URLSearchParams(previous);out.set('view',next);return out;},{replace:true});};
 const setSelected=(id:string)=>setParams(previous=>{const next=new URLSearchParams(previous);next.set('run',id);return next;},{replace:true});
 const reload=()=>backend.modeStudio().then(value=>{setData(value);setReady(true);setError('');}).catch(()=>setError('模式数据没读到，请重试。'));
 useEffect(()=>{let alive=true;backend.modeStudio().then(d=>{if(alive){setData(d);setReady(true);}}).catch(()=>{if(alive)setError('模式数据没读到，请重试。');});return()=>{alive=false;};},[]);
 const act=async(body:Record<string,unknown>)=>{setBusy(true);setError('');try{setData(await backend.modeAction(body));return true;}catch(e){setError(e instanceof Error?e.message:'操作未完成');return false;}finally{setBusy(false);}};
 const latest=latestRules(data.rules);
 const run=selected?data.runs.find(r=>r.id===selected):data.runs.at(-1);
 useEffect(()=>{if(ready&&view==='watch'&&!selected&&run)setSelected(run.id);},[ready,view,selected,run?.id]);
 const tracking=(c:ModeCombination)=>data.tracking?.[`${c.id}@${c.version}`];
 return <div><PageHeader title="模式研究" description="战法是一条可回测的买卖规则，程序按规则算历史样本的统计；模式把几条战法配上仓位、名额和风控，按规则回测、记模拟账本、列出次日计划；观察是把条件筛选存下的规则组合起来，留存当天的观察快照。"/>
 <Tabs variant="segment" label="模式视图" className="mb-3" value={view} onChange={setView}
  options={[{key:'tactics',label:'战法'},{key:'modes',label:'模式'},{key:'watch',label:'观察',badge:ready&&latest.length?latest.length:undefined}]}/>
 {view==='tactics'?<TacticsTab/>:view==='modes'?<ModesTab/>:<>
 {error&&<p role="alert" className="mb-3 text-body text-error">{error} <button type="button" className="underline" onClick={()=>void reload()}>重新读取</button></p>}
 <h2 className="mb-2 text-body font-semibold text-1">我的规则 <span className="font-normal text-3">条件筛选里存下的规则，组合后留存观察快照</span></h2>
 {!ready&&!error&&<p role="status" className="mb-3 text-caption text-3">正在读取自定义模式与版本…</p>}
 {ready&&!data.rules.length&&<Panel title="从一条自己的规则开始" className="mb-3">
  <ol className="grid gap-3 text-body sm:grid-cols-3">{[
   ['在「条件筛选」写条件','选范围、填几条读数区间，核对一遍，点「存成模式规则」。'],
   ['把规则组成组合','按顺序分配观察名额，同一只股票只算一次。'],
   ['留存观察快照','手动留存，或开盘中自动留存（每 15 分钟一次）。'],
  ].map(([t,d],i)=><li key={t}><span className="num text-caption text-3">{String(i+1).padStart(2,'0')}</span><strong className="mt-1 block font-medium text-1">{t}</strong><span className="mt-1 block text-caption leading-5 text-2">{d}</span></li>)}</ol>
  <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3"><Link className={btn} to="/candidates">去写条件</Link><span className="text-caption text-3">或者从预设开始：</span>
   {[{id:'active',name:'量能活跃观察'},{id:'pullback',name:'大额回撤观察'}].map(p=><button key={p.id} type="button" disabled={busy} className={btn} onClick={()=>void act({action:'create_preset',preset:p.id})}>{p.name}</button>)}</div>
  <p className="mt-2 text-caption text-3">预设用于当前观察，不是历史战法收益。</p>
 </Panel>}
 {busy&&<p role="status" className="mb-3 text-caption text-2">正在处理；取数完成后自动留存，请勿重复提交。</p>}
 {ready&&data.rules.length>0&&<div className="mb-3 grid gap-2 lg:grid-cols-2">
  <Panel title="规则" meta={<span className="num">{latest.length} 条 · 只列最新版本</span>} actions={<Link className={link} to="/candidates">新建</Link>}>
   <ul className="divide-y divide-line">{latest.map(r=><li key={r.id} className="flex items-start justify-between gap-3 py-2"><div className="min-w-0"><p className="text-body text-1">{r.name} <span className="num text-caption text-3">v{r.version}</span></p><p className="mt-0.5 text-caption text-2">{describeModeQuery(r.query)}</p></div><Link className={`${link} shrink-0`} to={`/candidates?rule=${encodeURIComponent(r.id)}`}>修订</Link></li>)}</ul>
  </Panel>
  <Panel title={comboEditing?`修订组合 · 将保存 v${comboEditing.version+1}`:'组合'} meta={<span className="num">{data.combinations.length} 个版本</span>}>
   <form onSubmit={async e=>{e.preventDefault();if(await act({action:'save_combination',id:comboEditing?.id,base_version:comboEditing?.version??0,name:comboName,limit:Number(limit),rules:refs.map(key=>{const [id,v]=key.split('@');return {id,version:Number(v)};})})){setComboEditing(null);setComboName('');setRefs([]);}}}>
    <div className="flex flex-wrap gap-2"><input aria-label="组合名称" required maxLength={60} placeholder="组合名称" className={`${control} min-w-0 flex-1`} value={comboName} onChange={e=>setComboName(e.target.value)}/><label className="flex items-center gap-2 text-caption text-2">观察名额<input aria-label="观察名额" type="number" min="1" max="100" required className={`${control} num w-20`} value={limit} onChange={e=>setLimit(e.target.value)}/></label></div>
    <div className="my-2 flex flex-wrap gap-x-4 gap-y-1">{data.rules.map(r=>{const key=`${r.id}@${r.version}`;return <label key={key} className="flex items-center gap-1.5 text-caption text-2"><input type="checkbox" checked={refs.includes(key)} onChange={e=>setRefs(e.target.checked?[...refs,key]:refs.filter(k=>k!==key))}/>{r.name} v{r.version}{refs.includes(key)&&<span className="num text-3">#{refs.indexOf(key)+1}</span>}</label>;})}</div>
    <div className="flex flex-wrap items-center gap-3"><button disabled={!ready||busy||!refs.length} className={btn}>保存组合版本</button>{comboEditing&&<button type="button" className={link} onClick={()=>{setComboEditing(null);setComboName('');setRefs([]);}}>取消修订</button>}<span className="text-caption text-3">按勾选顺序分配名额；同一股票只纳入一次。</span></div>
   </form>
   <ul className="mt-3 divide-y divide-line border-t border-line">{data.combinations.map(c=><li key={`${c.id}@${c.version}`} className="py-2 text-caption"><div className="flex flex-wrap items-center justify-between gap-2"><span className="text-body text-1">{c.name} <span className="num text-caption text-3">v{c.version} · {c.rules.length} 规则 · {c.limit} 名额</span></span>
    <span className="flex flex-wrap gap-3"><button type="button" disabled={busy} className={link} onClick={()=>void act({action:'observe',id:c.id,version:c.version})}>留存本次观察</button><button type="button" disabled={busy} className={link} onClick={()=>void act({action:'track',id:c.id,version:c.version,enabled:!tracking(c)?.enabled})}>{tracking(c)?.enabled?'暂停自动留存':'盘中自动留存'}</button><Link className={link} to={`/backtest?mode=${encodeURIComponent(c.id)}&version=${c.version}`}>历史验证</Link><button type="button" className={link} onClick={()=>{setComboEditing(c);setComboName(c.name);setLimit(String(c.limit));setRefs(c.rules.map(r=>`${r.id}@${r.version}`));}}>修订</button></span></div>
    {tracking(c)?.enabled&&<p className="mt-1 text-3">连续竞价期间每 15 分钟留存一次，只从开启后记录。{tracking(c)?.error}</p>}</li>)}</ul>
  </Panel>
 </div>}
 {ready&&data.runs.length>0&&<><h2 className="mb-2 text-body font-semibold text-1">观察快照 <span className="num font-normal text-3">近 {Math.min(20,data.runs.length)} 份</span></h2>
 <div className="mb-3 flex flex-wrap gap-1">{data.runs.slice(-20).reverse().map(r=><button type="button" aria-pressed={r.id===run?.id} className={`h-7 rounded border px-2 text-caption ${r.id===run?.id?'border-accent/60 bg-accent/10 text-1':'border-line-strong text-2 hover:bg-layer hover:text-1'}`} key={r.id} onClick={()=>setSelected(r.id)}>{r.combination.name} v{r.combination.version} · {new Date(r.created_at).toLocaleString('zh-CN')}</button>)}</div></>}
 {run?<ModeRunReport run={run}/>:selected&&ready?<p role="status" className="text-body text-2">原观察快照不存在，未选择其他记录。<button type="button" className="ml-2 underline" onClick={()=>setParams(previous=>{const next=new URLSearchParams(previous);next.delete('run');return next;},{replace:true})}>查看最新记录</button></p>:null}
 <div className="mt-5 border-t border-line pt-4"><h2 className="mb-2 text-body font-semibold text-1">经典战法 <span className="font-normal text-3">三条写死的规则，筛当天样本；要改参数、要回测，去「战法」</span></h2><PatternLab/></div>
 </>}
 </div>;
}
