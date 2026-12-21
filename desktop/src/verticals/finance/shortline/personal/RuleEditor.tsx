import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Plus, X } from "lucide-react";
import { SymbolSearch } from "@/components/SymbolSearch";
import { callBackend } from "@/lib/backend";
import { queryKeys } from "@/lib/query/keys";
import { isJournalSymbol, normalizeMarketSymbol } from "@/lib/marketSymbol";
import { loadWatch, watchDisplayName } from "@/lib/watchlist";
import { endpoint, type Draft, type Members, type Action, type View, type PickedStock } from "./model";

function WatchListPicker({theme,chosen,limit,change}:{
  theme:string; chosen:PickedStock[]; limit:number; change:(items:PickedStock[])=>void;
}) {
  const [query,setQuery]=useState("");
  const [error,setError]=useState("");
  const [tab,setTab]=useState<"watch"|"members"|"paste">("watch");
  const [filter,setFilter]=useState("");
  const [paste,setPaste]=useState("");
  const roster=useQuery({
    queryKey:queryKeys.market.view("personal_watch_members",theme),
    enabled:!!theme && tab==="members",staleTime:60_000,retry:false,
    queryFn:({signal})=>callBackend<Members>(endpoint+"?theme="+encodeURIComponent(theme),{signal}),
  });
  const mine=loadWatch().filter(isJournalSymbol).map(code=>({code,name:watchDisplayName(code)}));
  const pool=tab==="watch"?mine:roster.data?.stocks??[];
  const results=pool.filter(s=>s.code.includes(filter.trim())||s.name.includes(filter.trim()));
  const has=(code:string)=>chosen.some(s=>s.code===code);
  const remove=(code:string)=>{change(chosen.filter(s=>s.code!==code));setError("");};
  function add(items:PickedStock[]) {
    const m=new Map(chosen.map(s=>[s.code,s]));
    if (!items.length || items.some(s=>!isJournalSymbol(s.code))) {
      setError("请核对名单，只支持 A 股股票代码。");return;
    }
    for (const s of items) if (!m.has(s.code)) m.set(s.code,s);
    if (m.size>limit) {setError("合计 "+m.size+" 只，超出上限。请分组或减少至 "+limit+" 只。");return;}
    if (items.length===1 && m.size===chosen.length) {setError("这只股票已在名单里。");return;}
    change([...m.values()]);setQuery("");setPaste("");setError("");
  }
  const addRaw=(raw:string)=>add(raw.trim().split(/[\s，,、;；]+/).map(s=>{
    const code=normalizeMarketSymbol(s)??"";
    return {code,name:watchDisplayName(code)};
  }));
  return <>
    <div className="pw-line"><h3>固定观察名单</h3><span>{chosen.length} / {limit} 只</span></div>
    <div className="pw-search">
      <SymbolSearch ariaLabel="搜索股票" markets={["CN"]} value={query} onChange={setQuery}
        onPick={s=>add([{code:s.symbol,name:s.name}])} onEnter={()=>addRaw(query)}/>
      <button type="button" className="pw-button" disabled={!query.trim()} onClick={()=>addRaw(query)}><Plus size={14}/>添加</button>
    </div>
    <div className="pw-source" role="group" aria-label="选择名单来源">
      {([["watch","我的自选"],["members","题材成分"],["paste","粘贴代码"]] as const).map(([k,label])=>
        <button key={k} type="button" aria-pressed={tab===k} onClick={()=>{setTab(k);setFilter("");setError("");}}>{label}</button>)}
    </div>
    {tab==="paste"?<div className="pw-stack">
      <textarea aria-label="批量粘贴股票代码" value={paste} rows={3} placeholder="多个代码用空格、逗号或换行隔开" onChange={e=>setPaste(e.target.value)}/>
      <button type="button" className="pw-button" onClick={()=>addRaw(paste)} disabled={!paste.trim()}>加入名单并去重</button>
    </div>:tab==="members"&&!theme?<p>先选一个题材，或直接搜索股票。</p>
      :tab==="members"&&roster.isError?<button type="button" className="pw-button" onClick={()=>void roster.refetch()}>成分读取失败，重新获取</button>
      :tab==="members"&&roster.isPending?<p role="status">正在读取题材成分…</p>
      :!pool.length?<p>这里暂时没有可用的股票。可以搜索或粘贴代码。</p>:<>
        <div className="pw-line">
          <input className="pw-input" aria-label="筛选可选股票" placeholder="筛选名称或代码" value={filter} onChange={e=>setFilter(e.target.value)}/>
          {results.length>0&&results.length<=limit&&<button type="button" className="pw-link" onClick={()=>add(results)}>加入这 {results.length} 只</button>}
        </div>
        <div className="pw-pool">{results.length?results.map(s=><button type="button" key={s.code} aria-pressed={has(s.code)}
          onClick={()=>has(s.code)?remove(s.code):add([s])}>{has(s.code)&&<Check size={13}/>}{s.name!==s.code&&s.name} <span>{s.code}</span></button>):"没有符合的股票"}</div>
      </>}
    {error&&<p className="text-warn" role="alert">{error}</p>}
    {chosen.length>0&&<div className="pw-tokens" aria-label="已选股票">{chosen.map(s=><button key={s.code} type="button"
      aria-label={"移除 "+s.name+" "+s.code} onClick={()=>remove(s.code)}>{s.name!==s.code&&s.name} {s.code} <X size={13}/></button>)}</div>}
    <p>名单保存后固定。日后增删自选或题材成分变动，不会替换这组股票。</p>
  </>;
}

