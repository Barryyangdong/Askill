/** 卡片的操作只改变战法。模式草稿由左侧持有，查看完整报告另开标签。 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, Copy, Pencil, Play, Trash2, X } from "lucide-react";
import { isImeComposing } from "../../../core/lib/hotkeys";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import {
  TACTIC_FOOTNOTE, rangeLabel, tacticsApi,
  type RunOwner, type RunSummary, type StrategyRef, type TacticAst, type TacticsView, type TodayResult,
} from "@/lib/tactics";
import { runBlocker } from "./CreationRun";
import { RunSettingsForm, detailCells } from "./Detail";
import { TacticEditor } from "./Editor";
import { emptyTactic } from "./editorModel";
import { Preflight, usePreflight } from "./Preflight";
import { RuleFlow, splitRuleText, versionRules } from "./RuleFlow";
import { Progress, RunObserver, sameVersion } from "./runDesk";
import { reportTarget, useResearch, why } from "./studio";
import { presetResult, TacticHistory } from "./TacticHistory";
import { readTacticSettings, rememberTacticSettings, saveTacticDraft } from "./tacticSubmission";
import { When } from "./When";
import { refKey } from "./modeModel";
import { versionProblem } from "./TacticDeck";
import { tacticVerdict } from "./runVerdict";
import { VerdictBlock } from "./VerdictBlock";
import { TodayPicks } from "./TodayPicks";
import "./deckActions.css";

export type DeckAction = { kind: "new" } | { kind: "inspect" | "run" | "edit"; ref: StrategyRef };
type Props = {
  action: DeckAction;
  view: TacticsView;
  hide?: boolean;
  onView: (view: TacticsView) => void;
  onSaved: (ref: StrategyRef) => void;
  onClose: () => void;
  origin?: string;
  context?: string;
  selected?: string[];
  addLabel?: string;
  onAdd?: (ref: StrategyRef) => void;
};

type Draft = { initial: TacticAst; id: string | null; version: number; title: string; blank?: boolean };
type Page = "inspect" | "run" | "history";

function lookup(view: TacticsView, ref: StrategyRef | null) {
  const mine = ref?.kind === "tactic" ? view.tactics.find(t => t.id === ref.id) : undefined;
  const version = ref?.kind === "tactic" ? mine?.versions.find(v => v.version === ref.version) : undefined;
  const preset = ref?.kind === "preset" ? view.presets.find(p => p.id === ref.id) : undefined;
  const ast = version?.tactic ?? preset?.tactic;
  if (!ast || !ref) return null;
  const owner: RunOwner = ref.kind === "tactic" ? ref : { ...ref, version: null };
  const latest = (mine ?? preset)?.last_run;
  const current = mine && version && mine.version === version.version;
  const label = version ? "v" + version.version : preset?.archived ? "旧版预设" : "预设";
  const copy: Draft = {
    id: null, version: 0, initial: { ...ast, name: ast.name.slice(0, 32) + " · 副本" }, title: "另存为我的战法",
  };
  const edit = current ? { id: mine.id, version: mine.version, initial: ast, title: "编辑 · " + ast.name } : copy;
  return { ast, mine, version, preset, current, owner, label, copy, edit,
    last: latest && sameVersion(latest.owner, owner) ? latest : null };
}

function Result({ run, latest, origin }: { run: RunSummary; latest?: boolean; origin?: string }) {
  const scope = run.forward ? "前向验证" : run.provenance?.execution ?? run.settings.execution;
  const method = scope === "explore" ? "历史探索" : scope === "strict" ? "严格执行" : scope ?? "旧版口径";
  const report = "/modes/report/" + encodeURIComponent(run.run_id) + (origin ? "?" + origin : "");
  // 小结只跟在最近一次后面；历史列表里一排十几条，各带一段话反而看不清
  const verdict = latest ? tacticVerdict(run) : null;
  return <section className="deck-result" aria-label="战法回测结果">
    <header><strong>{latest ? "我的最近回测" : run.name}</strong><span>{run.owner.kind === "tactic" ? "v" + run.owner.version : "预设"} · {method}</span>
      <When iso={run.started_at} zone />
      {run.status === "done" && <a target="_blank" rel="noopener noreferrer" className="ts-link"
        href={report}>完整报告 <ArrowUpRight size={14} /></a>}</header>
    <p>{run.range ? run.range.start + " 至 " + run.range.end : rangeLabel(run.settings.range)}</p>
    {run.status === "done" && run.stats ? <>
      <dl className="num">{detailCells(run).map(c =>
        <div key={c.label}><dt>{c.label}</dt><dd className={c.tone}>{c.value}</dd></div>)}</dl>
      {verdict ? <VerdictBlock verdict={verdict}>
        <a target="_blank" rel="noopener noreferrer" href={report + "#tactic-samples"}>逐笔样本 <ArrowUpRight size={13} /></a>
      </VerdictBlock> : run.stats.low_sample && <p className="text-warn">{run.stats.low_sample_reason || "平仓样本少，结果可能波动较大"}</p>}
    </> : <p role="status">{run.status === "cancelled" ? "回测已取消" : run.status === "running" ? "正在回测"
      : run.refused ? [run.refused.reason, run.refused.remedy].join(" ") : run.error || "没有可用的回测结果"}</p>}
  </section>;
}

// 编辑器的条件选择器会在 body 下绘制浮层。保留该浮层的键盘管理，避免原生 dialog 把它锁在外面。
function EditorFocus({ children }: { children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const prior = document.activeElement;
    root.current?.querySelector<HTMLElement>(".tc-drawer-head button")?.focus({ preventScroll: true });
    return () => { if (prior instanceof HTMLElement) prior.focus({ preventScroll: true }); };
  }, []);
  return <div ref={root} onKeyDown={e => {
    if (isImeComposing(e) || e.key !== "Tab" || !e.currentTarget.contains(e.target as Node)) return;
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>(
      "button, input, select, textarea, summary, a[href], [tabindex]",
    )].filter(el => el.tabIndex >= 0 && !el.matches(":disabled") && !el.closest("[inert]") && el.getClientRects().length);
    if (e.target === (e.shiftKey ? items[0] : items.at(-1))) {
      e.preventDefault();
      (e.shiftKey ? items.at(-1) : items[0])?.focus();
    }
  }}>{children}</div>;
}

export function DeckActions(props: Props) {
  return <DeckSession key={JSON.stringify(props.action)} {...props} />;
}

function DeckSession({ action, view, onView, onSaved, onClose, hide, origin, context, selected, addLabel, onAdd }: Props) {
  const [ref, select] = useState<StrategyRef | null>(action.kind === "new" ? null : action.ref);
  const source = lookup(view, ref);
  const [draft, edit] = useState<Draft | null>(() => action.kind === "new"
    ? { id: null, version: 0, initial: emptyTactic(), title: "新建战法", blank: true }
    : action.kind === "edit" ? source?.edit ?? null : null);
  const [settings, configure] = useState(readTacticSettings);
  const [page, setPage] = useState<Page>(action.kind === "run" ? "run" : "inspect");
  const [busy, setBusy] = useState(false);
  const [study, setStudy] = useState(false);
  const [screen, setScreen] = useState<TodayResult>();
  const launch = useRef<((path?: string, code?: string) => void) | null>(null);
  const studyBox = useRef<HTMLDetailsElement>(null);
  const [asking, confirmDelete] = useState(false);
  const [retrying, retry] = useState(false);
  // 点了「开始回测」到本机服务回编号之间（同时最多跑两个，满了要排队）：记下点的时刻，进度区照样有字和秒数
  const [queued, setQueued] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const alive = useRef(false);
  const latestView = useRef(view);
  latestView.current = view;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useLayoutEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, [draft]);

  const job = source && view.running.find(j => j.owner.kind === source.owner.kind && j.owner.id === source.owner.id);
  const active = source && job && sameVersion(source.owner, job.owner) ? job : undefined;
  const problem = versionProblem(source?.version);
  const blocked = source?.preset?.valid === false ? "预设当前无法使用。"
    : problem ? "要先改规则才能回测。" + problem : runBlocker(settings, view.panel);
  const target = source ? reportTarget(source) : null;
  const checked = usePreflight(target ?? { preset: "" }, settings, JSON.stringify([view.panel?.built_at, view.panel?.last]),
    !!draft || !target || !!blocked || (page !== "run" && !(page === "inspect" && study)) || !!job);
  // 模式可以固定在旧版本。战法列表只带整条战法的最近一次结果，其他版本从历史中匹配。
  const checkVersion = !!source?.mine?.run_count && !source.last && !job;
  const historyTarget = source?.mine ? { tactic_id: source.mine.id } : source?.preset ? { preset: source.preset.id } : null;
  const history = useResearch((page === "history" || checkVersion) && historyTarget && !draft
    ? JSON.stringify([target, job?.run_id, source?.mine?.run_count, (source?.mine ?? source?.preset)?.last_run?.run_id]) : null,
    signal => tacticsApi.runs(historyTarget!, signal));
  const latest = source && (source.last ?? history.data?.runs.find(r => sameVersion(r.owner, source.owner)));
  const recent = latest ? <Result run={latest} origin={origin} latest /> : checkVersion && (
    history.error ? <Notice tone="error">{history.error} <button onClick={history.retry}>重试</button></Notice>
    : <p role="status" className="text-3">{history.loading ? "正在核对当前版本的回测…" : "最近 20 次回测中暂无这个版本的记录。"}</p>
  );
  const resetStudy = () => { setStudy(false); setScreen(undefined); };
  const change = (next: Page) => { confirmDelete(false); resetStudy(); setPage(next); };
  const update = async () => {
    try {
      const loaded = await tacticsApi.view();
      if (alive.current) onView(loaded);
    } catch (e) { if (alive.current) setError("未能刷新战法状态。" + why(e)); }
  };
  const publish = (next: TacticsView, owner: RunOwner, result?: Awaited<ReturnType<typeof tacticsApi.run>>) => {
    if (result?.status === "running") {
      const running = { run_id: result.run_id, owner, started_at: new Date().toISOString() };
      onView({ ...next, running: [...next.running.filter(j => j.run_id !== result.run_id), running] });
    } else {
      onView(next);
      if (result) void update();
    }
  };
  const submit = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError("");
    try { await fn(); }
    catch (e) {
      if (alive.current) { setError(why(e)); await update(); }
    } finally { if (alive.current) setBusy(false); }
  };

  if (draft) return <EditorFocus>
    <TacticEditor drawer settings={settings} panel={view.panel} title={draft.title} version={draft.version}
      initial={draft.initial} indicators={view.indicators} presets={draft.blank ? view.presets : undefined}
      templates={view.buy_group_templates} onClose={() => action.kind === "edit" || action.kind === "new" ? onClose() : edit(null)}
      onSave={async (ast, next, runNow) => {
        const r = await saveTacticDraft(draft.id, draft.version, ast, next, runNow);
        if (!r.ok) return r.errors;
        if (!alive.current) return [];
        rememberTacticSettings(next); configure(next);
        publish(r.view, r.source, r.job);
        onSaved(r.source);
        if (!runNow) onClose();
        else {
          select(r.source); edit(null); change("run");
          setSaved("战法已保存为 v" + r.version);
          setError(r.reason);
          if (r.reason) void update();
        }
        return [];
      }} />
  </EditorFocus>;

  const close = () => { if (!busy) { if (asking) confirmDelete(false); else onClose(); } };
  const fixed = source?.preset && presetResult(source.preset);
  const { mine, version, preset } = source ?? {};
  const included = !!ref && selected?.includes(refKey(ref));
  const usable = ref && source && !problem && (mine ? mine.enabled : preset?.valid);
  const affected = mine && view.modes?.filter(m => m.refs.some(t => t.kind === "tactic" && t.id === mine.id));
  const run = () => submit(async () => {
    if (!source || !target || job || blocked || !checked.data?.ready) return;
    rememberTacticSettings(settings);
    setQueued(Date.now());
    try {
      const result = await tacticsApi.run(target, settings);
      if (alive.current) publish(latestView.current, source.owner, result);
    } finally { if (alive.current) setQueued(null); }
  });
  // 「开始回测」灰着的原因写在按钮旁边：预检在上面一大块里，按钮在最底下，离得远
  const idle = !active && !job && queued === null;
  const why_not = !idle ? null : problem ? "要先改规则，原因见上面" : blocked ? blocked
    : checked.loading || (!checked.data && !checked.error) ? "正在核对数据，核对完就能开始"
    : checked.error ? "预检没完成，点上面的「重新预检」"
    : !checked.data?.ready ? checked.data?.blockers[0] ?? "这个区间暂时不能回测，原因见上面的预检" : null;

  return <dialog ref={dialog} className="deck-sheet" aria-label="战法操作"
    onCancel={e => { e.preventDefault(); close(); }} onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div>
      <header>
        <div className="min-w-0">
          {context && <p className="deck-origin">{hide ? "交易模式" : context}</p>}
          <h2>{version?.name || source?.ast.name || "战法不可用"}</h2>
        </div>
        {mine && version && mine.versions.length > 1
          ? <select className="ts-control" aria-label="战法版本" disabled={busy || asking} value={version.version}
              onChange={e => { change("inspect"); setSaved(""); setError(""); select({kind:"tactic",id:mine.id,version:Number(e.target.value)}); }}>
              {[...mine.versions].reverse().map(v => <option key={v.version} value={v.version}>v{v.version}{v.version === mine.version ? "（最新）" : ""}</option>)}
            </select>
          : <span>{source?.label}</span>}
        <Button size="sm" variant="ghost" aria-label="关闭战法操作" disabled={busy} onClick={close} icon={<X />} />
      </header>
      {source && <div className="deck-tabs" inert={busy || asking}>
        <SegmentedToggle label="战法操作" value={page} onChange={change}
          options={[{ key: "inspect", label: "规则详情" }, { key: "run", label: "战法回测" }, { key: "history", label: "历史回测" }]} />
      </div>}
      {active && <RunObserver key={active.run_id} job={active} network={retry} finish={() => void update()} />}
      <div className="deck-body" key={page}>
        {saved && <p role="status" className="text-accent">{saved}</p>}
        {error && <Notice role="alert" tone="error">{error}</Notice>}
        {!source && <Notice>找不到对应的战法或版本，请关闭后重新选择。</Notice>}
        {source && page === "inspect" && <>
          {asking && mine ? <section className="deck-confirm" role="alert">
            <p>将「{mine.name}」及全部回测移到回收区？{view.trash?.days ? view.trash.days + " 天内可恢复。" : ""}</p>
            {!!affected?.length && <p>引用它的 {affected.length} 个模式将缺少这条战法。</p>}
            <Button size="sm" variant="danger" loading={busy} onClick={() => void submit(async () => {
              const result = await tacticsApi.remove(mine.id);
              if (alive.current) { onView(result.view); onClose(); }
            })}>确认移到回收区</Button>
            <Button size="sm" disabled={busy} onClick={() => confirmDelete(false)}>取消</Button>
          </section> : <div className="flex flex-wrap items-center gap-2">
            {source.current && mine && <Button size="sm" icon={<Pencil />} disabled={busy} onClick={() => edit(source.edit)}>编辑</Button>}
            <Button size="sm" icon={<Copy />} disabled={busy} onClick={() => edit(source.copy)}>复制并编辑</Button>
            {source.current && mine && <>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void submit(async () => {
                const next = await tacticsApi.toggle(mine.id, !mine.enabled);
                if (alive.current) onView(next.view);
              })}>{mine.enabled ? "停用" : "启用"}</Button>
              <Button size="sm" variant="ghost" icon={<Trash2 />} className="ml-auto" disabled={busy || !!job}
                onClick={() => confirmDelete(true)}>删除</Button>
            </>}
          </div>}
          <div className="grid min-w-0 gap-3" inert={asking}>
            {preset?.explore && <Notice>样本极少，仅供探索。</Notice>}
            {problem && <Notice>要先改规则才能用。{problem}。</Notice>}
            {preset?.description && <p className="text-2">{preset.description}</p>}
            <RuleFlow ast={source.ast} screen={screen}
              onStudy={study ? (path, code) => {
                if (studyBox.current) studyBox.current.open = true;
                launch.current?.(path, code);
              } : undefined} current={{
              key: version ? `mine:${mine!.id}:${version.version}` : "preset:" + preset!.id,
              title: source.ast.name + " · " + source.label,
              rules: version ? versionRules(version) : preset!.rules_text.map(splitRuleText),
            }} executionRules={settings.execution === "explore" ? undefined : (version ?? preset)?.strict_rules_text?.map(splitRuleText)}
              view={view} meta={settings.execution === "explore" ? "历史探索" : "严格执行"} />
            {fixed && !hide && <TacticHistory result={fixed} experimental={preset?.experimental} note={preset?.note}
              first={view.panel?.first} end={view.panel?.last} settings={settings}
              onSettings={next => { configure(next); change("run"); }} />}
            {recent}
            {target && ref && <details ref={studyBox} className="deck-study" key={refKey(ref)}
              onToggle={e => { if (e.currentTarget.open) setStudy(true); }}>
              <summary>按日筛选与条件分析</summary>
              {study && <TodayPicks target={target} launchRef={launch} ast={source.ast} panel={view.panel}
                indicators={view.indicators} settings={settings} allowHistory={!!checked.data?.ready}
                onResult={setScreen} onVariant={initial => edit({id:null, version:0, initial, title:"规则变体 · 另存为新战法"})}/>}
            </details>}
          </div>
        </>}
        {source && page === "run" && <>
          {active ? <Progress job={active} retrying={retrying} />
            : queued !== null ? <Progress since={queued} />
            : job ? <Notice>v{job.owner.version} 正在回测，结束后可验证当前版本。</Notice>
            : <>
              {recent}
              <div className="panel" inert={busy}>
                <RunSettingsForm settings={settings} panel={view.panel} onChange={configure} problem={blocked} />
                <Preflight state={checked} ast={source.ast} settings={settings} onSettings={configure} published={view.panel?.last} />
              </div>
            </>}
        </>}
        {page === "history" && <>
          {history.loading && <p role="status">读取历史回测…</p>}
          {history.error && <Notice tone="error">{history.error} <button onClick={history.retry}>重试</button></Notice>}
          {history.data && (history.data.runs.length ? history.data.runs.map(r => <Result key={r.run_id} run={r} origin={origin} />)
            : <p>暂无历史回测。</p>)}
        </>}
        <small className="text-micro text-3">{TACTIC_FOOTNOTE}</small>
      </div>
      {source && !asking && <footer>
        {included ? <span className="mr-auto text-caption text-3">已在组合中</span>
          : usable && ref && onAdd && addLabel && <Button onClick={() => onAdd(ref)} disabled={busy}>{addLabel}</Button>}
        {page !== "run" ? <Button variant="primary" icon={<Play />} disabled={busy} onClick={() => change("run")}>回测战法</Button>
          : active ? <Button loading={busy} onClick={() => void submit(async () => {
            const result = await tacticsApi.runCancel(active.run_id);
            if (alive.current) onView(result.view);
          })}>取消回测</Button>
          : <>
            {why_not && <span className="deck-why" role="status">{why_not}</span>}
            <Button variant="primary" icon={<Play />} loading={busy} disabled={!!job || !!blocked || !checked.data?.ready}
              onClick={() => void run()}>开始回测</Button>
          </>}
      </footer>}
    </div>
  </dialog>;
}
