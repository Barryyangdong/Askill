// 一位游资的房间：抬头是他这个人，下面是看盘、看票、聊天和他的档案。
import { useEffect, useRef, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { ROOM_TABS, roomHref, type HallMentor, type Room as RoomData, type RoomTab } from '@/lib/mentorWorld';
import { AiBadge, AttitudeMark, Avatar, signatureLabel, SignatureLine, tone } from './parts';

export function Strip({ mentors, current, tab }: { mentors: HallMentor[]; current: string; tab: RoomTab }) {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => { const el = row.current, on = el?.querySelector<HTMLElement>('[aria-current]'); if (el && on) el.scrollLeft = on.offsetLeft - el.offsetLeft - el.clientWidth / 2 + on.clientWidth / 2; }, [current]);
  return <nav className="mx-strip" aria-label="换一位"><Link to="/distillation" className="mx-back"><ArrowLeft size={16}/>大厅</Link>
    <div ref={row}>{mentors.map(m => <Link key={m.id} to={roomHref(m.id, tab)} aria-current={m.id === current ? 'page' : undefined} title={`${m.name}：${m.card.tagline}`}><Avatar card={m.card} size={30}/><span>{m.name}</span></Link>)}</div></nav>;
}
export function RoomHead({ room }: { room: RoomData }) {
  const { persona: p, today } = room;
  return <header className="mx-head"><span className="mx-stage-glyph" aria-hidden="true">{p.card.glyph}</span>
    <Avatar card={p.card} size={84}/>
    <div className="mx-head-who"><h1>{p.name}{today && <AttitudeMark value={today.attitude}/>}</h1><p>{p.card.tagline}</p><ul>{p.card.tags.map(t => <li key={t}>{t}</li>)}</ul><small>{p.card.status}</small></div>
    <figure><SignatureLine kind={p.card.signature}/><figcaption>{signatureLabel(p.card.signature)}</figcaption></figure>
    <AiBadge>按 {p.basis.quotes} 条公开资料（{p.basis.from} 至 {p.basis.to}）整理出人格档案，再由 AI 按档案和当天公开行情模拟他会怎么说。不是本人发言，和本人没有关系，不构成投资建议。</AiBadge>
  </header>;
}
export function Room({ room, mentors, tab, onTab, children }: { room: RoomData; mentors: HallMentor[]; tab: RoomTab; onTab: (t: RoomTab) => void; children: ReactNode }) {
  const p = room.persona;
  return <div className="mx-page mx-tone" style={tone(p.card.hue)}>
    <Strip mentors={mentors} current={p.id} tab={tab}/><RoomHead room={room}/>
    <nav className="mx-tabs" aria-label={p.name + '的栏目'}>{ROOM_TABS.filter(t => t.key !== 'deeds' || room.deeds).map((t, i) => <button key={t.key} type="button" title={t.hint} data-main={i < 3 || undefined} aria-current={tab === t.key ? 'page' : undefined}
      onClick={() => onTab(t.key)}>{t.label}</button>)}</nav>
    <div className="mx-body" key={p.id + tab}>{children}</div>
  </div>;
}
