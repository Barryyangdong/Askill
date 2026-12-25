// 他看完一只票的样子：这票对不对他的路和它在他眼里的身份、一句话、他这会儿对大盘的态度、看完之后这票怎么走的、
// K 线上圈出来的地方、按他的顺序一步步看（只看票自己的那几步）、对上哪张打法、等什么和什么时候划掉。
import { useEffect, useRef, useState } from 'react';
import { StockLink } from '@/components/StockLink';
import { signClass } from '@/components/ui/numFormat';
import { Prose } from '@/components/mentorParts';
import { shortModeTitle } from '@/lib/mentorJournal';
import type { StockTakeEntry, TakeBar } from '@/lib/mentorWorld';
import { AfterNote, AppetiteMark, Footnotes, Spoken, StanceNote, when } from './parts';

export function MarkedChart({ bars, marks }: { bars: TakeBar[]; marks: { date: string; note: string }[] }) {
  const box = useRef<HTMLDivElement>(null), [width, setWidth] = useState(760), [on, setOn] = useState<number | null>(null);
  useEffect(() => {
    if (!box.current) return;
    const watch = new ResizeObserver(([e]) => setWidth(Math.max(280, Math.round(e!.contentRect.width))));
    watch.observe(box.current);
    return () => watch.disconnect();
  }, []);
  const shown = bars.slice(-Math.min(bars.length, width < 520 ? 34 : 60));
  if (shown.length < 2) return null;
  const top = 30, priceH = 196, volTop = top + priceH + 10, volH = 34, H = volTop + volH + 18, right = 46, step = (width - right) / shown.length, body = Math.max(2, step * .62);
  const hi = Math.max(...shown.map(b => b.high)), lo = Math.min(...shown.map(b => b.low)), y = (v: number) => top + (hi - v) / (hi - lo || 1) * priceH;
  const peak = Math.max(1, ...shown.map(b => b.volume ?? 0)), x = (i: number) => i * step + step / 2;
  const pins = marks.map((m, n) => ({ ...m, n: n + 1, i: shown.findIndex(b => b.date === m.date) })).filter(p => p.i >= 0);
  return <div className="mx-chart" ref={box}>
    <svg width={width} height={H} role="img" aria-label={`近 ${shown.length} 个交易日日 K，圈出 ${pins.length} 处`}>
      {[hi, (hi + lo) / 2, lo].map(v => <g key={v}><line className="mx-grid" x1="0" x2={width - right} y1={y(v)} y2={y(v)}/><text x={width - right + 6} y={y(v) + 4}>{v.toFixed(2)}</text></g>)}
      {shown.map((b, i) => { const up = b.close >= b.open, hot = on !== null && pins[on]?.i === i;
        return <g key={b.date} className={up ? 'mx-up' : 'mx-down'} data-hot={hot || undefined} data-fade={on !== null && !hot ? '' : undefined}>
          <line x1={x(i)} x2={x(i)} y1={y(b.high)} y2={y(b.low)}/>
          <rect x={x(i) - body / 2} width={body} y={y(Math.max(b.open, b.close))} height={Math.max(1, Math.abs(y(b.open) - y(b.close)))}/>
          {b.volume ? <rect className="mx-vol" x={x(i) - body / 2} width={body} y={volTop + volH * (1 - b.volume / peak)} height={volH * b.volume / peak}/> : null}
        </g>; })}
      {pins.map((p, k) => { const py = Math.max(12, y(shown[p.i]!.high) - 16);
        return <g key={p.date + p.n} className="mx-pin" data-on={on === k || undefined} onMouseEnter={() => setOn(k)} onMouseLeave={() => setOn(null)} style={{ animationDelay: .25 + k * .18 + 's' }}>
          <line x1={x(p.i)} x2={x(p.i)} y1={py + 8} y2={y(shown[p.i]!.high) - 2}/><circle cx={x(p.i)} cy={py} r="9"/><text x={x(p.i)} y={py + 4} textAnchor="middle">{p.n}</text></g>; })}
      <text x="0" y={H - 3}>{shown[0]!.date.slice(5)}</text><text x={width - right} y={H - 3} textAnchor="end">{shown.at(-1)!.date.slice(5)}</text>
    </svg>
    {pins.length > 0 && <ol className="mx-pins">{pins.map((p, k) => <li key={p.date + p.n} data-on={on === k || undefined} onMouseEnter={() => setOn(k)} onMouseLeave={() => setOn(null)}>
      <i>{p.n}</i><time className="num">{p.date.slice(5)}</time>{p.note}</li>)}</ol>}
  </div>;
}

