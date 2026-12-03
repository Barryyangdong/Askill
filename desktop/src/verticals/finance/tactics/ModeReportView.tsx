/**
 * 模式报告的展示：头部、模式配置（只读，可折叠）、统计、仓位影响、资金曲线与最大回撤、按月资金收益、各战法拆分、
 * 单笔收益分布、样本内外、样本去向、样本明细。统计格、分布、样本内外、样本去向和战法报告用同一批组件。
 * 纯展示，不取数；数字全部来自程序按模式规则逐日记的虚拟账户。样本不登记给 AI（这个目录不引用页面上下文登记）。
 */
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Download } from "lucide-react";

import { cn } from "@/lib/utils";
import { openStock } from "@/lib/stockDrawer";
import { nextSort, type SortState } from "@/lib/tableSort";
import { fmtMoney, fmtPct, fmtWhen, toneOf, type ModeReport, type ModeRunRecord, type ModeSample } from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { Panel } from "@/components/ui/Panel";
import { SortTh } from "@/components/ui/SortTh";
import { Switch } from "@/components/ui/Switch";
import { Tabs } from "@/components/ui/Tabs";
import { StockLink } from "@/components/StockLink";
import { EquityCurve } from "./ModeCharts";
import { SimTag } from "./ModeBook";
import { Distribution, Fact, Funnel, Monthly, PanelBusyNote, REPORT_TD as TD, REPORT_TH as TH, Split, StatCellTd, StatsGrid, downloadCsv } from "./ReportView";
import { MODE_FOOTNOTE, SIM_NOTE } from "./modeModel";
import {
  capitalCells, drawdownText, impactCells, modeCompareNote, modeCsvFileName, modeSamplesCsv, modeShownPnl, modeShownReturn, modeStatusCounts, selectModeSamples, strategyHref,
} from "./modeReportModel";
import { pageOf, rangeClamped, statDeltas } from "./reportModel";

const price = (v: number | null) => (v === null || !Number.isFinite(v) ? "—" : v.toFixed(2));
const ACTION: Record<string, string> = { no_new: "不开新仓", clear_all: "清仓", reduce_to: "减仓" };

export function ModeReportView({ record, defaultCompare = false }: { record: ModeRunRecord; defaultCompare?: boolean }) {
  const report = record.report;
  const cmp = modeCompareNote(record);
  const [compare, setCompare] = useState(defaultCompare);
  if (!report) return <Panel title="模式报告"><p className="text-body text-2">这次回测没有生成报告。</p></Panel>;
  const on = compare && cmp.available;
  const prev = on ? record.previous : null;
  const deltas = prev?.stats ? statDeltas(report.stats, prev.stats) : null;
  return (
    <div className="mx-auto flex max-w-screen-xl flex-col gap-2">
      <Head record={record} report={report} compare={on} onCompare={setCompare} cmp={cmp} />
      <Config record={record} report={report} />
      <Capital report={report} prev={prev?.capital ?? null} />
      <StatsGrid stats={report.stats} deltas={deltas} title="单笔统计" meta="每笔买卖的净收益，已扣费用和滑点；资金收益看上面一排" />
      <Impact report={report} />
      <Curve report={report} />
      <div className="grid min-w-0 gap-2 lg:grid-cols-2">
        <MonthlyEquity rows={report.monthly_equity} />
        <Monthly rows={report.monthly} title="按月单笔" />
      </div>
      <Strategies record={record} report={report} />
      <div className="grid min-w-0 gap-2 lg:grid-cols-2">
        <Distribution buckets={report.distribution} meta="全部战法" />
        <Split split={report.split} extra={[{ label: "资金收益", cell: (side) => { const v = (side as { equity_return_pct?: number | null }).equity_return_pct ?? null; return <span className={cn("num", toneOf(v))}>{v === null ? "没有数" : fmtPct(v, 2, true)}</span>; } }]} />
      </div>
      <Funnel funnel={report.funnel} meta="各战法相加" id="mode-funnel" />
      <Samples record={record} report={report} />
      <Foot report={report} />
    </div>
  );
}

