// 「说过的对不对」：他每天写的三种剧本，和下一个交易日实际发生的事并排。判定只认他第二天手记里点了名的那条，判不了就写待对账。
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { hallApi, ledgerTally, SCRIPTS, type Ledger, type LedgerCell, type LedgerDay } from '@/lib/mentorHall';
import { resolveWatchCodes, writeJournal } from '@/lib/mentorJournal';
import { InfoTip } from '../review/blocks/InfoTip';
import { useLiveQuotes } from '../hooks/useLiveQuotes';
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

function DayRow({day, results, aiReady, busy, onGenerate}: {
  day: LedgerDay; results?: Record<string, WatchResult>; aiReady: boolean; busy?: boolean; onGenerate?: (date: string) => void;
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
        <h4>当天写的三种剧本</h4>
        <ul className="mh-verdicts">{SCRIPTS.map(s => {
          const verdict = next?.verdicts[s.key] ?? '待对账';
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
          {result ? <StockLink code={result.code} name={w.stock} meta={{name: w.stock, date: next?.date ?? day.date}}/> : <span className="mh-stock-plain">{w.stock}</span>}
          {result && result.pct != null && <Num value={result.pct} digits={2} unit="%" signed colorBy="sign"/>}
        </li>;
      })}</ul>
    </div>}
  </section>;
}

export function MentorLedgerView({ledger, results = {}, aiReady, busyDate, error, onGenerate}: {
  ledger: Extract<Ledger, {available: true}>;
  /** 手记日期 → 盯的票在下一交易日的涨跌幅；只有行情时间正好是那天的才有 */
  results?: Record<string, Record<string, WatchResult>>;
  aiReady: boolean; busyDate?: string; error?: string; onGenerate?: (date: string) => void;
}) {
  const tally = ledgerTally(ledger.days);
  return <article className="mh-ledger" aria-label={ledger.persona.name + '说过的对不对'}>
    <section className="mh-hero" aria-label="对账汇总">
      <div className="mh-hero-top">
        <span className="mh-stage-badge">对账 <span className="num">{ledger.days.length}</span> 天</span>
        <SimulatedTag/>
        <InfoTip label="怎么判定">只认他第二天手记的对账里点了名的那条剧本：同一句里既说了是哪条、又说了兑现或落空，才标「应验」「落空」「还在走」。说得含糊或没写，一律「待对账」，程序不替他猜。右边的读数是程序算的，不经过 AI。</InfoTip>
      </div>
      <dl className="mh-tally">
        <div><dt>有剧本应验</dt><dd className="num">{tally.hit}</dd></div>
        <div><dt>剧本落空</dt><dd className="num">{tally.miss}</dd></div>
        <div><dt>还在走</dt><dd className="num">{tally.open}</dd></div>
        <div><dt>待对账</dt><dd className="num">{tally.pending}</dd></div>
      </dl>
      {ledger.marketGap && <p className="mh-warn" role="note">{ledger.marketGap}，下一交易日的读数这次没有。</p>}
      {error && <p className="mh-warn" role="alert">{error}</p>}
    </section>
    {ledger.days.length ? ledger.days.map(day => <DayRow key={day.date} day={day} results={results[day.date]} aiReady={aiReady}
      busy={!!busyDate} onGenerate={onGenerate}/>)
      : <div className="mh-block mh-blank"><p className="mh-blank-title">他还没看过盘，没有可对的账。</p>
        <p className="mh-empty">先到「今天怎么看」让他看一天的盘；下一个交易日收盘后，这里会把他写的三种剧本和实际读数并排。</p></div>}
  </article>;
}

export function MentorLedger({mentorId, aiReady, revision = 0, onWritten}: {mentorId: string; aiReady: boolean; revision?: number; onWritten?: () => void}) {
  const [ledger, setLedger] = useState<Ledger>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [busyDate, setBusyDate] = useState('');
  const [writeError, setWriteError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    hallApi.ledger(mentorId, controller.signal).then(
      data => { if (!controller.signal.aborted) setLedger(data); },
      e => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '对账没读到'); });
    return () => controller.abort();
  }, [mentorId, revision, retry]);

  // 盯的票在下一交易日的结果：只查最近两天的；行情时间不是那一天的不显示
  const days = ledger?.available ? ledger.days : [];
  const recent = useMemo(() => days.filter(d => d.next).slice(0, 2), [days]);
  const names = [...new Set(recent.flatMap(d => d.watch.map(w => w.stock)))].join('\n');
  const [codes, setCodes] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!names) return;
    const controller = new AbortController();
    resolveWatchCodes(names.split('\n'), controller.signal).then(found => { if (!controller.signal.aborted) setCodes(old => ({...old, ...found})); }, () => {});
    return () => controller.abort();
  }, [names]);
  const watchCodes = useMemo(() => names ? names.split('\n').flatMap(n => codes[n] ? [codes[n]!] : []) : [], [names, codes]);
  const live = useLiveQuotes(watchCodes, watchCodes.length > 0);
  const results = useMemo(() => {
    const out: Record<string, Record<string, WatchResult>> = {};
    for (const day of recent) {
      const stamp = day.next!.date.replaceAll('-', '');
      for (const w of day.watch) {
        const code = codes[w.stock], q = code ? live.quotes[code] : undefined;
        if (code && q && (q.quote_time ?? '').replace(/\D/g, '').startsWith(stamp)) (out[day.date] ??= {})[w.stock] = {code, pct: q.change_pct};
      }
    }
    return out;
  }, [recent, codes, live.quotes]);

  async function generate(date: string) {
    if (busyDate) return;
    setBusyDate(date); setWriteError('');
    try { await writeJournal(mentorId, date); setRetry(n => n + 1); onWritten?.(); }
    catch (e) { setWriteError(e instanceof Error ? e.message : '这次没看成，再试一次。'); }
    finally { setBusyDate(''); }
  }

  if (!ledger) return <DataState loading={!error} error={error} errorTitle="对账没读到" onRetry={() => setRetry(n => n + 1)} skeleton="table" rows={5} className="mh-block mh-pad" source="盘面读数"/>;
  if (!ledger.available) return <DataState status="empty" emptyText="这位还没有蒸馏出档案。" className="mh-block mh-pad"/>;
  return <MentorLedgerView ledger={ledger} results={results} aiReady={aiReady} busyDate={busyDate} error={writeError} onGenerate={date => void generate(date)}/>;
}
