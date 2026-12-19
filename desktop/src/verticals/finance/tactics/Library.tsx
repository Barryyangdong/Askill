/** 战法库：预设使用同一历史区间对比，个人战法看自己的回测。 */
import { useEffect, useMemo, useRef, useState } from "react";
import { GripVertical, Plus, Trash2 } from "lucide-react";

import { cn } from "@/lib/utils";
import { LOW_SAMPLE_N, TACTIC_FOOTNOTE, fmtNum, fmtPct, presetKind, runBrief, toneOf, type TacticAst, type MyTactic, type PresetTactic, type RunSummary, type TacticsView } from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { MoveButtons } from "@/components/ui/SortTh";
import { Switch } from "@/components/ui/Switch";
import { Tabs } from "@/components/ui/Tabs";
import { TrashList } from "./Trash";
import { comparisonPeriod, comparisonRows, HistorySpark } from "./TacticHistory";
import "./tactics.css";

export type LibraryTab = "preset" | "mine";
export const PRESET_EXPLORE_TAG = "样本极少，仅探索";
export type Selection = { kind: "preset"; id: string } | { kind: "mine"; id: string } | null;

export function firstPreset(presets: readonly PresetTactic[]) {
  return comparisonRows(presets)[0]?.preset;
}

function Brief({ run }: { run: RunSummary | null }) {
  const s = run?.stats;
  if (run?.status === "done" && s?.nav_return_pct != null) return <span className="num text-caption text-2">
    累计 <b className={toneOf(s.nav_return_pct)}>{fmtPct(s.nav_return_pct, 2, true)}</b> · 平仓胜率 {fmtPct(s.nav_win_rate, 1)}
    {s.nav_closed != null && s.nav_closed < LOW_SAMPLE_N && <span className="ml-1 text-micro text-warn">样本少</span>}
    {run.range && <span className="block text-micro text-3">{run.range.start} 至 {run.range.end}
      {run.forward ? " · 前向验证" : run.provenance?.execution === "strict" ? " · 严格" : run.provenance?.execution === "explore" ? " · 探索" : ""}
    </span>}
  </span>;
  const b = runBrief(run);
  if (b.tone !== "ok") return <span className={cn("text-caption", b.tone === "warn" ? "text-warn" : "text-3")}>{b.text}</span>;
  return (
    <span className="num text-caption text-2">
      胜率 {fmtPct(b.winRate, 1)} · 盈亏比 {b.lowSample || b.ratio === null ? "—" : fmtNum(b.ratio)}
      {b.lowSample && <span className="ml-1.5 text-micro text-warn">样本少</span>}
    </span>
  );
}

export interface TacticLibraryProps {
  view: TacticsView;
  tab: LibraryTab;
  selected: Selection;
  /** 右侧已展示预设说明和风险提示时不重复。 */
  withDetail?: boolean;
  busy?: boolean;
  onTab: (t: LibraryTab) => void;
  onSelect: (s: NonNullable<Selection>) => void;
  onNew: () => void;
  onMove: (id: string, delta: -1 | 1) => void;
  /** 拖动排序：给出排好的全部 id。不传就只有上移 / 下移 */
  onReorder?: (ids: string[]) => void;
  onToggle: (id: string, enabled: boolean) => void;
  /** 删除 = 移进回收区 */
  onDelete: (id: string) => void;
  onRestore?: (id: string) => void;
  onPurge?: (id: string) => void;
}

/** 把 from 拖到 to 那一行的位置：往下拖落在它后面，往上拖落在它前面 */
export function dragOrder(ids: readonly string[], from: string, to: string): string[] | null {
  const i = ids.indexOf(from), j = ids.indexOf(to);
  if (i < 0 || j < 0 || i === j) return null;
  const next = ids.filter((x) => x !== from);
  next.splice(j, 0, from);
  return next;
}

