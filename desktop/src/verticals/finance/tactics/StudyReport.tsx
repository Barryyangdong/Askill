import { useState } from "react";
import { Link } from "react-router-dom";
import { Panel } from "@/components/ui/Panel";
import { labApi } from "@/lib/tacticLab";
import { fmtPct, toneOf, type RunRecord, type TacticReport, type TacticAudit } from "@/lib/tactics";
import { SampleChange } from "./ConditionStudy";
import { reportTarget, simulationHref, useResearch } from "./studio";
import "./studio.css";

export function useSampleCompare(r: RunRecord, active: boolean) {
  return useResearch(active && r.previous ? JSON.stringify([r.run_id,r.previous.run_id]) : null,
    signal=>labApi.compare(r.run_id,r.previous!.run_id,signal));
}

export function SampleCompare({ state }: { state: ReturnType<typeof useSampleCompare> }) {
  const d = state.data;
  return <div className="panel ts-change" role="status">
    {state.loading && <p>核对执行口径与样本…</p>}
    {state.error && <p className="text-warn">{state.error} <button className="ts-link" onClick={state.retry}>重试</button></p>}
    {d && <>
      <div className="ts-row">
        <strong className={d.comparable?"text-accent":"text-warn"}>{d.comparable?"样本变化":"实验口径不同，暂停数值对比"}</strong>
        <span>{d.reasons.join(" · ")}</span>
      </div>
      {d.comparable && <SampleChange data={d}/>}
    </>}
  </div>;
}

const pct = (v: number|null) => v == null ? "—" : fmtPct(v,2,true);

type BarRow = {label: string; value:number|null; hint:string};

function Signals({ rows }: { rows: BarRow[] }) {
  const peak = Math.max(.01,...rows.map(r=>Math.abs(r.value ?? 0)));
  return <div className="ts-signals">
    {rows.map(({label,value,hint},i)=>{
      const length = value==null?0:Math.abs(value)/peak*50;
      return <div className="ts-signal" key={i}>
        <span>{label}</span>
        <span className="ts-tip num">{hint}</span>
        <b className={toneOf(value)}>
          {value != null && <i style={{left:(value<0 ? 50-length : 50)+"%",width:length+"%"}}/>}
        </b>
        <strong className={"num "+toneOf(value)}>{pct(value)}</strong>
      </div>;
    })}
  </div>;
}

function Controls({ rows }: { rows: NonNullable<TacticAudit["controls"]> }) {
  return <div className="ts-compare">
    {rows.map(c=><section key={c.label}>
      <div className="ts-row"><b>{c.label}</b><span className="ts-tip">配对 {c.n} 笔</span></div>
      <div className="ts-row num"><span>本组 {pct(c.paired_pct)}</span><span>对照 {pct(c.control_pct)}</span>
        <strong className={toneOf(c.diff_pct)}>相差 {c.diff_pct == null ? "—" : c.diff_pct.toFixed(2)+" 个百分点"}</strong></div>
      <p className="ts-tip">{c.note}</p>
    </section>)}
  </div>;
}

export function StudyReport({ report, record }: { report:TacticReport; record:RunRecord }) {
  const a = report.audit, source = report.header.provenance ?? record.provenance;
  const [focus, setFocus] = useState("收益来源");
  if (!a) return <div className="panel ts-change text-warn">
    旧版报告保留原成交假设，缺少可复核的来源。可重新运行严格口径并冻结验证。
  </div>;
  const labels = ["收益来源", "压力测试", "分窗表现", ...(a.controls?.length ? ["配对对照"] : []), "计算依据"];
  const strict = a.execution === "strict";
  const impact: BarRow[] = [
    {label:"逐笔等权", value:report.stats.avg_return, hint:report.stats.n+" 笔"},
    {label:"信号日等权",value:a.day_equal_pct,hint:report.stats.covered_days == null ? "—" : report.stats.covered_days+" 日"},
    {label:"剔除贡献最高日",value:a.without_best_day_pct,hint:"其余样本"},
    {label:"剔除贡献最高股票",value:a.without_best_stock_pct,hint:"其余样本"},
    {label:"最差 5% 样本",value:a.tail5_pct,hint:"尾部均值"},
  ];
  const metrics = [
    ["独立股票", a.stock_count],["模拟成交率",fmtPct(a.fill_pct)],["排序缺数",a.rank_missing],
    ["先后不明",a.ambiguous],["跨界剔除",a.cross_boundary]
  ] as const;
  return <Panel title="实验诊断" meta={<span className={strict?"text-accent":"text-warn"}>{record.forward ? "前向验证 · 严格执行" : strict?"严格执行":"历史探索 · 含理想化假设"} · 默认持有档</span>}
    actions={<Link className="ts-jump" to={simulationHref(reportTarget(record),record.settings)}>建立虚拟模式 ↗</Link>}>
    <div className="ts-study">
      <dl className="ts-metrics">
        {metrics.map(([label,value],i)=><div key={label}><dt>{label}</dt><dd className={"num "+(i>1 && value ? "text-warn" : "text-1")}>{value ?? "—"}</dd></div>)}
      </dl>
      <div className="ts-tabs" role="group" aria-label="诊断视角">
        {labels.map(label=><button key={label} aria-pressed={focus===label} onClick={()=>setFocus(label)}>{label}</button>)}
      </div>
      {focus==="收益来源" && <><Signals rows={impact}/><p className="ts-tip">按净收益合计识别贡献最高的日期和股票。样本不足或无法计算时显示 —。</p></>}
      {focus==="压力测试" && <>
        <Signals rows={[impact[0]!, ...a.stress.map(s=>({label:s.label,value:s.avg_pct,hint:s.n+" 笔"}))]}/>
        <p className="ts-tip">固定成交组合的滑点重估与重新模拟的情景分开看。数值为平均净收益。</p>
      </>}
      {focus==="分窗表现" && <>
        <Signals rows={a.windows.map(w=>({label:w.start+" – "+w.end,value:w.avg_pct,hint:w.days+" 日 · "+w.n+" 笔 · 胜率 "+fmtPct(w.win_pct)}))}/>
        <p className="ts-tip">每 21 个交易日分窗，仅计窗内完成的样本。分窗为历史描述，未证明样本外有效。</p>
      </>}
      {focus==="配对对照" && a.controls && <Controls rows={a.controls}/>}
      {focus==="计算依据" && <div className="ts-provenance">
        <p>{a.ci_note}</p>
        <p>模拟成交率按有成交价的笔数除以入选笔数。跨界剔除指训练端移出的跨期样本。</p>
        <p>规则 {source?.rule || a.rules_hash}</p><p>快照 {source?.snapshot || a.snapshot_id}</p>
        {source && <><p>引擎 {source.engine}</p><p>签名 {source.signature}</p></>}
      </div>}
    </div>
  </Panel>;
}
