import type { ReactNode } from "react";
import { CalendarDays, ChartNoAxesCombined, Layers3, LayoutGrid, Library, Plus, SlidersHorizontal } from "lucide-react";
import "./modeWorkspace.css";

export function WorkspaceHeader({ library, draft, onSwitch, onNew, full, busy, tools }: {
  library: boolean; draft: boolean; onSwitch: (library: boolean) => void;
  onNew: () => void; full: boolean; busy: boolean; tools?: ReactNode;
}) {
  return <header className="mw-header">
    <h1 className="sr-only">高级：模式工作台与战法库</h1>
    <nav className="mw-places" aria-label="模式与战法">
      <button type="button" aria-pressed={!library} onClick={() => onSwitch(false)}>
        <Layers3 aria-hidden size={21}/>交易模式{draft && <small>草稿</small>}
      </button>
      <span aria-hidden/>
      <button type="button" aria-pressed={library} onClick={() => onSwitch(true)}>
        <Library aria-hidden size={20}/><span>战法库<i aria-hidden>新</i></span>
      </button>
    </nav>
    <div className="mw-tools">{tools}
      {!draft && <button type="button" className="mw-create" onClick={onNew} disabled={full || busy}
        title={full ? "已达到个人模式数量上限" : undefined}><Plus aria-hidden size={17}/>新建模式</button>}
    </div>
  </header>;
}

const pages = [
  ["combination", "战法组合", LayoutGrid], ["rules", "仓位风控", SlidersHorizontal],
  ["history", "模式回测", ChartNoAxesCombined], ["daily", "每日模拟", CalendarDays],
] as const;
type ModePage = typeof pages[number][0];
export function ModePages({ page, count, onChange }: {
  page: ModePage; count: number; onChange: (next: ModePage) => void;
}) {
  return <nav className="mw-pages" aria-label="模式内容">
    {pages.map(([id, name, Icon]) => <button type="button" key={id} aria-pressed={page === id} onClick={() => onChange(id)}>
      <Icon aria-hidden size={16}/>{name}{id === "combination" && <small>{count}</small>}
    </button>)}
  </nav>;
}
