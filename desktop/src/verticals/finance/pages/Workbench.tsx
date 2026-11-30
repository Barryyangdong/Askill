import { JourneyLink as Link } from "../components/JourneyLink";
import { PageHeader } from "../components/ui/PageHeader";
import { intelEntry } from "../lib/chartRequest";
import { workbenchRestore } from "../lib/workbenchIntel";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { backend } from "../lib/backend";
import { SymbolSearch } from "../components/SymbolSearch";
import { KlineCard } from "../components/KlineCard";
import { ThesisPanel } from "../components/ui/ThesisPanel";
import { announcementsOnDay } from "../shortline/ThemeNews";
import { addWatch as addWatchSymbol } from "../lib/watchlist";
import { readWorkspaceContext } from "../lib/workspaceContext";
import { workspaceReturn } from "../lib/workspaceJourney";
import { useLocalPreference } from "../hooks/useLocalPreference";
import { normalizeMarketSymbol } from "../lib/marketSymbol";
import { useLiveQuotes } from "../hooks/useLiveQuotes";

type PanelId="list"|"chart"|"compare"|"events"|"plan";
interface Panel {id:PanelId;span:number;locked?:string;hidden?:boolean;group?:number;height?:number}
interface Layout {symbol:string;panels:Panel[];groups?:Record<string,string>}
const names:Record<PanelId,string>={list:"我的观察",chart:"行情图表",compare:"多周期对照",events:"公告与事件",plan:"观察与验证"};
const NO_QUOTES: string[] = [];
const defaults = (): Layout => ({symbol: "", panels: [
  {id:"chart",span:8}, {id:"events",span:4}, {id:"plan",span:8}, {id:"list",span:4}, {id:"compare",span:6,hidden:true},
]});
function parse(value:unknown):Layout {
  const raw=value as Partial<Layout>|null;
  if(!raw||!Array.isArray(raw.panels))return defaults();
  const seen=new Set<string>();
  const symbol = normalizeMarketSymbol(raw.symbol) ?? "";
  const groups = Object.fromEntries([1,2,3].flatMap(n => {
    const saved = normalizeMarketSymbol(raw.groups?.[String(n)]);
    return saved ? [[String(n), saved]] : [];
  }));
  const panels = raw.panels.filter(p=>p && Object.hasOwn(names,p.id) && !seen.has(p.id) && !!seen.add(p.id)).map(p=>({
    id:p.id, span:[3,4,6,8,9,12].includes(p.span)?p.span:6, hidden:p.hidden===true,
    group:[1,2,3].includes(p.group??1)?p.group:1, locked:normalizeMarketSymbol(p.locked)??undefined,
    height:Number.isFinite(p.height) ? Math.max(240, Math.min(1200, p.height!)) : undefined,
  }));
  return {symbol, groups, panels};
}
function Events({symbol,group,firstSymbol,groupSymbol,asOf,historical}:{symbol:string;group:number;firstSymbol:string;groupSymbol:string;asOf?:string;historical?:boolean}) {
  type EventRow = {date:string;title:string;url:string};
  const [result, setResult] = useState<EventRow[] | "error" | null>(null);
  const [retry, setRetry] = useState(0);
  const supported = /^\d{6}$/.test(symbol);
  useEffect(() => {
    if (!supported || !asOf) return;
    let active = true;
    setResult(null);
    const request = announcementsOnDay(asOf,symbol,retry>0).then(rows => rows.map(r => ({...r,url:r.link})));
    void request.then(rows => { if(active) setResult(rows); }).catch(() => { if(active) setResult("error"); });
    return () => { active = false; };
  },[asOf,symbol,supported,retry]);
  return <div className="space-y-2 p-3 text-xs">
    {!supported ? <p>该市场暂无逐股公告来源。</p> : <>
      {!historical && <Link className="block text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={intelEntry(symbol,group,firstSymbol,groupSymbol)}>查看该股公告与新闻 →</Link>}
      {asOf && <p className="text-muted-foreground">{asOf} 披露 · 巨潮资讯按日查询，未保留当时快照</p>}
      {!asOf ? <p role="status">图表交易日尚未取得，可选择回看日查询当日公告。</p>
        : result === null ? <p role="status">正在读取公告…</p> : result === "error" ? <p role="alert" className="text-warn">公告暂未取得。 <button type="button" onClick={() => setRetry(n => n+1)}>立即重试</button></p>
        : result.length === 0 ? <p>来源未返回该日公告。</p>
        : result.slice(0,20).map((r,i) => <a key={`${r.url}:${i}`} href={/^https:\/\//.test(r.url)?r.url:undefined} target="_blank" rel="noopener noreferrer" className="block border-b border-line pb-2 hover:text-1"><time className="mb-1 block text-muted-foreground">{r.date}</time>{r.title}</a>)}
    </>}
  </div>;
}
export function WatchStatus({watchState, symbols, quotes, onRetry}: {watchState:"loading"|"ready"|"error"; symbols:string[]; quotes:ReturnType<typeof useLiveQuotes>; onRetry:()=>void}) {
  return <>{watchState==="loading"&&<p role="status" className="text-xs">正在读取自选…</p>}{watchState==="error"&&<p role="alert" className="text-xs text-warn">自选读取失败。 <button onClick={onRetry}>重试</button></p>}{watchState==="ready"&&!symbols.length&&<Link className="text-caption text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to="/my-stocks">添加自选后显示在这里 →</Link>}{watchState==="ready"&&symbols.length>0&&<div className="mb-2 text-caption text-3"><p>{quotes.loading ? "正在读取报价…" : quotes.error ? `报价更新失败：${quotes.error}` : quotes.settled !== symbols.join(",") ? "等待报价…" : "报价快照"}</p><p>{quotes.updatedAt != null ? `最早取数时间：${new Date(quotes.updatedAt).toLocaleString()}` : "取数时间未知"}{!quotes.polling && " · 自动轮询已暂停"}</p><button type="button" disabled={quotes.loading} onClick={quotes.refresh} className="text-primary disabled:opacity-50">刷新报价</button></div>}</>;
}
export function Workbench() {
  const {value:savedLayout,save,ready,error} = useLocalPreference("workbench",defaults,parse);
  const [params,setParams] = useSearchParams();
  const {symbol:requestedSymbol, group:activeGroup, firstSymbol} = workbenchRestore(params);
  const [sessionGroups,setSessionGroups] = useState<Record<string,string>>({});
  const [input,setInput] = useState("");
  const [symbols,setSymbols] = useState<string[]>([]);
  const [watchState,setWatchState] = useState<"loading" | "ready" | "error">("loading");
  const [watchRetry,setWatchRetry] = useState(0);
  const [watchBusy,setWatchBusy] = useState(false);
  const [watchMessage,setWatchMessage] = useState("");
  const [expanded,setExpanded] = useState<PanelId|null>(null);
  const [editing,setEditing] = useState(false);
  const [initialRequest,setInitialRequest] = useState(requestedSymbol);
  const [chartDays,setChartDays] = useState<Record<string,string | undefined>>({});
  const onChartDay = useCallback((symbol:string,day:string | undefined) => {
    setChartDays(previous => previous[symbol] === day ? previous : {...previous,[symbol]:day});
  },[]);
  const drag = useRef<PanelId|null>(null);
  const asOf = readWorkspaceContext(JSON.stringify({date:params.get("date")}))?.date;
  const origin = workspaceReturn(params.get("returnTo"));
  const observationState = origin?.split("?")[0] === "/shortline/themes" ? {themeOrigin:origin} : undefined;
  const invalidDate = params.has("date") && !asOf;
  useEffect(() => {
    let active = true;
    setWatchState("loading");
    void backend.ledger().then(l => {
      if (!active) return;
      if (l.issues?.watch?.length) throw new Error("自选记录读取不完整");
      const codes = (l.records.watch ?? []).map(r => normalizeMarketSymbol(r.symbol)).filter((s): s is string => !!s);
      setSymbols([...new Set(codes)]);
      setWatchState("ready");
    }).catch(() => { if(active) setWatchState("error"); });
    return () => { active = false; };
  },[watchRetry]);

  const fallbackSymbol = savedLayout.symbol || (ready && watchState === "ready" ? symbols[0] : "") || "";
  const groups: Record<string,string> = {...savedLayout.groups, ...sessionGroups, ...(firstSymbol ? {"1":firstSymbol} : {}),
    ...(requestedSymbol ? {[String(activeGroup)]:requestedSymbol} : {})};
  const selectedSymbol = groups[String(activeGroup)] || fallbackSymbol;
  const primary = groups["1"] || fallbackSymbol;
  const layout = {...savedLayout, groups, symbol:primary};
  const visiblePanels = layout.panels.filter(p => !p.hidden && (!expanded || expanded === p.id));
  const panelSymbol = (panel:Panel) => panel.locked || groups[String(panel.group??1)] || primary || selectedSymbol;
  // Open the requested stock even when a saved layout hides or pins its chart.
  const showRequest = !!requestedSymbol && initialRequest === requestedSymbol && !expanded;
  const extraChart = showRequest && !visiblePanels.some(p => p.id === "chart" && panelSymbol(p) === requestedSymbol);
  const extraEvents = showRequest && asOf && !visiblePanels.some(p => p.id === "events" && panelSymbol(p) === requestedSymbol);
  const listVisible = layout.panels.some(panel => panel.id === "list" && !panel.hidden);
  const liveList = listVisible && !asOf && !invalidDate && !!selectedSymbol;
  const quotes = useLiveQuotes(liveList ? symbols : NO_QUOTES,liveList);
  useEffect(() => {
    if (!requestedSymbol && selectedSymbol) {
      setParams(previous => {
        const next = new URLSearchParams(previous);
        next.set("symbol",selectedSymbol);
        return next;
      },{replace:true});
    }
  },[requestedSymbol,selectedSymbol,setParams]);
  const select = (value:string,group=activeGroup) => {
    const code = normalizeMarketSymbol(value);
    if (!code) return;
    setWatchMessage("");
    setSessionGroups({...groups,[String(group)]:code});
    setParams(previous => {
      const next = new URLSearchParams(previous);
      next.set("symbol",code);
      if(group===1) { next.delete("group"); next.delete("firstSymbol"); }
      else { next.set("group",String(group)); if (primary) next.set("firstSymbol",primary); }
      return next;
    },{replace:true});
  };
  const addWatch = async () => {
    if (!selectedSymbol || watchState !== "ready" || watchBusy) return;
    setWatchBusy(true);
    try {
      await addWatchSymbol(selectedSymbol);
      setWatchMessage(`${selectedSymbol} 已加入自选`);
      setWatchRetry(n => n+1);
    } catch { setWatchMessage(`${selectedSymbol} 加入自选失败，请重试。`); }
    finally { setWatchBusy(false); }
  };
  function change(id:PanelId,patch:Partial<Panel>) {
    void save({...layout,panels:layout.panels.map(p => p.id===id ? {...p,...patch} : p)});
  }
  function move(id: PanelId, target: number) {
    const panels = [...layout.panels];
    const index = panels.findIndex(p => p.id === id);
    if (target < 0 || target >= panels.length || index < 0 || index === target) return;
    panels.splice(target,0,panels.splice(index,1)[0]!);
    void save({...layout,panels});
  }
  const retryWatch = () => setWatchRetry(n => n+1);
  const currentDate = new Date().toLocaleDateString("en-CA",{timeZone:"Asia/Shanghai"});
  const setDate = (value:string) => setParams(previous => {
    const next = new URLSearchParams(previous);
    if (value) next.set("date",value); else next.delete("date");
    return next;
  });
  return <div>
    <PageHeader title="个股行情" subtitle={selectedSymbol ? `当前股票 ${selectedSymbol}` : "按名称、代码或拼音选择股票"} actions={<>
      <SymbolSearch value={input} onChange={setInput} onPick={m=>select(m.symbol)} onEnter={()=>select(input)} placeholder="切换股票 / 代码 / 拼音" ariaLabel="选择工作台股票" />
      <label className="text-caption text-3">{asOf ? "回看日" : "查看日期"} <input type="date" aria-label="个股回看日" max={currentDate} value={asOf ?? ""} onChange={e=>setDate(e.target.value)} className="h-7 rounded border border-line-strong bg-selected px-2 num" /></label>
      {(asOf || invalidDate) && <button type="button" onClick={()=>setDate("")} className="text-caption text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">回到最新</button>}
      {selectedSymbol && <>
        <button type="button" disabled={watchState !== "ready" || watchBusy || symbols.includes(selectedSymbol)} onClick={()=>void addWatch()} className="h-7 rounded border border-line-strong px-2 text-caption text-1 hover:bg-layer disabled:opacity-50">{symbols.includes(selectedSymbol) ? "已加入自选" : watchBusy ? "保存中…" : "加入自选"}</button>
        <Link className="text-caption text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" state={observationState} to={`/observations?symbol=${selectedSymbol}`}>建立观察计划</Link>
      </>}
    </>} />
    {watchMessage && <p role="status" className="mb-2 text-xs">{watchMessage}</p>}
    {watchState === "error" && <p role="alert" className="mb-2 text-xs text-warn">自选未完整读到。 <button type="button" onClick={retryWatch}>重试自选</button></p>}
    {error && <p role="alert" className="mb-2 text-xs text-warn">{error}</p>}
    <details className="mb-3 text-xs" onToggle={e=>{setEditing(e.currentTarget.open);if(e.currentTarget.open)setInitialRequest(null);}}>
      <summary className="w-fit cursor-pointer py-2 text-muted-foreground">编辑布局</summary>
      <fieldset disabled={!ready} className="my-2 space-y-3 rounded bg-layer/50 p-3">
        <div className="flex flex-wrap items-center gap-3">
          <label>当前联动组 <select aria-label="当前联动组" className="h-7 rounded border border-line-strong bg-selected px-1" value={activeGroup} onChange={e=>{const g=Number(e.target.value);select(groups[String(g)] || primary || selectedSymbol,g);}}>{[1,2,3].map(n=><option key={n} value={n}>组 {n}</option>)}</select></label>
          <button type="button" onClick={()=>void save({...layout,panels:[{id:"list",span:3},{id:"chart",span:9},{id:"events",span:6},{id:"plan",span:6},{id:"compare",span:6,hidden:true}]})}>盘中观察布局</button>
          <button type="button" onClick={()=>void save({...layout,panels:[{id:"chart",span:6},{id:"compare",span:6},{id:"list",span:3},{id:"events",span:3},{id:"plan",span:6}]})}>研究对照布局</button>
          <button type="button" className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" onClick={()=>{setExpanded(null);void save({...layout,panels:defaults().panels});}}>恢复默认布局</button>
        </div>
        {layout.panels.map((p,i) => {
          const group=p.group??1;
          const code=groups[String(group)]||primary;
          return <div key={p.id} className="flex flex-wrap items-center gap-3 border-t border-line pt-2">
            <label><input type="checkbox" checked={!p.hidden} onChange={()=>{setExpanded(null);change(p.id,{hidden:!p.hidden});}} /> {names[p.id]}</label>
            <select aria-label={`${names[p.id]}联动组`} className="h-7 rounded border border-line-strong bg-selected px-1" value={group} onChange={e=>change(p.id,{group:Number(e.target.value)})}>{[1,2,3].map(n=><option key={n} value={n}>组 {n}</option>)}</select>
            <select aria-label={`${names[p.id]}宽度`} className="h-7 rounded border border-line-strong bg-selected px-1" value={p.span} onChange={e=>change(p.id,{span:Number(e.target.value)})}>{[3,4,6,8,9,12].map(n=><option key={n} value={n}>{n}/12 宽</option>)}</select>
            <select aria-label={`${names[p.id]}高度`} className="h-7 rounded border border-line-strong bg-selected px-1" value={p.height??0} onChange={e=>change(p.id,{height:Number(e.target.value)||undefined})}>{[...new Set([0,300,460,640,900,p.height??0])].sort((a,b)=>a-b).map(n=><option key={n} value={n}>{n ? `最高 ${n}px` : "自动高度"}</option>)}</select>
            {p.id !== "list" && <button type="button" disabled={!code&&!p.locked} aria-pressed={!!p.locked} onClick={()=>change(p.id,{locked:p.locked ? undefined : code})}>{p.locked ? `解锁 ${p.locked}` : "锁定当前股票"}</button>}
            <button type="button" aria-label={`上移${names[p.id]}`} disabled={!i} onClick={()=>move(p.id,i-1)}>上移</button>
            <button type="button" aria-label={`下移${names[p.id]}`} disabled={i===layout.panels.length-1} onClick={()=>move(p.id,i+1)}>下移</button>
          </div>;
        })}
      </fieldset>
    </details>
    {invalidDate || (asOf && asOf > currentDate) ? <p role="alert">回看日无效或晚于今天，请重新选择日期。</p>
      : !selectedSymbol ? <p role="status" className="py-8 text-center text-body text-3">{watchState === "loading" ? "正在读取自选，也可直接搜索股票。" : "请搜索股票以打开走势图、公告和观察条件。"}</p>
      : <div className="askill-panels grid grid-cols-12 items-start gap-3">
        {extraChart && <section data-panel="chart" aria-label="所选股票走势" className="askill-panel col-span-12 min-w-0"><KlineCard key={asOf??"latest"} symbol={requestedSymbol!} asOf={asOf} title="所选股票" onChartDay={asOf ? undefined : onChartDay} compact/></section>}
        {extraEvents && <section data-panel="events" aria-label="所选股票同日公告" className="askill-panel panel col-span-12 min-w-0"><h2 className="px-3 pt-2 text-body font-semibold text-1">{requestedSymbol} 同日公告</h2><Events key={`${requestedSymbol}:${asOf}`} symbol={requestedSymbol!} asOf={asOf} historical group={activeGroup} firstSymbol={primary} groupSymbol={selectedSymbol}/></section>}
        {visiblePanels.map(panel=>{
        const group = panel.group??1;
        const symbol = panelSymbol(panel);
        const chart = panel.id==="chart" || panel.id==="compare";
        return <section key={panel.id} data-panel={panel.id} aria-label={names[panel.id]} className="askill-panel panel min-w-0" style={{gridColumn:`span ${expanded?12:panel.span}`}}
          onDragOver={e=>{if(editing&&drag.current)e.preventDefault();}} onDrop={e=>{if(!editing||!drag.current)return;e.preventDefault();move(drag.current,layout.panels.indexOf(panel));drag.current=null;}}>
          <header draggable={ready&&editing} onDragStart={()=>{drag.current=panel.id;}} onDragEnd={()=>{drag.current=null;}} className="flex h-8 flex-wrap items-center gap-2 border-b border-line px-3 text-caption">
            <h2 className="mr-auto text-body font-semibold text-1">{names[panel.id]} {panel.id!=="list"&&<span className="font-mono font-normal text-3">{symbol}</span>}</h2>
            <button type="button" aria-label={`${expanded ? "还原" : "放大"}${names[panel.id]}`} onClick={()=>setExpanded(expanded?null:panel.id)}>{expanded?"还原":"放大"}</button>
          </header>
          <div className="overflow-auto" style={{maxHeight:expanded ? "75vh" : panel.height}}>
            {panel.id==="list" ? <div className="p-2">
              {asOf ? <p className="text-caption text-3">当前自选名单 · 历史回看仅显示代码</p> : <WatchStatus watchState={watchState} symbols={symbols} quotes={quotes} onRetry={retryWatch}/>}
              {symbols.map(code=><button type="button" key={code} onClick={()=>select(code,group)} className="flex w-full justify-between gap-2 border-b border-line p-2 text-left text-xs"><span>{!asOf && quotes.quotes[code]?.name} {code}</span>{!asOf && <span>{quotes.quotes[code]?.price??"暂无报价"}</span>}</button>)}
            </div> : chart ? asOf && panel.id==="compare" ? <p className="p-3 text-caption text-3">历史回看仅提供不复权日线。</p>
              : <KlineCard key={asOf??"latest"} symbol={symbol} asOf={asOf} onChartDay={panel.id==="chart" && !asOf ? onChartDay : undefined} initialPeriod={panel.id==="compare"?"week":"day"} compact={!expanded} syncGroup={`workbench-${group}`} intelGroup={group} intelFirstSymbol={primary} intelGroupSymbol={groups[String(group)]||primary}/>
            : panel.id==="events" ? <Events key={`${symbol}:${asOf??chartDays[symbol]??""}`} symbol={symbol} group={group} firstSymbol={primary} groupSymbol={groups[String(group)]||primary} asOf={asOf??chartDays[symbol]} historical={!!asOf}/>
            : <div className="p-3"><Link className="mb-2 block text-caption text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" state={observationState} to={`/observations?symbol=${symbol}`}>建立条件 / 查看核验 →</Link>
              {asOf ? <p className="text-caption text-3">观察记录保存在当前台账，未留存该日状态。</p>
                : watchState === "ready" ? <ThesisPanel key={symbol} symbol={symbol}/>
                : <p role="status" className="text-caption text-3">{watchState === "error" ? "请重试个人台账后再编辑观察条件。" : "正在读取个人台账…"}</p>}
            </div>}
          </div>
        </section>;
      })}</div>}
  </div>;
}