export function TacticLibrary({ view, tab, selected, withDetail, busy, onTab, onSelect, onNew, onMove, onReorder, onToggle, onDelete, onRestore, onPurge }: TacticLibraryProps) {
  const [asking, setAsking] = useState("");
  const [drag, setDrag] = useState<{ id: string; over: string | null } | null>(null);
  const drop = (to: string) => {
    const next = drag && onReorder ? dragOrder(view.tactics.map((t) => t.id), drag.id, to) : null;
    setDrag(null);
    if (next) onReorder!(next);
  };
  const [query, setQuery] = useState("");
  const [choice, setFilter] = useState("全部");
  const rows = useMemo(() => comparisonRows(view.presets), [view.presets]);
  const positives = rows.filter(r => r.positive);
  const compared = rows.filter(r => r.result).length;
  const [onlyPositive, setOnlyPositive] = useState(false);
  const positiveFilter = tab === "preset" && positives.length > 0 && onlyPositive;
  const hasExperiments = tab === "preset" && view.presets.some(p => p.experimental);
  // 另存为我的战法也能切换栏目，不能把预设专用筛选带过去。
  const filter = choice === "实验模板" && !hasExperiments ? "全部" : choice;
  const word = query.trim().toLowerCase();
  const filtered = !!word || filter !== "全部" || positiveFilter;
  const match = (a: TacticAst | undefined, rules: string[], run: RunSummary | null, experimental = false) =>
    !!a && (!word || [a.name, ...rules].join(" ").toLowerCase().includes(word)) &&
    (filter === "全部" || (filter === "实验模板" ? experimental
      : filter === "未回测" ? run == null
      : filter === "已完成" ? run?.status === "done"
      : filter === "盘中买点" ? a.fill?.at === "intraday"
      : filter === "题材筛选" ? a.scope === "theme"
      : !!run && run.status !== "done" && run.status !== "running"));
  const mine = filtered ? view.tactics.filter(t=>{
    const current = t.versions.find(v=>v.version===t.version);
    return match(current?.tactic,current?.rules_text ?? [],t.last_run?.owner.version===t.version ? t.last_run : null);
  }) : view.tactics;
  const live = (id:string,kind:"tactic"|"preset") => view.running.find(j=>j.owner.kind===kind && j.owner.id===id);
  const presets = filtered ? rows.filter(({preset:p, positive}) => (!positiveFilter || positive) && match(p.tactic,p.rules_text,p.last_run,p.experimental)) : rows;
  const reset = () => { setQuery(""); setFilter("全部"); setOnlyPositive(false); };
  const count = tab==="mine"?view.tactics.length:view.presets.length;
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const box = list.current;
    const item = box?.querySelector<HTMLElement>('[data-active="true"]');
    if (!box || !item) return;
    if (item.offsetLeft < box.scrollLeft || item.offsetLeft + item.offsetWidth > box.scrollLeft + box.clientWidth) {
      box.scrollLeft = item.offsetLeft - (box.clientWidth - item.offsetWidth) / 2;
    }
    if (item.offsetTop < box.scrollTop || item.offsetTop + item.offsetHeight > box.scrollTop + box.clientHeight) {
      box.scrollTop = item.offsetTop - (box.clientHeight - item.offsetHeight) / 2;
    }
  }, [tab, selected?.id, filtered]);
  const row = (active: boolean) => ({ className: "tc-row", "data-active": active ? "true" : undefined });
  const pick = "min-w-0 flex-1 text-left";
  return (
    <section className="panel min-w-0" aria-label="战法库">
      <header className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <Tabs variant="segment" size="sm" label="战法库" value={tab} onChange={v=>{reset(); onTab(v);}}
          options={[{ key: "mine", label: "我的", badge: view.tactics.length }, { key: "preset", label: "预设", badge: view.presets.length }]} />
        <Button size="sm" variant="secondary" icon={<Plus />} className="ml-auto" onClick={onNew}>新增战法</Button>
      </header>
      {(count >= 3 || filtered || hasExperiments) && <div className="ts-search px-3 pt-2">
        <input type="search" className="ts-control" aria-label="搜索战法名称和规则" placeholder="搜索名称、规则" value={query} onChange={e=>setQuery(e.target.value)}/>
        <select className="ts-control" aria-label="筛选战法" value={filter} onChange={e=>setFilter(e.target.value)}>
          {["全部", ...(hasExperiments ? ["实验模板"] : []), "未回测","已完成","未完成","盘中买点","题材筛选"].map(label=><option key={label}>{label}</option>)}
        </select>
      </div>}
      {tab === "preset" && compared > 0 && <div className="tch-compare">
        <span className="num">{comparisonPeriod}</span>
        <div>
          <span>{compared} 条同期回测 · {positives.length} 条为正</span>
          {positives.length > 0 && <button type="button" aria-pressed={positiveFilter}
            onClick={() => {
              if (!positiveFilter) {
                setQuery(""); setFilter("全部");
                if (!positives.some(r => selected?.kind === "preset" && r.preset.id === selected.id))
                  onSelect({ kind: "preset", id: positives[0]!.preset.id });
              }
              setOnlyPositive(!positiveFilter);
            }}>{positiveFilter ? "显示全部" : "只看正收益"}</button>}
        </div>
      </div>}
      {filtered && count>0 && !(tab==="mine" ? mine : presets).length ?
        <p className="ts-tip px-3 py-6">没有符合条件的战法。<button className="ts-link" onClick={reset}>清除筛选</button></p>
      : tab === "preset" ? (
        presets.length ? <>
          <ul ref={list} className="tch-list">
            {presets.map(({preset:p, result}, index) => (
              <li key={p.id} {...row(selected?.kind === "preset" && selected.id === p.id)}>
                <button type="button" className={pick} aria-current={selected?.kind === "preset" && selected.id === p.id ? "true" : undefined} onClick={() => onSelect({ kind: "preset", id: p.id })}>
                  {result ? <span className="tch-row">
                    <span>
                      <b className="text-body font-medium">{p.tactic.name}</b>
                      <small>{presetKind(p)}{p.explore ? " · " + PRESET_EXPLORE_TAG : result.partial ? " · 部分缺数" : ""}</small>
                    </span>
                    <HistorySpark result={result}/>
                  </span> : <>
                  <span className="flex min-w-0 items-baseline gap-1.5">
                    <span aria-hidden className="num mr-2 text-caption text-3">{String((filtered ? rows.findIndex(r => r.preset === p) : index) + 1).padStart(2, "0")}</span>
                    <span className="truncate text-body font-medium text-1">{p.tactic.name}</span>
                    {!p.last_run && !p.explore && p.tactic.rank?.top && <span className="num ml-auto shrink-0 text-caption text-3">前 {p.tactic.rank.top} 只</span>}
                    {p.explore && <span className="shrink-0 rounded-sm border border-warn/50 px-1 text-micro text-warn" title="这类形态在历史上出现得很少，回测样本极少，统计只能当探索看">{PRESET_EXPLORE_TAG}</span>}
                  </span>
                  <span className={cn("block text-micro", p.experimental ? "font-medium text-accent" : "text-3")}>{presetKind(p)}，非推荐</span>
                  </>}
                  {live(p.id,"preset") ? <span className="text-caption text-accent">回测中</span> : p.last_run && <>{result && <span className="text-caption text-3">我的回测 · </span>}<Brief run={p.last_run} /></>}
                </button>
              </li>
            ))}
          </ul>
          {!withDetail && view.presets_note && <p className="border-t border-line px-3 py-2 text-micro leading-5 text-3">{view.presets_note}</p>}
        </> : <p className="px-3 py-6 text-caption text-3">预设没读到。{view.errors[0] ?? ""}</p>
      ) : mine.length ? (
        <ul ref={list} className="tch-mine">
          {mine.map((t: MyTactic, i) => {
            const active = selected?.kind === "mine" && selected.id === t.id;
            return (
              <li key={t.id} {...row(active)} style={asking === t.id ? { flexWrap: "wrap" } : undefined} data-drag-over={drag && drag.over === t.id && drag.id !== t.id ? "true" : undefined}
                onDragOver={onReorder && drag ? (e) => { e.preventDefault(); if (drag.over !== t.id) setDrag({ ...drag, over: t.id }); } : undefined}
                onDrop={onReorder && drag ? (e) => { e.preventDefault(); drop(t.id); } : undefined}>
                {!filtered && onReorder && mine.length > 1 && (
                  <span draggable={!busy} aria-hidden="true" title="拖动排序（键盘用右边的上移 / 下移）" className="tc-grip"
                    onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", t.id); setDrag({ id: t.id, over: null }); }}
                    onDragEnd={() => setDrag(null)}><GripVertical className="h-3.5 w-3.5" strokeWidth={1.75} /></span>
                )}
                <button type="button" className={cn(pick, !t.enabled && "opacity-60")} aria-current={active ? "true" : undefined} onClick={() => onSelect({ kind: "mine", id: t.id })}>
                  <span className="block truncate text-body font-medium text-1">{t.name} <span className="num text-caption font-normal text-3">v{t.version}</span>{!t.enabled && <span className="ml-1.5 text-micro font-normal text-3">已停用</span>}</span>
                  {!live(t.id,"tactic") && t.last_run?.owner.kind === "tactic" && t.last_run.owner.version !== t.version && <span className="num text-caption text-warn">v{t.last_run.owner.version} · </span>}
                  {live(t.id,"tactic") ? <span className="text-caption text-accent">v{live(t.id,"tactic")!.owner.version} 回测中</span> : <Brief run={t.last_run} />}
                </button>
                {asking === t.id ? (
                  <span className="flex w-full basis-full flex-wrap items-center justify-end gap-1" role="alert">
                    <span className="min-w-0 flex-1 basis-full text-caption text-2">移进回收区？{view.trash?.days ?? 30} 天内可恢复，回测记录跟着走，到期一起清理。</span>
                    <Button size="sm" variant="danger" disabled={busy} onClick={() => { setAsking(""); onDelete(t.id); }}>删除</Button>
                    <Button size="sm" variant="ghost" onClick={() => setAsking("")}>不删</Button>
                  </span>
                ) : (
                  <span className="flex shrink-0 items-center gap-1.5">
                    {!filtered && <MoveButtons name={t.name} first={i === 0} last={i === mine.length - 1} onMove={(d) => onMove(t.id, d)} />}
                    <Switch on={t.enabled} disabled={busy} label={`${t.name}：${t.enabled ? "启用中，点一下停用" : "已停用，点一下启用"}`} title={t.enabled ? "启用中" : "已停用"} onChange={(v) => onToggle(t.id, v)} />
                    <button type="button" aria-label={`删除 ${t.name}`} title="删除（移进回收区，可恢复）" disabled={busy} onClick={() => setAsking(t.id)} className="rounded p-1 text-3 hover:bg-layer hover:text-1 disabled:opacity-40"><Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} /></button>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="px-3 py-6">
          <p className="text-body text-2">还没有自己的战法。</p>
          <p className="mt-1 text-caption text-3">从预设里挑一条「另存为我的战法」再改，或者直接新增。</p>
          <Button size="sm" className="mt-3" onClick={() => onTab("preset")}>看预设</Button>
        </div>
      )}
      {!withDetail && <p className="border-t border-line px-3 py-2 text-micro leading-5 text-3">{TACTIC_FOOTNOTE}。</p>}
      {tab === "mine" && view.trash && onRestore && onPurge && <TrashList kind="战法" items={view.trash.tactics} days={view.trash.days} busy={busy} onRestore={onRestore} onPurge={onPurge} />}
    </section>
  );
}
