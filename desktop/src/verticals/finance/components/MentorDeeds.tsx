import { useRead } from '@/lib/query/useRead';
import { queryKeys } from '@/lib/query/keys';
// 「实际怎么做」：他公开的交割单和持仓截图整理成的逐笔成交、收盘持仓，和当天发言并排看。
// 数据只在这台电脑（.local/mentor-data），按月取；不进 AI。等级 A / B 是核对过的交割单，C 是存疑或由持仓相减推算。
import { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink, Image as ImageIcon, X } from 'lucide-react';
import { isImeComposing } from '../../../core/lib/hotkeys';
import { hallApi, LEVEL_NOTE, stepMonth, visibleTrades, type DeedDay, type DeedMonth, type Deeds, type DeedsMonth, type DeedTrade, type TradeLevel } from '@/lib/mentorHall';
import { InfoTip } from '../review/blocks/InfoTip';
import { DataState } from './ui/DataState';
import { Num } from './ui/Num';
import { StockLink } from './StockLink';
import { Block, Tag } from './mentorParts';

const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const weekday = (date: string) => { const d = new Date(date + 'T00:00:00Z'); return Number.isFinite(d.getTime()) ? weekdays[d.getUTCDay()] : ''; };
const LEVEL_TONE: Record<TradeLevel, 'solid' | 'accent' | 'ghost'> = {A: 'solid', B: 'accent', C: 'ghost'};

function LevelTag({trade}: {trade: DeedTrade}) {
  const label = trade.source === 'inferred' ? '推算' : trade.level;
  return <Tag tone={trade.source==="inferred"?"ghost":LEVEL_TONE[trade.level]} title={(trade.source === 'inferred' ? '由持仓截图相减推算：' : trade.level + ' 级：') + (trade.note ?? LEVEL_NOTE[trade.level])}>{label}</Tag>;
}

/** 顶部：这位人物有多少能核对的实盘记录 */
export function DeedsSummary({deeds,onFilter}: {onFilter?:(source:"deal"|"inferred")=>void;deeds: Extract<Deeds, {available: true}>}) {
  const {totals, span, holdoutFrom} = deeds;
  const total = Math.max(1, totals.byLevel.A + totals.byLevel.B + totals.byLevel.C);
  return <Block title="实盘记录" count={span ? span.from + ' 至 ' + span.to : undefined}
    tip={<InfoTip label="实盘记录说明">从他公开发的交割单和持仓截图里逐行识别，再用当天行情、代码与名称、价×量核对。交割单只计 A、B 级。由持仓截图相减的推算即使为 B 级也不计入核对成交，C 级存疑。{holdoutFrom ? `${holdoutFrom} 之后的记录没进人格档案，留给盲测。` : ''}{deeds.rawImages === false && ' 这里是公开版本：成交、持仓和当天发言的摘录，每条发言附原帖链接。交割单和持仓截图的原图只在资料包里。'}</InfoTip>}>
    <dl className="mh-tally mh-pad mh-deeds-tally">
      <div><dt>原始记录</dt><dd className="num">{totals.trades}<small> 条</small></dd><dd className="mh-metric-delta">交割单 {totals.deal} · 推算 {totals.inferred}</dd></div>
      <div><dt>有交割单的交易日</dt><dd className="num">{totals.dealDays}<small> 天</small></dd><dd className="mh-metric-delta">交割单 A、B 级</dd></div>
      <div><dt>持仓截图</dt><dd className="num">{totals.snapshotDays}<small> 天</small></dd><dd className="mh-metric-delta">有发言 {totals.postDays} 天</dd></div>
      <div className="mh-deeds-levels"><dt>可信等级</dt>
        <dd className="mh-level-bar" aria-label={`A ${totals.byLevel.A}，B ${totals.byLevel.B}，C ${totals.byLevel.C}`}>
          {(['A', 'B', 'C'] as const).map(l => <i key={l} data-level={l} style={{flexGrow: totals.byLevel[l] / total}} title={`${l} 级 ${totals.byLevel[l]} 笔：${LEVEL_NOTE[l]}`}/>)}
        </dd>
        <dd className="mh-metric-delta num">A {totals.byLevel.A} · B {totals.byLevel.B} · C {totals.byLevel.C}</dd>
      </div>
    </dl>
    {deeds.sourceLevels&&<div className="mh-pad space-y-2">
      <div className="grid gap-2 sm:grid-cols-2">
        {(["deal","inferred"] as const).map(source=>{
          const values=deeds.sourceLevels![source];
          return <button key={source} type="button" className="rounded-md border border-line bg-layer p-2 text-left hover:bg-selected" onClick={()=>onFilter?.(source)}>
            <b>{source==="deal"?"可核对交割单 "+(values.A+values.B)+" 笔":"持仓推算 "+totals.inferred+" 条 · 不计成交"} ↗</b>
            <p className="num text-caption text-3">A {values.A} · B {values.B} · C {values.C}</p>
          </button>;
        })}
      </div>
      <p className="text-caption text-3">成交缺少完整买卖、数量或起始仓位时，不能归因个股盈亏。</p>
    </div>}
  </Block>;
}

