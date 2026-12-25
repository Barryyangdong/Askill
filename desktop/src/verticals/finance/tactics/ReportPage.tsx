/**
 * 回测报告页 `/modes/report/:runId`：按 runId 取一次回测的完整记录；还在跑就隔一会儿再取，跑完画报告。
 * 被拒绝（面板是空的、区间在未来……）原样写出原因和怎么办；出错写原因。不把样本登记给 AI。
 */
import { useEffect, useState } from "react";
import { Link, useParams, useLocation } from "react-router-dom";
import { X } from "lucide-react";
import "./tactics.css";

import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { Panel } from "@/components/ui/Panel";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { When } from "./When";
import { ReportTrail } from "./ModeReturn";
import { rangeLabel, tacticsApi, type RunRecord } from "@/lib/tactics";
import { ReportView, TACTIC_DISCLAIMER } from "./ReportView";
import { ownerLabel, reportOrigin, tacticDetailHref } from "./reportModel";
import { useRunRecord, type RunLoad } from "./reportLoad";

const POLL_MS = 2000;

export type ReportLoad = RunLoad<RunRecord>;

/** 没跑成、出错、取消的报告：回到这条战法的回测设置重新来一次（设置在那边改） */
function Rerun({ owner }: { owner: RunRecord["owner"] }) {
  const { search } = useLocation();
  return <Link className="ts-jump" to={tacticDetailHref(owner, reportOrigin(search))} state={{ deck: "run" }}>回去重新回测</Link>;
}

export interface ReportCancel { onCancel: () => void; busy: boolean; error: string }

/** 取到之后的样子（不含取数）：测试直接传状态渲染。`cancel`：回测中时给「取消」用 */
export function TacticReportBody({ load, onRetry, cancel, hide }: { hide?: boolean; load: ReportLoad; onRetry?: () => void; cancel?: ReportCancel }) {
  if (load.state === "loading") {
    return <Panel title="回测报告"><p role="status" className="text-caption text-3">正在读取…</p><div className="skeleton mt-2 h-4 w-1/2" /><div className="skeleton mt-2 h-4 w-2/3" /></Panel>;
  }
  if (load.state === "offline") {
    return (
      <Panel title="回测报告">
        <p role="status" className="text-body text-2">暂时没读到这份回测：{load.why}</p>
        <p className="mt-1 text-caption text-3">正在自动重试，连上后这里自己显示。回测记录不会因为这次没读到而丢。</p>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <ReportTrail kind="tactic" />
          {onRetry && <Button size="sm" onClick={onRetry}>现在再读一次</Button>}
        </div>
      </Panel>
    );
  }
  if (load.state === "missing") {
    return (
      <Panel title="回测报告">
        <p className="text-body text-2">这份回测没找到：{load.why}</p>
        <p className="mt-1 text-caption text-3">每条战法只留最近 20 次回测，更早的会被清掉；战法删了会先进回收区，30 天内恢复它，回测也跟着回来。</p>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <ReportTrail kind="tactic" />
          {onRetry && <Button size="sm" onClick={onRetry}>再读一次</Button>}
        </div>
      </Panel>
    );
  }
  const r = load.record;
  const title = <>{r.name} <span className="num font-normal text-3">{ownerLabel(r)}</span></>;
  const trail = <ReportTrail kind="tactic" owner={r.owner} />;
  if (r.status === "running") {
    return (
      <div className="mx-auto max-w-screen-xl">
        <div className="mb-2">{trail}</div>
        <Panel title={title}>
          <p role="status" className="flex flex-wrap items-center gap-2 text-body text-1"><span className="h-1.5 w-1.5 rounded-full bg-warn" aria-hidden="true" />回测中
            {cancel && <Button size="sm" variant="ghost" icon={<X />} loading={cancel.busy} disabled={cancel.busy} title="停掉这次回测；不留半截的统计" onClick={cancel.onCancel}>取消</Button>}
          </p>
          <p className="num mt-1 text-caption text-3"><When iso={r.started_at} zone /> 开始 · {rangeLabel(r.settings.range)} · 正在按日模拟成交、仓位与净值，完成后自动显示报告。</p>
          {load.stale && <p role="status" className="mt-1 text-caption text-2">暂时没读到进度，正在重新连接。回测在后台照常跑，不用重新提交。</p>}
          {cancel?.error && <Notice tone="error" role="alert" className="mt-2 text-caption text-2">没取消成：{cancel.error}</Notice>}
        </Panel>
      </div>
    );
  }
  if (r.status === "cancelled") {
    return (
      <div className="mx-auto max-w-screen-xl">
        <div className="mb-2">{trail}</div>
        <Panel title={title} meta={<span className="num"><When iso={r.started_at} zone /> · {rangeLabel(r.settings.range)}</span>}>
          <p className="text-body font-medium text-1">这次回测已取消，没有生成统计。</p>
          <p className="mt-1 text-caption text-2">{r.finished_at ? <><When iso={r.finished_at} zone className="num" /> 停下的。</> : null}取消的回测不留半截结果。</p>
          <p className="mt-2 text-caption"><Rerun owner={r.owner} /></p>
          <p className="mt-3 border-t border-line pt-2 text-caption text-3">{TACTIC_DISCLAIMER}。</p>
        </Panel>
      </div>
    );
  }
  if (r.status === "refused" || r.status === "failed" || !r.report) {
    return (
      <div className="mx-auto max-w-screen-xl">
        <div className="mb-2">{trail}</div>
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
          <p className="mt-2 text-caption"><Rerun owner={r.owner} /></p>
          <p className="mt-3 border-t border-line pt-2 text-caption text-3">{TACTIC_DISCLAIMER}。</p>
        </Panel>
      </div>
    );
  }
  return (
    <div>
      <div className="tro-report mx-auto mb-2 flex flex-wrap items-center justify-between gap-2">{trail}<span className="text-caption text-3">{TACTIC_DISCLAIMER}</span></div>
      <ReportView record={r} hide={hide} />
    </div>
  );
}

export function TacticReportPage() {
  const { runId = "" } = useParams();
  const { on: hide } = usePrivacyMode();
  // 首屏不带样本明细：明细是报告里最大的一块，由样本明细那一节自己一页一页取
  const { load, retry } = useRunRecord(runId, (id, signal) => tacticsApi.runGet(id, signal, { samples: false }), POLL_MS);
  const {hash} = useLocation();
  useEffect(()=>{
    if (hash!=="#tactic-samples" || load.state!=="ready" || load.record.run_id!==runId || load.record.status!=="done") return;
    const h=window.requestAnimationFrame(()=>document.getElementById("tactic-samples")?.scrollIntoView({block:"start"}));
    return ()=>window.cancelAnimationFrame(h);
  },[hash,load,runId]);
  const [cancel, setCancel] = useState({ busy: false, error: "" });
  const onCancel = async () => {
    setCancel({ busy: true, error: "" });
    try { await tacticsApi.runCancel(runId); setCancel({ busy: false, error: "" }); retry(); }
    catch (e) { setCancel({ busy: false, error: e instanceof Error ? e.message : "原因不明" }); }
  };
  return <TacticReportBody load={load} hide={hide} onRetry={retry} cancel={{ onCancel: () => void onCancel(), ...cancel }} />;
}
