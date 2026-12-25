/**
 * 模式报告的展示：头部、模式配置（只读，可折叠）、资金、资金曲线与最大回撤、统计、仓位影响、按月资金收益、各战法拆分、
 * 单笔收益分布、样本内外、样本去向、样本明细。统计格、分布、样本内外、样本去向和战法报告用同一批组件。
 * 纯展示，不取数；数字全部来自程序按模式规则逐日记的虚拟账户。样本不登记给 AI（这个目录不引用页面上下文登记）。
 */
import { Fragment, useState } from "react";
import { Link } from "react-router-dom";

import { cn } from "@/lib/utils";
import { fmtMoney, fmtPct, toneOf, type ModePreviousReport, type ModeReport, type ModeRunRecord, type ModeSample, type SamplePage } from "@/lib/tactics";
import { Notice } from "@/components/ui/Notice";
import { ModeTrace } from "./ModeTrace";
import { ModeAttribution } from "./ModeAttribution";
import { ModeStressView } from "./ModeStress";
import { Panel } from "@/components/ui/Panel";
import { Switch } from "@/components/ui/Switch";
import { DeltaTd, DeltaText, DeltaTh } from "./Delta";
import { EquityCurve } from "./ModeCharts";
import { SimTag } from "./ModeBook";
import { Distribution, Fact, Funnel, MinuteNote, Monthly, PanelBusyNote, ReadingNotes, REPORT_TD as TD, REPORT_TH as TH, Split, StatCellTd, StatsGrid, TABLES_MISSING } from "./ReportView";
import { ModeSamples, useSampleDrill } from "./Samples";
import { TimeNote, When } from "./When";
import { deltaOf, prevRow, statDelta, statDeltas } from "./compare";
import { MODE_FOOTNOTE, SIM_NOTE } from "./modeModel";
import { hhmmText } from "./editorModel";
import { capitalCells, dividendText, drawdownText, impactCells, modeCompareNote, strategyHref, trackedText, type ReportCell } from "./modeReportModel";
import { rangeClamped } from "./reportModel";

const ACTION: Record<string, string> = { unverified: "未验证 · 暂停新仓", no_new: "不开新仓", clear_all: "清仓", reduce_to: "减仓", sell_matched: "卖出满足条件的持仓" };

/** `samplesFirst`：已经拿到的样本明细第一页（测试直接给；页面上不给，明细自己向服务端一页一页要） */
export function ModeReportView({ record, defaultCompare = false, samplesFirst, hide }: { record: ModeRunRecord; defaultCompare?: boolean; samplesFirst?: SamplePage<ModeSample> | null; hide?: boolean }) {
  const report = record.report;
  const drill = useSampleDrill(record.run_id, samplesFirst);
  const cmp = modeCompareNote(record);
  const [compare, setCompare] = useState(defaultCompare);
  const [drillTo, requestDrill] = useState<{ runId: string; status: string; seq: number }>();
  if (hide) return <Panel title="模式报告"><p>隐私模式已隐藏报告。</p></Panel>;
  if (!report) return <Panel title="模式报告"><p className="text-body text-2">这次回测没有生成报告。</p></Panel>;
  const on = compare && cmp.available;
  const prev = on ? record.previous : null;
  const deltas = prev?.stats ? statDeltas(report.stats, prev.stats) : null;
  // 各表的差值要上一次那份报告里的对应块；读不到时各表不加差值列（头部写明），资金和统计格照常比
  const pr = on ? record.previous_report ?? null : null;
  return (
    <div className="mx-auto flex max-w-screen-xl flex-col gap-2">
      <Head record={record} report={report} compare={on} onCompare={setCompare} cmp={cmp} tablesMissing={on && !pr} />
      <Config record={record} report={report} />
      <Capital report={report} prev={prev?.capital ?? null} prevFull={pr?.capital ?? null} />
      <Curve report={report} />
      <ModeAttribution key={"attribution:" + record.run_id} report={report}
        onDrill={status => requestDrill(last => ({ runId: record.run_id, status, seq: (last?.seq ?? 0) + 1 }))} />
      <StatsGrid stats={report.stats} deltas={deltas} title="单笔统计" meta="每笔买卖的净收益，已扣费用和滑点；资金收益看上面一排" />
      {report.attribution && !on ? <details className="panel text-caption">
        <summary className="cursor-pointer p-3 text-2">仓位影响与风控统计</summary>
        <Impact report={report} />
      </details> : <Impact report={report} prev={pr ? pr.position_impact : undefined} />}
      <ModeTrace key={"trace:" + record.run_id} id={record.run_id} report={report} drillTo={drillTo?.runId === record.run_id ? drillTo : undefined} />
      {report.execution_stress && <ModeStressView stress={report.execution_stress} />}
      <div className="grid min-w-0 gap-2 lg:grid-cols-2">
        <MonthlyEquity rows={report.monthly_equity} prev={pr ? pr.monthly_equity : undefined} />
        <Monthly rows={report.monthly} title="按月单笔" prev={pr ? pr.monthly : undefined} />
      </div>
      <Strategies record={record} report={report} prev={pr ? pr.strategies : undefined} />
      <div className="grid min-w-0 gap-2 lg:grid-cols-2">
        <Distribution buckets={report.distribution} meta="全部战法" />
        <Split split={report.split} prev={pr ? pr.split : undefined} extra={[{ label: "资金收益", value: equityReturn, cell: (side) => { const v = equityReturn(side); return <span className={cn("num", toneOf(v))}>{v === null ? "没有数" : fmtPct(v, 2, true)}</span>; } }]} />
      </div>
      <Funnel drill={drill} funnel={report.funnel} meta="各战法相加" id="mode-funnel" prev={pr ? pr.funnel : undefined} />
      <MinuteNote funnel={report.funnel} intraday={(report.mode?.strategies ?? []).some((st) => st.tactic?.fill?.at === "intraday") || (report.mode?.risk ?? []).some((r) => r.when === "intraday")} />
      <ModeSamples record={record} drill={drill} first={samplesFirst} />
      <Foot report={report} />
    </div>
  );
}

