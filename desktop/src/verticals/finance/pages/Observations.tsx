import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ApiError, backend, type LedgerRecord } from "../lib/backend";
import { PageHeader } from "../components/ui/PageHeader";
import { MonitorStatus } from "../components/MonitorStatus";
import { normalizeMarketSymbol } from "../lib/marketSymbol";
import { usePrivacyMode } from "../hooks/usePrivacyMode";
import { maskPrivateText } from "../lib/privacy";
import {createPatternSourceLoader, patternPlan} from "../lib/patternPlan";
import {recordSource, recordSourceHref} from "../lib/recordSource";
import {workspaceReturn} from "../lib/workspaceJourney";
import {JourneyLink} from "../components/JourneyLink";
import {beijingDay} from "../lib/homeTasks";
import {storageGet, storageSet} from "../lib/storage";
import {Plus, RefreshCw} from "lucide-react";
import "../components/myStocks.css";

const labels:Record<string,string>={pending:"观察中",met:"条件命中",broken:"已失效",dropped:"已停止"};
type StatusScope="pending"|"met"|"broken"|"dropped"|"all";
const STATUS_SCOPES:{key:StatusScope;label:string}[]=[{key:"pending",label:"观察中"},{key:"met",label:"条件命中"},{key:"broken",label:"已失效"},{key:"dropped",label:"已停止"},{key:"all",label:"全部"}];
const SCOPE_KEY="vr-observations-scope";
const statusOf=(r:LedgerRecord)=>String(r.status??"pending")||"pending";
/** 观察中的按复核日排（逾期在前、没写日期的最后），其余按更新时间倒序 */
export function sortPlans(rows:readonly LedgerRecord[]):LedgerRecord[]{
  const due=(r:LedgerRecord)=>/^\d{4}-\d{2}-\d{2}$/.test(String(r.due??""))?String(r.due):"9999-99-99";
  return [...rows].sort((a,b)=>{
    const ap=statusOf(a)==="pending",bp=statusOf(b)==="pending";
    if(ap!==bp)return ap?-1:1;
    if(ap)return due(a).localeCompare(due(b));
    return String(b.updated_at??"").localeCompare(String(a.updated_at??""));
  });
}

