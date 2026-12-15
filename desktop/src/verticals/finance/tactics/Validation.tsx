import { useEffect, useRef, useState } from "react";
import { ReportLink, useOpenReport } from "./runDesk";
import { Button } from "@/components/ui/Button";
import { labApi } from "@/lib/tacticLab";
import type { RunRecord, TodayTarget } from "@/lib/tactics";
import { reportTarget, useResearch, why } from "./studio";
import { When } from "./When";

/** 写操作只响应点击，离开页面不触发跳转，也不对超时结果自动重试。 */
function useAction() {
  const controller = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  useEffect(()=>()=>controller.current?.abort(),[]);
  const start = async <T,>(action: (signal: AbortSignal) => Promise<T>, done: (value:T)=>void) => {
    if (controller.current) return;
    const c = new AbortController();
    controller.current = c;
    setBusy(true); fail("");
    try {
      const result = await action(c.signal);
      if (!c.signal.aborted) done(result);
    } catch(e) {
      if (!c.signal.aborted) fail(why(e));
    } finally {
      controller.current = null;
      if (!c.signal.aborted) setBusy(false);
    }
  };
  return { start, busy, error };
}

export function Frozen({ target, record }: { target: TodayTarget; record?: RunRecord }) {
  const open = useOpenReport();
  const [ending, setEnding] = useState("");
  const [question, write] = useState("");
  const [success, show] = useState("");
  const saved = useResearch(JSON.stringify(target),signal=>labApi.frozen(target,signal));
  const action = useAction();
  const source = record?.report?.header.provenance ?? record?.provenance;
  const existing = saved.data?.items.some(item=>item.run_id===record?.run_id);
  const freeze = record && !record.forward && !existing && source?.execution==="strict" && !source.snapshot.startsWith("legacy-") && source.signature && !success;
  return <div className="ts-study">
    <div className="ts-row">
      <b>前向验证</b><span className="ts-tip">冻结规则与成本，只用冻结后新增的交易日。同一截止日复用已有结果，改规则后需重新验证。</span>
      <button className="ts-link" disabled={saved.loading || action.busy} onClick={saved.retry}>刷新记录</button>
    </div>
    {freeze && saved.data && <div className="ts-row">
      <input className="ts-control ts-question" aria-label="验证问题" value={question} maxLength={240} disabled={action.busy}
        placeholder="写下验证问题、对照条件与复核标准" onChange={e=>write(e.target.value)}/>
      <Button size="sm" disabled={!question.trim() || action.busy} loading={action.busy}
        onClick={()=>void action.start(signal=>labApi.freeze(record.run_id,question.trim(),signal),({frozen})=>{
          show("已冻结，验证日期须晚于 "+frozen.after); write(""); saved.retry();
        })}>冻结本次规则</Button>
    </div>}
    {record && (source?.execution!=="strict" || source.snapshot.startsWith("legacy-")) && <p className="text-warn">需使用包含完整来源的严格执行报告创建冻结记录。</p>}
    {success && <p role="status">{success}</p>}
    {saved.loading && <p role="status">读取冻结记录…</p>}
    {(saved.error || action.error) && <p role="alert" className="text-warn">{saved.error || action.error}</p>}
    {!saved.data?.items.length && saved.data && !record && <p className="ts-tip">尚无冻结记录。从严格执行的回测报告中写下验证问题并冻结。</p>}
    {saved.data?.items.map(item=><article key={item.id} className="ts-change">
      <div className="ts-row"><strong>{item.name} {item.version==null?"预设":"v"+item.version}</strong>
        <span className="ts-tip"><When iso={item.at} zone/> 冻结</span>
        <ReportLink className="ts-link" id={item.run_id} version={item.version}>原始报告</ReportLink>
      </div>
      <p>{item.question}</p>
      <div className="ts-row num"><span>{item.after} 之后</span><span>可验证 {item.forward_days} 日</span>
        <span className="ts-tip">冻结时已有 {item.seen} 次试验</span>
        <Button size="sm" disabled={action.busy || !(item.forward_days>0)}
          onClick={()=>void action.start(signal=>labApi.forward(item.id,signal),r=>open(r.run_id,{version:item.version,started:r.status==="running"}))}>
          {item.forward_days>0 ? "查看前向验证" : "等待新增交易日"}</Button>
      </div>
      {ending === item.id ? <div className="ts-row">
        <span className="text-warn">将移除验证问题和冻结凭据，已有报告按普通历史保留。</span>
        <Button size="sm" disabled={action.busy} onClick={()=>setEnding("")}>取消</Button>
        <Button size="sm" disabled={action.busy} onClick={()=>void action.start(signal=>labApi.forget(item.id,signal),()=>{
          setEnding(""); show(""); saved.retry();
        })}>确认结束验证</Button>
      </div> : <button className="ts-link" disabled={action.busy} onClick={()=>setEnding(item.id)}>结束验证</button>}
      <details className="ts-tip"><summary>冻结凭据</summary><p>快照 {item.snapshot}</p><p>签名 {item.signature}</p></details>
    </article>)}
  </div>;
}

export function ReportFreeze({ record }: { record: RunRecord }) {
  const [open, toggle] = useState(false);
  return <details className="panel ts-freeze" onToggle={e=>toggle(e.currentTarget.open)}>
    <summary>冻结验证 <span className="ts-tip">留出未见的未来区间</span></summary>
    {open && <Frozen key={record.run_id} target={reportTarget(record)} record={record}/>}
  </details>;
}
