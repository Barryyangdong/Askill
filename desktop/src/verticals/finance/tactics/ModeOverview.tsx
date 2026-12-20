import { ruleUrl } from "./ModeMap";
/**
 * 我的模式的几块：模式切换条、模式头（名字、记账开关、编辑、删除）、回测概览（九格、资金曲线、已启用战法、历史回测）。纯展示，取数和动作在 ModesTab。
 * 统计只来自最近一次回测；没回测过、在跑、没跑成各写各的，不写成 0。
 */
import { ContrastPicker, ContrastResult } from "./ModeContrast";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { reportOrigin } from "./reportModel";
import { BookOpen, ChevronDown, Copy, Layers3, Pencil, Play, Plus, Settings2, Trash2, X } from "lucide-react";

import { cn } from "@/lib/utils";
import { INTRADAY_ID, INTRADAY_NAME, type IntradayState } from "@/lib/intradayMode";
import { Floating } from "./Floating";
import { When } from "./When";
import {
  fmtMoney, fmtNum, fmtPct, localZone, rangeLabel, toneOf,
  type ModeBookSummary, type ModeRunRecord, type ModeRunSettings, type ModeRunSummary, type ModeView, type PanelStatus,
} from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Field";
import { Notice } from "@/components/ui/Notice";
import { Panel } from "@/components/ui/Panel";
import { Switch } from "@/components/ui/Switch";
import { RunSettingsForm } from "./Detail";
import { ModePerformance, exampleArchive } from "./ModeDesk";
import { MODE_FOOTNOTE, bookStartProblem, defaultBookStart, modeBrief, modeCells, refStateText, refVersionText } from "./modeModel";
import { rangeNote, settingsBrief, settingsProblem } from "./settingsModel";
import "./tactics.css";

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

// ------------------------------------------------------------------ 切换条

const isStyleExample = (mode: ModeView) => mode.example?.key === "wujiang_halfway";

