import { INTRADAY_ID, INTRADAY_NAME, type IntradayState } from "@/lib/intradayMode";
import { isImeComposing } from "../../../core/lib/hotkeys";
import { ruleUrl } from "./ModeMap";
/**
 * 模式列表、模式头（名字、记账开关、编辑、删除）、回测概览。取数和动作在 ModesTab。
 * 示例如需使用随包存档会单独标注，不用其他账户或版本的曲线。
 */
import { ContrastPicker, ContrastResult } from "./ModeContrast";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { reportOrigin } from "./reportModel";
import { BookOpen, ChevronDown, CircleCheck, Copy, FileText, History, Layers3, LockKeyhole, Pencil, Play, Plus, RefreshCw, Settings2, Trash2, User, X } from "lucide-react";

import { cn } from "@/lib/utils";
import { Floating } from "./Floating";
import { When } from "./When";
import {
  fmtMoney, fmtNum, fmtPct, localZone, rangeLabel, toneOf,
  type ModeBookSummary, type ModeRunRecord, type ModeRunSettings, type ModeRunSummary, type ModeView, type PanelStatus,
} from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { InfoButton } from "@/components/ui/InfoButton";
import { OverflowMenu } from "@/components/ui/OverflowMenu";
import { Toolbar, ToolbarGroup } from "@/components/ui/Toolbar";
import { Input } from "@/components/ui/Field";
import { Notice } from "@/components/ui/Notice";
import { Panel } from "@/components/ui/Panel";
import { Switch } from "@/components/ui/Switch";
import { RunSettingsForm } from "./Detail";
import { ModePerformance, exampleArchive } from "./ModeDesk";
import { percentage } from "./allocation";
import { MODE_FOOTNOTE, bookStartProblem, defaultBookStart, modeBrief, modeCells, refStateText, refVersionText } from "./modeModel";
import { rangeNote, settingsBrief, settingsProblem } from "./settingsModel";
import { modeVerdict } from "./runVerdict";
import { clock, useElapsed } from "./runClock";
import { VerdictBlock } from "./VerdictBlock";
import "./tactics.css";
import "./modeShelf.css";

/** 模式回测设置不能跑的原因（区间、费率和战法回测同一套，另加初始资金） */
export function modeSettingsProblem(s: ModeRunSettings, cov: { first: string | null; last: string | null }): string | null {
  return settingsProblem(s, cov) ?? (!(s.capital >= 10000 && s.capital <= 1e9) ? "初始资金在 1 万到 10 亿之间" : null);
}

