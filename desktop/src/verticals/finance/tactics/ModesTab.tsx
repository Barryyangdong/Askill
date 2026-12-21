/**
 * 「模式 → 我的模式」：把几条战法配上仓位、名额和风控规则，程序按规则回测、逐日记模拟账本、列出下一个交易日按规则会怎么做。
 * 系统示例只读，复制时只带入规则和设置。回测与账本分别计时，账本和计划按同一天查看。
 * 这里只管取数和动作。账本、候选和持仓计划是模拟数据，不进台账，也不登记给 AI（这个目录不引用页面上下文登记）。
 */
import { savedContrast } from "./ModeContrast";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";

import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { storageGet, storageSet } from "@/lib/storage";
import { queryClient } from "@/lib/query/client";
import { modeBookQuery } from "@/lib/query/shared";
import {
  DEFAULT_MODE_RUN_SETTINGS, tacticsApi,
  type StrategyRef, type ModeBookDay, type ModeRunRecord, type ModeRunSettings, type ModeRunSummary, type ModeSpec, type ModeView, type TacticError, type TacticsView,
} from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { Panel } from "@/components/ui/Panel";
import { PanelCoverage } from "./Detail";
import { BookTimeline, ModeBook, ModePlan, ModePlanReview, SimTag } from "./ModeBook";
import { ModeDaily, ModeTactics } from "./ModeDesk";
import { ModeEditor } from "./ModeEditor";
import { ModePages, WorkspaceHeader } from "./ModeWorkspace";
import { ModeCombination } from "./ModeCombination";
import { TacticWorkspace } from "./TacticWorkspace";
import { DeckActions } from "./DeckActions";
import { useDeckNavigation, panelPollMs } from "./TacticsTab";
import { defaultSearch } from "./TacticDeck";
import { ModeGatePanel } from "./ModeGate";
import { BookComparison } from "./BookComparison";
import { ModeHead, ModeOverview, ModeSwitcher } from "./ModeOverview";
import { ModeRules } from "./ModeRules";
import { INTRADAY_ID } from "@/lib/intradayMode";
import { IntradayMode, useIntradayState } from "./IntradayMode";
import { TrashList } from "./Trash";
import { MODE_MAX_STRATEGIES, refKey, MODE_FOOTNOTE, appendStrategy, modeSource, bookGateEnforce, emptyMode, singleModeDraft } from "./modeModel";
import { parseSettings } from "./settingsModel";
import { fetchTacticsView, useSharedTacticsView } from "./tacticsViewQuery";

const SETTINGS_KEY = "tactics-mode-run-settings";
const POLL_MS = 2000;
export const MAX_MODES = 20;

/** 浏览器里存的模式回测设置：区间和费率跟战法回测同一套读法，另加初始资金 */
export function parseModeSettings(raw: string | null): ModeRunSettings {
  const base = parseSettings(raw, DEFAULT_MODE_RUN_SETTINGS);
  let capital = DEFAULT_MODE_RUN_SETTINGS.capital;
  let contrast:string|undefined;
  try { const obj = JSON.parse(raw ?? "") as {capital?:unknown;contrast?:unknown}|null; contrast=savedContrast(obj?.contrast); const v=obj?.capital; if (typeof v === "number" && Number.isFinite(v)) capital = v; } catch { /* 用默认 */ }
  const { execution: _execution, ex_right: _exRight, ...strict } = base;
  return { ...strict, capital, ...(contrast?{contrast}:{}) };
}

/** 地址里指名的模式优先，旧示例地址还可定位到该示例的现版。 */
export function selectedMode(modes: readonly ModeView[], asked: string | null): ModeView | null {
  return modes.find((m) => m.id === asked) ?? modes.find(m => asked && m.example?.prior_ids?.includes(asked)) ?? modes[0] ?? null;
}

type Editing = { expand?:boolean; firstToggle?:StrategyRef; id: string | null; version: number; initial: ModeSpec; title: string; booking: boolean; fromTactic?: boolean; addedTactic?: string; importedSettings?: ModeRunSettings };

