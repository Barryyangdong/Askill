import { useState } from "react";
import { beijingText } from "../../../../core/lib/beijingTime";
import { checkpoints, statusText, type Day, type Plan, type Snapshot } from "./model";

const clock=(iso:string)=>beijingText(iso,"time-sec");
const price=(n:number|null)=>n===null?"—":n.toFixed(2);
function Metric({label,count,partial,goal,unit,detail}:{
  label:string; count:number|null; partial:boolean; goal:number; unit:string; detail:string;
}) {
  return <div className="pw-metric">
    <div className="pw-line"><h3>{label}</h3><span>至少 {goal} {unit}</span></div>
    <div className="pw-value">{count===null?"—":(partial?"≥ ":"")+count}<small>{unit}</small></div>
    <div className="pw-meter" aria-hidden="true"><i style={{width:Math.min(100,100*(count??0)/goal)+"%"}}/></div>
    <p>{detail}</p>
  </div>;
}

export function Rules({plan:p}:{plan: Plan}) {
  return <div className="pw-rule">{p.theme_name}封板 ≥ {p.min_sealed} 家 <span>且</span> 固定名单中高于昨收 ≥ {p.min_up} / {p.codes.length} 只</div>;
}

/** 只对照同一计划下、同一份成分表的两个完整时点，缺报不推算变化。 */
function SnapshotDiff({first, point, plan}: {first:Snapshot | null; point:Snapshot; plan:Plan}) {
  if (!first || Date.parse(point.at) <= Date.parse(first.at) ||
      !first.universe_date || first.universe_date !== point.universe_date ||
      first.theme_total !== point.theme_total) return null;
  const complete = (s:Snapshot) => s.theme_total !== null && s.theme_valid === s.theme_total &&
    s.sealed !== null && s.up !== null && s.stocks.length === plan.codes.length &&
    s.stocks.every(x => x.up !== null && plan.codes.includes(x.code));
  if (!complete(first) || !complete(point)) return null;
  const initial = new Map(first.stocks.map(x => [x.code,x.up]));
  const change = (from:number|null,to:number|null,unit:string) =>
    from === to ? "仍为 "+to+" "+unit : "从 "+from+" "+unit+(to!>from!?"增至 ":"降至 ")+to+" "+unit;
  const names = (up:boolean) => {
    const stocks = point.stocks.filter(x => x.up === up && initial.get(x.code) === !up);
    if (!stocks.length) return "";
    return stocks.slice(0,3).map(x=>x.name||x.code).join("、")+(stocks.length>3?"等 "+stocks.length+" 只":"")+
      (up?"转为高于昨收。":"不再高于昨收。");
  };
  return <div className="pw-notice">
    与首次满足时（{clock(first.at)}）相比，题材封板{change(first.sealed,point.sealed,"家")}，名单中高于昨收的股票{change(first.up,point.up,"只")}。{names(false)}{names(true)}
  </div>;
}

