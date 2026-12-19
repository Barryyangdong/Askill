/**
 * 「模式 → 战法库」：左边战法库，右边详情，编辑器是右侧抽屉。
 * 这里只管取数和动作；回测在服务端后台跑，开始后隔一会儿问一次，跑完刷新。
 * 战法和回测样本不登记给 AI（这个目录不引用页面上下文登记）。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";

import { storageGet, storageSet } from "@/lib/storage";
import { labApi } from "@/lib/tacticLab";
import { DEFAULT_RUN_SETTINGS, tacticsApi, type PanelUpdating, type RunOwner, type RunSettings, type RunSummary, type TacticAst, type TacticError, type TacticsView } from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { TacticDetail, type DetailTarget } from "./Detail";
import { RunDesk, RunObserver, sameVersion, type ResultTarget, type Running } from "./runDesk";
import { TacticEditor } from "./Editor";
import { ModeReturn, SourceMode, modeHome } from "./ModeReturn";
import { reportTarget } from "./studio";
import { firstPreset, TacticLibrary, type LibraryTab, type Selection } from "./Library";
import { emptyTactic } from "./editorModel";
import { parseSettings } from "./settingsModel";
import { fetchTacticsView, useSharedTacticsView } from "./tacticsViewQuery";

const SETTINGS_KEY = "tactics-run-settings";

/** 面板在补时多久看一次：补到最近交易日 4 秒一次；回补历史、推断出来的 20 秒一次 */
export function panelPollMs(up: PanelUpdating): number {
  return up.action === "update" && !up.inferred ? 4000 : 20000;
}

/** 地址栏和数据一起决定现在看哪条：地址里指名的优先，其次我的第一条，再次预设第一条 */
export function resolveSelection(view: TacticsView, params: URLSearchParams): { tab: LibraryTab; selected: Selection } {
  const rule = params.get("rule");
  const tactic = params.get("tactic") ?? (rule ? view.migrated_rules?.[rule] ?? null : null), preset = params.get("preset"), lib = params.get("lib");
  if (tactic && view.tactics.some((t) => t.id === tactic)) return { tab: "mine", selected: { kind: "mine", id: tactic } };
  if (preset && view.presets.some((p) => p.id === preset)) return { tab: "preset", selected: { kind: "preset", id: preset } };
  const tab: LibraryTab = lib === "preset" || lib === "mine" ? lib : view.tactics.length ? "mine" : "preset";
  const featured = firstPreset(view.presets);
  const first: Selection = tab === "mine" ? (view.tactics[0] ? { kind: "mine", id: view.tactics[0].id } : null) : (featured ? { kind: "preset", id: featured.id } : null);
  return { tab, selected: first };
}

export function targetOf(view: TacticsView, selected: Selection): DetailTarget | null {
  if (!selected) return null;
  if (selected.kind === "mine") { const tactic = view.tactics.find((t) => t.id === selected.id); return tactic ? { kind: "mine", tactic } : null; }
  const preset = view.presets.find((p) => p.id === selected.id);
  return preset ? { kind: "preset", preset } : null;
}

type Editing = { id: string | null; version: number; initial: TacticAst; title: string; create?: boolean };
const freshDraft = (): Editing => ({ id: null, version: 0, initial: emptyTactic(), title: "新增战法", create: true });

