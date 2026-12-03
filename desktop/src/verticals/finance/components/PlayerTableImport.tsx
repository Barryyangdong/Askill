import { useLayoutEffect, useState } from 'react';
import { playerTablePayload, readPlayerTable, tableFields, type TableMapping, type TableMeta } from '../lib/playerTable';
import { readPlayerClipboard } from '../lib/playerClipboard';
import { combinePlayerPages, type PlayerTablePage } from '../lib/playerTablePages';
import type { EnrolledMatch, PlayerMembership } from '../lib/playerEnrollment';
import { discardPlayerTableDraft, listPlayerTableDrafts, readPlayerTableDraft, savePlayerTableDraft } from '../lib/playerTableDrafts';
import { fieldClass } from './ui/Field';

const inputClass = fieldClass('md', { block: true });
const areaClass = fieldClass('area', { block: true });
const emptyMeta: TableMeta = {matchId:'', matchName:'', divisionId:'', divisionName:'', date:'', previousTradeDate:'', rankComplete:false};
const labels = [
  ['matchName','比赛名称'], ['matchId','比赛标识'], ['divisionName','赛组名称'], ['divisionId','赛组标识'],
  ['date','交易日'], ['previousTradeDate','上一赛事交易日（可选）'],
] as const;

interface ImportProps {
  match:EnrolledMatch;
  membership:PlayerMembership;
  onPreview:(payload:Record<string,unknown>,draftId:string)=>Promise<unknown>|void;
  busy:boolean;
}
let nextDraft=0;
const newDraftId=()=>String(++nextDraft);

export function PlayerTableImport(props:ImportProps) {
  const [draftId,setDraftId]=useState(newDraftId);
  const available=listPlayerTableDrafts(props.membership,props.match.matchId).filter(d=>d.id!==draftId);
  return <>
    {available.length>0&&<div className="mt-3 space-y-1 text-xs"><p>本场未提交的录入草稿</p>
      {available.map(d=><button key={d.id} type="button" className="block text-2 underline-offset-2 hover:text-1 hover:underline" disabled={props.busy}
        onClick={()=>setDraftId(d.id)}>继续录入 · {d.division || '待选赛组'}{d.division && d.divisionId && d.division!==d.divisionId ? '（'+d.divisionId+'）' : ''} · {d.date || '待选日期'} · 已暂存 {d.stagedCount} 人 · 草稿 {d.id}</button>)}
    </div>}
    <TableEditor key={draftId} {...props} draftId={draftId} onNew={()=>setDraftId(newDraftId())}/>
  </>;
}

