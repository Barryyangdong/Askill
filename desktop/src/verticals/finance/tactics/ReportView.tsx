/**
 * 回测报告的展示：给一份回测记录，画出头部、规则、统计、档位、分布、按月、样本内外、样本去向、缺数据的条件和样本明细。
 * 对照采用服务端样本匹配，数字全部来自程序按规则算出的报告，这里不改写、不补充。
 * 回测样本不登记给 AI（这个目录不引用页面上下文登记）。
 */
import { Fragment, useMemo, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { toneOf, type FunnelItem, type RunRecord, type SamplePage, type TacticFunnel, type TacticReport, type TacticSample, type TacticStats } from "@/lib/tactics";
import { EChart } from "@/components/ui/EChart";
import { InfoButton } from "@/components/ui/InfoButton";
import { Notice } from "@/components/ui/Notice";
import { Panel } from "@/components/ui/Panel";
import { Switch } from "@/components/ui/Switch";
import { usePalette } from "@/components/ui/chartPalette";
import { StudyReport, SampleCompare, useSampleCompare } from "./StudyReport";
import { reportTarget } from "./studio";
import { ModeReturn } from "./ModeReturn";
import { ReturnOverview } from "./ReturnOverview";
import { ReportFreeze } from "./Validation";
import { DeltaTd, DeltaText, DeltaTh } from "./Delta";
import { TacticSamples, useSampleDrill, type SampleDrill } from "./Samples";
import { TimeNote, When } from "./When";
import { deltaOf, prevFunnelCount, prevRow, statDelta, statDeltas, type Delta, type StatDelta } from "./compare";
import { compareNote, funnelRows, ownerLabel, rangeClamped, statCells, statText, type StatKey } from "./reportModel";

export const TACTIC_DISCLAIMER = "历史统计不代表未来收益，不构成投资建议";

const TH = "px-2 py-1.5 text-right font-normal";
const TD = "px-2 py-1.5 text-right";
const pctText = (v: number | null | undefined, signed = true) => (v === null || v === undefined || !Number.isFinite(v) ? null : `${signed && v > 0 ? "+" : ""}${v.toFixed(2)}%`);

export interface ReportViewProps {
  record: RunRecord;
  hide?: boolean;
  /** 进门就打开「对比上一次」（测试和从历史回测列表跳来时用） */
  defaultCompare?: boolean;
  /** 已经拿到的样本明细第一页（测试直接给；页面上不给，明细自己向服务端一页一页要） */
  samplesFirst?: SamplePage<TacticSample> | null;
}

export { Fact, TH as REPORT_TH, TD as REPORT_TD };

export function ReportView({ record, defaultCompare = false, samplesFirst, hide }: ReportViewProps) {
  const report = record.report;
  const drill = useSampleDrill(record.run_id, samplesFirst);
  const cmp = compareNote(record);
  const [compare, setCompare] = useState(defaultCompare);
  const comparing = compare && cmp.available;
  const check = useSampleCompare(record, comparing && !!report?.audit);
  if (!report) {
    return <Panel title="回测报告"><p className="text-body text-2">这次回测没有生成报告。</p></Panel>;
  }
  const on = comparing && (!report.audit || !!check.data?.comparable);
  const deltas = on && record.previous?.stats ? statDeltas(report.stats, record.previous.stats) : null;
  // 各表的差值要上一次那份报告里的对应块；读不到时各表不加差值列（头部写明），统计格照常比
  const pr = on ? record.previous_report ?? null : null;
  return (
    <div className="tro-report mx-auto flex min-w-0 flex-col gap-2">
      <Head record={record} report={report} compare={comparing} onCompare={setCompare} cmp={cmp} tablesMissing={on && !pr} />
      <ReturnOverview key={record.run_id} record={record} hide={hide} />
      <div className="tro-study" id="return-study">
        <h3>样本研究</h3>
        <span>每笔样本等权统计，不受每日仓位限制，可跟踪至区间结束后。</span>
        {!hide && report.nav?.available && <button type="button" onClick={() => document.getElementById("return-top")?.scrollIntoView()}>查看收益曲线</button>}
      </div>
      {comparing && report.audit && <SampleCompare state={check}/>}
      <StudyReport key={"study:" + record.run_id} report={report} record={record}/>
      {report.audit && <ReportFreeze record={record}/>}
      <Rules report={report} record={record} />
      <StatsGrid stats={report.stats} clustered={!!report.audit} deltas={deltas} meta={<>默认档：最长持有 <span className="num">{report.default_hold}</span> 日；收益已扣费用和滑点</>} />
      <Tiers report={report} prev={pr ? pr.tiers : undefined} />
      <div className="grid gap-2 lg:grid-cols-2">
        <Distribution buckets={report.distribution} meta="默认档" />
        <Monthly rows={report.monthly} prev={pr ? pr.monthly : undefined} />
      </div>
      <Split split={report.split} prev={pr ? pr.split : undefined} />
      <Funnel drill={drill} funnel={report.funnel} meta={`默认档（最长持有 ${report.default_hold} 日）`} prev={pr ? pr.funnel : undefined} />
      <MinuteNote funnel={report.funnel} minute={report.minute} intraday={report.tactic?.fill?.at === "intraday"} />
      <Rejected report={report} />
      <TacticSamples record={record} drill={drill} first={samplesFirst} />
      <Foot record={record} report={report} />
    </div>
  );
}

// ------------------------------------------------------------------ 头部

function Fact({ k, children }: { k: string; children: ReactNode }) {
  return <div className="min-w-0"><dt className="text-micro text-3">{k}</dt><dd className="num mt-0.5 text-body text-1">{children}</dd></div>;
}

/** 对比打开了、但上一次那份报告文件读不到：各表没有差值可比，写明 */
export const TABLES_MISSING = "上一次的报告文件读不到，下面各表没有差值可比；统计格用的是上一次留下的摘要，照常能比。";

function Head({ record, report, compare, onCompare, cmp, tablesMissing }: { record: RunRecord; report: TacticReport; compare: boolean; onCompare: (v: boolean) => void; cmp: ReturnType<typeof compareNote>; tablesMissing: boolean }) {
  const h = report.header;
  const prev = record.previous;
  return (
    <section className="panel min-w-0 p-3" aria-label="回测概况" id="return-top">
      <div className="tro-heading">
        <h2 className="text-title font-semibold text-1">{record.name} <span className="num text-body font-normal text-3">{ownerLabel(record)}</span></h2>
        <span className="num">{h.range.start} 至 {h.range.end} · {h.trading_days} 个交易日</span>
        {record.forward && <span>前向验证</span>}
        {record.settings.execution === "explore" ? <span className="text-warn">历史探索 · 含理想化假设</span> :
          record.settings.execution === "strict" || report.nav ? <span>严格执行</span> : null}
        <div className="ml-auto flex flex-wrap items-center gap-2 text-caption text-2">
          <Switch on={compare} onChange={onCompare} disabled={!cmp.available} title={cmp.available ? "统计格下面写上一次的值和差值；档位、按月、样本内外、样本去向各表多出「较上次」一列" : cmp.reason}>对比上一次</Switch>
          {!cmp.available && <span className="text-3">{cmp.reason}</span>}
          <ModeReturn target={reportTarget(record)} settings={record.settings}/>
        </div>
      </div>
      {rangeClamped(h.range) && <p className="mt-2 text-caption text-warn">已按可用数据缩短回测区间。</p>}
      {h.missing_dates.length > 0 && <p className="mt-2 text-caption text-warn">数据缺口 {h.missing_dates.length} 日，详见数据与口径。</p>}
      <details className="mt-1 text-caption text-2">
        <summary className="cursor-pointer hover:text-1">数据与口径 · 截至 {h.data_as_of} · 默认持有上限 {report.default_hold} 日</summary>
        <p className="mt-1 text-3">出自战法「{record.name}」{record.owner.kind === "tactic" ? `第 ${record.owner.version} 版` : "（预设）"}，程序按规则回测，没有经过模型。</p>
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
          <Fact k="回测时间"><When iso={h.ran_at} zone /></Fact>
          <Fact k="数据截止">{h.data_as_of}</Fact>
          <Fact k="区间">{h.range.start} 至 {h.range.end}</Fact>
          <Fact k="交易日">{h.trading_days} 天</Fact>
        </dl>
        <TimeNote />
        {rangeClamped(h.range) && <p className="mt-2 text-caption text-2">要的是 <span className="num">{h.range.requested_start} 至 {h.range.requested_end}</span>，本机面板只有 <span className="num">{h.panel.first} 至 {h.panel.last}</span>，按能算的这一段算。</p>}
        {h.notes.map((n) => <Notice key={n} className="mt-2 text-caption text-2">{n}</Notice>)}
        <PanelBusyNote panel={h.panel} />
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
      </details>
      {compare && prev && (
        <div className="mt-2 border-t border-line pt-2 text-caption text-2">
          <p>上一次：<When iso={prev.started_at} zone className="num" /> · {cmp.version} · <span className="num">{cmp.range}</span><span className="ml-2 text-3">差值 = 这次减上一次，<span className="text-up">↑</span> 变大、<span className="text-down">↓</span> 变小，只说数字的方向。</span></p>
          {cmp.caveats.map((c) => <Notice key={c} className="mt-1">{c}</Notice>)}
          {tablesMissing && <Notice className="mt-1">{TABLES_MISSING}</Notice>}
        </div>
      )}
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

export function StatsGrid({ stats, deltas, meta, title = "统计", clustered = false }: { clustered?: boolean; stats: TacticStats; deltas: StatDelta[] | null; meta?: ReactNode; title?: string }) {
  const cells = statCells(stats, clustered);
  return (
    <section className="panel min-w-0" aria-label="统计">
      <header className="flex h-8 items-center gap-2 border-b border-line px-3"><h3 className="text-body font-semibold text-1">{title}</h3><ReadingNotes cells={cells} />{meta && <span className="min-w-0 truncate text-caption text-3">{meta}</span>}</header>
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
                  <DeltaText delta={d.delta} className="ml-1.5" />
                </dd>
              )}
            </div>
          );
        })}
      </dl>
    </section>
  );
}

