/**
 * 战法详情（右侧）：头部操作、六格统计、规则文字版、回测设置、本机数据覆盖范围、历史回测、今日入选。
 * 查看旧版本时按需读取最近的回测摘要；今日入选仅在主动筛选时计算。
 * 规则文字直接用 Python 渲染好的；统计只来自最近一次回测，没回测过、没跑成、样本不足各写各的，不写成 0。
 */
import { lazy, Suspense, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Copy, History, Pencil, Play, RefreshCw, Settings2, X } from "lucide-react";
import { Link } from "react-router-dom";

import { cn } from "@/lib/utils";
import { Floating } from "./Floating";
import { When } from "./When";
import {
  LOW_SAMPLE_N, RANGE_MONTHS, TACTIC_FOOTNOTE, fmtNum, fmtPct, localZone, presetKind, rangeLabel, toneOf,
  type IndicatorSide, type MyTactic, type PanelStatus, type PresetTactic, tacticsApi, type RunSettings, type RunSummary, type SideRun, type SideView, type TacticsView,
} from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Field";
import { Notice } from "@/components/ui/Notice";
import { Panel } from "@/components/ui/Panel";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { Switch } from "@/components/ui/Switch";
import { PRESET_EXPLORE_TAG } from "./Library";
import { presetResult, TacticHistory } from "./TacticHistory";
import { simulationHref } from "./studio";
import { RuleFlow, splitRuleText, versionRules } from "./RuleFlow";
import { Preflight, usePreflight } from "./Preflight";
import { Progress, ReportLink, RunDesk } from "./runDesk";
import type { TodayResult, TacticAst } from "@/lib/tactics";
import { TodayPicks } from "./TodayPicks";
import { monthsNote, rangeNote, settingsBrief, settingsProblem } from "./settingsModel";
import "./tactics.css";
import "./runControls.css";

export { TACTIC_FOOTNOTE };

export type DetailTarget = { kind: "preset"; preset: PresetTactic } | { kind: "mine"; tactic: MyTactic };

export { splitRuleText };

export interface DetailCell { label: string; value: string; tone?: string; muted?: boolean }

/** 六格统计：新版回测给累计收益路径的摘要；旧记录保留原来的样本口径（笔数、胜率、盈亏比、平均收益、最大单笔盈利、最大单笔亏损） */
export function detailCells(run: RunSummary | null): DetailCell[] {
  const labels = ["笔数", "胜率", "盈亏比", "平均收益", "最大单笔盈利", "最大单笔亏损"];
  const all = (value: string): DetailCell[] => labels.map((label) => ({ label, value, muted: true }));
  if (!run) return all("未回测");
  if (run.status === "running") return all("回测中");
  if (run.status === "cancelled") return all("已取消");
  if (run.status !== "done" || !run.stats) return all("没跑成");
  const s = run.stats;
  if (s.nav_return_pct != null) {
    const dd = s.nav_drawdown_pct == null ? null : -s.nav_drawdown_pct;
    return [
      { label: "累计收益率", value: fmtPct(s.nav_return_pct, 2, true), tone: toneOf(s.nav_return_pct) },
      { label: "最大回撤", value: fmtPct(dd), tone: toneOf(dd) },
      { label: "买入笔数", value: String(s.nav_trades ?? "—") },
      { label: "已平仓", value: String(s.nav_closed ?? "—") },
      { label: "平仓胜率", value: fmtPct(s.nav_win_rate, 1) },
      { label: "单笔平均收益", value: fmtPct(s.nav_avg_return_pct, 2, true), tone: toneOf(s.nav_avg_return_pct) },
    ];
  }
  if (s.n === 0) return [{ label: "笔数", value: "0" }, ...labels.slice(1).map((label) => ({ label, value: "没有样本", muted: true }))];
  const low = `样本不足 ${LOW_SAMPLE_N} 笔`;
  const mean = (v: number | null, text: string, tone?: string): Omit<DetailCell, "label"> => v === null ? { value: s.low_sample ? low : "没算出来", muted: true } : { value: text, tone };
  return [
    { label: "笔数", value: String(s.n) },
    { label: "胜率", ...(s.win_rate === null ? { value: "没算出来", muted: true } : { value: fmtPct(s.win_rate, 1) }) },
    // 样本够 20 笔盈亏比也可能没有（没有亏损的样本就没有分母）：写原因，不写成 0
    { label: "盈亏比", ...(s.profit_loss_ratio === null && !s.low_sample && s.profit_loss_ratio_reason ? { value: s.profit_loss_ratio_reason, muted: true } : mean(s.profit_loss_ratio, fmtNum(s.profit_loss_ratio))) },
    { label: "平均收益", ...mean(s.avg_return, fmtPct(s.avg_return, 2, true), toneOf(s.avg_return)) },
    { label: "最大单笔盈利", ...(s.max_gain === null ? { value: "没算出来", muted: true } : { value: fmtPct(s.max_gain, 2, true), tone: toneOf(s.max_gain) }) },
    { label: "最大单笔亏损", ...(s.max_loss === null ? { value: "没算出来", muted: true } : { value: fmtPct(s.max_loss, 2, true), tone: toneOf(s.max_loss) }) },
  ];
}