export function ModeSwitcher({ children, modes, selected, onSelect, onNew, max, intraday }: { children?: ReactNode; modes: readonly ModeView[]; selected: string | null; onSelect: (id: string) => void; onNew?: () => void; max?: number; intraday?: IntradayState | null }) {
  // 分时账户由独立引擎管理，不占个人模式名额。首屏紧邻默认模式，保留原示例。
  const cards: (ModeView | "minute")[] = [...modes];
  if (intraday !== undefined) cards.splice(1, 0, "minute");
  const full = max !== undefined && modes.filter(m => !m.example).length >= max;
  const current = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = current.current, strip = button?.parentElement;
    if (!button || !strip) return;
    const reveal = () => {
      const item = button.getBoundingClientRect(), frame = strip.getBoundingClientRect();
      if (item.left < frame.left) strip.scrollLeft += item.left - frame.left;
      else if (item.right > frame.right) strip.scrollLeft += item.right - frame.right;
    };
    // 连线起点相对横向滚动区计算。手动滑走当前卡时收起，避免指向别的模式。
    const connect = () => {
      const item = button.getBoundingClientRect(), frame = strip.getBoundingClientRect();
      const x = item.left + item.width / 2 - frame.left;
      const group = strip.parentElement;
      if (group) {
        group.style.setProperty("--joint-x", x+"px");
        group.toggleAttribute("data-linked", x>=0 && x<=frame.width);
      }
    };
    const update = () => { reveal(); connect(); };
    update();
    strip.addEventListener("scroll",connect);
    const observer = new ResizeObserver(update);
    observer.observe(strip);
    observer.observe(button);
    return () => {
      observer.disconnect();
      strip.removeEventListener("scroll",connect);
      strip.parentElement?.removeAttribute("data-linked");
    };
  }, [selected, cards.length]);
  return <>
    <header className="td-title md-switch-head">
      <Layers3 size={18}/><h2>模式</h2><span>组合与资金</span>
      {cards.length > 1 && <label className="md-all">
        <span aria-hidden="true">全部 {cards.length}</span><ChevronDown size={14} aria-hidden="true"/>
        <select aria-label="全部模式" value={selected ?? ""} onChange={e => onSelect(e.currentTarget.value)}>
          {selected === null && <option value="" disabled>选择模式</option>}
          {cards.map(m => m === "minute"
            ? <option key={INTRADAY_ID} value={INTRADAY_ID}>分时模拟 · 乌江望月</option>
            : <option key={m.id} value={m.id}>{isStyleExample(m) ? "风格实验" : m.example ? "示例" : "我的"} · {m.name}</option>)}
        </select>
      </label>}
      {children ?? (onNew && <Button variant="secondary" icon={<Plus />} disabled={full} title={full ? `最多 ${max} 个个人模式` : undefined} onClick={onNew}>新建模式</Button>)}
    </header>
    {cards.length > 0 && <div className="md-switch" data-many={cards.length >= 3}>
      <div role="group" aria-label="切换模式">
      {cards.map((m) => {
        if (m === "minute") {
          const on = selected === INTRADAY_ID;
          const config = intraday?.settings, last = intraday?.last_run;
          const summary = last && last.version === intraday?.version ? last.result.summary : null;
          return <button key={INTRADAY_ID} type="button" ref={on ? current : undefined} aria-pressed={on}
            className="md-mode" title="乌江望月 · 分时模拟" onClick={() => onSelect(INTRADAY_ID)}>
            <span className="flex w-full min-w-0 items-center gap-1">
              <span className={cn("text-body font-medium", on ? "text-1" : "text-2")}>{INTRADAY_NAME}</span>
              <span className="md-label">盘中</span>
            </span>
            <span className="text-caption text-2">{config ? config.scales.filter(Boolean).length + " 组战法 · 最多持有 " + config.slots + " 只" : "默认三只 · 动态竞争"}</span>
            <span className="md-mode-stats num mt-0.5 text-caption text-2">
              {intraday?.running ? "模拟中" : summary && last
                ? <><span>{last.result.curve.length}日回测 <b className={toneOf(summary.ret)}>{fmtPct(summary.ret,2,true)}</b></span><span>回撤 {fmtPct(-Math.abs(summary.dd))}{summary.missing > 0 && " · 有缺口"}</span></>
                : "试仓晋级 · 加减仓"}
            </span>
          </button>;
        }
        const b = modeBrief(m);
        const on = m.id === selected;
        const booking = !!m.book?.enabled;
        const archived = exampleArchive(m);
        const done = m.last_run?.status === "done" ? m.last_run.capital : null;
        const cap = done ?? archived;
        return (
          <button key={m.id} type="button" ref={on ? current : undefined} aria-pressed={on} onClick={() => onSelect(m.id)}
            className="md-mode" title={m.name}>
            <span className="flex w-full min-w-0 items-center gap-1.5">
              <span className={cn("truncate text-body font-medium", on ? "text-1" : "text-2")}>{m.name}</span>
              {m.example ? <span className="md-label">{isStyleExample(m) ? "风格实验" : "系统示例"}</span> : booking && <span className="shrink-0 rounded-sm border border-line-strong px-1 text-micro text-2" title="程序每天收盘后按规则记一笔模拟账">记账中</span>}
            </span>
            <span className="text-caption text-2">{m.refs.filter(r=>r.enabled).length} 条战法 · 最多持有 {m.versions.at(-1)?.spec.max_holdings} 只</span>
            <span className="md-mode-stats num mt-0.5 text-caption text-2">
              {m.last_run && m.last_run.mode_version !== m.version && <span className="mr-1 text-warn">v{m.last_run.mode_version}</span>}
              {cap ? <><span>回测 <b className={toneOf(cap.total_return_pct)}>{fmtPct(cap.total_return_pct,2,true)}</b></span><span>回撤 {cap.max_drawdown_pct == null ? "—" : fmtPct(-Math.abs(cap.max_drawdown_pct))}{archived && " · 存档"}</span></> : b.text || <>胜率 <span className="text-2">{b.winRate ?? "—"}</span> · 盈亏比 <span className="text-2">{b.ratio ?? "—"}</span></>}
              {!booking && !m.example && <span className="ml-1.5">未记账</span>}
            </span>
          </button>
        );
      })}
      </div>
    </div>}
  </>;
}

// ------------------------------------------------------------------ 概览

