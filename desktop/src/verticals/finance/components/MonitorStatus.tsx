import { useEffect, useState } from "react";
import { backend, type MonitorStatus as Status } from "../lib/backend";
import { pollWhileVisible } from "../lib/pollLoop";
import { beijingText } from "../../../core/lib/beijingTime.ts";
export function MonitorStatus() {
  const [state,setState]=useState<Status|null>(null); const [error,setError]=useState(""); const [busy,setBusy]=useState(false);
  useEffect(() => pollWhileVisible(async signal => {
    try { const data = await backend.monitor(); if (!signal.aborted) { setState(data); setError(""); } }
    catch { if (!signal.aborted) setError("监测服务暂不可用"); }
    return 5000;
  }, 5000), []);
  return <section aria-label="持续监测" className="mb-3 flex flex-wrap items-center gap-3 panel px-3 py-2 text-xs">
    <strong>后台监测</strong><span>{!state?'正在读取状态':state.enabled?"已开启 · 切页继续":"已暂停"}</span>
    <button disabled={!state||busy} className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current disabled:opacity-40" onClick={async()=>{setBusy(true);try{setState(await backend.setMonitor(!state?.enabled));setError("");}catch{setError("设置未保存，请重试。");}finally{setBusy(false);}}}>{state?.enabled?"暂停":"开启"}</button>
    {state?.last_at&&<span className="text-muted-foreground">最近运行 {beijingText(state.last_at, "time-sec")}</span>}
    {!!state?.interruptions&&<span className="text-warn">累计中断 {state.interruptions} 次 · 中断期间未覆盖</span>}
    {!!state?.gaps?.length&&<details className="w-full text-muted-foreground"><summary>最近覆盖缺口</summary><ul className="mt-2 space-y-1">{state.gaps.slice(-5).reverse().map((gap,i)=><li key={i}>{beijingText(gap.from)} — {beijingText(gap.to)} · {gap.reason}</li>)}</ul></details>}
    {(error||state?.error)&&<span role="status" className="text-warn">{error||state?.error}</span>}
  </section>;
}
