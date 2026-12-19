import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useOpenReport } from "./runDesk";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { fmtPct, LOW_SAMPLE_N, tacticsApi, toneOf, type RunRecord } from "@/lib/tactics";
import { reportTarget } from "./studio";
import { ReturnChart } from "./ReturnChart";
import { ReturnRanking } from "./ReturnRanking";
import { dayLots, formatPoints, type ReturnPath, type ReturnPoint } from "./returnPath";
import "./returnOverview.css";

const Ranking = memo(ReturnRanking);
const pct = (v: number | null) => v == null ? "—" : formatPoints(v) + "%";
const exposure = (d: ReturnPoint) => fmtPct(Math.max(0, 100 - d.cash_pct), 1);
const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ block: "start" });

function LegacyRun({ record }: { record: RunRecord }) {
  const open = useOpenReport();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const rerun = async () => {
    setBusy(true);
    setError("");
    try {
      const result = await tacticsApi.run(reportTarget(record), {
        ...record.settings, range: record.range ?? record.settings.range,
        execution: record.settings.execution ?? "strict",
      });
      if (active.current) open(result.run_id,{started:result.status==="running"});
    } catch (e) {
      if (active.current) setError(e instanceof Error ? e.message : "回测未启动");
    } finally {
      if (active.current) setBusy(false);
    }
  };
  return <section className="panel flex flex-wrap items-center gap-3 p-3 text-caption text-2">
    <span>旧报告只保存了样本统计，无法还原区间总收益。</span>
    {!record.forward && <>
      <Button size="sm" loading={busy} disabled={busy} onClick={rerun}>按原区间重新回测</Button>
      <span className="text-3">使用当前行情数据生成新报告，保留原记录。</span>
    </>}
    {error && <p role="alert" className="text-warn">{error}</p>}
  </section>;
}

function drawdownDates(points: ReturnPoint[]) {
  let peak = points[0]!, start = peak, end = peak;
  for (const day of points) {
    if (day.nav >= peak.nav) peak = day;
    if (day.drawdown_pct < end.drawdown_pct) { start = peak; end = day; }
  }
  const date = (s: string) => start.date.slice(0,4) === end.date.slice(0,4) ? s.slice(5) : s.slice(2);
  return end.drawdown_pct < 0 ? date(start.date) + " → " + date(end.date) : "区间内无回撤";
}

function Performance({ path, hide }: { path: ReturnPath; hide?: boolean }) {
  const end = path.points[path.points.length - 1]!;
  const dd = path.max_drawdown_pct == null ? null : -path.max_drawdown_pct;
  const limit = 100 / path.hold_days;
  return <section className="panel tro-performance" aria-label="区间收益">
    <dl className="tro-metrics num">
      <div><dt>累计收益率</dt><dd className={toneOf(path.return_pct)}>{pct(path.return_pct)}</dd>
        <dd>{hide ? "净值 ••••" : <>净值 1.00 → {end.nav.toFixed(4)}</>}</dd></div>
      <div><dt>最大回撤</dt><dd className={toneOf(dd)}>{fmtPct(dd)}</dd><dd>{drawdownDates(path.points)}</dd></div>
      <div><dt>买入笔数</dt><dd>{path.trades.length}</dd><dd>已平仓 {path.closed} · 持有 {end.holdings}</dd></div>
      <div><dt>平仓胜率</dt><dd>{fmtPct(path.win_rate, 1)}</dd>
        <dd>{!path.closed ? "暂无平仓" : path.closed < LOW_SAMPLE_N ? <span className="text-warn">不足 {LOW_SAMPLE_N} 笔</span> : "盈利笔数占比"}</dd></div>
      <div><dt>单笔平均收益</dt><dd className={toneOf(path.avg_return_pct)}>{pct(path.avg_return_pct)}</dd><dd>仅已平仓 · 等权</dd></div>
      <div><dt>平均仓位</dt><dd>{fmtPct(path.avg_position_pct, 1)}</dd><dd>期末仓位 {exposure(end)}</dd></div>
    </dl>
    <div className="tro-notes">
      <details>
        <summary>净值计算规则 · 每日新开仓上限 {fmtPct(limit, Number.isInteger(limit) ? 0 : 2)} · 含费用及滑点</summary>
        <p>初始净值 1.00。每日从昨收净值中最多划出 1/{path.hold_days}（默认持有上限 {path.hold_days} 日），以可用现金为限，在当日待买委托间等分。未成交份额留作现金，卖出资金次日可用。</p>
        <p>按比例模拟，不设本金、整手或最低佣金限制。每日净值为现金与持仓收盘市值之和，总收益率 =（期末净值 ÷ 初始净值 − 1）× 100%。区间末仍持有的股票计入浮动盈亏。</p>
        <p>每天收盘时，持仓市值占净值的比例就是当日仓位。{path.avg_position_pct == null ? "这份报告未记录平均仓位。" : "平均仓位按全部交易日计算，包含空仓日。"}期末仓位取最后一个交易日的值。</p>
      </details>
      <nav aria-label="回测报告快捷导航">
        <button type="button" onClick={() => jump("return-trades")}>逐笔交易</button>
        <button type="button" onClick={() => jump("return-study")}>样本研究</button>
        <button type="button" onClick={() => jump("tactic-samples")}>全部样本</button>
      </nav>
    </div>
    {path.partial && <p className="px-4 pb-2 text-caption text-warn">部分筛选指标或委托行情缺失，仅统计可模拟的成交。详见下方样本去向。</p>}
    {path.skipped > 0 && <p className="px-4 pb-2 text-caption text-warn">{path.skipped} 笔因可用现金不足未买入。</p>}
  </section>;
}

