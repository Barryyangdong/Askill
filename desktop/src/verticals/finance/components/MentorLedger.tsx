import {beijingText} from "../../../core/lib/beijingTime.ts";
import { useRead } from '@/lib/query/useRead';
import { queryKeys } from '@/lib/query/keys';
// 「说过的对不对」：他每天写的三种剧本，和下一个交易日实际发生的事并排。判定只认他第二天手记里点了名的那条，判不了就写待对账。
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { hallApi, ledgerTally, SCRIPTS, type Ledger, type LedgerCell, type LedgerDay } from '@/lib/mentorHall';
import { resolveWatchCodes, writeJournal } from '@/lib/mentorJournal';
import { InfoTip } from '../review/blocks/InfoTip';
import { useQuery } from '@tanstack/react-query';
import { klineQuery } from '../lib/stockQueries';
import { fmtChange } from '../lib/klineView';
import { signClass } from './ui/numFormat';
import { DataState } from './ui/DataState';
import { Num } from './ui/Num';
import { StockLink } from './StockLink';
import { AttitudeTag, Prose, SimulatedTag, Tag, VerdictTag } from './mentorParts';

const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const weekday = (date: string) => { const d = new Date(date + 'T00:00:00Z'); return Number.isFinite(d.getTime()) ? weekdays[d.getUTCDay()] : ''; };

/** 下一交易日的一格读数：数值 + 相对手记那天的变化；取不到写原因，不显示成 0 */
function Cell({cell}: {cell: LedgerCell}) {
  const digits = cell.unit === '%' ? (cell.key === 'broken_rate' ? 1 : 2) : 0;
  const delta = cell.value != null && cell.prev != null ? cell.value - cell.prev : null;
  return <div className="mh-metric">
    <dt>{cell.label}</dt>
    <dd>{cell.value == null ? <span className="mh-metric-miss" title={cell.why}>没取到</span>
      : <Num value={cell.value} digits={digits} unit={cell.unit} signed={cell.key === 'money_effect'} colorBy={cell.key === 'money_effect' ? 'sign' : 'none'}/>}</dd>
    <dd className="mh-metric-delta num">{cell.value == null ? cell.why ?? '' : delta == null ? '前一日没数' : delta === 0 ? '和前一日持平'
      : `较前一日 ${delta > 0 ? '+' : ''}${delta.toFixed(digits)}${cell.unit === '%' ? '点' : cell.unit}`}</dd>
  </div>;
}

export interface WatchResult { code: string; pct: number | null }

function WatchClose({code,date}:{code:string;date:string}){
  const read=useQuery({...klineQuery.options({symbol:code,adjust:"none",period:"day"}),retry:false});
  const series=read.data?.ok?read.data.view.series:null;
  const change=series?.change[series.dates.indexOf(date)];
  if(change==null)return <span className="text-3">{read.isFetching?"核对中":"缺当日收盘价"}</span>;
  return <span className={"num "+signClass(change)} title={date+" · 不复权日线"}>{date.slice(5)} {fmtChange(change)}</span>;
}
function WatchEvidence({stock,code,date,settled}:{stock:string;code?:string;date:string;settled:boolean}){
  const [open,setOpen]=useState(false);
  const resolved=useQuery({queryKey:queryKeys.market.panel("mentor-stock",stock),queryFn:({signal})=>resolveWatchCodes([stock],signal),enabled:open&&!code,retry:false});
  const symbol=code||resolved.data?.[stock];
  return <>
    {symbol?<StockLink code={symbol} name={stock} meta={{name:stock,date}}/>:<span className="mh-stock-plain">{stock}</span>}
    {settled?<button type="button" className="mh-text-button" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?"收起":"核对次日"}</button>:<small>未定稿</small>}
    {open&&symbol&&<><small>{code?"原稿":"现名匹配 · 待核"} {symbol}</small><WatchClose code={symbol} date={date}/></>}
    {open&&!symbol&&<small>{resolved.isFetching?"核对中":"代码未确认"}</small>}
  </>;
}

function Original({mentorId,date,id}:{mentorId:string;date:string;id:string}){
  const [open,setOpen]=useState(false);
  const read=useRead(queryKeys.own.any("mentor-original",mentorId,date,id),signal=>hallApi.original(mentorId,date,id,signal),{enabled:open});
  return <div className="my-1 text-caption">
    <button className="mh-text-button" type="button" onClick={()=>setOpen(!open)} aria-expanded={open}>{open?"收起":"核对"}原稿 · {id.slice(0,8)}</button>
    {open&&(read.data?<div className="rounded-md bg-layer p-2"><time className="num">{beijingText(read.data.generatedAt,"datetime")}</time>
      <Prose text={read.data.reading.journal}/><p className="text-3">{read.data.gaps.join(" · ")}</p></div>:
      <DataState loading={!read.error} error={read.error} onRetry={read.retry} skeleton="text"/>)}
  </div>;
}

