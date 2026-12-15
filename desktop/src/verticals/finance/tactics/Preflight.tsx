import { Link } from "react-router-dom";
import { labApi } from "@/lib/tacticLab";
import type { RunSettings, TodayTarget, TacticAst } from "@/lib/tactics";
import { historyLag, simulationHref, useResearch } from "./studio";
import "./studio.css";

export function usePreflight(target: TodayTarget, settings: RunSettings, publish: string, blocked: boolean) {
  return useResearch(blocked ? null : JSON.stringify([target, settings, publish]),
    signal => labApi.preflight(target, settings, signal), 280);
}

export function Preflight({ state, ast, target, settings, published, onSettings }: {
  published?: string|null;
  state: ReturnType<typeof usePreflight>; ast: TacticAst; target: TodayTarget;
  settings: RunSettings; onSettings: (s: RunSettings) => void;
}) {
  const lag = historyLag(published);
  const p = state.data, strict = settings.execution !== "explore";
  const same = ast.exits?.some(e => ("when" in e && e.when === "same_day") || e.type === "limit_broken");
  return <div className="ts-pre">
    <div className="ts-row">
      <div className="ts-tabs" role="group" aria-label="成交口径">
        <button type="button" aria-pressed={strict} onClick={() => onSettings({ ...settings, execution: "strict" })}>严格执行</button>
        <button type="button" aria-pressed={!strict} onClick={() => onSettings({ ...settings, execution: "explore" })}>历史探索</button>
      </div>
      <span className="ts-tip">{!strict ? "允许理想化假设，不能用于冻结验证" : same ? "收盘确认的退出延至下一可交易时点" : "只按决策时可知的信息执行"}</span>
      <Link className="ts-jump" to={simulationHref(target, settings)}>建立虚拟模式 ↗</Link>
    </div>
    <div className="ts-tip">初始净值 1.00 · 每日新开仓最多用昨收净值的 1/{ast.default_hold} · 同日委托等分 · 无需设置本金</div>
    {lag>5 && <div className="ts-row text-warn" role="status">历史数据截至 {published}，距今 {lag} 个自然日。回测与筛选仅反映该日及以前的行情。</div>}
    {state.loading && <div className="ts-tip" role="status">正在核对回测区间与规则依赖…</div>}
    {state.error && <div className="ts-row text-warn" role="alert">{state.error}<button className="ts-link" onClick={state.retry}>重新预检</button></div>}
    {p && <details className="ts-availability">
      <summary><b className={p.ready && lag<=5 ? "text-accent" : "text-warn"}>{p.ready ? lag>5 ? "历史区间可用" : "预检通过" : "暂不可运行"}</b>
        <span className="num">{p.first && p.last ? p.first+" 至 "+p.last : "无可用区间"}</span>
        <span>{p.days} 个交易日</span><span>预热 {p.warmup} 日</span>
        {p.warnings.length > 0 && <span className="text-warn">{p.warnings.length} 项提示</span>}
        <span className="ts-link">数据明细</span>
      </summary>
      <div className="ts-needs">{p.needs.map(n => <div key={n.key}><b className={n.ok ? "" : "text-warn"}>{n.label}</b>
        <span>{!n.ok ? "当前不可用" : n.first ? n.first+" 起" : "可用"}</span>{n.days != null && <span>{n.days} / {p.days} 日</span>}</div>)}</div>
      {p.warnings.map(m => <p className="ts-tip" key={m}>{m}</p>)}
      {p.snapshot && <p className="ts-tip">数据快照 {p.snapshot}</p>}
    </details>}
    {p?.blockers.map(m => <p className="text-warn" key={m}>{m}</p>)}
  </div>;
}
