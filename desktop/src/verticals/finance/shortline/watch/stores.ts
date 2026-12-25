/**
 * 盯盘看板带状态的那一层（zustand）：模版与编辑态、联动选中、回放时钟、封盘。
 * 规则都在同目录的纯函数里（templates.ts / link.ts / replay.ts / lockdown.ts），这里只管存、取和落盘。
 * 模版、封盘都以服务端为准（storage.ts 的 LayoutsRemote / LockRemote），本机只留缓存；
 * createBoardStore / createLockStore 收注入的服务端接口和存储，测试时换成假的。
 */
import { create } from "zustand";
import { callBackend } from "@/lib/backend";
import { BOARD_COLS } from "../todayBoard";
import type { LayoutsView, LockConfig, LockState, LockView } from "../watchTypes";
import { moveItem, nudgeItem, resizeItem } from "./grid";
import { selectStock, selectTheme, clearGroup, parseLinkState, validGroup, type LinkedStock, type LinkState } from "./link";
import { beijingClock, defaultLockConfig, legacyLockConfig, parseLockView, sameConfig, sortWindows, staleState, windowsIssue } from "./lockdown";
import { initialReplay, replayReducer, type ReplayAction, type ReplayState } from "./replay";
import {
  LOCAL_KEYS, browserStorage, errorText, isConflict, layoutsRemote, localDocStore, lockRemote, readFlag, readJson, writeFlag, writeJson,
  type KeyValue, type LayoutsRemote, type LockRemote,
} from "./storage";
import {
  BUILTIN_TEMPLATE_ID, TEMPLATE_MAX, TEMPLATE_NAME_MAX, addPanel, cleanName, defaultItems, docOfLayouts, layoutDocOf, migrationPlan, parseItems, parseTemplateDoc, removePanel,
  sameLayout, templateNameIssue, saveTemplate, setPanelLink, setTemplateLinks, templateOf, uniqueName, userTemplates, type BoardPanelItem, type BoardTemplate, type TemplateDoc,
} from "./templates";

const call = (path: string, init?: { method?: string; body?: string }) => callBackend<unknown>(path, init);

// ---------------------------------------------------------------- 模版、编辑态、联动

