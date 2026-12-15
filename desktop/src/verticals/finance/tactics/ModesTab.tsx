/**
 * 「模式 → 我的模式」：把几条战法配上仓位、名额和风控规则，程序按规则回测、逐日记模拟账本、列出下一个交易日按规则会怎么做。
 * 从上到下按「先看今天该做什么，再看凭什么」排：模式切换条和模式头 → 今天（开仓判定、明日候选、持仓的卖出条件）→ 账本 → 回测概览 → 规则；
 * 编辑器是右侧抽屉。还没有模式时是三步起步：挑一条战法 → 组成模式 → 开始记账。
 * 这里只管取数和动作。账本、候选和持仓计划是模拟数据，不进台账，也不登记给 AI（这个目录不引用页面上下文登记）。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { storageGet, storageSet } from "@/lib/storage";
import { queryClient } from "@/lib/query/client";
import { modeBookQuery } from "@/lib/query/shared";
import {
  DEFAULT_MODE_RUN_SETTINGS, tacticsApi,
  type ModeBookDay, type ModeRunRecord, type ModeRunSettings, type ModeRunSummary, type ModeSpec, type ModeView, type TacticError, type TacticsView,
} from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { Panel } from "@/components/ui/Panel";
import { PanelCoverage } from "./Detail";
import { BookTimeline, ModeBook, ModePlan, ModePlanReview, SimTag } from "./ModeBook";
import { ModeEditor } from "./ModeEditor";
import { ModeGatePanel } from "./ModeGate";
import { ModeHead, ModeOverview, ModeSwitcher } from "./ModeOverview";
import { ModeRules } from "./ModeRules";
import { TrashList } from "./Trash";
import { MODE_FOOTNOTE, bookGateEnforce, emptyMode, singleModeDraft } from "./modeModel";
import { parseSettings } from "./settingsModel";
import { fetchTacticsView, useSharedTacticsView } from "./tacticsViewQuery";

const SETTINGS_KEY = "tactics-mode-run-settings";
const POLL_MS = 2000;
export const MAX_MODES = 20;

/** 浏览器里存的模式回测设置：区间和费率跟战法回测同一套读法，另加初始资金 */
export function parseModeSettings(raw: string | null): ModeRunSettings {
  const base = parseSettings(raw, DEFAULT_MODE_RUN_SETTINGS);
  let capital = DEFAULT_MODE_RUN_SETTINGS.capital;
  try { const v = (JSON.parse(raw ?? "") as { capital?: unknown } | null)?.capital; if (typeof v === "number" && Number.isFinite(v)) capital = v; } catch { /* 用默认 */ }
  const { execution: _execution, ex_right: _exRight, ...strict } = base;
  return { ...strict, capital };
}

/** 地址里指名的模式优先，其次第一个 */
export function selectedMode(modes: readonly ModeView[], asked: string | null): ModeView | null {
  return modes.find((m) => m.id === asked) ?? modes[0] ?? null;
}

type Editing = { id: string | null; version: number; initial: ModeSpec; title: string; booking: boolean; importedSettings?: ModeRunSettings };