/**
 * 本机面板的情况：已算好（回测能用）到哪天、已下载到哪天、正在补哪一段。详情页和模式页都写。
 * 有进程在写面板时（页面点的、定时任务、命令行直接跑的回补）不让再点更新，把它登记的那句进度原样写出来。
 */
/** 盘中、龙虎榜、题材、股本这几组数据本机各从哪天起有（`indicators` 动作的 side） */
export const SIDE_GROUPS: { key: keyof IndicatorSide; label: string; uses: string }[] = [
  { key: "minute", label: "分钟线", uses: "盘中买点组、跌破分时均价、盘中风控" },
  { key: "lhb", label: "龙虎榜", uses: "龙虎榜净买入、席位" },
  { key: "theme", label: "题材成分", uses: "题材层指标、题材退潮、同题材上限" },
  { key: "cap", label: "股本", uses: "换手率、流通市值、分红送转" },
];

/** 一趟旁路数据回补的一句话：在跑、补好了（补了什么、还差什么）、没补成（哪一类、为什么） */
const SIDE_RUN_NAME: Record<SideRun["phase"], string> = {
  pre: "题材成分快照那一趟", post: "面板补到当天后那一趟", night: "21:00 夜间补齐", heavy: "02:00 夜间重算",
};

export function sideRunText(run: SideRun): { text: string; tone: "busy" | "ok" | "warn" } {
  const which = SIDE_RUN_NAME[run.phase] ?? "旁路数据回补";
  if (run.ok === null) return { text: run.queued ? `${which}在排队，等复盘补数这些大活做完再开始` : `${which}正在补`, tone: "busy" };
  if (run.ok) return { text: `${which}补好了${run.notes.length ? `：${run.notes.join("；")}` : ""}`, tone: "ok" };
  return { text: `${which}没补全：${run.problems.join("；") || "原因不明"}。下一次定时任务会接着补`, tone: "warn" };
}

/** 分钟线、龙虎榜、题材成分、股本各覆盖到哪，和最近各趟回补的情况 */
export function SideCoverage({ side, runs }: { side?: IndicatorSide | null; runs?: SideView | null }) {
  const rows = SIDE_GROUPS.map((g) => ({ ...g, info: side?.[g.key] ?? null }));
  const list = [runs?.pre, runs?.post, runs?.night, runs?.heavy].filter((r): r is SideRun => !!r);
  if (!side && !list.length) return null;
  return (
    <div className="space-y-1 text-caption text-3">
      {side && (
        <dl className="grid gap-x-4 gap-y-0.5 sm:grid-cols-2" aria-label="盘中、龙虎榜、题材、股本数据的覆盖范围">
          {rows.map((r) => (
            <div key={r.key} className="flex items-baseline gap-x-1.5">
              <dt className="w-14 shrink-0 text-2">{r.label}</dt>
              <dd className="min-w-0">{r.info?.start ? <>从 <span className="num text-1">{r.info.start}</span> 起{r.info.days !== undefined && <>，<span className="num">{r.info.days}</span> 天</>}</> : <span className="text-warn">本机没有</span>}<span className="ml-1.5 text-micro">用在：{r.uses}</span></dd>
            </div>
          ))}
        </dl>
      )}
      {side?.minute?.start && <p className="text-micro leading-5">分钟线只覆盖当天或前两个交易日触及过涨停的沪深股票。其他股票使用盘中买点时，样本去向会标为「缺分钟数据」。</p>}
      {side && <p className="text-micro leading-5">题材成分取选股当天或此前最近一次记录的名单，可能有滞后。{side.theme?.exact_from ? <>本机首次记录于 <span className="num">{side.theme.exact_from}</span>，此前无法判断龙头池。</> : <>缺少记录的日期无法判断龙头池。</>}</p>}
      {list.map((r) => { const t = sideRunText(r); return <p key={r.phase} role={t.tone === "busy" ? "status" : undefined} className={t.tone === "warn" ? "text-warn" : undefined}><span className="num mr-1.5 text-2">{r.day}</span>{t.text}{r.finished_at && <When iso={r.finished_at} zone className="num ml-1.5 text-micro" />}</p>; })}
    </div>
  );
}

