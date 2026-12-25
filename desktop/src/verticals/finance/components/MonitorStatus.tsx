import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { pollEvery } from "@/lib/query/pollRules";
import { backend, type MonitorStatus as Status } from "../lib/backend";
import { queryKeys } from "../lib/query/keys";
import { beijingText } from "../../../core/lib/beijingTime.ts";
/** 后台监测状态：统一查询层、只在内存里，每 5 秒重读（页面在后台时不读）；设置页、状态灯、观察条件页共用同一份，切过去直接有 */
export const monitorKey = queryKeys.app.any("monitor");
export function MonitorStatus() {
  const client = useQueryClient();
  const read = useQuery({ queryKey: monitorKey, queryFn: () => backend.monitor(), refetchInterval: pollEvery(5000), staleTime: 4000 });
  const state: Status | null = read.data ?? null;
  const [saveError, setSaveError] = useState(""); const [busy, setBusy] = useState(false);
  const error = saveError || (read.isError ? "监测服务暂不可用" : "");
  const setState = (data: Status) => client.setQueryData(monitorKey, data);
  const setError = setSaveError;
  return <section aria-label="持续监测" className="mb-3 flex flex-wrap items-center gap-3 panel px-3 py-2 text-xs">
    <strong>后台监测</strong><span>{!state?'正在读取状态':state.enabled?"已开启 · 切页继续":"已暂停"}</span>
    <button disabled={!state||busy} className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current disabled:opacity-40" onClick={async()=>{setBusy(true);try{setState(await backend.setMonitor(!state?.enabled));setError("");}catch{setError("设置未保存，请重试。");}finally{setBusy(false);}}}>{state?.enabled?"暂停":"开启"}</button>
    {state?.last_at&&<span className="text-muted-foreground">最近运行 {beijingText(state.last_at, "time-sec")}</span>}
    {!!state?.interruptions&&<span className="text-warn">累计中断 {state.interruptions} 次 · 中断期间未覆盖</span>}
    {!!state?.gaps?.length&&<details className="w-full text-muted-foreground"><summary>最近覆盖缺口</summary><ul className="mt-2 space-y-1">{state.gaps.slice(-5).reverse().map((gap,i)=><li key={i}>{beijingText(gap.from)} — {beijingText(gap.to)} · {gap.reason}</li>)}</ul></details>}
    {(error||state?.error)&&<span role="status" className="text-warn">{error||state?.error}</span>}
  </section>;
}
