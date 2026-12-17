/**
 * 命令面板 + 键盘精灵。
 *
 * - ⌘K / Ctrl+K 唤起；不在输入框里时直接敲数字或字母（键盘精灵），面板打开并带入第一个字符。
 * - 分组：最近 → 个股 → 题材 → 人物 → 页面 → 命令。个股走「找标的」工具（代码 / 名称 / 拼音）。
 * - 个股：Enter 打开个股抽屉，⌘Enter 打开完整个股页，⇧Enter 加入自选。
 * - 全程键盘：↑↓（或 Ctrl+N / Ctrl+P）选择，Enter 执行，Esc 关闭。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { CornerDownLeft, Search } from "lucide-react";

import { cn } from "@/lib/utils";
import { backend } from "@/lib/backend";
import { parseSearch, type SymbolMatch, matchTag } from "@/lib/symbolSearch";
import { useShell } from "@/lib/shell";
import { openTools } from "./ToolLauncher";
import { visibleStock, stockTaskHref } from "@/lib/researchTools";
import { openStock, stockPageHref, useStockDrawer, useDrawerReplayAt } from "@/lib/stockDrawer";
import { pushRecent, useRecents, type RecentItem } from "@/lib/recents";
import { addWatch, loadWatch, watchNameOf } from "@/lib/watchlist";
import { tradingDayActions } from "@/lib/tradingDay";
import { beijingToday, dayLabel } from "@/lib/tradingCalendar";
import { togglePrivacyMode } from "@/hooks/usePrivacyMode";
import { toggleTheme } from "@/hooks/useTheme";
import { COMMANDS, GLOBAL_KEYS, GROUPS, GROUP_ORDER, pageItems, parseDayQuery, type CommandId } from "@/lib/commandItems";
import { useThemeCatalog } from "@/shortline/themeCatalog";
import { mentorApi } from "@/lib/distillation";
import sectorsData from "@/data/sectors.json";
import { flattenGroups, rankCommands, type CommandItem } from "../../../core/lib/commandSearch";
import { formatCombo, isElfKey, setKeyboardElf, useHotkey, isImeComposing } from "../../../core/lib/hotkeys";
import { useAiDockState } from "../../../core/ai/dockState";

type Item = CommandItem & (
  | { kind: "stock"; symbol: string; tag?: string }
  | { kind: "theme"; to: string }
  | { kind: "person"; to: string }
  | { kind: "page"; to: string; state?: Record<string, unknown> }
  | { kind: "command"; command: CommandId; hint?: string }
  | { kind: "day"; day: string }
);

const searchCache = new Map<string, SymbolMatch[]>();

/** 个股候选：找标的工具，防抖 120ms，同一个词缓存 */
function useStockSearch(query: string, enabled: boolean) {
  const [state, setState] = useState<{ q: string; matches: SymbolMatch[]; loading: boolean; error: string | null }>({ q: "", matches: [], loading: false, error: null });
  useEffect(() => {
    const q = query.trim();
    if (!enabled || !q || q.length > 30) { setState({ q, matches: [], loading: false, error: null }); return; }
    const key = q.toLowerCase();
    const hit = searchCache.get(key);
    if (hit) { setState({ q, matches: hit, loading: false, error: null }); return; }
    setState((s) => ({ ...s, q, loading: true, error: null }));
    const ctl = new AbortController();
    const t = window.setTimeout(() => {
      backend.runTool<unknown>("search", { query: q }, ctl.signal)
        .then((out) => {
          if (ctl.signal.aborted) return;
          const r = parseSearch(out);
          if (!r.ok) { setState({ q, matches: [], loading: false, error: r.error }); return; }
          searchCache.set(key, r.matches);
          setState({ q, matches: r.matches, loading: false, error: null });
        })
        .catch((e: unknown) => { if (!ctl.signal.aborted) setState({ q, matches: [], loading: false, error: e instanceof Error ? e.message : String(e) }); });
    }, 120);
    return () => { ctl.abort(); window.clearTimeout(t); };
  }, [query, enabled]);
  return state;
}

/** 游资人物：打开面板时取一次 */
let mentorCache: { id: string; name: string; persona?: boolean }[] | null = null;
function useMentors(enabled: boolean) {
  const [list, setList] = useState(mentorCache ?? []);
  useEffect(() => {
    if (!enabled || mentorCache) return;
    let alive = true;
    mentorApi.list().then((r) => { mentorCache = r.mentors.map((m) => ({ id: m.id, name: m.name, persona: m.persona })); if (alive) setList(mentorCache); }).catch(() => { /* 人物取不到：这一组不显示 */ });
    return () => { alive = false; };
  }, [enabled]);
  return list;
}

