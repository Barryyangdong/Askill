/** 战法库（左栏）：预设和我的两段；每行是名称加最近一次回测的胜率与盈亏比。纯展示。 */
import { useState } from "react";
import { GripVertical, Plus, Trash2 } from "lucide-react";

import { cn } from "@/lib/utils";
import { fmtNum, fmtPct, runBrief, type MyTactic, type PresetTactic, type RunSummary, type TacticsView } from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { MoveButtons } from "@/components/ui/SortTh";
import { Switch } from "@/components/ui/Switch";
import { Tabs } from "@/components/ui/Tabs";
import { TrashList } from "./Trash";
import "./tactics.css";

export type LibraryTab = "preset" | "mine";
/** 预设都是示例参数；样本极少的另标「仅探索」 */
export const PRESET_EXAMPLE_TAG = "示例参数，非推荐";
export const PRESET_EXPLORE_TAG = "样本极少，仅探索";
export type Selection = { kind: "preset"; id: string } | { kind: "mine"; id: string } | null;

function Brief({ run }: { run: RunSummary | null }) {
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

export function TacticLibrary({ view, tab, selected, busy, onTab, onSelect, onNew, onMove, onReorder, onToggle, onDelete, onRestore, onPurge }: TacticLibraryProps) {
  const [asking, setAsking] = useState("");
  const [drag, setDrag] = useState<{ id: string; over: string | null } | null>(null);
  const drop = (to: string) => {
    const next = drag && onReorder ? dragOrder(view.tactics.map((t) => t.id), drag.id, to) : null;
    setDrag(null);
    if (next) onReorder!(next);
  };
  const mine = view.tactics, presets = view.presets;
  const row = (active: boolean) => ({ className: "tc-row", "data-active": active ? "true" : undefined });
  const pick = "min-w-0 flex-1 text-left";
  return (
    <section className="panel min-w-0" aria-label="战法库">
      <header className="flex items-center gap-2 border-b border-line px-3 py-2">
        <Tabs variant="segment" size="sm" label="战法库" value={tab} onChange={onTab}
          options={[{ key: "mine", label: "我的", badge: mine.length }, { key: "preset", label: "预设", badge: presets.length }]} />
        <Button size="sm" variant="secondary" icon={<Plus />} className="ml-auto" onClick={onNew}>新增战法</Button>
      </header>
      {tab === "preset" ? (
        presets.length ? <>
          <ul>
            {presets.map((p: PresetTactic) => (
              <li key={p.id} {...row(selected?.kind === "preset" && selected.id === p.id)}>
                <button type="button" className={pick} aria-current={selected?.kind === "preset" && selected.id === p.id ? "true" : undefined} onClick={() => onSelect({ kind: "preset", id: p.id })}>
                  <span className="flex min-w-0 items-baseline gap-1.5">
                    <span className="truncate text-body font-medium text-1">{p.tactic.name}</span>
                    {p.explore && <span className="shrink-0 rounded-sm border border-warn/50 px-1 text-micro text-warn" title="这类形态在历史上出现得很少，回测样本极少，统计只能当探索看">{PRESET_EXPLORE_TAG}</span>}
                  </span>
                  <span className="block text-micro text-3">{PRESET_EXAMPLE_TAG}</span>
                  <Brief run={p.last_run} />
                </button>
              </li>
            ))}
          </ul>
          {view.presets_note && <p className="border-t border-line px-3 py-2 text-micro leading-5 text-3">{view.presets_note}</p>}
        </> : <p className="px-3 py-6 text-caption text-3">预设没读到。{view.errors[0] ?? ""}</p>
      ) : mine.length ? (
        <ul>
          {mine.map((t: MyTactic, i) => {
            const active = selected?.kind === "mine" && selected.id === t.id;
            return (
              <li key={t.id} {...row(active)} style={asking === t.id ? { flexWrap: "wrap" } : undefined} data-drag-over={drag && drag.over === t.id && drag.id !== t.id ? "true" : undefined}
                onDragOver={onReorder && drag ? (e) => { e.preventDefault(); if (drag.over !== t.id) setDrag({ ...drag, over: t.id }); } : undefined}
                onDrop={onReorder && drag ? (e) => { e.preventDefault(); drop(t.id); } : undefined}>
                {onReorder && mine.length > 1 && (
                  <span draggable={!busy} aria-hidden="true" title="拖动排序（键盘用右边的上移 / 下移）" className="tc-grip"
                    onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", t.id); setDrag({ id: t.id, over: null }); }}
                    onDragEnd={() => setDrag(null)}><GripVertical className="h-3.5 w-3.5" strokeWidth={1.75} /></span>
                )}
                <button type="button" className={cn(pick, !t.enabled && "opacity-60")} aria-current={active ? "true" : undefined} onClick={() => onSelect({ kind: "mine", id: t.id })}>
                  <span className="block truncate text-body font-medium text-1">{t.name} <span className="num text-caption font-normal text-3">v{t.version}</span>{!t.enabled && <span className="ml-1.5 text-micro font-normal text-3">已停用</span>}</span>
                  <Brief run={t.last_run} />
                </button>
                {asking === t.id ? (
                  <span className="flex w-full basis-full flex-wrap items-center justify-end gap-1" role="alert">
                    <span className="min-w-0 flex-1 basis-full text-caption text-2">移进回收区？{view.trash?.days ?? 30} 天内可恢复，回测记录跟着走，到期一起清理。</span>
                    <Button size="sm" variant="danger" disabled={busy} onClick={() => { setAsking(""); onDelete(t.id); }}>删除</Button>
                    <Button size="sm" variant="ghost" onClick={() => setAsking("")}>不删</Button>
                  </span>
                ) : (
                  <span className="flex shrink-0 items-center gap-1.5">
                    <MoveButtons name={t.name} first={i === 0} last={i === mine.length - 1} onMove={(d) => onMove(t.id, d)} />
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
      {tab === "mine" && view.trash && onRestore && onPurge && <TrashList kind="战法" items={view.trash.tactics} days={view.trash.days} busy={busy} onRestore={onRestore} onPurge={onPurge} />}
    </section>
  );
}