function DayRow({mentorId,day, results, aiReady, busy, onGenerate}: {
  mentorId?:string; day: LedgerDay; results?: Record<string, WatchResult>; aiReady: boolean; busy?: boolean; onGenerate?: (date: string) => void;
}) {
  const next = day.next;
  return <section className="mh-day" aria-label={day.date + ' 的对账'}>
    <header className="mh-day-head">
      <p className="mh-day-date"><time className="num" dateTime={day.date}>{day.date}</time><span>{weekday(day.date)}</span></p>
      <span className="mh-tag" data-tone="plain" title="他当天的周期定性">{day.stageName || '档案里没有这个阶段'}</span>
      <AttitudeTag attitude={day.attitude}/>
      <p className="mh-day-core"><Prose text={day.core}/></p>
    </header>
    <div className="mh-day-cols">
      <div className="mh-day-said">
        {day.entryId&&mentorId&&<div className="text-caption text-3">AI 模拟 · {day.slot} · v{day.version}/{day.versions}
          <Original mentorId={mentorId} date={day.date} id={day.entryId}/></div>}
        <h4>当天写的三种剧本</h4>
        <ul className="mh-verdicts">{SCRIPTS.map(s => {
          const verdict = next?.eligible===false||!next?.settled?'待对账':next?.verdicts[s.key] ?? '待对账';
          return <li key={s.key} data-tone={s.tone} data-verdict={verdict}>
            <p className="mh-verdict-head"><span className="mh-tag" data-tone={s.tone === 'flat' ? 'plain' : s.tone}>{s.label}</span><VerdictTag verdict={verdict}/></p>
            <p><Prose text={day.plan[s.key]}/></p>
          </li>;
        })}</ul>
      </div>
      <div className="mh-day-real">
        {next ? <>
          <h4>下一交易日 <time className="num" dateTime={next.date}>{next.date}</time> {weekday(next.date)} 实际{next.settled === false && <Tag tone="warn">盘中，未定稿</Tag>}</h4>
          <dl className="mh-metrics">{next.readings.map(cell => <Cell key={cell.key} cell={cell}/>)}</dl>
          {next.exclusion&&<p className="text-caption text-3">{next.exclusion} · 未计入 AI 自评</p>}
          {next.entryId&&mentorId&&<Original mentorId={mentorId} date={next.date} id={next.entryId}/>}
          {next.journal ? <div className="mh-next-journal">
            <p className="mh-next-stage"><span className="mh-tag" data-tone="plain">他第二天的定性</span><span>{next.journal.stageName}</span></p>
            {next.journal.review
              ? <div className="mh-kv"><span className="mh-tag" data-tone="accent">他自己的对账</span><p><Prose text={next.journal.review}/></p></div>
              : <p className="mh-empty">他第二天的手记里没写对账，剧本只能留待对账。</p>}
          </div> : <div className="mh-next-journal">
            <p className="mh-empty">他第二天还没看盘，所以没有对账；上面是程序算的实际读数。</p>
            {onGenerate && (aiReady
              ? <button type="button" className="mentor-button" disabled={busy} onClick={() => onGenerate(next.date)}>让他看 {next.date.slice(5)} 的盘并对账</button>
              : <span className="mh-setup"><Link className="link" to="/settings">接入 AI</Link> 后可以让他补上这一天。</span>)}
          </div>}
        </> : <>
          <h4>下一交易日实际</h4>
          <p className="mh-empty mh-wait">{day.nextWhy ?? '还没有下一交易日的盘面'}。</p>
        </>}
      </div>
    </div>
    {!!day.watch.length && <div className="mh-day-watch">
      <h4>当天盯的票{results && Object.keys(results).length > 0 && next ? <span className="mh-day-watch-note num">{next.date.slice(5)} 涨跌幅</span> : null}</h4>
      <ul>{day.watch.map(w => {
        const result = results?.[w.stock];
        return <li key={w.stock} title={`要看到：${w.need}\n就划掉：${w.drop}`}>
          {result ? <StockLink code={result.code} name={w.stock} meta={{name: w.stock, date: next?.date ?? day.date}}/> : next&&mentorId?<WatchEvidence stock={w.stock} code={w.code} date={next.date} settled={!!next.settled}/>:<span className="mh-stock-plain">{w.stock}</span>}
          {result && result.pct != null && <Num value={result.pct} digits={2} unit="%" signed colorBy="sign"/>}
        </li>;
      })}</ul>
    </div>}
  </section>;
}