function BookEnable({ panel, busy, settings, previous, onEnable, close, hide }: {
  panel: PanelStatus | null; busy?: boolean; hide?: boolean; settings?: ModeRunSettings; previous: ModeBookSummary | null;
  onEnable: (start: string, capital: number, commission: number, slippage: number) => void; close: () => void;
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
      <p className="text-caption leading-5 text-2">从所选日期和本金独立记账，每天收盘更新持仓和计划。不会真实下单。</p>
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
      {panel?.first && <p className="text-micro text-3">本机数据 <span className="num">{panel.first}</span> 到 <span className="num">{panel.last}</span> · 严格撮合 · 复权。</p>}
      {problem && <Notice tone="error" role="alert" className="text-caption text-2">{problem}</Notice>}
      <div className="flex items-center gap-2">
        <Button size="sm" variant="primary" disabled={!!problem || busy} onClick={() => { onEnable(start, cap, Number(commission), Number(slippage)); close(); }}>开始记账</Button>
        <Button size="sm" variant="ghost" onClick={close}>取消</Button>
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
  /** 删除 = 移进回收区 */
  onDelete: () => void;
  /** 回收区留几天 */
  trashDays?: number;
  onBook: (req: { enabled: false } | { enabled: true; start: string; capital: number; commission_bps: number; slippage_pct: number }) => void;
}

/** 模式头：名字和版本、记账开关（没启用时「启用记账」）、编辑、删除。放在切换条下面，下面几块都是这个模式的 */
export function ModeHead(p: ModeHeadProps) {
  const { mode } = p;
  const broken = mode.refs.some((r) => r.state === "deleted" || r.state === "missing_version");
  const book: ModeBookSummary | null = mode.book;
  const [asking, setAsking] = useState(false);
  return (
    <section className="md-heading" aria-label="模式">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="min-w-0 truncate text-title font-semibold text-1">{mode.name}</h2>
        <span className="num text-caption text-3">v{mode.version}</span>
        {mode.example ? <span className="text-caption text-2">{isStyleExample(mode) ? "风格模拟，非本人实盘" : "复制后可调整"}</span> : book?.enabled
          ? <Switch on disabled={p.busy} title="停用后不再往下记，已经记的账本留着" onChange={() => p.onBook({ enabled: false })}><span className="text-caption text-2">记账中</span></Switch>
          : <Pop label="开始每日模拟" width="22rem" button={({ open, toggle }) => <Button size="sm" variant="primary" icon={<BookOpen />} aria-haspopup="dialog" aria-expanded={open} disabled={p.busy || broken} title={broken ? "模式里有战法已经删了，先改好" : undefined} onClick={toggle}>{book ? "恢复每日模拟" : "开始每日模拟"}</Button>}>
              {(close) => <BookEnable hide={p.hide} panel={p.panel} settings={p.settings} previous={book} busy={p.busy} close={close} onEnable={(start, capital, commission_bps, slippage_pct) => p.onBook({ enabled: true, start, capital, commission_bps, slippage_pct })} />}
            </Pop>}
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {p.onCopy && <Button size="sm" variant={mode.example ? "primary":"secondary"} icon={<Copy/>} onClick={p.onCopy} disabled={p.busy || p.full} title={p.full ? "个人模式名额已满" : undefined}>{mode.example ? "复制到我的模式" : "复制"}</Button>}
          {!mode.example && <><Button size="sm" icon={<Pencil />} disabled={p.busy} onClick={p.onEdit}>编辑模式</Button>
          {asking ? <span className="inline-flex flex-wrap items-center gap-1.5 text-caption text-1" role="alert">把这个模式移进回收区？{p.trashDays ?? 30} 天内可恢复，回测记录和账本跟着走，到期一起清理{book?.enabled ? "；记账先停，恢复后接着记" : ""}。
            <Button size="sm" variant="danger" icon={<Trash2 />} disabled={p.busy} onClick={() => { setAsking(false); p.onDelete(); }}>删除</Button>
            <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>不删</Button></span>
            : <Button size="sm" variant="ghost" disabled={p.busy} onClick={() => setAsking(true)}>删除模式</Button>}</>}
        </div>
      </div>
      {isStyleExample(mode) && <p className="mt-1 flex flex-wrap gap-x-2 text-caption text-2">
        <span>{mode.example?.description}</span>
        {mode.refs.some(r => r.kind === "preset" && r.id === "wujiang_roll") &&
          <span>核心滚动按隔日交易模拟，不含日内做 T。</span>}
      </p>}
      {!mode.example && !book && mode.last_run?.status==="done" && mode.last_run.mode_version===mode.version &&
        <p role="status" className="mt-1 text-caption text-2">回测已完成 · 尚未启用记账。开始每日模拟后，可跟踪持仓和次日计划。</p>}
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

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <section className="panel min-w-0 md-overview" aria-label="回测概览">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h3 className="text-body font-semibold text-1">{saved ? "历史示例 · 离线存档" : last ? "最近一次回测" : "模拟回测"}{stale && <span className="num ml-2 text-caption text-warn">历史版本 v{last.mode_version}</span>}</h3>
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            {(mode.run_count > 0 || p.history) && <Button size="sm" variant="ghost" aria-expanded={!!p.history} onClick={p.onHistory}>历史回测（<span className="num">{mode.run_count}</span> 次）</Button>}
            {reportTo && <Link to={reportTo} className="inline-flex h-7 items-center rounded px-2 text-caption font-medium text-2 hover:bg-layer hover:text-1">查看报告</Link>}
            {!mode.example && <><Pop label="回测设置" button={({ open, toggle }) => <Button size="sm" variant="ghost" icon={<Settings2 />} aria-haspopup="dialog" aria-expanded={open} onClick={toggle}>回测设置</Button>} align="right">
              {() => <>
                <RunSettingsForm settings={settings} panel={p.panel} onChange={(s) => p.onSettings({ ...settings, ...s, capital: settings.capital })} />
                <label className="block px-3 pb-3 text-caption text-2">初始资金（元）
                  <Input size="sm" block className="num mt-1" type={p.hide ? "password":"text"} inputMode="numeric" defaultValue={String(settings.capital)} key={settings.capital}
                    onBlur={(e) => { const v = Number(e.target.value); p.onSettings({ ...settings, capital: e.target.value.trim() !== "" && Number.isFinite(v) ? v : settings.capital }); }} />
                </label>
              </>}
            </Pop>
            <Button size="sm" variant="primary" icon={<Play />} loading={running} disabled={running || !!problem || p.busy || broken} title={broken ? "模式里有战法已经删了，先改好" : problem ?? undefined} onClick={p.onRun}>{running ? "回测中" : "回测"}</Button>
            {running && p.onCancel && <Button size="sm" variant="ghost" icon={<X />} loading={p.cancelling} disabled={p.cancelling} title="停掉这次回测；不留半截的统计" onClick={p.onCancel}>取消</Button>}</>}
          </div>
        </div>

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
          {saved && <p>{saved.start} 至 {saved.end} · 随版本提供的历史统计，未计入本机账本。</p>}
          {mode.example && running && <p>正在按本机行情重新计算…</p>}
          {!last && !running && !saved && <p>未回测</p>}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-2.5">
          <span className="num text-caption text-2">{mode.example ? "系统示例 · " : "回测设置 · "}{settingsBrief(settings)} · 初始资金 {p.hide ? "••••" : fmtMoney(settings.capital)} 元 · 严格成交</span>
          {problem ? <Notice tone="error" as="span" className="text-caption text-2">{problem}</Notice> : rangeNote(settings.range, cov) && <span className="text-caption text-warn">{rangeNote(settings.range, cov)}</span>}
        </div>
      </section>

      {p.history && (
        <Panel title="历史回测" meta={<span className="num">{p.history.length} 次 · 每个模式留最近 20 次</span>}>
          {p.historyError ? <Notice tone="error">{p.historyError}</Notice> : p.history.length ? (
            <div className="overflow-x-auto"><table className="w-full min-w-[640px] text-left text-caption">
              <thead><tr className="text-micro text-3"><th className="py-1 pr-3 font-normal" title="回测是几点跑的，按这台电脑的时区">时间（<span className="num">{localZone()}</span>）</th><th className="py-1 pr-3 font-normal">版本</th><th className="py-1 pr-3 font-normal" title="交易日，北京时间">区间（交易日）</th><th className="py-1 pr-3 text-right font-normal">笔数</th><th className="py-1 pr-3 text-right font-normal">胜率</th><th className="py-1 pr-3 text-right font-normal">累计收益</th><th className="py-1 pr-3 text-right font-normal">最大回撤</th><th /></tr></thead>
              <tbody>{p.history.map((r) => <RunLine key={r.run_id} run={r} current={mode.version} to={reportHref(r.run_id)} />)}</tbody>
            </table></div>
          ) : <p className="text-caption text-3">还没有回测记录。</p>}
        </Panel>
      )}

      {!mode.example && (running || last?.status !== "done") && <StrategyTable mode={mode} record={null} />}
      <p className="px-1 text-micro leading-5 text-3">{mode.example && "示例按历史表现筛选，可能集中在少数交易日。"}{MODE_FOOTNOTE}。</p>
    </div>
  );
}

/** 已启用战法：战法、笔数、胜率、盈亏比、版本。笔数和胜率是这条战法在这个模式的最近一次回测里实际成交的那些 */
export function StrategyTable({ mode, record }: { mode: ModeView; record: ModeRunRecord | null }) {
  const rows = record?.report?.strategies ?? null;
  const sameVersion = record?.mode_version === mode.version;
  const enabled = mode.refs.filter((r) => r.enabled);
  return (
    <Panel title="已启用战法" meta={<span className="num">{enabled.length} 条{mode.refs.length > enabled.length ? ` · 另有 ${mode.refs.length - enabled.length} 条没启用` : ""}</span>} dense>
      <div className="overflow-x-auto">
        <table className={cn("w-full text-caption", rows && "min-w-[360px]")}>
          <thead><tr className="border-b border-line text-micro text-3">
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
      {rows && <p className="border-t border-line px-3 py-2 text-micro leading-5 text-3">笔数、胜率、盈亏比是这条战法在这个模式最近一次回测里实际成交的那些，受名额和仓位影响，和单条战法回测的数不一样。</p>}
    </Panel>
  );
}
