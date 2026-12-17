// 看票：给他一只票，听他怎么看；可以带着问题，也可以翻他以前看过的。
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query/keys';
import { useRead } from '@/lib/query/useRead';
import { roomHref, tableHref, worldApi, type Room, type StockTakeEntry } from '@/lib/mentorWorld';
import { AskStock } from './AskStock';
import { AppetiteMark, Looking, problem, when } from './parts';
import { StockTakeView } from './StockTake';
import { stockKey } from './Table';

export function StockDesk({ room, symbol, onSymbol }: { room: Room; symbol: string; onSymbol: (s: string) => void }) {
  const p = room.persona, client = useQueryClient();
  const listKey = queryKeys.own.any('mentor-looked', p.id);
  const looked = useRead(listKey, signal => worldApi.looked(p.id, signal));
  // 按公开行情写的那份（不带提问请他看过的）和带着问题问的分开存，两边合起来取最新
  const open = useRead(stockKey(symbol), signal => worldApi.stock(symbol, signal), { enabled: !!symbol });
  const own = useRead(queryKeys.own.any('mentor-takes', p.id, symbol), signal => worldApi.takes(p.id, symbol, signal), { enabled: !!symbol });
  const [fresh, setFresh] = useState<StockTakeEntry | null>(null), [question, setQuestion] = useState(''), [busy, setBusy] = useState(''), [error, setError] = useState('');
  useEffect(() => { setError(''); setFresh(null); }, [symbol]);
  const saved = [...(own.data?.takes ?? []), ...(open.data?.takes.filter(t => t.mentorId === p.id) ?? [])].sort((a, b) => b.generatedAt.localeCompare(a.generatedAt))[0];
  const entry = fresh?.symbol === symbol ? fresh : saved, settled = !!symbol && !open.loading && !own.loading;
  async function look(code: string, ask = '') {
    if (busy) return;
    setBusy(code); setError('');
    try {
      const done = await worldApi.look(p.id, code, { ...(ask && { question: ask }), ...(entry && !ask && { again: true }) });
      setFresh(done); setQuestion('');
      void client.invalidateQueries({ queryKey: listKey }); void client.invalidateQueries({ queryKey: stockKey(code) });
    } catch (e) { setError(problem(e)); } finally { setBusy(''); }
  }
  return <div className="mx-desk">
    <AskStock onPick={onSymbol} label={`给${p.name}一只票`} placeholder={`给${p.name}一只票`} busy={!!busy}/>
    {error && <p className="mx-err" role="alert">{error}</p>}
    {busy ? <Looking name={p.name} steps={p.look.order.map(o => o.step)} verb="正在看这只票"/> : symbol && entry ? <>
      <StockTakeView entry={entry} modes={p.modes}/>
      <form className="mx-follow" onSubmit={e => { e.preventDefault(); if (question.trim()) void look(symbol, question.trim()); }}>
        <input aria-label="带着问题再问他" maxLength={200} value={question} onChange={e => setQuestion(e.target.value)} placeholder="带着问题再问他，比如：反包还有没有戏？"/>
        <button type="submit" className="mx-btn mx-btn-main" disabled={!question.trim()}>问他</button>
        <button type="button" className="mx-btn" onClick={() => void look(symbol)}>重新看一遍</button>
        <Link to={tableHref(symbol)} className="mx-btn">看别人怎么说</Link><Link to={roomHref(p.id, 'talk', { symbol })} className="mx-btn">接着聊</Link></form>
    </> : symbol && settled ? <div className="mx-blank"><p>他还没看过 <span className="num">{symbol}</span>。</p><button type="button" className="mx-btn mx-btn-main" onClick={() => void look(symbol)}>请他看这只票</button></div>
      : symbol ? <p className="mx-dim" role="status">正在翻他看过的…</p> : null}
    {!symbol && <div className="mx-order"><h3>他看票的顺序</h3><ol>{p.look.order.map((o, i) => <li key={o.step}><i>{i + 1}</i><div><b>{o.step}</b><p>{o.ask}</p></div></li>)}</ol></div>}
    {!!looked.data?.takes.length && <section className="mx-looked"><h3>你请他看过的</h3>{looked.data.takes.map(t => <button key={t.id} type="button" aria-pressed={t.symbol === symbol} onClick={() => onSymbol(t.symbol)}>
      <b>{t.name}</b><AppetiteMark value={t.appetite}/><span>{t.line}</span><time className="num">{when(t)}</time></button>)}</section>}
  </div>;
}