const equityReturn = (side: unknown): number | null => (side as { equity_return_pct?: number | null }).equity_return_pct ?? null;

/** 格子下面那一行：上次的值和差值 */
function PrevLine({ c }: { c: ReportCell }) {
  if (!c.delta) return null;
  return <dd className="num mt-1 border-t border-line pt-1 text-micro leading-4 text-3">上次 <span className="text-2">{c.prevText}</span><DeltaText delta={c.delta} className="ml-1.5" /></dd>;
}

// ------------------------------------------------------------------ 头部

function Head({ record, report, compare, onCompare, cmp, tablesMissing }: { record: ModeRunRecord; report: ModeReport; compare: boolean; onCompare: (v: boolean) => void; cmp: ReturnType<typeof modeCompareNote>; tablesMissing: boolean }) {
  const h = report.header;
  const prev = record.previous;
  return (
    <section className="panel min-w-0 p-3" aria-label="回测概况">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 className="flex flex-wrap items-center gap-2 text-title font-semibold text-1">{record.name} <span className="num text-body font-normal text-3">v{record.mode_version}</span><SimTag /></h2>
          <p className="mt-0.5 text-caption text-3">出自模式「{record.name}」第 {record.mode_version} 版。{SIM_NOTE}；程序按规则逐日回测，没有经过模型。</p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2 text-caption text-2">
          <Switch on={compare} onChange={onCompare} disabled={!cmp.available} title={cmp.available ? "资金、统计和仓位影响各格下面写上一次的值和差值；按月、各战法、样本内外、样本去向各表多出「较上次」一列" : cmp.reason}>对比上一次</Switch>
          {!cmp.available && <span className="text-3">{cmp.reason}</span>}
        </div>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-5">
        <Fact k="回测时间"><When iso={h.ran_at} zone /></Fact>
        <Fact k="数据截止">{h.data_as_of}</Fact>
        <Fact k="区间">{h.range.start} 至 {h.range.end}</Fact>
        <Fact k="交易日">{h.trading_days} 天</Fact>
        <Fact k="初始资金">{fmtMoney(report.capital.initial)}</Fact>
      </dl>
      <TimeNote />
      {h.provenance ? <details className="mt-2 text-micro text-2">
        <summary className="cursor-pointer text-accent">严格执行 · 数据和规则的版本编号</summary>
        <dl className="num grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 break-all py-2">
          <dt>行情数据</dt><dd>{h.provenance.snapshot}</dd><dt>计算程序</dt><dd>{h.provenance.engine}</dd>
          <dt>规则</dt><dd>{h.provenance.rule}</dd><dt>这次回测</dt><dd>{h.provenance.signature}</dd>
        </dl>
        「对比上一次」只拿同一版规则、同一段区间、同样费用、同一份行情数据算出来的报告来比。
      </details> : <p className="mt-2 text-micro text-warn">这份报告是早先算的，没有记下规则和行情数据的版本，只能当参考。</p>}
      {rangeClamped(h.range) && <p className="mt-2 text-caption text-2">要的是 <span className="num">{h.range.requested_start} 至 {h.range.requested_end}</span>，本机面板只有 <span className="num">{h.panel.first} 至 {h.panel.last}</span>，按能算的这一段算。</p>}
      {[...h.notes, ...record.notes].map((n) => <Notice key={n} className="mt-2 text-caption text-2">{n}</Notice>)}
      <PanelBusyNote panel={h.panel} />
      {compare && prev && (
        <div className="mt-2 border-t border-line pt-2 text-caption text-2">
          <p>上一次：<When iso={prev.started_at} zone className="num" /> · {cmp.version} · <span className="num">{cmp.range}</span><span className="ml-2 text-3">差值 = 这次减上一次，<span className="text-up">↑</span> 变大、<span className="text-down">↓</span> 变小，只说数字的方向。</span></p>
          {cmp.caveats.map((c) => <Notice key={c} className="mt-1">{c}</Notice>)}
          {tablesMissing && <Notice className="mt-1">{TABLES_MISSING}</Notice>}
        </div>
      )}
      <div className="mt-2 border-t border-line pt-2 text-caption text-2">
        <p className="text-micro text-3">面板缺的日子</p>
        {h.missing_dates.length
          ? <ul className="mt-1 space-y-0.5">{h.missing_dates.map((m) => <li key={m.date}><span className="num text-1">{m.date}</span> {m.reason}</li>)}</ul>
          : <p className="mt-1">区间里没有缺口日。</p>}
        {h.pool_snapshot_days && (
          <p className="mt-1 text-3">涨停池快照：本机有 <span className="num">{h.pool_snapshot_days.count}</span> 天{h.pool_snapshot_days.first ? <>，从 <span className="num">{h.pool_snapshot_days.first}</span> 起</> : null}。{h.pool_snapshot_days.note}</p>
        )}
      </div>
    </section>
  );
}