const PAGES = pageItems();

export function CommandPalette() {
  const { palette, openPalette, closePalette, setHelp } = useShell();
  const navigate = useNavigate();

  // ⌘K：开 / 关
  useHotkey(GLOBAL_KEYS.palette, () => { if (useShell.getState().palette.open) closePalette(); else openPalette(""); },
    { description: "命令面板 / 搜索", group: "通用", allowInInput: true });
  // 键盘精灵：没人处理的数字 / 字母（以及没接上的两键序列），都进面板
  useEffect(() => {
    setKeyboardElf({
      sequenceMiss: (keys) => openPalette(keys),
      unhandled: (e) => {
        if (useShell.getState().palette.open || !isElfKey(e)) return false;
        if (document.querySelector("dialog[open], [data-overlay-open]")) return false;
        openPalette(e.key);
        return true;
      },
    });
    return () => setKeyboardElf(null);
  }, [openPalette]);

  if (!palette.open) return null;
  return <PaletteDialog key={palette.seq} initial={palette.query} onClose={closePalette}
    onHelp={() => { closePalette(); setHelp(true); }} navigate={navigate} />;
}

function PaletteDialog({ initial, onClose, onHelp, navigate }: { initial: string; onClose: () => void; onHelp: () => void; navigate: ReturnType<typeof useNavigate> }) {
  const [query, setQuery] = useState(initial);
  const [hi, setHi] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(typeof document === "undefined" ? null : document.activeElement as HTMLElement | null);
  const recents = useRecents();
  const stocks = useStockSearch(query, true);
  const { themes } = useThemeCatalog();
  const mentors = useMentors(true);

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const close = useCallback(() => {
    onClose();
    if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
  }, [onClose]);

  const items: Item[] = useMemo(() => {
    const recentAt = new Map(recents.map((r) => [`${r.kind}:${r.id}`, r.at]));
    const at = (kind: string, id: string) => recentAt.get(`${kind}:${id}`);
    const out: Item[] = [];
    const q = query.trim();
    // 最近：没输入时单独一组排最前；有输入时给各组里的同一项加分
    if (!q) {
      for (const r of recents.slice(0, 6)) out.push(recentItem(r));
    }
    // 个股：后端候选 + 自选（本地，立刻有）
    const seen = new Set<string>();
    for (const m of stocks.q === q ? stocks.matches : []) {
      seen.add(m.symbol);
      out.push({ kind: "stock", id: m.symbol, symbol: m.symbol, group: GROUPS.stock, label: m.name || m.symbol, sub: m.symbol, tag: matchTag(m), prematched: true, recentAt: at("stock", m.symbol) });
    }
    if (q) {
      for (const code of loadWatch()) {
        if (seen.has(code)) continue;
        const name = watchNameOf(code) ?? code;
        out.push({ kind: "stock", id: code, symbol: code, group: GROUPS.stock, label: name, sub: code, tag: "自选", recentAt: at("stock", code) });
      }
      for (const r of recents) if (r.kind === "stock" && !seen.has(r.id)) out.push({ ...recentItem(r), group: GROUPS.stock });
      if (/^\d{6}$/.test(q) && !seen.has(q) && !stocks.loading) {
        out.push({ kind: "stock", id: q, symbol: q, group: GROUPS.stock, label: q, sub: "按代码打开", prematched: true });
      }
    }
    if (q) {
      for (const t of themes) out.push({ kind: "theme", id: `t:${t.name}`, to: `/shortline/themes?theme=${encodeURIComponent(t.name)}`, group: GROUPS.theme, label: t.name, sub: `${t.stocks.length} 只`, recentAt: at("theme", `/shortline/themes?theme=${encodeURIComponent(t.name)}`) });
      for (const s of sectorsData.sectors) out.push({ kind: "theme", id: `s:${s.key}`, to: `/sectors/${s.key}`, group: GROUPS.theme, label: s.label, sub: "产业链", keywords: [s.key], recentAt: at("theme", `/sectors/${s.key}`) });
      for (const m of mentors) out.push({ kind: "person", id: m.id, to: `/distillation?mentor=${encodeURIComponent(m.id)}`, group: GROUPS.person, label: m.name, sub: m.persona ? "游资 · 今天怎么看" : "游资 · 原帖", recentAt: at("person", m.id) });
      const day = parseDayQuery(q, beijingToday());
      if (day) out.push({ kind: "day", id: `day:${day}`, day, group: GROUPS.command, label: `看 ${dayLabel(day)}`, sub: day, prematched: true });
    }
    for (const p of PAGES) out.push({ ...p, recentAt: at("page", p.to) });
    for (const c of COMMANDS) out.push({ ...c });
    return out;
  }, [query, recents, stocks, themes, mentors]);

  const groups = useMemo(() => {
    const q = query.trim();
    // 没输入：最近 → 命令 → 页面（最近里已有的页面不再重复）
    if (!q) {
      const recentIds = new Set(items.filter((i) => i.group === GROUPS.recent).map((i) => `${i.kind}:${i.id}`));
      const pool = items.filter((i) => i.group === GROUPS.recent || i.group === GROUPS.command || (i.group === GROUPS.page && !recentIds.has(`page:${i.id}`)));
      return rankCommands(pool, "", [GROUPS.recent, GROUPS.command, GROUPS.page], 8);
    }
    return rankCommands(items, q, GROUP_ORDER, 6);
  }, [items, query]);
  const flat = useMemo(() => flattenGroups(groups), [groups]);
  useEffect(() => { setHi(0); }, [query]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${hi}"]`)?.scrollIntoView({ block: "nearest" });
  }, [hi]);

  const run = async (item: Item | undefined, mods: { meta: boolean; shift: boolean }) => {
    if (!item) return;
    switch (item.kind) {
      case "stock": {
        const name = item.label !== item.symbol ? item.label : undefined;
        if (mods.shift) {
          try { await addWatch(item.symbol); setNote(`${name ?? item.symbol} 已加入自选`); pushRecent({ kind: "stock", id: item.symbol, label: name ?? item.symbol, sub: item.symbol }); }
          catch (e) { setNote(e instanceof Error ? e.message : "没加上"); }
          return; // 留在面板里，可以接着加
        }
        close();
        if (mods.meta) { pushRecent({ kind: "stock", id: item.symbol, label: name ?? item.symbol, sub: item.symbol }); navigate(stockPageHref(item.symbol)); }
        else openStock(item.symbol, { name });
        return;
      }
      case "theme": pushRecent({ kind: "theme", id: item.to, label: item.label, sub: item.sub }); close(); navigate(item.to); return;
      case "person": pushRecent({ kind: "person", id: item.id, label: item.label, sub: item.sub }); close(); navigate(item.to); return;
      case "page": {
        pushRecent({ kind: "page", id: item.to, label: item.label, sub: item.sub });
        close();
        if (item.to === "/workbench?tab=research" || item.to === "/workbench?tab=debate") {
          const task = item.to.endsWith("debate") ? "debate" : "research";
          const stock = visibleStock(window.location, useStockDrawer.getState().current, !!useDrawerReplayAt.getState().at);
          if (!stock || (task === "debate" && !/^\d{6}$/.test(stock.symbol))) openTools(task);
          else {
            useStockDrawer.getState().close();
            const td = tradingDayActions.state();
            navigate(stockTaskHref(task, stock, window.location, td.verified ? td.latest : undefined));
          }
          return;
        }
        navigate(item.to, item.state ? { state: item.state } : undefined);
        return;
      }
      case "day": close(); tradingDayActions.setDate(item.day); return;
      case "command": {
        if (item.command === "help") { onHelp(); return; }
        close();
        if (item.command === "day-prev") tradingDayActions.step(-1);
        else if (item.command === "day-next") tradingDayActions.step(1);
        else if (item.command === "day-latest") tradingDayActions.goLatest();
        else if (item.command === "mode-toggle") tradingDayActions.toggleMode();
        else if (item.command === "ai-tools") openTools();
        else if (item.command === "ai-toggle") useAiDockState.getState().toggle();
        else if (item.command === "privacy") togglePrivacyMode();
        else if (item.command === "theme") toggleTheme();
      }
    }
  };

  const onKey = (e: ReactKeyboardEvent) => {
    if (isImeComposing(e)) return;
    const down = e.key === "ArrowDown" || (e.ctrlKey && e.key === "n");
    const up = e.key === "ArrowUp" || (e.ctrlKey && e.key === "p");
    if (down || up) { e.preventDefault(); setHi((h) => (flat.length ? (h + (down ? 1 : -1) + flat.length) % flat.length : 0)); return; }
    if (e.key === "Enter") { e.preventDefault(); void run(flat[hi], { meta: e.metaKey || e.ctrlKey, shift: e.shiftKey }); return; }
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
  };

  let index = -1;
  const current = flat[hi];
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-canvas/60 px-2 pt-[12vh] md:px-4" data-overlay-open
      onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div role="dialog" aria-modal="true" aria-label="命令面板" className="floating flex max-h-[70vh] w-full max-w-xl flex-col overflow-hidden" onKeyDown={onKey}>
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-3">
          <Search className="h-4 w-4 shrink-0 text-3" strokeWidth={1.75} />
          <input ref={input} value={query} onChange={(e) => { setQuery(e.target.value); setNote(null); }}
            role="combobox" aria-expanded="true" aria-controls="cmdk-list" aria-activedescendant={current ? `cmdk-${hi}` : undefined}
            aria-label="搜索代码、名称、拼音、页面或命令" placeholder="代码 / 名称 / 拼音，页面，命令"
            className="cmdk-input h-full min-w-0 flex-1 bg-transparent text-title text-1 outline-none placeholder:text-3" autoComplete="off" spellCheck={false} />
          {stocks.loading && <span className="text-micro text-3">搜索中</span>}
          <kbd className="hidden rounded-xs border border-line-strong px-1 font-sans text-micro text-3 md:inline">Esc</kbd>
        </div>
        <div ref={list} id="cmdk-list" role="listbox" aria-label="结果" className="min-h-0 flex-1 overflow-auto py-1">
          {groups.map((g) => (
            <div key={g.group} role="group" aria-label={g.group}>
              <p className="px-3 pb-1 pt-2 text-micro font-medium text-3">{g.group}</p>
              {g.items.map((item) => {
                index += 1;
                const i = index;
                const it = item as Item;
                const active = i === hi;
                return (
                  <div key={`${it.group}:${it.id}`} id={`cmdk-${i}`} data-index={i} role="option" aria-selected={active}
                    onMouseMove={() => { if (hi !== i) setHi(i); }}
                    onClick={(e) => void run(it, { meta: e.metaKey || e.ctrlKey, shift: e.shiftKey })}
                    className={cn("relative mx-1 flex h-8 cursor-pointer items-center gap-2 rounded px-2 text-body",
                      active ? "bg-selected text-1" : "text-1")}>
                    {active && <span aria-hidden="true" className="absolute inset-y-1.5 left-0 w-0.5 rounded-xs bg-accent" />}
                    <span className="min-w-0 truncate">{it.label}</span>
                    {it.sub && <span className={cn("shrink-0 text-caption text-3", it.kind === "stock" && "font-mono")}>{it.sub}</span>}
                    {it.kind === "stock" && it.tag && <span className="shrink-0 text-micro text-3">{it.tag}</span>}
                    <span className="ml-auto flex shrink-0 items-center gap-2 text-micro text-3">
                      {it.kind === "command" && it.hint && <kbd className="rounded-xs border border-line-strong px-1 font-sans text-2">{formatCombo(it.hint)}</kbd>}
                      {active && it.kind === "stock" && <>
                        <span>抽屉 <CornerDownLeft className="inline h-3 w-3" strokeWidth={1.75} /></span>
                        <span>完整页 {formatCombo("mod+enter")}</span>
                        <span>自选 {formatCombo("shift+enter")}</span>
                      </>}
                    </span>
                  </div>
                );
              })}
            </div>
          ))}
          {!flat.length && <p className="px-3 py-6 text-center text-body text-3">
            {stocks.loading ? "搜索中" : stocks.error ? `个股搜索没连上：${stocks.error}` : "没找到。代码、名称、拼音首字母都可以搜。"}
          </p>}
        </div>
        <div className="flex h-8 shrink-0 items-center gap-3 border-t border-line px-3 text-micro text-3">
          {note ? <span role="status" className="text-2">{note}</span> : <>
            <span><kbd className="font-sans">↑↓</kbd> 选择</span>
            <span><kbd className="font-sans">Enter</kbd> 打开</span>
            <span className="hidden sm:inline"><kbd className="font-sans">{formatCombo("mod+enter")}</kbd> 完整页</span>
            <span className="hidden sm:inline"><kbd className="font-sans">{formatCombo("shift+enter")}</kbd> 加自选</span>
          </>}
          <button type="button" onClick={onHelp} className="ml-auto hover:text-1">快捷键 ?</button>
        </div>
      </div>
    </div>
  );
}

function recentItem(r: RecentItem): Item {
  const base = { id: r.id, group: GROUPS.recent, label: r.label, sub: r.sub, recentAt: r.at };
  if (r.kind === "stock") return { ...base, kind: "stock", symbol: r.id, sub: r.id };
  if (r.kind === "page") return { ...base, kind: "page", to: r.id, state: PAGES.find((p) => p.to === r.id)?.state };
  if (r.kind === "person") return { ...base, kind: "person", to: `/distillation?mentor=${encodeURIComponent(r.id)}` };
  return { ...base, kind: "theme", to: r.id.startsWith("/") ? r.id : `/shortline/themes?theme=${encodeURIComponent(r.id)}` };
}