export function TacticsTab() {
  const [view, setView, client] = useSharedTacticsView();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [params, setParams] = useSearchParams();
  const [focus, setFocus] = useState<ResultTarget | null>(null);
  const [rulesOnly, setRulesOnly] = useState(false);
  const [opening, setOpening] = useState<RunOwner | null>(null);
  const [retry, setRetry] = useState<Set<string>>(() => new Set());
  const submitting = useRef(false);
  const { key: routeKey } = useLocation();
  const currentRoute = useRef(routeKey);
  useEffect(() => { currentRoute.current = routeKey; }, [routeKey]);
  const [settings, setSettingsState] = useState<RunSettings>(() => parseSettings(storageGet(SETTINGS_KEY), { ...DEFAULT_RUN_SETTINGS, range: { months:12 } }));
  const [editing, setEditing] = useState<Editing | null>(null);
  const [notice, setNotice] = useState<{ id: string; node: ReactNode } | null>(null);
  const [history, setHistory] = useState<{ key: string; runs: RunSummary[]; error?: string } | null>(null);
  const [polling, setPolling] = useState<Running[]>([]);
  const [panelRefused, setPanelRefused] = useState<{ reason: string; remedy: string } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const load = useCallback(async () => {
    try { const v = await fetchTacticsView(client); if (alive.current) { setView(v); setError(""); setPolling(p => [...p, ...v.running.filter(r => !p.some(old => old.run_id === r.run_id))]); } }
    catch (e) { if (alive.current) setError(e instanceof Error ? e.message : "战法没读到"); }
  }, [client, setView]);
  useEffect(() => { void load(); }, [load]);

  // 地址带 new=1（旧「条件筛选」的地址跳过来、⌘K「新建战法」）：读到战法库后打开新建编辑器，再把 new 从地址里去掉，刷新不会再开一次
  const wantsNew = params.get("new") === "1";
  useEffect(() => {
    if (!view || !wantsNew) return;
    setEditing((e) => e ?? freshDraft());
    setParams((previous) => { const next = new URLSearchParams(previous); next.delete("new"); return next; }, { replace: true });
  }, [view, wantsNew, setParams]);

  // 面板在补：隔一会儿看一次补完没有。补到最近交易日几十秒就完；回补历史要很久，问得稀一点
  useEffect(() => {
    const up = view?.panel?.updating;
    if (!up) return;
    const timer = setTimeout(() => void load(), panelPollMs(up));
    return () => clearTimeout(timer);
  }, [view, load]);

  const setSettings = (s: RunSettings) => { setSettingsState(s); storageSet(SETTINGS_KEY, JSON.stringify(s)); };
  const patch = (set: Record<string, string | null>) => setParams((previous) => {
    const next = new URLSearchParams(previous);
    if ("tactic" in set || "preset" in set) next.delete("version");
    for (const [k, v] of Object.entries(set)) { if (v === null) next.delete(k); else next.set(k, v); }
    return next;
  }, { replace: true });
  const act = async <T extends { view: TacticsView }>(run: () => Promise<T>): Promise<T | null> => {
    setBusy(true); setError("");
    try { const r = await run(); if (alive.current) setView(r.view); return r; }
    catch (e) { if (alive.current) setError(e instanceof Error ? e.message : "没做成"); return null; }
    finally { if (alive.current) setBusy(false); }
  };

  const startNew = () => setEditing(freshDraft());
  const updatePanel = () => void act(() => tacticsApi.panelUpdate()).then((r) => setPanelRefused(r?.refused ?? null));

  if (!view) {
    return error
      ? <p role="alert" className="text-body text-2"><Notice tone="error" as="span">战法没读到：{error}</Notice> <button type="button" className="ml-2 underline" onClick={() => void load()}>再读一次</button></p>
      : <div className="panel space-y-2 p-4"><p role="status" className="text-caption text-3">正在读取战法…</p><div className="skeleton h-4 w-2/3" /><div className="skeleton h-4 w-1/2" /></div>;
  }

  const fromMode = [...view.modes ?? [], ...view.examples ?? []].find(m=>m.id===params.get("fromMode"));
  const { tab, selected } = resolveSelection(view, params);
  const target = targetOf(view, selected);
  const ownerKey = selected ? `${selected.kind}:${selected.id}` : "";
  const missingTactic = params.has("version") && !!params.get("tactic") && (target?.kind !== "mine" || params.get("tactic") !== target.tactic.id);
  const requestedVersion = params.get("tactic") === selected?.id ? params.get("version") : null;
  const activeVersion = target?.kind === "mine"
    ? target.tactic.versions.find(v => String(v.version) === (requestedVersion ?? String(target.tactic.version)))
    : undefined;
  const missingVersion = missingTactic || (target?.kind === "mine" && !activeVersion);
  const owner: RunOwner | null = !target || missingVersion ? null : target.kind === "mine"
    ? { kind:"tactic", id:target.tactic.id, version:activeVersion!.version }
    : { kind:"preset", id:target.preset.id, version:null };
  const activeRun = owner ? polling.find(r => sameVersion(r.owner,owner)) : undefined;
  const selectedReport = focus && owner && sameVersion(focus.owner,owner) ? focus : null;
  const track = (id:string, source:RunOwner) => {
    const job = { run_id:id, owner:source, started_at:new Date().toISOString() };
    setPolling(list => list.some(j => j.run_id===id) ? list : [...list,job]);
  };
  const open = (id:string, options: {version?:number|null; samples?:boolean; started?:boolean} = {}) => {
    if (!owner || !alive.current) return;
    const source = owner.kind === "tactic" && options.version != null ? {...owner,version:options.version} : owner;
    if (options.started) track(id,source);
    if (currentRoute.current !== routeKey) return;
    if (source.version!==owner.version) patch({tactic:source.id,version:String(source.version)});
    setHistory(null);
    setRulesOnly(false);
    setFocus(old => old?.id===id && sameVersion(old.owner,source) && !options.samples && !old.samples
      ? old : {id,owner:source,samples:options.samples});
  };
  const observers = polling.map(job => <RunObserver key={job.run_id} job={job}
    network={offline => setRetry(prev => { const next = new Set(prev); if(offline) next.add(job.run_id); else next.delete(job.run_id); return next; })}
    finish={runs => {
      setPolling(p => p.filter(x => x.run_id !== job.run_id));
      const key = (job.owner.kind === "tactic" ? "mine:" : "preset:") + job.owner.id;
      setHistory(h => h?.key===key ? {key,runs} : h);
      void load();
    }} />);
  const select = (s: NonNullable<Selection>) => { setHistory(null); patch(s.kind === "mine" ? { tactic: s.id, preset: null, lib: "mine" } : { preset: s.id, tactic: null, lib: "preset" }); };
  const startRun = async () => {
    if (!target || !owner || busy || activeRun || submitting.current) return;
    submitting.current = true;
    setBusy(true); setError(""); setOpening(owner); setHistory(null);
    try {
      const r = await tacticsApi.run(owner.kind==="tactic" ? {tactic_id:owner.id,version:owner.version} : {preset:owner.id}, settings);
      open(r.run_id,{started:r.status==="running"});
    } catch (e) {
      if (alive.current) {
        // 提交回包丢失时先读已有任务，绝不自动重提。
        await load();
        if (currentRoute.current===routeKey) setError(e instanceof Error ? e.message : "请先刷新回测状态再重试");
      }
    } finally {
      submitting.current = false;
      if (alive.current) { setBusy(false); setOpening(null); }
    }
  };
  // 取消正在跑的这次：服务端停掉进程、把记录写成「已取消」，不留半截统计
  const cancelRun = async () => {
    if (!target || !selected) return;
    const last = target.kind === "mine" ? target.tactic.last_run : target.preset.last_run;
    const runId = activeRun?.run_id ?? (last?.status === "running" && (last.owner.kind === "preset" || last.owner.version === activeVersion?.version) ? last.run_id : null);
    if (!runId) return;
    setCancelling(true); setError("");
    try { const r = await tacticsApi.runCancel(runId); if (alive.current) { setView(r.view); setHistory(null); } }
    catch (e) { if (alive.current) setError(`没取消成：${e instanceof Error ? e.message : "原因不明"}`); }
    finally { if (alive.current) setCancelling(false); }
  };
  const toggleHistory = async () => {
    if (!target) return;
    if (history?.key === ownerKey && !history.error) { setHistory(null); return; }
    try {
      const r = await tacticsApi.runs(target.kind === "mine" ? { tactic_id: target.tactic.id } : { preset: target.preset.id });
      if (currentRoute.current===routeKey) setHistory({ key: ownerKey, runs: r.runs });
    } catch (e) { if (currentRoute.current===routeKey) setHistory({ key: ownerKey, runs: [], error: e instanceof Error ? e.message : "历史回测没读到" }); }
  };
  const save = async (tactic: TacticAst, draft: RunSettings, runNow: boolean): Promise<TacticError[]> => {
    if (!editing) return [];
    const r = await tacticsApi.save({ ...(editing.id ? { id: editing.id } : {}), base_version: editing.version, tactic });
    if (!r.ok) return r.errors;
    // 保存和申请回测是两步。第二步失败也要切到刚存好的版本，避免重复保存或误跑原战法。
    const source = { kind: "tactic" as const, id: r.id, version: r.version };
    const target = { tactic_id: r.id, version: r.version };
    let job: Awaited<ReturnType<typeof tacticsApi.run>> | undefined;
    let reason = "";
    if (runNow) {
      try {
        const check = await labApi.preflight(target, draft);
        if (check.ready) job = await tacticsApi.run(target, draft);
        else reason = check.blockers.join("。") || "回测数据暂不可用。";
      } catch (e) { reason = e instanceof Error ? e.message : "请刷新并核对回测状态。"; }
    }
    if (!alive.current) return [];
    setEditing(null);
    if (job?.status === "running") track(job.run_id, source);
    if (currentRoute.current !== routeKey) { void load(); return []; }
    setView(r.view); setSettings(draft); setHistory(null); setRulesOnly(false); setError("");
    setFocus(job ? { id: job.run_id, owner: source } : null);
    setNotice(job ? null : { id: r.id, node: <Notice role="status">战法已保存为 v{r.version}。{reason
      ? `未确认回测已启动。${reason} 请先核对回测状态，无需重复保存。`
      : "点「验证战法」看历史结果，或用这条规则模拟资金。"}</Notice> });
    patch({ tactic: r.id, version: String(r.version), preset: null, lib: "mine" });
    if (reason) void load();
    return [];
  };
  const move = (id: string, delta: -1 | 1) => {
    const ids = view.tactics.map((t) => t.id);
    const i = ids.indexOf(id), j = i + delta;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    void act(() => tacticsApi.reorder(ids));
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-caption text-2">
        <Link className="text-accent hover:underline" to={modeHome(fromMode)}>← {fromMode ? fromMode.name : "交易模式"}</Link>
        <span> / </span>
        <span>{fromMode && !fromMode.example ? "选好战法后，点「加入」预览新组合，保存后生效。" : "选战法 → 验证历史表现 → 用模拟资金建模式"}</span>
      </div>
      {observers}
      {error && <p role="alert" className="mb-2 text-caption text-2"><Notice tone="error" as="span">{error}</Notice></p>}
      {view.errors.length > 0 && <div className="mb-2 space-y-1 text-caption text-2">{view.errors.map((e) => <Notice key={e}>{e}</Notice>)}</div>}
      <div className="grid items-start gap-2 lg:grid-cols-[20rem_minmax(0,1fr)]">
        <TacticLibrary withDetail={Boolean(target)} view={{...view, running: polling}} tab={tab} selected={missingTactic ? null : selected} busy={busy}
          onTab={(t) => { setHistory(null); patch({ lib: t, tactic: null, preset: null }); }}
          onSelect={select}
          onNew={startNew}
          onMove={move} onReorder={(ids) => void act(() => tacticsApi.reorder(ids))}
          onToggle={(id, enabled) => void act(() => tacticsApi.toggle(id, enabled))}
          onDelete={(id) => void act(() => tacticsApi.remove(id)).then((r) => { if (r) patch({ tactic: null }); })}
          onRestore={(id) => void act(() => tacticsApi.restore(id)).then((r) => { if (r) patch({ tactic: id, preset: null, lib: "mine" }); })}
          onPurge={(id) => void act(() => tacticsApi.purge(id))} />
        {missingVersion && <div className="space-y-3">
          <Notice>找不到这个版本，无法核对规则和回测。</Notice>
          {missingTactic
            ? <Button size="sm" onClick={() => patch({ tactic: null, version: null })}>回战法库</Button>
            : <Button size="sm" onClick={() => patch({ version: null })}>查看最新版</Button>}
        </div>}
        {target && !missingVersion && (
          <SourceMode.Provider value={fromMode}>
          <RunDesk.Provider value={{
            focus:selectedReport, collapsed:rulesOnly, live:activeRun, opening:!!owner && !!opening && sameVersion(owner,opening),
            open, retrying:!!activeRun && retry.has(activeRun.run_id), rules:()=>{ setRulesOnly(true); setHistory(null); }
          }}>
          <TacticDetail key={target.kind === "preset" ? target.preset.id : target.tactic.id+"@"+(activeVersion?.version ?? target.tactic.version)} target={target} view={view} settings={settings}
            modeAction={fromMode && owner ? <ModeReturn target={reportTarget({owner})} settings={settings}/> : undefined} running={!!activeRun} busy={busy}
            notice={target.kind === "mine" && !activeRun && !selectedReport && activeVersion?.version === target.tactic.version && notice?.id === target.tactic.id ? notice.node : undefined}
            history={history?.key === ownerKey ? history.runs : null} historyError={history?.key === ownerKey ? history.error : undefined}
            version={activeVersion?.version}
            onVersion={(v) => target.kind === "mine" && patch({ tactic: target.tactic.id, version: String(v) })}
            onSettings={setSettings} onRun={() => void startRun()} onCancel={() => void cancelRun()} cancelling={cancelling}
            onEdit={() => {
              if (target.kind !== "mine" || !activeVersion) return;
              if (activeVersion.version !== target.tactic.version) {
                setEditing({ id: null, version: 0, initial: { ...activeVersion.tactic, name: `${activeVersion.name} v${activeVersion.version}` }, title: `另存 · ${activeVersion.name} v${activeVersion.version}` });
              } else {
                setEditing({ id: target.tactic.id, version: target.tactic.version, initial: activeVersion.tactic, title: `编辑 · ${target.tactic.name}` });
              }
            }}
            onVariant={initial=>setEditing({ id:null, version:0, initial, title:"规则变体 · 另存为新战法" })}
            onClone={() => {
              if (target.kind === "preset") void act(() => tacticsApi.clonePreset(target.preset.id)).then((r) => { if (r) { setNotice({ id: r.id, node: <Notice role="status">已另存为我的战法，可以改了。</Notice> }); patch({ tactic: r.id, preset: null, lib: "mine" }); } });
            }}
            onToggle={(enabled) => { if (target.kind === "mine") void act(() => tacticsApi.toggle(target.tactic.id, enabled)); }}
            onHistory={() => void toggleHistory()}
            panelRefused={panelRefused}
            onPanelUpdate={updatePanel} />
          </RunDesk.Provider>
          </SourceMode.Provider>
        )}
        {!target && !missingVersion && (
          <div className="panel p-6">
            <p className="text-body text-2">{tab === "mine" ? "左边还没有自己的战法。" : "预设没读到。"}</p>
            <p className="mt-1 text-caption text-3">可以先试用预设，再改成自己的选股和买卖规则。</p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button variant="primary" size="sm" onClick={startNew}>新增战法</Button>
              <Link className="text-caption text-2 underline underline-offset-2 hover:text-1" to={"/modes/tactics?lib=preset"+(fromMode ? "&fromMode="+encodeURIComponent(fromMode.id) : "")}>看预设</Link>
            </div>
          </div>
        )}
      </div>
      {editing && <TacticEditor settings={settings} panel={view.panel} key={`${editing.id}@${editing.version}`} title={editing.title} version={editing.version} initial={editing.initial}
        indicators={view.indicators} presets={editing.create ? view.presets : undefined} templates={view.buy_group_templates} onSave={save} onClose={() => setEditing(null)} />}
    </div>
  );
}
