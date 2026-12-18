// 游资大厅：一句大字、所有人在「偏守—偏攻」轴上的位置、拿票来问、焦点票会诊、名单。
import { ATTITUDE_WORD } from '@/lib/mentorHall';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowUpRight } from 'lucide-react';
import { StockLink } from '@/components/StockLink';
import { signClass } from '@/components/ui/numFormat';
import { APPETITES, roomHref, seatsOnAxis, tableHref, utterances, type Hall as HallData, type HallMentor, type TableStock } from '@/lib/mentorWorld';
import { AskStock } from './AskStock';
import { AiBadge, AttitudeMark, Avatar, Section, signatureLabel, SignatureLine, Spoken, tone } from './parts';

const TURN_MS = 8500;

function Stage({ hall }: { hall: HallData }) {
  const lines = useMemo(() => utterances(hall.mentors), [hall.mentors]);
  const [at, setAt] = useState(0), [held, setHeld] = useState(false);
  const navigate = useNavigate();
  const now = lines[at % Math.max(1, lines.length)];
  useEffect(() => {
    if (held || lines.length < 2 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timer = window.setInterval(() => { if (!document.hidden) setAt(n => (n + 1) % lines.length); }, TURN_MS);
    return () => window.clearInterval(timer);
  }, [held, lines.length, at]);
  const spoke = useMemo(() => hall.mentors.filter(m => m.today?.date === hall.date).sort((a, b) => a.today!.lean - b.today!.lean), [hall]);
  const axis = useMemo(() => seatsOnAxis(spoke.map(m => ({ id: m.id, lean: m.today!.lean }))), [spoke]);
  const rows = Math.max(1, ...[...axis.values()].map(v => v.row + 1));
  const show = (id: string) => { const i = lines.findIndex(l => l.mentor.id === id); if (i >= 0) setAt(i); };
  if (!now) return null;
  const m = now.mentor;
  return <section className="mx-stage mx-tone" style={tone(m.card.hue)} aria-label="今天他们怎么看"
    onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
    <span key={'g' + m.id} className="mx-stage-glyph" aria-hidden="true">{m.card.glyph}</span>
    <SignatureLine kind={m.card.signature} className="mx-stage-sig" replay={m.id}/>
    <header><h1>游资</h1><AiBadge/></header>
    <Link to={roomHref(m.id)} className="mx-say" aria-live="off"><Spoken key={m.id} text={now.text}/></Link>
    <p className="mx-by"><Avatar card={m.card} size={34}/><b>{m.name}</b><span>{now.kind === 'sim' ? `模拟 · ${now.note}` : now.note}</span>
      {m.today && <AttitudeMark value={m.today.attitude}/>}
      <Link to={roomHref(m.id)} className="mx-enter">进他的房间<ArrowUpRight size={14} aria-hidden="true"/></Link></p>
    {spoke.length > 0 ? <div className="mx-axis" style={{ '--rows': rows } as never} aria-label="各人偏守还是偏攻">
      <div className="mx-axis-seats">{spoke.map(p => { const seat = axis.get(p.id)!;
        return <button key={p.id} type="button" data-on={p.id === m.id || undefined} style={{ left: seat.x + '%', bottom: seat.row * 42 + 10 + 'px' }}
          aria-label={`${p.name}：${ATTITUDE_WORD[p.today!.attitude]}，${p.today!.line}`} onMouseEnter={() => show(p.id)} onFocus={() => show(p.id)} onClick={() => navigate(roomHref(p.id))}>
          <Avatar card={p.card} size={36}/><span>{p.name}</span></button>; })}</div>
      <p className="mx-axis-ends"><span>偏守</span><span>{hall.date?.slice(5)} · 按各自打法对上几成来排</span><span>偏攻</span></p>
    </div> : <div className="mx-dots">{lines.map((l, i) => <button key={l.mentor.id} type="button" aria-label={l.mentor.name} data-on={l === now || undefined} onClick={() => setAt(i)}><Avatar card={l.mentor.card} size={28}/></button>)}</div>}
  </section>;
}

export function Spark({ values, change }: { values: number[]; change: number | null }) {
  if (values.length < 2) return null;
  const lo = Math.min(...values), span = Math.max(...values) - lo || 1;
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${(i / (values.length - 1) * 120).toFixed(1)} ${(34 - (v - lo) / span * 30).toFixed(1)}`).join('');
  return <svg className={'mx-spark ' + signClass(change ?? 0)} viewBox="0 0 120 38" preserveAspectRatio="none" aria-hidden="true"><path d={d}/></svg>;
}

function Consult({ stock, people }: { stock: TableStock; people: Map<string, HallMentor> }) {
  // 两头各摆一句：同一只票，最认它的和最不认它的怎么说
  const voice = (of: typeof stock.takes) => of.find(t => people.get(t.mentorId)?.card.tier === 'hot') ?? of[0];
  const groups = APPETITES.map(a => stock.takes.filter(t => t.appetite === a)).filter(g => g.length);
  const voices = [...new Set([groups[0], groups.at(-1)])].flatMap(g => { const t = g && voice(g), who = t && people.get(t.mentorId); return t && who ? [{ t, who }] : []; });
  return <article className="mx-consult">
    <header><StockLink code={stock.symbol} name={stock.name} meta={{ name: stock.name, date: stock.date }}/><span className="num mx-dim">{stock.symbol}</span>
      {stock.change != null && <b className={'num ' + signClass(stock.change)}>{stock.change > 0 ? '+' : ''}{stock.change.toFixed(2)}%</b>}</header>
    <Spark values={stock.trend} change={stock.change}/>
    <dl>{APPETITES.map(a => { const of = stock.takes.filter(t => t.appetite === a);
      return <div key={a} data-v={a}><dt>{a}</dt><dd>{of.length ? of.map(t => { const p = people.get(t.mentorId); return p && <span key={t.id} title={`${p.name}：${t.line}`}><Avatar card={p.card} size={26}/></span>; }) : <span className="mx-dim">没有</span>}</dd></div>; })}</dl>
    {voices.map(({ t, who }) => <p key={t.id} className="mx-consult-say mx-tone" style={tone(who.card.hue)}><b>{who.name}</b>{t.line}</p>)}
    <Link to={tableHref(stock.symbol)} className="mx-more">看 {stock.takes.length} 位怎么说<ArrowUpRight size={14} aria-hidden="true"/></Link>
  </article>;
}

function Person({ m }: { m: HallMentor }) {
  const hot = m.card.tier === 'hot';
  return <Link to={roomHref(m.id)} className="mx-card mx-tone" data-hot={hot || undefined} style={tone(m.card.hue)}>
    {hot && <span className="mx-card-glyph" aria-hidden="true">{m.card.glyph}</span>}
    <header><Avatar card={m.card} size={hot ? 46 : 36}/><div><h3>{m.name}</h3><p>{m.card.status}</p></div>{m.today && <AttitudeMark value={m.today.attitude}/>}</header>
    <p className="mx-card-tag">{m.card.tagline}</p>
    {hot && <figure><SignatureLine kind={m.card.signature}/><figcaption>{signatureLabel(m.card.signature)}</figcaption></figure>}
    {m.today ? <blockquote><small>模拟 · {m.today.date.slice(5)} {m.today.slot}</small>{m.today.line}</blockquote>
      : m.recent ? <blockquote><small>近期动向 · {m.recent.date.slice(5)}</small>{m.recent.view}</blockquote>
      : m.said[0] ? <blockquote><small>公开语录</small>{m.said[0]}</blockquote> : null}
    <ul>{m.card.tags.map(t => <li key={t}>{t}</li>)}</ul>
  </Link>;
}

export function Hall({ hall, mine }: { hall: HallData; mine?: ReactNode }) {
  const navigate = useNavigate();
  const people = useMemo(() => new Map(hall.mentors.map(m => [m.id, m])), [hall.mentors]);
  const ask = useCallback((symbol: string) => navigate(tableHref(symbol)), [navigate]);
  const hot = hall.mentors.filter(m => m.card.tier === 'hot'), classic = hall.mentors.filter(m => m.card.tier !== 'hot');
  return <div className="mx-page">
    <Stage hall={hall}/>
    <div className="mx-askbar"><div><h2>拿一只票来问</h2><p>挑一位游资，听他按自己的打法怎么说</p></div><AskStock onPick={ask}/></div>
    {hall.table.length > 0 && <Section title="大家都在盯" note={`${hall.table[0]!.date.slice(5)} ${hall.table[0]!.takes[0]!.slot} · 同一只票，各看各的`}>
      <div className="mx-consults">{hall.table.map(s => <Consult key={s.symbol} stock={s} people={people}/>)}</div>
    </Section>}
    {hot.length > 0 && <Section title="当红" note={`${hot.length} 位，这两年还在场上`}><div className="mx-cards" data-hot>{hot.map(m => <Person key={m.id} m={m}/>)}</div></Section>}
    <Section title="经典" note={`${classic.length} 位，留下了完整打法的老一辈`}><div className="mx-cards">{classic.map(m => <Person key={m.id} m={m}/>)}</div></Section>
    {mine}
    <p className="mx-foot">名字对应市场上公开发过言的交易者。页面上的看盘、看票和聊天都是 AI 按公开资料模拟，不是本人发言；标着「公开语录」的短句照录公开原帖。都不构成投资建议。</p>
  </div>;
}