export function PanelCoverage({ panel, errors, onUpdate, busy, refused, side, sideRuns }: {
  panel: PanelStatus | null; errors?: string[]; onUpdate?: () => void; busy?: boolean;
  /** 刚点「补到最近交易日」被拒绝了（别的进程正在写面板）：原样显示 */
  refused?: { reason: string; remedy: string } | null;
  /** 分钟线、龙虎榜、题材成分、股本各从哪天起有；最近各趟回补 */
  side?: IndicatorSide | null; sideRuns?: SideView | null;
}) {
  if (!panel) return <Notice className="text-caption text-2">{errors?.find((e) => e.startsWith("面板状态")) ?? "面板状态没读到，原因不明"}。不知道本机数据覆盖到哪，回测可能跑不了。</Notice>;
  const failed = Object.entries(panel.failed ?? {});
  const up = panel.updating;
  const files = panel.files ?? null;
  const pending = panel.pending ?? null;
  const said = refused ?? panel.update_refused ?? null;
  const progress = up && (
    <p role="status" className="flex flex-wrap items-baseline gap-x-2 text-2">
      <span className="inline-flex items-center gap-1.5 text-1"><span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warn" aria-hidden="true" />正在补</span>
      <span>{up.text}</span>
      {up.inferred && !/推断/.test(up.text) && <span className="text-3">（没有登记进度，是按最近有新文件写入推断的）</span>}
    </p>
  );
  const ready = !panel.empty && panel.ready !== false && !!panel.first && !!panel.last;
  const col = panel.columns ?? {};
  const update = onUpdate && <Button size="sm" variant={panel.empty ? "secondary" : "ghost"} icon={<RefreshCw />} loading={!!up} disabled={busy || !!up} title={up ? "面板一次只能有一个任务在写，等它结束" : undefined} onClick={onUpdate}>
    {up ? "正在补" : panel.empty ? "下载近 3 个月行情" : "补到最近交易日"}
  </Button>;
  return (
    <div className="space-y-1 text-caption text-2">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {panel.empty
          ? <span>{!up && "本机还没有面板数据，回测跑不了。"}首次下载日线行情需联网，预计 10–20 分钟，请保持本机服务运行。</span>
          : ready
          ? <span>已算好、能回测：<span className="num text-1">{panel.first}</span> 到 <span className="num text-1">{panel.last}</span>，<span className="num">{panel.days}</span> 个交易日。更早的区间选不了。</span>
          : <span className="text-1">行情已经下载，但派生数据还一天都没算好，现在没法回测。</span>}
        {update}
      </p>
      {files?.first && files.last && (files.first !== panel.first || files.last !== panel.last) && (
        <p>已下载：<span className="num text-1">{files.first}</span> 到 <span className="num text-1">{files.last}</span>，<span className="num">{files.days}</span> 天。</p>
      )}
      {pending && <p>还没算好：<span className="num text-1">{pending.first}</span> 到 <span className="num text-1">{pending.last}</span>，<span className="num">{pending.count}</span> 天。<span className="text-3">{pending.reason}</span></p>}
      {progress}
      {said && <Notice>{said.reason}{said.remedy && <span className="text-3">（{said.remedy}）</span>}</Notice>}
      {ready && <details className="space-y-1 text-3">
        <summary className="cursor-pointer text-2 hover:text-1">查看连板、分钟线和其他指标的数据范围</summary>
        <p>
          {col.lb?.start && <>连板数从 <span className="num">{col.lb.start}</span> 起可用。</>}
          {col.pool?.start ? <>涨停池快照（封单金额、涨停原因）从 <span className="num">{col.pool.start}</span> 起，共 <span className="num">{col.pool.days ?? panel.pool_days.length}</span> 天。</> : "本机还没有涨停池快照，用到封单金额、涨停原因的条件都按缺数据处理。"}
        </p>
        <SideCoverage side={side} />
      </details>}
      {ready && <SideCoverage runs={sideRuns} />}
      {panel.gaps?.length > 0 && <Notice>中间缺了交易日：{panel.gaps.slice(0, 5).join("、")}{panel.gaps.length > 5 ? ` 等 ${panel.gaps.length} 天` : ""}，这些天起连板数重新起算。</Notice>}
      {failed.length > 0 && <Notice>有 {failed.length} 天没下载成功（{failed.slice(0, 3).map(([d]) => d).join("、")}），再补一次会从那天接着来。</Notice>}
      {panel.update_error && <Notice>上次补面板没成功：{panel.update_error}</Notice>}
    </div>
  );
}

const pctIn = (v: number) => String(Math.round(v * 1000) / 1000);

function RunScale({ label, value, max, step, onChange }: {
  label: string; value: number; max: number; step: number; onChange: (n: number) => void;
}) {
  const shown = pctIn(value);
  return <div className="tc-run-scale">
    <span>{label}</span>
    <input type="range" aria-label={"滑动调整" + label} min={0} max={max} step={step}
      aria-valuetext={label.includes("万分之") ? "万分之" + shown : shown + "%"}
      value={value} onChange={e => onChange(e.target.valueAsNumber)} />
    <Input aria-label={label} size="sm" block className="num text-right" inputMode="decimal"
      key={value} defaultValue={shown} onBlur={e => {
        const input = e.currentTarget;
        const text = input.value.trim();
        if (!text || !Number.isFinite(Number(text)) || text === shown) input.value = shown;
        else onChange(Number(text));
      }} />
  </div>;
}

