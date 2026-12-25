/**
 * 战法和模式页面共用的三块：本机历史数据的覆盖范围、回测设置表单、六格统计。
 * 统计只来自最近一次回测，没回测过、没跑成、样本不足各写各的，不写成 0。
 */
import { ChevronDown, RefreshCw } from "lucide-react";

import { When } from "./When";
import {
  LOW_SAMPLE_N, RANGE_MONTHS, fmtNum, fmtPct, toneOf,
  type IndicatorSide, type PanelStatus, type RunSettings, type RunSummary, type SideRun, type SideView,
} from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Field";
import { Notice } from "@/components/ui/Notice";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { monthsNote, rangeNote, settingsProblem } from "./settingsModel";
import "./tactics.css";
import "./runControls.css";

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

/** 盘中、龙虎榜、题材、股本这几组数据本机各从哪天起有（`indicators` 动作的 side） */
export const SIDE_GROUPS: { key: keyof IndicatorSide; label: string; uses: string }[] = [
  { key: "minute", label: "分钟线", uses: "盘中买点组、跌破分时均价、盘中风控" },
  { key: "lhb", label: "龙虎榜", uses: "是否上龙虎榜" },
  { key: "seat", label: "龙虎榜席位", uses: "席位类型、游资名" },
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
              <dt className="w-16 shrink-0 text-2">{r.label}</dt>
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

/**
 * 本机面板的情况：已算好（回测能用）到哪天、已下载到哪天、正在补哪一段。回测和记账旁边的「行情数据与更新」里写。
 * 有进程在写面板时（页面点的、定时任务、命令行直接跑的回补）不让再点更新，把它登记的那句进度原样写出来。
 */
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