/** 各格怎么算：悬停才有的提示在手机上看不到，收进标题旁的说明按钮里，点开逐条列出 */
export function ReadingNotes({ cells, label = "各读数怎么算" }: { cells: readonly { key: string; label: string; hint?: string }[]; label?: string }) {
  const noted = cells.filter((c) => c.hint);
  if (!noted.length) return null;
  return <InfoButton label={label} described>{noted.map((c, i) => <span key={c.key} className={cn("block", i > 0 && "mt-1.5")}><b>{c.label}</b>：{c.hint}</span>)}</InfoButton>;
}

// ------------------------------------------------------------------ 档位

export function StatCellTd({ stats, k }: { stats: TacticStats; k: Parameters<typeof statText>[1] }) {
  const c = statCells(stats).find((x) => x.key === k)!;
  // 没算出来的原因可能是一整句：表格里只占一格的宽度，全文放在悬停里
  if (c.missing && c.text.length > 10) return <td className={cn(TD, "text-3")} title={c.text}><span className="inline-block max-w-[5rem] truncate align-bottom">{c.text}</span></td>;
  return <td className={cn(TD, c.missing ? "text-3" : c.signed ? toneOf(c.value) : "text-1")} title={c.missing ? c.hint : undefined}>{c.text}</td>;
}

