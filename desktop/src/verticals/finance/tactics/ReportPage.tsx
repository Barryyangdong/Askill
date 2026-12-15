/**
 * 回测报告页 `/modes/report/:runId`：按 runId 取一次回测的完整记录；还在跑就隔一会儿再取，跑完画报告。
 * 被拒绝（面板是空的、区间在未来……）原样写出原因和怎么办；出错写原因。不把样本登记给 AI。
 */
import { useEffect, useState } from "react";
import { Link, useParams, useLocation } from "react-router-dom";
import { ArrowLeft, X } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { Panel } from "@/components/ui/Panel";
import { When } from "./When";
import { rangeLabel, tacticsApi, type RunRecord } from "@/lib/tactics";
import { ReportView, TACTIC_DISCLAIMER } from "./ReportView";
import { backHref, ownerLabel } from "./reportModel";

import type { ResultTarget } from "./runDesk";

const POLL_MS = 2000;
const backClass = "inline-flex items-center gap-1 text-caption text-2 underline-offset-2 hover:text-1 hover:underline";

export type ReportLoad =
  | { state: "loading" }
  | { state: "missing"; why: string }
  | { state: "ready"; record: RunRecord };

export interface ReportCancel { onCancel: () => void; busy: boolean; error: string }

/** 取到之后的样子（不含取数）：测试直接传状态渲染。`cancel`：回测中时给「取消」用 */
export function TacticReportBody({ load, onRetry, cancel, embedded }: { embedded?: boolean; load: ReportLoad; onRetry?: () => void; cancel?: ReportCancel }) {
  if (load.state === "loading") {
    return <Panel title="回测报告"><p role="status" className="text-caption text-3">正在读取…</p><div className="skeleton mt-2 h-4 w-1/2" /><div className="skeleton mt-2 h-4 w-2/3" /></Panel>;
  }
  if (load.state === "missing") {
    return (
      <Panel title="回测报告">
        <p className="text-body text-2">这份回测没找到：{load.why}</p>
        <p className="mt-1 text-caption text-3">每条战法只留最近 20 次回测，更早的会被清掉；战法删了会先进回收区，30 天内恢复它，回测也跟着回来。</p>
        <p className="mt-3 flex flex-wrap items-center gap-3">
          <Link className={backClass} to="/modes/tactics"><ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />回战法库</Link>
          {onRetry && <button type="button" className={backClass} onClick={onRetry}>再读一次</button>}
        </p>
      </Panel>
    );
  }
  const r = load.record;
  const title = <>{r.name} <span className="num font-normal text-3">{ownerLabel(r)}</span></>;
  const back = <Link className={backClass} to={backHref(r)}><ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />回战法库</Link>;
  if (r.status === "running") {
    return (
      <div className="mx-auto max-w-screen-xl">
        {!embedded && <p className="mb-2">{back}</p>}
        <Panel title={title}>
          <p role="status" className="flex flex-wrap items-center gap-2 text-body text-1"><span className="h-1.5 w-1.5 rounded-full bg-warn" aria-hidden="true" />回测中
            {cancel && <Button size="sm" variant="ghost" icon={<X />} loading={cancel.busy} disabled={cancel.busy} title="停掉这次回测；不留半截的统计" onClick={cancel.onCancel}>取消</Button>}
          </p>
          <p className="num mt-1 text-caption text-3"><When iso={r.started_at} zone /> 开始 · {rangeLabel(r.settings.range)} · 正在按日模拟成交、仓位与净值，完成后自动显示报告。</p>
          {cancel?.error && <Notice tone="error" role="alert" className="mt-2 text-caption text-2">没取消成：{cancel.error}</Notice>}
        </Panel>
      </div>
    );
  }
  if (r.status === "cancelled") {
    return (
      <div className="mx-auto max-w-screen-xl">
        {!embedded && <p className="mb-2">{back}</p>}
        <Panel title={title} meta={<span className="num"><When iso={r.started_at} zone /> · {rangeLabel(r.settings.range)}</span>}>
          <p className="text-body font-medium text-1">这次回测已取消，没有生成统计。</p>
          <p className="mt-1 text-caption text-2">{r.finished_at ? <><When iso={r.finished_at} zone className="num" /> 停下的。</> : null}取消的回测不留半截结果。</p>
          <p className="mt-3 border-t border-line pt-2 text-caption text-3">{TACTIC_DISCLAIMER}。</p>
        </Panel>
      </div>
    );
  }
  if (r.status === "refused" || r.status === "failed" || !r.report) {
    return (
      <div className="mx-auto max-w-screen-xl">
        {!embedded && <p className="mb-2">{back}</p>}
        <Panel title={title} meta={<span className="num"><When iso={r.started_at} zone /> · {rangeLabel(r.settings.range)}</span>}>
          {r.status === "refused" && r.refused ? (
            <>
              <p className="text-body font-medium text-1">这次没跑成，没有生成统计。</p>
              <Notice className="mt-2 text-body text-1">{r.refused.reason}</Notice>
              {r.refused.remedy && <p className="mt-1 text-caption text-2">怎么办：{r.refused.remedy}</p>}
            </>
          ) : (
            <>
              <p className="text-body font-medium text-1">回测出错，没有生成统计。</p>
              <Notice tone="error" role="alert" className="mt-2 text-body text-1">{r.error || "没有留下原因"}</Notice>
            </>
          )}
          <p className="mt-3 border-t border-line pt-2 text-caption text-3">{TACTIC_DISCLAIMER}。</p>
        </Panel>
      </div>
    );
  }
  return (
    <div>
      <p className="tro-report mx-auto mb-2 flex flex-wrap items-center justify-between gap-2">{back}<span className="text-caption text-3">{TACTIC_DISCLAIMER}</span></p>
      <ReportView record={r} />
    </div>
  );
}

