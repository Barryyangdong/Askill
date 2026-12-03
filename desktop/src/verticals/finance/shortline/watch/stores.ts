/**
 * 盯盘看板带状态的那一层（zustand）：模版与编辑态、联动选中、回放时钟、封盘。
 * 规则都在同目录的纯函数里（templates.ts / link.ts / replay.ts / lockdown.ts），这里只管存、取和落盘。
 * 落盘经 storage.ts 的适配层：现在是本机浏览器；切服务端只改 storage.ts 里的 WATCH_STORE_KIND。
 */
import { create } from "zustand";
import { callBackend } from "@/lib/backend";
import { BOARD_COLS } from "../todayBoard";
import { moveItem, nudgeItem, resizeItem } from "./grid";
import { selectStock, selectTheme, clearGroup, type LinkedStock, type LinkState } from "./link";
import {
  defaultLockDoc, forceUnlock, parseLockDoc, startTempLock, updateLockConfig, type LockConfig, type LockDoc, type LockNow, type LockPage,
} from "./lockdown";
import { initialReplay, replayReducer, type ReplayAction, type ReplayState } from "./replay";
import { watchDocStore } from "./storage";
import {
  addPanel, cleanName, createTemplate, defaultItems, deleteTemplate, parseTemplateDoc, removePanel, saveTemplate, setDefaultTemplate, setPanelLink,
  setTemplateLinks, templateOf, type BoardPanelItem, type BoardTemplate, type TemplateDoc,
} from "./templates";

const call = (path: string, init?: { method?: string; body?: string }) => callBackend<unknown>(path, init);
const templateStore = watchDocStore("templates", call);
const lockDocStore = watchDocStore("lockdown", call);

// ---------------------------------------------------------------- 模版、编辑态、联动

