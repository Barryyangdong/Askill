import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, Check, ChevronDown, Copy, Ellipsis, LayoutDashboard, Pencil, Plus, Search, Star, Trash2, X } from "lucide-react";
import { isImeComposing } from "../../../../core/lib/hotkeys";
import { BOARD_COLS, todayPanelMeta } from "../todayBoard";
import { sortItems } from "./grid";
import { useBoardStore } from "./stores";
import {
  TEMPLATE_MAX, TEMPLATE_NAME_MAX, legacyCopyNote, templateNameIssue, templateOf, templateTitle,
  uniqueName, userTemplates, type BoardPanelItem, type BoardTemplate,
} from "./templates";
import { watchPreset, watchPresetNames } from "./WatchStudio";
import "./templateManager.css";

type View = "list" | "manage" | "create" | "rename" | "delete";
type Control = { open: boolean; onOpenChange: (open: boolean) => void };

export function TemplateButton({ open, onOpenChange }: Control) {
  const anchor = useRef<HTMLButtonElement>(null);
  const { doc, activeId, saving, draft } = useBoardStore();
  const current = templateTitle(templateOf(doc, activeId));
  return <>
    <button className="wt-switch" ref={anchor} type="button" aria-label="管理模板" aria-haspopup="dialog" aria-expanded={open}
      title={`切换、新建与管理模板 · 当前使用${current}`} disabled={saving || !!draft}
      onClick={() => onOpenChange(true)} onKeyDown={e => {
        if (e.key === "ArrowDown") { e.preventDefault(); onOpenChange(true); }
      }}>
      {doc.templates.length > 1 && <span>{current}</span>}<ChevronDown size={15} aria-hidden />
    </button>
    {open && !draft && createPortal(<TemplateManager anchor={anchor} close={() => onOpenChange(false)} />, document.body)}
  </>;
}

/** 用真实格子画出首屏结构，不挂载看板、不读取行情。 */
function LayoutMap({ items }: { items: BoardPanelItem[] }) {
  const visible = sortItems(items).filter(t => t.y < 32);
  const height = Math.min(32, Math.max(1, ...visible.map(t => t.y + t.h)));
  return <svg className="wt-map" viewBox="0 0 72 46" aria-hidden>
    {visible.length ? visible.map((t, i) => <rect key={t.i} x={t.x * 72 / BOARD_COLS + 1} y={t.y / height * 46 + 1}
      width={Math.max(1, t.w * 72 / BOARD_COLS - 2)} height={Math.max(1, Math.min(t.h, height - t.y) / height * 46 - 2)}
      rx="1.5" fill="currentColor" opacity={i < 2 ? 0.9 : 0.48} />)
      : <path d="M36 13v20M26 23h20" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />}
  </svg>;
}

function TemplateIdentity({ template: t, primary }: { template: BoardTemplate; primary: boolean }) {
  const titles = sortItems(t.items).slice(0, 3).map(it => todayPanelMeta(it.panel)?.title).filter(Boolean);
  return <>
    <LayoutMap items={t.items} />
    <span className="wt-identity">
      <span className="wt-title"><strong>{templateTitle(t)}</strong>{t.builtin && <small>内置</small>}
        {primary && <small className="wt-default"><Star size={10} fill="currentColor" aria-hidden />默认</small>}
      </span>
      <span className="wt-sample">{t.items.length} 个面板{t.deck ? " · 首屏速览" : ""}{titles.length ? " · " + titles.join("、") : ""}</span>
    </span>
  </>;
}

const labels: Record<View, string> = {
  list: "盯盘模板", manage: "管理模板", create: "新建模板", rename: "重命名", delete: "删除模板",
};