export function TacticReportPage() {
  const { runId = "" } = useParams();
  const [load, setLoad] = useState<ReportLoad>({ state: "loading" });
  const {hash} = useLocation();
  useEffect(()=>{
    if (hash!=="#tactic-samples" || load.state!=="ready" || load.record.run_id!==runId || load.record.status!=="done") return;
    const h=window.requestAnimationFrame(()=>document.getElementById("tactic-samples")?.scrollIntoView({block:"start"}));
    return ()=>window.cancelAnimationFrame(h);
  },[hash,load,runId]);
  const [tick, setTick] = useState(0);
  const [cancel, setCancel] = useState({ busy: false, error: "" });
  useEffect(() => {
    if (!runId) { setLoad({ state: "missing", why: "地址里没有回测编号" }); return; }
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let alive = true;
    const pull = async () => {
      try {
        // 首屏不带样本明细：明细是报告里最大的一块，由样本明细那一节自己一页一页取
        const record = await tacticsApi.runGet(runId, ctl.signal, { samples: false });
        if (!alive) return;
        setLoad({ state: "ready", record });
        if (record.status === "running") timer = setTimeout(() => void pull(), POLL_MS);
      } catch (e) {
        if (!alive || ctl.signal.aborted) return;
        setLoad({ state: "missing", why: e instanceof Error ? e.message : "没读到" });
      }
    };
    setLoad({ state: "loading" });
    void pull();
    return () => { alive = false; ctl.abort(); if (timer) clearTimeout(timer); };
  }, [runId, tick]);
  const onCancel = async () => {
    setCancel({ busy: true, error: "" });
    try { await tacticsApi.runCancel(runId); setCancel({ busy: false, error: "" }); setTick((n) => n + 1); }
    catch (e) { setCancel({ busy: false, error: e instanceof Error ? e.message : "原因不明" }); }
  };
  return <TacticReportBody load={load} onRetry={() => setTick((n) => n + 1)} cancel={{ onCancel: () => void onCancel(), ...cancel }} />;
}

/** 结果只在对应战法、版本内显示。进行中的任务由战法库观察，结束后才读取报告。 */
export function InlineReport({target}:{target: ResultTarget}) {
  const [load, setLoad] = useState<ReportLoad>({state:"loading"});
  const [revision,retry] = useState(0);
  const {id,owner,samples} = target;
  const kind=owner.kind, key=owner.id, version=owner.version;
  useEffect(() => {
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout>, retries = 0;
    const pull = async () => {
      try {
        const record = await tacticsApi.runGet(id,ctl.signal,{samples:false});
        if (ctl.signal.aborted) return;
        if (record.run_id!==id || record.owner.kind!==kind || record.owner.id!==key || record.owner.version!==version) {
          setLoad({state:"missing",why:"这份结果与所选战法或版本不一致，请重新选择。"});
          return;
        }
        setLoad({state:"ready",record});
        if (record.status==="running") timer=setTimeout(pull,2500);
      } catch (error) {
        if (ctl.signal.aborted) return;
        if (++retries <= 2) { timer=setTimeout(pull,1200*retries); return; }
        setLoad({state:"missing",why:error instanceof Error ? error.message : "未读到这次结果"});
      }
    };
    setLoad({state:"loading"});
    timer=setTimeout(pull,0);
    return () => { ctl.abort(); clearTimeout(timer); };
  },[id,kind,key,version,revision]);
  useEffect(() => {
    if (samples && load.state==="ready" && load.record.status==="done") {
      const frame=requestAnimationFrame(()=>document.getElementById("tactic-samples")?.scrollIntoView({block:"start"}));
      return ()=>cancelAnimationFrame(frame);
    }
  },[load,samples]);
  if (load.state==="missing") return <div role="alert" className="panel p-3 text-caption text-2">
    {load.why} <Button size="sm" onClick={()=>retry(n=>n+1)}>重新读取</Button>
  </div>;
  if (load.state==="ready" && load.record.status==="done" && load.record.report) {
    return <ReportView record={load.record}/>;
  }
  return <TacticReportBody load={load} embedded/>;
}
