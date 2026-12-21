import { useId, useState } from "react";
import { Notice } from "@/components/ui/Notice";
import { ADD_TYPES, GROUPS, type IntradayReport, type IntradayRun, type IntradaySettings } from "@/lib/intradayMode";
import { fmtMoney, fmtPct, toneOf } from "@/lib/tactics";

export function minuteLabel(n: number) {
  const digits = String(n).padStart(4, "0");
  return digits.slice(0, 2) + ":" + digits.slice(2);
}

type Trade = IntradayReport["trades"][number];
export function operation(t: Trade) {
  if (!t.buy) return t.remaining ? "减仓" : "清仓";
  if (t.remaining === t.qty) return "建仓";
  return t.why.includes("回补") ? "回补" : "加仓";
}

/** 拖动曲线，明细跟随同一交易日。画图只用服务返回的账户权益，无插值成交。 */
function Path({ run, index, pick }: { run: IntradayRun; index: number; pick: (index: number) => void }) {
  const id = useId();
  const { curve } = run.result;
  const initial = run.settings.capital;
  const values = curve.map(v => v.equity);
  const hi = Math.max(initial, ...values), lo = Math.min(initial, ...values);
  const x = (i: number) => i * 500 / (curve.length - 1);
  const y = (equity: number) => hi === lo ? 61 : 114 - (equity - lo) * 106 / (hi - lo);
  const points = values.map((v, i) => x(i) + "," + y(v)).join(" ");
  const d = curve[index]!;
  return <div className="im-curve">
    <div className="im-pair"><span>总资产 · 虚线为本金</span><span>拖动查看每日仓位与成交</span></div>
    <div>
      <svg viewBox="0 0 500 154" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity=".16"/>
          <stop offset="1" stopColor="currentColor" stopOpacity="0"/>
        </linearGradient></defs>
        <polygon points={"0,118 " + points + " 500,118"} fill={"url(#" + id + ")"}/>
        <path d={"M0 " + y(initial) + " h500"} stroke="currentColor" opacity=".6" strokeDasharray="4 4"/>
        <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.6" vectorEffect="non-scaling-stroke"/>
        {curve.map((v, i) => <line key={v.date} x1={x(i)} x2={x(i)} y1={154} y2={154 - v.position_pct * .3}
          stroke="currentColor" strokeWidth={Math.min(12, 465/curve.length)} opacity={index === i ? 1 : .32}/>)}
        <path d={"M" + x(index) + " 0 v154"} stroke="currentColor" opacity=".6"/>
        <circle cx={x(index)} cy={y(d.equity)} r={4} fill="currentColor"/>
      </svg>
      <input type="range" min="0" max={curve.length - 1} step="1" value={index}
        aria-label="拖动查看交易日" aria-valuetext={d.date + "，总资产 " + fmtMoney(d.equity)}
        onChange={e => pick(Number(e.target.value))}/>
    </div>
    <div className="im-pair"><span>{curve[0]!.date}</span><span>每日仓位</span><span>{curve.at(-1)!.date}</span></div>
  </div>;
}

function Config({ settings: s, hide }: { settings: IntradaySettings; hide: boolean }) {
  return <details className="im-details">
    <summary>本次参数与预算</summary>
    <p>由 {s.start} 起算 · 本金 {hide ? "••••" : fmtMoney(s.capital)} 元 · 最多 {s.slots} 只 · 首笔上限 {s.cap}%</p>
    <p>{minuteLabel(s.review)} 复核 · {s.add ? <>
      {ADD_TYPES.filter((_,i) => s.addTypes?.[i] !== false).map(t => t.name).join("、")}
      {s.addTypes?.[0] !== false && " · 晋级目标 " + s.target + "%"} · 增持上限 {s.addCap}%
    </> : "关闭加仓"}</p>
    <p>{GROUPS.map((label, i) => label + " " + (s.scales[i] ? Math.round(s.scales[i]! * 100) + "%" : "关")).join("  /  ")}</p>
    <p>盘中按下一分钟开盘价撮合，数量不超过该分钟成交量的 10%。预设竞价退出按开盘价撮合。单边滑点 {(s.slippageBps ?? 10)/100}%，佣金万分之 2.5，最低 5 元，另计印花税及过户费。</p>
  </details>;
}