interface BoardStore {
  doc: TemplateDoc;
  /** 正在看哪一套（刷新页面后回到默认那套） */
  activeId: string;
  /** 编辑态：改的是 draft，点「完成」才写回 doc */
  draft: BoardTemplate | null;
  /** 存不上时的说明 */
  saveError: string | null;
  hydrate: () => void;
  setActive: (id: string) => void;
  startEdit: () => void;
  cancelEdit: () => void;
  finishEdit: () => void;
  newTemplate: () => void;
  removeTemplate: () => void;
  makeDefault: () => void;
  rename: (name: string) => void;
  resetDraft: () => void;
  clearDraft: () => void;
  add: (panel: string) => void;
  remove: (i: string) => void;
  setItems: (items: BoardPanelItem[]) => void;
  move: (i: string, x: number, y: number) => void;
  resize: (i: string, w: number, h: number) => void;
  nudge: (i: string, key: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown", resizing: boolean) => void;
  /** 联动编号：编辑态改 draft；平时直接改当前模版并保存 */
  setLink: (i: string, link: number) => void;
  pickStock: (group: number, stock: LinkedStock | null) => void;
  pickTheme: (group: number, theme: string | null) => void;
  clearLink: (group: number) => void;
}

const initialDoc = parseTemplateDoc(templateStore.peek());
let hydrated = false;

export const useBoardStore = create<BoardStore>((set, get) => {
  const persist = (doc: TemplateDoc) => {
    set({ doc, saveError: null });
    void templateStore.save(doc).catch(e => set({ saveError: `模版没存上：${e instanceof Error ? e.message : String(e)}` }));
  };
  const current = () => templateOf(get().doc, get().activeId);
  const editItems = (fn: (items: BoardPanelItem[]) => BoardPanelItem[]) => { const d = get().draft; if (d) set({ draft: { ...d, items: fn(d.items) } }); };
  const editLinks = (fn: (links: LinkState) => LinkState) => {
    const { draft } = get();
    if (draft) { set({ draft: { ...draft, links: fn(draft.links) } }); return; }
    const t = current();
    const links = fn(t.links);
    if (links !== t.links) persist(setTemplateLinks(get().doc, t.id, links));
  };
  return {
    doc: initialDoc, activeId: initialDoc.defaultId, draft: null, saveError: null,
    hydrate: () => {
      if (hydrated || templateStore.kind === "local") return;
      hydrated = true;
      // 服务端的那份回来后盖上本机缓存；服务端没存过就把本机的传上去
      void templateStore.load().then(raw => {
        if (raw == null) { void templateStore.save(get().doc).catch(() => {}); return; }
        const doc = parseTemplateDoc(raw);
        if (!get().draft) set({ doc, activeId: doc.templates.some(t => t.id === get().activeId) ? get().activeId : doc.defaultId });
      }).catch(e => set({ saveError: `模版没从服务端取到，先用本机的：${e instanceof Error ? e.message : String(e)}` }));
    },
    setActive: id => { if (!get().draft && get().doc.templates.some(t => t.id === id)) set({ activeId: id }); },
    startEdit: () => { const t = current(); set({ draft: { ...t, items: t.items.map(it => ({ ...it })), links: { ...t.links } } }); },
    cancelEdit: () => set({ draft: null }),
    finishEdit: () => { const d = get().draft; if (!d) return; set({ draft: null }); persist(saveTemplate(get().doc, d)); },
    newTemplate: () => {
      const made = createTemplate(get().doc, undefined, current());
      if (!made) { set({ saveError: "模版已经到上限了，先删一套。" }); return; }
      persist(made.doc);
      const t = templateOf(made.doc, made.id);
      set({ activeId: made.id, draft: { ...t, items: t.items.map(it => ({ ...it })) } });
    },
    removeTemplate: () => {
      const id = get().activeId;
      const doc = deleteTemplate(get().doc, id);
      if (doc === get().doc) return;
      set({ draft: null, activeId: doc.defaultId });
      persist(doc);
    },
    makeDefault: () => persist(setDefaultTemplate(get().doc, get().activeId)),
    rename: name => { const d = get().draft; if (d) set({ draft: { ...d, name: name.slice(0, 32) } }); },
    resetDraft: () => editItems(() => defaultItems()),
    clearDraft: () => editItems(() => []),
    add: panel => editItems(items => addPanel(items, panel)),
    remove: i => editItems(items => removePanel(items, i)),
    setItems: items => editItems(() => items),
    move: (i, x, y) => editItems(items => moveItem(items, i, x, y, BOARD_COLS)),
    resize: (i, w, h) => editItems(items => resizeItem(items, i, w, h, BOARD_COLS)),
    nudge: (i, key, resizing) => editItems(items => nudgeItem(items, i, key, resizing, BOARD_COLS)),
    setLink: (i, link) => {
      if (get().draft) { editItems(items => setPanelLink(items, i, link)); return; }
      const t = current();
      persist(saveTemplate(get().doc, { ...t, items: setPanelLink(t.items, i, link) }));
    },
    pickStock: (group, stock) => editLinks(links => selectStock(links, group, stock)),
    pickTheme: (group, theme) => editLinks(links => selectTheme(links, group, theme)),
    clearLink: group => editLinks(links => clearGroup(links, group)),
  };
});

/** 正在显示的那一套（编辑态是草稿） */
export const useShownTemplate = (): BoardTemplate => useBoardStore(s => s.draft ?? templateOf(s.doc, s.activeId));
export const draftName = (t: BoardTemplate, fallback: string) => cleanName(t.name, fallback);

// ---------------------------------------------------------------- 回放

interface ReplayStore extends ReplayState { dispatch: (a: ReplayAction) => void }
export const useReplayStore = create<ReplayStore>((set, get) => ({
  ...initialReplay(),
  dispatch: a => { const { dispatch: _d, ...state } = get(); set(replayReducer(state, a)); },
}));

// ---------------------------------------------------------------- 封盘

interface LockStore {
  doc: LockDoc;
  error: string | null;
  hydrate: () => void;
  configure: (patch: Partial<Omit<LockConfig, "pages">> & { pages?: Partial<Record<LockPage, boolean>> }, now: LockNow) => boolean;
  tempLock: (until: number, now: LockNow) => boolean;
  unlock: (phrase: string, reason: string, now: LockNow) => boolean;
  clearError: () => void;
}
let lockHydrated = false;
export const useLockStore = create<LockStore>((set, get) => {
  const apply = (r: { doc: LockDoc; error: string | null }) => {
    if (r.error) { set({ error: r.error }); return false; }
    set({ doc: r.doc, error: null });
    void lockDocStore.save(r.doc).catch(e => set({ error: `封盘设置没存上：${e instanceof Error ? e.message : String(e)}` }));
    return true;
  };
  return {
    doc: parseLockDoc(lockDocStore.peek() ?? defaultLockDoc()), error: null,
    hydrate: () => {
      if (lockHydrated || lockDocStore.kind === "local") return;
      lockHydrated = true;
      void lockDocStore.load().then(raw => { if (raw == null) void lockDocStore.save(get().doc).catch(() => {}); else set({ doc: parseLockDoc(raw) }); })
        .catch(e => set({ error: `封盘设置没从服务端取到，先用本机的：${e instanceof Error ? e.message : String(e)}` }));
    },
    configure: (patch, now) => apply(updateLockConfig(get().doc, patch, now)),
    tempLock: (until, now) => apply(startTempLock(get().doc, until, now)),
    unlock: (phrase, reason, now) => apply(forceUnlock(get().doc, phrase, reason, now)),
    clearError: () => set({ error: null }),
  };
});
