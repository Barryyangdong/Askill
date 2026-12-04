/**
 * 战法详情（右侧）：头部操作、六格统计、规则文字版、回测设置、本机数据覆盖范围、历史回测、今日入选。
 * 除「今日入选」自己点了才取数外，都是纯展示。
 * 规则文字直接用 Python 渲染好的；统计只来自最近一次回测，没回测过、没跑成、样本不足各写各的，不写成 0。
 */
import { useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Copy, Pencil, Play, RefreshCw, Settings2, X } from "lucide-react";

import { cn } from "@/lib/utils";
import { Floating } from "./Floating";
import { When } from "./When";
import {
  LOW_SAMPLE_N, RANGE_MONTHS, TACTIC_FOOTNOTE, fmtNum, fmtPct, localZone, rangeLabel, toneOf,
  type IndicatorSide, type MyTactic, type PanelStatus, type PresetTactic, type RuleLine, type RunSettings, type RunSummary, type SideRun, type SideView, type TacticsView,
} from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Field";
import { Notice } from "@/components/ui/Notice";
import { Panel } from "@/components/ui/Panel";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { Switch } from "@/components/ui/Switch";
import { PRESET_EXAMPLE_TAG, PRESET_EXPLORE_TAG } from "./Library";
import { TodayPicks } from "./TodayPicks";
import { monthsNote, rangeNote, settingsBrief, settingsProblem } from "./settingsModel";
import "./tactics.css";

export { TACTIC_FOOTNOTE };

export type DetailTarget = { kind: "preset"; preset: PresetTactic } | { kind: "mine"; tactic: MyTactic };

/** 「【择股】（全部满足）…」→ 段名和正文 */
export function splitRuleText(line: string): RuleLine {
  const m = /^【(.+?)】(.*)$/s.exec(line);
  return m ? { section: m[1]!, text: m[2]! } : { section: "", text: line };
}

export interface DetailCell { label: string; value: string; tone?: string; muted?: boolean }

/** 六格统计：笔数、胜率、盈亏比、平均收益、最大单笔盈利、最大单笔亏损 */
export function detailCells(run: RunSummary | null): DetailCell[] {
  const labels = ["笔数", "胜率", "盈亏比", "平均收益", "最大单笔盈利", "最大单笔亏损"];
  const all = (value: string): DetailCell[] => labels.map((label) => ({ label, value, muted: true }));
  if (!run) return all("未回测");
  if (run.status === "running") return all("回测中");
  if (run.status === "cancelled") return all("已取消");
  if (run.status !== "done" || !run.stats) return all("没跑成");
  const s = run.stats;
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
export function sideRunText(run: SideRun): { text: string; tone: "busy" | "ok" | "warn" } {
  const which = run.phase === "pre" ? "面板更新前那一趟" : "面板补到当天后那一趟";
  if (run.ok === null) return { text: `${which}正在补`, tone: "busy" };
  if (run.ok) return { text: `${which}补好了${run.notes.length ? `：${run.notes.join("；")}` : ""}`, tone: "ok" };
  return { text: `${which}没补全：${run.problems.join("；") || "原因不明"}。下一次定时任务会接着补`, tone: "warn" };
}

/** 分钟线、龙虎榜、题材成分、股本各覆盖到哪，和最近两趟回补的情况 */
export function SideCoverage({ side, runs }: { side?: IndicatorSide | null; runs?: SideView | null }) {
  const rows = SIDE_GROUPS.map((g) => ({ ...g, info: side?.[g.key] ?? null }));
  const list = [runs?.pre, runs?.post].filter((r): r is SideRun => !!r);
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
      {side?.minute?.start && <p className="text-micro leading-5">分钟线只覆盖分钟池（当日或前两个交易日触及过涨停的沪深股票）；池外的股票挂了盘中买点组，记进样本去向的「缺分钟数据」。题材成分只有现在的口径，第一份快照之前的日子是用它回看的近似。</p>}
      {list.map((r) => { const t = sideRunText(r); return <p key={r.phase} role={t.tone === "busy" ? "status" : undefined} className={t.tone === "warn" ? "text-warn" : undefined}><span className="num mr-1.5 text-2">{r.day}</span>{t.text}{r.finished_at && <When iso={r.finished_at} zone className="num ml-1.5 text-micro" />}</p>; })}
    </div>
  );
}

