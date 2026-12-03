/**
 * 回测报告的展示：给一份回测记录，画出头部、规则、统计、档位、分布、按月、样本内外、样本去向、缺数据的条件和样本明细。
 * 纯展示，不取数；数字全部来自程序按规则算出的报告，这里不改写、不补充。
 * 回测样本不登记给 AI（这个目录不引用页面上下文登记）。
 */
import { useMemo, useState, type ReactNode } from "react";
import { Download } from "lucide-react";

import { cn } from "@/lib/utils";
import { openStock } from "@/lib/stockDrawer";
import { nextSort, type SortState } from "@/lib/tableSort";
import { fmtWhen, toneOf, type RunRecord, type SampleStatus, type TacticFunnel, type TacticReport, type TacticSample, type TacticStats } from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { EChart } from "@/components/ui/EChart";
import { Notice } from "@/components/ui/Notice";
import { Panel } from "@/components/ui/Panel";
import { SortTh } from "@/components/ui/SortTh";
import { Switch } from "@/components/ui/Switch";
import { Tabs } from "@/components/ui/Tabs";
import { usePalette } from "@/components/ui/chartPalette";
import { StockLink } from "@/components/StockLink";
import {
  compareNote, csvFileName, funnelRows, ownerLabel, pageOf, rangeClamped, samplesCsv, selectSamples, shownReturn,
  statCells, statDeltas, statText, statusCounts, type StatDelta,
} from "./reportModel";

export const TACTIC_DISCLAIMER = "历史统计不代表未来收益，不构成投资建议";

const TH = "px-2 py-1.5 text-right font-normal";
const TD = "px-2 py-1.5 text-right";
const pctText = (v: number | null | undefined, signed = true) => (v === null || v === undefined || !Number.isFinite(v) ? null : `${signed && v > 0 ? "+" : ""}${v.toFixed(2)}%`);
const price = (v: number | null) => (v === null || !Number.isFinite(v) ? "—" : v.toFixed(2));

export interface ReportViewProps {
  record: RunRecord;
  /** 进门就打开「对比上一次」（测试和从历史回测列表跳来时用） */
  defaultCompare?: boolean;
}

export { downloadCsv, Fact, TH as REPORT_TH, TD as REPORT_TD };

export function ReportView({ record, defaultCompare = false }: ReportViewProps) {
  const report = record.report;
  const cmp = compareNote(record);
  const [compare, setCompare] = useState(defaultCompare);
  if (!report) {
    return <Panel title="回测报告"><p className="text-body text-2">这次回测没有生成报告。</p></Panel>;
  }
  const on = compare && cmp.available;
  const deltas = on && record.previous?.stats ? statDeltas(report.stats, record.previous.stats) : null;
  return (
    <div className="mx-auto flex max-w-screen-xl flex-col gap-2">
      <Head record={record} report={report} compare={on} onCompare={setCompare} cmp={cmp} />
      <Rules report={report} record={record} />
      <StatsGrid stats={report.stats} deltas={deltas} meta={<>默认档：最长持有 <span className="num">{report.default_hold}</span> 日；收益已扣费用和滑点</>} />
      <Tiers report={report} />
      <div className="grid gap-2 lg:grid-cols-2">
        <Distribution buckets={report.distribution} meta="默认档" />
        <Monthly rows={report.monthly} />
      </div>
      <Split split={report.split} />
      <Funnel funnel={report.funnel} meta={`默认档（最长持有 ${report.default_hold} 日）`} />
      <Rejected report={report} />
      <Samples record={record} report={report} />
      <Foot record={record} report={report} />
    </div>
  );
}

// ------------------------------------------------------------------ 头部

function Fact({ k, children }: { k: string; children: ReactNode }) {
  return <div className="min-w-0"><dt className="text-micro text-3">{k}</dt><dd className="num mt-0.5 text-body text-1">{children}</dd></div>;
}

