// 聊两句：像发消息一样问他。话里带 6 位代码就带上那只票的资料，接着聊会记得前面说的。
// 开场白跟着他最近一次看盘的态度和盯着的票走；从看票带着一只票过来时，先给针对那只票的几句。
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowUp } from 'lucide-react';
import { isImeComposing } from '../../../core/lib/hotkeys';
import { Prose } from '@/components/mentorParts';
import { DataState } from '@/components/ui/DataState';
import { StockLink } from '@/components/StockLink';
import { queryKeys } from '@/lib/query/keys';
import { useRead } from '@/lib/query/useRead';
import { worldApi, type ChatLine, type Room } from '@/lib/mentorWorld';
import { useDraft } from '@/lib/useDraft';
import { Avatar, problem, Spoken } from './parts';

const FIRST: Record<string, string> = { 可出手: '今天哪张打法对上了？', 等信号: '你现在在等什么？', 在防守: '今天为什么收着手？', 不做: '今天为什么不做？' };
export function openers(room: Room): string[] {
  const p = room.persona, t = room.today, watched = t?.watch[0]?.stock;
  return [(t && FIRST[t.attitude]) || '今天这盘你怎么看？', ...(watched ? [`${watched}要看到什么你才认？`] : []), `「${p.card.tags[0]}」具体怎么做？`, p.card.tier === 'hot' ? '最近手感怎么样？' : '现在的行情，你那套还管用吗？', '连亏了几天，你会怎么办？'];
}
/** 带着一只票来聊时先给的几句 */
export const stockOpeners = (name: string) => [`${name}你怎么看？`, `${name}要看到什么你才认？`, `${name}出现什么你就划掉？`, `${name}像你以前做过的哪一笔？`];
export function Bubbles({ room, lines, newest }: { room: Room; lines: ChatLine[]; newest?: string }) {
  return <ol className="mx-lines">{lines.map((l, i) => <li key={l.id} data-from={l.from}>
    {l.from === 'mentor' && <Avatar card={room.persona.card} size={32}/>}
    <div>{l.stock && l.stock.symbol !== lines[i - 1]?.stock?.symbol && <p className="mx-about">说的是 <StockLink code={l.stock.symbol} name={l.stock.name} meta={{ name: l.stock.name }}/></p>}
      <p className="mx-bubble">{l.id === newest ? <Spoken text={l.text} pace={26}/> : l.from === 'mentor' ? <Prose text={l.text} ctx={{ flagged: new Set(l.unverified ?? []) }}/> : l.text}</p></div></li>)}</ol>;
}
export function TalkDesk({ room, symbol }: { room: Room; symbol: string }) {
  const p = room.persona, client = useQueryClient();
  const key = queryKeys.own.any('mentor-talk', p.id), read = useRead(key, signal => worldApi.talk(p.id, signal));
  const [text, setText] = useDraft('mentor-talk:' + p.id, ''), [sending, setSending] = useState(''), [newest, setNewest] = useState(''), [error, setError] = useState('');
  const lines = read.data?.lines ?? [], end = useRef<HTMLDivElement>(null);
  useEffect(() => { if (lines.length || sending) end.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [lines.length, sending]);
  // 带着票来的：名字从他看过的、盯着的里找，找不到就用代码
  const about = symbol ? room.looked?.find(t => t.symbol === symbol)?.name ?? room.today?.watch.find(w => w.code === symbol)?.stock ?? symbol : '';
  async function send(message: string, code = lines.length ? '' : symbol) {
    if (!message.trim() || sending) return;
    setSending(message.trim()); setText(''); setError('');
    try { const r = await worldApi.say(p.id, message.trim(), code || undefined); client.setQueryData(key, { lines: r.lines }); setNewest(r.lines.at(-1)?.id ?? ''); }
    catch (e) { setError(problem(e)); setText(message); } finally { setSending(''); }
  }
  if (!read.data) return <DataState loading={!read.error} error={read.error} onRetry={read.retry} skeleton="text" rows={4}/>;
  return <div className="mx-talk">
    {lines.length === 0 && !sending && <div className="mx-hello"><Avatar card={p.card} size={64}/><p>{p.name}的模拟视角在这。{about ? `说说${about}？` : '想问什么直接问。'}</p><div>{(about ? stockOpeners(about) : openers(room)).map(o => <button key={o} type="button" onClick={() => void send(o, symbol)}>{o}</button>)}</div></div>}
    <Bubbles room={room} lines={lines} newest={newest}/>
    {sending && <ol className="mx-lines"><li data-from="me"><div><p className="mx-bubble">{sending}</p></div></li><li data-from="mentor"><Avatar card={p.card} size={32}/><div><p className="mx-bubble mx-typing" role="status" aria-label="他在想"><i/><i/><i/></p></div></li></ol>}
    {error && <p className="mx-err" role="alert">{error}</p>}<div ref={end}/>
    {about && lines.length > 0 && !sending && <p className="mx-quick"><span>接着聊{about}</span>{stockOpeners(about).slice(0, 3).map(o => <button key={o} type="button" onClick={() => void send(o, symbol)}>{o}</button>)}</p>}
    <form onSubmit={e => { e.preventDefault(); void send(text); }}><textarea aria-label={'和' + p.name + '说'} rows={1} maxLength={500} value={text} placeholder={`和${p.name}说点什么，带上 6 位代码就聊那只票`} onChange={e => setText(e.target.value)}
      onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !isImeComposing(e)) { e.preventDefault(); void send(text); } }}/>
      <button type="submit" aria-label="发送" disabled={!!sending || !text.trim()}><ArrowUp size={18}/></button></form>
    {lines.length > 0 && <p className="mx-talk-foot"><button type="button" onClick={() => void worldApi.forget(p.id).then(r => client.setQueryData(key, r), e => setError(problem(e)))}>清空聊天</button></p>}
  </div>;
}
