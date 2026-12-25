/**
 * 任务中心的「数据源」一节:盘中过了报警线的来源(醒目标出)、今天各来源按原因分开的次数、正在用的候补、演练、已知答案自检(没通过的醒目标出)、按端点累计。
 * 读后端视图 source_overview(orchestrator/src/finance/source_overview.ts),每 30 秒重读(页面在后台时不读)。
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { pollEvery } from "@/lib/query/pollRules";

import { backend } from "../lib/backend";
import { queryKeys } from "../lib/query/keys";
import { beijingText } from "../../../core/lib/beijingTime.ts";
import { Button } from "./ui/Button";
import type { SelfCheckState, SourceOverview } from "../../../../../orchestrator/src/finance/contract/sources.ts";

export const sourceOverviewKey = queryKeys.app.any("source-overview");

export function SourcePanel() {
  const client = useQueryClient();
  const read = useQuery({ queryKey: sourceOverviewKey, queryFn: ({ signal }) => backend.sourceOverview(signal), refetchInterval: pollEvery(30_000), staleTime: 20_000 });
  const [busy, setBusy] = useState(false);
  const [runError, setRunError] = useState("");
  const run = async () => {
    setBusy(true); setRunError("");
    try { client.setQueryData(sourceOverviewKey, await backend.sourceSelfCheck()); }
    catch { setRunError("自检没跑完，请稍后重试。"); }
    finally { setBusy(false); }
  };
  return <SourcePanelView data={read.data ?? null} failed={read.isError} busy={busy} runError={runError} onRun={() => void run()} />;
}

const CAUSES = [
  { key: "ok", label: "取到" },
  { key: "broken", label: "坏了" },
  { key: "incomplete", label: "内容不全" },
  { key: "not_available", label: "还没有" },
  { key: "bad_params", label: "参数不对" },
] as const;
const triggerText = (c: SelfCheckState) => c.trigger === "schedule" ? `定时 ${c.slot ?? ""}` : c.trigger === "manual" ? "手动" : c.trigger === "cli" ? "命令行" : "";
const leftText = (ms: number) => { const m = Math.max(1, Math.ceil(ms / 60_000)); return m >= 60 ? `${Math.floor(m / 60)} 小时${m % 60 ? ` ${m % 60} 分钟` : ""}` : `${m} 分钟`; };

export interface SourcePanelViewProps {
  data: SourceOverview | null;
  /** 这次没读到(有上一份就照样摆着) */
  failed: boolean;
  busy: boolean;
  runError: string;
  onRun: () => void;
}

