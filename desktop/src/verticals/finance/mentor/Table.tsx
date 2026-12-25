// 一只票，几位的看法摆在一起比：各说各的。请人来看一次只请一位，他看完才能请下一位（每次都是一次模型调用）；最近一次看盘把它列进盯着的票的人排在前面。
import { useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { DataState } from '@/components/ui/DataState';
import { useStockDossier } from '../stock/Dossier';
import { DrawerCharts } from '@/components/StockDrawerCharts';
import { queryKeys } from '@/lib/query/keys';
import { useRead } from '@/lib/query/useRead';
import { APPETITES, namedBy, roomHref, tableHref, tableSummary, worldApi, type Hall, type HallMentor, type StockTakeEntry } from '@/lib/mentorWorld';
import { AskStock } from './AskStock';
import { AfterNote, AiBadge, AppetiteMark, AttitudeMark, Avatar, Looking, problem, tone, when } from './parts';
import { MarkedChart, StockTakeView } from './StockTake';

export const stockKey = (symbol: string) => queryKeys.kb.any('mentor-stock', symbol);

function Voice({ m, entry, open, onOpen }: { m: HallMentor; entry: StockTakeEntry; open: boolean; onOpen: () => void }) {
  const t = entry.take;
  return <button type="button" className="mx-voice mx-tone" style={tone(m.card.hue)} aria-pressed={open} onClick={onOpen}>
    <header><Avatar card={m.card} size={36}/><div><b>{m.name}</b><small>{when(entry)}</small></div><AppetiteMark value={entry.appetite}/></header>
    {t.role && <p className="mx-voice-role">{t.role}</p>}
    <p className="mx-voice-line">{t.line}</p>
    {entry.stance && <p className="mx-voice-stance">他这会儿对大盘<AttitudeMark value={entry.stance.attitude}/></p>}
    <ol>{t.eyes.map((e, i) => <li key={i} data-ok={e.ok} title={e.see}><i/>{e.step}</li>)}</ol>
    <p className="mx-voice-want"><span>等</span>{t.want}</p>
  </button>;
}

export function StockTable({ symbol, hall }: { symbol: string; hall: Hall }) {
  const navigate = useNavigate(), client = useQueryClient();
  const read = useRead(stockKey(symbol), signal => worldApi.stock(symbol, signal), { fallbackError: '没读到' });
  const [picked, setPicked] = useState(''), [busy, setBusy] = useState(''), [failed, setFailed] = useState('');
  const [params, setParams] = useSearchParams(), open = params.get('open') ?? '', live = useRef(symbol), asking = useRef(false);
  live.current = symbol;
  const dossier = useStockDossier(symbol);
  const takes = read.data?.takes ?? [], people = new Map(hall.mentors.map(m => [m.id, m]));
  const name = takes[0]?.name ?? hall.table.find(s => s.symbol === symbol)?.name ?? dossier.data?.name ?? symbol;
  const shown = [...takes].sort((a, b) => APPETITES.indexOf(a.appetite) - APPETITES.indexOf(b.appetite));
  const current = takes.find(t => t.mentorId === open), who = people.get(open);
  // 最近一次看盘把这只票列进盯着的票的人排在前面：他们本来就在看它，请他们细看最对口
  const named = new Set(namedBy(hall.mentors, symbol, hall.date).map(m => m.id));
  const rest = hall.mentors.filter(m => !takes.some(t => t.mentorId === m.id) && m.id !== busy).sort((a, b) => Number(named.has(b.id)) - Number(named.has(a.id)));
  const namedRest = rest.filter(m => named.has(m.id)).length;
  const latest = [...takes].filter(t => t.after).sort((a, b) => b.date.localeCompare(a.date))[0];
  const chosen = rest.find(m => m.id === picked), looking = people.get(busy);
  // 一次只发一条：上一位没看完，按钮和人名都点不了；asking 挡住连点
  async function ask() {
    if (!chosen || asking.current) return;
    const id = chosen.id;
    asking.current = true; setPicked(''); setFailed(''); setBusy(id);
    try {
      const entry = await worldApi.look(id, symbol);
      client.setQueryData<{ symbol: string; takes: StockTakeEntry[] }>(stockKey(symbol), old => ({ symbol, takes: [entry, ...(old?.takes ?? []).filter(t => t.mentorId !== id)] }));
    } catch (e) { if (live.current === symbol) setFailed(`${people.get(id)?.name}：${problem(e)}`); }
    finally { asking.current = false; setBusy(''); }
  }
  return <div className="mx-page">
    <header className="mx-table-head"><button type="button" className="mx-back" onClick={() => navigate('/distillation')}><ArrowLeft size={16}/>大厅</button>
      <h1>{name}<span className="num">{symbol}</span></h1><p className="mx-dim">{takes.length ? tableSummary(takes) : ''}</p><AiBadge/><AskStock onPick={s => navigate(tableHref(s))} placeholder="换一只票"/></header>
    {!read.data ? <DataState loading={!read.error} error={read.error} onRetry={read.retry} skeleton="table" rows={4}/> : <>
      {latest?.after && <AfterNote after={latest.after} label={`${latest.date.slice(5)} 看过之后`}/>}
      {takes[0] ? !current && <MarkedChart bars={takes[0].bars} marks={[]}/>
        : <>{dossier.data && <p className="mx-table-fact">{dossier.data.sentence}</p>}<section className="panel mx-table-chart"><DrawerCharts symbol={symbol} day={undefined}/></section></>}
      <div className="mx-voices">
        {shown.map(t => { const m = people.get(t.mentorId); return m && <Voice key={t.id} m={m} entry={t} open={open === m.id} onOpen={() => setParams({ stock: symbol, ...(open !== m.id && { open: m.id }) }, { replace: true, preventScrollReset: true })}/>; })}
        {looking && <div className="mx-voice mx-tone" style={tone(looking.card.hue)}><Looking name={looking.name} steps={looking.steps}/></div>}
      </div>
      {current && who && <section className="mx-sheet mx-tone" style={tone(who.card.hue)}><header><Avatar card={who.card} size={30}/><b>{who.name}</b>
        <button type="button" className="mx-btn" onClick={() => navigate(roomHref(who.id, 'talk', { symbol }))}>追问他</button></header><StockTakeView entry={current} name={who.name}/></section>}
      {failed && <p className="mx-err" role="alert">{failed}</p>}
      {rest.length > 0 && <section className="mx-invite"><header><h2>{takes.length ? '再请一位看看' : '请谁来看'}</h2><span className="mx-dim">{namedRest > 0 && `前 ${namedRest} 位 ${hall.date!.slice(5)} 看盘时把它列进了盯着的票。`}一次请一位，用你接入的 AI 看一遍；刚看过的直接给你，不再调 AI</span></header>
        <div>{rest.map(m => <button key={m.id} type="button" className="mx-chip mx-tone" style={tone(m.card.hue)} aria-pressed={chosen?.id === m.id} title={m.card.tagline} disabled={!!busy} onClick={() => setPicked(p => p === m.id ? '' : m.id)}><Avatar card={m.card} size={26}/>{m.name}{named.has(m.id) && <small>盯着它</small>}</button>)}</div>
        <footer><button type="button" className="mx-btn mx-btn-main" disabled={!chosen || !!busy} onClick={() => void ask()}>{looking ? `等 ${looking.name} 看完再请下一位` : chosen ? `请 ${chosen.name} 看看` : '先选一位'}</button></footer></section>}
    </>}
  </div>;
}
