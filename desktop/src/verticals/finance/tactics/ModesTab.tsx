/**
 * 「模式研究 → 模式」：把几条战法配上仓位、名额和风控规则，程序按规则回测、逐日记模拟账本、列出下一个交易日按规则会怎么做。
 * 从上到下：模式切换条、模式概览、当日账本、次日计划、仓位与候选；编辑器是右侧抽屉。
 * 这里只管取数和动作。账本、候选和持仓计划是模拟数据，不进台账，也不登记给 AI（这个目录不引用页面上下文登记）。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";

import { storageGet, storageSet } from "@/lib/storage";
import {
  DEFAULT_MODE_RUN_SETTINGS, tacticsApi,
  type ModeBookDay, type ModeRunRecord, type ModeRunSettings, type ModeRunSummary, type ModeSpec, type ModeView, type TacticError, type TacticsView,
} from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { PanelCoverage } from "./Detail";
import { ModeBook } from "./ModeBook";
import { ModeEditor } from "./ModeEditor";
import { ModeGatePanel } from "./ModeGate";
import { ModeOverview, ModeSwitcher } from "./ModeOverview";
import { ModeRules } from "./ModeRules";
import { TrashList } from "./Trash";
import { MODE_FOOTNOTE, bookGateEnforce, emptyMode } from "./modeModel";
import { parseSettings } from "./settingsModel";

const SETTINGS_KEY = "tactics-mode-run-settings";
const POLL_MS = 2000;
export const MAX_MODES = 20;

/** 浏览器里存的模式回测设置：区间和费率跟战法回测同一套读法，另加初始资金 */
export function parseModeSettings(raw: string | null): ModeRunSettings {
  const base = parseSettings(raw, DEFAULT_MODE_RUN_SETTINGS);
  let capital = DEFAULT_MODE_RUN_SETTINGS.capital;
  try { const v = (JSON.parse(raw ?? "") as { capital?: unknown } | null)?.capital; if (typeof v === "number" && Number.isFinite(v)) capital = v; } catch { /* 用默认 */ }
  return { ...base, capital };
}

/** 地址里指名的模式优先，其次第一个 */
export function selectedMode(modes: readonly ModeView[], asked: string | null): ModeView | null {
  return modes.find((m) => m.id === asked) ?? modes[0] ?? null;
}

type Editing = { id: string | null; version: number; initial: ModeSpec; title: string; booking: boolean };

