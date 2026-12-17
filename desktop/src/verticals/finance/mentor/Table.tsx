// 一只票，几位一起看：各说各的，摆在一起比。
import { useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { DataState } from '@/components/ui/DataState';
import { useStockDossier } from '../stock/Dossier';
import { DrawerCharts } from '@/components/StockDrawerCharts';
import { queryKeys } from '@/lib/query/keys';
import { useRead } from '@/lib/query/useRead';
import { APPETITES, roomHref, tableHref, tableSummary, worldApi, type Hall, type HallMentor, type StockTakeEntry } from '@/lib/mentorWorld';
import { AskStock } from './AskStock';
import { AiBadge, AppetiteMark, Avatar, Looking, problem, tone, when } from './parts';
import { MarkedChart, StockTakeView } from './StockTake';

const MOST = 4;
export const stockKey = (symbol: string) => queryKeys.kb.any('mentor-stock', symbol);

function Voice({ m, entry, open, onOpen }: { m: HallMentor; entry: StockTakeEntry; open: boolean; onOpen: () => void }) {
  const t = entry.take;
  return <button type="button" className="mx-voice mx-tone" style={tone(m.card.hue)} aria-pressed={open} onClick={onOpen}>
    <header><Avatar card={m.card} size={36}/><div><b>{m.name}</b><small>{when(entry)}</small></div><AppetiteMark value={entry.appetite}/></header>
    <p className="mx-voice-line">{t.line}</p>
    <ol>{t.eyes.map((e, i) => <li key={i} data-ok={e.ok} title={e.see}><i/>{e.step}</li>)}</ol>
    <p className="mx-voice-want"><span>等</span>{t.want}</p>
  </button>;
}

export function StockTable({ symbol, hall }: { symbol: string; hall: Hall }) {
  const navigate = useNavigate(), client = useQueryClient();
  const read = useRead(stockKey(symbol), signal => worldApi.stock(symbol, signal), { fallbackError: '没读到' });
  const [picked, setPicked] = useState<string[]>(() => hall.mentors.filter(m => m.card.tier === 'hot').slice(0, 3).map(m => m.id)), [busy, setBusy] = useState<string[]>([]), [failed, setFailed] = useState<string[]>([]);
  const [params, setParams] = useSearchParams(), open = params.get('open') ?? '', live = useRef(symbol);
  live.current = symbol;
  const dossier = useStockDossier(symbol);
  const takes = read.data?.takes ?? [], people = new Map(hall.mentors.map(m => [m.id, m]));
  const name = takes[0]?.name ?? hall.table.find(s => s.symbol === symbol)?.name ?? dossier.data?.name ?? symbol;
  const shown = [...takes].sort((a, b) => APPETITES.indexOf(a.appetite) - APPETITES.indexOf(b.appetite));
  const current = takes.find(t => t.mentorId === open), who = people.get(open);
  const rest = hall.mentors.filter(m => !takes.some(t => t.mentorId === m.id) && !busy.includes(m.id));
  const chosen = picked.filter(id => rest.some(m => m.id === id));
  const toggle = (id: string) => setPicked(p => p.includes(id) ? p.filter(x => x !== id) : [...p.filter(x => rest.some(m => m.id === x)), id].slice(0, MOST));
  async function ask() {
    const ids = chosen; setPicked([]); setFailed([]); setBusy(b => [...b, ...ids]);
    await Promise.all(ids.map(async id => {
      try {
        const entry = await worldApi.look(id, symbol);
        client.setQueryData<{ symbol: string; takes: StockTakeEntry[] }>(stockKey(symbol), old => ({ symbol, takes: [entry, ...(old?.takes ?? []).filter(t => t.mentorId !== id)] }));
      } catch (e) { if (live.current === symbol) setFailed(f => [...f, `${people.get(id)?.name}：${problem(e)}`]); }
      finally { setBusy(b => b.filter(x => x !== id)); }
    }));
  }
  return <div className="mx-page">
    <header className="mx-table-head"><button type="button" className="mx-back" onClick={() => navigate('/distillation')}><ArrowLeft size={16}/>大厅</button>
      <h1>{name}<span className="num">{symbol}</span></h1><p className="mx-dim">{takes.length ? tableSummary(takes) : ''}</p><AiBadge/><AskStock onPick={s => navigate(tableHref(s))} placeholder="换一只票"/></header>
    {!read.data ? <DataState loading={!read.error} error={read.error} onRetry={read.retry} skeleton="table" rows={4}/> : <>
      {takes[0] ? !current && <MarkedChart bars={takes[0].bars} marks={[]}/>
        : <>{dossier.data && <p className="mx-table-fact">{dossier.data.sentence}</p>}<section className="panel mx-table-chart"><DrawerCharts symbol={symbol} day={undefined}/></section></>}
      <div className="mx-voices">
        {shown.map(t => { const m = people.get(t.mentorId); return m && <Voice key={t.id} m={m} entry={t} open={open === m.id} onOpen={() => setParams({ stock: symbol, ...(open !== m.id && { open: m.id }) }, { replace: true, preventScrollReset: true })}/>; })}
        {busy.map(id => { const m = people.get(id); return m && <div key={id} className="mx-voice mx-tone" style={tone(m.card.hue)}><Looking name={m.name} steps={m.steps}/></div>; })}
      </div>
      {current && who && <section className="mx-sheet mx-tone" style={tone(who.card.hue)}><header><Avatar card={who.card} size={30}/><b>{who.name}</b>
        <button type="button" className="mx-btn" onClick={() => navigate(roomHref(who.id, 'talk', { symbol }))}>追问他</button></header><StockTakeView entry={current}/></section>}
      {failed.map(f => <p key={f} className="mx-err" role="alert">{f}</p>)}
      {rest.length > 0 && <section className="mx-invite"><header><h2>{takes.length ? '再请几位看看' : '请谁来看'}</h2><span className="mx-dim">一次最多 {MOST} 位，每位用你接入的 AI 看一遍；刚看过的直接给你，不再调 AI</span></header>
        <div>{rest.map(m => <button key={m.id} type="button" className="mx-chip mx-tone" style={tone(m.card.hue)} aria-pressed={picked.includes(m.id)} title={m.card.tagline} disabled={!picked.includes(m.id) && chosen.length >= MOST} onClick={() => toggle(m.id)}><Avatar card={m.card} size={26}/>{m.name}</button>)}</div>
        <footer><button type="button" className="mx-btn mx-btn-main" disabled={!chosen.length} onClick={() => void ask()}>{chosen.length ? `请这 ${chosen.length} 位看看` : '先选人'}</button></footer></section>}
    </>}
  </div>;
}