function Config({ record, report }: { record: ModeRunRecord; report: ModeReport }) {
  return (
    <details className="panel min-w-0">
      <summary className="flex h-8 cursor-pointer items-center gap-2 px-3 text-body font-semibold text-1">模式配置<span className="text-caption font-normal text-3">v{record.mode_version} · 只读，{report.rules.length} 行；点开看这次回测用的规则</span></summary>
      <dl className="border-t border-line p-3 text-caption leading-6">
        {report.rules.map((r, i) => (
          <div key={i} className="grid gap-x-3 sm:grid-cols-[7rem_1fr]"><dt className="text-3">{r.section}</dt><dd className="min-w-0 text-1">{r.text}</dd></div>
        ))}
      </dl>
    </details>
  );
}

// ------------------------------------------------------------------ 资金、仓位影响、曲线

function Capital({ report, prev, prevFull }: { report: ModeReport; prev: ModeRunRecord["capital"] | null; prevFull: ModePreviousReport["capital"] | null }) {
  const cells = capitalCells(report, prev, prevFull);
  const tracked = trackedText(report.capital, report.header.range.end);
  const divs = report.capital.dividend_log ?? [];
  return (
    <section className="panel min-w-0" aria-label="资金">
      <header className="flex h-8 items-center gap-2 border-b border-line px-3"><h3 className="text-body font-semibold text-1">资金</h3><ReadingNotes cells={cells} label="资金各项怎么算" /></header>
      {!report.capital.pnl_matches && <Notice tone="error" role="alert" className="px-3 pt-2 text-caption text-1">已了结盈亏加持仓浮动盈亏对不上总盈亏。这份报告的资金数不可信，请重新回测。</Notice>}
      <dl className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8">
        {cells.map((c) => (
          <div key={c.key} className="metric-strip-cell">
            <dt className="text-micro text-2" title={c.hint}>{c.label}</dt>
            <dd className={cn("num mt-1 truncate text-metric font-semibold", c.tone ?? "text-1")}>{c.text}</dd>
            {c.sub && <dd className="num mt-0.5 text-micro leading-4 text-3">{c.sub}</dd>}
            <PrevLine c={c} />
          </div>
        ))}
      </dl>
      {(tracked || divs.length > 0) && (
        <div className="space-y-1 border-t border-line px-3 py-2 text-caption leading-5 text-2">
          {tracked && <>
            <p className="text-micro text-3">{tracked.title}</p>
            {tracked.lines.map((l) => <p key={l} className="num">{l}</p>)}
            {tracked.matches === false && <Notice tone="error" role="alert" className="text-caption text-1">已了结加浮动和区间后跟踪的总盈亏对不上，这份报告的资金数不可信，请重新回测。</Notice>}
          </>}
          {divs.length > 0 && (
            <details>
              <summary className="cursor-pointer text-2 hover:text-1">现金分红和送转明细（<span className="num">{divs.length}</span> 笔）</summary>
              <ul className="num mt-1 grid gap-x-4 gap-y-0.5 sm:grid-cols-2 lg:grid-cols-3">
                {divs.map((d, i) => <li key={i}><span className="text-1">{d.date ?? ""}</span> {d.name ?? ""}<span className="ml-1 font-mono text-micro text-3">{d.code}</span>：{dividendText(d)}</li>)}
              </ul>
            </details>
          )}
        </div>
      )}
    </section>
  );
}