function TableEditor({onPreview,busy,match,membership,draftId,onNew}:ImportProps & {draftId:string;onNew:()=>void}) {
  const [initial]=useState(()=>readPlayerTableDraft(membership,match.matchId,draftId));
  const [raw,setRaw] = useState(initial?.raw ?? '');
  const [table,setTable] = useState(initial?.table);
  const [mapping,setMapping] = useState<TableMapping>(initial?.mapping ?? {});
  const [meta,setMeta] = useState(initial?.meta ?? {...emptyMeta,matchId:match.matchId,matchName:match.name});
  const [error,setError] = useState('');
  const [staged,setStaged] = useState<PlayerTablePage | null>(initial?.staged ?? null);
  const [stagedMaskedRank,setStagedMaskedRank] = useState(initial?.stagedMaskedRank ?? false);
  const [stagedSequence,setStagedSequence] = useState(initial?.stagedSequence);
  const [pageSequence,setPageSequence] = useState(initial?.pageSequence);
  const [lastColumns,setLastColumns] = useState<string[]>(initial?.lastColumns ?? []);
  useLayoutEffect(()=>{
    savePlayerTableDraft(membership,draftId,{raw,table,mapping,meta,staged,stagedMaskedRank,stagedSequence,pageSequence,lastColumns});
  },[membership,draftId,raw,table,mapping,meta,staged,stagedMaskedRank,stagedSequence,pageSequence,lastColumns]);
  function setColumns(parsed:ReturnType<typeof readPlayerTable>) {
      if (staged && parsed.columns.length === lastColumns.length && parsed.columns.every((c,i)=>c===lastColumns[i])) {
        setTable(parsed); return;
      }
      const fields: TableMapping = {};
      for (const [key,label] of tableFields) {
        const index = parsed.columns.findIndex(column => column === label || column === key);
        if (index >= 0) fields[key] = index;
      }
      setMapping(fields); setTable(parsed); setLastColumns(parsed.columns);
  }
  function readColumns() {
    setError('');
    try {
      setColumns(readPlayerTable(raw));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  async function collect(savePage: boolean) {
    setError('');
    try {
      if (raw.trim() && !table) throw new Error('请先识别当前页的表头。');
      if (!savePage && meta.rankComplete && stagedMaskedRank) throw new Error('已暂存页含遮挡排名，请取消勾选完整榜单。');
      const batch = table ? combinePlayerPages(staged,playerTablePayload(table,mapping,{...meta,rankComplete:!savePage && meta.rankComplete})) : staged;
      if (!batch) return;
      if (savePage && table) {
        const masked = table.rows.some(row=>/^[*＊★]+$/.test(row[mapping.rank ?? -1] ?? ''));
        setStagedMaskedRank(stagedMaskedRank || masked);
        setStagedSequence(stagedSequence ?? pageSequence); setPageSequence(undefined);
        setStaged({...batch,rankComplete:false}); setRaw(''); setTable(undefined); setMeta({...meta,rankComplete:false});
      } else if (!savePage) await onPreview({...batch,rankComplete:meta.rankComplete},draftId);
    }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  return <details open={initial ? true : undefined} className="mt-3 rounded bg-layer p-3 text-body">
    <summary className="cursor-pointer font-medium">从表格粘贴</summary>
    <p className="my-2 text-xs text-muted-foreground">复制同一赛组、同一交易日的表格并保留表头。官网主页或战绩链接可用于识别选手 ID，纯文本需含 ID 列。收益与仓位按百分数填写，25 或 25% 都表示 25%。</p>
    <p className="mb-2 text-xs text-muted-foreground">草稿保存在当前标签页。资格到期后，重新核验本人账号可继续录入。刷新或关闭标签页会清除草稿。</p>
    <fieldset disabled={busy}>
    <textarea className={areaClass} aria-label="赛事表格" rows={4} value={raw}
      onPaste={e=>{
        try {
          const source=readPlayerClipboard(e.clipboardData.getData('text/html'),match.spmatchSeq ?? stagedSequence,e.clipboardData.getData('text/plain'));
          if (!source) return;
          e.preventDefault();setPageSequence(source.sourceSpmatchSeq);setRaw(source.raw);setError('');setColumns(source.table);
        } catch (err) {
          e.preventDefault();setError(err instanceof Error?err.message:String(err));
        }
      }}
      onChange={e=>{setRaw(e.target.value);setPageSequence(undefined);setTable(undefined);setError('');}}
      placeholder="在这里粘贴用制表符分列的表格"/>
    <button type="button" disabled={!raw.trim() || busy} className="mt-1 text-2 underline-offset-2 hover:text-1 hover:underline disabled:opacity-40" onClick={readColumns}>识别表头</button>
    {staged && <div role="status" className="mt-2 flex flex-wrap items-center gap-3 text-xs"><span>{staged.divisionName} · {staged.date} · 已暂存 {staged.players.length} 名选手，可继续粘贴下一页。</span>
      <button type="button" disabled={busy} className="text-2 underline-offset-2 hover:text-1 hover:underline" onClick={()=>{setStaged(null);setStagedSequence(undefined);setStagedMaskedRank(false);setMeta({...meta,rankComplete:false});}}>清空暂存</button></div>}
    {(staged || table) && <div className="mt-3 space-y-3">
      <div className="grid gap-2 sm:grid-cols-3">{labels.map(([key,label])=><label key={key} className="text-xs">{label}
        <input readOnly={Boolean(staged)||key==="matchId"||key==="matchName"} className={inputClass} type={key === 'date' || key === 'previousTradeDate' ? 'date':'text'} value={meta[key]}
          onChange={e=>setMeta({...meta,[key]:e.target.value})}/></label>)}</div>
      {table && <><p className="text-xs text-muted-foreground">本页已识别 {table.rows.length} 行。请核对各列，缺少的信息保留“未提供”。</p>
      <div className="grid gap-2 sm:grid-cols-3">{tableFields.map(([key,label])=><label key={key} className="text-xs">{label}
        <select className={inputClass} aria-label={label} value={mapping[key] ?? ''} onChange={e=>{
          const next = {...mapping}; if (e.target.value === '') delete next[key]; else next[key] = Number(e.target.value); setMapping(next);
        }}><option value="">未提供</option>{table.columns.map((column,index)=><option key={index} value={index}>{column || `列 ${index + 1}`}</option>)}</select></label>)}</div></>}
      <p className="text-xs text-muted-foreground">报单状态支持实报、榜单已披露、请假沿用、停牌沿用、未报、退赛、未知。官网有披露但无法确认主动报单时，选“榜单已披露”。持仓可标完整、空仓、部分、未知。星号按遮挡处理；只导入部分代码时，保留可见记录。请按页面对应的历史交易日填写。</p>
      <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={meta.rankComplete}
        onChange={e=>setMeta({...meta,rankComplete:e.target.checked})}/>我已核对本次导入包含该赛组完整的累计收益榜</label>
      <div className="flex items-center gap-3">
        {table && <button type="button" className="text-2 underline-offset-2 hover:text-1 hover:underline disabled:opacity-40" disabled={busy} onClick={()=>void collect(true)}>暂存并添加下一页</button>}
        <button type="button" className="inline-flex h-8 items-center rounded bg-accent px-3 font-medium text-white hover:bg-accent/90 disabled:opacity-40" disabled={busy || (!table && Boolean(raw.trim()))} onClick={()=>void collect(false)}>预览这批选手</button>
      </div>
    </div>}
    {error && <p role="alert" className="mt-2 text-xs text-destructive err-icon">{error}</p>}
    {(raw || staged) && <div className="mt-2 flex gap-3 text-xs">
      <button type="button" className="text-2 underline-offset-2 hover:text-1 hover:underline" onClick={onNew}>保留草稿并新建</button>
      <button type="button" onClick={()=>{if(window.confirm('丢弃这份草稿的全部暂存页和当前文本？')){discardPlayerTableDraft(membership,match.matchId,draftId);onNew();}}}>丢弃这份草稿</button>
    </div>}</fieldset>
  </details>;
}