export function PanelCoverage({ panel, errors, onUpdate, busy, refused, side, sideRuns }: {
  panel: PanelStatus | null; errors?: string[]; onUpdate?: () => void; busy?: boolean;
  /** 刚点「补到最近交易日」被拒绝了（别的进程正在写面板）：原样显示 */
  refused?: { reason: string; remedy: string } | null;
  /** 分钟线、龙虎榜、题材成分、股本各从哪天起有；最近两趟回补 */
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
  if (panel.empty) {
    return (
      <div className="space-y-1 text-caption text-2">
        <Notice>本机还没有面板数据，回测跑不了。先回补一段历史（命令行 <span className="font-mono">python -m backtest.tactics.panel build</span>）。</Notice>
        {progress}
      </div>
    );
  }
  const ready = panel.ready !== false && !!panel.first && !!panel.last;
  const col = panel.columns ?? {};
  const update = onUpdate && <Button size="sm" variant="ghost" icon={<RefreshCw />} loading={!!up} disabled={busy || !!up} title={up ? "面板一次只能有一个任务在写，等它结束" : undefined} onClick={onUpdate}>{up ? "正在补" : "补到最近交易日"}</Button>;
  return (
    <div className="space-y-1 text-caption text-2">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {ready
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
      {ready && <p className="text-3">
        {col.lb?.start && <>连板数从 <span className="num">{col.lb.start}</span> 起可用；</>}
        {col.pool?.start ? <>涨停池快照（封单金额、涨停原因）从 <span className="num">{col.pool.start}</span> 起，共 <span className="num">{col.pool.days ?? panel.pool_days.length}</span> 天。</> : "本机还没有涨停池快照，用到封单金额、涨停原因的条件都按缺数据处理。"}
      </p>}
      {ready && <SideCoverage side={side} runs={sideRuns} />}
      {panel.gaps?.length > 0 && <Notice>中间缺了交易日：{panel.gaps.slice(0, 5).join("、")}{panel.gaps.length > 5 ? ` 等 ${panel.gaps.length} 天` : ""}，这些天起连板数重新起算。</Notice>}
      {failed.length > 0 && <Notice>有 {failed.length} 天没下载成功（{failed.slice(0, 3).map(([d]) => d).join("、")}），再补一次会从那天接着来。</Notice>}
      {panel.update_error && <Notice>上次补面板没成功：{panel.update_error}</Notice>}
    </div>
  );
}

const pctIn = (v: number) => String(Math.round(v * 1000) / 1000);

/** 回测设置的表单本体（小弹层里的内容） */
export function RunSettingsForm({ settings, panel, onChange }: { settings: RunSettings; panel: PanelStatus | null; onChange: (s: RunSettings) => void }) {
  const cov = { first: panel?.first ?? null, last: panel?.last ?? null };
  const r = settings.range;
  const custom = !("months" in r);
  const key = custom ? "custom" : String(r.months);
  const note = rangeNote(r, cov);
  const problem = settingsProblem(settings, cov);
  const num = (v: string, d: number) => (v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : d);
  return (
    <div className="space-y-2.5 p-3">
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
      <div className="grid grid-cols-3 gap-2">
        <label className="text-caption text-2">佣金（万分之）
          <Input size="sm" block className="num mt-1" inputMode="decimal" defaultValue={pctIn(settings.commission_bps)} key={`c${settings.commission_bps}`} onBlur={(e) => onChange({ ...settings, commission_bps: num(e.target.value, settings.commission_bps) })} />
        </label>
        <label className="text-caption text-2">滑点（%）
          <Input size="sm" block className="num mt-1" inputMode="decimal" defaultValue={pctIn(settings.slippage_pct)} key={`s${settings.slippage_pct}`} onBlur={(e) => onChange({ ...settings, slippage_pct: num(e.target.value, settings.slippage_pct) })} />
        </label>
        <label className="text-caption text-2">样本外（%）
          <Input size="sm" block className="num mt-1" inputMode="decimal" defaultValue={pctIn(settings.oos_ratio * 100)} key={`o${settings.oos_ratio}`} onBlur={(e) => onChange({ ...settings, oos_ratio: num(e.target.value, settings.oos_ratio * 100) / 100 })} />
        </label>
      </div>
      <p className="text-micro leading-5 text-3">佣金单边计，印花税和过户费按成交日的费率另算；滑点买入加价、卖出减价；样本外按事件日先后切出最后一段，0 = 不切。</p>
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

function RunLine({ run, current }: { run: RunSummary; current: number | null }) {
  const s = run.stats;
  const version = run.owner.kind === "tactic" ? `v${run.owner.version}` : "预设";
  return (
    <tr className="border-t border-line">
      <td className="num py-1.5 pr-3 text-2"><When iso={run.started_at} /></td>
      <td className="num py-1.5 pr-3 text-2">{version}{current !== null && run.owner.version !== current && <span className="ml-1 text-micro text-3">旧版</span>}</td>
      <td className="num py-1.5 pr-3 text-2">{run.range ? `${run.range.start} 至 ${run.range.end}` : rangeLabel(run.settings.range)}</td>
      {run.status === "done" && s ? <>
        <td className="num py-1.5 pr-3 text-right text-1">{s.n}</td>
        <td className="num py-1.5 pr-3 text-right text-1">{s.n ? fmtPct(s.win_rate, 1) : "没有样本"}</td>
        <td className={cn("num py-1.5 pr-3 text-right", s.avg_return === null ? "text-3" : toneOf(s.avg_return))}>{s.avg_return === null ? (s.n ? `不足 ${LOW_SAMPLE_N} 笔` : "—") : fmtPct(s.avg_return, 2, true)}</td>
      </> : <td colSpan={3} className="py-1.5 pr-3 text-3">{run.status === "running" ? "回测中" : run.status === "cancelled" ? "已取消，没有统计" : run.status === "refused" ? `没跑成：${run.refused?.reason ?? ""}` : `出错：${run.error ?? ""}`}</td>}
      <td className="py-1.5 text-right"><Link className="text-caption text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={`/modes/report/${encodeURIComponent(run.run_id)}`}>报告</Link></td>
    </tr>
  );
}

export interface TacticDetailProps {
  target: DetailTarget;
  view: TacticsView;
  settings: RunSettings;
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
  onToggle: (enabled: boolean) => void;
  onHistory: () => void;
  onPanelUpdate: () => void;
  /** 刚点更新面板被拒绝了：那句进度说明 */
  panelRefused?: { reason: string; remedy: string } | null;
}

export function TacticDetail(p: TacticDetailProps) {
  const { target, view, settings } = p;
  const mine = target.kind === "mine" ? target.tactic : null;
  const preset = target.kind === "preset" ? target.preset : null;
  const shown = mine ? (mine.versions.find((v) => v.version === (p.version ?? mine.version)) ?? mine.versions.at(-1)!) : null;
  const name = shown?.name ?? preset!.tactic.name;
  const rules: RuleLine[] = shown ? (shown.rules.length ? shown.rules : shown.rules_text.map(splitRuleText)) : preset!.rules_text.map(splitRuleText);
  const last = mine ? mine.last_run : preset!.last_run;
  const count = mine ? mine.run_count : preset!.run_count;
  const cov = { first: view.panel?.first ?? null, last: view.panel?.last ?? null };
  const problem = settingsProblem(settings, cov);
  const running = p.running || last?.status === "running";
  const stale = mine && last && last.owner.kind === "tactic" && last.owner.version !== mine.version;
  const old = mine && shown && shown.version !== mine.version;
  const cells = detailCells(running && last?.status !== "running" ? { ...(last ?? ({} as RunSummary)), status: "running" } as RunSummary : last);
  const reportTo = last && last.status !== "running" ? `/modes/report/${encodeURIComponent(last.run_id)}` : null;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <section className="panel min-w-0 p-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h3 className="text-title font-semibold text-1">{name}</h3>
          {mine ? (
            mine.versions.length > 1 && p.onVersion ? (
              <select aria-label="看哪个版本" className="num h-7 rounded border border-line-strong bg-selected px-1.5 text-caption text-1" value={shown!.version} onChange={(e) => p.onVersion!(Number(e.target.value))}>
                {[...mine.versions].reverse().map((v) => <option key={v.version} value={v.version}>v{v.version}{v.version === mine.version ? "（最新）" : ""}</option>)}
              </select>
            ) : <span className="num text-caption text-3">v{mine.version}</span>
          ) : <>
            <span className="text-caption text-3">预设 · {PRESET_EXAMPLE_TAG}</span>
            {preset!.explore && <span className="rounded-sm border border-warn/50 px-1 text-micro text-warn">{PRESET_EXPLORE_TAG}</span>}
          </>}
          {mine && <Switch on={mine.enabled} disabled={p.busy} onChange={p.onToggle}><span className="text-caption text-2">{mine.enabled ? "启用" : "停用"}</span></Switch>}
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <Button size="sm" variant="ghost" aria-expanded={!!p.history} onClick={p.onHistory}>历史回测（<span className="num">{count}</span> 次）</Button>
            {reportTo ? <Link to={reportTo} className="inline-flex h-7 items-center rounded px-2 text-caption font-medium text-2 hover:bg-layer hover:text-1">查看完整报告</Link>
              : <span className="inline-flex h-7 items-center px-2 text-caption text-4" title="还没有回测报告">查看完整报告</span>}
            {mine ? <Button size="sm" icon={<Pencil />} disabled={p.busy} onClick={p.onEdit}>编辑</Button>
              : <Button size="sm" icon={<Copy />} disabled={p.busy} onClick={p.onClone}>另存为我的战法</Button>}
            <Button size="sm" variant="primary" icon={<Play />} loading={running} disabled={!!problem || p.busy} title={problem ?? undefined} onClick={p.onRun}>{running ? "回测中" : "回测"}</Button>
            {running && p.onCancel && <Button size="sm" variant="ghost" icon={<X />} loading={p.cancelling} disabled={p.cancelling} title="停掉这次回测；不留半截的统计" onClick={p.onCancel}>取消</Button>}
          </div>
        </div>
        {preset && <p className="mt-1.5 text-caption text-2">{preset.description} <span className="text-3">{preset.note}</span></p>}
        {p.notice && <div className="mt-2 text-caption text-2">{p.notice}</div>}

        <dl className="metric-strip mt-3 grid-cols-2 rounded bg-layer sm:grid-cols-3 xl:grid-cols-6" aria-label="最近一次回测">
          {cells.map((c) => (
            <div key={c.label} className="metric-strip-cell">
              <dt className="truncate text-micro text-2">{c.label}</dt>
              <dd className={cn("num mt-1 font-semibold", c.muted ? "text-body leading-5 text-3" : cn("truncate text-metric", c.tone ?? "text-1"))} title={c.muted ? c.value : undefined}>{c.value}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-2 space-y-1 text-caption text-3">
          {last && last.status === "done" && <p className="num">
            <When iso={last.started_at} zone /> 回测 · {last.owner.kind === "tactic" ? `v${last.owner.version}` : "预设"} · {last.range ? `${last.range.start} 至 ${last.range.end}` : rangeLabel(last.settings.range)}
            {last.trading_days !== null && ` · ${last.trading_days} 个交易日`}{last.default_hold !== null && ` · 默认看 ${last.default_hold} 日`}
          </p>}
          {last?.status === "done" && last.stats && last.stats.n > 0 && last.stats.low_sample && <Notice>{last.stats.low_sample_reason ?? `样本不足 ${LOW_SAMPLE_N} 笔，均值类读数不显示。`}</Notice>}
          {stale && last?.status === "done" && <Notice>这是 v{last.owner.version} 的回测。规则已经改到 v{mine!.version}，要重新回测。</Notice>}
          {last?.status === "refused" && last.refused && <Notice>上次没跑成：{last.refused.reason}{last.refused.remedy && <span className="text-3">（{last.refused.remedy}）</span>}</Notice>}
          {last?.status === "failed" && <Notice tone="error">上次回测出错：{last.error ?? "原因不明"}</Notice>}
          {last?.status === "cancelled" && !running && <p>上次回测取消了，没有统计。点「回测」重新跑一次。</p>}
          {!last && !running && <p>还没回测过。点「回测」按下面的设置跑一次。</p>}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-2.5">
          <SettingsPop settings={settings} panel={view.panel} onChange={p.onSettings} />
          <span className="num text-caption text-2">{settingsBrief(settings)}</span>
          {problem ? <Notice tone="error" as="span" className="text-caption text-2">{problem}</Notice> : rangeNote(settings.range, cov) && <span className="text-caption text-warn">{rangeNote(settings.range, cov)}</span>}
        </div>
        <div className="mt-2"><PanelCoverage panel={view.panel} errors={view.errors} onUpdate={p.onPanelUpdate} busy={p.busy} refused={p.panelRefused} side={view.indicators_side} sideRuns={view.side} /></div>
      </section>

      <TodayPicks target={mine ? { tactic_id: mine.id, version: shown!.version } : { preset: preset!.id }} />

      {p.history && (
        <Panel title="历史回测" meta={<span className="num">{p.history.length} 次 · 每条战法留最近 20 次</span>}>
          {p.historyError ? <Notice tone="error">{p.historyError}</Notice> : p.history.length ? (
            <div className="overflow-x-auto"><table className="w-full min-w-[560px] text-left text-caption">
              <thead><tr className="text-micro text-3"><th className="py-1 pr-3 font-normal" title="回测是几点跑的，按这台电脑的时区">时间（<span className="num">{localZone()}</span>）</th><th className="py-1 pr-3 font-normal">版本</th><th className="py-1 pr-3 font-normal" title="交易日，北京时间">区间（交易日）</th><th className="py-1 pr-3 text-right font-normal">笔数</th><th className="py-1 pr-3 text-right font-normal">胜率</th><th className="py-1 pr-3 text-right font-normal">平均收益</th><th /></tr></thead>
              <tbody>{p.history.map((r) => <RunLine key={r.run_id} run={r} current={mine ? mine.version : null} />)}</tbody>
            </table></div>
          ) : <p className="text-caption text-3">还没有回测记录。</p>}
        </Panel>
      )}

      <Panel title="规则" meta={mine ? <span className="num">v{shown!.version} · <When iso={shown!.created_at} zone /> 保存{old ? " · 旧版本，只读" : ""}</span> : "只读，另存后可改"}>
        <dl className="divide-y divide-line">
          {rules.map((r, i) => (
            <div key={i} className="flex gap-3 py-1.5 text-body leading-6">
              {r.section && <dt className="w-28 shrink-0 text-caption leading-6 text-3">{r.section}</dt>}
              <dd className="min-w-0 flex-1 text-1">{r.text}</dd>
            </div>
          ))}
        </dl>
        {!rules.length && <p className="text-caption text-3">这条规则没通过校验，没有文字版。</p>}
      </Panel>
      <p className="px-1 text-micro leading-5 text-3">{TACTIC_FOOTNOTE}。回测是程序按规则算的：T 日收盘后选股，T+1 成交，买入当天不能卖，每笔等权，不经过模型。</p>
    </div>
  );
}
