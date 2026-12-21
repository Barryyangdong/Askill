import { useState } from "react";
import { BellRing, ChevronRight } from "lucide-react";

const moments=[
  ["09:40","等待","2 家","4 / 6 只","名单已达到条件，题材还差 3 家。暂不提醒。"],
  ["10:12","首次满足","5 家","4 / 6 只","两个条件首次同时满足，收到一条提醒。"],
  ["10:31","首次失效","7 家","2 / 6 只","封板从 5 家增到 7 家，名单中高于昨收的却从 4 只降到 2 只。收到失效提醒。"],
  ["15:00","收盘复核","8 家","2 / 6 只","收盘未同时满足。可点回首次满足与失效的时刻，核对当时的名单。"],
] as const;

export function Preview({create}:{create:()=>void}) {
  const [idx,set]=useState(2);
  const m=moments[idx]!;
  return <div className="pw-box pw-preview">
    <div className="pw-stack">
      <div className="pw-kicker"><BellRing size={16}/>观察计划示例 · 虚构数据</div>
      <h2>题材越来越热，昨晚选的 6 只跟上了吗？</h2>
      <p>把一组股票固定下来，和整个题材分别统计。每天首次同时满足、首次失效和收盘时各收到一条提醒。</p>
      <div className="pw-points" role="group" aria-label="切换示例时刻">
        {moments.map(([time,label],i)=><button type="button" key={time} aria-pressed={i===idx} onClick={()=>set(i)}><span>{label}</span><b>{time}</b></button>)}
      </div>
      <div aria-live="polite">
        <div className="pw-stats">
          <div className="pw-metric"><h3>题材内封板 ≥ 5 家</h3><div className="pw-value">{m[2]}</div></div>
          <div className="pw-metric"><h3>名单中高于昨收 ≥ 4 只</h3><div className="pw-value">{m[3]}</div></div>
        </div>
        <div className="pw-example">{m[4]}</div>
      </div>
    </div>
    <div className="pw-foot"><button type="button" className="pw-button pw-primary" onClick={create}>新建我的观察计划<ChevronRight size={15}/></button></div>
  </div>;
}
