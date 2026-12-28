// 看盘：他当天开口第一句、一行要点（态度、对上哪张或还差哪一样、盯着哪几只）、整段话、周期走到哪、盯的票、接下来三种走法、手上的打法对上几张。
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Prose } from '@/components/mentorParts';
import { StockLink } from '@/components/StockLink';
import { aheadOf, attitudeOf, fitLabel, hitText, oneStepAway, SCRIPTS, sentences } from '@/lib/mentorHall';
import { shortModeTitle, type JournalEntry } from '@/lib/mentorJournal';
import { bare, roomHref, tableHref, worldApi, type Room } from '@/lib/mentorWorld';
import { Link } from 'react-router-dom';
import { AttitudeMark, Footnotes, Looking, problem, Section, Spoken, when } from './parts';

/** 一段话按两三句一拍断开，读起来像人在说 */
export function beats(text: string): string[] {
  const out: string[] = [];
  for (const s of sentences(text)) { const last = out.at(-1); if (last && last.length + s.length <= 64) out[out.length - 1] = last + s; else out.push(s); }
  return out;
}

/** 几条短句接成一句：去掉各自的句尾标点再用分号连 */
const clauses = (list: string[]) => list.map(x => x.replace(/[。；;，,]+$/, '')).join('；') + '。';
/** 一张打法下面那句：条件齐的写齐了哪些（模型常在条件齐的卡上再写几条「明天要看的」，那不是差，照实叫「还要看」）；没齐的写差什么 */
const fitNote = (m: JournalEntry['reading']['modes'][number]) =>
  m.fit !== '条件齐' ? (m.lack.length ? '差：' + clauses(m.lack) : clauses(m.have)) : m.have.length ? clauses(m.have) : m.lack.length ? '还要看：' + clauses(m.lack) : '';
/** 预案有时自带「比预期强：」这样的抬头，和小标题重复就去掉 */
const body = (text: string, label: string) => text.startsWith(label) ? text.slice(label.length).replace(/^[：:，,]\s*/, '') : text;

export function Cycle({ room, at }: { room: Room; at: string }) {
  const stages = room.persona.cycle.stages, now = stages.find(s => s.id === at);
  return <div className="mx-cycle"><ol>{stages.map(s => <li key={s.id} aria-current={s.id === at ? 'step' : undefined}>{s.name}</li>)}</ol>
    {now && <p><b>这时候他的做法</b>{now.stance}<span>仓位：{now.position}</span></p>}</div>;
}

export function TodayView({ room, entry }: { room: Room; entry: JournalEntry }) {
  const r = entry.reading, codes = entry.watchCodes ?? {}, ctx = { flagged: new Set(entry.unverified), codes, stocks: r.watch.map(w => w.stock), date: entry.date };
  const p = room.persona, title = (id: string) => shortModeTitle(p.modes.find(m => m.id === id)?.title ?? '');
  // 止损、减仓、空仓等待这类防守的打法单列：它们条件齐了不算「打法对上了」
  const defend = new Set(p.modes.filter(m => m.side === 'defend').map(m => m.id)), attack = r.modes.filter(m => !defend.has(m.modeId));
  // 「差一步」只认真的只差一样的；差两样以上的照实写差几样，要点里说离得最近的那张
  const ready = attack.filter(m => m.fit === '条件齐'), near = attack.find(m => oneStepAway(m) && m.lack.length);
  const far = attack.filter(m => m.fit === '差一步' && !oneStepAway(m)).sort((a, b) => a.lack.length - b.lack.length)[0];
  const live = r.modes.filter(m => m.fit !== '不适用'), idle = r.modes.filter(m => m.fit === '不适用');
  return <>
    <article className="mx-today">
      <p className="mx-open"><Spoken text={r.line ?? r.core}/></p>
      <div className="mx-gist" aria-label="一行要点"><AttitudeMark value={attitudeOf(r, defend)}/>
        {ready.length > 0 ? <span><b>对上</b>{ready.map(m => title(m.modeId)).join('、')}</span> : near ? <span><b>在等</b>{bare(near.lack[0]!)}</span>
          : far ? <span><b>最近的</b>{title(far.modeId)}还差 {far.lack.length} 样</span> : null}
        {r.watch.length > 0 && <span><b>盯着</b>{r.watch.map(w => codes[w.stock] ? <Link key={w.stock} to={roomHref(p.id, 'stock', { symbol: codes[w.stock]! })} title={`请${p.name}细看这只票`}>{w.stock}</Link> : <i key={w.stock}>{w.stock}</i>)}</span>}</div>
      <div className="mx-today-cols">
        <div className="mx-today-main"><div className="mx-prose">{beats(r.journal).map((b, i) => <p key={i}><Prose text={b} ctx={ctx}/></p>)}{r.review && <p className="mx-review"><b>上次说的</b>{r.reviewHit && <i data-hit={r.reviewHit}>{hitText(r.reviewHit)}</i>}<Prose text={r.review} ctx={ctx}/></p>}</div>
    {r.watch.length > 0 && <Section title="他盯着的票"><div className="mx-watch">{r.watch.map(w => <article key={w.stock}>
      <header>{codes[w.stock] ? <StockLink code={codes[w.stock]!} name={w.stock} meta={{ name: w.stock, date: entry.date }}/> : <b>{w.stock}</b>}
        {codes[w.stock] && <span><Link to={roomHref(p.id, 'stock', { symbol: codes[w.stock]! })} className="mx-more">请他细看</Link><Link to={tableHref(codes[w.stock]!)} className="mx-more">大家怎么看</Link></span>}</header>
      <p>{w.why}</p><dl><dt>要看到</dt><dd>{w.need}</dd><dt>就划掉</dt><dd>{w.drop}</dd></dl></article>)}</div></Section>}</div>
        <aside><Cycle room={room} at={r.stageId}/><p className="mx-why"><Prose text={r.stageWhy} ctx={ctx}/></p>
          <ul className="mx-fits">{live.map(m => <li key={m.modeId} data-fit={m.fit === '差一步' && !oneStepAway(m) ? '差几样' : m.fit}><b>{title(m.modeId)}{defend.has(m.modeId) && <i>防守</i>}</b><span>{fitLabel(m)}</span><p>{fitNote(m)}</p></li>)}
            {idle.length > 0 && <li data-fit="不适用"><b>今天用不上</b><span>{idle.length} 张</span><p>{idle.map(m => title(m.modeId)).filter(Boolean).join('、')}</p></li>}</ul></aside>
      </div>
    </article>
    <Section title={aheadOf(entry.slot, entry.date) + '三种走法'}><div className="mx-scripts">{SCRIPTS.map(s => <div key={s.key} data-tone={s.tone}><h3>{s.label}</h3><p><Prose text={body(r.plan[s.key], s.label)} ctx={ctx}/></p></div>)}</div>
      <p className="mx-avoid"><b>不碰</b><Prose text={r.avoid} ctx={ctx}/></p></Section>
    <Footnotes unverified={entry.unverified} gaps={entry.gaps}/>
  </>;
}