/** 月份条：每个月一根柱，高低按核对过的成交笔数；只有发言或推算的月份是浅色短柱 */
export function MonthStrip({months, current, holdoutFrom, onPick}: {months: DeedMonth[]; current: string; holdoutFrom: string | null; onPick: (m: string) => void}) {
  const peak = Math.max(1, ...months.map(m => m.deal));
  const years = [...new Set(months.map(m => m.month.slice(0, 4)))];
  const prev = stepMonth(months, current, -1), next = stepMonth(months, current, 1);
  return <nav className="mh-months" aria-label="按月份看">
    <button type="button" className="mh-month-step" disabled={!prev} onClick={() => prev && onPick(prev)} aria-label="上一个有记录的月份"><ChevronLeft size={14} aria-hidden="true"/></button>
    <div className="mh-month-track">
      {years.map(y => <div key={y} className="mh-month-year">
        <span className="num mh-month-y">{y}</span>
        <div className="mh-month-bars">{months.filter(m => m.month.startsWith(y)).map(m => {
          const h = m.deal ? 30 + 70 * (m.deal / peak) : (m.inferred || m.doubtful) ? 18 : 8;
          const label = `${m.month}：核对过的成交 ${m.deal} 笔，存疑 ${m.doubtful}，推算 ${m.inferred}，持仓截图 ${m.snapshots} 天，发言 ${m.posts} 条`;
          return <button key={m.month} type="button" aria-label={label} title={label} aria-current={m.month === current ? 'date' : undefined}
            data-kind={m.deal ? 'deal' : (m.inferred || m.doubtful) ? 'weak' : 'talk'} data-holdout={holdoutFrom && m.month >= holdoutFrom.slice(0, 7) ? '' : undefined}
            onClick={() => onPick(m.month)}><i style={{height: h + '%'}}/></button>;
        })}</div>
      </div>)}
    </div>
    <button type="button" className="mh-month-step" disabled={!next} onClick={() => next && onPick(next)} aria-label="下一个有记录的月份"><ChevronRight size={14} aria-hidden="true"/></button>
  </nav>;
}

function TradeRow({trade, onImage}: {trade: DeedTrade; onImage: (sha: string) => void}) {
  return <tr data-source={trade.source}>
    <td className="num mh-deed-time">{trade.time ? trade.time.slice(0, 5) : '—'}</td>
    <td>{trade.side ? <Tag tone={trade.side === 'buy' ? 'up' : 'down'}>{trade.side === 'buy' ? '买' : '卖'}</Tag> : <Tag tone="ghost">方向未知</Tag>}</td>
    <td className="mh-deed-stock">{trade.code ? <StockLink code={trade.code} name={trade.name} meta={{name: trade.name, date: trade.date}} className="mh-stock"/> : <span className="mh-stock-plain">{trade.name || '名称未识别'}</span>}
      {trade.code && <span className="num mh-deed-code">{trade.code}</span>}</td>
    <td className="num mh-deed-r">{trade.price == null ? '—' : <Num value={trade.price} digits={trade.price < 10 ? 3 : 2}/>}</td>
    <td className="num mh-deed-r">{trade.qty == null ? '—' : <Num value={trade.qty} digits={0} grouping/>}</td>
    <td className="num mh-deed-r">{trade.amount == null ? '—' : <Num value={trade.amount} digits={0} grouping/>}</td>
    <td><LevelTag trade={trade}/></td>
    <td>{trade.image && <button type="button" className="mh-deed-img" onClick={() => onImage(trade.image!)} aria-label={'看原图：' + trade.name}><ImageIcon size={13} aria-hidden="true"/>原图</button>}</td>
  </tr>;
}

