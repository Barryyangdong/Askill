import { useEffect, useState } from "react";
import { labApi, type Replay } from "@/lib/tacticLab";
import { fmtNum, type TodayTarget } from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { useExperiment } from "./studio";

export function ReplayChart({ tape, cursor }: { tape: Replay; cursor: number }) {
  // 取值、量价轴和图元都只使用光标及以前的 K 线，避免坐标轴泄露后续极值。
  const visible = tape.bars.slice(0, cursor + 1);
  const last = visible.at(-1);
  if (!last) return <p className="ts-tip">这个时间点还没有可回放行情。</p>;
  const cap = Math.max(...visible.map(b=>b.high));
  const floor = Math.min(...visible.map(b=>b.low));
  const vol = Math.max(1,...visible.map(b=>b.volume));
  const y = (price:number) => cap === floor ? 68 : 10+115*(cap-price)/(cap-floor);
  const dx = 560/Math.max(25, visible.length), w = Math.max(1,dx*.64);
  return <div className="ts-replay">
    <div className="ts-row num"><strong>{last.time}</strong>{[["开",last.open],["高",last.high],["低",last.low],["收",last.close],["量",last.volume]].map(([k,v])=>
      <span key={k}>{k} {typeof v === "number" ? fmtNum(v,k==="量"?0:2) : "—"}</span>)}</div>
    <svg role="img" aria-label={"行情截至 "+last.time} viewBox="0 0 620 176">
      {[10,68,125,170].map(pos=><path key={pos} d={`M0 ${pos}h564`} stroke="currentColor" opacity=".15"/>)}
      <text x={568} y={15}>{fmtNum(cap)}</text>
      <text x={568} y={128}>{fmtNum(floor)}</text>
      {visible.map((b,i)=>{
        const x = dx*(i+.5), height = 33*b.volume/vol;
        return <g key={i} className={b.close>b.open?"text-up":b.close<b.open?"text-down":"text-2"}>
          <path d={`M${x} ${y(b.high)} V${y(b.low)}`} stroke="currentColor"/>
          <rect x={x-w/2} y={Math.min(y(b.open),y(b.close))} width={w} height={Math.max(.9,Math.abs(y(b.open)-y(b.close)))}/>
          <rect x={x-w/2} y={170-height} width={w} height={height} opacity=".58"/>
        </g>;
      })}
    </svg>
  </div>;
}

function Tape({ tape }: { tape: Replay }) {
  const [playing, play] = useState(false);
  const [cursor, seek] = useState(0);
  const end = tape.bars.length-1;
  useEffect(()=>{
    if (!playing) return;
    if (cursor >= end) { play(false); return; }
    const h = window.setTimeout(()=>seek(i=>Math.min(end,i+1)),360);
    return ()=>window.clearTimeout(h);
  },[cursor,playing,end]);
  const go = (n:number) => { play(false); seek(n); };
  return <>
    <div className="ts-row"><strong>{tape.name} {tape.code}</strong><span>{tape.frequency==="minute"?"分钟线":"日线"} · {tape.date}</span>
      <span className="ts-tip">{tape.note}</span></div>
    <ReplayChart tape={tape} cursor={cursor}/>
    {end > 0 && <div className="ts-row">
      <Button size="sm" onClick={()=>{if(cursor>=end) seek(0); play(!playing);}}>{playing?"暂停":cursor>=end?"重播":"播放"}</Button>
      <button className="ts-link" disabled={cursor<=0} onClick={()=>go(cursor-1)}>上一步</button>
      <input aria-label="回放进度" className="ts-slider" type="range" min={0} max={end} value={cursor} onChange={e=>go(Number(e.target.value))}/>
      <button className="ts-link" disabled={cursor>=end} onClick={()=>go(cursor+1)}>下一步</button>
      <span className="num ts-tip">{cursor+1} / {end+1}</span>
    </div>}
  </>;
}

export function ReplayStudy({ target, code, date }: { target: TodayTarget; code: string; date: string }) {
  const task = useExperiment([target,code,date],signal=>labApi.replay(target,code,date,signal));
  return <div className="ts-study">
    <div className="ts-row">
      <Button size="sm" onClick={task.run} disabled={!/^\d{6}$/.test(code)||!date||task.loading} loading={task.loading}>载入行情</Button>
      <span className="ts-tip">按当前数据回放，图上仅显示进度条之前及当前的行情。</span>
    </div>
    {task.error && <p role="alert" className="text-warn">{task.error}</p>}
    {task.data && <Tape tape={task.data}/>}
  </div>;
}