/** 一条观察计划都没有时的起步页 */
export function ObservationStart({onCreate}:{onCreate:()=>void}){
  return <section className="ms-start" aria-label="开始写观察计划">
    <h2>写下要等的条件，到日子回来复核</h2>
    <p>观察计划是写给以后的自己：看到什么才算成立、哪天回来看。只记录，不给买卖建议。</p>
    <div className="ms-steps">
      <div className="ms-step"><span>1</span><b>写观察条件</b><p>股票、观察什么、复核日期；可以关联已有的论点。</p>
        <button type="button" className="ms-btn" data-primary="" onClick={onCreate}><Plus/>新建观察计划</button></div>
      <div className="ms-step"><span>2</span><b>需要时开自动核验</b><p>A 股可设现价、涨跌幅或成交额条件，连续竞价期间自动核验，缺数据写「无法判断」。</p></div>
      <div className="ms-step"><span>3</span><b>到期复核</b><p>复核日会出现在事件日历和提醒里；执行偏差在交易日志的计划复核里看。</p></div>
    </div>
  </section>;
}
function StatementEditor({ record, disabled, onSaved, onConflict }: {
  record: LedgerRecord; disabled: boolean; onSaved: (saved: LedgerRecord) => void; onConflict: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<{ text: string; base: LedgerRecord } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  if (!draft) return <button type="button" disabled={disabled} className="mr-3 text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" onClick={() => {
    setDraft({ text: String(record.statement ?? ""), base: record }); setError("");
  }}>编辑正文</button>;
  const stale = record.updated_at !== draft.base.updated_at;
  const submit = async () => {
    if (!draft.text.trim() || disabled || saving || stale) return;
    setSaving(true); setError("");
    try {
      onSaved(await backend.ledgerSave("criterion", { ...draft.base, statement: draft.text.trim() }));
      setDraft(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "正文未保存");
      if (e instanceof ApiError && e.code === "version_conflict") await onConflict();
    } finally { setSaving(false); }
  };
  return <div className="mt-2 grid gap-2">
    <label className="grid gap-1 text-caption text-3">编辑观察正文<textarea className="block w-full rounded border border-line-strong bg-3 p-2 text-body text-1 outline-none focus:border-accent" maxLength={1000} value={draft.text}
      onChange={e => setDraft({ ...draft, text: e.target.value })}/></label>
    {stale && <p role="status">服务端记录已更新。请对照上方最新正文，再继续修改。
      <button type="button" className="ml-2 text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" onClick={() => { setDraft({ ...draft, base: record }); setError(""); }}>已核对最新记录</button></p>}
    {error && <p role="alert">{error}</p>}
    <div className="flex gap-2"><button type="button" className="ms-btn" data-primary="" disabled={disabled || saving || stale || !draft.text.trim()} onClick={() => void submit()}>保存正文</button>
      <button type="button" className="ms-btn" disabled={saving} onClick={() => setDraft(null)}>取消编辑</button></div>
  </div>;
}

export function Observations(){
  const [params]=useSearchParams();
  return <ObservationPlan key={['id','symbol','run','pattern','thesis'].map(key=>params.get(key)??'').join(':')} />;
}
function ObservationPlan(){
  const [params]=useSearchParams();const [symbol,setSymbol]=useState(params.get("symbol")??"");const [statement,setStatement]=useState("");
  const [metric,setMetric]=useState("price");const [operator,setOperator]=useState("gte");const [threshold,setThreshold]=useState("");const [due,setDue]=useState("");const [automatic,setAutomatic]=useState(false);const [thesisId,setThesisId]=useState(params.get("thesis")??"");
  const [records,setRecords]=useState<LedgerRecord[]>([]);const [theses,setTheses]=useState<LedgerRecord[]>([]);const [checks,setChecks]=useState<Record<string,{status:string;reason?:string;checked_at:string}>>({});
  const [error,setError]=useState("");const [busy,setBusy]=useState(false);const {on:hide}=usePrivacyMode();
  const [source,setSource]=useState<NonNullable<ReturnType<typeof patternPlan>>['source']|null>(null);
  const [recordsReady,setRecordsReady]=useState(false);const [loadError,setLoadError]=useState("");const [sourceLoading,setSourceLoading]=useState(false);const [saved,setSaved]=useState("");const [savedId,setSavedId]=useState("");const [loading,setLoading]=useState(true);
  const [sourceSupported,setSourceSupported]=useState(false);
  // 带着股票 / 候选 / 论点来的是来新建的：表单直接打开；否则先看列表，点「新建观察计划」再打开
  const [formOpen,setFormOpen]=useState(()=>['symbol','run','thesis','pattern'].some(k=>!!params.get(k)));
  const [scope,setScopeState]=useState<StatusScope>(()=>{const v=storageGet(SCOPE_KEY);return STATUS_SCOPES.some(s=>s.key===v)?v as StatusScope:"pending";});
  const setScope=(v:StatusScope)=>{setScopeState(v);storageSet(SCOPE_KEY,v);};
  const today=beijingDay();
  const returnTo=workspaceReturn(params.get("returnTo"));
  const [sourceError,setSourceError]=useState("");const statementEdited=useRef(false);
  const runId=params.get('run')??'';const requestedSymbol=params.get('symbol')??'';const pattern=params.get('pattern')??'';
  const sourceLoader=useRef<ReturnType<typeof createPatternSourceLoader>|null>(null);
  useEffect(()=>{
    if(!runId)return;
    const loader=createPatternSourceLoader(()=>backend.patternLab(),state=>{
      setSourceLoading(state.status==='loading');
      if(state.status==='loading'){setSourceError('');return;}
      if(state.status==='ready'){setSource(state.draft.source);if(!statementEdited.current)setStatement(state.draft.statement);setSourceError('');return;}
      setSource(null);setSourceError(state.status==='missing'?'原始候选记录不存在或不匹配，请回到模式重新选择。':'候选来源读取失败，请重试。');
    });
    sourceLoader.current=loader;void loader.load(runId,requestedSymbol,pattern);
    return()=>{loader.dispose();sourceLoader.current=null;};
  },[runId,requestedSymbol,pattern]);
  const requestedId=params.get("id");
  const savedQuery = new URLSearchParams({ id: savedId });
  if (returnTo) savedQuery.set("returnTo", returnTo);
  const symbolInput = useRef<HTMLInputElement>(null);
  const statementInput = useRef<HTMLTextAreaElement>(null);
  const thesisInput = useRef<HTMLSelectElement>(null);
  const thresholdInput = useRef<HTMLInputElement>(null);
  const writing = useRef(false);
  const readSeq = useRef(0);
  const replaceRow = (record: LedgerRecord) => {
    ++readSeq.current;
    setLoading(false);
    setRecords(previous => previous.map(item => item.id === record.id ? record : item));
  };
  useEffect(() => {
    if (recordsReady && requestedId) {
      const element = document.getElementById(`observation-${requestedId}`);
      element?.scrollIntoView({ block: "center" });
      element?.focus();
    }
  }, [recordsReady, requestedId]);
  // 地址指定了范围（某只股票 / 某个模式 / 某一条）时按它，状态筛选只管没指定时的全部列表
  const inRange = (r: LedgerRecord) => (!pattern || (r.pattern_source as {pattern?: string} | undefined)?.pattern === pattern)
    && (!requestedSymbol || r.symbol === normalizeMarketSymbol(requestedSymbol));
  const ranged = records.filter(r => !requestedId && inRange(r));
  const counts = Object.fromEntries(STATUS_SCOPES.map(s => [s.key, s.key === "all" ? ranged.length : ranged.filter(r => statusOf(r) === s.key).length])) as Record<StatusScope, number>;
  const visible = sortPlans(records.filter(r => {
    if (r.id === savedId) return true;
    if (requestedId) return r.id === requestedId;
    return inRange(r) && (scope === "all" || statusOf(r) === scope);
  }));
  const load = async () => {
    const seq = ++readSeq.current;
    setLoading(true);
    try {
      const [ledger, checks] = await Promise.all([backend.ledger(), backend.observationChecks()]);
      if (seq !== readSeq.current) return;
      setRecords(ledger.records.criterion ?? []);
      setTheses(ledger.records.thesis ?? []);
      setChecks(checks);
      setSourceSupported(!!ledger.kinds.criterion?.properties?.workspace_source);
      setRecordsReady(true);
      setLoadError("");
    } catch {
      if (seq === readSeq.current) setLoadError("观察记录读取失败，请重试。已有记录可能不是最新。");
    } finally {
      if (seq === readSeq.current) setLoading(false);
    }
  };
  useEffect(() => { void load(); return () => { ++readSeq.current; }; }, []);
  const control="rounded border border-border bg-background px-3 py-2 text-xs";
  const empty = recordsReady && !loadError && records.length === 0 && !requestedId;
  return <div><PageHeader title="观察计划" description="写下要等的条件和复核日期，到日子回来核对。只记录，不给买卖建议。"
      actions={<>
        <button type="button" className="ms-btn" data-primary="" aria-expanded={formOpen} aria-controls="observation-form" onClick={()=>setFormOpen(v=>!v)}><Plus/>{formOpen?"收起新建":"新建观察计划"}</button>
        <button type="button" className="ms-btn" disabled={loading||busy} onClick={()=>void load()}><RefreshCw/>刷新核验结果</button>
      </>}/><MonitorStatus/>
    {returnTo&&<p className="mb-3 text-xs"><Link className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={returnTo}>← 返回来源</Link>{!sourceSupported&&recordsReady&&<span className="ml-2 text-muted-foreground">当前服务不支持保存来源。</span>}</p>}
    {pattern&&<p className="mb-3 text-xs"><Link className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={`/modes?pattern=${encodeURIComponent(pattern)}`}>← 返回当前模式选候选</Link><Link className="ml-4 text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to="/observations">查看全部计划</Link></p>}
    {requestedId&&recordsReady&&!loadError&&!visible.length&&<p role="status">原计划已删除或无法定位；未选择同股其他计划。</p>}
    {sourceLoading&&<p role="status">正在读取原始候选…</p>}
    {sourceError&&<p role="alert" className="mb-3 text-sm text-warning">{sourceError} <button type="button" className="underline" onClick={()=>void sourceLoader.current?.load(runId,requestedSymbol,pattern)}>重新读取候选来源</button></p>}
    {source&&<div className="mb-3 rounded border border-border p-3 text-xs">来自 {source.name} · v{source.version} · 样本日 {source.sample_date}<p className="mt-2 text-muted-foreground">{source.reason}</p><p className="mt-2">计划默认人工复核；需要自动提醒时，请另设行情条件。</p></div>}
    {(!pattern||runId)&&<form id="observation-form" hidden={!formOpen} className="panel mb-4 grid gap-3 p-4 sm:grid-cols-2" onSubmit={async e=>{
      e.preventDefault();
      if(writing.current||busy||hide||loading||!recordsReady||!!loadError||sourceLoading||(runId&&!source))return;
      setSaved("");setSavedId("");setError("");
      const code=normalizeMarketSymbol(symbol);
      if(!code){setError("股票代码无效，请核对后再保存。");symbolInput.current?.focus();return;}
      if(!statement.trim()){setError("请填写观察内容。");statementInput.current?.focus();return;}
      if(automatic&&(!/^\d{6}$/.test(code)||!threshold.trim()||!Number.isFinite(Number(threshold)))){setError("自动核验需要 A 股代码与有效数值。");(!/^\d{6}$/.test(code)?symbolInput:thresholdInput).current?.focus();return;}
      if(thesisId&&!theses.some(t=>t.id===thesisId&&t.symbol===code)){setError("关联论点与股票不匹配，请重新选择。");thesisInput.current?.focus();return;}
      if(source&&records.some(r=>r.symbol===code&&r.status==='pending'&&(r.pattern_source as {run_id?:string}|undefined)?.run_id===source.run_id)){setError('这只股票在本次样本中已有观察计划，可在下方继续查看。');return;}
      writing.current=true;setBusy(true);setError("");try{const origin=recordSource(returnTo);const record=await backend.ledgerSave("criterion",{symbol:code,thesis_id:thesisId,type:"decision_point",statement:statement.trim(),due,status:"pending",...(sourceSupported&&origin?{workspace_source:origin}:{}),...(source?{pattern_source:source}:{}),...(automatic?{rule:{metric,operator,value:Number(threshold)}}:{})});setRecords(previous=>[record,...previous.filter(r=>r.id!==record.id)]);setSavedId(record.id);setStatement("");setSaved(returnTo&&(!sourceSupported||!origin)?'观察计划已保存；来源未保存':'观察计划已保存');}catch(e){setError(e instanceof Error?e.message:"保存失败");}finally{writing.current=false;setBusy(false);}
    }}>
      <label className="grid gap-1 text-xs">股票代码<input ref={symbolInput} required readOnly={!!runId} className={control} value={symbol} onChange={e=>{setSymbol(e.target.value);setThesisId("");}}/></label>
      <label className="grid gap-1 text-xs">关联观察论点<select ref={thesisInput} className={control} value={thesisId} onChange={e=>setThesisId(e.target.value)}><option value="">独立观察条件</option>{theses.filter(t=>t.symbol===normalizeMarketSymbol(symbol)).map(t=><option key={t.id} value={t.id}>{hide?maskPrivateText(String(t.title)):String(t.title)}</option>)}</select></label>
      <label className="grid gap-1 text-xs sm:col-span-2">观察什么<textarea ref={statementInput} required maxLength={1000} className={control} value={hide?"••••":statement} readOnly={hide} onChange={e=>{statementEdited.current=true;setStatement(e.target.value);}}/></label>
      <label className="grid gap-1 text-xs">复核日期<input type="date" className={control} value={due} onChange={e=>setDue(e.target.value)}/></label>
      <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={automatic} onChange={e=>setAutomatic(e.target.checked)}/>自动核验行情条件</label>
      {automatic&&<div className="flex flex-wrap gap-2 sm:col-span-2"><select aria-label="条件指标" className={control} value={metric} onChange={e=>setMetric(e.target.value)}><option value="price">现价（元）</option><option value="pct">涨跌幅（%）</option><option value="amount_yuan">成交额（元）</option></select><select aria-label="比较条件" className={control} value={operator} onChange={e=>setOperator(e.target.value)}><option value="gte">大于或等于</option><option value="lte">小于或等于</option></select><input ref={thresholdInput} aria-label="条件阈值" type={hide?"password":"text"} inputMode="decimal" required className={control} value={threshold} onChange={e=>setThreshold(e.target.value)}/><span className="self-center text-xs text-muted-foreground">连续竞价期间核验；缺数据保持无法判断</span></div>}
      <div className="sm:col-span-2"><button disabled={busy||hide||loading||!recordsReady||!!loadError||sourceLoading||!!(runId&&!source)} className="inline-flex h-8 items-center rounded bg-accent px-3 text-body font-medium text-white hover:bg-accent/90 disabled:opacity-40">{busy?"保存中…":"确认建立观察条件"}</button>{hide&&<span className="ml-3 text-caption text-3">隐私模式下不能新建，关掉隐私模式（按 .）再写。</span>}</div>
    </form>}
    {saved&&<p role="status" className="mb-3 text-xs text-1">{saved} <Link className="ml-2 underline" to={`/observations?${savedQuery}`}>查看刚保存的计划 →</Link></p>}
    {loadError&&<p role="alert" className="mb-3 text-sm text-warning">{loadError} <button type="button" className="underline" disabled={loading||busy} onClick={()=>void load()}>重新读取</button></p>}
    {error&&<p role="alert" className="mb-3 text-sm text-warning">{error}</p>}
    {empty&&!formOpen?<ObservationStart onCreate={()=>setFormOpen(true)}/>:<>
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
      {!requestedId?<div className="ms-chips" role="group" aria-label="按状态看">{STATUS_SCOPES.map(s=><button key={s.key} type="button" className="ms-chip" aria-pressed={scope===s.key} onClick={()=>setScope(s.key)}>{s.label}<b>{recordsReady?counts[s.key]:"—"}</b></button>)}</div>
        :<span>{recordsReady?`共 ${visible.length} 条`:"观察记录尚未读取"}</span>}
      <Link className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to="/journal/plans">复核实际执行与偏差 →</Link></div>
    {loading&&<p role="status" className="my-6 text-sm text-muted-foreground">正在读取观察计划…</p>}
    {!loading&&recordsReady&&!loadError&&!visible.length&&!requestedId&&<p className="my-6 text-sm text-muted-foreground">这个状态下没有观察计划。{scope!=="all"&&<button type="button" className="ml-1 text-1 underline decoration-line-strong underline-offset-2" onClick={()=>setScope("all")}>看全部</button>}</p>}
    {visible.length>0&&<div className="panel divide-y divide-line">{visible.map(r=>{const overdue=statusOf(r)==="pending"&&/^\d{4}-\d{2}-\d{2}$/.test(String(r.due??""))&&String(r.due)<today;return <article key={r.id} id={`observation-${r.id}`} tabIndex={-1} className="px-3 py-3 text-xs outline-none focus-visible:bg-layer"><div className="flex flex-wrap justify-between gap-2"><JourneyLink className="font-mono text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={`/research?symbol=${encodeURIComponent(String(r.symbol??""))}`}>{String(r.symbol??"未指定股票")}</JourneyLink><span className={overdue?"text-warn":"text-3"}>{labels[String(r.status)]??"待复核"}{r.due?` · ${r.due}`:""}{overdue?" · 已过复核日":""}</span></div>{recordSourceHref(r.workspace_source)&&<Link className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={recordSourceHref(r.workspace_source)!}>返回记录来源</Link>}<p className="my-2 text-sm">{hide?maskPrivateText(String(r.statement)):String(r.statement)}</p>
      {!!r.pattern_source&&<p className="my-2 text-muted-foreground">来源：{String((r.pattern_source as Record<string,unknown>).name)} · v{String((r.pattern_source as Record<string,unknown>).version)} · 样本日 {String((r.pattern_source as Record<string,unknown>).sample_date)} <Link className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={`/modes?pattern=${encodeURIComponent(String((r.pattern_source as Record<string,unknown>).pattern))}`}>返回模式</Link></p>}
      {checks[r.id]&&<p className="text-muted-foreground">最近核验：{({waiting:"未命中",triggered:"条件命中",unknown:"无法判断",expired:"观察期结束"} as Record<string,string>)[checks[r.id]!.status]}{checks[r.id]!.reason?` · ${checks[r.id]!.reason}`:""} · {new Date(checks[r.id]!.checked_at).toLocaleString("zh-CN")}</p>}
      {!!r.verdict_note&&<details className="mt-2"><summary>判定依据</summary><p className="mt-2 break-words">{hide?maskPrivateText(String(r.verdict_note)):String(r.verdict_note)}</p></details>}
      {!hide && <StatementEditor record={r} disabled={busy || loading || !!loadError} onSaved={replaceRow} onConflict={load}/>}
      {(r.status??"pending")==="pending"&&<button type="button" className="mt-2 text-muted-foreground" disabled={busy||loading||!!loadError} onClick={async()=>{
        if(writing.current)return;
        writing.current=true;setBusy(true);setError("");
        try{replaceRow(await backend.stopObservation(r.id));}
        catch(e){setError(e instanceof Error?e.message:"停止观察未保存，请重试。");await load();}
        finally{writing.current=false;setBusy(false);}
      }}>停止观察</button>}
    </article>;})}</div>}
    </>}
  </div>;
}