/** 一天：左边他说了什么，右边他做了什么、收盘拿着什么 */
export function DeedDayCard({day, all, onImage}: {day: DeedDay; all: boolean; onImage: (sha: string) => void}) {
  const trades = visibleTrades(day.trades, all);
  const hidden = day.trades.length - trades.length;
  return <section className="mh-deed-day" aria-label={day.date + ' 的实盘记录'}>
    <header className="mh-day-head">
      <p className="mh-day-date"><time className="num" dateTime={day.date}>{day.date}</time><span>{weekday(day.date)}</span></p>
      {day.holdout && <Tag tone="ghost" title="这一段没进人格档案，留给盲测">留出期</Tag>}
      {trades.length > 0 && <span className="num mh-count">{trades.length} 笔</span>}
    </header>
    <div className="mh-deed-cols">
      <div className="mh-deed-said">
        <h4>他说</h4>
        {day.posts.length ? <ul>{day.posts.map((p, i) => <li key={i}>
          <p className="mh-deed-post-meta"><span className="num">{p.time}</span>{p.title && <span className="mh-deed-topic">{p.title}</span>}{p.summaryOnly && <Tag tone="ghost" title="只采到索引里的摘要，没有全文">摘要</Tag>}
            {p.url && <a href={p.url} target="_blank" rel="noreferrer" className="mh-ref" aria-label="打开原帖"><ExternalLink size={11} aria-hidden="true"/>原帖</a>}</p>
          <p className="mh-deed-post">{p.text}</p>
        </li>)}</ul> : <p className="mh-empty">这天没有采到他的发言。</p>}
      </div>
      <div className="mh-deed-did">
        <h4>他做</h4>
        {trades.length ? <table className="mh-deed-table">
          <thead><tr><th>时间</th><th>方向</th><th>股票</th><th className="mh-deed-r">价格</th><th className="mh-deed-r">数量</th><th className="mh-deed-r">金额</th><th>等级</th><th><span className="sr-only">原图</span></th></tr></thead>
          <tbody>{trades.map((t, i) => <TradeRow key={i} trade={t} onImage={onImage}/>)}</tbody>
        </table> : <p className="mh-empty">{hidden ? `只有 ${hidden} 笔存疑或推算的记录，切到「全部」能看到。` : '这天没有成交记录。'}</p>}
        <div className="mh-deed-hold">
          <span className="mh-deed-hold-label">收盘持仓</span>
          {day.holdings === null ? <span className="mh-empty">这天没有持仓截图</span>
            : day.holdings.length === 0 ? <Tag>空仓</Tag>
            : day.holdings.map((h, i) => <span key={i} className="mh-deed-chip">
              {h.code ? <StockLink code={h.code} name={h.name} meta={{name: h.name, date: day.date}} className="mh-stock"/> : <span className="mh-stock-plain">{h.name || '名称未识别'}</span>}
              {h.qty != null && <span className="num">{h.qty.toLocaleString('zh-CN')}</span>}
              {h.image && <button type="button" className="mh-deed-img" onClick={() => onImage(h.image!)} aria-label={'看持仓原图：' + h.name}><ImageIcon size={12} aria-hidden="true"/></button>}
            </span>)}
        </div>
      </div>
    </div>
  </section>;
}

