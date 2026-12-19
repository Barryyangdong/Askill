/**
 * 模式报告页 `/modes/mode-report/:runId`：按 runId 取一次模式回测的完整记录；还在跑就隔一会儿再取，跑完画报告。
 * 被拒绝（面板是空的、区间在未来……）原样写出原因和怎么办；出错写原因。不把样本登记给 AI。
 */
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, X } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { Panel } from "@/components/ui/Panel";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { When } from "./When";
import { rangeLabel, tacticsApi, type ModeRunRecord } from "@/lib/tactics";
import { ModeReportView } from "./ModeReportView";
import { MODE_FOOTNOTE } from "./modeModel";

const POLL_MS = 1500;
const backClass = "inline-flex items-center gap-1 text-caption text-2 underline-offset-2 hover:text-1 hover:underline";

export type ModeReportLoad =
  | { state: "loading" }
  | { state: "missing"; why: string }
  | { state: "ready"; record: ModeRunRecord };

const backTo = (id?: string) => `/modes${id ? `?m=${encodeURIComponent(id)}` : ""}`;

export interface ReportCancel { onCancel: () => void; busy: boolean; error: string }

/** 取到之后的样子（不含取数）：测试直接传状态渲染。`cancel`：回测中时给「取消」用 */
export function ModeReportBody({ load, onRetry, cancel, hide }: { load: ModeReportLoad; onRetry?: () => void; cancel?: ReportCancel; hide?: boolean }) {
  if (hide) return (
    <Panel title="模式报告">
      <p role="status" className="text-body text-2">隐私模式已隐藏完整报告。关闭隐私模式后即可查看模拟资金、曲线和逐笔交易。</p>
      <Link className={`${backClass} mt-3`} to={backTo()}><ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />回交易模式</Link>
    </Panel>
  );
  if (load.state === "loading") {
    return <Panel title="模式报告"><p role="status" className="text-caption text-3">正在读取…</p><div className="skeleton mt-2 h-4 w-1/2" /><div className="skeleton mt-2 h-4 w-2/3" /></Panel>;
  }
  if (load.state === "missing") {
    return (
      <Panel title="模式报告">
        <p className="text-body text-2">这份模式回测没找到：{load.why}</p>
        <p className="mt-1 text-caption text-3">每个模式只留最近 20 次回测，更早的会被清掉；模式删了会先进回收区，30 天内恢复它，回测也跟着回来。</p>
        <p className="mt-3 flex flex-wrap items-center gap-3">
          <Link className={backClass} to={backTo()}><ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />回交易模式</Link>
          {onRetry && <button type="button" className={backClass} onClick={onRetry}>再读一次</button>}
        </p>
      </Panel>
    );
  }
  const r = load.record;
  const title = <>{r.name} <span className="num font-normal text-3">v{r.mode_version}</span></>;
  const back = <Link className={backClass} to={backTo(r.mode_id)}><ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />回交易模式</Link>;
  if (r.status === "running") {
    return (
      <div className="mx-auto max-w-screen-xl">
        <p className="mb-2">{back}</p>
        <Panel title={title}>
          <p role="status" className="flex flex-wrap items-center gap-2 text-body text-1"><span className="h-1.5 w-1.5 rounded-full bg-warn" aria-hidden="true" />回测中
            {cancel && <Button size="sm" variant="ghost" icon={<X />} loading={cancel.busy} disabled={cancel.busy} title="停掉这次回测；不留半截的统计" onClick={cancel.onCancel}>取消</Button>}
          </p>
          <p className="num mt-1 text-caption text-3"><When iso={r.started_at} zone /> 开始 · {rangeLabel(r.settings.range)} · 跑完这页自己会更新，一般几秒到一两分钟。</p>
          {cancel?.error && <Notice tone="error" role="alert" className="mt-2 text-caption text-2">没取消成：{cancel.error}</Notice>}
        </Panel>
      </div>
    );
  }
  if (r.status === "cancelled") {
    return (
      <div className="mx-auto max-w-screen-xl">
        <p className="mb-2">{back}</p>
        <Panel title={title} meta={<span className="num"><When iso={r.started_at} zone /> · {rangeLabel(r.settings.range)}</span>}>
          <p className="text-body font-medium text-1">这次回测已取消，没有生成统计。</p>
          <p className="mt-1 text-caption text-2">{r.finished_at ? <><When iso={r.finished_at} zone className="num" /> 停下的。</> : null}取消的回测不留半截结果；要看统计，回去重新回测一次。</p>
          <p className="mt-3 border-t border-line pt-2 text-caption text-3">{MODE_FOOTNOTE}。</p>
        </Panel>
      </div>
    );
  }
  if (r.status === "refused" || r.status === "failed" || !r.report) {
    return (
      <div className="mx-auto max-w-screen-xl">
        <p className="mb-2">{back}</p>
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
          <p className="mt-3 border-t border-line pt-2 text-caption text-3">{MODE_FOOTNOTE}。</p>
        </Panel>
      </div>
    );
  }
  return (
    <div>
      <p className="mx-auto mb-2 max-w-screen-xl">{back}</p>
      <ModeReportView record={r} />
    </div>
  );
}

export function ModeReportPage() {
  const { runId = "" } = useParams();
  const { on: hide } = usePrivacyMode();
  // 开启隐私模式时卸载请求和轮询，关闭后再读取当前地址的报告。
  if (hide) return <ModeReportBody hide load={{ state: "loading" }} />;
  return <VisibleModeReport key={runId} runId={runId} />;
}

function VisibleModeReport({ runId }: { runId: string }) {
  const [load, setLoad] = useState<ModeReportLoad>({ state: "loading" });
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
        const record = await tacticsApi.modeRunGet(runId, { samples: false }, ctl.signal);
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
    try { await tacticsApi.modeRunCancel(runId); setCancel({ busy: false, error: "" }); setTick((n) => n + 1); }
    catch (e) { setCancel({ busy: false, error: e instanceof Error ? e.message : "原因不明" }); }
  };
  return <ModeReportBody load={load} onRetry={() => setTick((n) => n + 1)} cancel={{ onCancel: () => void onCancel(), ...cancel }} />;
}
