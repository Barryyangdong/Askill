import { useState } from "react";
import { labApi, type Comparison } from "@/lib/tacticLab";
import { fmtPct, rangeLabel, type Indicator, type PanelStatus, type RunSettings, type TacticAst, type TodayReply, type TodayResult, type TodayTarget } from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { difference, outlineConditions, useExperiment, withoutCondition } from "./studio";

export function unwrapPreview(reply: TodayReply) {
  if (!reply.ok) throw new Error([reply.refused.reason, reply.refused.remedy].filter(Boolean).join(" · "));
  return reply.today;
}

export function SampleChange({ data }: { data: Comparison }) {
  return <div className="ts-row ts-tip num"><span>共有 {data.shared} 笔</span><span>新增 {data.only_after}</span>
    <span>移出 {data.only_before}</span><span>共有中变化 {data.changed}</span></div>;
}

export function SelectionChange({ before, after }: { before: TodayResult; after: TodayResult }) {
  if (before.date !== after.date) return <p className="text-warn">日期不一致，无法比较。</p>;
  const d = difference(before, after);
  return <div className="ts-change">
    <div className="ts-row num">
      <span>达标 {before.counts.passed} → {after.counts.passed}</span><span>入选 {before.counts.picked} → {after.counts.picked}</span>
      <span>缺数 {before.counts.missing} → {after.counts.missing}</span><span>共有 {d.shared.length}</span>
    </div>
    {([["新增",d.added],["移出",d.removed],["换位",d.reordered]] as const).map(([label,picks]) =>
      picks.length > 0 && <p key={label}><b>{label} {picks.length}</b>　{picks.map(p=>p.name+" "+p.code).join("　")}</p>)}
    {!d.added.length && !d.removed.length && !d.reordered.length && <p className="ts-tip">入选和顺序未变。</p>}
  </div>;
}

export function DraftImpact({ initial, current, panel, settings }: {
  initial: TacticAst; current: TacticAst; panel?: PanelStatus | null; settings?: RunSettings;
}) {
  const [day, setDay] = useState("");
  const date = day || panel?.last || "";
  const options = { date, execution: settings?.execution };
  const changed = JSON.stringify(initial) !== JSON.stringify(current);
  const task = useExperiment([initial,current,options,panel?.built_at], async signal => {
    const screen = async (t: TacticAst) => unwrapPreview(await labApi.preview({ tactic:{...t,name:t.name || "未保存草稿"} }, options, signal));
    const after = await screen(current);
    const before = changed && initial.name ? await screen(initial) : null;
    return { before, after };
  });
  const data = task.data;
  if (!panel?.first || !panel?.last || panel.ready === false) return null;
  return <div className="ts-draft">
    <div className="ts-row"><strong>盘后预演</strong>
      <input aria-label="草稿筛选日" type="date" className="ts-control" min={panel.first} max={panel.last} value={date} onChange={e=>setDay(e.target.value)} />
      <Button size="sm" loading={task.loading} disabled={task.loading} onClick={task.run}>{changed && initial.name ? "对比改动前后" : "预演草稿"}</Button>
      <span className="ts-tip">仅检查选股层，不保存</span></div>
    {task.error && <p className="text-warn" role="alert">{task.error}</p>}
    {data && (data.before ? <SelectionChange before={data.before} after={data.after}/> :
      <p>达标 {data.after.counts.passed} · 缺数 {data.after.counts.missing} · 入选 {data.after.counts.picked}　{data.after.picks.map(p=>p.name).join("　")}</p>)}
  </div>;
}

export function ConditionStudy({ target, ast, date, indicators, settings, allowHistory, baseline, onVariant, focusPath }: {
  target: TodayTarget; ast: TacticAst; date: string; indicators: readonly Indicator[];
  settings: RunSettings; allowHistory: boolean; baseline?: TodayResult; focusPath?: string; onVariant?: (ast:TacticAst)=>void;
}) {
  const paths = outlineConditions(ast);
  const [path, setPath] = useState(focusPath || paths[0]?.path || "");
  const day = useExperiment([target, date, path, settings.execution, baseline?.computed_at], async signal => {
    const options = { date, execution: settings.execution };
    const before = baseline ?? unwrapPreview(await labApi.preview(target, options, signal));
    const after = unwrapPreview(await labApi.preview(target, {...options, omit:path}, signal));
    return { before, after };
  });
  const hist = useExperiment([target, settings, path], signal=>labApi.ablate(target,settings,path,signal));
  if (!paths.length) return <p className="ts-tip">当前选股层没有可单独移除的条件。</p>;
  const busy = hist.loading || day.loading;
  return <>
    <div className="ts-row">
      <label className="ts-row">临时移除
        <select aria-label="临时移除的条件" className="ts-control" value={path} onChange={e=>setPath(e.target.value)}>
          {paths.map(p=><option key={p.path} value={p.path}>{p.label}　{indicators.find(i=>i.id===p.id)?.label ?? p.id}</option>)}
        </select></label>
      <Button size="sm" disabled={busy || !date} loading={day.loading} onClick={day.run}>比较当日</Button>
      <Button size="sm" disabled={busy || !allowHistory} loading={hist.loading} onClick={hist.run}>比较{rangeLabel(settings.range)}</Button>
      {onVariant && <button className="ts-link" type="button" onClick={()=>onVariant(withoutCondition(ast,path))}>复制为变体</button>}
    </div>
    <p className="ts-tip">固定其他条件，比较原规则与移除后的结果。{!allowHistory && "历史对照需先通过回测预检。"}差异不代表因果。</p>
    {day.error && <p role="alert" className="text-warn">{day.error}</p>}
    {day.data && <SelectionChange {...day.data} />}
    {hist.error && <p role="alert" className="text-warn">{hist.error}</p>}
    {hist.data && <div className="ts-change">
      <strong>{hist.data.label}</strong>
      <table className="w-full num"><thead><tr><th className="font-normal text-3">历史样本</th><th className="font-normal text-3">笔数</th><th className="font-normal text-3">天数</th><th className="font-normal text-3">平均收益</th><th className="font-normal text-3">胜率</th></tr></thead>
        <tbody>{[hist.data.before, hist.data.after].map((s,i)=><tr key={i}><td>{i?"移除后":"原规则"}</td>
          <td>{s.n}</td><td>{s.days}</td><td>{fmtPct(s.avg,2,true)}</td><td>{fmtPct(s.win)}</td></tr>)}</tbody>
      </table>
      <SampleChange data={hist.data}/>
    </div>}
  </>;
}