export function ModesTab() {
  const [view, setView] = useState<TacticsView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [params, setParams] = useSearchParams();
  const [settings, setSettingsState] = useState<ModeRunSettings>(() => parseModeSettings(storageGet(SETTINGS_KEY)));
  const [editing, setEditing] = useState<Editing | null>(null);
  const [notice, setNotice] = useState<{ id: string; node: ReactNode } | null>(null);
  const [history, setHistory] = useState<{ id: string; runs: ModeRunSummary[]; error?: string } | null>(null);
  const [record, setRecord] = useState<{ runId: string; record: ModeRunRecord | null; error?: string } | null>(null);
  const [day, setDay] = useState<{ key: string; day: ModeBookDay | null; error?: string } | null>(null);
  const [date, setDate] = useState<{ id: string; date: string } | null>(null);
  const [panelRefused, setPanelRefused] = useState<{ reason: string; remedy: string } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const load = useCallback(async () => {
    try { const v = await tacticsApi.view(); if (alive.current) { setView(v); setError(""); } }
    catch (e) { if (alive.current) setError(e instanceof Error ? e.message : "模式没读到"); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const modes = view?.modes ?? [];
  const mode = selectedMode(modes, params.get("m"));
  const working = modes.some((m) => m.running || m.last_run?.status === "running" || m.book?.updating);

  // 有回测在跑、有账本在记：隔一会儿看一次；面板在补时问得稀一点
  useEffect(() => {
    const ms = working ? POLL_MS : view?.panel?.updating ? 20000 : 0;
    if (!ms) return;
    const timer = setTimeout(() => void load(), ms);
    return () => clearTimeout(timer);
  }, [view, working, load]);

  // 最近一次回测的资金曲线和各战法拆分：不带样本明细
  const lastRunId = mode?.last_run?.status === "done" ? mode.last_run.run_id : null;
  useEffect(() => {
    if (!lastRunId) return;
    const ctl = new AbortController();
    setRecord((r) => (r?.runId === lastRunId ? r : { runId: lastRunId, record: null }));
    tacticsApi.modeRunGet(lastRunId, { samples: false }, ctl.signal)
      .then((r) => { if (!ctl.signal.aborted) setRecord({ runId: lastRunId, record: r }); })
      .catch((e) => { if (!ctl.signal.aborted) setRecord({ runId: lastRunId, record: null, error: e instanceof Error ? e.message : "没读到" }); });
    return () => ctl.abort();
  }, [lastRunId]);

  // 账本：记到哪天变了、换了日期，就重新取那一天
  const book = mode?.book ?? null;
  const wantDate = mode && date?.id === mode.id ? date.date : "";
  const dayKey = mode && book ? `${mode.id}|${book.as_of ?? ""}|${book.updated_at ?? ""}|${wantDate}` : "";
  useEffect(() => {
    if (!dayKey || !mode) return;
    const ctl = new AbortController();
    tacticsApi.modeBookGet(mode.id, wantDate || undefined, ctl.signal)
      .then((d) => { if (!ctl.signal.aborted) setDay({ key: dayKey, day: d }); })
      .catch((e) => { if (!ctl.signal.aborted) setDay({ key: dayKey, day: null, error: e instanceof Error ? e.message : "没读到" }); });
    return () => ctl.abort();
    // 只跟 dayKey：它已经带上了模式、记到哪天和要看的日期
  }, [dayKey]);

  const setSettings = (s: ModeRunSettings) => { setSettingsState(s); storageSet(SETTINGS_KEY, JSON.stringify(s)); };
  const patch = (set: Record<string, string | null>) => setParams((previous) => {
    const next = new URLSearchParams(previous);
    for (const [k, v] of Object.entries(set)) { if (v === null) next.delete(k); else next.set(k, v); }
    return next;
  }, { replace: true });
  const act = async <T extends { view: TacticsView }>(run: () => Promise<T>): Promise<T | null> => {
    setBusy(true); setError("");
    try { const r = await run(); if (alive.current) setView(r.view); return r; }
    catch (e) { if (alive.current) setError(e instanceof Error ? e.message : "没做成"); return null; }
    finally { if (alive.current) setBusy(false); }
  };

  if (!view) {
    return error
      ? <p role="alert" className="text-body text-2"><Notice tone="error" as="span">模式没读到：{error}</Notice> <button type="button" className="ml-2 underline" onClick={() => void load()}>再读一次</button></p>
      : <div className="panel space-y-2 p-4"><p role="status" className="text-caption text-3">正在读取模式…</p><div className="skeleton h-4 w-2/3" /><div className="skeleton h-4 w-1/2" /></div>;
  }

  const startNew = () => setEditing({ id: null, version: 0, initial: emptyMode(), title: "新建模式", booking: false });
  const startRun = async () => {
    if (!mode) return;
    setError("");
    try { await tacticsApi.modeRun(mode.id, settings); setNotice(null); setHistory(null); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "回测没开始"); }
  };
  // 取消正在跑的这次：服务端停掉进程、把记录写成「已取消」，不留半截统计
  const cancelRun = async () => {
    const runId = mode?.last_run?.status === "running" ? mode.last_run.run_id : null;
    if (!runId) return;
    setCancelling(true); setError("");
    try { const r = await tacticsApi.modeRunCancel(runId); if (alive.current) { setView(r.view); setHistory(null); } }
    catch (e) { if (alive.current) setError(`没取消成：${e instanceof Error ? e.message : "原因不明"}`); }
    finally { if (alive.current) setCancelling(false); }
  };
  const toggleHistory = async () => {
    if (!mode) return;
    if (history?.id === mode.id) { setHistory(null); return; }
    try { setHistory({ id: mode.id, runs: (await tacticsApi.modeRuns(mode.id)).runs }); }
    catch (e) { setHistory({ id: mode.id, runs: [], error: e instanceof Error ? e.message : "历史回测没读到" }); }
  };
  const save = async (spec: ModeSpec): Promise<TacticError[]> => {
    if (!editing) return [];
    const r = await tacticsApi.modeSave({ ...(editing.id ? { id: editing.id } : {}), base_version: editing.version, mode: spec });
    if (!r.ok) return r.errors;
    setView(r.view); setEditing(null); setHistory(null);
    setNotice({ id: r.id, node: <Notice role="status">已保存为 v{r.version}。规则变了，要重新回测{editing.booking ? "；账本从开始记账日按新规则重算" : ""}。</Notice> });
    patch({ m: r.id });
    return [];
  };

  const shownDay = day && day.key === dayKey ? day : null;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {error && <p role="alert" className="text-caption text-2"><Notice tone="error" as="span">{error}</Notice></p>}
      {view.errors.length > 0 && <div className="space-y-1 text-caption text-2">{view.errors.map((e) => <Notice key={e}>{e}</Notice>)}</div>}
      {view.modes === undefined && <Notice className="text-caption text-2">本机服务还是旧版本，没有模式功能；重启一次服务再来。</Notice>}
      {mode ? <>
        <ModeSwitcher modes={modes} selected={mode.id} max={MAX_MODES} onNew={startNew} onSelect={(id) => { setHistory(null); patch({ m: id }); }} />
        <ModeOverview mode={mode} panel={view.panel} settings={settings} busy={busy}
          record={record && record.runId === lastRunId ? record.record : null} recordError={record && record.runId === lastRunId ? record.error : undefined}
          notice={notice?.id === mode.id ? notice.node : undefined}
          history={history?.id === mode.id ? history.runs : null} historyError={history?.id === mode.id ? history.error : undefined}
          onSettings={setSettings} onRun={() => void startRun()} onCancel={() => void cancelRun()} cancelling={cancelling} trashDays={view.trash?.days} onHistory={() => void toggleHistory()}
          onEdit={() => { const latest = mode.versions.at(-1)!; setEditing({ id: mode.id, version: mode.version, initial: latest.spec, title: `编辑 · ${mode.name}`, booking: !!mode.book?.enabled }); }}
          onDelete={() => void act(() => tacticsApi.modeRemove(mode.id)).then((r) => { if (r) patch({ m: null }); })}
          onBook={(req) => void act(() => tacticsApi.modeToggle(mode.id, req))} />
        <ModeGatePanel mode={mode} refreshKey={view.panel?.last ?? ""} indicators={view.indicators} />
        <ModeBook book={book} day={shownDay?.day ?? null} error={shownDay?.error} busy={busy}
          source={`出自模式「${mode.name}」第 ${book?.mode_version ?? mode.version} 版；程序按规则算，没有经过模型。`}
          gateEnforce={bookGateEnforce(mode, book?.mode_version ?? null)} indicators={view.indicators}
          onDate={(d) => setDate({ id: mode.id, date: d })}
          onRefresh={(full) => void act(() => tacticsApi.modeBookRefresh(mode.id, full))} />
        <ModeRules mode={mode} busy={busy} onEdit={() => { const latest = mode.versions.at(-1)!; setEditing({ id: mode.id, version: mode.version, initial: latest.spec, title: `编辑 · ${mode.name}`, booking: !!mode.book?.enabled }); }} />
        <div className="panel min-w-0 p-3"><PanelCoverage panel={view.panel} errors={view.errors} busy={busy} refused={panelRefused} side={view.indicators_side} sideRuns={view.side}
          onUpdate={() => void act(() => tacticsApi.panelUpdate()).then((r) => setPanelRefused(r?.refused ?? null))} /></div>
      </> : (
        <div className="panel p-6">
          <p className="text-body text-2">还没有模式。</p>
          <p className="mt-1 max-w-3xl text-caption leading-5 text-3">模式 = 几条战法 + 仓位档位 + 名额 + 风控规则。程序按这套规则用一个虚拟账户回测，算出资金曲线和最大回撤；启用记账后每天收盘接着记一笔模拟账，并列出下一个交易日按规则会怎么做。{view.tactics.length === 0 && "战法库里还没有自己的战法，可以先用预设战法组一个。"}</p>
          <div className="mt-3"><Button variant="primary" size="sm" onClick={startNew}>新建模式</Button></div>
          <p className="mt-3 text-micro text-3">{MODE_FOOTNOTE}。</p>
        </div>
      )}
      {view.trash && view.trash.modes.length > 0 && (
        <section className="panel min-w-0" aria-label="模式回收区">
          <TrashList kind="模式" items={view.trash.modes} days={view.trash.days} busy={busy}
            onRestore={(id) => void act(() => tacticsApi.modeRestore(id)).then((r) => { if (r) patch({ m: id }); })}
            onPurge={(id) => void act(() => tacticsApi.modePurge(id))} />
        </section>
      )}
      {editing && <ModeEditor key={`${editing.id}@${editing.version}`} title={editing.title} version={editing.version} initial={editing.initial} booking={editing.booking}
        indicators={view.indicators} tactics={view.tactics} presets={view.presets} gateDefault={view.open_gate_default ?? null} onSave={save} onClose={() => setEditing(null)} />}
    </div>
  );
}
