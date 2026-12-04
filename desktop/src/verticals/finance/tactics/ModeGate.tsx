/**
 * 开仓判定读数：把某一天收盘后已经发生的大盘读数，按固定公式折成情绪指数、多空日、开仓打分和风险档（契约第 9 节）。
 * 只写文字和数字，不画表盘；是分析框架，不是买卖建议，也不预测以后。程序算的，不经模型；不登记给 AI。
 */
import { useEffect, useState } from "react";

import { cn } from "@/lib/utils";
import { tacticsApi, type Indicator, type ModeView, type OpenGateReading } from "@/lib/tactics";
import { Notice } from "@/components/ui/Notice";
import { Panel } from "@/components/ui/Panel";
import { SimTag } from "./ModeBook";
import { GATE_STATEMENT, MODE_FOOTNOTE, gateLines, planGateText } from "./modeModel";
import { indValueText } from "./editorModel";

/** 四格读数，下面可展开逐项分数和判据 */
export function GateCells({ gate, compact = false, indicators = [] }: { gate: OpenGateReading; compact?: boolean; indicators?: readonly Indicator[] }) {
  const lines = gateLines(gate);
  // 目录里有的按目录单位；目录里没有的（主线题材家数、上证距 20 日均线）用读数自带的单位
  const raw = (ind: string, v: number | boolean | string | null | undefined, unit?: string) =>
    indValueText(v, indicators.find((i) => i.id === ind) ?? (unit === undefined ? null : { unit, type: "number" }));
  return (
    <>
      <dl className={cn("metric-strip grid-cols-2", compact ? "sm:grid-cols-4" : "lg:grid-cols-4")} aria-label="开仓判定读数">
        {lines.map((l) => (
          <div key={l.label} className="metric-strip-cell">
            <dt className="text-micro text-2">{l.label}</dt>
            <dd className={cn("num mt-1 text-metric font-semibold", l.missing ? "text-3" : "text-1")}>{l.value}</dd>
            <dd className="mt-0.5 text-micro leading-4 text-3">{l.sub}</dd>
          </div>
        ))}
      </dl>
      <details className="border-t border-line px-3 py-2 text-caption">
        <summary className="cursor-pointer text-2 hover:text-1">逐项怎么算的</summary>
        <div className="mt-2 grid gap-x-6 gap-y-3 lg:grid-cols-2">
          {([["情绪指数", gate.emotion.items], ["开仓打分", gate.score.items]] as const).map(([title, items]) => (
            <div key={title}>
              <p className="text-micro text-3">{title}的分项（读数从「记 0 分」到「记 100 分」线性折算，两头截断，按权重平均）</p>
              <table className="num mt-1 w-full text-caption">
                <thead><tr className="border-b border-line text-micro text-3"><th className="py-1 text-left font-normal">读数</th><th className="px-2 py-1 text-right font-normal">原值</th><th className="px-2 py-1 text-right font-normal">0 分 → 100 分</th><th className="px-2 py-1 text-right font-normal">权重</th><th className="py-1 text-right font-normal">得分</th></tr></thead>
                <tbody>{items.map((it) => (
                  <tr key={it.ind} className="border-b border-line last:border-0">
                    <td className="py-1 text-2">{it.label}</td>
                    <td className={cn("px-2 py-1 text-right", it.missing ? "text-3" : "text-1")}>{raw(it.ind, it.raw, it.unit)}</td>
                    <td className="px-2 py-1 text-right text-3">{raw(it.ind, it.zero_at, it.unit)} → {raw(it.ind, it.full_at, it.unit)}</td>
                    <td className="px-2 py-1 text-right text-2">{it.weight}</td>
                    <td className={cn("py-1 text-right", it.score === null ? "text-3" : "text-1")}>{it.score === null ? "缺数据" : it.score.toFixed(1)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ))}
          <div>
            <p className="text-micro text-3">多空日判据（满足 {gate.long_short.long_min} 条以上记多头日，{gate.long_short.short_max} 条以下记空头日）</p>
            <ul className="num mt-1 space-y-0.5">{gate.long_short.criteria.map((c) => (
              <li key={c.text} className="flex justify-between gap-3"><span className="text-2">{c.text}</span><span className={c.met === null ? "text-3" : "text-1"}>{raw(c.ind, c.raw, c.unit)} · {c.met === null ? "缺数据" : c.met ? "满足" : "不满足"}</span></li>
            ))}</ul>
          </div>
          <div>
            <p className="text-micro text-3">绝对规则（任一条触发就记高风险）</p>
            {!gate.rules.length ? <p className="mt-1 text-3">没有绝对规则。</p> : <ul className="num mt-1 space-y-0.5">{gate.rules.map((r) => (
              <li key={r.text} className="flex justify-between gap-3"><span className="text-2">{r.text}</span><span className={r.hit ? "text-1" : "text-3"}>{raw(r.ind, r.raw, r.unit)} · {r.hit === null ? "缺数据" : r.hit ? "触发" : "没触发"}</span></li>
            ))}</ul>}
          </div>
        </div>
      </details>
    </>
  );
}

/** 读数下面固定的几句：按什么算、出自哪个模式哪个版本、声明 */
export function GateFoot({ gate, source }: { gate: OpenGateReading; source: string }) {
  return (
    <div className="border-t border-line px-3 py-2 text-caption leading-5 text-3">
      <p>{gate.statement || GATE_STATEMENT}。</p>
      <p>{source}</p>
      <p className="mt-1 font-medium text-2">{MODE_FOOTNOTE}。</p>
    </div>
  );
}

/** 模式里有没有配开仓判定、配了是否「高风险不开新仓」，写成一句 */
export function gateConfigText(mode: Pick<ModeView, "versions">): string {
  const g = mode.versions.at(-1)?.spec.open_gate;
  if (!g) return "这个模式没有配开仓判定，按默认公式算，只列出来，不影响开仓";
  return g.enforce ? "这个模式配了开仓判定，高风险时下一个交易日不开新仓" : "这个模式配了开仓判定，只列读数，不影响开仓";
}

/**
 * 模式概览里的开仓判定读数：按这个模式最新版本的开仓判定配置（没配就是默认公式），算面板最后一天收盘后的读数。
 */
export function ModeGatePanel({ mode, refreshKey, indicators = [] }: { mode: ModeView; refreshKey?: string; indicators?: readonly Indicator[] }) {
  const [state, setState] = useState<{ key: string; gate: OpenGateReading | null; error?: string } | null>(null);
  const latest = mode.versions.at(-1);
  const config = latest?.spec.open_gate ?? null;
  const key = `${mode.id}@${mode.version}|${refreshKey ?? ""}`;
  useEffect(() => {
    const ctl = new AbortController();
    tacticsApi.openGate({ config }, ctl.signal)
      .then((r) => { if (!ctl.signal.aborted) setState(r.ok ? { key, gate: r.gate } : { key, gate: null, error: `${r.refused.reason}${r.refused.remedy ? `（${r.refused.remedy}）` : ""}` }); })
      .catch((e) => { if (!ctl.signal.aborted) setState({ key, gate: null, error: e instanceof Error ? e.message : "没算成" }); });
    return () => ctl.abort();
    // 只跟 key：模式、版本或面板最后一天变了才重算
  }, [key]);
  const shown = state?.key === key ? state : null;
  const gate = shown?.gate ?? null;
  return (
    <Panel title={<span className="inline-flex items-center gap-2">开仓判定读数<SimTag /></span>}
      meta={gate ? <><span className="num">{gate.date ?? ""}</span> {gate.session_label ?? "收盘"}后的大盘读数 · {gateConfigText(mode)}</> : gateConfigText(mode)} dense>
      {!shown ? <p role="status" className="p-3 text-caption text-3">正在算…</p>
        : !gate ? <Notice className="m-3 text-caption text-2">开仓读数没算出来：{shown.error ?? "原因不明"}</Notice>
          : <>
            <GateCells gate={gate} indicators={indicators} />
            <GateFoot gate={gate} source={`出自模式「${mode.name}」第 ${mode.version} 版的开仓判定配置${config ? "" : "（没配，用的是默认公式）"}；程序按固定公式算，没有经过模型。`} />
          </>}
    </Panel>
  );
}

/** 次日计划里的那一块：按 based_on 那天收盘的读数判的开仓风险，和模式有没有配「高风险不开新仓」 */
export function PlanGate({ gate, plan, source, configured = null, basedOn = null, indicators = [] }: {
  indicators?: readonly Indicator[];
  gate: OpenGateReading | null | undefined;
  /** 计划按哪天收盘的数据（账本里的读数不带日期时用它） */
  basedOn?: string | null; plan: { risk: "low" | "mid" | "high" | null; score: number | null; blocked: boolean; enforced: boolean } | null | undefined; source: string;
  /** 记这本账的那个模式版本有没有配「高风险不开新仓」；不知道就是 null */
  configured?: boolean | null;
}) {
  if (!gate && !plan) return null;
  return (
    <div className="border-t border-line">
      <p className="px-3 pt-2 text-caption text-2">开仓判定 <span className="text-3">{gate?.date ?? basedOn ? <><span className="num">{gate?.date ?? basedOn}</span> 收盘后的读数</> : "按今天收盘后的读数"}</span></p>
      {plan && <p className="px-3 pt-1 text-caption text-1">{planGateText(plan, configured)}</p>}
      {gate && <div className="mt-2"><GateCells gate={gate} compact indicators={indicators} /></div>}
      {gate && <p className="px-3 pb-2 text-micro leading-5 text-3">{gate.statement || GATE_STATEMENT}。{source}</p>}
    </div>
  );
}