function Head({ record, report, compare, onCompare, cmp }: { record: RunRecord; report: TacticReport; compare: boolean; onCompare: (v: boolean) => void; cmp: ReturnType<typeof compareNote> }) {
  const h = report.header;
  const prev = record.previous;
  return (
    <section className="panel min-w-0 p-3" aria-label="回测概况">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 className="text-title font-semibold text-1">{record.name} <span className="num text-body font-normal text-3">{ownerLabel(record)}</span></h2>
          <p className="mt-0.5 text-caption text-3">出自战法「{record.name}」{record.owner.kind === "tactic" ? `第 ${record.owner.version} 版` : "（预设，示例参数）"}，程序按规则回测，没有经过模型。</p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2 text-caption text-2">
          <Switch on={compare} onChange={onCompare} disabled={!cmp.available} title={cmp.available ? "统计格下面显示上一次的值和差值" : cmp.reason}>对比上一次</Switch>
          {!cmp.available && <span className="text-3">{cmp.reason}</span>}
        </div>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
        <Fact k="回测时间">{fmtWhen(h.ran_at)}</Fact>
        <Fact k="数据截止">{h.data_as_of}</Fact>
        <Fact k="区间">{h.range.start} 至 {h.range.end}</Fact>
        <Fact k="交易日">{h.trading_days} 天</Fact>
      </dl>
      {rangeClamped(h.range) && <p className="mt-2 text-caption text-2">要的是 <span className="num">{h.range.requested_start} 至 {h.range.requested_end}</span>，本机面板只有 <span className="num">{h.panel.first} 至 {h.panel.last}</span>，按能算的这一段算。</p>}
      {h.notes.map((n) => <Notice key={n} className="mt-2 text-caption text-2">{n}</Notice>)}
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
        {h.no_package_weekdays && h.no_package_weekdays.count > 0 && (
          <details className="mt-1"><summary className="cursor-pointer text-2 hover:text-1">有 <span className="num">{h.no_package_weekdays.count}</span> 个工作日源站没有盘后包</summary>
            <p className="mt-1 text-3">{h.no_package_weekdays.note}</p>
            <p className="num mt-1 text-3">{h.no_package_weekdays.dates.join("、")}</p>
          </details>
        )}
        {h.pool_snapshot_days && (
          <p className="mt-1 text-3">涨停池快照：本机有 <span className="num">{h.pool_snapshot_days.count}</span> 天{h.pool_snapshot_days.first ? <>，从 <span className="num">{h.pool_snapshot_days.first}</span> 起</> : null}。{h.pool_snapshot_days.note}</p>
        )}
      </div>
    </section>
  );
}

/** 跑这次回测时面板还在补：写明哪一段已下载但没算好、这次没用到 */
export function PanelBusyNote({ panel }: { panel: TacticReport["header"]["panel"] }) {
  if (!panel.pending && !panel.updating) return null;
  return (
    <p className="mt-2 text-caption text-2">
      跑这次回测时面板还在补{panel.updating ? `：${panel.updating.text}` : ""}。
      {panel.pending && <> <span className="num">{panel.pending.first} 至 {panel.pending.last}</span> 的行情已下载、派生数据还没算好，这次没用到；补完后重新回测，能用的区间会变长。</>}
    </p>
  );
}

// ------------------------------------------------------------------ 规则

function Rules({ report, record }: { report: TacticReport; record: RunRecord }) {
  return (
    <details className="panel min-w-0">
      <summary className="flex h-8 cursor-pointer items-center gap-2 px-3 text-body font-semibold text-1">本次用的规则<span className="text-caption font-normal text-3">{ownerLabel(record)} · 只读，{report.rules.length} 行</span></summary>
      <dl className="border-t border-line p-3 text-caption leading-6">
        {report.rules.map((r, i) => (
          <div key={i} className="grid gap-x-3 sm:grid-cols-[7rem_1fr]"><dt className="text-3">{r.section}</dt><dd className="min-w-0 text-1">{r.text}</dd></div>
        ))}
      </dl>
    </details>
  );
}