export function MentorLedgerView({mentorId,ledger, results = {}, aiReady, busyDate, error, onGenerate}: {
  mentorId?:string; ledger: Extract<Ledger, {available: true}>;
  /** 手记日期 → 盯的票在下一交易日的涨跌幅；只有行情时间正好是那天的才有 */
  results?: Record<string, Record<string, WatchResult>>;
  aiReady: boolean; busyDate?: string; error?: string; onGenerate?: (date: string) => void;
}) {
  const tally = ledgerTally(ledger.days), judged = tally.asExpected + tally.better + tally.worse + tally.none;
  return <article className="mh-ledger" aria-label={ledger.persona.name + '说过的对不对'}>
    <section className="mh-hero" aria-label="对账汇总">
      <div className="mh-hero-top">
        <span className="mh-stage-badge">对账 <span className="num">{ledger.days.length}</span> 天</span>
        <SimulatedTag/>
        <span className="text-caption text-2">AI 手记自评 · 不代表战绩。次日市场读数由程序核对。</span>
        <InfoTip label="怎么判定">他每天收盘写三套剧本。第二天的手记里他自己交代实际走的是哪一套（AI 自评，不是程序判的）：走到的那套标「应验」，另两套标「没走这套」，三套都没对上才标「落空」。更早的手记没有这一项，只认他第二天手记的对账里点了名的那条剧本，说得含糊或没写一律「待对账」，程序不替他猜。右边的读数是程序算的，不经过 AI。</InfoTip>
      </div>
      {judged > 0 ? <>
        <p className="mh-tally-note">第二天实际走的是他写的哪一套{tally.pending > 0 && <span>（<span className="num">{tally.pending}</span> 天待对账）</span>}</p>
        <dl className="mh-tally">
          <div><dt>和预期一样</dt><dd className="num">{tally.asExpected}</dd></div>
          <div><dt>比预期强</dt><dd className="num">{tally.better}</dd></div>
          <div><dt>比预期弱</dt><dd className="num">{tally.worse}</dd></div>
          <div><dt>三套都没对上</dt><dd className="num">{tally.none}</dd></div>
        </dl>
      </> : ledger.days.length > 0 && <p className="mh-tally-note">这 <span className="num">{ledger.days.length}</span> 天都还待对账：手记里没直接交代第二天走的是哪一套。下面逐天看他自己的对账原话和程序算的实际读数。</p>}
      {ledger.marketGap && <p className="mh-warn" role="note">{ledger.marketGap}，下一交易日的读数这次没有。</p>}
      {error && <p className="mh-warn" role="alert">{error}</p>}
    </section>
    {ledger.days.length ? ledger.days.map(day => <DayRow mentorId={mentorId} key={day.date} day={day} results={results[day.date]} aiReady={aiReady}
      busy={!!busyDate} onGenerate={onGenerate}/>)
      : <div className="mh-block mh-blank"><p className="mh-blank-title">他还没看过盘，没有可对的账。</p>
        <p className="mh-empty">先到「今天怎么看」让他看一天的盘；下一个交易日收盘后，这里会把他写的三种剧本和实际读数并排。</p></div>}
  </article>;
}

export function MentorLedger({mentorId, aiReady, revision = 0, onWritten}: {mentorId: string; aiReady: boolean; revision?: number; onWritten?: () => void}) {
  // 对账（kb，只在内存）：写过手记（revision 变了）重取
  const { data: ledger, error, retry } = useRead<Ledger>(queryKeys.kb.any('mentor-ledger', mentorId), signal => hallApi.ledger(mentorId, signal), { revision, fallbackError: '对账没读到' });
  const [busyDate, setBusyDate] = useState('');
  const [writeError, setWriteError] = useState('');

  async function generate(date: string) {
    if (busyDate) return;
    setBusyDate(date); setWriteError('');
    try { await writeJournal(mentorId, date); retry(); onWritten?.(); }
    catch (e) { setWriteError(e instanceof Error ? e.message : '这次没看成，再试一次。'); }
    finally { setBusyDate(''); }
  }

  if (!ledger) return <DataState loading={!error} error={error} errorTitle="对账没读到" onRetry={() => retry()} skeleton="table" rows={5} className="mh-block mh-pad" source="盘面读数"/>;
  if (!ledger.available) return <DataState status="empty" emptyText="这位还没有蒸馏出档案。" className="mh-block mh-pad"/>;
  return <MentorLedgerView ledger={ledger} mentorId={mentorId} aiReady={aiReady} busyDate={busyDate} error={writeError} onGenerate={date => void generate(date)}/>;
}