export function TemplateManager({ anchor, close }: { anchor: RefObject<HTMLButtonElement | null>; close: () => void }) {
  const box = useRef<HTMLDialogElement>(null);
  const s = useBoardStore();
  const { doc, saving, activeId } = s;
  const current = templateOf(doc, activeId);
  const [page, setPage] = useState<View>("list");
  const [targetId, setTarget] = useState<string>();
  const [name, setName] = useState("");
  const [source, setSource] = useState(0);
  const [query, search] = useState("");
  const [feedback, report] = useState("");
  const [asDefault, setDefault] = useState(false);
  const target = doc.templates.find(t => t.id === targetId);
  const from = target ?? current;
  const copy = page === "create" && !!target;
  const count = userTemplates(doc).length;
  const full = count >= TEMPLATE_MAX;
  const readOnly = s.sync !== "server" || !!s.conflict;
  const issue = templateNameIssue(doc, name, page === "rename" ? targetId : undefined);
  const candidates = useMemo(() => [
    { title: "空白看板", items: [] as BoardPanelItem[], deck: false },
    ...watchPresetNames.map(title => ({ title, items: watchPreset(title), deck: false })),
    { title: templateTitle(from), items: from.items, deck: !!from.deck },
  ], [from]);
  const filtered = doc.templates.filter(t => [t.name, templateTitle(t)].some(n => n.toLowerCase().includes(query.trim().toLowerCase())));
  const note = target && legacyCopyNote(target, doc);
  const go = (view: View) => { report(""); setPage(view); if (s.saveError) s.dismissNotice(); };
  const back = () => {
    if (page === "list") { close(); return; }
    go(page === "manage" || (page === "create" && !copy) ? "list" : "manage");
  };
  const create = (t?: BoardTemplate) => {
    setName(uniqueName(doc, t ? templateTitle(t) + " 副本" : "我的看板"));
    setTarget(t?.id);
    setDefault(false);
    setSource(t ? candidates.length - 1 : 0);
    go("create");
  };
  const begin = (edit?: BoardTemplate) => {
    const seed = candidates[source]!;
    if (edit) void s.startEdit(undefined, edit.id);
    else void s.newTemplate({ name: name.trim(), items: seed.items, deck: seed.deck, asDefault });
    if (useBoardStore.getState().draft) close();
  };
  const change = async (doIt: Promise<void>, status: string) => {
    await doIt;
    if (useBoardStore.getState().saveError) return;
    search(""); setPage("list"); report(status);
  };

  useLayoutEffect(() => {
    const dialog = box.current!;
    const position = () => {
      const rect = anchor.current?.getBoundingClientRect();
      if (!rect) return;
      dialog.style.setProperty("--wt-left", Math.max(12, Math.min(window.innerWidth - 404, rect.right - 392)) + "px");
      dialog.style.setProperty("--wt-top", Math.max(12, Math.min(rect.bottom + 8, window.innerHeight - 510)) + "px");
    };
    position();
    dialog.showModal();
    window.addEventListener("resize", position);
    return () => { window.removeEventListener("resize", position); dialog.close(); };
  }, [anchor]);

  useLayoutEffect(() => {
    const dialog = box.current!;
    const input = dialog.querySelector<HTMLInputElement>(".wt-name");
    if (input) { input.focus(); input.select(); return; }
    const next = dialog.querySelector<HTMLElement>('[data-focus], [aria-current="true"]');
    (next ?? dialog.querySelector<HTMLElement>(".wt-back, .wt-dismiss"))?.focus({ preventScroll: true });
    next?.scrollIntoView({ block: "nearest" });
  }, [page]);

  const keys = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (isImeComposing(e) || e.target instanceof HTMLInputElement || saving) return;
    const buttons = Array.from(box.current!.querySelectorAll<HTMLButtonElement>(".wt-content button:not(:disabled):not(.wt-more)"));
    const i = buttons.indexOf(e.target as HTMLButtonElement);
    if (!buttons.length || !["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const pos = e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1 : i + (e.key === "ArrowDown" ? 1 : -1);
    buttons[(pos + buttons.length) % buttons.length]?.focus();
  };
  return <dialog ref={box} className="wt-dialog" aria-label="盯盘模板" data-overlay-open data-capture-skip
    onKeyDown={keys} onClick={e => { if (e.target === e.currentTarget && !saving) close(); }}
    onCancel={e => { e.preventDefault(); if (!saving) back(); }}>
    <div className="wt-frame" aria-busy={saving}>
      <header>
        {page !== "list" && <button type="button" className="wt-back" aria-label="返回" onClick={back} disabled={saving}><ArrowLeft size={17} /></button>}
        <h2>{copy ? "复制模板" : labels[page]}</h2>
        {page === "list" && <span className="wt-capacity">个人 {count} / {TEMPLATE_MAX}</span>}
        <button className="wt-dismiss" type="button" aria-label="关闭模板管理" disabled={saving} onClick={close}><X size={17} /></button>
      </header>
      {page === "list" && doc.templates.length > 6 && <label className="wt-search"><Search size={15} aria-hidden />
        <input aria-label="搜索模板" placeholder="搜索模板" value={query} onChange={e => search(e.target.value)} /></label>}
      <div className="wt-content" key={page}>
        {page === "list" && <>
          {filtered.map(t => {
            const old = legacyCopyNote(t, doc);
            return <div key={t.id} className="wt-row" data-active={t.id === activeId || undefined}>
              <button className="wt-choose" type="button" title={templateTitle(t)} aria-current={activeId === t.id}
                aria-label={"切换到" + templateTitle(t)} disabled={saving}
                onClick={() => { s.setActive(t.id); close(); }}>
                <TemplateIdentity template={t} primary={doc.defaultId === t.id} />
                {activeId === t.id && <Check aria-label="当前使用" size={16} strokeWidth={2.4} />}
              </button>
              <button className="wt-more" type="button" aria-label={"管理" + templateTitle(t)} title="管理此模板"
                onClick={() => { setTarget(t.id); go("manage"); }}><Ellipsis size={18} /></button>
              {old && <p className="wt-old">{old}</p>}
            </div>;
          })}
          {!filtered.length && <p className="wt-help">没有找到匹配的模板。<button type="button" onClick={() => search("")}>清除搜索</button></p>}
        </>}
        {page === "manage" && target && <>
          <div className="wt-summary"><TemplateIdentity template={target} primary={doc.defaultId === target.id} /></div>
          {note && <p className="wt-help">{note}</p>}
          <div className="wt-actions">
            <button type="button" disabled={readOnly || saving || doc.defaultId === target.id}
              onClick={() => void change(s.makeDefault(target.id), "下次打开盯盘将使用「" + templateTitle(target) + "」")}>
              <Star size={16}/>{doc.defaultId === target.id ? "已设为默认" : "设为默认"}</button>
            {!target.builtin && <button type="button" disabled={readOnly || saving}
              onClick={() => { setName(target.name); go("rename"); }}><Pencil size={16}/>重命名</button>}
            <button type="button" disabled={readOnly || saving || full}
              onClick={() => create(target)}><Copy size={16}/>复制模板</button>
            {!target.builtin && <button type="button" disabled={readOnly || saving}
              onClick={() => begin(target)}><LayoutDashboard size={16}/>编辑布局</button>}
            {!target.builtin && <button type="button" className="wt-danger" disabled={readOnly || saving}
              onClick={() => go("delete")}><Trash2 size={16}/>删除模板</button>}
          </div>
          {target.builtin && <p className="wt-help">完整看板由系统提供。复制后可自由编排，原版始终保留。</p>}
        </>}
        {(page === "create" || page === "rename") && <form onSubmit={e => {
          e.preventDefault();
          if (issue || saving || readOnly) return;
          if (page === "create") begin();
          else if (target && target.name !== name.trim()) void change(s.renameTemplate(target.id, name), "模板已改名");
        }}>
          <label className="wt-label">模板名称<input className="wt-name" value={name} maxLength={TEMPLATE_NAME_MAX} aria-invalid={!!issue}
            onChange={e => setName(e.target.value)} placeholder="例如，午后观察" disabled={saving} /></label>
          {issue && <p role="alert" className="wt-error">{issue}</p>}
          {page === "create" && <>
            {copy ? <p className="wt-help">沿用「{templateTitle(from)}」的 {from.items.length} 个面板、尺寸和联动分组。原模板保持不变。</p> :
              <fieldset><legend>从哪里开始</legend>
                <div className="wt-seeds">{candidates.map((c, i) =>
                  <button key={i} type="button" aria-pressed={source === i} onClick={() => setSource(i)} title={c.title}>
                    <LayoutMap items={c.items} /><span><strong>{i === candidates.length - 1 ? "当前布局" : c.title}</strong>
                      <small>{c.items.length ? c.items.length + " 个面板" : "自由添加"}</small></span>
                  </button>)}</div>
              </fieldset>}
            <label className="wt-check"><input type="checkbox" checked={asDefault} onChange={e => setDefault(e.target.checked)} />保存后设为默认</label>
          </>}
          <div className="wt-confirm">
            <button type="button" onClick={back} disabled={saving}>取消</button>
            <button className="wt-primary" type="submit" disabled={!!issue || saving || readOnly || (page === "rename" && target?.name === name.trim())}>
              {page === "create" ? "开始编排" : "确认改名"}</button>
          </div>
        </form>}
        {page === "delete" && target && <>
          <h3>删除「{target.name}」？</h3>
          <p className="wt-help">此操作无法撤销。{target.id === doc.defaultId ? "下次打开盯盘将使用内置的完整看板。" : ""}
            {activeId === target.id ? "当前看板将切换至「" + templateTitle(templateOf(doc, target.id === doc.defaultId ? "builtin" : doc.defaultId)) + "」。" : "当前看板不变。"}</p>
          <div className="wt-confirm">
            <button type="button" data-focus onClick={back} disabled={saving}>取消</button>
            <button type="button" className="wt-destructive" disabled={saving || readOnly}
              onClick={() => void change(s.removeTemplate(target.id), "模板已删除")}>确认删除</button>
          </div>
        </>}
      </div>
      {feedback && <p role="status" className="wt-feedback">{feedback}</p>}
      {s.saveError && <p role="alert" className="wt-error">{s.saveError} <button type="button" disabled={saving} onClick={async () => {
        await s.reloadServer(); setPage("list"); search("");
      }}>重新加载</button></p>}
      {page === "list" && <footer>
        <p>{readOnly ? "当前仅可切换，连接后可管理模板" : full ? "已达上限，可先删除不用的个人模板" : <span className="wt-legend"><Check size={14} aria-hidden />当前使用<Star size={12} fill="currentColor" aria-hidden />默认打开</span>}</p>
        <button type="button" className="wt-primary" disabled={full || readOnly || saving} onClick={() => create()}><Plus size={15} />新建模板</button>
      </footer>}
    </div>
  </dialog>;
}