// ------------------------------------------------------------------ 统计格

export function StatsGrid({ stats, deltas, meta, title = "统计" }: { stats: TacticStats; deltas: StatDelta[] | null; meta?: ReactNode; title?: string }) {
  const cells = statCells(stats);
  return (
    <section className="panel min-w-0" aria-label="统计">
      <header className="flex h-8 items-center gap-2 border-b border-line px-3"><h3 className="text-body font-semibold text-1">{title}</h3>{meta && <span className="min-w-0 truncate text-caption text-3">{meta}</span>}</header>
      {stats.low_sample && stats.n > 0 && <Notice className="px-3 pt-2 text-caption text-2">{stats.low_sample_reason ?? "样本不足 20 笔，均值类读数不显示"}</Notice>}
      <dl className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5">
        {cells.map((c) => {
          const d = deltas?.find((x) => x.key === c.key);
          return (
            <div key={c.key} className="metric-strip-cell">
              <dt className="text-micro text-2" title={c.hint}>{c.label}</dt>
              <dd className={cn("num mt-1", c.missing ? "text-body leading-5 text-3" : cn("text-metric font-semibold", c.signed ? toneOf(c.value) : "text-1"))}>{c.text}</dd>
              {c.sub && <dd className="num mt-0.5 text-micro leading-4 text-3">{c.sub}</dd>}
              {d && (
                <dd className="num mt-1 border-t border-line pt-1 text-micro leading-4 text-3">
                  上次 <span className="text-2">{d.prevText}</span>
                  <span className={cn("ml-1.5", d.delta === null || d.delta === 0 ? "text-3" : "text-1")}>{d.deltaText}</span>
                </dd>
              )}
            </div>
          );
        })}
      </dl>
    </section>
  );
}

// ------------------------------------------------------------------ 档位

export function StatCellTd({ stats, k }: { stats: TacticStats; k: Parameters<typeof statText>[1] }) {
  const c = statCells(stats).find((x) => x.key === k)!;
  return <td className={cn(TD, c.missing ? "text-3" : c.signed ? toneOf(c.value) : "text-1")}>{c.text}</td>;
}