const TIER_KEYS: StatKey[] = ["win_rate", "profit_loss_ratio", "avg_return", "median_return", "avg_excess", "max_gain", "max_loss"];

/** `prev`：上一次的档位表（对比打开时给）；按最长持有天数对上，上一次没有这一档就写没法比 */
function Tiers({ report, prev }: { report: TacticReport; prev?: TacticReport["tiers"] }) {
  const cmp = prev !== undefined;
  return (
    <Panel title="各持有期" meta={cmp ? "同一批信号，最长持有天数不同，各自回测；「较上次」按同一档比" : "同一批信号，最长持有天数不同，各自回测"} dense>
      <div className="overflow-x-auto">
        <table className={cn("num w-full text-caption", cmp ? "min-w-[1180px]" : "min-w-[720px]")}>
          <thead><tr className="border-b border-line text-micro text-3">
            <th className="px-3 py-1.5 text-left font-normal">最长持有</th>
            {["笔数", "胜率", "盈亏比", "平均收益", "中位收益", "平均超额", "最大盈利", "最大亏损", "还在持有", "除权剔除"].map((h) => <Fragment key={h}><th className={TH}>{h}</th>{cmp && <DeltaTh />}</Fragment>)}
          </tr></thead>
          <tbody>
            {report.tiers.map((t) => {
              const main = t.hold_days === report.default_hold;
              const was = cmp ? prevRow(prev, (x) => x.hold_days === t.hold_days) : null;
              return (
                <tr key={t.hold_days} className={cn("border-b border-line last:border-0", main && "bg-layer")}>
                  <td className="whitespace-nowrap px-3 py-1.5 text-left text-1">{t.hold_days} 日{main && <span className="ml-1.5 rounded-sm border border-line-strong px-1 text-micro text-2">默认</span>}</td>
                  <td className={cn(TD, "text-1")}>{t.stats.n}</td>
                  {cmp && <DeltaTd delta={deltaOf(t.stats.n, was?.stats.n, "int")} />}
                  {TIER_KEYS.map((k) => <Fragment key={k}><StatCellTd stats={t.stats} k={k} />{cmp && <DeltaTd delta={statDelta(t.stats, was?.stats, k)} />}</Fragment>)}
                  <td className={cn(TD, t.holding ? "text-1" : "text-3")}>{t.holding}</td>
                  {cmp && <DeltaTd delta={deltaOf(t.holding, was?.holding, "int")} />}
                  <td className={cn(TD, t.ex_right_dropped ? "text-1" : "text-3")}>{t.ex_right_dropped}</td>
                  {cmp && <DeltaTd delta={deltaOf(t.ex_right_dropped, was?.ex_right_dropped, "int")} />}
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

/** `prev`：上一次的按月表（对比打开时给）；按月份对上 */
export function Monthly({ rows, title = "按月", prev }: { rows: TacticReport["monthly"]; title?: string; prev?: TacticReport["monthly"] }) {
  const cmp = prev !== undefined;
  return (
    <Panel title={title} meta="按事件日所在月份；不到 10 笔的月份只当参考" dense>
      {!rows.length ? <p className="p-3 text-caption text-3">没有计入统计的样本。</p> : (
        <table className="num w-full text-caption">
          <thead><tr className="border-b border-line text-micro text-3"><th className="px-3 py-1.5 text-left font-normal">月份</th><th className={TH}>笔数</th>{cmp && <DeltaTh />}<th className={TH}>平均收益</th>{cmp && <DeltaTh />}<th className={cn(TH, !cmp && "pr-3")}>胜率</th>{cmp && <DeltaTh className="pr-3" />}</tr></thead>
          <tbody>
            {rows.map((m) => {
              const was = cmp ? prevRow(prev, (x) => x.month === m.month) : null;
              return (
                <tr key={m.month} className="border-b border-line last:border-0">
                  <td className={cn("px-3 py-1.5 text-left", m.low_sample ? "text-3" : "text-1")}>{m.month}{m.low_sample && <span className="ml-1.5 text-micro text-warn">样本少</span>}</td>
                  <td className={cn(TD, m.low_sample ? "text-3" : "text-1")}>{m.n}</td>
                  {cmp && <DeltaTd delta={deltaOf(m.n, was?.n, "int")} />}
                  <td className={cn(TD, m.low_sample ? "text-3" : toneOf(m.avg_return))}>{pctText(m.avg_return) ?? "没有数"}</td>
                  {cmp && <DeltaTd delta={deltaOf(m.avg_return, was?.avg_return, "pp")} />}
                  <td className={cn(TD, !cmp && "pr-3", m.low_sample ? "text-3" : "text-1")}>{pctText(m.win_rate, false) ?? "没有数"}</td>
                  {cmp && <DeltaTd className="pr-3" delta={deltaOf(m.win_rate, was?.win_rate, "pp")} />}
                </tr>
              );
            })}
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
/**
 * `extra`：统计行前面再加的行（模式报告的两段资金收益）；给了 value 才能和上一次比。
 * `prev`：上一次的样本内外（对比打开时给，可能是 null = 上一次没切）；样本内比样本内、样本外比样本外。
 */
export function Split({ split: s, extra, prev }: { split: TacticReport["split"]; extra?: { label: string; cell: (side: SplitOf["in_sample"]) => ReactNode; value?: (side: SplitOf["in_sample"]) => number | null }[]; prev?: TacticReport["split"] }) {
  const cmp = prev !== undefined;
  const pin = prev?.split_date ? prev.in_sample : null, pout = prev?.split_date ? prev.out_of_sample : null;
  const extraDelta = (r: NonNullable<typeof extra>[number], now: SplitOf["in_sample"], was: SplitOf["in_sample"] | null): Delta => deltaOf(r.value ? r.value(now) : null, r.value && was ? r.value(was) : null, "pp");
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
            {cmp && <DeltaTh />}
            <th className={cn(TH, !cmp && "pr-3")}>样本外<span className="block text-3">{side(s.out_of_sample)}</span></th>
            {cmp && <DeltaTh className="pr-3" />}
          </tr></thead>
          <tbody>
            {(extra ?? []).map((r) => (
              <tr key={r.label} className="border-b border-line">
                <td className="whitespace-nowrap px-3 py-1.5 text-left text-2">{r.label}</td>
                <td className={TD}>{r.cell(s.in_sample)}</td>
                {cmp && <DeltaTd delta={extraDelta(r, s.in_sample, pin)} />}
                <td className={cn(TD, !cmp && "pr-3")}>{r.cell(s.out_of_sample)}</td>
                {cmp && <DeltaTd className="pr-3" delta={extraDelta(r, s.out_of_sample, pout)} />}
              </tr>
            ))}
            {SPLIT_ROWS.map((r) => (
              <tr key={r.k} className="border-b border-line last:border-0">
                <td className="whitespace-nowrap px-3 py-1.5 text-left text-2">{r.label}</td>
                <StatCellTd stats={s.in_sample.stats} k={r.k} />
                {cmp && <DeltaTd delta={statDelta(s.in_sample.stats, pin?.stats, r.k)} />}
                <StatCellTd stats={s.out_of_sample.stats} k={r.k} />
                {cmp && <DeltaTd className="pr-3" delta={statDelta(s.out_of_sample.stats, pout?.stats, r.k)} />}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {cmp && !prev?.split_date && <p className="border-t border-line px-3 py-2 text-caption text-2">上一次没有切出样本外，这张表没法比。</p>}
      <p className="border-t border-line px-3 py-2 text-caption leading-5 text-3">{s.note}</p>
    </Panel>
  );
}

// ------------------------------------------------------------------ 样本去向

/** 分段条的灰阶：去掉的各项深浅交替，计入的那一段用强调色 */
const SEG_TONES = ["hsl(var(--line-strong))", "hsl(var(--text-3) / .6)", "hsl(var(--text-4))", "hsl(var(--text-2) / .55)"];

type FunnelOf = Pick<TacticFunnel, "selected" | "items" | "sum" | "sum_matches" | "passed_before_rank" | "note"> & Partial<TacticFunnel>;
/** 样本去向。单条战法的报告带择时和缺数据的条件；模式报告的去向项更多（名额、额度、同题材……），这几项没有 */
export function Funnel({ funnel: f, meta, id = "tactic-funnel", prev, drill }: { drill?: SampleDrill; funnel: FunnelOf; meta?: string; id?: string; /** 上一次的样本去向（对比打开时给）；按去向对上 */ prev?: { selected: number; items: FunnelItem[] } | null }) {
  const m = funnelRows(f);
  const cmp = prev !== undefined;
  const was = (id: string) => deltaOf(f.items.find((i) => i.id === id)?.count, prevFunnelCount(prev, id), "int");
  const missingBy = f.missing_by_condition ?? [];
  const missingEx = f.missing_examples ?? [];
  const linked = (row: { id: string; count: number }) => f.sum_matches && row.count > 0 && drill?.counts?.some(c => c.key === row.id && c.count === row.count);
  const label = (row: { id: string; label: string; count: number }) => linked(row)
    ? <button type="button" className="tc-sample-link" aria-label={`查看${row.label}的 ${row.count} 条样本`} aria-pressed={drill?.filter === row.id} onClick={() => drill?.jump.current?.(row.id)}>{row.label}</button>
    : <span title={row.count && drill?.counts ? "仅统计，没有对应的完整明细" : undefined}>{row.label}</span>;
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
        <div className="tc-funnel-strip mt-3 flex w-full overflow-hidden rounded-sm bg-layer" role="group" aria-label={`选中 ${m.selected}，计入 ${m.counted}`}>
          {segs.map((r, i) => {
            const Tag = linked(r) ? "button" : "span";
            const title = `${r.label} ${r.count}（${r.shareText}）`;
            return <Tag key={r.id} title={title} aria-label={Tag === "button" ? `筛选${title}` : undefined}
              onClick={Tag === "button" ? () => drill?.jump.current?.(r.id) : undefined}
              style={{ width: `${(r.share ?? 0) * 100}%`, minWidth: 2, ...(r.counted ? {} : { background: SEG_TONES[i % SEG_TONES.length] }) }}
              className={cn("h-full border-r border-panel last:border-r-0", r.counted && "bg-accent")} />;
          })}
        </div>
      )}
      <table className="num mt-3 w-full text-caption">
        <thead><tr className="border-b border-line text-micro text-3"><th className="py-1.5 text-left font-normal">去向</th><th className={TH}>股票·日</th>{cmp && <DeltaTh />}<th className={cn(TH, "pr-0")}>占选中</th></tr></thead>
        <tbody>
          <tr className="border-b border-line"><td className="py-1.5 text-1">选中</td><td className={cn(TD, "text-1")}>{m.selected}</td>{cmp && <DeltaTd delta={deltaOf(m.selected, prev?.selected, "int")} />}<td className={cn(TD, "pr-0 text-3")}>{m.selected > 0 ? "100.0%" : "—"}</td></tr>
          {m.dropped.map((r) => (
            <tr key={r.id} className={cn("border-b border-line", r.count === 0 && "text-3")}>
              <td className={cn("py-1.5 pl-4", r.count ? "text-2" : "text-3")}><span className="mr-1.5 text-3">−</span>{label(r)}</td>
              <td className={cn(TD, r.count ? "text-1" : "text-3")}>{r.count}</td>
              {cmp && <DeltaTd delta={was(r.id)} />}
              <td className={cn(TD, "pr-0", r.count ? "text-2" : "text-3")}>{r.shareText}</td>
            </tr>
          ))}
          <tr><td className="py-1.5 font-medium text-1">{m.countedRow ? label(m.countedRow) : "计入统计"}</td><td className={cn(TD, "font-medium text-1")}>{m.counted}</td>{cmp && <DeltaTd delta={m.countedRow ? was(m.countedRow.id) : deltaOf(null, null, "int")} />}<td className={cn(TD, "pr-0 text-1")}>{m.countedRow?.shareText ?? "—"}</td></tr>
        </tbody>
      </table>
      {segs.some(linked) && <p className="mt-2 text-micro text-3">点带下划线的去向查看样本。其余仅作统计。</p>}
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

// ------------------------------------------------------------------ 分钟数据

/** 分钟线覆盖范围的固定说明（契约第 5、11 节） */
export const MINUTE_POOL_NOTE = "分钟线由通达信历史逐笔合成，只覆盖分钟池：当日或前两个交易日触及过涨停的沪深股票；北交所没有。池外的股票、或分钟线还没回补到的日子，盘中指标都是缺数据。";

/**
 * 这次回测用到分钟线时（盘中买点组、跌破分时均价、盘中风控）的覆盖说明：
 * 买入日缺分钟线的几笔（不顺延、不计入）、买点没触发的几笔、跌破分时均价有几天因为缺分钟线没判。没用到分钟线就不显示。
 */
export function MinuteNote({ funnel, minute, intraday, id }: { funnel: { items: FunnelItem[] }; minute?: TacticReport["minute"]; intraday: boolean; id?: string }) {
  const count = (k: string) => funnel.items.find((i) => i.id === k)?.count ?? 0;
  const noMinute = count("no_minute"), noTrigger = count("no_trigger");
  const used = !!minute?.used || intraday || noMinute > 0 || noTrigger > 0;
  if (!used) return null;
  return (
    <Panel title="分钟数据覆盖" meta="这次回测用到了 1 分钟线" id={id}>
      <dl className="num grid grid-cols-1 gap-x-4 gap-y-1 text-caption sm:grid-cols-3">
        <div><dt className="inline text-3">买入日缺分钟数据：</dt><dd className="inline text-1">{noMinute} 笔</dd><span className="ml-1 text-micro text-3">不顺延、不计入统计</span></div>
        <div><dt className="inline text-3">盘中买点没触发：</dt><dd className="inline text-1">{noTrigger} 笔</dd></div>
        {minute && <div><dt className="inline text-3">跌破分时均价没判的持仓·日：</dt><dd className="inline text-1">{minute.missing_hold_days}</dd><span className="ml-1 text-micro text-3">那天这只持仓没有分钟线，这个卖点不判</span></div>}
      </dl>
      <p className="mt-2 text-caption leading-5 text-3">{MINUTE_POOL_NOTE}买点在某一分钟满足，按下一分钟的开盘价成交；14:57 起不成交。</p>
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