export type BoardSync = "pending" | "server" | "offline";
export interface TemplateConflict {
  /** 哪一套对不上 */
  id: string; name: string;
  /** 服务端的原话 */
  message: string;
}
export type TemplateSeed = Pick<BoardTemplate, "name" | "items" | "deck"> & { asDefault?: boolean };
export interface BoardStore {
  doc: TemplateDoc;
  /** 正在看哪一套（刷新页面后回到默认那套） */
  activeId: string;
  /** 编辑态：改的是 draft，点「完成」才存到服务端 */
  draft: BoardTemplate | null;
  saving: boolean;
  draftDefault: boolean;
  setDraftDefault: (on: boolean) => void;
  setDeck: (on: boolean) => void;
  canUndo: boolean;
  canRedo: boolean;
  undo: () => void;
  redo: () => void;
  /** pending = 还没从服务端取到（先显示本机缓存）；server = 和服务端同步；offline = 服务端取不到，显示的是本机缓存，不能改 */
  sync: BoardSync;
  /** 说明（迁移了几套、内置模版复制成了哪套、服务端没取到） */
  notice: string | null;
  /** 存不上时的说明 */
  saveError: string | null;
  /** 存的时候服务端说这套在别处改过了：页面留着我这份，等用户选「重载服务端版本」或「用我的覆盖」 */
  conflict: TemplateConflict | null;
  hydrate: () => Promise<void>;
  /** 重新读服务端的全部模版（丢掉本机还没存上去的改动） */
  reloadServer: () => Promise<void>;
  /** 冲突时：拿服务端现在的版本号，把我这份整份盖上去 */
  overwriteMine: () => Promise<void>;
  dismissNotice: () => void;
  setActive: (id: string) => void;
  /** 进编辑态。内置模版只在内存里复制，保存前不占名额、不换默认。 */
  initialPanel?: string;
  draftBase: BoardTemplate | null;
  startEdit: (initialPanel?: string, id?: string) => Promise<void>;
  cancelEdit: () => void;
  finishEdit: () => Promise<void>;
  newTemplate: (seed?: TemplateSeed) => Promise<void>;
  renameTemplate: (id: string, name: string) => Promise<void>;
  removeTemplate: (id?: string) => Promise<void>;
  makeDefault: (id?: string) => Promise<void>;
  rename: (name: string) => void;
  resetDraft: () => void;
  clearDraft: () => void;
  add: (panel: string) => void;
  remove: (i: string) => void;
  setItems: (items: BoardPanelItem[], deck?: boolean) => void;
  move: (i: string, x: number, y: number) => void;
  resize: (i: string, w: number, h: number) => void;
  nudge: (i: string, key: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown", resizing: boolean) => void;
  /** 内置看板更改联动只进入可撤销草稿，确认保存后才创建模板。 */
  setLink: (i: string, link: number) => Promise<void>;
  /** 联动选中：改得勤，攒一会儿再存；内置模版的选中只记在本机 */
  pickStock: (group: number, stock: LinkedStock | null) => void;
  pickTheme: (group: number, theme: string | null) => void;
  clearLink: (group: number) => void;
  /** 把攒着的联动选中现在就存上去（测试、离开页面前用） */
  flushLinks: () => Promise<void>;
}

const OFFLINE_EDIT = "服务端还没连上，模版暂时不能改（显示的是本机存的那份）。";
type BoardEdit = Pick<BoardTemplate, "items" | "deck">;
const snapshot = ({ items, deck }: BoardTemplate): BoardEdit => ({ items, deck });
const HISTORY_LIMIT = 60;
// 服务端允许指定新模版的 id。一次编辑固定用同一 id，避免丢失保存响应后重试又建一套。
const newDraftId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
const EMPTY_LAYOUTS: LayoutsView = { schema: 2, cols: BOARD_COLS, default_id: BUILTIN_TEMPLATE_ID, layouts: [], limits: { layouts: TEMPLATE_MAX, items: 80, doc_bytes: 256 * 1024, name: TEMPLATE_NAME_MAX } };

/** 从内置看板进入编辑后，只有布局或名称真的改变才需要另存。明确新建的模板没有基线。 */
export function draftChanged({ draft, draftBase, draftDefault, doc }: BoardStore): boolean {
  if (!draft) return false;
  return !draftBase || !sameLayout(draft, draftBase) || cleanName(draft.name, "") !== draftBase.name ||
    (draft.version != null && draftDefault && doc.defaultId !== draft.id);
}

export function createBoardStore({ remote, storage, debounceMs = 800 }: { remote: LayoutsRemote; storage: KeyValue | null; debounceMs?: number }) {
  const cache = localDocStore(LOCAL_KEYS.templates, storage);
  let builtinLinks: LinkState = parseLinkState(readJson(storage, LOCAL_KEYS.builtinLinks));
  const cached = cache.peek();
  // 本机缓存：切服务端之前存的旧文档也照样先画出来（迁移在第一次连上服务端时做）
  const initialDoc = cached == null ? docOfLayouts(EMPTY_LAYOUTS, { [BUILTIN_TEMPLATE_ID]: builtinLinks }) : parseTemplateDoc(cached);
  let deferred: TemplateDoc | null = null;
  let asked = false;
  /** 用户自己切过模版：服务端的清单回来后不再跳回默认那套 */
  let touched = false;
  /** 联动选中改过、还没存上去的模版 */
  const dirty = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** 冲突时我这份 */
  let mine: BoardTemplate | null = null;
  // 对服务端的读写排成一队：后一个动作用前一个返回的版本号
  let chain: Promise<unknown> = Promise.resolve();
  const run = <T,>(job: () => Promise<T>): Promise<T> => { const p = chain.then(job, job); chain = p.catch(() => {}); return p; };

  return create<BoardStore>((set, get) => {
    const current = () => templateOf(get().doc, get().activeId);
    const apply = (view: LayoutsView, activeId?: string) => {
      const keep: Record<string, LinkState> = { [BUILTIN_TEMPLATE_ID]: builtinLinks };
      for (const id of dirty) { const t = get().doc.templates.find(x => x.id === id); if (t) keep[id] = t.links; }
      const doc = docOfLayouts(view, keep);
      cache.save(deferred ? { ...doc, deferred } : doc);
      const want = activeId ?? (touched || get().draft ? get().activeId : doc.defaultId);
      set({ doc, sync: "server", activeId: doc.templates.some(t => t.id === want) ? want : doc.defaultId });
      return doc;
    };
    const fail = (what: string, e: unknown) => set({ saveError: `${what}：${errorText(e)}` });
    const online = () => {
      if (get().sync === "server") return true;
      set({ saveError: OFFLINE_EDIT });
      void get().hydrate();
      return false;
    };
    /** 服务端新建出来的那一套（清单里多出来的 id） */
    const added = (before: TemplateDoc, view: LayoutsView): string | null => view.layouts.find(l => !l.builtin && !before.templates.some(t => t.id === l.id))?.id ?? null;

    const migrate = async (view: LayoutsView): Promise<LayoutsView> => {
      if (readFlag(storage, LOCAL_KEYS.templatesMigrated)) return view;
      const raw = cache.peek();
      let out = view, moved = 0;
      if (raw != null) {
        // 满额时，把仍待迁移的布局和浏览器缓存一起保存。腾出空间后只补迁剩余的模板。
        const pending = typeof raw === "object" && "deferred" in raw ? raw.deferred : null;
        const local = parseTemplateDoc(pending ?? raw);
        if (pending && typeof pending === "object" && "defaultId" in pending && pending.defaultId === "") local.defaultId = "";
        const plan = migrationPlan(local, docOfLayouts(view));
        let defaultId: string | null = null;
        for (const [k, t] of plan.create.entries()) {
          const before = docOfLayouts(out);
          out = await remote.act({ action: "save", name: t.name, doc: layoutDocOf(t) });
          moved++;
          if (k === plan.defaultIndex) defaultId = added(before, out);
        }
        if (defaultId && out.default_id === BUILTIN_TEMPLATE_ID) out = await remote.act({ action: "set_default", id: defaultId });
        if (plan.deferred.length) {
          const defaultId = plan.deferred.some(t => t.id === local.defaultId) ? local.defaultId : "";
          deferred = { version: local.version, defaultId, templates: plan.deferred };
          set({ notice: `已达 ${TEMPLATE_MAX} 套上限，还有 ${plan.deferred.length} 套旧模板保留在此浏览器。腾出位置后刷新页面即可继续同步。` });
          return out;
        }
      }
      deferred = null;
      writeFlag(storage, LOCAL_KEYS.templatesMigrated);
      if (moved) set({ notice: `本机原来存的 ${moved} 套模版已经迁到服务端，以后换浏览器也在。` });
      return out;
    };
    const load = () => run(async () => {
      try {
        apply(await migrate(await remote.list()));
        if (get().sync === "server" && get().notice?.startsWith("模版没从服务端取到")) set({ notice: null });
        return true;
      } catch (e) {
        asked = false;
        set({ sync: "offline", notice: `模版没从服务端取到（${errorText(e)}），先显示本机存的那份；连上之前不能改模版。` });
        return false;
      }
    });

    /** 整份存一套；别处改过 → 记下冲突，页面上留着我这份 */
    const push = (t: BoardTemplate, base: BoardTemplate, what: string) => run(async () => {
      try {
        // 只跟进排在前面的同布局写入，不能用刚合并的其他设备版本覆盖其布局或名称。
        const latest = get().doc.templates.find(x => x.id === t.id);
        const version = latest && latest.name === base.name && sameLayout(latest, base) ? latest.version : t.version;
        apply(await remote.act({ action: "save", id: t.id, name: t.name, doc: layoutDocOf(t), version }));
        set({ saveError: null, conflict: null });
        mine = null;
        return true;
      } catch (e) {
        if (isConflict(e)) { mine = t; set({ conflict: { id: t.id, name: t.name, message: errorText(e) } }); } else fail(what, e);
        return false;
      }
    });

    const flush = async () => {
      if (timer) { clearTimeout(timer); timer = null; }
      for (const id of [...dirty]) {
        await run(async () => {
          const t = get().doc.templates.find(x => x.id === id);
          dirty.delete(id);
          if (!t || t.builtin || t.version == null) return;
          const body = (version: number, from: BoardTemplate) => ({ action: "save" as const, id, name: from.name, doc: layoutDocOf({ ...from, links: t.links }), version });
          try {
            const doc = apply(await remote.act(body(t.version, t)));
            // 打开编辑前点过的联动选择刚写完，跟进自己这次写入的版本；其他设备改过时仍保留原来的版本做冲突检测。
            const draft = get().draft;
            if (draft?.id === id && draft.version === t.version) set({ draft: { ...draft, version: templateOf(doc, id).version } });
          } catch (e) {
            if (!isConflict(e)) { fail("联动选中没存上", e); return; }
            // 只是换了选中：别处改的版面留着，把我的选中并上去再存一次
            try {
              const fresh = docOfLayouts(await remote.list(), { [id]: t.links });
              const theirs = fresh.templates.find(x => x.id === id);
              apply(theirs && theirs.version != null ? await remote.act(body(theirs.version, theirs)) : await remote.list());
            } catch (again) { fail("联动选中没存上", again); }
          }
        });
      }
    };
    const past: BoardEdit[] = [], future: BoardEdit[] = [];
    let originalName = "";
    let alreadyDefault = false;
    const endDraft = () => {
      past.length = future.length = 0;
      mine = null;
      set({ draft: null, draftBase: null, initialPanel: undefined, draftDefault: false, canUndo: false, canRedo: false, conflict: null, saveError: null });
    };
    const beginDraft = (create: boolean, initialPanel?: string, id?: string, seed?: TemplateSeed) => {
      const { doc, draft, saving, conflict } = get();
      if (draft || saving || conflict || !online()) return;
      const from = id ? doc.templates.find(t => t.id === id) : current();
      if (!from) return;
      const copying = create || from.builtin;
      if (copying && userTemplates(doc).length >= TEMPLATE_MAX) {
        set({ saveError: `已达 ${TEMPLATE_MAX} 套上限，请在「管理模板」中整理后再新建。` });
        return;
      }
      const name = seed?.name ?? (create ? uniqueName(doc, `模版 ${userTemplates(doc).length + 1}`)
        : from.builtin ? uniqueName(doc, "我的看板") : from.name);
      originalName = name;
      alreadyDefault = !copying && from.id === doc.defaultId;
      const next = {
        ...from, name, deck: seed ? !!seed.deck : from.deck,
        items: (seed?.items ?? from.items).map(it => ({ ...it })),
        // 新建、复制只带编排和联动组号，不携带当前选中的个股或题材。
        links: copying ? {} : { ...from.links },
        ...(copying ? { id: newDraftId(), builtin: false, version: undefined } : {}),
      };
      set({
        draft: next, draftBase: create ? null : next, initialPanel,
        draftDefault: seed?.asDefault ?? (from.id === doc.defaultId && (!create || Boolean(from.builtin))),
        saveError: null,
      });
    };
    const editItems = (fn: (items: BoardPanelItem[]) => BoardPanelItem[], deck?: boolean) => {
      const { draft, saving } = get();
      if (!draft || saving) return;
      const next = { items: fn(draft.items), deck: deck ?? draft.deck };
      if (next.deck === draft.deck && JSON.stringify(next.items) === JSON.stringify(draft.items)) return;
      past.push(snapshot(draft));
      if (past.length > HISTORY_LIMIT) past.shift();
      future.length = 0;
      set({ draft: { ...draft, ...next }, canUndo: true, canRedo: false });
    };
    const restore = (from: BoardEdit[], to: BoardEdit[]) => {
      const { draft, saving } = get();
      if (!draft || saving || !from.length) return;
      to.push(snapshot(draft));
      set({ draft: { ...draft, ...from.pop()! }, canUndo: past.length > 0, canRedo: future.length > 0 });
    };
    const persistDraft = async (overwrite: boolean) => {
      const { draft, saving, conflict } = get();
      if (!draft || saving || Boolean(conflict) !== overwrite || !online()) return;
      const issue = templateNameIssue(get().doc, draft.name, draft.id);
      if (issue) { set({ saveError: issue }); return; }
      if (!overwrite && !draftChanged(get())) { endDraft(); return; }
      set({ saving: true, saveError: null });
      try {
        await run(async () => {
          const d = get().draft!;
          const name = cleanName(d.name, originalName);
          const { id } = d;
          const version = overwrite ? (await remote.list()).layouts.find(l => l.id === id)?.version : d.version;
          const doc = layoutDocOf({ ...d, items: parseItems(d.items) });
          let view = await remote.act({ action: "save", id, name, version, doc });
          const saved = view.layouts.find(l => l.id === id);
          if (!saved) throw new Error("服务端没有返回保存的模版");
          dirty.delete(id);
          touched = true;
          // 编辑已是默认的模板并不代表要撤销其他设备刚选的新默认。
          if (get().draftDefault && !alreadyDefault && view.default_id !== id) {
            try {
              view = await remote.act({ action: "set_default", id });
            } catch (e) {
              // 两个请求中只有第一个成功。保留真实版本，重试时更新同一套。
              apply(view, id);
              set({ draft: { ...d, name, version: saved.version }, conflict: null });
              fail("模版已保存，没设成默认", e);
              return;
            }
          }
          apply(view, id);
          endDraft();
        });
      } catch (e) {
        if (isConflict(e)) set({ conflict: { id: draft.id, name: cleanName(draft.name, originalName), message: errorText(e) } });
        else fail("模版没存上", e);
      } finally { set({ saving: false }); }
    };
    const manage = async (action: "rename" | "delete" | "set_default", id: string, raw = "") => {
      const { doc, saving, draft, conflict, activeId } = get();
      if (saving || conflict || !online()) return;
      if (draft && (draft.version == null || draft.id !== id || action !== "delete")) return;
      const t = doc.templates.find(x => x.id === id);
      if (!t || (action !== "set_default" && t.builtin)) return;
      if (action === "set_default" && doc.defaultId === id) return;
      const name = cleanName(raw, "");
      if (action === "rename") {
        const issue = templateNameIssue(doc, raw, id);
        if (issue) { set({ saveError: issue }); return; }
        if (name === t.name) return;
      }
      set({ saving: true, saveError: null });
      await run(async () => {
        try {
          // 固定用户确认时的版本。排队期间联动同步可能已合并另一标签页的新布局。
          const version = t.version;
          if (version == null) throw new Error("模板已变更，请重新加载列表");
          const view = await remote.act(action === "rename" ? { action, id, name, version }
            : action === "delete" ? { action, id, version } : { action, id });
          if (action === "delete") dirty.delete(id);
          apply(view, action === "delete" && activeId === id ? view.default_id : activeId);
          if (draft) endDraft();
        } catch (e) {
          fail(action === "delete" ? "未能删除模板" : action === "rename" ? "未能重命名" : "没设成默认", e);
        } finally { set({ saving: false }); }
      });
    };
    const editLinks = (fn: (links: LinkState) => LinkState) => {
      const { draft } = get();
      if (get().saving) return;
      if (draft) { set({ draft: { ...draft, links: fn(draft.links) } }); return; }
      const t = current();
      const links = fn(t.links);
      if (links === t.links) return;
      set({ doc: setTemplateLinks(get().doc, t.id, links) });
      if (t.builtin) { builtinLinks = links; writeJson(storage, LOCAL_KEYS.builtinLinks, links); return; }
      if (get().sync !== "server") return;
      dirty.add(t.id);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; void flush(); }, debounceMs);
    };

    return {
      doc: initialDoc, activeId: initialDoc.defaultId, draft: null, draftBase: null, sync: "pending", notice: null, saveError: null, conflict: null,
      saving: false, draftDefault: false, canUndo: false, canRedo: false,
      setDraftDefault: on => {
        const { doc, draft, saving } = get();
        if (draft && !saving && (on || draft.id !== doc.defaultId)) set({ draftDefault: on });
      },
      setDeck: on => editItems(items => items, on),
      undo: () => restore(past, future),
      redo: () => restore(future, past),
      hydrate: async () => { if (asked) return; asked = true; await load(); },
      reloadServer: async () => {
        if (get().saving) return;
        set({ saving: true });
        dirty.clear();
        asked = true;
        if (await load()) endDraft();
        set({ saving: false });
      },
      overwriteMine: () => get().draft ? persistDraft(true) : run(async () => {
        const t = mine;
        if (!t) { set({ conflict: null }); return; }
        try {
          const theirs = (await remote.list()).layouts.find(l => l.id === t.id && !l.builtin);
          const doc = layoutDocOf(t);
          apply(theirs ? await remote.act({ action: "save", id: t.id, name: t.name, doc, version: theirs.version })
            : await remote.act({ action: "save", name: uniqueName(get().doc, t.name), doc }));
          mine = null;
          set({ conflict: null, saveError: null });
        } catch (e) { fail("模版没存上", e); }
      }),
      dismissNotice: () => set({ notice: null, saveError: null }),
      setActive: id => { if (!get().saving && !get().draft && get().doc.templates.some(t => t.id === id)) { touched = true; set({ activeId: id }); } },
      startEdit: async (initial, id) => beginDraft(false, initial, id),
      newTemplate: async seed => beginDraft(true, undefined, undefined, seed),
      cancelEdit: () => { if (get().draft && !get().saving) endDraft(); },
      finishEdit: () => persistDraft(false),
      renameTemplate: (id, name) => manage("rename", id, name),
      removeTemplate: id => manage("delete", id ?? get().draft?.id ?? get().activeId),
      makeDefault: async id => {
        if (get().draft) { get().setDraftDefault(true); return; }
        await manage("set_default", id ?? get().activeId);
      },
      rename: name => { const d = get().draft; if (d && !get().saving) set({ draft: { ...d, name: name.slice(0, TEMPLATE_NAME_MAX) } }); },
      resetDraft: () => editItems(() => defaultItems(), true),
      clearDraft: () => editItems(() => [], false),
      add: panel => editItems(items => addPanel(items, panel)),
      remove: i => editItems(items => removePanel(items, i)),
      setItems: (items, deck) => editItems(() => items, deck),
      move: (i, x, y) => editItems(items => moveItem(items, i, x, y, BOARD_COLS)),
      resize: (i, w, h) => editItems(items => resizeItem(items, i, w, h, BOARD_COLS)),
      nudge: (i, key, resizing) => editItems(items => nudgeItem(items, i, key, resizing, BOARD_COLS)),
      setLink: async (i, link) => {
        if (get().saving || get().conflict || validGroup(link) !== link) return;
        const t = get().draft ?? current();
        const items = setPanelLink(t.items, i, link);
        if (items.every((it, idx) => it.link === t.items[idx]!.link)) return;
        if (t.builtin) beginDraft(false, i);
        if (get().draft) { editItems(() => items); return; }
        if (t.builtin || !online()) return;
        const next = { ...t, items: parseItems(items) };
        dirty.delete(t.id);
        set({ doc: saveTemplate(get().doc, next) });
        await push(next, t, "联动编号没存上");
      },
      pickStock: (group, stock) => editLinks(links => selectStock(links, group, stock)),
      pickTheme: (group, theme) => editLinks(links => selectTheme(links, group, theme)),
      clearLink: group => editLinks(links => clearGroup(links, group)),
      flushLinks: flush,
    };
  });
}