function Tiers({ report }: { report: TacticReport }) {
  return (
    <Panel title="各持有期" meta="同一批信号，最长持有天数不同，各自回测" dense>
      <div className="overflow-x-auto">
        <table className="num w-full min-w-[720px] text-caption">
          <thead><tr className="border-b border-line text-micro text-3">
            <th className="px-3 py-1.5 text-left font-normal">最长持有</th>
            {["笔数", "胜率", "盈亏比", "平均收益", "中位收益", "平均超额", "最大盈利", "最大亏损", "还在持有", "除权剔除"].map((h) => <th key={h} className={TH}>{h}</th>)}
          </tr></thead>
          <tbody>
            {report.tiers.map((t) => {
              const main = t.hold_days === report.default_hold;
              return (
                <tr key={t.hold_days} className={cn("border-b border-line last:border-0", main && "bg-layer")}>
                  <td className="whitespace-nowrap px-3 py-1.5 text-left text-1">{t.hold_days} 日{main && <span className="ml-1.5 rounded-sm border border-line-strong px-1 text-micro text-2">默认</span>}</td>
                  <td className={cn(TD, "text-1")}>{t.stats.n}</td>
                  <StatCellTd stats={t.stats} k="win_rate" />
                  <StatCellTd stats={t.stats} k="profit_loss_ratio" />
                  <StatCellTd stats={t.stats} k="avg_return" />
                  <StatCellTd stats={t.stats} k="median_return" />
                  <StatCellTd stats={t.stats} k="avg_excess" />
                  <StatCellTd stats={t.stats} k="max_gain" />
                  <StatCellTd stats={t.stats} k="max_loss" />
                  <td className={cn(TD, t.holding ? "text-1" : "text-3")}>{t.holding}</td>
                  <td className={cn(TD, t.ex_right_dropped ? "text-1" : "text-3")}>{t.ex_right_dropped}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

// ------------------------------------------------------------------ 分布

export function Distribution({ buckets, meta }: { buckets: TacticReport["distribution"]; meta?: string }) {
  const p = usePalette();
  const total = buckets.reduce((s, b) => s + b.count, 0);
  const option = useMemo(() => ({
    grid: { left: 8, right: 36, top: 12, bottom: 44 },
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
    xAxis: { type: "category", data: buckets.map((b) => b.label), axisTick: { show: false }, axisLabel: { interval: 0, rotate: 40, fontSize: 11 } },
    yAxis: { type: "value", position: "right", splitNumber: 3, minInterval: 1, axisTick: { show: false } },
    series: [{
      type: "bar", name: "笔数", barCategoryGap: "18%",
      // 桶的上沿不超过 0 的是亏损区间
      data: buckets.map((b) => ({ value: b.count, itemStyle: { color: b.hi !== null && b.hi <= 0 ? p.fall : p.rise } })),
    }],
  }), [buckets, p]);
  return (
    <Panel title="单笔收益分布" meta={`${meta ? `${meta} · ` : ""}计入的 ${total} 笔`}>
      {total === 0 ? <p className="text-caption text-3">没有计入统计的样本，画不出分布。</p> : <EChart option={option} height={220} />}
      <details className="mt-1 text-caption">
        <summary className="cursor-pointer text-3 hover:text-1">看每档笔数</summary>
        <table className="num mt-1 w-full">
          <thead><tr className="border-b border-line text-micro text-3"><th className="py-1 text-left font-normal">区间</th><th className="py-1 text-right font-normal">笔数</th></tr></thead>
          <tbody>{buckets.map((b) => <tr key={b.label} className="border-b border-line last:border-0"><td className="py-1 text-2">{b.label}</td><td className={cn("py-1 text-right", b.count ? "text-1" : "text-3")}>{b.count}</td></tr>)}</tbody>
        </table>
      </details>
    </Panel>
  );
}

// ------------------------------------------------------------------ 按月

export function Monthly({ rows, title = "按月" }: { rows: TacticReport["monthly"]; title?: string }) {
  return (
    <Panel title={title} meta="按事件日所在月份；不到 10 笔的月份只当参考" dense>
      {!rows.length ? <p className="p-3 text-caption text-3">没有计入统计的样本。</p> : (
        <table className="num w-full text-caption">
          <thead><tr className="border-b border-line text-micro text-3"><th className="px-3 py-1.5 text-left font-normal">月份</th><th className={TH}>笔数</th><th className={TH}>平均收益</th><th className={cn(TH, "pr-3")}>胜率</th></tr></thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.month} className="border-b border-line last:border-0">
                <td className={cn("px-3 py-1.5 text-left", m.low_sample ? "text-3" : "text-1")}>{m.month}{m.low_sample && <span className="ml-1.5 text-micro text-warn">样本少</span>}</td>
                <td className={cn(TD, m.low_sample ? "text-3" : "text-1")}>{m.n}</td>
                <td className={cn(TD, m.low_sample ? "text-3" : toneOf(m.avg_return))}>{pctText(m.avg_return) ?? "没有数"}</td>
                <td className={cn(TD, "pr-3", m.low_sample ? "text-3" : "text-1")}>{pctText(m.win_rate, false) ?? "没有数"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

// ------------------------------------------------------------------ 样本内外

const SPLIT_ROWS: { k: Parameters<typeof statText>[1]; label: string }[] = [
  { k: "n", label: "笔数" }, { k: "win_rate", label: "胜率" }, { k: "profit_loss_ratio", label: "盈亏比" }, { k: "avg_return", label: "平均收益" },
  { k: "median_return", label: "中位收益" }, { k: "avg_excess", label: "平均超额" }, { k: "max_gain", label: "最大盈利" }, { k: "max_loss", label: "最大亏损" },
  { k: "max_consecutive_losses", label: "最长连亏" },
];

type SplitOf = NonNullable<TacticReport["split"]>;
/** `extra`：统计行前面再加的行（模式报告的两段资金收益） */
export function Split({ split: s, extra }: { split: TacticReport["split"]; extra?: { label: string; cell: (side: SplitOf["in_sample"]) => ReactNode }[] }) {
  if (!s) return <Panel title="样本内 / 样本外"><p className="text-caption text-2">没有切样本外（样本外比例设的是 0）。</p></Panel>;
  if (!s.split_date) {
    return <Panel title="样本内 / 样本外"><p className="text-caption text-2">交易日太少，切不出样本外；下面的统计就是全部。</p>{s.note && <p className="mt-1 text-caption text-3">{s.note}</p>}</Panel>;
  }
  const side = (x: typeof s.in_sample) => <><span className="num">{x.start ?? "—"} 至 {x.end ?? "—"}</span> · <span className="num">{x.trading_days}</span> 天</>;
  return (
    <Panel title="样本内 / 样本外" meta={<>后 <span className="num">{Math.round(s.ratio * 100)}%</span> 的交易日留作样本外，从 <span className="num">{s.split_date}</span> 起</>} dense>
      <div className="overflow-x-auto">
        <table className="num w-full min-w-[420px] text-caption">
          <thead><tr className="border-b border-line text-micro text-3">
            <th className="px-3 py-1.5 text-left font-normal" />
            <th className={TH}>样本内<span className="block text-3">{side(s.in_sample)}</span></th>
            <th className={cn(TH, "pr-3")}>样本外<span className="block text-3">{side(s.out_of_sample)}</span></th>
          </tr></thead>
          <tbody>
            {(extra ?? []).map((r) => (
              <tr key={r.label} className="border-b border-line">
                <td className="px-3 py-1.5 text-left text-2">{r.label}</td>
                <td className={TD}>{r.cell(s.in_sample)}</td>
                <td className={cn(TD, "pr-3")}>{r.cell(s.out_of_sample)}</td>
              </tr>
            ))}
            {SPLIT_ROWS.map((r) => (
              <tr key={r.k} className="border-b border-line last:border-0">
                <td className="px-3 py-1.5 text-left text-2">{r.label}</td>
                <StatCellTd stats={s.in_sample.stats} k={r.k} />
                <StatCellTd stats={s.out_of_sample.stats} k={r.k} />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="border-t border-line px-3 py-2 text-caption leading-5 text-3">{s.note}</p>
    </Panel>
  );
}

// ------------------------------------------------------------------ 样本去向

/** 分段条的灰阶：去掉的各项深浅交替，计入的那一段用强调色 */
const SEG_TONES = ["hsl(var(--line-strong))", "hsl(var(--text-3) / .6)", "hsl(var(--text-4))", "hsl(var(--text-2) / .55)"];

type FunnelOf = Pick<TacticFunnel, "selected" | "items" | "sum" | "sum_matches" | "passed_before_rank" | "note"> & Partial<TacticFunnel>;
/** 样本去向。单条战法的报告带择时和缺数据的条件；模式报告的去向项更多（名额、额度、同题材……），这几项没有 */
export function Funnel({ funnel: f, meta, id = "tactic-funnel" }: { funnel: FunnelOf; meta?: string; id?: string }) {
  const m = funnelRows(f);
  const missingBy = f.missing_by_condition ?? [];
  const missingEx = f.missing_examples ?? [];
  const segs = [...m.dropped.filter((r) => r.count > 0), ...(m.countedRow && m.countedRow.count > 0 ? [m.countedRow] : [])];
  return (
    <Panel title="样本去向" meta={meta} id={id}>
      <p className="num text-body text-1">
        选中 <strong className="font-semibold">{m.selected}</strong>
        <span className="mx-2 text-3">→</span>去掉 <strong className="font-semibold">{m.removed}</strong>
        <span className="mx-2 text-3">→</span>计入 <strong className="font-semibold">{m.counted}</strong>
      </p>
      {!f.sum_matches && <Notice tone="error" role="alert" className="mt-2 text-caption text-1">各项相加对不上选中数（相加 {f.sum}，选中 {f.selected}）。这份报告的去向不可信，请重新回测。</Notice>}
      {m.selected > 0 && (
        <div className="mt-3 flex h-3 w-full overflow-hidden rounded-sm bg-layer" role="img" aria-label={`选中 ${m.selected}，计入 ${m.counted}`}>
          {segs.map((r, i) => (
            <span key={r.id} title={`${r.label} ${r.count}（${r.shareText}）`} style={{ width: `${(r.share ?? 0) * 100}%`, minWidth: 2, ...(r.counted ? {} : { background: SEG_TONES[i % SEG_TONES.length] }) }}
              className={cn("h-full border-r border-panel last:border-r-0", r.counted && "bg-accent")} />
          ))}
        </div>
      )}
      <table className="num mt-3 w-full text-caption">
        <thead><tr className="border-b border-line text-micro text-3"><th className="py-1.5 text-left font-normal">去向</th><th className={TH}>股票·日</th><th className={cn(TH, "pr-0")}>占选中</th></tr></thead>
        <tbody>
          <tr className="border-b border-line"><td className="py-1.5 text-1">选中</td><td className={cn(TD, "text-1")}>{m.selected}</td><td className={cn(TD, "pr-0 text-3")}>{m.selected > 0 ? "100.0%" : "—"}</td></tr>
          {m.dropped.map((r) => (
            <tr key={r.id} className={cn("border-b border-line", r.count === 0 && "text-3")}>
              <td className={cn("py-1.5 pl-4", r.count ? "text-2" : "text-3")}><span className="mr-1.5 text-3">−</span>{r.label}</td>
              <td className={cn(TD, r.count ? "text-1" : "text-3")}>{r.count}</td>
              <td className={cn(TD, "pr-0", r.count ? "text-2" : "text-3")}>{r.shareText}</td>
            </tr>
          ))}
          <tr><td className="py-1.5 font-medium text-1">{m.countedRow?.label ?? "计入统计"}</td><td className={cn(TD, "font-medium text-1")}>{m.counted}</td><td className={cn(TD, "pr-0 text-1")}>{m.countedRow?.shareText ?? "—"}</td></tr>
        </tbody>
      </table>
      <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-1 border-t border-line pt-2 text-caption text-2 sm:grid-cols-3">
        <div><dt className="inline text-3">排序前条件满足：</dt><dd className="num inline text-1">{f.passed_before_rank} 个股票·日</dd></div>
        {f.timing_blocked_days !== undefined && <div><dt className="inline text-3">择时没过：</dt><dd className="num inline text-1">{f.timing_blocked_days} 天</dd></div>}
        {f.timing_missing_days !== undefined && <div><dt className="inline text-3">择时缺数据：</dt><dd className="num inline text-1">{f.timing_missing_days} 天</dd></div>}
      </dl>
      <p className="mt-2 text-caption leading-5 text-3">{f.note}</p>
      {(missingBy.length > 0 || missingEx.length > 0) && (
        <details className="mt-2 border-t border-line pt-2 text-caption">
          <summary className="cursor-pointer text-2 hover:text-1">缺数据的是哪些条件（{missingBy.length} 条）</summary>
          <ul className="num mt-1 space-y-0.5">{missingBy.map((c) => <li key={c.condition} className="flex justify-between gap-3"><span className="text-2">{c.condition}</span><span className="text-1">{c.count}</span></li>)}</ul>
          {missingEx.length > 0 && (
            <>
              <p className="mt-2 text-micro text-3">例子（最多 50 条）</p>
              <ul className="mt-1 space-y-0.5">{missingEx.map((e, i) => <li key={i} className="text-2"><span className="num text-3">{e.event_date}</span> {e.name} <span className="font-mono text-micro text-3">{e.code}</span>：{e.conditions.join("；")}</li>)}</ul>
            </>
          )}
        </details>
      )}
    </Panel>
  );
}

// ------------------------------------------------------------------ 缺数据的条件

function Rejected({ report }: { report: TacticReport }) {
  const rows = report.rejected_conditions;
  return (
    <Panel title="缺数据的条件" meta={rows.length ? `${rows.length} 条` : undefined}>
      {!rows.length ? <p className="text-caption text-2">所有条件在整个区间都有数据。</p> : (
        <ul className="divide-y divide-line text-caption">
          {rows.map((r, i) => (
            <li key={i} className="py-2 first:pt-0 last:pb-0">
              <p className="text-body text-1"><span className="mr-2 text-caption text-3">{r.where}</span>{r.condition}</p>
              <p className="num mt-1 text-2">
                数据起点：{r.data_start ?? "本机没有这个指标"}
                <span className="mx-2 text-4">|</span>受影响 {r.affected_days} / {r.total_days} 个交易日
              </p>
              <p className="mt-1 text-2">{r.reason}</p>
              <p className="mt-0.5 text-3">{r.handling}</p>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

// ------------------------------------------------------------------ 样本明细

function downloadCsv(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Samples({ record, report }: { record: RunRecord; report: TacticReport }) {
  const [filter, setFilter] = useState<SampleStatus | "all">("all");
  const [sort, setSort] = useState<SortState | null>(null);
  const [page, setPage] = useState(1);
  const counts = useMemo(() => statusCounts(report.samples), [report.samples]);
  const rows = useMemo(() => selectSamples(report.samples, filter, sort), [report.samples, filter, sort]);
  const pg = pageOf(rows, page);
  const onSort = (key: string, first?: "asc" | "desc") => { setSort((cur) => nextSort(cur, key, first)); setPage(1); };
  const open = (s: TacticSample) => openStock(s.code, { name: s.name, date: s.event_date });
  return (
    <Panel title="样本明细" dense
      meta={<>排序后进了每天前几只的 <span className="num">{report.samples.length}</span> 条；被挤掉、连续入选、缺数据的只有计数，见样本去向</>}
      actions={<Button size="sm" variant="secondary" icon={<Download className="h-3.5 w-3.5" strokeWidth={1.75} />} disabled={!rows.length}
        title="按当前筛选和排序导出全部行；每个持有档各带一列" onClick={() => downloadCsv(csvFileName(record), samplesCsv(rows, report.tiers.map((t) => t.hold_days)))}>导出 CSV</Button>}>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <Tabs variant="chip" size="sm" label="按去向筛选" value={filter} onChange={(k) => { setFilter(k); setPage(1); }}
          options={[{ key: "all" as const, label: "全部", badge: report.samples.length }, ...counts.map((c) => ({ key: c.key, label: c.label, badge: c.count }))]} />
      </div>
      {!rows.length ? <p className="p-3 text-caption text-3">{report.samples.length ? "这个去向下没有样本。" : "没有进入每天前几只的样本。"}</p> : (
        <div className="overflow-x-auto">
          <table className="num w-full min-w-[860px] text-caption">
            <thead><tr className="border-b border-line text-micro text-3 [&>th]:px-2 [&>th]:py-1.5 [&>th]:font-normal">
              <SortTh label="事件日" k="event_date" sort={sort} onSort={onSort} className="pl-3 text-left" />
              <SortTh label="股票" k="code" sort={sort} onSort={onSort} firstDir="asc" className="text-left" />
              <SortTh label="去向" k="status" sort={sort} onSort={onSort} firstDir="asc" className="text-left" />
              <SortTh label="买入" k="buy_date" sort={sort} onSort={onSort} right />
              <SortTh label="卖出" k="sell_date" sort={sort} onSort={onSort} right />
              <SortTh label="卖出原因" k="exit_reason" sort={sort} onSort={onSort} firstDir="asc" className="text-left" />
              <SortTh label="收益" k="return" sort={sort} onSort={onSort} right />
              <SortTh label="超额" k="excess" sort={sort} onSort={onSort} right className="pr-3" />
            </tr></thead>
            <tbody>
              {pg.rows.map((s) => {
                const ret = shownReturn(s);
                return (
                  <tr key={`${s.event_date}-${s.code}`} onClick={() => open(s)} title="点一行看这只股票"
                    className="cursor-pointer border-b border-line last:border-0 hover:bg-layer">
                    <td className="whitespace-nowrap py-1.5 pl-3 pr-2 text-2">{s.event_date}</td>
                    <td className="px-2 py-1.5"><StockLink code={s.code} name={s.name} showCode meta={{ date: s.event_date }} /></td>
                    <td className={cn("whitespace-nowrap px-2 py-1.5", s.status === "counted" ? "text-2" : "text-1")}>{s.status_label}</td>
                    <td className={cn(TD, "whitespace-nowrap")}>{s.buy_date ? <><span className="text-2">{s.buy_date}</span> <span className="text-1">{price(s.buy_price)}</span></> : <span className="text-3">没买进</span>}</td>
                    <td className={cn(TD, "whitespace-nowrap")}>{s.sell_date ? <><span className="text-2">{s.sell_date}</span> <span className="text-1">{price(s.sell_price)}</span></> : <span className="text-3">{s.holding ? "还在持有" : "—"}</span>}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-2">{s.exit_reason ?? <span className="text-3">—</span>}</td>
                    <td className={cn(TD, "whitespace-nowrap", ret.value === null ? "text-3" : toneOf(ret.value))}>
                      {pctText(ret.value) ?? (s.buy_date ? "没有数" : "—")}{ret.floating && ret.value !== null && <span className="ml-1 text-micro text-3">浮动</span>}
                    </td>
                    <td className={cn(TD, "whitespace-nowrap pr-3", s.excess_pct === null ? "text-3" : toneOf(s.excess_pct))}>{pctText(s.excess_pct) ?? "—"}</td>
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

// ------------------------------------------------------------------ 页脚

function Foot({ record, report }: { record: RunRecord; report: TacticReport }) {
  const c = report.header.costs;
  const fill = report.rules.find((r) => r.section === "回测成交");
  return (
    <footer className="panel min-w-0 p-3 text-caption leading-5 text-2">
      <p className="text-body font-medium text-1">{TACTIC_DISCLAIMER}。</p>
      <p className="mt-1 text-3">出自战法「{record.name}」{ownerLabel(record)}，是这套规则在历史上的确定性结果，不给目标价，也不是买卖信号。</p>
      <div className="mt-2 border-t border-line pt-2">
        <p className="text-micro text-3">成交假设</p>
        <p className="num mt-1">佣金万 {c.commission_bps}（单边）· 滑点 {c.slippage_pct}% · {c.ex_right === "drop" ? "跨除权的样本剔除" : "跨除权按因子复权"}</p>
        {fill && <p className="mt-0.5">{fill.text}</p>}
        <p className="mt-0.5 text-3">{c.note}</p>
      </div>
      <div className="mt-2 border-t border-line pt-2">
        <p className="text-micro text-3">口径</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-4">{report.disclosures.map((d) => <li key={d}>{d}</li>)}</ul>
      </div>
    </footer>
  );
}