function Impact({ report, prev }: { report: ModeReport; prev?: ModePreviousReport["position_impact"] }) {
  const p = report.position_impact;
  const miss = report.condition_missing_days;
  const cells = impactCells(p, prev);
  return (
    <Panel title="仓位影响" meta="名额、额度、空仓和风控各挡掉了多少笔已经选出来的信号" dense id="mode-impact">
      <dl className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8">
        {cells.map((c) => (
          <div key={c.key} className="metric-strip-cell">
            <dt className="text-micro text-2" title={c.hint}>{c.label}</dt>
            <dd className={cn("num mt-1 truncate text-metric font-semibold", c.text === "0" || c.text === "0 次" ? "text-3" : "text-1")}>{c.text}</dd>
            {c.hint && <dd className="mt-0.5 text-micro leading-4 text-3">{c.hint}</dd>}
            <PrevLine c={c} />
          </div>
        ))}
      </dl>
      <div className="space-y-1 border-t border-line px-3 py-2 text-caption leading-5 text-2">
        <p>{p.theme_note}</p>
        {(miss.tier > 0 || miss.gate > 0 || miss.risk > 0) && <Notice>条件缺数据的交易日：仓位档位 <span className="num">{miss.tier}</span> 天、启用条件 <span className="num">{miss.gate}</span> 天、风控规则 <span className="num">{miss.risk}</span> 天{report.execution_stress ? "。关键风控未验证则暂停新仓。" : "；缺数据按不满足算。"}</Notice>}
        {report.risk_log.length > 0 && (
          <details>
            <summary className="cursor-pointer text-2 hover:text-1">风控记录 <span className="num">{report.risk_log.length}</span> 条</summary>
            <ul className="num mt-1 grid gap-x-4 gap-y-0.5 sm:grid-cols-2 lg:grid-cols-3">{report.risk_log.map((r, i) => <li key={i}><span className="text-1">{r.date}</span> {r.rule < 0 ? "开仓判定" : `风控 ${r.rule + 1}`}{r.when === "intraday" && r.at ? `（盘中 ${hhmmText(r.at)}）` : ""} · {ACTION[r.action] ?? r.action}{r.sell.length > 0 && `，卖出 ${r.sell.length} 只`}</li>)}</ul>
          </details>
        )}
        <p className="text-3">这几项也都列在下面的样本去向里；被挡掉的信号没有成交，不进单笔统计。</p>
      </div>
    </Panel>
  );
}