function Daily({ report, index, hide, slots }: { report: IntradayReport; index: number; hide: boolean; slots: number }) {
  const day = report.curve[index]!;
  const today = (v: { date: string }) => v.date === day.date;
  const coverage = report.coverage.find(today);
  const signals = report.signals.filter(today), trades = report.trades.filter(today);
  const skips = report.skips.filter(today), reviews = report.decisions?.filter(today) ?? [];
  const holdings = Object.entries(day.holdings);
  const names = new Map(report.trades.filter(t => t.date <= day.date).map(t => [t.code, t.name]));
  const rows = [
    ...signals.map(s => ({
      time: s.at, label: "入选", name: s.name || s.code, code: s.code,
      detail: [...new Set([s.group, s.rule, s.conviction, "预算 " + fmtPct(100 * s.budget, 1)])].filter(Boolean).join(" · "),
      evidence: [s.theme, s.rank && s.rank < 999 && "昨成交额行业第 " + s.rank,
        s.gap != null && "开盘 " + fmtPct(s.gap, 1, true), s.pct != null && "当时 " + fmtPct(s.pct, 1, true),
        s.vsVwap != null && "比均价 " + fmtPct(s.vsVwap, 1, true)].filter(Boolean).join(" · "),
    })),
    ...reviews.map(v => ({
      time: v.at, label: v.action === "清仓" ? "拟清仓" : v.action === "净减" ? "拟减仓" : v.action,
      name: v.name || v.code, code: v.code, detail: v.reason,
    })),
    ...trades.map(t => ({
      time: t.at, label: operation(t), name: t.name || t.code, code: t.code,
      detail: [t.group, ADD_TYPES.find(v => v.key === t.addKind)?.name ?? t.why, hide ? "••••" : fmtMoney(t.qty) + " 股 × " + fmtMoney(t.price, 2) + " 元",
        hide ? null : "余 " + fmtMoney(t.remaining) + " 股"].filter(Boolean).join(" · "),
    })),
  ].sort((a,b) => a.time - b.time);
  return <>
    <div className="im-pair">
      <strong className="num">{hide ? "••••" : fmtMoney(day.equity, 2) + " 元"} <span className={toneOf(day.ret)}>{fmtPct(day.ret, 2, true)}</span></strong>
      <span>仓位 {fmtPct(day.position_pct, 1)} · 持有 {holdings.length}/{slots}</span>
    </div>
    <div className="im-holdings" aria-label="模拟持仓">
      {holdings.map(([code, qty]) => <span key={code}>{names.get(code) || code}<small>{hide ? "••••" : fmtMoney(qty) + " 股"}</small></span>)}
      {!holdings.length && <span>空仓</span>}
    </div>
    <div className="im-pair">
      <strong>分时记录 · 北京时间</strong>
        <span>{coverage?.universe != null && <>初筛 {coverage.universe} · </>}{coverage && <>复核 {coverage.checked} · </>}入选 {signals.length} · 成交 {trades.length}</span>
    </div>
    {!!coverage?.missing && <Notice>当日缺 {coverage.missing} 份分时，筛选或成交可能不完整。
      {coverage.missingCodes?.length ? "涉及 " + coverage.missingCodes.slice(0,5).join("、") + (coverage.missingCodes.length > 5 ? " 等。" : "。") : ""}
    </Notice>}
    <ol className="im-events">
      {rows.map((r,i) => <li key={i} data-action={r.label}>
        <time className="num">{minuteLabel(r.time)}</time><b>{r.label}</b>
        <div><strong>{r.name}</strong>{r.name !== r.code && <small>{r.code}</small>}<p>{r.detail}</p>
          {"evidence" in r && typeof r.evidence === "string" && r.evidence && <p>{r.evidence}</p>}
        </div>
      </li>)}
      {skips.map((v,i) => <li key={"skip" + i}><time>—</time><b>{v.why==="等待下一分钟" ? "待撮合" : "未成交"}</b>
        <div><strong>{names.get(v.code) || signals.find(s=>s.code===v.code)?.name || v.code}</strong>
          <p>{[v.rule, v.why].filter(Boolean).join(" · ")}</p></div>
      </li>)}
    </ol>
    {!rows.length && !skips.length && <p className="im-note">{coverage?.missing ? "数据不完整，未产生记录。" : "本日没有新信号或交易记录。"}</p>}
  </>;
}

