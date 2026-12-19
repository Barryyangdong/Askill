import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { Panel } from "@/components/ui/Panel";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { fmtMoney, fmtPct, toneOf, type ModeReport } from "@/lib/tactics";
import "./modeAttribution.css";

type Period = "笔" | "日" | "月";
type Gain = { name: string; strategy?: string; date?: string; pnl: number };
type Gains = { count: number; total: number; top: Gain[] };
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const count = (v: unknown): v is number => finite(v) && Number.isInteger(v) && v >= 0;
const sumMoney = (values: number[]) => values.reduce((a, b) => a + Math.round(100 * b), 0) / 100;
const fullCurve = (r: ModeReport) => !!r.curve?.length && (!count(r.event_days) || r.curve.length === r.event_days);

// 首屏不带完整样本。逐笔只用服务端汇总，日、月按区间内账户净值的变化计算。
function gains(report: ModeReport, period: Period): Gains | null {
  if (period === "笔") {
    const a = report.attribution;
    if (!a || !count(a.closed_wins) || !finite(a.gross_profit) || a.gross_profit < 0 ||
      !Array.isArray(a.top_wins) || a.top_wins.length !== Math.min(5, a.closed_wins) ||
      a.top_wins.some(t => !finite(t.pnl) || t.pnl <= 0)) return null;
    const top = a.top_wins.map(t => ({ name: t.name || t.code, strategy: t.strategy_name, date: t.sell_date, pnl: t.pnl }));
    const subtotal = sumMoney(top.map(t => t.pnl));
    if (subtotal > a.gross_profit || (a.closed_wins <= 5 && subtotal !== a.gross_profit)) return null;
    return { count: a.closed_wins, total: a.gross_profit, top };
  }
  if (period === "日" && !fullCurve(report)) return null;
  const rows = period === "日"
    ? report.curve?.map(d => ({ name: d.date, pnl: d.day_pnl }))
    : report.monthly_equity?.map(m => ({ name: m.month, pnl: m.pnl }));
  if (!rows?.length || rows.some(row => !row.name || !finite(row.pnl))) return null;
  const wins = rows.filter(r => r.pnl > 0).sort((a, b) => b.pnl - a.pnl);
  return { count: wins.length, total: sumMoney(wins.map(r => r.pnl)), top: wins.slice(0, 5) };
}

function Concentration({ report, through }: { report: ModeReport; through: string }) {
  const periods: Period[] = report.attribution ? ["笔", "日", "月"] : ["日", "月"];
  const [period, change] = useState<Period>(report.attribution ? "笔" : report.curve?.length ? "日" : "月");
  const data = gains(report, period);
  // 盈利笔数少时看最大一笔，避免把全部盈利相加得出无信息的 100%。
  const n = data && data.count > 5 ? 5 : 1;
  const share = data?.total ? sumMoney(data.top.slice(0, n).map(t => t.pnl)) / data.total : null;
  return <section>
    <header><h4>利润集中度</h4>
      <SegmentedToggle label="按盈利单位查看" value={period} onChange={change}
        options={periods.map(key => ({ key, label: key === "笔" ? "逐笔" : "按" + key }))} />
    </header>
    {!data ? <p>缺少完整的盈利记录</p> : share === null ? <p>没有盈利{period === "笔" ? "的已平仓交易" : period}</p> : <>
      <p className="ma-main" title="盈利记录不超过五条时看最大一条，超过五条时看前五条。">
        <b>{fmtPct(share * 100, 1)}</b> {n === 1 ? "最大单" : "前 5 "}{period}占盈利总额
      </p>
      <div className="ma-track" aria-hidden><i style={{ width: 100 * share + "%" }} /></div>
      <p>盈利 {data.count} {period} · 合计 {fmtMoney(data.total, 2)} 元</p>
      <ol>{data.top.map((g, i) => <li key={i}>
        <span>{g.name}{g.strategy && <small className="block">{g.strategy}</small>}</span>
        {g.date && <time>{g.date}</time>}
        <strong>{fmtMoney(g.pnl, 2, true)}</strong>
      </li>)}</ol>
    </>}
    <p>{period === "笔" ? "仅计已平仓盈利 · 截至 " + through : "按账户净值变化 · 截至 " + report.header.range.end}</p>
  </section>;
}