/** 回测设置的表单本体（小弹层里的内容） */
export function RunSettingsForm({ settings, panel, onChange, problem: blocked }: {
  settings: RunSettings; panel: PanelStatus | null; onChange: (s: RunSettings) => void; problem?: string | null;
}) {
  const cov = { first: panel?.first ?? null, last: panel?.last ?? null };
  const r = settings.range;
  const custom = !("months" in r);
  const key = custom ? "custom" : String(r.months);
  const note = rangeNote(r, cov);
  const problem = blocked ?? settingsProblem(settings, cov);
  const tactic = !("capital" in settings);
  return (
    <div className="tc-run-form space-y-2.5 p-3">
      <div>
        <p className="mb-1 text-caption text-2">区间</p>
        <SegmentedToggle label="回测区间" value={key}
          options={[...RANGE_MONTHS.map((m) => ({ key: String(m), label: `近 ${m} 个月` })), { key: "custom", label: "自定义" }]}
          onChange={(k) => onChange({ ...settings, range: k === "custom" ? { start: cov.first ?? "", end: cov.last ?? "" } : { months: Number(k) as 3 | 6 | 12 | 24 } })} />
        {custom && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <Input size="sm" type="date" aria-label="开始日期" min={cov.first ?? undefined} max={cov.last ?? undefined} value={r.start} onChange={(e) => onChange({ ...settings, range: { start: e.target.value, end: r.end } })} />
            <span className="text-caption text-3">到</span>
            <Input size="sm" type="date" aria-label="结束日期" min={cov.first ?? undefined} max={cov.last ?? undefined} value={r.end} onChange={(e) => onChange({ ...settings, range: { start: r.start, end: e.target.value } })} />
          </div>
        )}
        {cov.first && <p className="mt-1 text-micro text-3">本机数据 <span className="num">{cov.first}</span> 到 <span className="num">{cov.last}</span></p>}
        {!custom && RANGE_MONTHS.some((m) => monthsNote(cov, m)) && !note && <p className="mt-1 text-micro text-3">更长的档本机数据不够，选了会从数据起点算。</p>}
        {note && <p className="mt-1 text-micro text-warn">{note}</p>}
      </div>
      <details className="tc-run-costs text-caption text-2">
        <summary>
          <ChevronDown size={14} aria-hidden />成本与验证
          <span className="num text-3">佣金万 {pctIn(settings.commission_bps)} · 滑点 {pctIn(settings.slippage_pct)}% · 留出 {pctIn(settings.oos_ratio * 100)}%{tactic && settings.ex_right === "drop" && " · 跨除权剔除"}</span>
        </summary>
        <RunScale label="佣金（万分之）" value={settings.commission_bps} max={30} step={0.1}
          onChange={commission_bps => onChange({ ...settings, commission_bps })} />
        <RunScale label="滑点（%）" value={settings.slippage_pct} max={2} step={0.01}
          onChange={slippage_pct => onChange({ ...settings, slippage_pct })} />
        <RunScale label="样本外（%）" value={settings.oos_ratio * 100} max={50} step={1}
          onChange={pct => onChange({ ...settings, oos_ratio: pct / 100 })} />
        {tactic && <div className="mt-2 flex flex-wrap items-center gap-2">
          除权处理 <SegmentedToggle label="除权处理" value={settings.ex_right ?? "adjust"} options={[{key:"adjust",label:"复权"},{key:"drop",label:"剔除"}]}
            onChange={v=>onChange({...settings,ex_right:v as "adjust"|"drop"})}/>
        </div>}
        <p className="mt-2 text-micro leading-5 text-3">佣金按单边计，税费另算。滑点让买价提高、卖价降低。样本外留出最后一段单独验证，0% 表示不分段。</p>
      </details>
      {problem && <Notice tone="error" role="alert" className="text-caption text-2">{problem}</Notice>}
    </div>
  );
}

function SettingsPop({ settings, panel, onChange }: { settings: RunSettings; panel: PanelStatus | null; onChange: (s: RunSettings) => void }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  return (
    <span className="tc-pop-anchor" ref={anchor}>
      <Button size="sm" variant="ghost" icon={<Settings2 />} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>回测设置</Button>
      <Floating open={open} anchor={anchor} onClose={() => setOpen(false)} label="回测设置" width="24rem"><RunSettingsForm settings={settings} panel={panel} onChange={onChange} /></Floating>
    </span>
  );
}

const InlineReport = lazy(() => import("./ReportPage").then(m => ({ default:m.InlineReport })));