export const useBoardStore = createBoardStore({ remote: layoutsRemote(call), storage: browserStorage() });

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

export type LockTempArg = { minutes: number } | { until: "close" };
export interface LockStore {
  /** 服务端最近一次给的整份读数（配置、记录、确认文字）；一次都没取到过、本机也没有缓存 → null */
  view: LockView | null;
  /** 此刻按它判定封不封。server = 服务端刚给的；cache = 服务端取不到，拿上一次的读数顶着；pending = 还没问到 */
  state: LockState | null;
  source: "pending" | "server" | "cache";
  /** 服务端取不到时的说明 */
  notice: string | null;
  /** 动作被拒绝时服务端的原话 */
  error: string | null;
  busy: boolean;
  hydrate: () => Promise<void>;
  /** 问一次服务端；没取到时返回错误（轮询按它决定隔多久再问），取到返回 null */
  refresh: () => Promise<unknown>;
  configure: (config: LockConfig) => Promise<boolean>;
  tempLock: (arg: LockTempArg, reason?: string) => Promise<boolean>;
  unlock: (confirm: string, reason: string) => Promise<boolean>;
  clearError: () => void;
}

export function createLockStore({ remote, storage, now = () => new Date() }: { remote: LockRemote; storage: KeyValue | null; now?: () => Date }) {
  const cached = parseLockView(readJson(storage, LOCAL_KEYS.lockCache));
  let asked = false;
  return create<LockStore>((set, get) => {
    const take = (raw: unknown): LockView => {
      const view = parseLockView(raw);
      if (!view) throw new Error("服务端返回的封盘读数认不出来");
      writeJson(storage, LOCAL_KEYS.lockCache, view);
      set({ view, state: view.state, source: "server", notice: null });
      return view;
    };
    const act = async (body: Parameters<LockRemote["act"]>[0]): Promise<boolean> => {
      set({ busy: true, error: null });
      try { take(await remote.act(body)); return true; } catch (e) { set({ error: errorText(e) }); return false; } finally { set({ busy: false }); }
    };
    const refresh = async () => {
      try { take(await remote.read()); return null; } catch (e) {
        const view = get().view;
        set(view
          ? { state: staleState(view, now()), source: "cache", notice: `封盘状态没从服务端取到（${errorText(e)}），先按 ${beijingClock(view.now)} 取到的那一份判定。` }
          : { state: null, source: "cache", notice: `封盘状态没从服务端取到（${errorText(e)}），这次判定不了封不封，先不遮。` });
        return e;
      }
    };
    return {
      view: cached, state: cached ? staleState(cached, now()) : null, source: "pending", notice: null, error: null, busy: false,
      hydrate: async () => {
        if (asked) return;
        asked = true;
        await refresh();
        const view = get().view;
        if (get().source !== "server" || !view) { asked = false; return; }
        if (readFlag(storage, LOCAL_KEYS.lockdownMigrated)) return;
        // 切服务端之前存在本机的配置：服务端还是出厂的样子（没开、没改过、没有记录）才迁
        const legacy = legacyLockConfig(readJson(storage, LOCAL_KEYS.lockdown));
        if (legacy && !view.state.locked && !view.records.length && sameConfig(view.config, defaultLockConfig())) {
          try { take(await remote.act({ action: "config", config: legacy })); } catch (e) { set({ notice: `本机原来的封盘配置没迁上去：${errorText(e)}` }); return; }
        }
        writeFlag(storage, LOCAL_KEYS.lockdownMigrated);
      },
      refresh,
      configure: async config => {
        const issue = windowsIssue(config.windows);
        if (issue) { set({ error: issue }); return false; }
        return act({ action: "config", config: { ...config, windows: sortWindows(config.windows) } });
      },
      tempLock: (arg, reason) => {
        const why = reason?.replace(/\s+/g, " ").trim();
        return act({ action: "lock", ...arg, ...(why ? { reason: why } : {}) });
      },
      unlock: async (confirm, reason) => {
        const view = get().view;
        const phrase = view?.unlock_phrase ?? "我确认解锁", min = view?.unlock_reason_min ?? 4;
        if (confirm.trim() !== phrase) { set({ error: `请原样输入「${phrase}」。` }); return false; }
        const why = reason.replace(/\s+/g, " ").trim();
        if ([...why].length < min) { set({ error: `写一下解锁原因（至少 ${min} 个字）。` }); return false; }
        return act({ action: "unlock", confirm: phrase, reason: why });
      },
      clearError: () => set({ error: null }),
    };
  });
}

export const useLockStore = createLockStore({ remote: lockRemote(call), storage: browserStorage() });