export function IntradayReview({ run, hide, stale }: { run: IntradayRun; hide: boolean; stale: boolean }) {
  const { result: report, settings } = run;
  const { curve, summary } = report;
  const live = run.kind === "live";
  const [index, pick] = useState(curve.length - 1);
  const current = curve[index];
  const changeDates = new Set(report.trades.filter(t => ["加仓", "减仓", "回补"].includes(operation(t))).map(t => t.date));
  const dates = curve.map(c => c.date);
  const eventIndex = dates.findIndex((date, i) => i > index && changeDates.has(date));
  const event = eventIndex >= 0 ? eventIndex : dates.findIndex(date => changeDates.has(date));
  const title = live ? "盘中模拟" : run.kind === "solo" ? "单看" + GROUPS[run.solo!] + "这一组" : "组合回测";
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const previous = live && curve.at(-1)?.date !== today;
  return <section className="im-report panel" aria-label={title}>
    <div className="im-pair">
      <strong>{title} · 规则 {report.version}</strong>
      <span>{run.kind !== "solo" && <>配置 v{run.version} · </>}{curve.length} 日</span>
    </div>
    {stale && <Notice>参数已变更，下方为上次结果。重新运行后再比较。</Notice>}
    {live && <p className="im-asof">{previous && "历史记录 · "}
      {report.feed ? <>选股截至 {report.feed.day} {minuteLabel(report.feed.cutoff)} · 有效报价 {report.feed.quotes}/{report.feed.universe}
        {" · "}分时 {report.feed.minutes} 只{report.feed.missing_minutes > 0 && " · 缺 " + report.feed.missing_minutes + " 只"}</>
        : <>行情截至 {report.asOf || curve.at(-1)?.date || "未提供"}</>}
      {report.source && " · " + report.source}</p>}
    {report.warnings.length > 0 && <Notice>{report.warnings[0]}</Notice>}
    {report.warnings.length > 1 && <details className="im-details"><summary>其他数据提示（{report.warnings.length - 1}）</summary>
      {report.warnings.slice(1).map((w,i) => <p key={i}>{w}</p>)}</details>}
    {!current ? <Notice>本次没有可用交易日，无法统计收益。</Notice> : <>
      <div className="im-metrics num">
        <span>累计收益<b className={toneOf(summary.ret)}>{fmtPct(summary.ret, 2, true)}</b></span>
        <span>最大回撤<b>{fmtPct(-Math.abs(summary.dd))}</b></span>
        <span>{live && !previous ? "当时" : "期末"}资产<b>{hide ? "••••" : fmtMoney(summary.final, 2)}</b></span>
      </div>
      <div className="im-pair">
        <span>建仓 {summary.entries} 笔 · 平均仓位 {fmtPct(summary.avg, 1)}</span>
        <span>费用 {hide ? "••••" : fmtMoney(summary.fees, 2) + " 元"}</span>
      </div>
      {report.trades.some(t => t.addKind) && <div className="im-pair">
        {ADD_TYPES.map(({key,name}) => <span key={key}>{name} {report.trades.filter(t => t.addKind === key).length} 次</span>)}
      </div>}
      <Config settings={settings} hide={hide}/>
      {!hide && curve.length > 1 && <Path run={run} index={index} pick={pick}/>}
      <div className="im-date">
        <button type="button" disabled={!index} onClick={()=>pick(index-1)}>上日</button>
        <select aria-label="查看模拟日期" value={index} onChange={e=>pick(Number(e.target.value))}>
          {curve.map(({ date }, i) => <option key={date} value={i}>{date}{changeDates.has(date) ? " · 调仓" : ""}</option>)}
        </select>
        <button type="button" disabled={index===curve.length-1} onClick={()=>pick(index+1)}>下日</button>
        {event >= 0 && event !== index && <button type="button" onClick={()=>pick(event)}>{event > index ? "下次调仓" : "首次调仓"}</button>}
      </div>
      <Daily report={report} index={index} hide={hide} slots={settings.slots}/>
    </>}
  </section>;
}