function RunLine({ run, current }: { run: RunSummary; current: number | null }) {
  const s = run.stats;
  const version = run.owner.kind === "tactic" ? `v${run.owner.version}` : "预设";
  const hasPath = s?.nav_return_pct != null;
  return (
    <tr className="border-t border-line">
      <td className="num py-1.5 pr-3 text-2"><When iso={run.started_at} /><span className="ts-tip block">{run.forward?"前向验证":run.provenance?.execution==="strict"?"严格执行":run.provenance?.execution==="explore"?"历史探索":"旧版口径"}</span></td>
      <td className="num py-1.5 pr-3 text-2">{version}{current !== null && run.owner.version !== current && <span className="ml-1 text-micro text-3">旧版</span>}</td>
      <td className="num py-1.5 pr-3 text-2">{run.range ? `${run.range.start} 至 ${run.range.end}` : rangeLabel(run.settings.range)}</td>
      {run.status === "done" && s ? <>
        <td className={cn("num py-1.5 pr-3 text-right", toneOf(s.nav_return_pct))} title={s.nav_reason ?? undefined}>{fmtPct(s.nav_return_pct, 2, true)}</td>
        {hasPath ? <>
          <td className="num py-1.5 pr-3 text-right text-1">{s.nav_trades}</td>
          <td className="num py-1.5 pr-3 text-right text-1">{fmtPct(s.nav_win_rate, 1)}</td>
          <td className={cn("num py-1.5 pr-3 text-right", toneOf(s.nav_avg_return_pct))}>{fmtPct(s.nav_avg_return_pct, 2, true)}</td>
        </> : <>
        <td className="num py-1.5 pr-3 text-right text-1">样本 {s.n}</td>
        <td className="num py-1.5 pr-3 text-right text-1">{s.n ? fmtPct(s.win_rate, 1) : "没有样本"}</td>
        <td className={cn("num py-1.5 pr-3 text-right", s.avg_return === null ? "text-3" : toneOf(s.avg_return))}>{s.avg_return === null ? (s.n ? `不足 ${LOW_SAMPLE_N} 笔` : "—") : fmtPct(s.avg_return, 2, true)}</td>
        </>}
      </> : <td colSpan={4} className="py-1.5 pr-3 text-3">{run.status === "running" ? "回测中" : run.status === "cancelled" ? "已取消，没有统计" : run.status === "refused" ? `没跑成：${run.refused?.reason ?? ""}` : `出错：${run.error ?? ""}`}</td>}
      <td className="py-1.5 text-right"><ReportLink className="td-history-link" id={run.run_id} version={run.owner.version}>报告</ReportLink></td>
    </tr>
  );
}

export interface TacticDetailProps {
  target: DetailTarget;
  view: TacticsView;
  settings: RunSettings;
  /** 从已有模式进入时由父页面提供返回动作。 */
  modeAction?: ReactNode;
  /** 这条战法正在回测 */
  running?: boolean;
  busy?: boolean;
  /** 保存后那句「规则变了，要重新回测」之类的提示 */
  notice?: ReactNode;
  /** 历史回测列表：null = 没展开 */
  history?: RunSummary[] | null;
  historyError?: string;
  /** 看的是哪个版本（我的战法）；不传 = 最新 */
  version?: number;
  onVersion?: (v: number) => void;
  onSettings: (s: RunSettings) => void;
  onRun: () => void;
  /** 取消正在跑的这次回测 */
  onCancel?: () => void;
  cancelling?: boolean;
  onEdit: () => void;
  onClone: () => void;
  onVariant?: (ast:TacticAst)=>void;
  onToggle: (enabled: boolean) => void;
  onHistory: () => void;
  onPanelUpdate: () => void;
  /** 刚点更新面板被拒绝了：那句进度说明 */
  panelRefused?: { reason: string; remedy: string } | null;
}

// last_run 是战法级别的，跨版本时只能从保留的历史中定位同一版本。
function useVersionRun(mine: MyTactic | null, version: number | undefined, history: RunSummary[] | null | undefined) {
  const id = mine?.id, latest = mine?.last_run;
  const direct = latest?.owner.kind === "tactic" && latest.owner.id === id && latest.owner.version === version;
  const key = mine?.run_count && !direct ? `${id}:${mine.run_count}:${latest?.run_id}:${latest?.status}` : "";
  const [data, setData] = useState<{ key: string; runs: RunSummary[]; error?: string }>();
  useEffect(() => {
    if (!key || !id || history) return;
    const controller = new AbortController();
    tacticsApi.runs({ tactic_id: id }, controller.signal).then(({ runs }) => {
      if (!controller.signal.aborted) setData({ key, runs });
    }).catch(() => {
      if (!controller.signal.aborted) setData({ key, runs: [], error: "未能核对当前版本的回测，请刷新重试。" });
    });
    return () => controller.abort();
  }, [key, id, history]);
  const cached = data?.key === key ? data : null;
  const runs = history ?? cached?.runs;
  return {
    run: direct ? latest : runs?.find(r => r.owner.kind === "tactic" && r.owner.id === id && r.owner.version === version),
    status: key ? (!history && cached?.error) || (runs ? `最近 20 次记录中没有 v${version} 的回测。` : `正在核对 v${version} 的回测…`) : "未回测",
  };
}

