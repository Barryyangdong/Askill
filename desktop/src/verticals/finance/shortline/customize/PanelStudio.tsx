import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type KeyboardEvent } from "react";
import { ArrowDownToLine, ArrowUpToLine, Check, EyeOff, GripVertical, LayoutDashboard, LayoutGrid, Plus, Redo2, Search, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { isImeComposing } from "../../../../core/lib/hotkeys";
import { useSortHandle } from "./useSortHandle";
import "./panelStudio.css";

export interface Choice {
  id: string;
  title: string;
  group: string;
  icon?: ReactNode;
  detail?: string;
  disabled?: string;
}
export interface Preview {
  selected: string;
  pick: (id: string) => void;
  move: (id: string, to: number) => void;
}
interface Props {
  title: string;
  current: Choice[];
  library: Choice[];
  initial?: string;
  move: (id: string, to: number) => void;
  remove: (id: string) => void;
  add: (id: string) => string | undefined;
  presets: { title: string; run: () => void }[];
  preview: (state: Preview) => ReactNode;
  settings?: (id: string) => ReactNode;
  header?: ReactNode;
  options?: ReactNode;
  notes?: ReactNode;
  hint: string;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  busy: boolean;
  blocked?: boolean;
  saveLabel?: string;
  save: (reveal?: string) => void;
  cancel: () => void;
}

export function CustomizeButton({ onClick, disabled, title }: { onClick: () => void; disabled?: boolean; title?: string }) {
  return <button type="button" className="ps-open" onClick={onClick} disabled={disabled} aria-haspopup="dialog" data-capture-skip
    title={title ?? "选常用面板，调整顺序和布局"}><LayoutDashboard size={15} aria-hidden />自定义面板</button>;
}

/** 等保存的新布局和弹窗关闭一起提交后，再定位到刚挪动的那块。 */
export function revealSavedPanel(selector: string) {
  requestAnimationFrame(() => {
    const panel = document.querySelector<HTMLElement>(selector);
    if (!panel?.getClientRects().length || document.querySelector("dialog.ps[open]")) return;
    panel.scrollIntoView({ block: "center", behavior: "instant" });
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      panel.animate([{ outline: "2px solid hsl(var(--accent))", outlineOffset: "-2px" },
        { outline: "2px solid transparent", outlineOffset: "-2px" }], { duration: 1300, easing: "ease-out" });
    }
  });
}

function matches(item: Choice, q: string) {
  return [item.title, item.group, item.detail].some(s => s?.toLowerCase().includes(q.trim().toLowerCase()));
}

/** 等大的小卡片用于跨行排序，手势逻辑与清单一致。 */
function AllPanels({ choices, selected, move, pick }: Preview & { choices: Choice[] }) {
  const drag = useSortHandle(move);
  return <div className="ps-overview">
    {choices.map((c, i) => <button type="button" key={c.id} title={c.title} className="ps-preview-card"
      data-selected={c.id === selected || undefined} data-sort-id={c.id} onClick={() => pick(c.id)}
      onPointerDown={e => { if (e.pointerType !== "touch" || (e.target as Element).closest("small")) drag(e, c.id); }}
      onKeyDown={e => {
        if (isImeComposing(e)) return;
        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault(); move(c.id, i + (e.key === "ArrowDown" ? 1 : -1));
        }
      }}><small>{String(i + 1).padStart(2, "0")}</small><strong>{c.title}</strong></button>)}
  </div>;
}

