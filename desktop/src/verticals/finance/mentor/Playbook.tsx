// 他的打法：怎么看票、常用打法、原则和不碰、怎么一步步变过来、说的和做的对不对得上。
import { useState } from 'react';
import { Refs } from '@/components/mentorParts';
import { signatureLabel, SignatureLine, Section } from './parts';
import type { Room } from '@/lib/mentorWorld';

export function Playbook({ room, initialMode, stage, onTrain }: { room: Room; initialMode?: string; stage?: string; onTrain?: (mode: string) => void }) {
  const p = room.persona, links = room.sources?.links;
  const [open, setOpen] = useState(initialMode && p.modes.some(m => m.id === initialMode) ? initialMode : p.modes[0]!.id), [at, setAt] = useState(stage ?? '');
  const mode = p.modes.find(m => m.id === open)!, stageName = (id: string) => p.cycle.stages.find(s => s.id === id)?.name ?? '';
  return <div className="mx-play">
    <div className="mx-portrait"><p>{p.portrait}</p><figure><SignatureLine kind={p.card.signature}/><figcaption>{signatureLabel(p.card.signature)}</figcaption></figure></div>
    <Section title="看一只票，他先看什么"><ol className="mx-steps">{p.look.order.map((o, i) => <li key={o.step}><i className="num">{i + 1}</i><h3>{o.step}{o.scope === 'market' ? <small>看大盘</small> : o.scope === 'self' ? <small>看自己</small> : null}</h3><p>{o.ask}</p><dl><dt>过关</dt><dd>{o.pass}</dd><dt>扭头走</dt><dd>{o.kill}</dd></dl></li>)}</ol>
      <div className="mx-two"><div data-v="want"><h4>一眼喜欢</h4><ul>{p.look.loves.map(l => <li key={l}>{l}</li>)}</ul></div><div data-v="drop"><h4>一眼不碰</h4><ul>{p.look.hates.map(l => <li key={l}>{l}</li>)}</ul></div></div></Section>
    <Section title="行情走到哪，他怎么做" note={p.cycle.note.length < 60 ? p.cycle.note : undefined}><div className="mx-stages">{p.cycle.stages.map(s => <button key={s.id} type="button" aria-pressed={at === s.id} data-now={room.today?.stageId === s.id || undefined} onClick={() => setAt(at === s.id ? '' : s.id)}><h3>{s.name}{room.today?.stageId === s.id && <small>{room.today.date.slice(5)} 他说在这</small>}</h3><p>{s.stance}</p><span>仓位：{s.position}</span></button>)}</div></Section>
    <Section title="常用打法" note={at ? `「${stageName(at)}」用得上的亮着` : `${p.modes.length} 张`}><div className="mx-modes"><nav aria-label="打法">{p.modes.map(m => <button key={m.id} type="button" aria-pressed={m.id === open} data-off={at && !m.stages.includes(at) ? '' : undefined} onClick={() => setOpen(m.id)}>{m.title}{m.side === 'defend' && <i>防守</i>}</button>)}</nav>
      <article key={mode.id}><h3>{mode.title}{mode.side === 'defend' && <i>防守的打法：它用得上，说明他在收手，不算打法对上了</i>}</h3><p className="mx-mode-setup">{mode.setup}</p><dl>{([['选股', mode.pick], ['买点', mode.entry], ['卖点', mode.exit], ['仓位', mode.size], ['失效', mode.invalid]] as const).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        {mode.mistakes.length > 0 && <p className="mx-mistakes"><b>他在这上面吃过的亏</b>{mode.mistakes.join('；')}</p>}
        {mode.cases.length > 0 && <ul className="mx-cases">{mode.cases.map((c, i) => <li key={i}><time className="num">{c.date}</time><b>{c.stock}</b><p>{c.what}</p><p>{c.outcome}</p><Refs refs={c.refs} links={links}/></li>)}</ul>}
        <footer><Refs refs={mode.refs} links={links}/>{onTrain && <button type="button" className="mx-btn" onClick={() => onTrain(mode.id)}>拿历史现场练这一招</button>}</footer></article></div></Section>
    <div className="mx-two mx-rules"><div><h4>他守的原则</h4><ul>{p.principles.map(l => <li key={l.text}>{l.text}</li>)}</ul></div><div><h4>他不做的</h4><ul>{p.taboos.map(l => <li key={l.text}>{l.text}</li>)}</ul></div></div>
    {!!p.behavior?.length && <Section title="说的和做的" note="从公开交割单、席位和实盘记录里数出来的"><div className="mx-behave">{p.behavior.map(b => <article key={b.topic}><h3>{b.topic}</h3><p>{b.observed}</p>{b.conflict && <p className="mx-conflict"><b>对不上的地方</b>{b.conflict}</p>}<small>{b.sample}</small></article>)}</div></Section>}
    {p.evolution.length > 0 && <Section title="怎么一步步变过来的"><ol className="mx-evo">{p.evolution.map(e => <li key={e.period}><b>{e.period}</b><p>{e.change}</p></li>)}</ol></Section>}
    <Section title="这份档案的底子" note={`${p.basis.quotes} 条公开资料，${p.basis.from} 至 ${p.basis.to}`}>
      {p.card.claims.length > 0 && <ul className="mx-claims">{p.card.claims.map(c => <li key={c.text}><span>{c.by}</span>{c.text}</li>)}</ul>}
      {p.card.seats.length > 0 && <p className="mx-dim">市场公认的席位：{p.card.seats.join('、')}。席位归属是市场说法，交易所没有披露。</p>}
      {p.gaps.length > 0 && <details><summary>还不知道的 {p.gaps.length} 件事</summary><ul>{p.gaps.map(g => <li key={g}>{g}</li>)}</ul></details>}</Section>
  </div>;
}
