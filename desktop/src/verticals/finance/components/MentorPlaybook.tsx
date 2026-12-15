import type { MarketWindow, MarketWindowDay, MentorPlaybook, RuleSource } from '@/lib/mentorPlaybook';
import { ArchiveLink } from './MentorArchive';
import './mentorPlaybook.css';

const statusLabel={tested:'有一致样本',candidate:'待验证',contested:'有分歧'};
const roleLabel={principle:'判断依据',action:'披露的做法',mistake:'本人反省',counter:'相反材料'};
const resultLabel={supported:'与后来披露一致',counter:'与后来披露不一致',unknown:'证据不足'};
function Sources({items}:{items:RuleSource[]}) {
  return <div className="mp-sources">{items.map((s,i)=><div key={s.url+s.date+i}>
    <small>{s.date} · {roleLabel[s.role]}</small><p>{s.text}</p>
    {/^https?:\/\//i.test(s.url) && <a href={s.url} target="_blank" rel="noreferrer">{s.title || '查看原帖'} ↗</a>}
    <ArchiveLink path={s.archivePath}/>
  </div>)}</div>;
}
export function PlaybookPanel({book,compact=false}:{book?:MentorPlaybook;compact?:boolean}) {
  if (!book || (compact && !book.rules.length && !book.episodes.length)) return null;
  const content=<>
    {!book.rules.length && <p className="mentor-note">这位人物在当前资料截止时没有可用的打法规则。</p>}
    {book.rules.map(r=><details key={r.id} className="mp-rule">
      <summary><span>{r.title}</span><small data-status={r.status}>{statusLabel[r.status]}</small></summary>
      <p className="mentor-note num">留出样本 · 一致 {r.checks.filter(c=>c.result==="supported").length} · 相反 {r.checks.filter(c=>c.result==="counter").length} · 证据不足 {r.checks.filter(c=>c.result==="unknown").length}</p>
      <p className="mp-question">{r.question}</p><p>{r.logic}</p>
      <dl><dt>何时适用</dt><dd>{r.window.label}</dd><dt>判断边界</dt><dd>{r.limits}</dd></dl>
      {!!r.sources.length && <details><summary>提炼依据 · {r.sources.length} 条记录</summary><Sources items={r.sources}/></details>}
      {!!r.checks.length && <details><summary>查看历史检验 · {r.checks.length} 例</summary>
        <p className="mentor-note">这些案例来自规则提炼样本之后的历史记录，只核对人物行为。未披露的部分无法计数，不能换算成胜率或收益。</p>
        {r.checks.map((c,i)=><div className="mp-check" key={c.date+i}><strong>{c.date}</strong><p>{c.question}</p>
          <p>按规则推演　{c.expected}</p><details><summary>揭晓当时记录</summary>
            <p>{resultLabel[c.result]} · {c.observed}</p><Sources items={c.sources}/></details></div>)}</details>}
    </details>)}
    {book.episodes.map(e=><details className="mp-rule" key={e.id}><summary>{e.title}</summary><p>{e.summary}</p><Sources items={e.sources}/></details>)}
  </>;
  return compact ? <details className="mentor-card mp-manual"><summary>核对人物打法手册 · {book.rules.length ? book.rules.length+' 条方法' : book.episodes.length+' 段资料'}</summary>{content}</details>
    : <section className="mentor-card mp-manual"><h2>人物打法手册</h2>{content}</section>;
}
const value=(n:number|null)=>n==null?'缺记录':n.toFixed(2)+'%';
function WindowRows({days,label}:{days:MarketWindowDay[];label:string}) {
  return <table><caption>{label}</caption><thead><tr><th>交易日</th><th>昨日涨停股涨幅中位数</th><th>首板晋级率</th><th>炸板率</th></tr></thead>
    <tbody>{days.map(d=><tr key={d.date}><th scope="row">{d.date}</th><td>{value(d.feedback)}</td><td>{value(d.promotion)}</td><td>{value(d.broken)}</td></tr>)}</tbody></table>;
}
export function MarketWindowPanel({data}:{data?:MarketWindow}) {
  if (!data) return null;
  return <details className="mentor-card mp-window"><summary>逐日核对盘面 · 近三个交易日</summary>
    {data.note && <p className="mentor-note">{data.note}</p>}
    {!!data.current.length && <div className="mp-scroll"><WindowRows days={data.current} label="本次盘面"/></div>}
    {data.comparison && <><div className="mp-scroll"><WindowRows days={data.comparison.days} label={data.comparison.matched?'逐日读数接近的历史窗口':'收盘接近、过程有差异的历史窗口'}/></div><p>{data.comparison.reason}</p></>}
    {!!data.current.length && <details><summary>比较口径与取数时间</summary><p>取有定稿的连续交易日，两组日期互不重叠。昨日涨停股涨幅中位数的差距限于 2 个百分点，首板晋级率和炸板率各限于 15 个百分点。三天都满足且各指标的两次变化方向一致，才列为逐日接近。</p>
      {[...(data.comparison?.days ?? []),...data.current].map(d=><p key={d.date}>{d.date} · 定稿取自 {d.acquiredAt}</p>)}</details>}
    {!!data.themes.length && <details><summary>各题材逐日表现</summary>
      {data.themes.map(t=><div className="mp-scroll" key={t.name}><table><caption>{t.name}</caption><thead><tr><th>交易日</th><th>涨停</th><th>首板</th><th>昨日涨停中续板</th></tr></thead>
        <tbody>{t.days.map(d=><tr key={d.date}><th scope="row">{d.date}</th><td>{d.limitUp ?? '缺记录'}</td><td>{d.firstBoards ?? '缺记录'}</td>
          <td>{d.previous==null || d.continued==null?'缺记录':d.continued+' / '+d.previous}</td></tr>)}</tbody></table></div>)}</details>}
  </details>;
}