function Contributions({ report, through }: { report: ModeReport; through: string }) {
  const rows = report.strategies ?? [];
  const { tracked, pnl, pnl_matches } = report.capital;
  const net = tracked ? tracked.pnl : pnl;
  const amounts = rows.map(s => s.pnl).filter(finite);
  const peak = Math.max(0, ...amounts.map(Math.abs));
  const missing = !finite(net) || !rows.length || amounts.length !== rows.length;
  const mismatch = pnl_matches === false || (!missing && Math.abs(sumMoney(amounts) - net) > Math.max(.05, rows.length * .01));
  const divisor = !missing && !mismatch && net !== 0 ? Math.abs(net) : null;
  return <section>
    <header><h4>战法贡献</h4><span>含持仓浮盈亏 · 截至 {through}</span></header>
    <p className="ma-main"><b className={toneOf(net)}>{fmtMoney(net, 2, true)}</b> 账户净盈亏（元）</p>
    <ol>{rows.map(s => {
      const ratio = divisor && finite(s.pnl) ? 100 * s.pnl / divisor : null;
      const width = peak && finite(s.pnl) ? 50 * Math.abs(s.pnl) / peak : 0;
      return <li key={s.index}>
        <span>{s.name} <small>{s.version != null ? "v" + s.version : "预设"}</small></span>
        <strong className={toneOf(s.pnl)}>{fmtMoney(s.pnl, 2, true)}</strong>
        <span className="ma-percent">{fmtPct(ratio, 1, true)}</span>
        <div className="ma-axis" aria-hidden>
          {finite(s.pnl) && <i className={toneOf(s.pnl)} style={{ left: (s.pnl < 0 ? 50 - width : 50) + "%", width: width + "%" }} />}
        </div>
      </li>;
    })}</ol>
    <p>{missing ? "缺少完整盈亏，无法计算占比。" : mismatch ? "战法与账户盈亏未对平，暂不计算占比。"
      : net === 0 ? "净盈亏为零，无法计算占比。" :
        (net > 0 ? "占净利润的比例" : "按净亏损绝对值计算，盈利为正") + " · 盈亏抵消时可超过 100%"}</p>
  </section>;
}

const constraints = [
  ["slot_full", "名额已满", "本轮买入前，持仓名额已用完"],
  ["crowded", "同轮被挤出", "同一时刻排在前面的候选用完了名额"],
  ["no_quota", "额度不足", "仓位、预留、单票上限、现金或流动性限制导致买不够起买量"],
  ["theme_full", "同题材已满", "达到同一题材持仓上限"],
  ["already_held", "已经持有", "持有同一只股票，未重复买入"],
  ["no_open", "暂停开仓", "仓位上限为零或风控不允许开仓"],
] as const;
type Status = typeof constraints[number][0];
type Drill = (status: Status) => void;

function Constraints({ report, onDrill }: { report: ModeReport; onDrill: Drill }) {
  const values = constraints.map(([key]) => report.position_impact?.[key]);
  const peak = Math.max(0, ...values.filter(count));
  const main = values.slice(0, 3);
  const limit = report.mode?.max_holdings;
  const fullDays = fullCurve(report) && count(limit) && limit > 0 && report.curve.every(d => count(d.holdings))
    ? report.curve.filter(d => d.holdings >= limit).length : null;
  const invested = report.execution_stress?.avg_invested;
  return <section>
    <header><h4>资金与名额</h4><span>点选未成交原因</span></header>
    <p className="ma-main"><b>{main.every(count) ? main.reduce((a, b) => a + b, 0) : "—"}</b> 条因名额或额度受限</p>
    {constraints.map(([key, label, reason], i) => {
      const n = values[i];
      const enabled = count(n) && n > 0;
      return <button className="ma-reason" type="button" key={key} title={reason} disabled={!enabled}
        onClick={() => onDrill(key)} aria-label={enabled ? "查看" + label + "的 " + n + " 条信号" : undefined}>
        {label}
        <span className="ma-track" aria-hidden>{enabled && <i style={{ width: 100 * n / peak + "%" }} />}</span>
        <strong>{count(n) ? n : "—"}</strong><ChevronRight size={13} aria-hidden />
      </button>;
    })}
    {(fullDays !== null || finite(invested)) && <p>区间内收盘 · {[
      finite(invested) && "平均仓位 " + fmtPct(invested, 1),
      fullDays !== null && "名额用满 " + fullDays + " 天",
    ].filter(Boolean).join(" · ")}</p>}
    <p>未成交信号只计次数，不推算盈亏。</p>
  </section>;
}

export function ModeAttribution({ report, onDrill, hide = false }: { report: ModeReport; onDrill: Drill; hide?: boolean }) {
  if (hide) return null;
  const through = report.capital.tracked ? report.capital.tracked.through ?? "日期缺失" : report.header.range.end;
  return <Panel title="收益与约束" className="mode-attribution" bodyClassName="ma-grid" dense>
    <Concentration report={report} through={through} />
    <Contributions report={report} through={through} />
    <Constraints report={report} onDrill={onDrill} />
  </Panel>;
}