// ------------------------------------------------------------------ 头部

function Head({ record, report, compare, onCompare, cmp }: { record: ModeRunRecord; report: ModeReport; compare: boolean; onCompare: (v: boolean) => void; cmp: ReturnType<typeof modeCompareNote> }) {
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
          <Switch on={compare} onChange={onCompare} disabled={!cmp.available} title={cmp.available ? "资金和统计格下面显示上一次的值和差值" : cmp.reason}>对比上一次</Switch>
          {!cmp.available && <span className="text-3">{cmp.reason}</span>}
        </div>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-5">
        <Fact k="回测时间">{fmtWhen(h.ran_at)}</Fact>
        <Fact k="数据截止">{h.data_as_of}</Fact>
        <Fact k="区间">{h.range.start} 至 {h.range.end}</Fact>
        <Fact k="交易日">{h.trading_days} 天</Fact>
        <Fact k="初始资金">{fmtMoney(report.capital.initial)}</Fact>
      </dl>
      {rangeClamped(h.range) && <p className="mt-2 text-caption text-2">要的是 <span className="num">{h.range.requested_start} 至 {h.range.requested_end}</span>，本机面板只有 <span className="num">{h.panel.first} 至 {h.panel.last}</span>，按能算的这一段算。</p>}
      {[...h.notes, ...record.notes].map((n) => <Notice key={n} className="mt-2 text-caption text-2">{n}</Notice>)}
      <PanelBusyNote panel={h.panel} />
      {compare && prev && (
        <div className="mt-2 border-t border-line pt-2 text-caption text-2">
          <p>上一次：<span className="num">{fmtWhen(prev.started_at)}</span> · {cmp.version} · <span className="num">{cmp.range}</span></p>
          {cmp.caveats.map((c) => <Notice key={c} className="mt-1">{c}</Notice>)}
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

function Capital({ report, prev }: { report: ModeReport; prev: ModeRunRecord["capital"] | null }) {
  const cells = capitalCells(report, prev);
  return (
    <section className="panel min-w-0" aria-label="资金">
      <header className="flex h-8 items-center gap-2 border-b border-line px-3"><h3 className="text-body font-semibold text-1">资金</h3><span className="min-w-0 truncate text-caption text-3">总资产 = 现金 + 持仓按当日收盘价的市值</span></header>
      {!report.capital.pnl_matches && <Notice tone="error" role="alert" className="px-3 pt-2 text-caption text-1">已了结盈亏加持仓浮动盈亏对不上总盈亏。这份报告的资金数不可信，请重新回测。</Notice>}
      <dl className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-7">
        {cells.map((c) => (
          <div key={c.key} className="metric-strip-cell">
            <dt className="text-micro text-2" title={c.hint}>{c.label}</dt>
            <dd className={cn("num mt-1 truncate text-metric font-semibold", c.tone ?? "text-1")}>{c.text}</dd>
            {c.sub && <dd className="num mt-0.5 text-micro leading-4 text-3">{c.sub}</dd>}
          </div>
        ))}
      </dl>
    </section>
  );
}

function Impact({ report }: { report: ModeReport }) {
  const p = report.position_impact;
  const miss = report.condition_missing_days;
  const cells = impactCells(p);
  return (
    <Panel title="仓位影响" meta="名额、额度、空仓和风控各挡掉了多少笔已经选出来的信号" dense id="mode-impact">
      <dl className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8">
        {cells.map((c) => (
          <div key={c.key} className="metric-strip-cell">
            <dt className="text-micro text-2" title={c.hint}>{c.label}</dt>
            <dd className={cn("num mt-1 truncate text-metric font-semibold", c.text === "0" || c.text === "0 次" ? "text-3" : "text-1")}>{c.text}</dd>
            {c.hint && <dd className="mt-0.5 text-micro leading-4 text-3">{c.hint}</dd>}
          </div>
        ))}
      </dl>
      <div className="space-y-1 border-t border-line px-3 py-2 text-caption leading-5 text-2">
        <p>{p.theme_note}</p>
        {(miss.tier > 0 || miss.gate > 0 || miss.risk > 0) && <Notice>条件缺数据的交易日：仓位档位 <span className="num">{miss.tier}</span> 天、启用条件 <span className="num">{miss.gate}</span> 天、风控规则 <span className="num">{miss.risk}</span> 天；缺数据按不满足算。</Notice>}
        {report.risk_log.length > 0 && (
          <details>
            <summary className="cursor-pointer text-2 hover:text-1">风控触发的 <span className="num">{report.risk_log.length}</span> 天</summary>
            <ul className="num mt-1 grid gap-x-4 gap-y-0.5 sm:grid-cols-2 lg:grid-cols-3">{report.risk_log.map((r, i) => <li key={i}><span className="text-1">{r.date}</span> 风控 {r.rule + 1} · {ACTION[r.action] ?? r.action}{r.sell.length > 0 && `，卖出 ${r.sell.length} 只`}</li>)}</ul>
          </details>
        )}
        <p className="text-3">这几项也都列在下面的样本去向里；被挡掉的信号没有成交，不进单笔统计。</p>
      </div>
    </Panel>
  );
}

function Curve({ report }: { report: ModeReport }) {
  return (
    <Panel title="资金曲线" meta={<span className="num">{report.header.range.start} 至 {report.header.range.end} · 绿色一段是最大回撤，虚线是初始资金 · 下方是每天的仓位</span>}>
      <EquityCurve curve={report.curve} drawdown={report.capital.max_drawdown} initial={report.capital.initial} height={280} />
      <p className="num mt-1 text-caption text-2">{drawdownText(report.capital.max_drawdown)}</p>
      <p className="mt-0.5 text-caption text-3">{report.capital.note}</p>
    </Panel>
  );
}

function MonthlyEquity({ rows }: { rows: ModeReport["monthly_equity"] }) {
  return (
    <Panel title="按月资金收益" meta="每个月最后一个交易日的总资产，和上个月末比" dense>
      {!rows.length ? <p className="p-3 text-caption text-3">区间里没有完整的交易日。</p> : (
        <table className="num w-full text-caption">
          <thead><tr className="border-b border-line text-micro text-3"><th className="px-3 py-1.5 text-left font-normal">月份</th><th className={TH}>月末总资产</th><th className={TH}>当月盈亏</th><th className={cn(TH, "pr-3")}>当月收益</th></tr></thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.month} className="border-b border-line last:border-0">
                <td className="px-3 py-1.5 text-left text-1">{m.month}</td>
                <td className={cn(TD, "text-1")}>{fmtMoney(m.end_equity)}</td>
                <td className={cn(TD, toneOf(m.pnl))}>{fmtMoney(m.pnl, 0, true)}</td>
                <td className={cn(TD, "pr-3", toneOf(m.return_pct))}>{fmtPct(m.return_pct, 2, true)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

// ------------------------------------------------------------------ 各战法拆分

function Strategies({ record, report }: { record: ModeRunRecord; report: ModeReport }) {
  return (
    <Panel title="各战法拆分" meta="每条战法在这个模式里选了多少、买进多少、赚亏多少；点名称看它单独回测的报告" dense>
      <div className="overflow-x-auto">
        <table className="num w-full min-w-[860px] text-caption">
          <thead><tr className="border-b border-line text-micro text-3">
            <th className="px-3 py-1.5 text-left font-normal">战法</th>
            {["选中", "进前几只", "买进", "了结笔数", "胜率", "盈亏比", "平均收益", "还在持有", "盈亏"].map((h, i, a) => <th key={h} className={cn(TH, i === a.length - 1 && "pr-3")}>{h}</th>)}
          </tr></thead>
          <tbody>
            {report.strategies.map((s) => {
              const href = strategyHref(record.links.find((l) => l.index === s.index));
              return (
                <tr key={s.index} className="border-b border-line last:border-0">
                  <td className="whitespace-nowrap px-3 py-1.5 text-left">
                    {href ? <Link className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={href.to} title={href.report ? "看这条战法单独回测的报告" : "这条战法还没单独回测过，去战法库看它"}>{s.name}</Link> : <span className="text-1">{s.name}</span>}
                    <span className="ml-1.5 text-3">{s.version !== null ? `v${s.version}` : s.id?.startsWith("preset:") ? "预设" : ""}</span>
                    {href && !href.report && <span className="ml-1.5 text-micro text-3">没单独回测过</span>}
                  </td>
                  <td className={cn(TD, "text-2")}>{s.selected}</td>
                  <td className={cn(TD, "text-2")}>{s.top_ranked}</td>
                  <td className={cn(TD, "text-1")}>{s.bought}</td>
                  <td className={cn(TD, "text-1")}>{s.n}</td>
                  <StatCellTd stats={s.stats} k="win_rate" />
                  <StatCellTd stats={s.stats} k="profit_loss_ratio" />
                  <StatCellTd stats={s.stats} k="avg_return" />
                  <td className={cn(TD, s.holding ? "text-1" : "text-3")}>{s.holding}</td>
                  <td className={cn(TD, "pr-3", s.pnl === null ? "text-3" : toneOf(s.pnl))}>{s.pnl === null ? "没有数" : fmtMoney(s.pnl, 0, true)}</td>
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

// ------------------------------------------------------------------ 样本明细

function Samples({ record, report }: { record: ModeRunRecord; report: ModeReport }) {
  const [filter, setFilter] = useState("all");
  const [sort, setSort] = useState<SortState | null>(null);
  const [page, setPage] = useState(1);
  const counts = useMemo(() => modeStatusCounts(report.samples, report.funnel.items), [report.samples, report.funnel.items]);
  const rows = useMemo(() => selectModeSamples(report.samples, filter, sort), [report.samples, filter, sort]);
  const pg = pageOf(rows, page);
  const onSort = (key: string, first?: "asc" | "desc") => { setSort((cur) => nextSort(cur, key, first)); setPage(1); };
  const open = (s: ModeSample) => openStock(s.code, { name: s.name, date: s.event_date });
  if (record.samples_omitted) return <Panel title="样本明细"><p className="text-caption text-3">这次读取没有带样本明细，刷新这页再看。</p></Panel>;
  return (
    <Panel title="样本明细" dense
      meta={<>进了各战法每天前几只的 <span className="num">{report.samples.length}</span> 条；排序没进前几只、缺数据的只有计数，见样本去向</>}
      actions={<Button size="sm" variant="secondary" icon={<Download className="h-3.5 w-3.5" strokeWidth={1.75} />} disabled={!rows.length}
        title="按当前筛选和排序导出全部行" onClick={() => downloadCsv(modeCsvFileName(record), modeSamplesCsv(rows))}>导出 CSV</Button>}>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <Tabs variant="chip" size="sm" label="按去向筛选" value={filter} onChange={(k) => { setFilter(k); setPage(1); }}
          options={[{ key: "all", label: "全部", badge: report.samples.length }, ...counts.map((c) => ({ key: c.key, label: c.label, badge: c.count }))]} />
      </div>
      {!rows.length ? <p className="p-3 text-caption text-3">{report.samples.length ? "这个去向下没有样本。" : "没有进入每天前几只的样本。"}</p> : (
        <div className="overflow-x-auto">
          <table className="num w-full min-w-[980px] text-caption">
            <thead><tr className="border-b border-line text-micro text-3 [&>th]:px-2 [&>th]:py-1.5 [&>th]:font-normal">
              <SortTh label="事件日" k="event_date" sort={sort} onSort={onSort} className="pl-3 text-left" />
              <SortTh label="股票" k="code" sort={sort} onSort={onSort} firstDir="asc" className="text-left" />
              <SortTh label="战法" k="strategy" sort={sort} onSort={onSort} firstDir="asc" className="text-left" />
              <SortTh label="去向" k="status" sort={sort} onSort={onSort} firstDir="asc" className="text-left" />
              <SortTh label="买入" k="buy_date" sort={sort} onSort={onSort} right />
              <SortTh label="仓位" k="position" sort={sort} onSort={onSort} right />
              <SortTh label="卖出" k="sell_date" sort={sort} onSort={onSort} right />
              <SortTh label="卖出原因" k="exit_reason" sort={sort} onSort={onSort} firstDir="asc" className="text-left" />
              <SortTh label="收益" k="return" sort={sort} onSort={onSort} right />
              <SortTh label="盈亏" k="pnl" sort={sort} onSort={onSort} right className="pr-3" />
            </tr></thead>
            <tbody>
              {pg.rows.map((s) => {
                const ret = modeShownReturn(s);
                const pnl = modeShownPnl(s);
                const bought = !!s.buy_date;
                return (
                  <tr key={`${s.event_date}-${s.code}-${s.strategy}`} onClick={() => open(s)} title="点一行看这只股票" className="cursor-pointer border-b border-line last:border-0 hover:bg-layer">
                    <td className="whitespace-nowrap py-1.5 pl-3 pr-2 text-2">{s.event_date}</td>
                    <td className="px-2 py-1.5"><StockLink code={s.code} name={s.name} showCode meta={{ date: s.event_date }} /></td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-2">{s.strategy_name}</td>
                    <td className={cn("max-w-[14rem] truncate px-2 py-1.5", s.status === "counted" ? "text-2" : "text-1")} title={s.status_label}>{s.status_label}</td>
                    <td className={cn(TD, "whitespace-nowrap")}>{bought ? <><span className="text-2">{s.buy_date}</span> <span className="text-1">{price(s.buy_price)}</span></> : <span className="text-3">没买进</span>}</td>
                    <td className={cn(TD, bought ? "text-2" : "text-3")}>{bought ? fmtPct(s.position_pct, 1) : "—"}</td>
                    <td className={cn(TD, "whitespace-nowrap")}>{s.sell_date ? <><span className="text-2">{s.sell_date}</span> <span className="text-1">{price(s.sell_price)}</span></> : <span className="text-3">{s.holding ? "还在持有" : "—"}</span>}</td>
                    <td className="max-w-[12rem] truncate px-2 py-1.5 text-2" title={s.exit_reason ?? undefined}>{s.exit_reason ?? <span className="text-3">—</span>}</td>
                    <td className={cn(TD, "whitespace-nowrap", ret.value === null ? "text-3" : toneOf(ret.value))}>
                      {ret.value === null ? (bought ? "没有数" : "—") : fmtPct(ret.value, 2, true)}{ret.floating && ret.value !== null && <span className="ml-1 text-micro text-3">浮动</span>}
                    </td>
                    <td className={cn(TD, "whitespace-nowrap pr-3", pnl === null ? "text-3" : toneOf(pnl))}>{pnl === null ? "—" : fmtMoney(pnl, 0, true)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2 text-caption text-3">
          <span className="num">第 {pg.from}–{pg.to} 条，共 {pg.total} 条</span>
          <span className="ml-auto flex items-center gap-1">
            <Button size="sm" variant="ghost" disabled={pg.page <= 1} onClick={() => setPage(pg.page - 1)}>上一页</Button>
            <span className="num text-2">{pg.page} / {pg.pages}</span>
            <Button size="sm" variant="ghost" disabled={pg.page >= pg.pages} onClick={() => setPage(pg.page + 1)}>下一页</Button>
          </span>
        </div>
      )}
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