export function ModesTab() {
  const [view, setView, client] = useSharedTacticsView();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [params, setParams] = useSearchParams();
  const [preferences, setPreferences] = useState<Record<string, ModeRunSettings>>({});
  const [search, setSearch] = useState(defaultSearch);
  const [scope, setFilter] = useState<"all" | "system" | "mine">("all");
  const [selected, setSelected] = useState<StrategyRef | null>(null);
  const [detail, setDetail] = useState<{ id: string; ref: StrategyRef; index?: number } | null>(null);
  const library = params.get("workspace") === "tactics" && !params.has("simulate");
  const { on: hide } = usePrivacyMode();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [notice, setNotice] = useState<{ id: string; node: ReactNode } | null>(null);
  const [history, setHistory] = useState<{ id: string; runs: ModeRunSummary[]; error?: string } | null>(null);
  const [record, setRecord] = useState<{ runId: string; record: ModeRunRecord | null; error?: string } | null>(null);
  const [day, setDay] = useState<{ key: string; day: ModeBookDay | null; error?: string } | null>(null);
  const [latestDay, setLatestDay] = useState<{ key: string; day: ModeBookDay | null; error?: string } | null>(null);
  const [date, setDate] = useState<{ id: string; date: string } | null>(null);
  const compareBooks = params.get("compare") === "books";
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

  const personal = view?.modes ?? [];
  const modes = [...view?.examples ?? [], ...personal];
  const isMinute = params.get("m") === INTRADAY_ID;
  const minute = useIntradayState(isMinute && !editing && !library);
  // 来自全局导航、报告或浏览器历史的模式定位要优先于之前选择的筛选项。
  const target = params.has("m") ? selectedMode(modes, params.get("m")) : null;
  const filter = (scope === "mine" && (isMinute || target?.example)) ||
    (scope === "system" && target && !target.example) ? "all" : scope;
  const visible = filter === "mine" ? personal : filter === "system" ? view?.examples ?? [] : modes;
  const mode = isMinute ? null : target ?? visible[0] ?? null;
  const { action, open, close, origin } = useDeckNavigation(view, mode?.id, setSearch);
  const pane = params.get("pane");
  const page = pane === "daily" || pane === "rules" || pane === "history" ? pane : "combination";
  const working = !!view?.running?.length || view?.examples_updating || modes.some((m) => m.running || m.last_run?.status === "running" || m.book?.updating);

  // 悬停预取不会触发计算。进模式页后按本机最新快照校验，复用已完成的回测。
  const synced = useRef("");
  const sync = useCallback(async () => {
    try { await tacticsApi.syncExamples(); if (alive.current) await load(); }
    catch (e) { if (alive.current) setError(e instanceof Error ? e.message : "系统示例未能更新"); }
  }, [load]);
  const stamp = view?.examples?.length && view.panel?.last && !view.panel.updating && !view.panel.example_history_problem && !view.side?.running
    ? [view.panel.last, view.panel.built_at, ...Object.keys(view.panel.example_history_problems ?? {})].join("|") : "";
  useEffect(() => {
    if (!stamp || synced.current === stamp) return;
    synced.current = stamp;
    void sync();
  }, [stamp, sync]);

  // 有回测在跑、有账本在记：隔一会儿看一次；面板在补时问得稀一点
  useEffect(() => {
    const ms = working ? POLL_MS : view?.panel?.updating ? panelPollMs(view.panel.updating) : view?.side?.running ? 20000 : 0;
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

  const settingsFor = (m?: ModeView | null) => {
    if (m?.example) return m.example.settings;
    const remembered = m ? storageGet(SETTINGS_KEY + ":" + m.id) : null;
    return m && preferences[m.id] || (remembered ? parseModeSettings(remembered) : m?.last_run?.settings ?? parseModeSettings(storageGet(SETTINGS_KEY)));
  };
  const settings = settingsFor(mode);
  const setSettings = (s: ModeRunSettings, id = mode?.id) => {
    if (!id) return;
    setPreferences(prev => ({ ...prev, [id]: s }));
    storageSet(SETTINGS_KEY + ":" + id, JSON.stringify(s));
  };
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

  const full = personal.length >= MAX_MODES;
  // 从战法报告或旧链接进入（地址带 simulate=…）：只打开一次草稿。沿用区间和成本，但取消不改变原模式的回测偏好。
  const importing = useRef("");
  const [draftError, setDraftError] = useState("");
  useEffect(() => {
    if (!params.has("simulate")) { importing.current = ""; return; }
    if (!view || editing || importing.current === params.toString()) return;
    importing.current = params.toString();
    const draft = singleModeDraft(params, view.tactics, view.presets, settings);
    if (params.has("addTo") && draft.initial) {
      const source = view.modes?.find(m=>m.id===params.get("addTo"));
      const item = draft.initial.strategies[0]!;
      const merged = appendStrategy(source, item);
      setDraftError(merged.error ?? "");
      if (source && merged.initial) setEditing({id:source.id,version:source.version,initial:merged.initial,
        title:"添加战法 · "+source.name, addedTactic:modeSource(item.ref,view.tactics,view.presets)?.tactic.name,
        booking:!!source.book?.enabled,importedSettings:settingsFor(source)});
    } else {
      setDraftError(full ? `最多 ${MAX_MODES} 个模式，请先整理已有模式。` : draft.error ?? "");
      if (!full && draft.initial) setEditing({ id: null, version: 0, initial: draft.initial, title: "用战法新建模式",
        importedSettings: draft.settings, fromTactic: true, booking: false });
    }
    const next = new URLSearchParams(params);
    next.delete("workspace");
    for (const key of ["addTo", "simulate", "version", "months", "start", "end", "commission_bps", "slippage_pct", "oos_ratio", "execution", "ex_right"]) next.delete(key);
    setParams(next, { replace: true });
  }, [params, view, editing, full, settings, setParams]);

  if (!view) {
    return error
      ? <p role="alert" className="text-body text-2"><Notice tone="error" as="span">模式没读到：{error}</Notice> <button type="button" className="ml-2 underline" onClick={() => void load()}>再读一次</button></p>
      : <div className="panel space-y-2 p-4"><h1 className="text-title font-semibold">交易模式</h1><p className="text-caption text-2">模式 = 战法 + 资金分配 + 模拟账户</p><p role="status" className="text-caption text-3">正在读取模式…</p><div className="skeleton h-4 w-2/3" /><div className="skeleton h-4 w-1/2" /></div>;
  }

  const startNew = () => { setDraftError(""); switchPlace(false); draftFrom(); };
  const draftFrom = (source?: ModeView, firstToggle?:StrategyRef, expand = !source) => {
    if (full) return;
    const spec = source?.versions.at(-1)?.spec;
    const initial = spec ? { ...structuredClone(spec), name: spec.name.slice(0, 32) + " · 副本" } : emptyMode();
    setEditing({ expand, firstToggle, id: null, version: 0, initial, title: source ? "复制到我的模式" : "新建模式", booking: false,
      importedSettings: settingsFor(source) });
  };
  const startRun = async (next = settings) => {
    if (!mode) return;
    setError("");
    setBusy(true);
    try { await tacticsApi.modeRun(mode.id, next, mode.version); setNotice(null); setHistory(null); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "回测没开始"); }
    finally { setBusy(false); }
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
  const save = async (spec: ModeSpec, next: ModeRunSettings, runNow: boolean): Promise<TacticError[]> => {
    if (!editing) return [];
    const r = await tacticsApi.modeSave({ ...(editing.id ? { id: editing.id } : {}), base_version: editing.version, mode: spec });
    if (!r.ok) return r.errors;
    setSettings(next, r.id);
    setView(r.view); setEditing(null); setHistory(null); setSearch(defaultSearch);
    setNotice(runNow && !editing.booking ? null : { id: r.id, node: <p role="status">已保存为 v{r.version}。{editing.booking ? "账本按新规则从开始记账日重算。" : ""}{!runNow && "可在「模式回测」查看模拟结果。"}</p> });
    setDate(null); setDetail(null); setFilter("mine"); patch({ m: r.id, pane: runNow ? "history" : null, compare: null });
    if (runNow) {
      setBusy(true);
      try {
        await tacticsApi.modeRun(r.id, next, r.version);
        await load();
      } catch (e) {
        await load();
        setNotice({ id: r.id, node: <Notice tone="error">模式已保存。{e instanceof Error ? e.message : ""} 请先核对回测状态，未开始时可点击「回测」重试。</Notice> });
      } finally { setBusy(false); }
    }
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
  const editMode = (firstToggle?: StrategyRef, expand = false) => { if (!mode) return; const latest = mode.versions.at(-1)!; setEditing({ expand, firstToggle, id: mode.id, version: mode.version, initial: latest.spec, title: `编辑 · ${mode.name}`, booking: !!mode.book?.enabled }); };
  const source = mode ? `出自模式「${mode.name}」第 ${book?.mode_version ?? mode.version} 版；程序按规则算，没有经过模型。` : "";
  const gateEnforce = mode ? bookGateEnforce(mode, book?.mode_version ?? null) : null;
  const activeSettings = mode?.example?.settings ?? settings;
  const backtest = mode && (
      <ModeOverview key={"summary-" + mode.id} mode={mode} hide={hide} panel={view.panel} settings={activeSettings} busy={busy}
        record={record && record.runId === lastRunId ? record.record : null} recordError={record && record.runId === lastRunId ? record.error : undefined}
        history={history?.id === mode.id ? history.runs : null} historyError={history?.id === mode.id ? history.error : undefined}
        onSettings={setSettings} onRun={() => void startRun()} onCancel={() => void cancelRun()} cancelling={cancelling} onHistory={() => void toggleHistory()} />
  );
  const activeBook = personal.find(m => m.id !== mode?.id && m.book?.enabled);
  const openBook = (target: ModeView, day?: string) => {
    setDate(day ? { id: target.id, date: day } : null);
    setHistory(null);
    setFilter("mine");
    patch({ m: target.id, pane: "daily", compare: null });
  };
  const inspect = (ref: StrategyRef) => open({kind:"inspect",ref});
  const current = mode?.versions.at(-1)?.spec.strategies.map(s => s.ref) ?? [];
  const latestRecord = record?.runId === lastRunId ? record.record : null;
  const choose = (id: string | null, ref?: StrategyRef) => {
    setHistory(null); setDate(null); setDraftError("");
    setDetail(ref && id ? { id, ref } : null);
    patch({ m: id, pane: null, workspace: null, date: null, compare: null });
  };
  const useInMode = (id: string, ref: StrategyRef) => {
    if (editing) return;
    setFilter("all");
    choose(id, ref);
  };
  const showLibrary = (ref: StrategyRef) => {
    setSearch(defaultSearch);
    setSelected(ref);
    patch({ workspace: "tactics" });
  };
  const switchPlace = (toLibrary: boolean) => {
    if (toLibrary !== library) patch({ workspace: toLibrary ? "tactics" : null });
  };
  const switchFilter = (next: typeof filter) => {
    if (filter === next) return;
    setFilter(next);
    if (next === "mine" && (isMinute || !mode || mode.example)) choose(personal[0]?.id ?? null);
    if (next === "system" && !isMinute && !mode?.example) choose(view.examples?.[0]?.id ?? INTRADAY_ID);
  };
  const adjust = (expand: boolean) => {
    if (!mode) return;
    if (mode.example) draftFrom(mode, undefined, expand);
    else editMode(undefined, expand);
  };
  const board = (content: ReactNode, refs: StrategyRef[], toggle: (ref: StrategyRef) => void, disabled: boolean, draftName?: string) => {
    const locked = !editing && (!mode || !!mode.example) && full;
    const copy = !editing && !!mode?.example;
    // 复用由战法报告进入时的版本校验、仓位初始化和已有模式合并逻辑。这里只打开草稿。
    const add = (ref: StrategyRef, target: string) => {
      if (busy || disabled) return;
      if (editing) {
        if (target === "draft" && !refs.some(r => refKey(r) === refKey(ref))) toggle(ref);
        return;
      }
      const sourceId = target === "new" ? null : target;
      if (sourceId) setFilter("mine");
      setDetail(null);
      patch({ workspace: null, pane: null, compare: null, m: sourceId ?? params.get("m"), addTo: sourceId,
        simulate: ref.kind === "preset" ? "preset:" + ref.id : ref.id,
        version: ref.kind === "tactic" ? String(ref.version) : null });
    };
    return <div className="td-root">
      <div className="mw-workspace">
        <WorkspaceHeader library={library} draft={!!editing} onSwitch={switchPlace} onNew={startNew} full={full} busy={busy || disabled} />
        {error && <Notice role="alert" tone="error">{error}</Notice>}
        <div className="mw-layout" hidden={library}>
          <aside className="mw-shelf mw-mode-list" aria-label="模式列表">
            <ModeSwitcher modes={modes} intraday={minute.data ?? null} selected={isMinute ? INTRADAY_ID : mode?.id ?? null}
              max={MAX_MODES} onSelect={id => choose(id)} onNew={startNew} busy={busy || disabled}
              hide={hide} record={latestRecord} draft={editing ? editing.id ? "edit" : "new" : undefined}
              filter={editing && !editing.id && filter === "system" ? "mine" : filter} onFilter={switchFilter}/>
          </aside>
          <section className="mw-main" id="trading-mode" aria-label="当前模式">
            <div className="md-desk"><div className={editing ? "mw-body mw-draft" : "mw-body"}>{content}</div></div>
          </section>
        </div>
        {library && <div className="mw-layout">
          <TacticWorkspace view={view} refs={refs} selected={selected} onSelect={setSelected} search={search}
            onSearch={setSearch} open={open} origin={origin} hide={hide} busy={busy || disabled} full={full} draftName={draftName}
            onAdd={add} onUse={useInMode} onResume={() => switchPlace(false)}
            onReorder={ids => void act(() => tacticsApi.reorder(ids))}
            onRestore={id => void act(() => tacticsApi.restore(id))}
            onPurge={id => void act(() => tacticsApi.purge(id))}/>
        </div>}
      </div>
      {action && <DeckActions action={action} view={view} hide={hide} onView={setView} onClose={close}
        origin={origin} context={editing ? "模式草稿" : library ? "战法库" : mode ? "当前模式 · " + mode.name : "交易模式"}
        selected={refs.map(refKey)} addLabel={editing ? "加入草稿" : copy ? "加入模式副本" : mode ? "加入当前模式" : "用它新建模式"}
        onAdd={disabled || locked || (!editing && (library || isMinute)) || refs.length >= MODE_MAX_STRATEGIES ? undefined : ref => { toggle(ref); close(); }}
        onSaved={ref => { setSelected(ref); setSearch({filter:"mine",text:""}); }}/> }
    </div>;
  };
  const coverage = <details className="md-fold"><summary>行情数据与更新</summary><PanelCoverage panel={view.panel} errors={view.errors} busy={busy} refused={panelRefused} side={view.indicators_side} sideRuns={view.side}
          onUpdate={() => void act(() => tacticsApi.panelUpdate()).then((r) => setPanelRefused(r?.refused ?? null))} /></details>;
  const minuteContent = (
    <IntradayMode state={minute} active={!library && !action} hide={hide} panel={view.panel}
      coverage={coverage}
      preparing={busy || !!view.panel?.updating || !!view.side?.running}
      prepareHistory={() => void act(() => tacticsApi.prepareExamples()).then(r => setPanelRefused(r?.refused ?? null))}
      page={pane === "live" || pane === "solo" ? pane : "run"}
      select={p => patch({ m: INTRADAY_ID, pane: p === "run" ? null : p })} />
  );
  const left = (
    <div className="td-view">
      {draftError && <Notice tone="error">{draftError} <button type="button" className="underline" onClick={()=>setDraftError("")}>知道了</button></Notice>}
      {view.errors.length > 0 && <div className="space-y-1 text-caption text-2">{view.errors.map((e) => <Notice key={e}>{e}</Notice>)}</div>}
      {view.modes === undefined && <Notice className="text-caption text-2">本机服务还是旧版本，没有模式功能；重启一次服务再来。</Notice>}
      {view.examples_error && <Notice tone="error">示例更新未完成 · {view.examples_error} <button type="button" className="underline" disabled={working} onClick={() => void sync()}>重试</button></Notice>}
      {mode ? <>
        {mode.example?.prior_ids?.includes(params.get("m") ?? "") &&
          <Notice>该链接指向旧版示例，现展示 v{mode.version}。新版独立回测和记账，原有副本不变。</Notice>}
        <ModeHead key={mode.id} mode={mode} hide={hide} full={full} onCopy={() => draftFrom(mode)} panel={view.panel} settings={activeSettings} busy={busy} notice={notice?.id === mode.id ? notice.node : undefined} trashDays={view.trash?.days}
          onEdit={()=>editMode()}
          onDelete={() => void act(() => tacticsApi.modeRemove(mode.id)).then((r) => { if (r) choose(null); })}
          onBook={(req) => void act(() => tacticsApi.modeToggle(mode.id, req)).then(r => {
            if (r && req.enabled) { setDate(null); patch({m:mode.id, pane:"daily", compare: activeBook ? "books" : null}); }
          })} />
        <ModePages page={page} count={current.length} onChange={next => {
          setDetail(null);
          patch({ m: mode.id, pane: next === "combination" ? null : next });
        }}/>
        {page === "combination" && <ModeCombination key={mode.id + "/" + mode.version}
          mode={mode} view={view} hide={hide} open={open}
          contributions={latestRecord?.mode_version === mode.version ? latestRecord.report?.strategies : undefined}
          onLibrary={showLibrary} onUse={useInMode}
          onAdd={busy || (mode.example && full) ? undefined : () => adjust(true)}
          onAdjust={busy || (mode.example && full) ? undefined : () => adjust(false)}
          detail={detail?.id === mode.id ? detail.ref : null} detailIndex={detail?.index}
          onDetail={(ref, index) => setDetail(ref ? { id: mode.id, ref, index } : null)}/>}
        {page==="history" && backtest}
        {mode.example && !view.panel?.example_history_problem && view.panel?.example_history_problems?.[mode.example.key] &&
          <Notice>{view.panel.example_history_problems[mode.example.key]}</Notice>}
        {mode.example && view.panel?.example_history_problem && <Notice>
          {view.panel.example_history_problem} 补齐后自动更新系统示例的回测、模拟账本和每日计划。
          {view.panel.updating || view.side?.running ? <p role="status">正在准备行情和股本，请保持本机服务运行。</p> : <p>
            <button type="button" className="mr-2 font-medium underline" disabled={busy}
              onClick={() => void act(() => tacticsApi.prepareExamples()).then(r => setPanelRefused(r?.refused ?? null))}>补齐示例行情</button>
            联网下载近 16 个月日线和股本，含计算指标所需的前置数据。可离开页面，保持本机服务运行即可。
          </p>}
        </Notice>}
        {page==="daily" && <>
        <BookComparison key={mode.id} current={mode} modes={personal} hide={hide}
          open={compareBooks} toggle={() => patch({ compare: compareBooks ? null : "books" })}
          copy={full || busy ? undefined : draftFrom} onOpen={openBook} />
        {book && <p className="text-caption text-2">模拟账本从 {book.start} 独立起算，回测期末资金不会转入。</p>}
        {book ? <div ref={timeline} className="tc-plan-anchor space-y-2" tabIndex={-1}>
          <BookTimeline day={latestShown?.day} selected={wantDate} onDate={chooseDay} />
          {book.as_of && view.panel?.last && book.as_of < view.panel.last && <Notice>账本只到 {book.as_of}，行情已到 {view.panel.last}，计划等待更新。</Notice>}
          {shownDay?.day?.legacy && <Notice>旧账本仅供复核，更新后按严格口径重算。</Notice>}
          {sim && <ModeDaily mode={mode} sim={sim} hide={hide} historical={!!wantDate || sim.as_of !== view.panel?.last} />}
          {book.error && <Notice tone="error">{book.error}</Notice>}
          {shownDay?.error && <Notice tone="error">{shownDay.error}</Notice>}
          {!sim && !shownDay?.error && <p className="panel p-3 text-caption text-2" role="status">{book.updating ? "正在逐日计算模拟账本…" : shownDay ? "所选日期还没有完整账本。" : "正在读取模拟账本…"}</p>}
          {!hide && <details key={mode.id} className="md-fold">
            <summary>计划与成交复核 · 持仓明细 · 逐日流水</summary>
            {shownDay?.day && <ModePlanReview day={shownDay.day} onDate={chooseDay} indicators={view.indicators} />}
            {sim && <ModePlan sim={sim} latest={!wantDate && sim.as_of === view.panel?.last} source={source} gateEnforce={gateEnforce} indicators={view.indicators} />}
            <ModeBook book={book} day={shownDay?.day ?? null} error={shownDay?.error} busy={busy} plan={false}
              source={source} gateEnforce={gateEnforce} indicators={view.indicators}
              onDate={(d) => { chooseDay(d); timeline.current?.scrollIntoView({ block: "start" }); }}
              onRefresh={(full) => mode.example ? void sync() : void act(() => tacticsApi.modeBookRefresh(mode.id, full))} />
          </details>}
        </div> : <Panel title={<span className="inline-flex items-center gap-2">模拟账本与次日计划<SimTag /></span>}>
          <p className="text-caption text-2">{mode.example ? view.examples_updating ? "正在生成示例账本，完成后自动更新。" : "本机行情就绪后，示例从最近 20 个交易日开始回放，随后按日更新。" : "点模式名称旁的「开始每日模拟」，确认开始日期和本金。每天收盘后可查看模拟持仓、成交与次日计划。"}</p>
        </Panel>}
        <p className="text-micro text-3">{MODE_FOOTNOTE}。</p>
        </>}
        {page==="rules" && <>
        <div className="space-y-3">
          <ModeRules mode={mode} record={record?.runId === lastRunId ? record.record : null} busy={busy} onEdit={mode.example ? undefined : ()=>editMode()} />
          {!wantDate && <ModeGatePanel mode={mode} refreshKey={view.panel?.last ?? ""} indicators={view.indicators} />}
        </div>
        <details className="md-fold"><summary>逐条核对战法规则</summary>
          <ModeTactics key={"rules-" + mode.id} view={view} mode={mode} inspect={inspect} />
        </details>
        </>}
        {coverage}
      </> : <ModesStart onNew={startNew} />}
      {view.trash && view.trash.modes.length > 0 && (
        <section className="panel min-w-0" aria-label="模式回收区">
          <TrashList kind="模式" items={view.trash.modes} days={view.trash.days} busy={busy}
            onRestore={(id) => void act(() => tacticsApi.modeRestore(id)).then((r) => { if (r) { setFilter("mine"); choose(id); } })}
            onPurge={(id) => void act(() => tacticsApi.modePurge(id))} />
        </section>
      )}
    </div>
  );
  return <>
    {editing ? <ModeEditor fromTactic={editing.fromTactic} addedTactic={editing.addedTactic}
        desk={{view,firstToggle:editing.firstToggle,render:board,inspect,open,expanded:editing.expand,overlay:!!action || library}}
        onRunOnly={editing.id && editing.id===mode?.id ? async next=>{
          setSettings(next); setEditing(null); patch({pane:"history"}); await startRun(next);
        } : undefined}
        settings={editing.importedSettings ?? settings} panel={view.panel} hide={hide} key={`${editing.id}@${editing.version}`} title={editing.title} version={editing.version} initial={editing.initial} booking={editing.booking}
        indicators={view.indicators} tactics={view.tactics} presets={view.presets} gateDefault={view.open_gate_default ?? null} onSave={save} onClose={() => setEditing(null)} />
      : board(isMinute ? minuteContent : left,current,ref=>mode && !mode.example ? editMode(ref) : draftFrom(mode ?? undefined,ref),busy)}
  </>;
}

/** 没有自建战法也可以直接用预设开始。 */
export function ModesStart({ onNew }: { onNew: () => void }) {
  const steps = [
    { title: "选一条战法", text: "直接用预设，或选自己保存的战法。确认最多投入多少资金、同时持有几只，就能保存模式。" },
    { title: "回测历史表现", text: "设置一笔模拟资金，看看过去能成交几笔、账户盈亏多少、最大回撤是多少。" },
    { title: "按需启用记账", text: "启用后，程序每日收盘更新模拟账本和下一交易日的候选。不会真实下单。" },
  ];
  return (
    <div className="panel p-5">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="mr-auto text-title font-semibold text-1">创建第一个模拟账户</h2>
        <Button variant="primary" size="sm" onClick={onNew}>新建模式</Button>
      </div>
      <ol className="mt-4 grid gap-4 border-t border-line pt-4 sm:grid-cols-3">
        {steps.map((s, i) => (
          <li key={s.title} className="min-w-0">
            <span className="num text-caption text-3">{String(i + 1).padStart(2, "0")}</span>
            <strong className="mt-1 block text-body font-medium text-1">{s.title}</strong>
            <span className="mt-1 block text-caption leading-5 text-2">{s.text}</span>
          </li>
        ))}
      </ol>
      <p className="mt-4 text-micro text-3">{MODE_FOOTNOTE}。</p>
    </div>
  );
}