export function TacticDetail(p: TacticDetailProps) {
  const { target, view, settings } = p;
  const mine = target.kind === "mine" ? target.tactic : null;
  const preset = target.kind === "preset" ? target.preset : null;
  const shown = mine ? (mine.versions.find((v) => v.version === (p.version ?? mine.version)) ?? mine.versions.at(-1)!) : null;
  const name = shown?.name ?? preset!.tactic.name;
  const rules = shown ? versionRules(shown) : preset!.rules_text.map(splitRuleText);
  const key = mine ? `mine:${mine.id}:${shown!.version}` : `preset:${preset!.id}`;
  const versionRun = useVersionRun(mine, shown?.version, p.historyError ? null : p.history);
  const last = mine ? versionRun.run : preset!.last_run;
  const count = mine ? mine.run_count : preset!.run_count;
  const cov = { first: view.panel?.first ?? null, last: view.panel?.last ?? null };
  const problem = settingsProblem(settings, cov);
  const ast = shown?.tactic ?? preset!.tactic;
  const fixed = preset && presetResult(preset);
  const owner = mine ? { tactic_id: mine.id, version: shown!.version } : { preset: preset!.id };
  const ready = !view.panel?.empty && !!cov.first && !!cov.last && view.panel?.ready !== false;
  const publish = JSON.stringify([cov.first, cov.last, view.panel?.built_at]);
  const preflight = usePreflight(owner, settings, publish, !!problem || !ready);
  const [screen, setScreen] = useState<TodayResult>();
  const launch = useRef<((path?:string,code?:string)=>void) | null>(null);
  const running = p.running || last?.status === "running";
  const old = mine && shown && shown.version !== mine.version;
  const otherRun = mine && view.running.find(r => r.owner.kind === "tactic" && r.owner.id === mine.id && r.owner.version !== shown!.version);
  const cells = !running && last?.status === "done" && last.stats && (last.stats.n > 0 || last.stats.nav_return_pct != null) ? detailCells(last) : [];
  const desk = useContext(RunDesk);
  const head = useRef<HTMLElement>(null);
  const focus = desk?.focus;
  const showReport = (!!focus && !desk?.collapsed) || !!desk?.opening;
  const working = desk?.live;
  const latest = working?.run_id ?? last?.run_id;
  const selected = showReport ? focus?.id : undefined;
  const watching = !!working && working.run_id === focus?.id;
  const history = !!p.history;
  const previous = !!selected && !!latest && selected!==latest;
  useEffect(() => {
    if (!selected && !desk?.opening && !history) return;
    const el = head.current?.parentElement;
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    const frame = document.getElementById("workspace-main")?.getBoundingClientRect().top ?? 0;
    if (top < frame - 1 || top > window.innerHeight * .45) el.scrollIntoView({block:"start"});
  }, [selected, desk?.opening, history]);
  return (
    <div className="tc-detail flex min-w-0 flex-col gap-2">
      <section ref={head} className="td-head panel min-w-0 p-4" data-results={showReport || undefined}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h3 className="min-w-0 break-words text-title font-semibold text-1">{name}</h3>
          {mine ? (
            mine.versions.length > 1 && p.onVersion ? (
              <select aria-label="看哪个版本" className="num h-7 rounded border border-line-strong bg-selected px-1.5 text-caption text-1" value={shown!.version} onChange={(e) => p.onVersion!(Number(e.target.value))}>
                {[...mine.versions].reverse().map((v) => <option key={v.version} value={v.version}>v{v.version}{v.version === mine.version ? "（最新）" : ""}</option>)}
              </select>
            ) : <span className="num text-caption text-3">v{mine.version}</span>
          ) : <>
            <span className={cn("text-caption", preset!.experimental ? "text-accent" : "text-3")}>预设 · {presetKind(preset!)}，非推荐</span>
            {preset!.explore && <span className="rounded-sm border border-warn/50 px-1 text-micro text-warn">{PRESET_EXPLORE_TAG}</span>}
          </>}
          {mine && !old && <Switch on={mine.enabled} disabled={p.busy} onChange={p.onToggle}><span className="text-caption text-2">{mine.enabled ? "启用" : "停用"}</span></Switch>}
          <div className="ml-auto flex flex-wrap items-center gap-1.5" role="group" aria-label="战法操作">
            {showReport && <SettingsPop settings={settings} panel={view.panel} onChange={p.onSettings} />}
            {old ? <Button size="sm" icon={<Copy />} disabled={p.busy} onClick={p.onEdit}>另存此版</Button>
              : mine ? <Button size="sm" icon={<Pencil />} disabled={p.busy} onClick={p.onEdit}>编辑</Button>
              : <Button size="sm" icon={<Copy />} disabled={p.busy} onClick={p.onClone}>另存为我的战法</Button>}
            <Button size="sm" variant="primary" icon={<Play />} loading={running} disabled={running || !!otherRun || !!problem || p.busy || !preflight.data?.ready} title={problem ?? undefined} onClick={p.onRun}>{running ? "回测中" : "验证战法"}</Button>
            {running && p.onCancel && <Button size="sm" variant="ghost" icon={<X />} loading={p.cancelling} disabled={p.cancelling} title="停掉这次回测；不留半截的统计" onClick={p.onCancel}>取消</Button>}
          </div>
        </div>
        {!showReport && !history && preset && <p className="tch-description">{preset.description} {!fixed && <span className="text-3">{preset.note}</span>}</p>}
        {!showReport && !history && preset && fixed && <TacticHistory result={fixed} experimental={preset.experimental} note={preset.note}
          first={cov.first} end={cov.last} settings={settings} onSettings={p.onSettings}/>}
        {!showReport && !history && <div className="tch-action">
          {mine && !mine.enabled ? <span>这条战法已停用，启用后才能用于模式。</span> : <>
            <span>战法决定选股和买卖。想按自己的仓位回测？</span>
            {p.modeAction ?? <Link to={simulationHref(owner, settings)}>用这条战法建模式 →</Link>}
          </>}
        </div>}
        {p.notice && <div className="mt-2 text-caption text-2">{p.notice}</div>}

        <div className="td-tabs" role="group" aria-label="战法工作区">
          <button type="button" aria-pressed={!showReport && !history} onClick={() => desk?.rules()}>规则与筛选</button>
          <button type="button" disabled={!latest && !selected && !desk?.opening}
            className="td-results" aria-pressed={showReport && !history}
            onClick={() => { const id=selected ?? latest; if (id) desk?.open(id); }}>
            {running && !previous && <i aria-hidden="true" />}回测结果
            {running && !previous ? <small>计算中</small> : previous ? <small>历史</small> : null}
          </button>
          {(count > 0 || latest || history) && <button type="button" aria-pressed={history} aria-expanded={history} onClick={p.onHistory}>
            <History aria-hidden="true"/>历史回测 <span className="num">{count}</span>
          </button>}
          {showReport && !previous && <span className="td-next num" title="修改回测设置只影响下一次运行">下次回测 · {settingsBrief(settings)}</span>}
          {previous && <button data-new="" className="td-latest" type="button" onClick={()=>desk?.open(latest!)}>{running?"查看进度":"最新结果"} →</button>}
          {!showReport && last?.status==="done" && !running &&
            <ReportLink id={last.run_id} className="td-latest">收益曲线与逐笔交易 →</ReportLink>}
        </div>
        {!showReport && <>
        {fixed && cells.length > 0 && <h4 className="mt-3 text-body font-medium text-1">我的最近一次回测</h4>}
        {cells.length > 0 && <dl className="metric-strip mt-3 grid-cols-2 rounded bg-layer sm:grid-cols-3 xl:grid-cols-6" aria-label="最近一次回测">
          {cells.map((c) => (
            <div key={c.label} className="metric-strip-cell">
              <dt className="truncate text-micro text-2">{c.label}</dt>
              <dd className={cn("num mt-1 font-semibold", c.muted ? "text-body leading-5 text-3" : cn("truncate text-metric", c.tone ?? "text-1"))} title={c.muted ? c.value : undefined}>{c.value}</dd>
            </div>
          ))}
        </dl>}
        <div className="mt-2 space-y-1 text-caption text-3" role="status">
          {otherRun && <p>v{otherRun.owner.version} 正在回测。完成后可运行当前版本。</p>}
          {!running && last?.status === "done" && last.stats && (last.stats.nav_return_pct != null ? (
            (last.stats.nav_closed ?? 0) < LOW_SAMPLE_N && <p className="text-warn">{last.stats.nav_closed ? `已平仓不足 ${LOW_SAMPLE_N} 笔` : "暂无平仓交易"}</p>
          ) : <p>{last.stats.nav_reason ? `累计收益率不可用 · ${last.stats.nav_reason}` : "旧报告仅含单笔样本统计，重新回测可查看累计收益率。"}</p>)}
          {!running && last?.status === "done" && last.stats?.nav_return_pct == null && last.stats?.n === 0 && <p>笔数 0 · 没有样本</p>}
          {!running && last?.status === "done" && !last.stats && <Notice>回测已完成，统计缺失。</Notice>}
          {!running && last?.status === "refused" && !last.refused && <Notice>回测未执行，缺少原因。</Notice>}
          {last && last.status === "done" && <p className="num">
            <When iso={last.started_at} zone /> 回测 · {last.owner.kind === "tactic" ? `v${last.owner.version}` : "预设"} · {last.range ? `${last.range.start} 至 ${last.range.end}` : rangeLabel(last.settings.range)}
            {last.trading_days !== null && ` · ${last.trading_days} 个交易日`}{last.default_hold !== null && ` · 默认看 ${last.default_hold} 日`} · {last.forward?"前向验证":last.provenance?.execution==="strict"?"严格执行":last.provenance?.execution==="explore"?"历史探索":"旧版口径"}
          </p>}
          {last?.status === "done" && last.stats && last.stats.nav_return_pct == null && last.stats.n > 0 && last.stats.low_sample && <Notice>{last.stats.low_sample_reason ?? `样本不足 ${LOW_SAMPLE_N} 笔，均值类读数不显示。`}</Notice>}
          {last?.status === "refused" && last.refused && <Notice>上次没跑成：{last.refused.reason}{last.refused.remedy && <span className="text-3">（{last.refused.remedy}）</span>}</Notice>}
          {last?.status === "failed" && <Notice tone="error">上次回测出错：{last.error ?? "原因不明"}</Notice>}
          {last?.status === "cancelled" && !running && <p>上次回测已取消，没有统计。</p>}
          {!last && !running && !fixed && <p>{mine ? versionRun.status : "未回测"}</p>}
        </div>
        </>}
        <div className="td-settings mt-3 border-t border-line" hidden={showReport}>
          <SettingsPop settings={settings} panel={view.panel} onChange={p.onSettings} />
          <span className="td-settings-note num text-caption text-2">{settingsBrief(settings)}</span>
          {problem ? (cov.first && cov.last && <Notice tone="error" as="span" className="text-caption text-2">{problem}</Notice>) : rangeNote(settings.range, cov) && <span className="text-caption text-warn">{rangeNote(settings.range, cov)}</span>}
        </div>
        {showReport && problem && <Notice tone="error">{problem}</Notice>}
        <div hidden={showReport && !!preflight.data?.ready && !problem}><Preflight published={view.panel?.last} state={preflight} ast={ast} settings={settings} onSettings={p.onSettings} /></div>
        {!showReport && <div className="mt-2"><PanelCoverage panel={view.panel} errors={view.errors} onUpdate={p.onPanelUpdate} busy={p.busy} refused={p.panelRefused} side={view.indicators_side} sideRuns={view.side} /></div>}
      </section>

      {p.history && (
        <Panel title="历史回测" meta={<span className="num">{p.history.length} 次 · 每条战法留最近 20 次</span>}>
          {p.historyError ? <Notice tone="error">{p.historyError} <button type="button" className="ts-link" onClick={p.onHistory}>重试</button></Notice> : p.history.length ? (
            <div className="overflow-x-auto"><table className="w-full min-w-[560px] text-left text-caption">
              <thead><tr className="text-micro text-3"><th className="py-1 pr-3 font-normal" title="回测是几点跑的，按这台电脑的时区">时间（<span className="num">{localZone()}</span>）</th><th className="py-1 pr-3 font-normal">版本</th><th className="py-1 pr-3 font-normal" title="交易日，北京时间">区间（交易日）</th><th className="py-1 pr-3 text-right font-normal">累计收益率</th><th className="py-1 pr-3 text-right font-normal">笔数</th><th className="py-1 pr-3 text-right font-normal">胜率</th><th className="py-1 pr-3 text-right font-normal">单笔均值</th><th /></tr></thead>
              <tbody>{p.history.map((r) => <RunLine key={r.run_id} run={r} current={mine ? mine.version : null} />)}</tbody>
            </table></div>
          ) : <p className="text-caption text-3">还没有回测记录。</p>}
        </Panel>
      )}

      {(focus || showReport) && <div className="td-report" hidden={history || !showReport}>
        {desk?.opening || watching ? <Progress job={desk?.opening ? undefined : working} retrying={desk?.retrying}/> :
          focus && <Suspense fallback={<p className="text-caption text-3" role="status">正在读取结果…</p>}>
            <InlineReport key={focus.id} target={focus} />
          </Suspense>}
      </div>}
      <div className="td-rules" hidden={showReport || history}>
      <RuleFlow key={key} onStudy={ready ? (path,code)=>launch.current?.(path,code) : undefined} reportId={last?.status==="done" ? last.run_id : null} screen={screen} history={last?.status === "done" ? last.stats : null} view={view} current={{ key, title: shown ? `${name} v${shown.version}` : `${name} · 预设`, rules }} ast={shown?.tactic ?? preset!.tactic}
        executionRules={settings.execution === "explore" ? undefined : (shown ?? preset)?.strict_rules_text?.map(splitRuleText)}
        meta={shown ? <span className="num">v{shown.version} · <When iso={shown.created_at} zone /> 保存{old ? " · 旧版本，只读" : ""}</span> : "只读，另存后可改"} />
      <TodayPicks key={"picks:" + key} launchRef={launch} target={owner} ast={ast} panel={view.panel} indicators={view.indicators}
        settings={settings} onResult={setScreen} onVariant={p.onVariant} allowHistory={!!preflight.data?.ready} />
      </div>
      <p className="px-1 text-micro leading-5 text-3">{TACTIC_FOOTNOTE}。回测由程序按规则计算，不经过模型。</p>
    </div>
  );
}