export function RuleEditor({view,draft,busy,cancel,submit,error}:{
  view:View;draft:Draft;busy:boolean;cancel:()=>void;submit:(a:Action)=>void;error:string;
}) {
  const {from,replace}=draft;
  const [name,setName]=useState((draft.name??(from?from.name+(replace?"":" · 副本"):"")).slice(0,40));
  const [theme,setTheme]=useState(from?.theme??view.themes.find(t=>t.name===draft.name)?.code??"");
  const [filter,setFilter]=useState("");
  const [stocks,setStocks]=useState(draft.stocks);
  const [sealed,setSealed]=useState(String(from?.min_sealed??1));
  const [up,setUp]=useState(String(from?.min_up??Math.max(1,Math.ceil(stocks.length/2))));
  const selected=view.themes.find(t=>t.code===theme);
  const themes=view.themes.filter(t=>t.code===theme || (t.name+t.code).toLowerCase().includes(filter.trim().toLowerCase()));
  const title=name.trim() || (selected?.name??"")+"观察";
  const valid=(raw:string,max:number)=>/^[1-9]\d*$/.test(raw)&&Number(raw)<=max;
  const problem=!selected?"请选择要跟踪的题材":!valid(sealed,selected.members)?"封板家数须为 1 至 "+selected.members+" 之间的整数"
    :!stocks.length?"请添加观察股票":stocks.length>view.max_codes?"请将名单减少到 "+view.max_codes+" 只以内"
    :!valid(up,stocks.length)?"上涨家数须为 1 至 "+stocks.length+" 之间的整数"
    :title.length>40?"请为计划起一个短一些的名字":"";
  return <form className="pw-box" onSubmit={e=>{
    e.preventDefault();
    if(!problem&&!busy)submit({action:"save",...(replace&&from?{id:from.id}:{}),name:title,theme,codes:stocks.map(s=>s.code),min_sealed:Number(sealed),min_up:Number(up)});
  }}>
    <div className="pw-line pw-head"><h2>{replace?"另存新版本":from?"复制观察计划":"新建观察计划"}</h2>
      <button type="button" className="pw-link" disabled={busy} onClick={cancel}>取消</button></div>
    <fieldset disabled={busy} className="pw-form">
      <div className="pw-stack">
        <label>计划名称<input className="pw-input" value={name} maxLength={40} placeholder={title} onChange={e=>setName(e.target.value)}/></label>
        <h3>同时核对两个条件</h3>
        <input className="pw-input" aria-label="筛选题材" placeholder="输入关键词筛选题材" value={filter} onChange={e=>setFilter(e.target.value)}/>
        <select aria-label="跟踪题材" value={selected?.code??""} onChange={e=>{setTheme(e.target.value);setFilter("");}}>
          <option value="">{!view.themes.length?"暂无成分数据":!themes.length?"没有匹配题材":"选择题材或行业"}</option>
          {themes.map(t=><option key={t.code} value={t.code}>{t.name} · {t.members} 只</option>)}
        </select>
        <p>按{view.universe_date??"可用的"}成分表统计题材内封板家数，和固定名单分别计算。</p>
        <label className="pw-limit">题材内封板至少<input type="number" min={1} max={selected?.members} required value={sealed} onChange={e=>setSealed(e.target.value)}/>家</label>
        <label className="pw-limit">名单中高于昨收至少<input type="number" min={1} max={stocks.length||1} required value={up} onChange={e=>setUp(e.target.value)}/>只</label>
        {draft.origin&&<p>{draft.origin} · 可在保存前调整名单。</p>}
      </div>
      <div className="pw-stack"><WatchListPicker theme={selected?.code??""} chosen={stocks} limit={view.max_codes} change={setStocks}/></div>
    </fieldset>
    <div className="pw-foot">
      <div><strong>{problem||"当 "+selected?.name+" 封板达到 "+sealed+" 家，且名单中至少 "+up+" / "+stocks.length+" 只高于昨收时提醒"}</strong>
        <p>{replace?"保存后旧版停止跟踪，历史采集仍按旧版显示。": "保存后每个交易日持续核对，直至你停止。"} 只记录保存之后的变化。</p>
        {error&&<p role="alert" className="text-warn">{error}</p>}</div>
      <button type="submit" className="pw-button pw-primary" disabled={!!problem||busy}>{busy?"保存中…":replace?"保存并启用新版":"开启专属盯盘"}</button>
    </div>
  </form>;
}