function SnapshotCard({plan:p,s}:{plan:Plan;s:Snapshot}) {
  const [filter,setFilter]=useState<"全部"|"高于昨收"|"其余"|"待核">("全部");
  const missing=s.stocks.filter(x=>x.up===null).length;
  const partial=s.theme_total!==null&&s.theme_valid<s.theme_total;
  const stocks=s.stocks.filter(x=>filter==="全部"|| (filter==="待核"?x.up===null:filter==="高于昨收"?x.up===true:x.up===false));
  return <>
    <div className="pw-line">
      <strong className="pw-result" data-met={String(s.met)}>{statusText(s)}</strong>
      <span>判定 {clock(s.at)} · {s.scanned_at?"行情扫描 "+beijingText(s.scanned_at,"datetime-sec"):"缺少扫描时间"}</span>
    </div>
    <div className="pw-stats">
      <Metric label={p.theme_name+"封板"} unit="家" goal={p.min_sealed} count={s.sealed} partial={partial}
        detail={s.theme_total===null?"缺少题材成分":("已核 "+s.theme_valid+" / "+s.theme_total+" 家"+(partial?" · 只列已确认数":""))}/>
      <Metric label="名单中高于昨收" unit="只" goal={p.min_up} count={s.up} partial={!!missing}
        detail={"固定 "+p.codes.length+" 只"+(missing?" · "+missing+" 只待核":" · 报价齐全")}/>
    </div>
    {s.reason&&<div className="pw-warn">{s.reason}。缺报时只按能确认的范围判定。</div>}
    <details className="pw-seals">
      <summary>题材封板明细 · {s.universe_date?s.universe_date+" 成分表":"成分表缺失"}</summary>
      <div>{s.sealed_codes.length?s.sealed_codes.join("　"):s.sealed===null?"没有可核对的读数":"有效报价中未发现封板"}</div>
    </details>
    <div className="pw-line">
      <h3>当时的固定名单</h3>
      <div className="pw-source" role="group" aria-label="筛选逐股读数">
        {(["全部","高于昨收","其余","待核"] as const).map(k=><button type="button" key={k} aria-pressed={filter===k} onClick={()=>setFilter(k)}>{k}</button>)}
      </div>
    </div>
    <table className="pw-table">
      <thead><tr><th>股票</th><th>当时价</th><th>昨收</th><th>判定</th><th>报价时间</th></tr></thead>
      <tbody>{stocks.map(x=><tr key={x.code}>
        <th scope="row">{x.name||x.code}{x.name&&x.name!==x.code&&<small>{x.code}</small>}</th>
        <td>{price(x.price)}</td><td>{price(x.last_close)}</td>
        <td className={x.up===null?"text-warn":x.up?"text-up":""}>{x.up===null?"待核":x.up?"高于":"未高于"}</td>
        <td>{x.reason||x.time||"—"}</td>
      </tr>)}</tbody>
    </table>
    {!stocks.length&&<p>没有符合筛选的股票。</p>}
  </>;
}

function intervalText(seconds:number) {
  const mins=Math.floor(seconds/60), secs=seconds%60;
  return [mins && mins+" 分钟", (secs||!mins) && secs+" 秒"].filter(Boolean).join(" ");
}

export function Evidence({record:r,event}:{record:Day;event?:string|null}) {
  const [at,pick]=useState<string|null>(()=>event==="first"||event==="lost"||event==="close"?r[event]?.at??null:null);
  const points=checkpoints(r);
  const selected=points.find(p=>p.data.at===at)??points[points.length-1]!;
  return <div className="pw-stack">
    <div className="pw-line"><h3>{r.date} · {r.close?"收盘已核对":"盘中记录"}</h3><span>采集 {r.samples} 轮 · 状态变化 {r.changes} 次</span></div>
    <div className="pw-points" role="group" aria-label="回看采集时刻">
      {points.map(({label,data})=><button type="button" key={data.at} aria-pressed={selected.data.at===data.at}
        onClick={()=>pick(data.at===points.at(-1)?.data.at?null:data.at)}>
        <span>{label}</span><b>{clock(data.at)}</b></button>)}
    </div>
    {r.first && (r.lost||r.close||r.latest).at!==r.first.at && <p>
      {r.first_span_seconds==null?"首段采集不完整，暂不计算时长。":
        "从首次满足到"+(r.lost?"首次失效":r.close?"收盘":"最近采集")+"，按采样时刻计 "+
        intervalText(r.first_span_seconds)+"，已扣除午休。"}
    </p>}
    {r.changes>10&&<p>保留首次满足、首次失效、最近 10 次变化和最新读数。</p>}
    {!r.first&&<p>{r.gaps.length?"有数据缺口，已核对的时刻未见同时满足。":"已核对的时刻尚未同时满足。"}</p>}
    {r.gaps.length>0&&<details className="pw-warn"><summary>有 {r.gaps.length} 段数据不完整，期间状态待核</summary>
      {r.gaps.map(g=><div key={g.from+g.to+g.reason}>{clock(g.from)} — {clock(g.to)}　{g.reason}</div>)}</details>}
    <SnapshotDiff first={r.first} point={selected.data} plan={r.plan}/>
    <SnapshotCard plan={r.plan} s={selected.data}/>
  </div>;
}