export function SourcePanelView({ data, failed, busy, runError, onRun }: SourcePanelViewProps) {
  const sc = data?.self_check;
  const today = data?.today ?? [];
  const sum = (k: (typeof CAUSES)[number]["key"]) => today.reduce((a, r) => a + r[k], 0);
  const faultTotal = sum("broken") + sum("incomplete");
  const over = data?.alarms.filter((a) => a.active) ?? [];
  const passed = data?.alarms.filter((a) => !a.active) ?? [];
  const problems = [over.length ? `${over.length} 个来源过了报警线` : "", sc?.alarm ? `${sc.failing.length} 项自检没通过` : ""].filter(Boolean);
  const head = !data ? (failed ? "读不到" : "正在读取") : problems.length ? problems.join("，") : faultTotal ? `今天故障 ${faultTotal} 次` : "今天没有故障";
  return <section aria-label="数据源" className="panel mb-4 p-3">
    <div className="flex flex-wrap items-center gap-3">
      <h2 className="text-body font-medium text-1">数据源</h2>
      <span className={`text-caption ${problems.length ? "err-icon text-1" : "text-2"}`}>{head}</span>
      {data && <span className="text-caption text-3">{beijingText(data.generated_at, "time-sec")} 的读数</span>}
      <Button size="sm" className="ml-auto" loading={busy} onClick={onRun}>{busy ? "正在自检" : "立即自检"}</Button>
    </div>
    {failed && <p role="status" className="mt-2 text-caption text-warning">数据源读数暂未更新，30 秒后再取{data ? "；下面是上一份" : ""}。</p>}
    {runError && <p role="alert" className="mt-2 text-caption alert-error">{runError}</p>}
    {!!over.length && <div role="alert" className="mt-3 alert-error text-body">
      <strong className="font-medium">数据源过了报警线</strong>
      <ul className="mt-1 space-y-1">{over.map((a) => <li key={`${a.source}|${a.iface}|${a.kind}`}>{a.text}</li>)}</ul>
    </div>}
    {!!passed.length && <p className="mt-3 text-caption text-2">今天早些时候过过报警线：{passed.map((a) => a.text).join("；")}</p>}
    {!!sc?.failing.length && <div role="alert" className="mt-3 alert-error text-body">
      <strong className="font-medium">自检没通过</strong>
      <ul className="mt-1 space-y-1">{sc.failing.map((c) => <li key={c.id}>{c.label}：{c.detail}{c.at && <span className="ml-2 text-caption text-2">{beijingText(c.at, "md-time")} · {triggerText(c)}</span>}</li>)}</ul>
    </div>}
    {data?.drills.map((d) => <p key={d.source} role="status" className="mt-3 alert-warn text-caption">{d.text}，还剩 {leftText(d.left_ms)}：这段时间{d.label}的请求一律当连不上，看候补能不能顶上，到点自动恢复。</p>)}
    {data && <>
      <div className="mt-3 grid gap-4 lg:grid-cols-2">
        <div>
          <h3 className="mb-2 text-caption text-2">已知答案自检</h3>
          <ul className="space-y-1.5 text-caption">
            {sc?.checks.map((c) => <li key={c.id} className="flex gap-2">
              <span className={c.ok === false ? "err-icon shrink-0 text-1" : "shrink-0 text-2"}>{c.ok === null ? "—" : c.ok ? "✓ 通过" : "没通过"}</span>
              <span className="min-w-0"><span className="text-1">{c.label}</span><span className="text-2">：{c.detail}</span>{c.at && <span className="ml-2 text-3">{beijingText(c.at, "md-time")} · {triggerText(c)}</span>}</span>
            </li>)}
          </ul>
          <p className="mt-2 text-caption text-3">交易日 {sc?.slots.join(" / ")} 自动跑；没通过的会一直标在上面，直到下一次通过。</p>
        </div>
        <div>
          <h3 className="mb-2 text-caption text-2">正在用候补的</h3>
          {data.fallbacks.length ? <ul className="space-y-1.5 text-caption">
            {data.fallbacks.map((f) => <li key={`${f.source}|${f.iface}`} className={f.cool_until ? "warn-icon text-1" : "text-2"}>{f.text}</li>)}
          </ul> : <p className="text-caption text-2">今天没有来源接口出过故障。</p>}
        </div>
      </div>
      <h3 className="mb-2 mt-4 text-caption text-2">今天各来源（北京时间 0 点起）</h3>
      {today.length ? <div className="overflow-auto"><table className="data-table num">
        <thead><tr><th>来源</th>{CAUSES.map((c) => <th key={c.key}>{c.label}</th>)}</tr></thead>
        <tbody>{today.map((r) => <tr key={`${r.source}|${r.iface}`}>
          <td className="text-left">{r.label}</td>
          {CAUSES.map((c) => <td key={c.key} className={(c.key === "broken" || c.key === "incomplete") && r[c.key] ? "text-warning" : ""}>{r[c.key]}</td>)}
        </tr>)}</tbody>
      </table></div> : <p className="text-caption text-2">今天还没有向来源取过数。</p>}
      <p className="mt-2 text-caption text-3">本机各进程合计。坏了（连不上、被拦、超时、读不出）和内容不全算故障；还没有（还没发布或超出保留期）、参数不对不算。演练时关掉的来源不计。</p>
      <details className="mt-3">
        <summary className="cursor-pointer text-caption text-2">按端点累计 · {data.endpoints.filter((r) => r.consecutive_failures > 0).length} 项最近失败</summary>
        <div className="mt-2 overflow-auto"><table className="data-table num">
          <thead><tr><th>来源端点</th><th>成功 / 故障</th><th>坏了</th><th>内容不全</th><th>还没有</th><th>参数不对</th><th>演练</th><th>缓存命中</th><th>直连成功率</th><th>近100次耗时 P50 / P95</th><th>最近访问</th></tr></thead>
          <tbody>{data.endpoints.map((r) => <tr key={r.endpoint}>
            <td className="text-left">{r.endpoint}</td>
            <td className={r.consecutive_failures ? "text-warning" : ""}>{r.success} / {r.failed}</td>
            <td>{r.broken}</td><td>{r.incomplete}</td><td>{r.not_available}</td><td>{r.bad_params}</td><td>{r.drill}</td><td>{r.cached}</td>
            <td>{r.success_rate == null ? "—" : `${(r.success_rate * 100).toFixed(1)}%`}</td>
            <td className="whitespace-nowrap">{r.p50_ms == null ? "—" : `${r.p50_ms} / ${r.p95_ms} ms`}<span className="ml-2 text-3">n={r.latency_samples}</span></td>
            <td className="whitespace-nowrap">{beijingText(r.last_at, "md-time")}</td>
          </tr>)}</tbody>
        </table></div>
        <p className="mt-2 text-caption text-3">从开始记起的累计；分原因的次数从这一版起才记，之前的只有成功 / 故障。缓存命中单列，成功次数不代表行情实时性。</p>
      </details>
    </>}
  </section>;
}