function Curve({ report }: { report: ModeReport }) {
  return (
    <Panel title="资金曲线" meta={<span className="num">{report.header.range.start} 至 {report.header.range.end} · 最大回撤的起止、峰值和谷值标在图上</span>}>
      <EquityCurve curve={report.curve} drawdown={report.capital.max_drawdown} initial={report.capital.initial} height={280} />
      <p className="num mt-1 text-caption text-2">{drawdownText(report.capital.max_drawdown)}</p>
      <p className="mt-0.5 text-caption text-3">{report.capital.note}</p>
    </Panel>
  );
}

function MonthlyEquity({ rows, prev }: { rows: ModeReport["monthly_equity"]; prev?: ModeReport["monthly_equity"] }) {
  const cmp = prev !== undefined;
  return (
    <Panel title="按月资金收益" meta="每个月最后一个交易日的总资产，和上个月末比" dense>
      {!rows.length ? <p className="p-3 text-caption text-3">区间里没有完整的交易日。</p> : (
        <table className="num w-full text-caption">
          <thead><tr className="border-b border-line text-micro text-3"><th className="px-3 py-1.5 text-left font-normal">月份</th><th className={TH}>月末总资产</th>{cmp && <DeltaTh />}<th className={TH}>当月盈亏</th>{cmp && <DeltaTh />}<th className={cn(TH, !cmp && "pr-3")}>当月收益</th>{cmp && <DeltaTh className="pr-3" />}</tr></thead>
          <tbody>
            {rows.map((m) => {
              const was = cmp ? prevRow(prev, (x) => x.month === m.month) : null;
              return (
                <tr key={m.month} className="border-b border-line last:border-0">
                  <td className="px-3 py-1.5 text-left text-1">{m.month}</td>
                  <td className={cn(TD, "text-1")}>{fmtMoney(m.end_equity)}</td>
                  {cmp && <DeltaTd delta={deltaOf(m.end_equity, was?.end_equity, "money")} />}
                  <td className={cn(TD, toneOf(m.pnl))}>{fmtMoney(m.pnl, 0, true)}</td>
                  {cmp && <DeltaTd delta={deltaOf(m.pnl, was?.pnl, "money")} />}
                  <td className={cn(TD, !cmp && "pr-3", toneOf(m.return_pct))}>{fmtPct(m.return_pct, 2, true)}</td>
                  {cmp && <DeltaTd className="pr-3" delta={deltaOf(m.return_pct, was?.return_pct, "pp")} />}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

// ------------------------------------------------------------------ 各战法拆分

/** `prev`：上一次的各战法拆分（对比时给）；序号和战法都一样才算同一行 */
function Strategies({ record, report, prev }: { record: ModeRunRecord; report: ModeReport; prev?: ModePreviousReport["strategies"] }) {
  const cmp = prev !== undefined;
  return (
    <Panel title="各战法拆分" meta="每条战法在这个模式里选了多少、买进多少、赚亏多少；点名称看它单独回测的报告" dense>
      <div className="overflow-x-auto">
        <table className={cn("num w-full text-caption", cmp ? "min-w-[1040px]" : "min-w-[860px]")}>
          <thead><tr className="border-b border-line text-micro text-3">
            <th className="px-3 py-1.5 text-left font-normal">战法</th>
            {["选中", "进前几只", "买进", "了结笔数", "胜率", "盈亏比", "平均收益", "还在持有", "盈亏"].map((h, i, a) => <Fragment key={h}><th className={cn(TH, "whitespace-nowrap", !cmp && i === a.length - 1 && "pr-3")}>{h}</th>{cmp && <DeltaTh className={i === a.length - 1 ? "pr-3" : undefined} />}</Fragment>)}
          </tr></thead>
          <tbody>
            {report.strategies.map((s) => {
              const href = strategyHref(record.links.find((l) => l.index === s.index), s.version, record);
              const was = cmp ? prevRow(prev, (x) => x.index === s.index && x.id === s.id) : null;
              return (
                <tr key={s.index} className="border-b border-line last:border-0">
                  <td className="whitespace-nowrap px-3 py-1.5 text-left">
                    {href ? <Link className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={href.to} title={href.report ? "看这条战法单独回测的报告" : "没有同口径的单战法报告，查看规则"}>{s.name}</Link> : <span className="text-1">{s.name}</span>}
                    <span className="ml-1.5 text-3">{s.version !== null ? `v${s.version}` : s.id?.startsWith("preset:") ? "预设" : ""}</span>
                    {href && !href.report && <span className="ml-1.5 text-micro text-3">无匹配报告</span>}
                  </td>
                  <td className={cn(TD, "text-2")}>{s.selected}</td>
                  {cmp && <DeltaTd delta={deltaOf(s.selected, was?.selected, "int")} />}
                  <td className={cn(TD, "text-2")}>{s.top_ranked}</td>
                  {cmp && <DeltaTd delta={deltaOf(s.top_ranked, was?.top_ranked, "int")} />}
                  <td className={cn(TD, "text-1")}>{s.bought}</td>
                  {cmp && <DeltaTd delta={deltaOf(s.bought, was?.bought, "int")} />}
                  <td className={cn(TD, "text-1")}>{s.n}</td>
                  {cmp && <DeltaTd delta={deltaOf(s.n, was?.n, "int")} />}
                  {(["win_rate", "profit_loss_ratio", "avg_return"] as const).map((k) => <Fragment key={k}><StatCellTd stats={s.stats} k={k} />{cmp && <DeltaTd delta={statDelta(s.stats, was?.stats, k)} />}</Fragment>)}
                  <td className={cn(TD, s.holding ? "text-1" : "text-3")}>{s.holding}</td>
                  {cmp && <DeltaTd delta={deltaOf(s.holding, was?.holding, "int")} />}
                  <td className={cn(TD, !cmp && "pr-3", s.pnl === null ? "text-3" : toneOf(s.pnl))}>{s.pnl === null ? "没有数" : fmtMoney(s.pnl, 0, true)}</td>
                  {cmp && <DeltaTd className="pr-3" delta={deltaOf(s.pnl, was?.pnl, "money")} />}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {report.strategies.some((s) => s.timing_blocked_days > 0 || s.duplicates_removed > 0 || s.rejected_conditions.length > 0) && (
        <ul className="space-y-0.5 border-t border-line px-3 py-2 text-caption text-2">
          {report.strategies.map((s) => (s.timing_blocked_days > 0 || s.duplicates_removed > 0 || s.rejected_conditions.length > 0) && (
            <li key={s.index}>{s.name}：{[s.timing_blocked_days > 0 && `择时没过 ${s.timing_blocked_days} 天`, s.duplicates_removed > 0 && `被判重去掉 ${s.duplicates_removed} 只`, s.rejected_conditions.length > 0 && `${s.rejected_conditions.length} 条条件在部分日子缺数据（${s.rejected_conditions.map((c) => c.condition).join("；")}）`].filter(Boolean).join("，")}</li>
          ))}
        </ul>
      )}
      <p className="border-t border-line px-3 py-2 text-caption leading-5 text-3">这里的笔数和胜率受名额、仓位和风控影响，和这条战法单独回测（每个信号都等权买）的数不一样。</p>
    </Panel>
  );
}

function Foot({ report }: { report: ModeReport }) {
  const c = report.header.costs;
  return (
    <footer className="panel min-w-0 p-3 text-caption leading-5 text-2">
      <p className="text-body font-medium text-1">{MODE_FOOTNOTE}。</p>
      <p className="mt-1 text-3">这是这套规则在历史上的确定性结果：虚拟账户，不是真实成交，不给目标价，也不是买卖信号。</p>
      <div className="mt-2 border-t border-line pt-2">
        <p className="text-micro text-3">成交假设</p>
        <p className="num mt-1">初始资金 {fmtMoney(c.capital ?? report.capital.initial)} · 佣金万 {c.commission_bps}（单边）· 滑点 {c.slippage_pct}% · 跨除权按因子复权</p>
        <p className="mt-0.5 text-3">{c.note}</p>
      </div>
      <div className="mt-2 border-t border-line pt-2">
        <p className="text-micro text-3">口径</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-4">{report.disclosures.map((d) => <li key={d}>{d}</li>)}</ul>
      </div>
    </footer>
  );
}