export function ModesTab() {
  const [view, setView, client] = useSharedTacticsView();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [params, setParams] = useSearchParams();
  const [settings, setSettingsState] = useState<ModeRunSettings>(() => parseModeSettings(storageGet(SETTINGS_KEY)));
  const [editing, setEditing] = useState<Editing | null>(null);
  const [notice, setNotice] = useState<{ id: string; node: ReactNode } | null>(null);
  const [history, setHistory] = useState<{ id: string; runs: ModeRunSummary[]; error?: string } | null>(null);
  const [record, setRecord] = useState<{ runId: string; record: ModeRunRecord | null; error?: string } | null>(null);
  const [day, setDay] = useState<{ key: string; day: ModeBookDay | null; error?: string } | null>(null);
  const [latestDay, setLatestDay] = useState<{ key: string; day: ModeBookDay | null; error?: string } | null>(null);
  const [date, setDate] = useState<{ id: string; date: string } | null>(null);
  const [panelRefused, setPanelRefused] = useState<{ reason: string; remedy: string } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const alive = useRef(true);
  const timeline = useRef<HTMLDivElement>(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const load = useCallback(async () => {
    try { const v = await fetchTacticsView(client); if (alive.current) { setView(v); setError(""); } }
    catch (e) { if (alive.current) setError(e instanceof Error ? e.message : "模式没读到"); }
  }, [client, setView]);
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

  // 账本：记到哪天变了就重新取最近一天（「今天」那块的次日计划和账本默认都看它）；换了日期另取那一天
  const book = mode?.book ?? null;
  const wantDate = book && mode && date?.id === mode.id ? date.date : "";
  const bookKey = mode && book ? `${mode.id}|${book.as_of ?? ""}|${book.updated_at ?? ""}` : "";
  const dayKey = bookKey && wantDate ? `${bookKey}|${wantDate}` : "";
  useEffect(() => {
    if (!bookKey || !mode) return;
    const ctl = new AbortController();
    queryClient.fetchQuery({ ...modeBookQuery(mode.id), staleTime: 0 })
      .then((d) => { if (!ctl.signal.aborted) setLatestDay({ key: bookKey, day: d }); })
      .catch((e) => { if (!ctl.signal.aborted) setLatestDay({ key: bookKey, day: null, error: e instanceof Error ? e.message : "没读到" }); });
    return () => ctl.abort();
    // 只跟 bookKey：它已经带上了模式和记到哪天
  }, [bookKey]);
  useEffect(() => {
    if (!dayKey || !mode) return;
    const ctl = new AbortController();
    tacticsApi.modeBookGet(mode.id, wantDate, ctl.signal)
      .then((d) => { if (!ctl.signal.aborted) setDay({ key: dayKey, day: d }); })
      .catch((e) => { if (!ctl.signal.aborted) setDay({ key: dayKey, day: null, error: e instanceof Error ? e.message : "没读到" }); });
    return () => ctl.abort();
    // 只跟 dayKey：它已经带上了模式、记到哪天和要看的日子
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

  const full = modes.length >= MAX_MODES;
  // 从战法库「用这条战法开模式」跳来（地址带 simulate=…）：只打开一次草稿。沿用区间和成本，但取消不改变原模式的回测偏好。
  const importing = useRef("");
  const [draftError, setDraftError] = useState("");
  useEffect(() => {
    if (!params.has("simulate")) { importing.current = ""; return; }
    if (!view || editing || importing.current === params.toString()) return;
    importing.current = params.toString();
    const draft = singleModeDraft(params, view.tactics, view.presets, settings);
    setDraftError(full ? `最多 ${MAX_MODES} 个模式，请先整理已有模式。` : draft.error ?? "");
    if (!full && draft.initial) setEditing({ id: null, version: 0, initial: draft.initial, title: draft.title,
      importedSettings: draft.settings, booking: false });
    const next = new URLSearchParams(params);
    for (const key of ["simulate", "version", "months", "start", "end", "commission_bps", "slippage_pct", "oos_ratio", "execution", "ex_right"]) next.delete(key);
    setParams(next, { replace: true });
  }, [params, view, editing, full, settings, setParams]);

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
    if (editing.importedSettings) setSettingsState(editing.importedSettings);
    setView(r.view); setEditing(null); setHistory(null);
    setNotice({ id: r.id, node: <Notice role="status">已保存为 v{r.version}。规则变了，要重新回测{editing.booking ? "；账本从开始记账日按新规则重算" : ""}。</Notice> });
    patch({ m: r.id });
    return [];
  };

  const latestShown = latestDay && latestDay.key === bookKey ? latestDay : null;
  const requested = wantDate ? (day && day.key === dayKey ? day : null) : latestShown;
  const data = requested?.day;
  const dateMismatch = data && ((wantDate && data.date !== wantDate) || (data.sim && (data.date !== data.sim.as_of || data.date !== data.sim.plan.based_on)));
  const shownDay = dateMismatch ? { day: null, error: "所选日期与账本或计划不一致，请刷新。" } : requested;
  const sim = shownDay?.day?.sim;
  const chooseDay = (d: string) => {
    if (mode) setDate({ id: mode.id, date: d === latestShown?.day?.date ? "" : d });
  };
  const editMode = () => { if (!mode) return; const latest = mode.versions.at(-1)!; setEditing({ id: mode.id, version: mode.version, initial: latest.spec, title: `编辑 · ${mode.name}`, booking: !!mode.book?.enabled }); };
  const source = mode ? `出自模式「${mode.name}」第 ${book?.mode_version ?? mode.version} 版；程序按规则算，没有经过模型。` : "";
  const gateEnforce = mode ? bookGateEnforce(mode, book?.mode_version ?? null) : null;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {error && <p role="alert" className="text-caption text-2"><Notice tone="error" as="span">{error}</Notice></p>}
      {draftError && <Notice tone="error">{draftError} <Link to="/modes/tactics" className="underline">返回战法库</Link></Notice>}
      {view.errors.length > 0 && <div className="space-y-1 text-caption text-2">{view.errors.map((e) => <Notice key={e}>{e}</Notice>)}</div>}
      {view.modes === undefined && <Notice className="text-caption text-2">本机服务还是旧版本，没有模式功能；重启一次服务再来。</Notice>}
      {mode ? <>
        <ModeSwitcher modes={modes} selected={mode.id} max={MAX_MODES} onNew={startNew} onSelect={(id) => { setHistory(null); patch({ m: id }); }} />
        <ModeHead mode={mode} panel={view.panel} settings={settings} busy={busy} notice={notice?.id === mode.id ? notice.node : undefined} trashDays={view.trash?.days}
          onEdit={editMode}
          onDelete={() => void act(() => tacticsApi.modeRemove(mode.id)).then((r) => { if (r) patch({ m: null }); })}
          onBook={(req) => void act(() => tacticsApi.modeToggle(mode.id, req))} />

        <div ref={timeline} className="tc-plan-anchor" tabIndex={-1}>
        <Section title={wantDate ? `历史计划 · ${wantDate}` : "收盘计划"} note="回看时，计划与模拟账本同步到所选交易日，最新开仓判定暂时隐藏。">
          {book && <BookTimeline day={latestShown?.day} selected={wantDate} onDate={chooseDay} />}
          {!wantDate && <ModeGatePanel mode={mode} refreshKey={view.panel?.last ?? ""} indicators={view.indicators} />}
          {shownDay?.day?.legacy && <Notice>旧账本 · 仅供复核。更新账本后按严格口径重新计算，首次计划保留。</Notice>}
          {shownDay?.day && <ModePlanReview day={shownDay.day} onDate={chooseDay} indicators={view.indicators} />}
          {!book ? (
            <Panel title={<span className="inline-flex items-center gap-2">明日候选与持仓<SimTag /></span>}>
              <p className="text-caption text-3">启用模拟记账后，收盘更新次日候选与持仓卖出条件。</p>
            </Panel>
          ) : sim ? <ModePlan sim={sim} latest={!wantDate} source={source} gateEnforce={gateEnforce} indicators={view.indicators} />
            : (
              <Panel title={<span className="inline-flex items-center gap-2">明日候选与持仓<SimTag /></span>}>
                <p role="status" className="text-caption text-3">{shownDay?.error ? `账本没读到：${shownDay.error}` : wantDate ? (shownDay ? "当日没有完整账本，留存原件可在复核栏查看。" : "正在读取历史账本…") : book.updating ? "正在记账，记完这里列出明日候选和持仓的卖出条件。" : !latestShown ? "正在读取…" : "账本还没记出第一天。"}</p>
              </Panel>
            )}
        </Section>

        </div>
        <Section title={wantDate ? `历史账本 · ${wantDate}` : "账本"}>
          <ModeBook book={book} day={shownDay?.day ?? null} error={shownDay?.error} busy={busy} plan={false}
            source={source} gateEnforce={gateEnforce} indicators={view.indicators}
            onDate={(d) => {
              chooseDay(d);
              timeline.current?.focus({ preventScroll: true });
              timeline.current?.scrollIntoView({ block: "start" });
            }}
            onRefresh={(full) => void act(() => tacticsApi.modeBookRefresh(mode.id, full))} />
        </Section>

        <Section title="回测">
          <ModeOverview mode={mode} panel={view.panel} settings={settings} busy={busy}
            record={record && record.runId === lastRunId ? record.record : null} recordError={record && record.runId === lastRunId ? record.error : undefined}
            history={history?.id === mode.id ? history.runs : null} historyError={history?.id === mode.id ? history.error : undefined}
            onSettings={setSettings} onRun={() => void startRun()} onCancel={() => void cancelRun()} cancelling={cancelling} onHistory={() => void toggleHistory()} />
        </Section>

        <Section title="规则">
          <ModeRules mode={mode} busy={busy} onEdit={editMode} />
          <div className="panel min-w-0 p-3"><PanelCoverage panel={view.panel} errors={view.errors} busy={busy} refused={panelRefused} side={view.indicators_side} sideRuns={view.side}
            onUpdate={() => void act(() => tacticsApi.panelUpdate()).then((r) => setPanelRefused(r?.refused ?? null))} /></div>
        </Section>
      </> : <ModesStart onNew={startNew} />}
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

/** 我的模式里的一块：一行小标题，下面是这块的面板 */
function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="mt-2 flex min-w-0 flex-col gap-2" aria-label={title}>
      <h2 className="flex flex-wrap items-baseline gap-x-2 px-1 text-body font-semibold text-1">{title}{note && <span className="text-caption font-normal text-3">{note}</span>}</h2>
      {children}
    </section>
  );
}

/** 还没有模式：三步起步。第一步直接去战法库 */
export function ModesStart({ onNew }: { onNew: () => void }) {
  const steps: { title: string; text: string; action: ReactNode }[] = [
    { title: "挑一条战法", text: "在战法库里看预设或自己写一条，回测看看历史样本的胜率和盈亏比。", action: <Link className="text-caption text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to="/modes/tactics">去战法库</Link> },
    { title: "组成模式", text: "选几条战法，配上仓位档位、最多持有几只、风控规则，回测一遍看资金曲线和最大回撤。", action: <Button variant="primary" size="sm" onClick={onNew}>新建模式</Button> },
    { title: "开始记账", text: "在模式名字旁边点「启用记账」，程序每天收盘后按规则记一笔模拟账，并列出下一个交易日的候选和卖出条件。", action: null },
  ];
  return (
    <div className="panel p-6">
      <p className="text-body text-2">还没有模式。三步起步：</p>
      <ol className="mt-3 grid gap-4 sm:grid-cols-3">
        {steps.map((s, i) => (
          <li key={s.title} className="min-w-0">
            <span className="num text-caption text-3">{String(i + 1).padStart(2, "0")}</span>
            <strong className="mt-1 block text-body font-medium text-1">{s.title}</strong>
            <span className="mt-1 block text-caption leading-5 text-2">{s.text}</span>
            {s.action && <div className="mt-2">{s.action}</div>}
          </li>
        ))}
      </ol>
      <p className="mt-4 text-micro text-3">{MODE_FOOTNOTE}。</p>
    </div>
  );
}