const filters = ["全部", "买入", "卖出", "收盘持仓"] as const;
type Filter = typeof filters[number];

function Timeline({ path, hide }: { path: ReturnPath; hide?: boolean }) {
  const points = path.points, last = points.length - 1;
  const [pin, setPin] = useState(last);
  const [preview, setPreview] = useState<number | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("全部");
  const indices = useMemo(() => new Map(points.map((p, i) => [p.date, i])), [points]);
  const options = useMemo(() => points.map((p, i) => <option key={p.date} value={i}>{p.date}</option>), [points]);
  const selected = hide ? pin : preview ?? pin;
  const day = points[selected]!;
  const lots = useMemo(() => dayLots(path, indices, selected), [path, indices, selected]);
  const matches = useMemo(() => code ? path.trades.filter(t => t.code === code) : [], [code, path]);
  const dates = useMemo(() => matches.flatMap(t => t.sell_date ? [t.buy_date, t.sell_date] : [t.buy_date]), [matches]);
  const highlight = code ?? focus;
  const rows = lots.filter(l => filter === "全部" || (filter === "收盘持仓" ? l.action !== "卖出" : l.action === filter));
  if (highlight) rows.sort((a, b) => Number(b.trade.code === highlight) - Number(a.trade.code === highlight));
  const counts = [lots.length, day.buys, day.sells, day.holdings];
  const pick = useCallback((i: number) => { setPreview(null); setPin(i); setFocus(null); }, []);
  const locate = useCallback((date: string, stockCode: string) => {
    const i = indices.get(date);
    if (i == null) return;
    pick(i);
    setFocus(stockCode);
    setFilter("全部");
    jump("return-day");
  }, [indices, pick]);
  return <>
    <div id="return-day" className={hide ? "grid gap-2" : "tro-timeline"}>
      {hide ? <p role="status" className="text-caption text-3">隐私模式已隐藏净值曲线</p> :
      <section className="panel tro-plot" aria-label="收益曲线">
        <div className="tro-head num">
          <h3>收益曲线 <span>{day.date}</span></h3>
          <span>累计 <b className={toneOf(day.return_pct)}>{pct(day.return_pct)}</b></span>
          <span>当日 <b className={toneOf(day.day_pct)}>{pct(day.day_pct)}</b></span>
          <span>净值 <b>{day.nav.toFixed(4)}</b></span>
          {!matches.length && <span className="tro-instruction">点击曲线锁定交易日</span>}
          {matches.length > 0 && <button type="button" onClick={() => setCode(null)}>{matches[0]!.name} ×</button>}
        </div>
        <ReturnChart points={points} index={selected} onPreview={setPreview} onPick={pick} focusCodeDates={dates} />
      </section>}
      <section className="panel tro-day" aria-label="当日交易和持仓">
        <div className="tro-head num">
          <h3>当日明细</h3>
          <span>仓位 {exposure(day)}</span>
          <div className="tro-dates">
            <button type="button" aria-label="上一交易日" disabled={!selected} onClick={() => pick(selected - 1)}><ChevronLeft size={16} /></button>
            <select aria-label="查看交易日" value={selected} onChange={e => pick(Number(e.target.value))}>
              {options}
            </select>
            <button type="button" aria-label="下一交易日" disabled={selected === last} onClick={() => pick(selected + 1)}><ChevronRight size={16} /></button>
          </div>
        </div>
        <div role="group" aria-label="按当日状态筛选" className="tro-filters">
          {filters.map((f, i) => <button key={f} type="button" aria-pressed={f === filter} onClick={() => setFilter(f)}>{f} {counts[i]}</button>)}
        </div>
        <div className="tro-table-head"><span>股票 / 动作</span><span title="自买入至所选日的累计收益">持有期收益</span><span title="按前一交易日净值计算，单位为百分点">当日贡献</span></div>
        <div key={day.date + filter + (highlight ?? "")} className="tro-lots">
          {rows.map(({ trade, action, returnPct, contribution }) =>
            <button key={trade.code + trade.event_date} type="button" data-selected={highlight === trade.code} title={`查看 ${trade.name} 的逐笔交易 · ${trade.buy_date} 买入`}
              onClick={() => { setFocus(null); setCode(trade.code); jump("return-trades"); }}>
              <span><i data-action={action}>{action}</i><strong>{trade.name}</strong><small>{trade.code}</small></span>
              <b className={toneOf(returnPct)}>{pct(returnPct)}</b>
              <b className={toneOf(contribution)}>{formatPoints(contribution)}</b>
            </button>)}
          {!rows.length && <p className="tro-empty">{lots.length ? "当日没有符合筛选的交易" : "当日空仓，无成交"}</p>}
        </div>
        <p className="tro-hint">当日贡献以百分点计 · 点股票查看逐笔交易</p>
      </section>
    </div>
    <div id="return-trades">
      <Ranking trades={path.trades} asOf={points[last]!.date} onDate={locate} filterCode={code} onCode={setCode} hide={hide} />
    </div>
  </>;
}

export function ReturnOverview({ record, hide }: { record: RunRecord; hide?: boolean }) {
  const path = record.report?.nav;
  if (!path) return <LegacyRun record={record} />;
  if (!path.available || !path.points.length) return <section className="panel p-3 text-body text-2">
    <b className="text-1">累计收益率 —</b>　{path.reason || "缺少连续净值数据"}。可在下方查看样本去向。
  </section>;
  return <>
    <Performance path={path} hide={hide} />
    <Timeline path={path} hide={hide} />
  </>;
}
