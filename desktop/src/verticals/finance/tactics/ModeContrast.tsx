import { ChartNoAxesCombined, ChevronDown } from "lucide-react";
import { fmtPct, type ModeReport, type LeaderHistory } from "@/lib/tactics";
import "./modeContrast.css";

const comparisons = [
  ["none","不对照",""],
  ["buy_clock","换买入时点","开盘与收盘互换，盘中买点保持不变。"],
  ["sell_clock","信号日收盘卖","研究假设 · 收盘确认后按当天收盘价卖出，实际可能无法成交。仍保留 T+1 和跌停限制。"],
  ["expiry_clock","换到期时点","到期卖出在开盘与收盘之间互换，提前退出条件不变。"],
  ["slots","放开持股名额","保留原来的单只预算。"],
  ["picks","放开候选上限","只放开模式的候选上限。"],
  ["theme","放开同题材上限","其它持仓限制不变。"],
  ["liquidity","放开成交额限制","移除前一交易日成交额对单只买入金额的限制。"],
] as const;

export function savedContrast(axis:unknown) {
  return comparisons.find(([key])=>key===axis)?.[0];
}

export function ContrastPicker({value,change}:{value?:string;change:(axis:string)=>void}) {
  const [axis,label,hint] = comparisons.find(([key])=>key===value) ?? comparisons[0];
  return <details className="mc-choose">
    <summary><ChartNoAxesCombined size={15}/>同条件对照 <b>{axis==="none"?"比较时点与限制":label}</b><ChevronDown size={14}/></summary>
    <div role="group" aria-label="回测对照项">{comparisons.map(([id,name])=>
      <button type="button" key={id} aria-pressed={axis===id} onClick={()=>change(id)}>{name}</button>)}</div>
    <p className={axis==="sell_clock"?"text-warn":"text-2"}>{hint||"只改一个条件，再跑一份模拟账户。"}</p>
  </details>;
}

function ComparisonPath({report}:{report:ModeReport}) {
  const other=report.contrast?.path;
  if(!other || other.length<2 || other.length!==report.curve.length) return null;
  const base=[report.capital.initial,...report.curve.map(p=>p.equity)];
  const alt=[base[0]!,...other];
  if(!base.every(Number.isFinite)||!alt.every(Number.isFinite))return null;
  const lo=Math.min(...base,...alt), hi=Math.max(...base,...alt);
  const y=(n:number)=>hi===lo?43:82-78*(n-lo)/(hi-lo);
  const line=(v:number[])=>v.map((p,i)=>[(i*480/(v.length-1)).toFixed(2),y(p).toFixed(2)].join(",")).join(" ");
  return <svg viewBox="0 0 480 86" className="mc-lines" preserveAspectRatio="none" aria-label="两个模拟账户同期资金曲线，实线为原组合，虚线为对照" role="img">
    <path d={`M0,${y(base[0]!)}h480`} stroke="currentColor" opacity=".2" strokeDasharray="2 3"/>
    <polyline points={line(base)} stroke="hsl(var(--accent))"/>
    <polyline points={line(alt)} stroke="hsl(var(--warn))" strokeDasharray="5 3"/>
  </svg>;
}

export function ContrastResult({report,compact=false}:{report:ModeReport;compact?:boolean}) {
  const c=report.contrast;
  if(!c)return null;
  const item=comparisons.find(t=>t[0]===c.axis);
  const delta=c.total-report.capital.total_return_pct;
  const draw=(v:number|null|undefined)=>v==null?"—":fmtPct(-Math.abs(v));
  return <section className="mc-result num" aria-label="同条件对照结果">
    <div><strong>{item?.[1]??c.label}</strong><span>相差 {delta>0?"+":""}{delta.toFixed(2)} 个百分点</span></div>
    <div className="mc-stats">
      <span>模拟账户</span><span>累计收益</span><span>最大回撤</span><span>买入</span>
      <b>原组合</b><b>{fmtPct(report.capital.total_return_pct,2,true)}</b><b>{draw(report.capital.max_drawdown.pct)}</b><b>{c.base_buys??"—"}</b>
      <b>对照</b><b>{fmtPct(c.total,2,true)}</b><b>{draw(c.drawdown)}</b><b>{c.buys??"—"}</b>
    </div>
    {!compact && <ComparisonPath report={report}/>}
    {item?.[2] && <p className={c.axis==="sell_clock"?"text-warn":"text-2"}>{item[2]}</p>}
    <small>截至 {c.through} · {c.changed} 条候选的成交路径变化{compact?"":"（含区间后跟踪）"}</small>
  </section>;
}

export function LeaderBadge({info}:{info?:LeaderHistory|null}) {
  return info ? <small className="block text-accent">{info.theme} · {info.date} 龙一 · {info.days_ago===0?"当天":info.days_ago+" 个交易日前"}
    <span className="block text-3">成分快照 {info.snapshot}</span></small> : null;
}