/** 原图：浮层里看，Esc 或点背景关掉 */
function ImageViewer({mentorId, sha, onClose}: {mentorId: string; sha: string; onClose: () => void}) {
  const [src, setSrc] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    hallApi.deedImage(mentorId, sha, controller.signal).then(
      img => { if (!controller.signal.aborted) setSrc(`data:${img.mime};base64,${img.data}`); },
      e => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '原图没读到'); });
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !isImeComposing(e)) onClose(); };
    window.addEventListener('keydown', esc);
    return () => { controller.abort(); window.removeEventListener('keydown', esc); };
  }, [mentorId, sha, onClose]);
  return <div className="mh-viewer" role="dialog" aria-modal="true" aria-label="原图" onClick={onClose}>
    <div className="mh-viewer-body" onClick={e => e.stopPropagation()}>
      <button type="button" className="mh-viewer-close" onClick={onClose} aria-label="关闭原图"><X size={16} aria-hidden="true"/></button>
      {src ? <img src={src} alt="交割单或持仓截图原图"/> : <DataState loading={!error} error={error} errorTitle="原图没读到" skeleton="text" rows={4} className="mh-pad"/>}
    </div>
  </div>;
}

export function MentorDeeds({mentorId}: {mentorId: string}) {
  // 实盘记录和当月明细（kb，只在内存）：换个人物再换回来直接出；没选月份时看记录里的焦点月
  const deedsRead = useRead<Deeds>(queryKeys.kb.any('mentor-deeds', mentorId), signal => hallApi.deeds(mentorId, signal), { fallbackError: '实盘记录没读到' });
  const deeds = deedsRead.data ?? null, error = deedsRead.error;
  const [picked, setMonth] = useState('');
  const month = picked || (deeds?.available && deeds.focus ? deeds.focus : '');
  const pageRead = useRead<DeedsMonth>(queryKeys.kb.any('mentor-deeds-month', mentorId, month), signal => hallApi.deedsMonth(mentorId, month, signal), { enabled: !!month, fallbackError: '这个月没读到' });
  const page = pageRead.data ?? null, pageError = pageRead.error;
  const [all, setAll] = useState(false);
  const [inferred,setInferred]=useState(false);
  const [image, setImage] = useState('');
  const closeImage = useCallback(() => setImage(''), []);

  if (!deeds) return <DataState loading={!error} error={error} errorTitle="实盘记录没读到" onRetry={deedsRead.retry} skeleton="table" rows={5} className="mh-block mh-pad"/>;
  if (!deeds.available) return <DataState status="empty" emptyText="这位人物的交割单和持仓截图还没有加工成表。" className="mh-block mh-pad"/>;
  const days = page?.available ? inferred?page.days.map(d=>({...d,trades:d.trades.filter(t=>t.source==="inferred")})).filter(d=>d.trades.length):page.days : [];
  return <div className="mh-deeds">
    <DeedsSummary deeds={deeds} onFilter={source=>{
      setInferred(source==="inferred");setAll(source==="inferred");
      const anchor=[...deeds.months].reverse().find(m=>m[source]>0);
      if(anchor)setMonth(anchor.month);
    }}/>
    <Block title={month ? month.replace('-', ' 年 ') + ' 月' : '按月份看'} label="逐日记录"
      extra={<div className="mh-switch" role="group" aria-label="显示哪些成交">
        <button type="button" aria-pressed={!all} onClick={() => {setAll(false);setInferred(false);}}>只看交割单</button>
        <button type="button" aria-pressed={inferred} onClick={()=>{setAll(true);setInferred(true);}}>只看推算</button>
        <button type="button" aria-pressed={all&&!inferred} onClick={() => {setAll(true);setInferred(false);}}>全部</button>
      </div>}>
      <MonthStrip months={deeds.months} current={month} holdoutFrom={deeds.holdoutFrom} onPick={setMonth}/>
      {!page ? <DataState loading={!pageError} error={pageError} errorTitle="这个月没读到" onRetry={pageRead.retry} skeleton="table" rows={4} className="mh-pad"/>
        : days.length ? <div className="mh-deed-days">{days.map(d => <DeedDayCard key={d.date} day={d} all={all} onImage={setImage}/>)}</div>
        : <p className="mh-empty mh-pad">{inferred?"这个月没有持仓推算记录。":"这个月没有记录。"}</p>}
    </Block>
    {image && <ImageViewer mentorId={mentorId} sha={image} onClose={closeImage}/>}
  </div>;
}