export function RealWords({ room }: { room: Room }) {
  const { now, voice } = room.persona, links = room.sources?.links ?? {};
  const url = (refs: number[]) => refs.map(n => links[String(n)]).find(l => l && /^https?:/.test(l.url))?.url;
  if (!now.length && !voice.lines.length) return null;
  return <Section title="档案里的真话真事" note="这一块不是模拟，都有公开出处">
    <div className="mx-real">
      {now.length > 0 && <ol className="mx-now">{[...now].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8).map((n, i) => { const href = url(n.refs); return <li key={i}><time className="num">{n.date}</time><p>{n.view}{href && <a href={href} target="_blank" rel="noreferrer">出处</a>}</p></li>; })}</ol>}
      {voice.lines.length > 0 && <div className="mx-quotes"><h3>公开语录</h3>{voice.lines.map((l, i) => { const href = url(l.refs); return href ? <a key={i} href={href} target="_blank" rel="noreferrer">「{l.text}」</a> : <span key={i}>「{l.text}」</span>; })}</div>}
    </div></Section>;
}

export function TodayDesk({ room, date, onDate, roomKey }: { room: Room; date: string; onDate: (d: string) => void; roomKey: readonly unknown[] }) {
  const client = useQueryClient(), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const { persona, entry } = room;
  async function write() {
    setBusy(true); setError('');
    try { const done = await worldApi.write(persona.id, date, !!entry); await client.invalidateQueries({ queryKey: roomKey }); if (!date && entry && done.entry.date !== entry.date) onDate(''); }
    catch (e) { setError(problem(e)); } finally { setBusy(false); }
  }
  return <>
    <div className="mx-bar">{entry ? <span>{when(entry)}看的盘</span> : <span>{date ? date.slice(5) + ' 没有他的看盘' : '他还没看过盘'}</span>}
      {room.dates.length > 1 && <label>翻到<select value={entry?.date ?? ''} onChange={e => onDate(e.target.value === room.dates[0] ? '' : e.target.value)}>{!entry && <option value="">选一天</option>}{room.dates.map(d => <option key={d} value={d}>{d}</option>)}</select></label>}
      <button type="button" className="mx-btn" disabled={busy} onClick={() => void write()}>{entry ? '请他再看一遍' : '请他现在看一眼'}</button></div>
    {error && <p className="mx-err" role="alert">{error}</p>}
    {busy ? <Looking name={persona.name} steps={['先看整个盘面', '周期走到哪', '手上的打法对上几张', '挑几只票盯着', '想好接下来三种走法']}/> : entry ? <TodayView room={room} entry={entry}/>
      : <p className="mx-blank">他还没看过这个盘。点「请他现在看一眼」，用你接入的 AI 按他的档案和当天公开行情写一篇。</p>}
    <RealWords room={room}/>
  </>;
}
