/** 多战法回测对比：每条战法取最近一次完成的回测，按实际区间、快照和参数分组对照，不重新计算。 */
import { useEffect, useState } from "react";
import { X } from "lucide-react";

import { IconButton } from "@/components/ui/IconButton";
import { callBackend } from "@/lib/backend";
import { fmtPct, LOW_SAMPLE_N, TACTIC_FOOTNOTE, type RunSummary, type TacticsView } from "@/lib/tactics";
import { deltaOf } from "./compare";
import { ReportLink } from "./runDesk";
import { settingsBrief } from "./settingsModel";

type Comparison = { groups: RunSummary[][]; unmatched: { run: RunSummary; reason: string }[] };
const nameOf = (run: RunSummary) => run.name + (run.owner.kind === "preset" ? " · 预设" : " · v" + run.owner.version);
const drawdown = (run: RunSummary) => run.stats?.nav_drawdown_pct == null ? null : -run.stats.nav_drawdown_pct;

function Metric({ value, base, signed }: { value?: number | null; base?: number | null; signed?: boolean }) {
  return <td className="num px-2 text-right">
    {fmtPct(value, 2, signed)}
    {value != null && base != null && <div className="text-micro text-3">{deltaOf(value, base, "pp").text}</div>}
  </td>;
}

export function ComparisonView({ data }: { data: Comparison }) {
  const [selected, setSelected] = useState("");
  const { groups, unmatched } = data;
  const group = groups.find(rows => rows.some(r => r.run_id === selected)) ?? groups[0] ?? [];
  const ref = group.find(r => r.run_id === selected) ?? group[0];
  const count = groups.reduce((sum, rows) => sum + rows.length, unmatched.length);
  return <div className="mt-3 space-y-2 text-caption text-2">
    {count < 2 && <p>先用相同设置分别完成两条不同战法的回测，再回来对比。可以直接从预设战法开始。</p>}
    {(groups.length > 1 || unmatched.length > 0) && <p className="text-warn">
      回测区间、快照、执行参数或持有期不同，或记录不全，不能直接对比。{groups.length > 1 && "切换基准可查看其他组。"}请用相同设置重新回测。
    </p>}
    {ref && <>
      <label className="flex items-center gap-2">
        <span className="shrink-0">对比基准</span>
        <select className="max-w-full min-w-0 rounded-md border border-line bg-layer px-2 py-1.5 text-1"
          value={ref.run_id} onChange={e => setSelected(e.target.value)}>
          {groups.map((rows, i) => <optgroup key={rows[0]?.run_id} label={"第 " + (i + 1) + " 组 · " + rows.length + " 条战法"}>
            {rows.map(run => <option key={run.run_id} value={run.run_id}>{nameOf(run)} · {run.range?.start} 至 {run.range?.end}</option>)}
          </optgroup>)}
        </select>
      </label>
      <p>第 {groups.indexOf(group) + 1} 组 · {group.length} 条战法 · {ref.range?.start} 至 {ref.range?.end} · 持有 {ref.default_hold} 天档 · {ref.forward ? "前向验证" : ref.provenance?.execution === "explore" ? "探索模式" : "严格模式"}</p>
      <p className="text-3">{settingsBrief(ref.settings)} · 快照 <span title={ref.provenance?.snapshot}>{ref.provenance?.snapshot.slice(0, 12)}</span></p>
      {group.length === 1 && count >= 2 && <p>本组暂无相同口径的第二条战法。</p>}
      <div className="max-h-[360px] overflow-auto">
        <table aria-label="同口径战法回测" className="tc-table w-full min-w-[710px] text-right text-caption">
          <thead className="sticky top-0 bg-layer"><tr>
            <th className="text-left">战法与版本</th>
            {["样本数", "已平仓", "平仓胜率", "单笔平均收益", "累计收益率", "最大回撤"].map(label => <th className="px-2 text-right" key={label}>{label}</th>)}
          </tr></thead>
          <tbody>{[ref, ...group.filter(run => run !== ref)].map(run => {
            const s = run.stats, base = run === ref ? null : ref;
            return <tr key={run.run_id} className={base ? "" : "bg-selected"}>
              <td className="max-w-[220px] py-2 text-left">
                <ReportLink id={run.run_id} version={run.owner.version} className="text-accent hover:underline">{nameOf(run)}</ReportLink>
                {!base && <span className="ml-2 text-micro">基准</span>}
                {s?.nav_return_pct == null && <div className="text-micro text-3">{s?.nav_reason || "缺少净值数据"}</div>}
              </td>
              <td className="num px-2">{s?.n ?? "—"}</td>
              <td className="num px-2">{s?.nav_closed ?? "—"}
                {s?.nav_closed != null && s.nav_closed < LOW_SAMPLE_N && <div className="text-micro text-warn">样本少</div>}
              </td>
              <Metric value={s?.nav_win_rate} base={base?.stats?.nav_win_rate} />
              <Metric value={s?.nav_avg_return_pct} base={base?.stats?.nav_avg_return_pct} signed />
              <Metric value={s?.nav_return_pct} base={base?.stats?.nav_return_pct} signed />
              <Metric value={drawdown(run)} base={base ? drawdown(base) : null} />
            </tr>;
          })}</tbody>
        </table>
      </div>
      <p className="text-3">点战法名查看报告。胜率与单笔平均收益只计模拟平仓交易，累计收益按仓位计算。箭头表示相对基准的差值，单位为百分点。</p>
    </>}
    {unmatched.map(({ run, reason }) => <p key={run.run_id}>
      <ReportLink id={run.run_id} className="text-accent">{nameOf(run)}</ReportLink>{run.range && " · " + run.range.start + " 至 " + run.range.end} · {reason}，未纳入对比
    </p>)}
    <p className="text-3">{TACTIC_FOOTNOTE}</p>
  </div>;
}

function ComparisonResults({ stamp }: { stamp: string }) {
  const [data, setData] = useState<Comparison | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    setFailed(false);
    setData(null);
    callBackend<Comparison>("/view/tactics", {
      method: "POST", body: JSON.stringify({ action: "compare_tactics" }), signal: ctl.signal,
    }).then(res => { if (!ctl.signal.aborted) setData(res); })
      .catch(() => { if (!ctl.signal.aborted) setFailed(true); });
    return () => ctl.abort();
  }, [stamp, retry]);
  if (failed) return <p role="alert" className="mt-2 text-caption">暂时无法读取回测结果。<button type="button" className="text-accent" onClick={() => setRetry(n => n + 1)}>重试</button></p>;
  return data ? <ComparisonView data={data} /> : <p role="status" className="mt-2 text-caption text-3">正在核对回测口径…</p>;
}

export function TacticComparison({ view, onClose }: { view: TacticsView; onClose: () => void }) {
  const stamp = JSON.stringify([...view.presets, ...view.tactics].map(t => [t.id, t.last_run?.run_id, t.last_run?.status]));
  return <section aria-label="多战法回测对比" className="panel mb-3 min-w-0 p-4">
    <div className="flex items-center justify-between">
      <h3 className="text-body font-medium text-1">多战法回测对比</h3>
      <IconButton label="收起回测对比" icon={<X />} onClick={onClose} />
    </div>
    <p className="text-caption text-2">每条战法取最近一次完成的回测，按实际区间和参数分组，无需重新计算。</p>
    <ComparisonResults stamp={stamp} />
  </section>;
}