const yi = (n: number) => `${n > 0 ? '+' : ''}${(n / 1e8).toFixed(2)} 亿`;
export function StockTakeView({ entry, modes, name = '他' }: { entry: StockTakeEntry; modes?: { id: string; title: string; side?: 'attack' | 'defend' }[]; name?: string }) {
  const t = entry.take, ctx = { flagged: new Set(entry.unverified), date: entry.date };
  const last = entry.bars.at(-1), prev = entry.bars.at(-2), change = last && prev ? (last.close / prev.close - 1) * 100 : null;
  const title = (id: string) => shortModeTitle(modes?.find(m => m.id === id)?.title ?? '');
  return <article className="mx-take" key={entry.id}>
    <header className="mx-take-head">
      <div><StockLink code={entry.symbol} name={entry.name} meta={{ name: entry.name, date: entry.date }}/><span className="num mx-dim">{entry.symbol}</span>
        {last && <b className={'num ' + signClass(change ?? 0)}>{last.close.toFixed(2)}{change != null && ` ${change > 0 ? '+' : ''}${change.toFixed(2)}%`}</b>}
        <span className="mx-dim">{when(entry)}</span></div>
      <div className="mx-take-verdict">{t.role && <span>{t.role}</span>}<AppetiteMark value={entry.appetite} big/></div>
    </header>
    {entry.question && <p className="mx-asked">你问：{entry.question}</p>}
    <p className="mx-take-line"><Spoken text={t.line}/></p>
    {(entry.stance || entry.after) && <div className="mx-take-side">{entry.stance && <StanceNote name={name} stance={entry.stance}/>}{entry.after && <AfterNote after={entry.after} label="看完之后"/>}</div>}
    <p className="mx-take-talk"><Prose text={t.talk} ctx={ctx}/></p>
    <MarkedChart bars={entry.bars} marks={t.marks}/>
    <ol className="mx-eyes" aria-label="他按自己的顺序看">{t.eyes.map((e, i) => <li key={i} data-ok={e.ok} style={{ animationDelay: .2 + i * .22 + 's' }}>
      <span className="mx-eye-ok">{e.ok}</span><h4>{e.step}</h4><p className="mx-eye-see"><Prose text={e.see} ctx={ctx}/></p><p className="mx-eye-say">{e.say}</p></li>)}</ol>
    <div className="mx-two"><div data-v="want"><h4>他要看到</h4><p><Prose text={t.want} ctx={ctx}/></p></div><div data-v="drop"><h4>看到就划掉</h4><p><Prose text={t.drop} ctx={ctx}/></p></div></div>
    {t.modes.length > 0 && <ul className="mx-fits">{t.modes.map(m => title(m.modeId) && <li key={m.modeId} data-fit={m.fit}><b>{title(m.modeId)}{modes?.find(x => x.id === m.modeId)?.side === 'defend' && <i>防守</i>}</b><span>{m.fit}</span><p>{m.why}</p></li>)}</ul>}
    {t.like && <p className="mx-like"><b>想起以前一笔</b><span className="num">{t.like.date}</span> {t.like.stock}：{t.like.why}</p>}
    {!!entry.ownSeats?.length && <p className="mx-like"><b>市场公认的他的席位上过这只票</b>{entry.ownSeats.slice(0, 3).map(s => `${s.date.slice(5)} ${s.net == null ? '净额没披露' : '净额 ' + yi(s.net)}`).join('；')}。席位归属是市场说法，交易所没有披露。</p>}
    <Footnotes unverified={entry.unverified} gaps={entry.gaps}/>
  </article>;
}
