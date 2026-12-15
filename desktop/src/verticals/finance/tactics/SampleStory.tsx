import { useState } from "react";
import { labApi } from "@/lib/tacticLab";
import { fmtNum, type RunSettings, type TacticSample, type TodayTarget } from "@/lib/tactics";
import { ReplayStudy } from "./Replay";
import { unwrapPreview } from "./ConditionStudy";
import { useExperiment } from "./studio";

const minute = (at?:number | null) => at == null ? "" : String(Math.trunc(at/100)).padStart(2,"0")+":"+String(at%100).padStart(2,"0");

export function SampleStory({ target, sample:s, execution }: {target:TodayTarget; sample:TacticSample; execution:RunSettings["execution"]}) {
  const [day, setDay] = useState(s.event_date);
  const why = useExperiment([target,s.code,s.event_date,execution], async signal=>
    unwrapPreview(await labApi.preview(target,{date:s.event_date,explain_code:s.code,execution},signal)).explain);
  const days = [["入选日",s.event_date],["买入日",s.buy_date],["卖出日",s.sell_date]] as const;
  return <div className="ts-study">
    <div className="ts-compare">
      <section><b>01　入选 {s.event_date}</b><p>{s.rank!=null ? "第 "+s.rank+" 名" : "原报告未记录名次"}　{s.theme_text ?? s.theme}</p></section>
      <section><b>02　{s.buy_date ? "买入 "+s.buy_date : "未成交"}</b>
        {s.signal_time!=null && <p>信号 {minute(s.signal_time)}　{s.buy_group_text}</p>}
        <p>{s.buy_date ? (s.buy_time_text || minute(s.buy_time))+"　"+fmtNum(s.buy_price) : s.status_label}</p></section>
      <section><b>03　{s.sell_date ? "卖出 "+s.sell_date : s.holding ? "尚未退出" : "无已结算退出"}</b>
        <p>{s.sell_date && ((minute(s.sell_time) || (s.sell_at==="open" ? "开盘" : ""))+"　"+fmtNum(s.sell_price)+"　")}{s.exit_reason}</p>
        {s.ambiguous && <p className="text-warn">盘中先后无法确认，按模拟假设处理。</p>}</section>
    </div>
    <div className="ts-row">
      <button className="ts-link" disabled={why.loading} onClick={why.run}>{why.loading?"复算中…":"按当前数据复算入选依据"}</button>
      <span className="ts-tip">上方为原报告，以下按当前数据复核，可能与当时不同。</span>
    </div>
    {why.error && <p className="text-warn" role="alert">{why.error}</p>}
    {why.data && <div className="ts-change">
      <p><b>{why.data.status}</b>　{why.data.reason}</p>
      {why.data.basis.map((b,i)=><div key={i} className="ts-row">
        <span>{b.condition}</span><span className="num">{b.value}</span>
        <span className={b.ok?"text-accent":"text-warn"}>{b.ok==null?"缺数据":b.ok?"通过":"未通过"}</span>
      </div>)}
    </div>}
    <div className="ts-tabs" role="group" aria-label="选择复核交易日">
      {days.map(([label,value])=>value && <button key={label} aria-pressed={value===day} onClick={()=>setDay(value)}>{label} · {value}</button>)}
    </div>
    <ReplayStudy target={target} code={s.code} date={day}/>
  </div>;
}
