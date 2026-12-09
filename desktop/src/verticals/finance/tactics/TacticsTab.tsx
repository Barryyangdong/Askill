/**
 * 「模式 → 战法库」：左边战法库，右边详情，编辑器是右侧抽屉。
 * 这里只管取数和动作；回测在服务端后台跑，开始后隔一会儿问一次，跑完刷新。
 * 战法和回测样本不登记给 AI（这个目录不引用页面上下文登记）。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { storageGet, storageSet } from "@/lib/storage";
import { DEFAULT_RUN_SETTINGS, tacticsApi, type PanelUpdating, type RunSettings, type RunSummary, type TacticAst, type TacticError, type TacticsView } from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { TacticDetail, type DetailTarget } from "./Detail";
import { TacticEditor } from "./Editor";
import { TacticLibrary, type LibraryTab, type Selection } from "./Library";
import { emptyTactic } from "./editorModel";
import { parseSettings } from "./settingsModel";
import { fetchTacticsView, useSharedTacticsView } from "./tacticsViewQuery";

const SETTINGS_KEY = "tactics-run-settings";
const POLL_MS = 1500;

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
  const first: Selection = tab === "mine" ? (view.tactics[0] ? { kind: "mine", id: view.tactics[0].id } : null) : (view.presets[0] ? { kind: "preset", id: view.presets[0].id } : null);
  return { tab, selected: first };
}

export function targetOf(view: TacticsView, selected: Selection): DetailTarget | null {
  if (!selected) return null;
  if (selected.kind === "mine") { const tactic = view.tactics.find((t) => t.id === selected.id); return tactic ? { kind: "mine", tactic } : null; }
  const preset = view.presets.find((p) => p.id === selected.id);
  return preset ? { kind: "preset", preset } : null;
}

type Editing = { id: string | null; version: number; initial: TacticAst; title: string };

export function TacticsTab() {
  const [view, setView, client] = useSharedTacticsView();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [params, setParams] = useSearchParams();
  const [settings, setSettingsState] = useState<RunSettings>(() => parseSettings(storageGet(SETTINGS_KEY), DEFAULT_RUN_SETTINGS));
  const [editing, setEditing] = useState<Editing | null>(null);
  const [notice, setNotice] = useState<{ id: string; node: ReactNode } | null>(null);
  const [history, setHistory] = useState<{ key: string; runs: RunSummary[]; error?: string } | null>(null);
  const [version, setVersion] = useState<{ id: string; v: number } | null>(null);
  const [polling, setPolling] = useState<string[]>([]);
  const [panelRefused, setPanelRefused] = useState<{ reason: string; remedy: string } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const load = useCallback(async () => {
    try { const v = await fetchTacticsView(client); if (alive.current) { setView(v); setError(""); setPolling((p) => [...new Set([...p, ...v.running.map((r) => r.run_id)])]); } }
    catch (e) { if (alive.current) setError(e instanceof Error ? e.message : "战法没读到"); }
  }, [client, setView]);
  useEffect(() => { void load(); }, [load]);

  // 在跑的回测：隔一会儿问一次，跑完（或没跑成）就刷新整页数据
  useEffect(() => {
    if (!polling.length) return;
    const timer = setTimeout(async () => {
      const still: string[] = [];
      for (const id of polling) {
        try { if ((await tacticsApi.runGet(id)).status === "running") still.push(id); } catch { /* 记录没了就不再问 */ }
      }
      if (!alive.current) return;
      if (still.length !== polling.length) { await load(); setHistory(null); }
      setPolling(still);
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [polling, load]);

  // 地址带 new=1（旧「条件筛选」的地址跳过来、⌘K「新建战法」）：读到战法库后打开新建编辑器，再把 new 从地址里去掉，刷新不会再开一次
  const wantsNew = params.get("new") === "1";
  useEffect(() => {
    if (!view || !wantsNew) return;
    setEditing((e) => e ?? { id: null, version: 0, initial: emptyTactic(), title: "新增战法" });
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
      ? <p role="alert" className="text-body text-2"><Notice tone="error" as="span">战法没读到：{error}</Notice> <button type="button" className="ml-2 underline" onClick={() => void load()}>再读一次</button></p>
      : <div className="panel space-y-2 p-4"><p role="status" className="text-caption text-3">正在读取战法…</p><div className="skeleton h-4 w-2/3" /><div className="skeleton h-4 w-1/2" /></div>;
  }

  const { tab, selected } = resolveSelection(view, params);
  const target = targetOf(view, selected);
  const ownerKey = selected ? `${selected.kind}:${selected.id}` : "";
  const isRunning = !!selected && view.running.some((r) => (r.owner.kind === "tactic" ? "mine" : "preset") === selected.kind && r.owner.id === selected.id);

  const select = (s: NonNullable<Selection>) => { setHistory(null); patch(s.kind === "mine" ? { tactic: s.id, preset: null, lib: "mine" } : { preset: s.id, tactic: null, lib: "preset" }); };
  const startRun = async () => {
    if (!target) return;
    setError("");
    try {
      const shownVersion = target.kind === "mine" && version?.id === target.tactic.id ? version.v : undefined;
      const r = await tacticsApi.run(target.kind === "mine" ? { tactic_id: target.tactic.id, ...(shownVersion ? { version: shownVersion } : {}) } : { preset: target.preset.id }, settings);
      setNotice(null);
      setPolling((p) => [...p, r.run_id]);
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "回测没开始"); }
  };
  // 取消正在跑的这次：服务端停掉进程、把记录写成「已取消」，不留半截统计
  const cancelRun = async () => {
    if (!target || !selected) return;
    const last = target.kind === "mine" ? target.tactic.last_run : target.preset.last_run;
    const runId = view.running.find((r) => (r.owner.kind === "tactic" ? "mine" : "preset") === selected.kind && r.owner.id === selected.id)?.run_id ?? (last?.status === "running" ? last.run_id : null);
    if (!runId) return;
    setCancelling(true); setError("");
    try { const r = await tacticsApi.runCancel(runId); if (alive.current) { setView(r.view); setHistory(null); } }
    catch (e) { if (alive.current) setError(`没取消成：${e instanceof Error ? e.message : "原因不明"}`); }
    finally { if (alive.current) setCancelling(false); }
  };
  const toggleHistory = async () => {
    if (!target) return;
    if (history?.key === ownerKey) { setHistory(null); return; }
    try {
      const r = await tacticsApi.runs(target.kind === "mine" ? { tactic_id: target.tactic.id } : { preset: target.preset.id });
      setHistory({ key: ownerKey, runs: r.runs });
    } catch (e) { setHistory({ key: ownerKey, runs: [], error: e instanceof Error ? e.message : "历史回测没读到" }); }
  };
  const save = async (tactic: TacticAst): Promise<TacticError[]> => {
    if (!editing) return [];
    const r = await tacticsApi.save({ ...(editing.id ? { id: editing.id } : {}), base_version: editing.version, tactic });
    if (!r.ok) return r.errors;
    setView(r.view); setEditing(null); setVersion(null); setHistory(null);
    setNotice({ id: r.id, node: <Notice role="status">已保存为 v{r.version}。规则变了，要重新回测。</Notice> });
    patch({ tactic: r.id, preset: null, lib: "mine" });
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
      {error && <p role="alert" className="mb-2 text-caption text-2"><Notice tone="error" as="span">{error}</Notice></p>}
      {view.errors.length > 0 && <div className="mb-2 space-y-1 text-caption text-2">{view.errors.map((e) => <Notice key={e}>{e}</Notice>)}</div>}
      <div className="grid items-start gap-2 lg:grid-cols-[20rem_minmax(0,1fr)]">
        <TacticLibrary view={view} tab={tab} selected={selected} busy={busy}
          onTab={(t) => { setHistory(null); patch({ lib: t, tactic: null, preset: null }); }}
          onSelect={select}
          onNew={() => setEditing({ id: null, version: 0, initial: emptyTactic(), title: "新增战法" })}
          onMove={move} onReorder={(ids) => void act(() => tacticsApi.reorder(ids))}
          onToggle={(id, enabled) => void act(() => tacticsApi.toggle(id, enabled))}
          onDelete={(id) => void act(() => tacticsApi.remove(id)).then((r) => { if (r) patch({ tactic: null }); })}
          onRestore={(id) => void act(() => tacticsApi.restore(id)).then((r) => { if (r) patch({ tactic: id, preset: null, lib: "mine" }); })}
          onPurge={(id) => void act(() => tacticsApi.purge(id))} />
        {target ? (
          <TacticDetail target={target} view={view} settings={settings} running={isRunning} busy={busy}
            notice={target.kind === "mine" && notice?.id === target.tactic.id ? notice.node : undefined}
            history={history?.key === ownerKey ? history.runs : null} historyError={history?.key === ownerKey ? history.error : undefined}
            version={target.kind === "mine" && version?.id === target.tactic.id ? version.v : undefined}
            onVersion={(v) => target.kind === "mine" && setVersion({ id: target.tactic.id, v })}
            onSettings={setSettings} onRun={() => void startRun()} onCancel={() => void cancelRun()} cancelling={cancelling}
            onEdit={() => { if (target.kind === "mine") { const latest = target.tactic.versions.at(-1)!; setEditing({ id: target.tactic.id, version: target.tactic.version, initial: latest.tactic, title: `编辑 · ${target.tactic.name}` }); } }}
            onClone={() => { if (target.kind === "preset") void act(() => tacticsApi.clonePreset(target.preset.id)).then((r) => { if (r) { setNotice({ id: r.id, node: <Notice role="status">已另存为我的战法，可以改了。</Notice> }); patch({ tactic: r.id, preset: null, lib: "mine" }); } }); }}
            onToggle={(enabled) => { if (target.kind === "mine") void act(() => tacticsApi.toggle(target.tactic.id, enabled)); }}
            onHistory={() => void toggleHistory()}
            panelRefused={panelRefused}
            onPanelUpdate={() => void act(() => tacticsApi.panelUpdate()).then((r) => setPanelRefused(r?.refused ?? null))} />
        ) : (
          <div className="panel p-6">
            <p className="text-body text-2">{tab === "mine" ? "左边还没有自己的战法。" : "预设没读到。"}</p>
            <p className="mt-1 text-caption text-3">战法是一条可回测的买卖规则：分层写选股条件，定卖点和持有天数，程序按规则算历史样本的统计。</p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button variant="primary" size="sm" onClick={() => setEditing({ id: null, version: 0, initial: emptyTactic(), title: "新增战法" })}>新增战法</Button>
              <Link className="text-caption text-2 underline underline-offset-2 hover:text-1" to="/modes/tactics?lib=preset">看预设</Link>
            </div>
          </div>
        )}
      </div>
      {editing && <TacticEditor key={`${editing.id}@${editing.version}`} title={editing.title} version={editing.version} initial={editing.initial} indicators={view.indicators} templates={view.buy_group_templates} onSave={save} onClose={() => setEditing(null)} />}
    </div>
  );
}
