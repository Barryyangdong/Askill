/**
 * 模式报告页 `/modes/mode-report/:runId`：按 runId 取一次模式回测的完整记录；还在跑就隔一会儿再取，跑完画报告。
 * 被拒绝（面板是空的、区间在未来……）原样写出原因和怎么办；出错写原因。不把样本登记给 AI。
 */
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";

import { Notice } from "@/components/ui/Notice";
import { Panel } from "@/components/ui/Panel";
import { fmtWhen, rangeLabel, tacticsApi, type ModeRunRecord } from "@/lib/tactics";
import { ModeReportView } from "./ModeReportView";
import { MODE_FOOTNOTE } from "./modeModel";

const POLL_MS = 1500;
const backClass = "inline-flex items-center gap-1 text-caption text-2 underline-offset-2 hover:text-1 hover:underline";

export type ModeReportLoad =
  | { state: "loading" }
  | { state: "missing"; why: string }
  | { state: "ready"; record: ModeRunRecord };

const backTo = (id?: string) => `/modes?view=modes${id ? `&m=${encodeURIComponent(id)}` : ""}`;

/** 取到之后的样子（不含取数）：测试直接传状态渲染 */
export function ModeReportBody({ load, onRetry }: { load: ModeReportLoad; onRetry?: () => void }) {
  if (load.state === "loading") {
    return <Panel title="模式报告"><p role="status" className="text-caption text-3">正在读取…</p><div className="skeleton mt-2 h-4 w-1/2" /><div className="skeleton mt-2 h-4 w-2/3" /></Panel>;
  }
  if (load.state === "missing") {
    return (
      <Panel title="模式报告">
        <p className="text-body text-2">这份模式回测没找到：{load.why}</p>
        <p className="mt-1 text-caption text-3">每个模式只留最近 20 次回测，更早的会被清掉；模式删了，它的回测也一起删。</p>
        <p className="mt-3 flex flex-wrap items-center gap-3">
          <Link className={backClass} to={backTo()}><ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />回模式</Link>
          {onRetry && <button type="button" className={backClass} onClick={onRetry}>再读一次</button>}
        </p>
      </Panel>
    );
  }
  const r = load.record;
  const title = <>{r.name} <span className="num font-normal text-3">v{r.mode_version}</span></>;
  const back = <Link className={backClass} to={backTo(r.mode_id)}><ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />回模式</Link>;
  if (r.status === "running") {
    return (
      <div className="mx-auto max-w-screen-xl">
        <p className="mb-2">{back}</p>
        <Panel title={title}>
          <p role="status" className="flex items-center gap-2 text-body text-1"><span className="h-1.5 w-1.5 rounded-full bg-warn" aria-hidden="true" />回测中</p>
          <p className="num mt-1 text-caption text-3">{fmtWhen(r.started_at)} 开始 · {rangeLabel(r.settings.range)} · 跑完这页自己会更新，一般几秒到一两分钟。</p>
        </Panel>
      </div>
    );
  }
  if (r.status === "refused" || r.status === "failed" || !r.report) {
    return (
      <div className="mx-auto max-w-screen-xl">
        <p className="mb-2">{back}</p>
        <Panel title={title} meta={<span className="num">{fmtWhen(r.started_at)} · {rangeLabel(r.settings.range)}</span>}>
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
  const [load, setLoad] = useState<ModeReportLoad>({ state: "loading" });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!runId) { setLoad({ state: "missing", why: "地址里没有回测编号" }); return; }
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let alive = true;
    const pull = async () => {
      try {
        const record = await tacticsApi.modeRunGet(runId, {}, ctl.signal);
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
  return <ModeReportBody load={load} onRetry={() => setTick((n) => n + 1)} />;
}