function Pop({ button, label, width = "24rem", align, children }: { button: (p: { open: boolean; toggle: () => void }) => ReactNode; label: string; width?: string; align?: "right"; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  return (
    <span className="tc-pop-anchor" ref={anchor}>
      {button({ open, toggle: () => setOpen(!open) })}
      <Floating open={open} anchor={anchor} onClose={() => setOpen(false)} label={label} width={width} align={align}>{children(() => setOpen(false))}</Floating>
    </span>
  );
}

// ------------------------------------------------------------------ 模式列表

const isStyleExample = (mode: ModeView) => mode.example?.key === "wujiang_halfway";
export type ModeFilter = "all" | "system" | "mine";

interface ModeSwitcherProps {
  modes: readonly ModeView[];
  selected: string | null;
  filter?: ModeFilter;
  onFilter?: (filter: ModeFilter) => void;
  onSelect: (id: string) => void;
  onNew?: () => void;
  draft?: "new" | "edit";
  max?: number;
  busy?: boolean;
  hide?: boolean;
  intraday?: IntradayState | null;
  record?: ModeRunRecord | null;
}

/** 只画已在本页的数据，切换列表不逐个请求完整报告。 */
function ShelfCurve({ points }: { points: readonly { equity: number }[] }) {
  const id = useId();
  if (points.length < 2 || points.some(p => !Number.isFinite(p.equity))) return null;
  const values = points.map(p => p.equity);
  const lo = Math.min(...values), hi = Math.max(...values);
  const path = values.map((v, i) => {
    const x = 1 + 98 * i / (values.length - 1);
    const y = hi === lo ? 16 : 29 - (v - lo) * 26 / (hi - lo);
    return (i ? "L" : "M") + x.toFixed(2) + "," + y.toFixed(2);
  }).join("");
  return <svg viewBox="0 0 100 32" preserveAspectRatio="none" className="mw-ms-curve" aria-label="回测资金曲线" role="img">
    <defs><linearGradient id={id} x2="0" y2="1"><stop stopColor="currentColor" stopOpacity=".2"/><stop offset="1" stopColor="currentColor" stopOpacity="0"/></linearGradient></defs>
    <path d={path + "L99,32H1Z"} fill={"url(#" + id + ")"}/>
    <path d={path} fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>
  </svg>;
}

function ModeCardSummary({ mode, record, hide }: Pick<ModeSwitcherProps, "record" | "hide"> & { mode: ModeView }) {
  const run = mode.last_run;
  const brief = modeBrief(mode);
  const archive = exampleArchive(mode);
  const done = run?.status === "done" ? run.capital : null;
  const cap = done ?? archive;
  const current = run && run.mode_version === mode.version;
  const curve = done && current && record && record.mode_id === mode.id &&
    record.run_id === run.run_id && record.mode_version === mode.version ? record.report?.curve : archive?.curve;
  const active = mode.refs.filter(r => r.enabled && r.state !== "disabled" && r.state !== "deleted" && r.state !== "missing_version").length;
  const slots = mode.versions.at(-1)?.spec.max_holdings;
  const label = isStyleExample(mode) ? "风格实验" : !mode.example && mode.book?.enabled ? "记账中" : null;
  return <>
    <span className="mw-ms-name"><strong>{mode.name}</strong>{label && <span className="mw-ms-tag"
      title={mode.book?.enabled ? "程序每天收盘后按规则记一笔模拟账" : undefined}>{label}</span>}</span>
    <span>{mode.refs.length} 条战法{active !== mode.refs.length && " · 可用 " + active}{slots != null && " · 最多持有 " + slots + " 只"}</span>
    <span className="mw-ms-result num">
      <span>
        {run && !current && !archive && <span className="text-warn">旧版 v{run.mode_version} </span>}
        {cap ? <>
          <span>回测 <b className={mode.example ? undefined : toneOf(cap.total_return_pct)}>{fmtPct(cap.total_return_pct, 2, true)}</b></span>
          <span>回撤 {cap.max_drawdown_pct == null ? "—" : fmtPct(-Math.abs(cap.max_drawdown_pct))}</span>
          {archive && <span>存档</span>}
        </> : brief.text || <>胜率 {brief.winRate ?? "—"} · 盈亏比 {brief.ratio ?? "—"}</>}
        {cap && (mode.running || run?.status === "running") && <span>回测中</span>}
        {!mode.example && !mode.book?.enabled && <span>{mode.book ? "已暂停记账" : "未记账"}</span>}
      </span>
      {!hide && curve && <ShelfCurve points={curve}/>}
    </span>
  </>;
}

function IntradaySummary({ intraday, hide }: Pick<ModeSwitcherProps, "intraday" | "hide">) {
  const config = intraday?.settings;
  const last = intraday?.last_run;
  const report = last && last.version === intraday?.version ? last.result : null;
  return <>
    <span className="mw-ms-name"><strong>{INTRADAY_NAME}</strong><span className="mw-ms-tag">盘中</span></span>
    <span>{config ? config.scales.filter(Boolean).length + " 组战法 · 最多持有 " + config.slots + " 只" : "默认三只 · 动态竞争"}</span>
    <span className="mw-ms-result num">
      {intraday?.running ? "模拟中" : report ? <>
        <span>
          <span>{report.curve.length}日回测 <b className={toneOf(report.summary.ret)}>{fmtPct(report.summary.ret,2,true)}</b></span>
          <span>回撤 {fmtPct(-Math.abs(report.summary.dd))}{report.summary.missing > 0 && " · 有缺口"}</span>
        </span>
        {!hide && <ShelfCurve points={report.curve}/>}
      </> : "试仓晋级 · 加减仓"}
    </span>
  </>;
}

export function ModeSwitcher({ modes, selected, onSelect, onNew, onFilter, filter = "all", max, intraday, hide, record, draft, busy }: ModeSwitcherProps) {
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const activeCard = useRef<HTMLButtonElement>(null);
  const filterBar = useRef<HTMLDivElement>(null);
  const listId = useId();
  const personal = modes.filter(m => !m.example);
  // 分时账户单独管理配置和模拟，不占用个人模式名额。
  const system: (ModeView | "minute")[] = modes.filter(m => m.example);
  if (intraday !== undefined) system.splice(1, 0, "minute");
  const full = max !== undefined && personal.length >= max;
  const filters = [
    ["all", "全部", system.length + personal.length], ["system", "系统", system.length], ["mine", "我的", personal.length],
  ] as const;
  const visible = filter === "mine" ? personal : filter === "system" ? system : [...system, ...personal];
  // 仅滚动左栏，避免快速定位、恢复选中项或新建时把右侧工作区滚出视野。
  useLayoutEffect(() => {
    const card = activeCard.current;
    const shelf = card?.closest<HTMLElement>(".mw-mode-list");
    if (!card || !shelf) return;
    const reveal = () => {
      if (shelf.scrollHeight <= shelf.clientHeight) return;
      const item = card.getBoundingClientRect(), frame = shelf.getBoundingClientRect();
      const top = frame.top + (filterBar.current?.offsetHeight ?? 0) + 4;
      if (item.top < top) shelf.scrollTop += item.top - top;
      else if (item.bottom > frame.bottom) shelf.scrollTop += item.bottom - frame.bottom + 4;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(shelf);
    observer.observe(card);
    return () => observer.disconnect();
  }, [selected, filter, draft, visible.length, expanded]);
  const choose = (id: string) => {
    if (expanded) trigger.current?.focus();
    setExpanded(false);
    onSelect(id);
  };
  const card = (m: ModeView | "minute") => {
    const id = m === "minute" ? INTRADAY_ID : m.id;
    const on = selected === id && draft !== "new";
    return <button key={id} ref={on ? activeCard : undefined} type="button" aria-pressed={on} title={m === "minute" ? "乌江望月 · 分时模拟" : m.name}
      className="mw-ms-choice" disabled={!!draft} onClick={() => choose(id)}>
      {m === "minute" ? <IntradaySummary intraday={intraday} hide={hide}/> : <ModeCardSummary mode={m} record={record} hide={hide}/>}
      {on && <CircleCheck className="mw-ms-check" aria-hidden size={16}/>}
    </button>;
  };
  return <div className="mw-ms-list" onKeyDown={e => {
    if (expanded && e.key === "Escape" && !isImeComposing(e)) { setExpanded(false); trigger.current?.focus(); }
  }}>
    <button className="mw-ms-trigger" ref={trigger} type="button" aria-expanded={expanded && !draft} aria-controls={listId}
      onClick={() => setExpanded(!expanded)} disabled={!!draft}>
      <Layers3 size={16} aria-hidden/>{draft ? "正在编辑模式" : expanded ? "收起模式列表" : "切换模式"} · {visible.length}
      <ChevronDown size={16} aria-hidden/>
    </button>
    <div id={listId} className="mw-ms-body" role="group" aria-label="切换模式" data-expanded={expanded && !draft}>
      {onFilter && <div className="mw-ms-filter" ref={filterBar} role="group" aria-label="按模式来源筛选">
        {filters.map(([value, label, count]) => <button key={value} type="button" aria-pressed={value === filter}
          onClick={() => onFilter(value)} disabled={!!draft}>{label}<small>{count}</small></button>)}
      </div>}
      {visible.length > 6 && <select className="mw-ms-jump" aria-label="快速切换模式" disabled={!!draft}
        value={draft === "new" ? "" : selected ?? ""} onChange={e => choose(e.currentTarget.value)}>
        <option disabled value="">选择模式</option>
        {visible.map(m => m === "minute"
          ? <option key={INTRADAY_ID} value={INTRADAY_ID}>分时模拟 · 乌江望月</option>
          : <option key={m.id} value={m.id}>{isStyleExample(m) ? "风格实验" : m.example ? "示例" : "我的"} · {m.name}</option>)}
      </select>}
      {filter !== "mine" && system.length > 0 && <section aria-label="系统模式">
        <h3><LockKeyhole size={15} aria-hidden/>系统模式<small>示例只读</small></h3>
        {system.map(card)}
      </section>}
      {filter === "system" && system.length === 0 && <p className="mt-3 text-caption text-2">暂无系统模式</p>}
      {filter !== "system" && <section aria-label="我的模式">
        <h3><User size={15} aria-hidden/>我的模式<small>可编辑</small></h3>
        {onNew && <button type="button" className="mw-ms-add" ref={draft === "new" ? activeCard : undefined} onClick={() => { setExpanded(false); onNew(); }}
          data-creating={draft === "new"} disabled={!!draft || busy || full} title={full ? `最多 ${max} 个个人模式` : undefined}>
          {draft === "new" ? <Pencil size={18} aria-hidden/> : <Plus size={18} aria-hidden/>}
          {draft === "new" ? "正在新建模式" : full ? "个人模式已满" : "新建模式"}
        </button>}
        {personal.map(card)}
      </section>}
    </div>
  </div>;
}

// ------------------------------------------------------------------ 概览

/** 开始每日模拟要确认的四项。模式头的弹层和「每日模拟」页签的空状态共用；close 只在弹层里有 */
export function BookEnable({ panel, busy, settings, previous, onEnable, close, hide }: {
  panel: PanelStatus | null; busy?: boolean; hide?: boolean; settings?: ModeRunSettings; previous: ModeBookSummary | null;
  onEnable: (start: string, capital: number, commission: number, slippage: number) => void; close?: () => void;
}) {
  const [start, setStart] = useState(() => previous?.start ?? (settings && "start" in settings.range ? settings.range.start : defaultBookStart(panel)));
  const [capital, setCapital] = useState(() => String(previous?.capital ?? settings?.capital ?? 200000));
  const [commission, setCommission] = useState(() => String(previous?.commission_bps ?? settings?.commission_bps ?? 2.5));
  const [slippage, setSlippage] = useState(() => String(previous?.slippage_pct ?? settings?.slippage_pct ?? 0.1));
  const cap = Number(capital);
  const problem = bookStartProblem(start, cap, panel)
    ?? (!commission.trim() || !(Number(commission) >= 0 && Number(commission) <= 30) ? "佣金需在万分之 0 至 30 之间"
      : !slippage.trim() || !(Number(slippage) >= 0 && Number(slippage) <= 2) ? "滑点需在 0% 至 2% 之间" : null);
  return (
    <div className="space-y-2.5 p-3">
      <p className="text-caption leading-5 text-2">开启后，每天收盘程序按这套规则记一笔模拟账，并列出下一交易日的候选和每只持仓的卖出条件。从所选日期和本金独立记账，不会真实下单。</p>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-caption text-2">开始记账日
          <Input size="sm" block type="date" className="num mt-1" min={panel?.first ?? undefined} max={panel?.last ?? undefined} value={start} onChange={(e) => setStart(e.target.value)} />
        </label>
        <label className="text-caption text-2">初始资金（元）
          <Input size="sm" block className="num mt-1" type={hide ? "password":"text"} inputMode="numeric" value={capital} onChange={(e) => setCapital(e.target.value)} />
        </label>
        <label className="text-caption text-2">佣金（万分之）
          <Input size="sm" block className="num mt-1" inputMode="decimal" value={commission} onChange={(e) => setCommission(e.target.value)} />
        </label>
        <label className="text-caption text-2">滑点（%）
          <Input size="sm" block className="num mt-1" inputMode="decimal" value={slippage} onChange={(e) => setSlippage(e.target.value)} />
        </label>
      </div>
      {panel?.first && <p className="text-micro text-3">本机数据 <span className="num">{panel.first}</span> 到 <span className="num">{panel.last}</span> · 严格执行 · 复权。</p>}
      {problem && <Notice tone="error" role="alert" className="text-caption text-2">{problem}</Notice>}
      <div className="flex items-center gap-2">
        <Button size="sm" variant="primary" disabled={!!problem || busy} onClick={() => { onEnable(start, cap, Number(commission), Number(slippage)); close?.(); }}>开始记账</Button>
        {close && <Button size="sm" variant="ghost" onClick={close}>取消</Button>}
      </div>
    </div>
  );
}

function RunLine({ run, current, to }: { run: ModeRunSummary; current: number; to: string }) {
  const s = run.stats, c = run.capital;
  return (
    <tr className="border-t border-line">
      <td className="num py-1.5 pr-3 text-2"><When iso={run.started_at} /></td>
      <td className="num py-1.5 pr-3 text-2">v{run.mode_version}{run.mode_version !== current && <span className="ml-1 text-micro text-3">旧版</span>}</td>
      <td className="num py-1.5 pr-3 text-2">{run.range ? `${run.range.start} 至 ${run.range.end}` : rangeLabel(run.settings.range)}</td>
      {run.status === "done" && s ? <>
        <td className="num py-1.5 pr-3 text-right text-1">{s.n}</td>
        <td className="num py-1.5 pr-3 text-right text-1">{s.n ? fmtPct(s.win_rate, 1) : "没有成交"}</td>
        <td className={cn("num py-1.5 pr-3 text-right", toneOf(c?.total_return_pct))}>{fmtPct(c?.total_return_pct, 2, true)}</td>
        <td className="num py-1.5 pr-3 text-right text-2">{c?.max_drawdown_pct === null || c?.max_drawdown_pct === undefined ? "—" : fmtPct(c.max_drawdown_pct)}</td>
      </> : <td colSpan={4} className="py-1.5 pr-3 text-3">{run.status === "running" ? "回测中" : run.status === "cancelled" ? "已取消，没有统计" : run.status === "refused" ? `没跑成：${run.refused?.reason ?? ""}` : `出错：${run.error ?? ""}`}</td>}
      <td className="py-1.5 text-right"><Link className="text-caption text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={to}>报告</Link></td>
    </tr>
  );
}

export interface ModeHeadProps {
  settings?: ModeRunSettings;
  mode: ModeView;
  panel: PanelStatus | null;
  busy?: boolean;
  notice?: ReactNode;
  onEdit: () => void;
  onCopy?: () => void;
  full?: boolean;
  hide?: boolean;
  /** 页面里已经摆着开始记账的表单：头上的按钮退成次要，一屏只留一个实底按钮 */
  bookInline?: boolean;
  /** 这一页自己有实底按钮（「模式回测」里的「回测」）：头上的「开始每日模拟」同样退成次要 */
  bookQuiet?: boolean;
  /** 账本概况的一行（不在「每日模拟」页签时显示） */
  strip?: ReactNode;
  /** 删除 = 移进回收区 */
  onDelete: () => void;
  /** 回收区留几天 */
  trashDays?: number;
  onBook: (req: { enabled: false } | { enabled: true; start: string; capital: number; commission_bps: number; slippage_pct: number }) => void;
  /** 一进来就打开「更多」菜单（测试用） */
  menuOpen?: boolean;
}

/** 模式各个页签共用同一个标题和账户操作区。 */
export function ModeHead(p: ModeHeadProps) {
  const { mode } = p;
  const broken = mode.refs.some((r) => r.state === "deleted" || r.state === "missing_version");
  const book: ModeBookSummary | null = mode.book;
  const spec = mode.versions.at(-1)?.spec;
  const [asking, setAsking] = useState(false);
  return (
    <section className="mw-ms-head" aria-label="模式">
      <div className="mw-ms-headline">
        <div className="mw-ms-heading"><h2>{mode.name}</h2><span className="mw-ms-tag num">v{mode.version}</span></div>
        <div className="mw-ms-actions">
          {!mode.example && (book?.enabled
            ? <Switch on disabled={p.busy} title="停用后不再往下记，已经记的账本留着" onChange={() => p.onBook({ enabled: false })}><span className="text-caption text-2">记账中</span></Switch>
            : <Pop label="开始每日模拟" width="22rem" button={({ open, toggle }) => <Button size="sm" variant={p.bookInline || p.bookQuiet ? "secondary" : "primary"} icon={<BookOpen />} aria-haspopup="dialog" aria-expanded={open} disabled={p.busy || broken} title={broken ? "模式里有战法已经删了，先改好" : undefined} onClick={toggle}>{book ? "恢复每日模拟" : "开始每日模拟"}</Button>}>
                {(close) => <BookEnable hide={p.hide} panel={p.panel} settings={p.settings} previous={book} busy={p.busy} close={close} onEnable={(start, capital, commission_bps, slippage_pct) => p.onBook({ enabled: true, start, capital, commission_bps, slippage_pct })} />}
              </Pop>)}
          <Toolbar label="模式操作" className="tc-toolbar">
            {p.onCopy && <Button size="sm" variant={mode.example ? "primary":"secondary"} icon={<Copy />} onClick={p.onCopy} disabled={p.busy || p.full} title={p.full ? "个人模式名额已满" : undefined}>{mode.example ? "复制到我的模式" : "复制"}</Button>}
            {!mode.example && <><IconButton label="编辑模式" icon={<Pencil />} noTooltip disabled={p.busy} onClick={p.onEdit}>编辑模式</IconButton>
            <OverflowMenu defaultOpen={p.menuOpen} items={[
              { key: "delete", label: "删除模式", icon: <Trash2 />, hint: `移进回收区，${p.trashDays ?? 30} 天内可恢复`, disabled: p.busy, onSelect: () => setAsking(true) },
            ]} /></>}
          </Toolbar>
        </div>
      </div>
      {asking && <p className="mt-2 flex flex-wrap items-center gap-1.5 text-caption text-1" role="alert">把这个模式移进回收区？{p.trashDays ?? 30} 天内可恢复，回测记录和账本跟着走，到期一起清理{book?.enabled ? "；记账先停，恢复后接着记" : ""}。
        <Button size="sm" variant="danger" icon={<Trash2 />} disabled={p.busy} onClick={() => { setAsking(false); p.onDelete(); }}>删除</Button>
        <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>不删</Button></p>}
      {mode.example ? <p className="mw-ms-description">
        {isStyleExample(mode) ? "风格模拟，非本人实盘。" : "系统示例，复制后可调整。"}
        {mode.example.description}
        {isStyleExample(mode) && mode.refs.some(r => r.kind === "preset" && r.id === "wujiang_roll") &&
          "核心滚动按隔日交易模拟，不含日内做 T。"}
      </p> : spec && <p className="mw-ms-description">
        {spec.tiers.length ? "按条件切换总仓位，默认上限" : "总仓上限"} {percentage(spec.default_tier)}，最多持有 {spec.max_holdings} 只，{spec.take_order === "round_robin" ? "各战法轮流分配名额" : "按战法顺序分配名额"}。
      </p>}
      {!mode.example && !book && !p.bookInline && mode.last_run?.status==="done" && mode.last_run.mode_version===mode.version &&
        <p role="status" className="mt-1 text-caption text-2">回测已完成 · 尚未启用记账。开始每日模拟后，可跟踪持仓和次日计划。</p>}
      {p.strip}
      {p.notice && <div className="mt-2 text-caption text-2">{p.notice}</div>}
      {mode.problems.length > 0 && <div className="mt-2 space-y-1 text-caption text-2">{mode.problems.map((x) => <Notice key={x}>{x}</Notice>)}</div>}
    </section>
  );
}

export interface ModeOverviewProps {
  mode: ModeView;
  panel: PanelStatus | null;
  settings: ModeRunSettings;
  /** 最近一次回测的完整记录（不带样本明细）：资金曲线和各战法拆分用；还没取到是 null */
  record: ModeRunRecord | null;
  recordError?: string;
  busy?: boolean;
  history?: ModeRunSummary[] | null;
  historyError?: string;
  onSettings: (s: ModeRunSettings) => void;
  onRun: () => void;
  /** 取消正在跑的这次回测 */
  onCancel?: () => void;
  cancelling?: boolean;
  onHistory: () => void;
  hide?: boolean;
  /** 回测已经点了、本机服务还没回编号（可能在排队）：从几点开始等的 */
  submitting?: number;
  /** 这次没开始成的原因，写在按钮下面 */
  runIssue?: string;
  /** 去「每日模拟」页签 */
  onDaily?: () => void;
}

/** 点了回测到出结果之间：提交、排队、在跑各写明，带着秒数，不让人对着一个变灰的按钮猜 */
function RunProgress({ submitting, startedAt }: { submitting?: number; startedAt?: string }) {
  const waited = useElapsed(submitting) ?? 0;
  const ran = useElapsed(submitting === undefined && startedAt ? Date.parse(startedAt) : undefined) ?? 0;
  if (submitting !== undefined) {
    return <p role="status" className="md-run-status">{waited < 2 ? "正在提交回测…"
      : <>前面有回测在跑，正在排队，轮到就开始，不用再点。<span className="num">已等 {waited} 秒</span>（最长约半分钟）</>}</p>;
  }
  return <p role="status" className="md-run-status">正在回测，按交易日逐日模拟买卖和仓位，跑完这里自动换成结果。<span className="num">已用 {clock(ran)}</span></p>;
}

/** 回测概览：回测操作（历史回测、报告、设置、回测 / 取消）、九格、资金曲线、各战法拆分 */
export function ModeOverview(p: ModeOverviewProps) {
  const { mode, settings } = p;
  const last = mode.last_run;
  const running = mode.running || last?.status === "running";
  const cov = { first: p.panel?.first ?? null, last: p.panel?.last ?? null };
  const problem = modeSettingsProblem(settings, cov);
  const broken = mode.refs.some((r) => r.state === "deleted" || r.state === "missing_version");
  const cells = !running && last?.status === "done" && last.stats ? modeCells(last, false) : [];
  const { search } = useLocation();
  const origin = reportOrigin(search, mode.id);
  const reportHref = (id: string) => "/modes/mode-report/" + encodeURIComponent(id) + "?" + origin;
  const reportTo = last && last.status !== "running" ? reportHref(last.run_id) : null;
  const saved = exampleArchive(mode);
  const stale = last?.status === "done" && last.mode_version !== mode.version;
  const waiting = p.submitting !== undefined;
  const verdict = !running && !waiting && last?.status === "done" && !stale
    ? modeVerdict(last, p.record?.run_id === last.run_id ? p.record.report : null, p.hide, mode.refs) : null;

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <section className="panel min-w-0 md-overview" aria-label="回测概览">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h3 className="text-body font-semibold text-1">{saved ? "历史示例 · 离线存档" : last ? "最近一次回测" : "模拟回测"}{stale && <span className="num ml-2 text-caption text-warn">历史版本 v{last.mode_version}</span>}</h3>
          <Toolbar label="回测操作" className="tc-toolbar">
            <ToolbarGroup>
              {(mode.run_count > 0 || p.history) && <IconButton label="历史回测" icon={<History />} active={!!p.history} noTooltip aria-expanded={!!p.history} onClick={p.onHistory}>历史回测（<span className="num">{mode.run_count}</span> 次）</IconButton>}
              {reportTo && <IconButton label="查看报告" icon={<FileText />} noTooltip to={reportTo}>查看报告</IconButton>}
              {!mode.example && <Pop label="回测设置" button={({ open, toggle }) => <IconButton label="回测设置" icon={<Settings2 />} active={open} noTooltip aria-haspopup="dialog" aria-expanded={open} onClick={toggle}>回测设置</IconButton>} align="right">
                {() => <>
                  <RunSettingsForm settings={settings} panel={p.panel} onChange={(s) => p.onSettings({ ...settings,...s, capital: settings.capital })} />
                  <label className="block px-3 pb-3 text-caption text-2">初始资金（元）
                    <Input size="sm" block className="num mt-1" type={p.hide ? "password" : "text"} inputMode="numeric" defaultValue={String(settings.capital)} key={settings.capital}
                      onBlur={(e) => { const v = Number(e.target.value); p.onSettings({ ...settings, capital: e.target.value.trim() !== "" && Number.isFinite(v) ? v : settings.capital }); }} />
                  </label>
                </>}
              </Pop>}
            </ToolbarGroup>
            {!mode.example && <ToolbarGroup>
              <IconButton primary label={running ? "回测中" : waiting ? "提交中" : "回测"} icon={running || waiting ? <RefreshCw /> : <Play />} busy={running || waiting} hint={broken ? "模式里有战法已经删了，先改好" : problem ?? undefined} noTooltip={!broken && !problem}
                disabled={running || waiting || !!problem || p.busy || broken} onClick={p.onRun}>{running ? "回测中" : waiting ? "提交中" : "回测"}</IconButton>
              {running && p.onCancel && <Button size="sm" variant="ghost" icon={<X />} loading={p.cancelling} disabled={p.cancelling} title="停掉这次回测；不留半截的统计" onClick={p.onCancel}>取消</Button>}
            </ToolbarGroup>}
          </Toolbar>
        </div>

        {!mode.example && (waiting || running) && <RunProgress submitting={p.submitting} startedAt={last?.status === "running" ? last.started_at : undefined} />}
        {p.runIssue && !waiting && !running && <Notice tone="error" role="alert" className="mt-2 text-caption text-2">回测没开始：{p.runIssue}</Notice>}
        {verdict && <VerdictBlock verdict={verdict}>
          {reportTo && <Link to={reportTo}>完整报告</Link>}
          {p.onDaily && (mode.book ? <button type="button" onClick={p.onDaily}>看每日模拟</button>
            : !mode.example && <button type="button" onClick={p.onDaily}>开始每日模拟</button>)}
        </VerdictBlock>}
        {!mode.example && <ContrastPicker value={settings.contrast} change={contrast=>p.onSettings({...settings,contrast})}/>}
        {!p.hide && !running && p.record?.run_id===last?.run_id && p.record?.report?.contrast && <ContrastResult report={p.record.report} compact/>}
        {(cells.length > 0 || saved) && <ModePerformance mode={mode} cells={cells} record={p.record} error={p.recordError} hide={p.hide}/>}
        <div className="mt-2 space-y-1 text-caption text-3" role="status">
          {!running && last?.status === "done" && !cells.length && <Notice>回测已完成，统计缺失。</Notice>}
          {!running && last?.status === "refused" && !last.refused && <Notice>回测未执行，缺少原因。</Notice>}
          {last?.status === "done" && <p className="num">
            <When iso={last.started_at} zone /> 回测 · v{last.mode_version} · {last.range ? `${last.range.start} 至 ${last.range.end}` : rangeLabel(last.settings.range)}
            {last.trading_days !== null && ` · ${last.trading_days} 个交易日`}
          </p>}
          {last?.status === "done" && last.stats && last.stats.n > 0 && last.stats.low_sample && <Notice>{last.stats.low_sample_reason ?? "样本不足 20 笔，均值类读数不显示。"}</Notice>}
          {stale && <Notice>这是 v{last!.mode_version} 的回测。模式已经改到 v{mode.version}，要重新回测。</Notice>}
          {last?.status === "done" && last.notes.map((n) => <Notice key={n}>{n}</Notice>)}
          {last?.status === "refused" && last.refused && <Notice>上次没跑成：{last.refused.reason}{last.refused.remedy && <span className="text-3">（{last.refused.remedy}）</span>}</Notice>}
          {last?.status === "failed" && <Notice tone="error">上次回测出错：{last.error ?? "原因不明"}</Notice>}
          {last?.status === "cancelled" && !running && <p>上次回测已取消，没有统计。</p>}
          {saved && <p>{saved.start} 至 {saved.end} · 随版本提供的历史统计，未计入本机账本。条件照这段行情挑过，收益偏高。</p>}
          {mode.example && running && <p>正在按本机行情重新计算…</p>}
          {!last && !running && !waiting && !saved && <p className="text-2">还没回测过。点「回测」，程序把这套规则放回历史行情里逐日走一遍：买什么、仓位多少、什么时候卖都按规则来，通常几秒到一两分钟出结果。</p>}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-2.5">
          <span className="num text-caption text-2">{mode.example ? "系统示例 · " : "回测设置 · "}{settingsBrief(settings)} · 初始资金 {p.hide ? "••••" : fmtMoney(settings.capital)} 元 · 严格执行</span>
          {problem ? <Notice tone="error" as="span" className="text-caption text-2">{problem}</Notice> : rangeNote(settings.range, cov) && <span className="text-caption text-warn">{rangeNote(settings.range, cov)}</span>}
        </div>
      </section>

      {p.history && (
        <Panel title="历史回测" meta={<span className="num">{p.history.length} 次 · 每个模式留最近 20 次</span>}>
          {p.historyError ? <Notice tone="error">{p.historyError}</Notice> : p.history.length ? (
            <div className="overflow-x-auto"><table className="tc-table w-full min-w-[640px] text-left text-caption">
              <thead><tr><th className="py-1 pr-3 font-normal" title="回测是几点跑的，按这台电脑的时区">时间（<span className="num">{localZone()}</span>）</th><th className="py-1 pr-3 font-normal">版本</th><th className="py-1 pr-3 font-normal" title="交易日，北京时间">区间（交易日）</th><th className="py-1 pr-3 text-right font-normal">笔数</th><th className="py-1 pr-3 text-right font-normal">胜率</th><th className="py-1 pr-3 text-right font-normal">累计收益</th><th className="py-1 pr-3 text-right font-normal">最大回撤</th><th /></tr></thead>
              <tbody>{p.history.map((r) => <RunLine key={r.run_id} run={r} current={mode.version} to={reportHref(r.run_id)} />)}</tbody>
            </table></div>
          ) : <p className="text-caption text-3">还没有回测记录。</p>}
        </Panel>
      )}

      {!mode.example && (running || last?.status !== "done") && <StrategyTable mode={mode} record={null} />}
      <p className="px-1 text-micro leading-5 text-3">{MODE_FOOTNOTE}。</p>
    </div>
  );
}

/** 已启用战法：战法、笔数、胜率、盈亏比、版本。笔数和胜率是这条战法在这个模式的最近一次回测里实际成交的那些 */
export function StrategyTable({ mode, record }: { mode: ModeView; record: ModeRunRecord | null }) {
  const rows = record?.report?.strategies ?? null;
  const sameVersion = record?.mode_version === mode.version;
  const enabled = mode.refs.filter((r) => r.enabled);
  return (
    <Panel title="已启用战法" info={<InfoButton label="这张表的口径">笔数、胜率、盈亏比是这条战法在这个模式最近一次回测里实际成交的那些，受名额和仓位影响，和单条战法回测的数不一样。</InfoButton>} meta={<span className="num">{enabled.length} 条{mode.refs.length > enabled.length ? ` · 另有 ${mode.refs.length - enabled.length} 条没启用` : ""}</span>} dense>
      <div className="overflow-x-auto">
        <table className={cn("tc-table w-full text-caption", rows && "min-w-[360px]")}>
          <thead><tr className="border-b border-line">
            <th className="px-3 py-1.5 text-left font-normal">战法</th>{rows && <><th className="px-2 py-1.5 text-right font-normal">笔数</th><th className="px-2 py-1.5 text-right font-normal">胜率</th><th className="px-2 py-1.5 text-right font-normal">盈亏比</th></>}<th className="px-3 py-1.5 text-right font-normal">版本</th>
          </tr></thead>
          <tbody>
            {mode.refs.map((r) => {
              const st = refStateText(r);
              const expectedId = r.kind === "preset" ? `preset:${r.id}` : r.id;
              const row = sameVersion ? rows?.find((x) => x.index === r.index && x.id === expectedId && x.version === r.version) : undefined;
              const to = ruleUrl(mode, r);
              return (
                <tr key={r.index} className={cn("border-b border-line last:border-0", !r.enabled && "text-3")}>
                  <td className="px-3 py-1.5">
                    {r.state === "deleted" ? <span className="text-2">{r.name}</span> : <Link className={cn("underline decoration-line-strong underline-offset-2 hover:decoration-current", r.enabled ? "text-1" : "text-3")} to={to} state={{deck:"inspect"}} preventScrollReset>{r.name}</Link>}
                    {st.text && <span className={cn("ml-1.5 text-micro", st.warn ? "text-warn" : "text-3")}>{st.text}</span>}
                  </td>
                  {rows && (row ? <>
                    <td className="num px-2 py-1.5 text-right text-1">{row.n}</td>
                    <td className="num px-2 py-1.5 text-right text-1">{row.n === 0 ? "没有成交" : row.win_rate === null ? "没算出来" : fmtPct(row.win_rate, 1)}</td>
                    <td className="num px-2 py-1.5 text-right text-1">{row.profit_loss_ratio === null ? <span className="text-3">{row.n === 0 ? "—" : row.stats.low_sample ? "样本不足" : row.stats.profit_loss_ratio_reason ?? "没算出来"}</span> : fmtNum(row.profit_loss_ratio)}</td>
                  </> : <td colSpan={3} className="px-2 py-1.5 text-right text-3">{!r.enabled ? "没启用" : rows && !sameVersion ? "模式改过，要重新回测" : "缺少此战法的统计"}</td>)}
                  <td className="num px-3 py-1.5 text-right text-2">{refVersionText(r)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!mode.refs.length && <p className="p-3 text-caption text-3">这个模式里还没有战法。</p>}
    </Panel>
  );
}