export function PanelStudio(p: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const [selected, select] = useState(p.initial ?? p.current[0]?.id);
  const [tab, setTab] = useState<"list" | "add">(p.current.length ? "list" : "add");
  const [overview, setOverview] = useState(false);
  const [search, setSearch] = useState("");
  const [said, announce] = useState("");
  const [reveal, setReveal] = useState(0);
  const index = Math.max(0, p.current.findIndex(c => c.id === selected));
  const chosen = p.current[index];
  const active = chosen?.id ?? "";
  const [initialOrder] = useState(() => p.current.map(c => c.id));
  const save = () => p.save(active && initialOrder[index] !== active ? active : undefined);
  const adding = tab === "add";
  const showing = (adding ? p.library : p.current).filter(c => matches(c, search));
  const open = (next: typeof tab) => {
    setTab(next); setSearch("");
    if (list.current) list.current.scrollTop = 0;
  };
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    // 只滚当前栏，避免浏览器把背后的页面一起带走。
    const show = (root: HTMLElement | null, query: string) => {
      const el = root?.querySelector<HTMLElement>(query);
      if (!root || !el || root.querySelector("[data-grabbing]")) return;
      const top = el.getBoundingClientRect().top - root.getBoundingClientRect().top;
      if (top < 0 || top + el.offsetHeight > root.clientHeight) root.scrollTop += top - Math.max(0, (root.clientHeight - el.offsetHeight) / 2);
    };
    show(list.current, "[data-selected]");
    show(canvas.current, "[data-selected]");
  }, [active, index, reveal, tab, overview]);
  useEffect(() => { if (list.current) list.current.scrollTop = 0; }, [search]);
  const move = (id: string, to: number) => {
    const target = Math.max(0, Math.min(p.current.length - 1, to));
    if (p.busy || !p.current[target] || p.current[target]?.id === id) return;
    const focused = document.activeElement;
    const restoreFocus = focused instanceof HTMLElement && focused.matches(".ps-preview-card") && focused.dataset.sortId === id;
    select(id); p.move(id, target);
    if (restoreFocus) requestAnimationFrame(() => canvas.current?.querySelector<HTMLElement>(".ps-preview-card[data-selected]")?.focus({ preventScroll: true }));
    setReveal(n => n + 1);
    announce((p.current.find(c => c.id === id)?.title ?? "") + "已移到第 " + (target + 1) + " 位");
  };
  const sort = useSortHandle(move);
  const remove = (item: Choice) => {
    if (item.id === active) select((p.current[index + 1] ?? p.current[index - 1])?.id);
    p.remove(item.id);
    announce(item.title + "已移出，可从面板库加回");
    if (p.current.length === 1) open("add");
  };
  const add = (item: Choice) => {
    const id = p.add(item.id);
    if (!id) return;
    select(id); setReveal(n => n + 1);
    announce("已添加" + item.title);
  };
  const key = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (isImeComposing(e) || p.busy) return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === "s") { e.preventDefault(); if (!p.blocked) save(); return; }
    if (e.target instanceof HTMLInputElement && e.target.type !== "checkbox") return;
    if ((e.ctrlKey || e.metaKey) && (k === "z" || k === "y")) {
      e.preventDefault();
      if (e.shiftKey || k === "y") p.redo(); else p.undo();
      setReveal(n => n + 1);
    } else if (k === "/") { e.preventDefault(); input.current?.focus(); }
  };
  return <dialog ref={dialog} className="ps" aria-label={p.title + " · 自定义面板"} data-overlay-open data-capture-skip
    onKeyDown={key} onCancel={e => { e.preventDefault(); if (!p.busy) p.cancel(); }}>
    <div className="ps-frame">
      <header className="ps-head">
        <LayoutDashboard size={19} aria-hidden />
        <h2>{p.title}<span> · 自定义面板</span></h2>
        <div className="ps-history">
          <button type="button" title="撤销 ⌘ / Ctrl Z" aria-label="撤销" disabled={p.busy || !p.canUndo} onClick={() => { p.undo(); setReveal(n => n + 1); }}><Undo2 /></button>
          <button type="button" title="重做 ⇧ ⌘ / Ctrl Z" aria-label="重做" disabled={p.busy || !p.canRedo} onClick={() => { p.redo(); setReveal(n => n + 1); }}><Redo2 /></button>
        </div>
        <Button variant="ghost" disabled={p.busy} onClick={p.cancel}>取消</Button>
        <Button variant="primary" loading={p.busy} disabled={p.blocked} onClick={save} icon={<Check />}>{p.saveLabel ?? "保存布局"}</Button>
      </header>
      {p.notes}
      <div className="ps-tools" inert={p.busy || undefined}>
        {p.header}
        <div className="ps-presets" role="group" aria-label="快捷布局">
          {p.presets.map(pre => <button type="button" key={pre.title} onClick={() => {
            pre.run(); open("list"); select(undefined); setReveal(n => n + 1); announce("已应用" + pre.title + "，可撤销");
          }}>{pre.title}</button>)}
        </div>
      </div>
      <div className="ps-body" inert={p.busy || undefined}>
        <div className="ps-index">
          <div className="ps-tabs">
            <button type="button" aria-pressed={!adding} onClick={() => open("list")}>已选面板 <b>{p.current.length}</b></button>
            <button type="button" aria-pressed={adding} onClick={() => open("add")}><Plus size={14} /> 面板库</button>
          </div>
          <label className="ps-search"><Search size={15} /><input ref={input} type="search" placeholder={adding ? "搜索面板库" : "搜索已选面板"} aria-label="搜索面板" value={search}
            onChange={e => setSearch(e.target.value)} /><kbd>/</kbd></label>
          <div className="ps-list" ref={list} data-sort-scroll>
            {showing.map(c => {
              const i = p.current.indexOf(c);
              if (adding) return <button type="button" key={c.id} className="ps-add" disabled={!!c.disabled} onClick={() => add(c)} aria-label={"添加" + c.title}>
                {c.icon}<span><strong>{c.title}</strong><small>{c.disabled ?? c.detail ?? c.group}</small></span>{c.disabled ? <Check size={15}/> : <Plus size={16}/>}
              </button>;
              return <div key={c.id} className="ps-row" data-sort-id={c.id} data-selected={c.id === active || undefined}>
                {!search && <span className="ps-grip" aria-hidden onPointerDown={e => sort(e, c.id)}><GripVertical size={14}/></span>}
                <button type="button" className="ps-name" aria-pressed={c.id === active} title={c.title} onClick={() => { select(c.id); setReveal(n => n + 1); }}
                  onKeyDown={e => {
                    if (isImeComposing(e)) return;
                    const to = ({ ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: p.current.length - 1 } as Record<string, number>)[e.key];
                    if (to != null) { e.preventDefault(); move(c.id, to); }
                  }}><small>{String(i + 1).padStart(2, "0")}</small><span>{c.title}</span></button>
                <button type="button" className="ps-pin" aria-label={"置顶" + c.title} disabled={!i} title="置顶" onClick={() => move(c.id, 0)}><ArrowUpToLine /></button>
                <button type="button" className="ps-hide" aria-label={"移出" + c.title} title="移出布局，可从面板库恢复" onClick={() => remove(c)}><X /></button>
              </div>;
            })}
            {!showing.length && <p className="ps-blank">{search ? "没有匹配的面板" : "还没选择面板"}
              <button type="button" onClick={() => { setTab(adding ? "list" : "add"); if (adding) setSearch(""); }}>{adding ? "返回已选" : "去面板库看看"}</button>
            </p>}
          </div>
        </div>
        <div className="ps-work">
          <div className="ps-caption">
            <div className="ps-view">
              <button type="button" aria-pressed={!overview} onClick={() => setOverview(false)}><LayoutDashboard size={14}/>布局预览</button>
              <button type="button" aria-pressed={overview} onClick={() => setOverview(true)}><LayoutGrid size={14}/>全局排序</button>
            </div>
            <span>{overview ? "按阅读顺序排列，拖动卡片换位" : p.hint}</span>
          </div>
          <div ref={canvas} data-grid-scroll data-sort-scroll className="ps-canvas">
            {p.current.length ? overview ? <AllPanels choices={p.current} selected={active} move={move} pick={select} /> : p.preview({ selected: active, pick: select, move }) :
              <div className="ps-blank">从面板库添加，或选择一个快捷布局</div>}
          </div>
        </div>
        <aside className="ps-detail">
          {chosen && <>
            <div className="ps-identity">{chosen.icon}<strong>{chosen.title}</strong><small>{chosen.group}</small></div>
            {chosen.detail && <p className="ps-description">{chosen.detail}</p>}
            <div className="ps-position">
              <label>移到<select aria-label="移到第几位" value={index} onChange={e => move(active, Number(e.target.value))}>
                {p.current.map((c, i) => <option key={c.id} value={i}>第 {i + 1} 位 · {c.title}</option>)}
              </select></label>
              <div className="ps-pair">
                <Button size="sm" disabled={index === 0} onClick={() => move(active, 0)} icon={<ArrowUpToLine />}>置顶</Button>
                <Button size="sm" disabled={index === p.current.length - 1} onClick={() => move(active, p.current.length - 1)} icon={<ArrowDownToLine />}>置底</Button>
              </div>
            </div>
            {p.settings?.(chosen.id)}
            <button type="button" className="ps-remove" onClick={() => remove(chosen)}><EyeOff size={14}/>移出面板</button>
          </>}
          {p.options && <div className="ps-options">{p.options}</div>}
        </aside>
      </div>
      <footer className="ps-foot"><span role="status">{said || "选中面板后，可直接置顶或指定位置"}</span><span>拖动手柄排序　·　方向键微调　·　Esc 取消</span></footer>
    </div>
  </dialog>;
}
