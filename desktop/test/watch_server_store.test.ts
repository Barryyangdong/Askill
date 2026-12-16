// 盯盘看板的模版、封盘切到服务端以后带状态的那一层：用假的服务端接口和假的本机存储，把读、写、冲突、迁移、断网各走一遍；
// 再把封盘遮罩、封盘浮层、模版条的说明行渲染出来看用户看得到的内容。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement, type ReactNode } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";
import { defaultItems } from "../src/verticals/finance/shortline/watch/templates.ts";
import { LOCAL_KEYS } from "../src/verticals/finance/shortline/watch/storage.ts";
import { defaultLockConfig } from "../src/verticals/finance/shortline/watch/lockdown.ts";

const DIR = "/src/verticals/finance/shortline/watch";
const noop = () => {};

function memory(seed: Record<string, unknown> = {}) {
  const mem = new Map<string, string>(Object.entries(seed).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  return { mem, kv: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); } } };
}
const conflict = (message: string) => Object.assign(new Error(message), { code: "conflict" });

/** 假的模版服务端：规则照 orchestrator/src/finance/shortline/watch_store.ts 的 watchLayoutsAct */
function fakeLayouts() {
  type L = { id: string; name: string; version: number; updated_at: string | null; builtin: boolean; doc: { items: any[]; links?: any; link_opt_in?: number; deck?: boolean } };
  const builtin: L = { id: "builtin", name: "默认模版", version: 1, updated_at: null, builtin: true, doc: { items: [{ i: "status", panel: "status", x: 0, y: 0, w: 24, h: 2, link: 0 }], links: {} } };
  const s = { layouts: [] as L[], default_id: "builtin", calls: [] as any[], down: false, seq: 0 };
  const view = () => structuredClone({ schema: 2, cols: 24, default_id: s.default_id, layouts: [builtin, ...s.layouts], limits: { layouts: 20, items: 80, doc_bytes: 262144, name: 30 } });
  const remote = {
    list: async () => { if (s.down) throw new Error("连不上本机服务"); return view(); },
    act: async (body: any) => {
      if (s.down) throw new Error("连不上本机服务");
      s.calls.push(structuredClone(body));
      if (body.action === "save") {
        const have = s.layouts.find(l => l.id === body.id);
        if (have) {
          if (body.version !== have.version) throw conflict(`这套模版在别处改过了（现在是第 ${have.version} 版，你手上是第 ${body.version} 版），重新读取后再存`);
          Object.assign(have, { name: body.name, doc: structuredClone(body.doc), version: have.version + 1 });
        } else s.layouts.push({ id: body.id ?? `srv${++s.seq}`, name: body.name, version: 1, updated_at: "2026-12-03T02:00:00.000Z", builtin: false, doc: structuredClone(body.doc) });
      } else if (body.action === "copy_builtin") s.layouts.push({ ...structuredClone(builtin), id: `srv${++s.seq}`, name: body.name ?? "默认模版 副本", builtin: false });
      else if (body.action === "rename" || body.action === "delete") {
        const have = s.layouts.find(l => l.id === body.id);
        if (!have) throw new Error("没有这套模版");
        if (body.version !== have.version) throw conflict("这套模版在别处改过了");
        if (body.action === "rename") {
          have.name = body.name;
          have.version++;
        } else {
          s.layouts = s.layouts.filter(l => l !== have);
          if (s.default_id === body.id) s.default_id = "builtin";
        }
      } else if (body.action === "set_default") {
        if (body.id !== "builtin" && !s.layouts.some(l => l.id === body.id)) throw new Error("没有这套模版");
        s.default_id = body.id;
      } else throw new Error("未知模版操作");
      return view();
    },
  };
  return { s, remote };
}

async function stores<T>(run: (m: Record<string, any>, r: { wrap: (node: ReactNode) => string; load: (path: string) => Promise<any> }) => Promise<T>) {
  return withRenderer(async r => {
    const m = await r.load(`${DIR}/stores.ts`);
    const { MemoryRouter } = await r.load("react-router-dom");
    const wrap = (node: ReactNode) => r.html(() => createElement(MemoryRouter, {}, node), {});
    return run(m, { wrap, load: p => r.load(p) });
  });
}

test("模版 · 编辑内置或新建时只改草稿，取消不建副本、不动默认和缓存，保存后才切换", async () => {
  await stores(async m => {
    const { s, remote } = fakeLayouts();
    const { kv, mem } = memory();
    const store = m.createBoardStore({ remote, storage: kv, debounceMs: 0 });
    let st = store.getState();
    assert.deepEqual([st.sync, st.doc.templates.map((t: any) => [t.id, t.name, t.builtin]), st.activeId], ["pending", [["builtin", "默认模版", true]], "builtin"]);
    await st.hydrate();
    st = store.getState();
    assert.equal(st.sync, "server");
    assert.deepEqual(st.doc.templates[0].items, defaultItems(), "内置模版的版面以页面这份为准");
    assert.ok(JSON.parse(mem.get(LOCAL_KEYS.templates)!).templates.length === 1, "服务端的清单在本机留一份缓存");

    const cached = mem.get(LOCAL_KEYS.templates);
    await st.startEdit();
    st = store.getState();
    assert.deepEqual([st.activeId, st.draft.version, st.draft.name, st.doc.defaultId, st.draft.deck, st.draftDefault], ["builtin", undefined, "我的看板", "builtin", true, true]);
    assert.notEqual(st.draft.id, "builtin");
    st.remove("vane");
    st.setDraftDefault(false);
    assert.equal(store.getState().draftDefault, false);
    st.cancelEdit();
    assert.deepEqual([s.calls, s.layouts, store.getState().draft, mem.get(LOCAL_KEYS.templates)], [[], [], null, cached]);

    await st.startEdit();
    const id = store.getState().draft.id;
    st.rename("盘中");
    st.remove("vane");
    const save = st.finishEdit();
    assert.equal(store.getState().saving, true);
    st.rename("保存中不能改");
    st.cancelEdit();
    assert.equal(store.getState().draft.name, "盘中");
    await Promise.all([save, st.finishEdit()]);
    st = store.getState();
    assert.deepEqual(s.calls.map(c => c.action), ["save", "set_default"]);
    assert.deepEqual([st.draft, st.conflict, st.saveError, st.saving, st.activeId, st.doc.defaultId, st.canUndo], [null, null, null, false, id, id, false]);
    const saved = s.layouts[0]!;
    assert.deepEqual([saved.name, saved.version, saved.doc.deck, saved.doc.items.some((it: any) => it.panel === "vane")], ["盘中", 1, true, false]);
    assert.equal(st.doc.templates.find((t: any) => t.id === id).version, 1, "存完记下服务端的新版本号");
    await st.startEdit();
    st.setDraftDefault(false);
    assert.equal(store.getState().draftDefault, true, "编辑当前默认不能直接取消默认");
    st.cancelEdit();

    await st.newTemplate();
    st = store.getState();
    assert.deepEqual([s.layouts.length, st.activeId, st.draft.name, st.draft.version, st.draftDefault], [1, id, "模版 2", undefined, false]);
    await st.removeTemplate();
    assert.equal(store.getState().draft.name, "模版 2", "新建草稿不能删掉来源模版");
    await st.makeDefault();
    st.cancelEdit();
    assert.deepEqual([s.calls.length, s.layouts.length, s.default_id, store.getState().activeId], [2, 1, id, id]);
    await st.newTemplate();
    await st.finishEdit();
    assert.deepEqual([s.layouts.length, store.getState().activeId, s.default_id], [2, s.layouts[1]!.id, id]);
    await store.getState().makeDefault();
    assert.equal(s.default_id, s.layouts[1]!.id);
    await st.startEdit();
    await st.removeTemplate();
    assert.deepEqual([s.layouts.map(l => l.id), store.getState().activeId, store.getState().draft], [[id], "builtin", null]);
  });
});

test("模版 · 仅打开、保存未修改布局或撤销全部改动都不产生个人副本", async () => {
  await stores(async m => {
    const { s, remote } = fakeLayouts();
    const { kv, mem } = memory();
    const read = m.createBoardStore({ remote, storage: kv }).getState;
    const st = read();
    await st.hydrate();
    const before = mem.get(LOCAL_KEYS.templates);
    for (const undo of [false, true]) {
      await st.startEdit("ranks");
      assert.equal(read().initialPanel, "ranks");
      if (undo) {
        st.remove("ranks");
        st.undo();
        assert.ok(read().canRedo);
      }
      await st.finishEdit();
      assert.deepEqual([s.calls, s.layouts, read().activeId, s.default_id], [[], [], "builtin", "builtin"]);
      assert.equal(mem.get(LOCAL_KEYS.templates), before);
      st.cancelEdit();
    }
  });
});

test("模版 · 内置看板的联动先校验，有效更改只进草稿，确认后保存一次", async () => {
  await stores(async m => {
    const { s, remote } = fakeLayouts();
    const read = m.createBoardStore({ remote, storage: memory().kv }).getState;
    const st = read();
    await st.hydrate();
    for (const group of [0, -1, 1.5, 10, NaN]) await st.setLink("ranks", group);
    await st.setLink("missing", 1);
    await st.setLink("breadth", 1);
    assert.deepEqual([read().draft, s.calls], [null, []], "同值、无效联动和不支持联动的面板均不打开编辑器");
    await st.setLink("ranks", 3);
    const group = () => read().draft.items.find((it: any) => it.i === "ranks").link;
    assert.deepEqual([read().initialPanel, group(), read().activeId, s.calls], ["ranks", 3, "builtin", []]);
    await st.setLink("ranks", 10);
    assert.equal(group(), 3, "无效编号不能把有效联动清零");
    st.cancelEdit();
    assert.deepEqual([s.layouts, s.calls, s.default_id], [[], [], "builtin"]);
    await st.setLink("ranks", 9);
    const id = read().draft.id;
    await Promise.all([st.finishEdit(), st.finishEdit()]);
    assert.deepEqual(s.calls.map(c => c.action), ["save", "set_default"]);
    assert.deepEqual([s.layouts.length, s.layouts[0]!.id, s.layouts[0]!.doc.items.find(it => it.i === "ranks").link], [1, id, 9]);
    await st.setLink("ranks", 9);
    assert.equal(s.calls.length, 2, "已存看板重复选同值也不写入");
  });
});

test("模版 · 选择命名起点就是明确新建，可直接保存，指定默认不切换当前看板", async () => {
  await stores(async m => {
    const { s, remote } = fakeLayouts();
    const read = m.createBoardStore({ remote, storage: memory().kv }).getState;
    const st = read();
    await st.hydrate();
    const items = defaultItems().slice(0, 3);
    await st.newTemplate({ name: "早盘", items, deck: false, asDefault: false });
    const id = read().draft.id;
    assert.deepEqual([read().draft.name, read().draft.deck, read().draftDefault, s.calls], ["早盘", false, false, []]);
    await st.finishEdit();
    assert.deepEqual(s.calls.map(c => c.action), ["save"]);
    assert.deepEqual([s.layouts[0]!.name, s.layouts[0]!.doc.items.map(it => it.i), s.layouts[0]!.doc.deck], ["早盘", items.map(it => it.i), false]);
    assert.deepEqual([read().activeId, s.default_id], [id, "builtin"]);
    st.setActive("builtin");
    await st.makeDefault(id);
    assert.deepEqual([read().doc.defaultId, read().activeId, s.default_id], [id, "builtin", id]);
    await st.startEdit(items[0]!.i, id);
    assert.deepEqual([read().draft.id, read().initialPanel, read().draft.name], [id, items[0]!.i, "早盘"]);
    st.cancelEdit();
    assert.deepEqual([s.calls.map(c => c.action), read().activeId], [["save", "set_default"], "builtin"]);
    await st.newTemplate({ name: "尾盘", items, deck: true, asDefault: true });
    await st.finishEdit();
    assert.deepEqual([s.layouts.length, s.default_id, s.layouts[1]!.doc.deck], [2, s.layouts[1]!.id, true]);
  });
});

test("模版 · 旧副本按 id 保留，改名只改名字，删除非活动看板不切换，删除当前回到指定默认", async () => {
  await stores(async m => {
    const { s, remote } = fakeLayouts();
    const doc = { items: defaultItems(), links: {}, link_opt_in: 1 };
    await remote.act({ action: "save", id: "old", name: "默认模版 副本", doc });
    await remote.act({ action: "save", id: "second", name: "盘中", doc: { ...doc, items: doc.items.slice(0, 2), deck: true } });
    s.default_id = "old";
    s.calls.length = 0;
    const before = structuredClone(s.layouts);
    const read = m.createBoardStore({ remote, storage: memory().kv }).getState;
    const st = read();
    await st.hydrate();
    assert.deepEqual([s.calls, read().activeId, s.layouts], [[], "old", before]);
    assert.deepEqual(read().doc.templates.map((t: any) => t.id), ["builtin", "old", "second"]);
    await st.renameTemplate("second", "   ");
    await st.renameTemplate("second", "默认模版 副本");
    assert.deepEqual([s.calls, s.layouts], [[], before], "无效名称在本地拦截");
    await st.renameTemplate("second", "开盘");
    assert.deepEqual(s.calls, [{ action: "rename", id: "second", version: 1, name: "开盘" }]);
    assert.deepEqual(s.layouts[1], { ...before[1], name: "开盘", version: 2 });
    assert.deepEqual([read().activeId, s.default_id], ["old", "old"]);
    // 当前、默认和待删的三套各不相同，不能误把返回默认当成保持当前。
    await st.makeDefault("builtin");
    assert.deepEqual([read().activeId, s.default_id], ["old", "builtin"]);
    await st.removeTemplate("second");
    assert.deepEqual(s.calls.at(-1), { action: "delete", id: "second", version: 2 });
    assert.deepEqual([s.layouts, read().activeId], [[before[0]], "old"]);
    await st.makeDefault("old");
    await st.newTemplate({ name: "收盘", items: doc.items, deck: true, asDefault: false });
    await st.finishEdit();
    const selected = read().activeId;
    assert.notEqual(selected, "old");
    await st.removeTemplate(selected);
    assert.deepEqual([s.layouts, read().activeId, s.default_id], [[before[0]], "old", "old"]);
  });
});

test("模版 · 别处已更新的看板不能被旧版本改名或删除", async () => {
  await stores(async m => {
    for (const action of ["rename", "delete"]) {
      const { s, remote } = fakeLayouts();
      await remote.act({ action: "save", id: "a", name: "盘中", doc: { items: defaultItems() } });
      const st = m.createBoardStore({ remote, storage: memory().kv }).getState();
      await st.hydrate();
      const doc = { items: defaultItems().slice(0, 2), deck: false };
      await remote.act({ action: "save", id: "a", name: "别处保存", version: 1, doc });
      s.calls.length = 0;
      if (action === "rename") await st.renameTemplate("a", "改名");
      else await st.removeTemplate("a");
      assert.deepEqual(s.calls.map(c => [c.action, c.id, c.version]), [[action, "a", 1]]);
      assert.deepEqual(s.layouts.map(t => [t.name, t.doc, t.version]), [["别处保存", doc, 2]]);
    }
  });
});

test("模板 · 联动写入合并其他标签的新版后，排队中的删除不能沿用未确认的版本", async () => {
  await stores(async m => {
    const { s, remote } = fakeLayouts();
    await remote.act({ action: "save", id: "a", name: "盘中", doc: { items: defaultItems() } });
    const read = m.createBoardStore({ remote, storage: memory().kv, debounceMs: 60_000 }).getState;
    const st = read();
    await st.hydrate();
    st.setActive("a");
    st.pickTheme(2, "算力");
    await remote.act({ action: "save", id: "a", version: 1, name: "别处改的", doc: { items: defaultItems().slice(0, 3) } });
    s.calls.length = 0;
    // 两个操作连续入队，确认删除时仍是第 1 版。联动先遇到冲突，再把选中合并到第 2 版。
    await Promise.all([st.flushLinks(), st.removeTemplate("a")]);
    assert.deepEqual(s.calls.filter(c => c.action === "save").map(c => c.version), [1, 2]);
    assert.deepEqual(s.layouts.map(t => [t.id, t.version, t.name, t.doc.items.length, t.doc.links["2"].theme]),
      [["a", 3, "别处改的", 3, "算力"]], "第 3 版没有经过用户确认，必须保留");
    assert.equal(read().activeId, "a");
    assert.ok(read().saveError, "提示用户重新确认");
    await read().reloadServer();
    await read().removeTemplate("a");
    assert.deepEqual(s.calls.at(-1), { action: "delete", id: "a", version: 3 });
    assert.equal(s.layouts.length, 0);
  });
});

test("模板 · 只改原默认模板的布局不会撤销别处新选的默认", async () => {
  await stores(async m => {
    const { s, remote } = fakeLayouts();
    await remote.act({ action: "save", id: "a", name: "开盘", doc: { items: defaultItems() } });
    s.default_id = "a";
    const read = m.createBoardStore({ remote, storage: memory().kv }).getState;
    await read().hydrate();
    await read().startEdit();
    await remote.act({ action: "set_default", id: "builtin" });
    s.calls.length = 0;
    read().setItems(defaultItems().slice(0, 2));
    await read().finishEdit();
    assert.deepEqual(s.calls.map(c => c.action), ["save"]);
    assert.deepEqual([s.default_id, read().doc.defaultId, read().activeId], ["builtin", "builtin", "a"]);
  });
});

test("模板 · 上限外的旧模板保留在浏览器，腾出位置后只补迁剩下的模板", async () => {
  await stores(async m => {
    const { s, remote } = fakeLayouts();
    for (let i = 0; i < 19; i++) await remote.act({ action: "save", id: "s" + i, name: "已有" + i, doc: { items: [] } });
    const { kv, mem } = memory({ [LOCAL_KEYS.templates]: { version: 1, defaultId: "first", templates: [
      { id: "first", name: "旧早盘", items: defaultItems().slice(0, 2) },
      { id: "second", name: "旧午后", items: defaultItems().slice(0, 3) },
    ] } });
    const open = async () => {
      const read = m.createBoardStore({ remote, storage: kv }).getState;
      await read().hydrate();
      return read();
    };
    const full = await open();
    assert.match(full.notice, /1 套旧模板保留/);
    assert.equal(mem.has(LOCAL_KEYS.templatesMigrated), false);
    assert.equal(s.layouts.length, 20);
    await full.makeDefault("builtin");
    await full.removeTemplate("s0");
    s.calls.length = 0;
    const next = await open();
    assert.deepEqual(s.calls.map(c => [c.action, c.name]), [["save", "旧午后"]]);
    assert.equal(next.doc.defaultId, "builtin", "原来的默认模板已迁完，不能把下一套设为默认");
    assert.equal(mem.get(LOCAL_KEYS.templatesMigrated), "1");
    assert.equal(JSON.parse(mem.get(LOCAL_KEYS.templates)!).deferred, undefined);
    assert.deepEqual(s.layouts.slice(-2).map(t => [t.name, t.doc.items.length]), [["旧早盘", 2], ["旧午后", 3]]);
  });
});

test("模版 · 迁移旧本机布局不抢走已设好的服务端个人默认", async () => {
  await stores(async m => {
    const { s, remote } = fakeLayouts();
    await remote.act({ action: "save", id: "mine", name: "常用", doc: { items: defaultItems(), deck: true } });
    s.default_id = "mine";
    s.calls.length = 0;
    const { kv } = memory({ [LOCAL_KEYS.templates]: { version: 1, defaultId: "legacy", templates: [
      { id: "legacy", name: "旧版", items: defaultItems().slice(0, 3), links: {}, updatedAt: "x" },
    ] } });
    const read = m.createBoardStore({ remote, storage: kv }).getState;
    await read().hydrate();
    assert.deepEqual(s.calls.map(c => [c.action, c.name]), [["save", "旧版"]]);
    assert.deepEqual([s.default_id, read().doc.defaultId, read().activeId], ["mine", "mine", "mine"]);
  });
});

test("模版 · 撤销和重做只跟踪版面与速览，预设一步撤销，改名和设默认不干扰历史", async () => {
  await stores(async m => {
    const { s, remote } = fakeLayouts();
    const store = m.createBoardStore({ remote, storage: memory().kv });
    const read = store.getState;
    const edit = read();
    await edit.hydrate();
    await edit.startEdit();
    const original = read().draft.items;
    edit.setItems(original.map((i: any) => ({ ...i })));
    edit.setDeck(true);
    assert.equal(read().canUndo, false, "没有实际变化不进历史");
    edit.setItems(original.slice(0, 4), false);
    edit.rename("开盘");
    edit.setDraftDefault(false);
    edit.undo();
    assert.deepEqual([read().draft.items, read().draft.deck, read().draft.name, read().draftDefault, read().canUndo, read().canRedo], [original, true, "开盘", false, false, true]);
    edit.redo();
    assert.deepEqual([read().draft.items.length, read().draft.deck, read().canUndo, read().canRedo], [4, false, true, false]);
    edit.setDeck(true);
    edit.undo();
    edit.remove(original[0].i);
    assert.deepEqual([read().draft.items.length, read().draft.deck, read().canRedo], [3, false, false], "撤销后再改，丢掉重做分支");
    edit.clearDraft();
    edit.resetDraft();
    assert.deepEqual([read().draft.items, read().draft.deck], [original, true]);
    edit.undo();
    assert.deepEqual([read().draft.items, read().draft.deck], [[], false]);
    edit.undo();
    edit.cancelEdit();
    await edit.startEdit();
    assert.deepEqual([read().canRedo, read().canUndo, read().draft.deck, s.calls], [false, false, true, []], "新一轮编辑不沿用上轮历史");
  });
});

test("模版 · 断网保留草稿与历史，默认设置单独失败时重试复用已保存的副本", async () => {
  await stores(async m => {
    const { s, remote } = fakeLayouts();
    const store = m.createBoardStore({ remote: {
      ...remote, act: async (body: any) => {
        if (body.action === "set_default" && failDefault) throw new Error("连接中断");
        return remote.act(body);
      },
    }, storage: memory().kv });
    let failDefault = true;
    const read = store.getState;
    const edit = read();
    await edit.hydrate();
    await edit.startEdit();
    edit.setDeck(false);
    edit.rename("自选");
    s.down = true;
    await edit.finishEdit();
    assert.match(read().saveError, /连不上本机服务/);
    assert.deepEqual([read().draft.name, read().canUndo, read().saving, read().doc.templates.length], ["自选", true, false, 1]);
    s.down = false;
    await edit.finishEdit();
    assert.match(read().saveError, /已保存，没设成默认/);
    assert.deepEqual([read().draft.version, read().draftDefault, s.layouts.length, s.default_id], [1, true, 1, "builtin"]);
    failDefault = false;
    await edit.finishEdit();
    assert.deepEqual([read().saveError, read().draft, s.layouts.length, s.default_id, s.layouts[0]!.doc.deck], [null, null, 1, s.layouts[0]!.id, false]);
  });
});

test("模版 · 冲突：别处改过时提示、页面留着我这份；可以重载服务端版本，也可以用我的覆盖", async () => {
  await stores(async m => {
    const { s, remote } = fakeLayouts();
    await remote.act({ action: "save", id: "a", name: "盘中", doc: { items: defaultItems(), links: {} } });
    s.calls.length = 0;
    const store = m.createBoardStore({ remote, storage: memory().kv, debounceMs: 0 });
    await store.getState().hydrate();
    store.getState().setActive("a");
    await store.getState().startEdit();
    store.getState().remove("ranks");
    // 另一个页面先存了一版
    await remote.act({ action: "save", id: "a", name: "别处改的", doc: { items: defaultItems().slice(0, 3), links: {} }, version: 1 });
    await store.getState().finishEdit();
    let st = store.getState();
    assert.deepEqual([st.conflict?.id, st.conflict?.name], ["a", "盘中"]);
    assert.match(st.conflict.message, /这套模版在别处改过了（现在是第 2 版，你手上是第 1 版）/);
    assert.equal(st.draft.items.some((it: any) => it.panel === "ranks"), false, "草稿里留着我改的这份");
    assert.equal(st.doc.templates.find((t: any) => t.id === "a").items.some((it: any) => it.panel === "ranks"), true, "冲突不污染已保存文档");
    assert.equal(s.layouts[0]!.name, "别处改的", "服务端没被盖掉");

    await st.reloadServer();
    st = store.getState();
    assert.deepEqual([st.conflict, st.doc.templates.find((t: any) => t.id === "a").name, st.doc.templates.find((t: any) => t.id === "a").items.length], [null, "别处改的", 3]);

    // 再冲突一次，这回用我的覆盖
    await st.startEdit();
    store.getState().rename("我的版本");
    await remote.act({ action: "save", id: "a", name: "又被改了", doc: { items: [], links: {} }, version: 2 });
    await store.getState().finishEdit();
    assert.ok(store.getState().conflict);
    st.rename("我的新版本");
    st.setDraftDefault(true);
    await store.getState().overwriteMine();
    st = store.getState();
    assert.deepEqual([st.conflict, st.draft, s.layouts[0]!.name, s.layouts[0]!.version, s.layouts[0]!.doc.items.length, s.default_id], [null, null, "我的新版本", 4, 3, "a"]);
  });
});

test("模版 · 联动：选中攒一会儿再存；别处改了版面时把我的选中并上去，不提示冲突；内置模版的选中只记在本机", async () => {
  await stores(async m => {
    const { s, remote } = fakeLayouts();
    await remote.act({ action: "save", id: "a", name: "盘中", doc: { items: defaultItems(), links: {} } });
    s.calls.length = 0;
    const { kv, mem } = memory();
    const store = m.createBoardStore({ remote, storage: kv, debounceMs: 60_000 });
    await store.getState().hydrate();
    store.getState().pickTheme(1, "机器人");
    assert.equal(store.getState().doc.templates[0].links["1"].theme, "机器人");
    assert.deepEqual(JSON.parse(mem.get(LOCAL_KEYS.builtinLinks)!)["1"].theme, "机器人");
    await store.getState().flushLinks();
    assert.equal(s.calls.length, 0, "内置模版不往服务端写");

    store.getState().setActive("a");
    store.getState().pickStock(2, { code: "600001", name: "甲" });
    store.getState().pickTheme(2, "算力");
    assert.equal(s.calls.length, 0, "还在攒，没发请求");
    await store.getState().flushLinks();
    assert.deepEqual([s.calls.length, s.layouts[0]!.version, s.layouts[0]!.doc.links["2"].theme, s.layouts[0]!.doc.links["2"].stock.code], [1, 2, "算力", "600001"]);

    await remote.act({ action: "save", id: "a", name: "别处改的", doc: { items: defaultItems().slice(0, 4), deck: true, links: {} }, version: 2 });
    store.getState().pickTheme(3, "低空经济");
    await store.getState().flushLinks();
    const st = store.getState();
    assert.deepEqual([st.conflict, st.saveError], [null, null]);
    assert.deepEqual([s.layouts[0]!.name, s.layouts[0]!.doc.items.length, s.layouts[0]!.doc.links["3"].theme, s.layouts[0]!.version], ["别处改的", 4, "低空经济", 4]);
    assert.equal(st.doc.templates.find((t: any) => t.id === "a").items.length, 4, "别处改的版面也拿回来了");
    assert.equal(s.layouts[0]!.doc.deck, true, "只保存选中时不丢掉别处改过的速览开关");

    st.pickTheme(3, "机器人");
    await st.startEdit();
    await st.flushLinks();
    assert.deepEqual([store.getState().draft.version, store.getState().draft.deck], [5, true], "编辑时跟进之前点过的联动写入");
    st.rename("我的速览");
    await st.finishEdit();
    assert.deepEqual([store.getState().conflict, s.layouts[0]!.version, s.layouts[0]!.doc.deck], [null, 6, true]);
  });
});

test("模版 · 迁移与断网：本机旧模版第一次连上时迁到服务端、只迁一次；服务端取不到时照本机缓存显示、不能改，连上后恢复", async () => {
  await stores(async m => {
    const mine = defaultItems().filter(it => it.panel !== "slots");
    const legacy = { version: 1, defaultId: "t2", templates: [
      { id: "default", name: "默认模版", items: defaultItems(), links: {}, updatedAt: "x" },
      { id: "t2", name: "竞价", items: mine, links: { 1: { stock: null, theme: "机器人", last: "theme" } }, updatedAt: "x" },
    ] };
    const { s, remote } = fakeLayouts();
    const { kv, mem } = memory({ [LOCAL_KEYS.templates]: legacy });
    s.down = true;
    const store = m.createBoardStore({ remote, storage: kv, debounceMs: 0 });
    assert.deepEqual(store.getState().doc.templates.map((t: any) => t.name), ["默认模版", "竞价"], "先照本机那份画");
    await store.getState().hydrate();
    let st = store.getState();
    assert.equal(st.sync, "offline");
    assert.match(st.notice, /模版没从服务端取到（连不上本机服务），先显示本机存的那份；连上之前不能改模版。/);
    await st.startEdit();
    assert.deepEqual([store.getState().draft, store.getState().saveError], [null, "服务端还没连上，模版暂时不能改（显示的是本机存的那份）。"]);
    assert.equal(mem.has(LOCAL_KEYS.templatesMigrated), false);

    s.down = false;
    await store.getState().reloadServer();
    st = store.getState();
    assert.equal(st.sync, "server");
    assert.deepEqual(s.calls.map(c => [c.action, c.name ?? c.id]), [["save", "竞价"], ["set_default", "srv1"]], "没动过的默认那套不迁");
    // 旧模版的联动是原来默认给的（使用者没设过），迁过去一律不联动、不带选中的东西
    const moved = s.layouts[0]!.doc;
    assert.deepEqual([moved.items.length, moved.items.every((it: any) => it.link === 0), moved.links, moved.link_opt_in], [mine.length, true, {}, 1]);
    assert.deepEqual([st.doc.templates.map((t: any) => t.name), st.doc.defaultId, st.activeId], [["默认模版", "竞价"], "srv1", "srv1"]);
    assert.deepEqual(st.doc.templates.map((t: any) => t.deck), [true, false], "内置保留首屏速览，迁移旧版沿用原来的不显示");
    assert.match(st.notice, /本机原来存的 1 套模版已经迁到服务端/);
    assert.equal(mem.get(LOCAL_KEYS.templatesMigrated), "1");

    s.calls.length = 0;
    const again = m.createBoardStore({ remote, storage: kv, debounceMs: 0 });
    assert.deepEqual(again.getState().doc.templates.map((t: any) => t.deck), [true, false], "从本机缓存读取同样的速览开关");
    await again.getState().hydrate();
    assert.equal(s.calls.length, 0, "迁过了不再迁");
    assert.deepEqual(again.getState().doc.templates.map((t: any) => t.id), ["builtin", "srv1"]);
  });
});

// ---------------------------------------------------------------- 封盘

const lockView = (state: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  config: defaultLockConfig(),
  state: { locked: false, source: null, until: null, until_hm: null, reason: "没有开启封盘", pages: { board: false, feed: false, immersive: false }, unlocked_until: null,
    trading_day: true, trading_day_basis: "calendar", trading_day_note: null, ...state },
  temp: null, records: [] as any[], unlock_phrase: "我确认解锁", unlock_reason_min: 4, now: "2026-12-03T02:05:00.000Z", ...extra,
});
const LOCKED = { locked: true, source: "schedule", until: "2026-12-03T03:30:00.000Z", until_hm: "11:30", reason: "封盘中，到 11:30", pages: { board: true, feed: true, immersive: false } };

function fakeLock(start = lockView()) {
  const s = { view: start as any, calls: [] as any[], down: false, reject: null as string | null };
  const remote = {
    read: async () => { if (s.down) throw new Error("连不上本机服务"); return structuredClone(s.view); },
    act: async (body: any) => {
      if (s.down) throw new Error("连不上本机服务");
      s.calls.push(structuredClone(body));
      if (s.reject) throw new Error(s.reject);
      if (body.action === "config") s.view = { ...s.view, config: body.config, records: [{ at: "2026-12-03T00:00:00.000Z", kind: "config", detail: "开启封盘；时段 09:00–11:30", reason: null }, ...s.view.records] };
      if (body.action === "lock") s.view = { ...s.view, state: { ...s.view.state, locked: true, source: "temp", until: "2026-12-03T02:35:00.000Z", until_hm: "10:35", reason: "临时封盘中，到 10:35", pages: { board: true, feed: true, immersive: true } } };
      if (body.action === "unlock") s.view = { ...s.view, state: { ...s.view.state, locked: false, source: null, until: null, until_hm: null, reason: "已强制解锁到这一段结束（11:30）", pages: { board: false, feed: false, immersive: false }, unlocked_until: "2026-12-03T03:30:00.000Z" } };
      return structuredClone(s.view);
    },
  };
  return { s, remote };
}

test("封盘 · 服务端：封不封听服务端的 state；改配置、临时封盘、强制解锁都发给服务端，被拒绝时原样写出来", async () => {
  await stores(async m => {
    const { s, remote } = fakeLock();
    const { kv, mem } = memory();
    const store = m.createLockStore({ remote, storage: kv, now: () => new Date("2026-12-03T02:05:00Z") });
    assert.deepEqual([store.getState().state, store.getState().source], [null, "pending"]);
    await store.getState().hydrate();
    assert.deepEqual([store.getState().source, store.getState().state.locked], ["server", false]);
    assert.ok(mem.has(LOCAL_KEYS.lockCache), "取到的读数在本机留一份");

    const c = defaultLockConfig();
    assert.equal(await store.getState().configure({ ...c, enabled: true, windows: [{ start: "13:00", end: "15:00" }, { start: "11:00", end: "09:00" }] }), false);
    assert.deepEqual([store.getState().error, s.calls.length], ["第 2 段的结束时间要晚于开始时间。", 0]);
    assert.equal(await store.getState().configure({ ...c, enabled: true, windows: [{ start: "13:00", end: "15:00" }, { start: "09:30", end: "11:30" }], lunch_locked: false }), true);
    assert.deepEqual(s.calls[0], { action: "config", config: { ...c, enabled: true, windows: [{ start: "09:30", end: "11:30" }, { start: "13:00", end: "15:00" }], lunch_locked: false } });
    assert.equal(store.getState().view.records.length, 1);

    assert.equal(await store.getState().tempLock({ minutes: 30 }, "  手痒  "), true);
    assert.deepEqual(s.calls[1], { action: "lock", minutes: 30, reason: "手痒" });
    assert.deepEqual([store.getState().state.locked, store.getState().state.source], [true, "temp"]);
    assert.equal(await store.getState().tempLock({ until: "close" }), true);
    assert.deepEqual(s.calls[2], { action: "lock", until: "close" });

    assert.equal(await store.getState().unlock("确认解锁", "要核对一笔成交回报"), false);
    assert.equal(store.getState().error, "请原样输入「我确认解锁」。");
    assert.equal(await store.getState().unlock("我确认解锁", " 看 "), false);
    assert.equal(store.getState().error, "写一下解锁原因（至少 4 个字）。");
    assert.equal(s.calls.length, 3, "没填对不发请求");
    assert.equal(await store.getState().unlock(" 我确认解锁 ", "要核对一笔成交回报"), true);
    assert.deepEqual(s.calls[3], { action: "unlock", confirm: "我确认解锁", reason: "要核对一笔成交回报" });
    assert.deepEqual([store.getState().state.locked, store.getState().state.reason], [false, "已强制解锁到这一段结束（11:30）"]);

    s.reject = "封盘中不能改封盘配置；要改先强制解锁";
    assert.equal(await store.getState().configure(c), false);
    assert.equal(store.getState().error, "封盘中不能改封盘配置；要改先强制解锁");
  });
});

test("封盘 · 断网与迁移：服务端取不到时按上一次的读数判定并写明；本机旧配置在服务端还是出厂样子时迁上去，只迁一次", async () => {
  await stores(async m => {
    // 断网：上一次取到时封着、还没到点 → 照封；到点以后 → 不遮
    const cached = lockView(LOCKED);
    const { s, remote } = fakeLock(cached);
    s.down = true;
    let clock = "2026-12-03T03:00:00Z";
    const store = m.createLockStore({ remote, storage: memory({ [LOCAL_KEYS.lockCache]: cached }).kv, now: () => new Date(clock) });
    assert.equal(store.getState().state.locked, true, "一打开先按本机那份遮，不等服务端");
    await store.getState().hydrate();
    assert.deepEqual([store.getState().source, store.getState().state.locked], ["cache", true]);
    assert.equal(store.getState().notice, "封盘状态没从服务端取到（连不上本机服务），先按 10:05 取到的那一份判定。");
    clock = "2026-12-03T03:31:00Z";
    await store.getState().refresh();
    assert.equal(store.getState().state.locked, false);
    const blank = m.createLockStore({ remote, storage: memory().kv });
    await blank.getState().refresh();
    assert.deepEqual([blank.getState().state, blank.getState().notice], [null, "封盘状态没从服务端取到（连不上本机服务），这次判定不了封不封，先不遮。"]);

    // 迁移
    const legacy = { version: 1, config: { enabled: true, start: 555, end: 900, lunch: false, pages: { board: true, feed: true, immersive: false } } };
    const fresh = fakeLock();
    const { kv, mem } = memory({ [LOCAL_KEYS.lockdown]: legacy });
    const moved = m.createLockStore({ remote: fresh.remote, storage: kv });
    await moved.getState().hydrate();
    assert.deepEqual(fresh.s.calls, [{ action: "config", config: { enabled: true, windows: [{ start: "09:15", end: "15:00" }], lunch_locked: false, trading_days_only: true, pages: { board: true, feed: true, immersive: false } } }]);
    assert.equal(mem.get(LOCAL_KEYS.lockdownMigrated), "1");
    fresh.s.calls.length = 0;
    await m.createLockStore({ remote: fresh.remote, storage: kv }).getState().hydrate();
    assert.equal(fresh.s.calls.length, 0, "迁过了不再迁");
    // 服务端已经配过（有记录）：不拿本机旧配置去盖
    const used = fakeLock(lockView({}, { records: [{ at: "2026-12-01T00:00:00.000Z", kind: "config", detail: "关闭封盘", reason: null }] }));
    await m.createLockStore({ remote: used.remote, storage: memory({ [LOCAL_KEYS.lockdown]: legacy }).kv }).getState().hydrate();
    assert.equal(used.s.calls.length, 0);
  });
});

test("封盘遮罩：只留说明和强制解锁入口，写明只解到当前这一段结束；日历没取到时把服务端的说明原样写出来", async () => {
  await stores(async (_m, { wrap, load }) => {
    const { LockScreenView } = await load(`${DIR}/LockViews.tsx`);
    const view = lockView(LOCKED, { config: { ...defaultLockConfig(), enabled: true, pages: { board: true, feed: true, immersive: false } } });
    const screen = textOf(wrap(createElement(LockScreenView, { state: view.state, view, page: "board", error: null, onUnlock: noop })));
    assert.equal(screen, "封盘中 封盘中，到 11:30。 「盯盘 · 看板」已遮住，盘中读数、行情池和异动都不显示。到 11:30 自动解除。这是你自己定的纪律，配置：交易日 09:00–11:30、13:00–15:00，午休照封，遮：看板。 强制解锁");
    const note = "交易日历没取到，先按周一到周五算；今天如果是节假日休市，会被当成交易日";
    const guessed = lockView({ ...LOCKED, trading_day_basis: "weekday", trading_day_note: note });
    const text = textOf(wrap(createElement(LockScreenView, { state: guessed.state, view: guessed, page: "feed", error: null, notice: "封盘状态没从服务端取到（连不上本机服务），先按 10:05 取到的那一份判定。", onUnlock: noop })));
    assert.match(text, new RegExp(`${note}。`));
    assert.match(text, /封盘状态没从服务端取到（连不上本机服务），先按 10:05 取到的那一份判定。/);
    const temp = lockView({ ...LOCKED, source: "temp", reason: "临时封盘中，到 10:35（手痒）", until_hm: "10:35" });
    assert.match(textOf(wrap(createElement(LockScreenView, { state: temp.state, view: temp, page: "immersive", error: null, onUnlock: noop }))), /临时封盘中，到 10:35（手痒）。 「盯盘 · 全屏看板」已遮住.+这次是临时封盘。/);
  });
});

test("封盘浮层：多段时段可增删改、午休、只在交易日、遮哪些形态；临时封盘可封几分钟或封到收盘；封盘记录按北京时间列出来", async () => {
  await stores(async (_m, { wrap, load }) => {
    const { LockPanelView } = await load(`${DIR}/LockViews.tsx`);
    const records = [
      { at: "2026-12-03T02:10:00.000Z", kind: "force_unlock", detail: "强制解锁：这一段（到 11:30）不再封，之后的时段照封", reason: "要核对一笔成交回报" },
      { at: "2026-12-03T01:00:00.000Z", kind: "temp_lock", detail: "临时封盘 30 分钟（到 09:30）", reason: null },
      { at: "2026-12-02T12:00:00.000Z", kind: "config", detail: "开启封盘；时段 09:00–11:30、13:00–15:00；午休照封；遮 看板、信息流、全屏看板", reason: null },
    ];
    const on = lockView(LOCKED, { config: { ...defaultLockConfig(), enabled: true }, records });
    const html = wrap(createElement(LockPanelView, { view: on, state: on.state, error: null, onConfig: noop, onTemp: noop, onClose: noop }));
    const text = textOf(html);
    assert.match(text, /封盘 封盘中，到 11:30。/);
    assert.match(text, /配置 封盘中不能改，先强制解锁 按时段封盘 午休照封 只在交易日 第 1 段 到 第 2 段 到 添加一段 遮住 看板 全屏看板/);
    assert.match(text, /封盘只遮盯盘的看板和全屏看板.+今天是交易日。/);
    assert.match(text, /临时封盘 30 分钟 1 小时 2 小时 封到收盘 分钟 开始 为什么封（可不写）/);
    assert.match(text, /封盘记录 3 条 12-03 10:10 强制解锁 强制解锁：这一段（到 11:30）不再封，之后的时段照封；原因：要核对一笔成交回报 12-03 09:00 临时封盘 临时封盘 30 分钟（到 09:30） 12-02 20:00 配置 开启封盘/);
    for (const name of ["第 1 段开始时间", "第 2 段结束时间", "删掉第 2 段", "临时封盘分钟数", "临时封盘原因"]) assert.match(html, new RegExp(`aria-label="${name}"`), name);
    assert.match(html, /aria-label="第 1 段开始时间"[^>]*disabled=""|disabled=""[^>]*aria-label="第 1 段开始时间"/, "封盘中时段不能改");
    assert.match(html, /value="09:00"/);

    const idle = lockView({ trading_day: false, reason: "今天休市，不封盘" });
    const off = textOf(wrap(createElement(LockPanelView, { view: idle, state: idle.state, error: "封盘中不能改封盘配置；要改先强制解锁", onConfig: noop, onTemp: noop, onClose: noop })));
    assert.match(off, /封盘 今天休市，不封盘。/);
    assert.match(off, /封盘中不能改封盘配置；要改先强制解锁/);
    assert.match(off, /今天休市。/);
    assert.match(off, /还没有记录。/);
    assert.doesNotMatch(off, /先强制解锁 按时段封盘/);
    const none = textOf(wrap(createElement(LockPanelView, { view: null, state: null, notice: "封盘状态没从服务端取到（连不上本机服务），这次判定不了封不封，先不遮。", error: null, onConfig: noop, onTemp: noop, onClose: noop })));
    assert.match(none, /正在取封盘状态/);
    assert.match(none, /这次判定不了封不封，先不遮。/);
    assert.match(none, /封盘配置还没从服务端取到，取到之前不能改。/);
  });
});

test("模版条的说明行：冲突时写明并给「重载服务端版本」「用我的覆盖」；断网给「重试」；没有要说的不画", async () => {
  await stores(async (_m, { wrap, load }) => {
    const { TemplateNotes } = await load(`${DIR}/WatchBoardView.tsx`);
    const base = { sync: "server", notice: null, saveError: null, conflict: null, onReload: noop, onOverwrite: noop, onDismiss: noop };
    assert.equal(wrap(createElement(TemplateNotes, base)), "");
    const hit = textOf(wrap(createElement(TemplateNotes, { ...base, conflict: { name: "盘中", message: "这套模版在别处改过了（现在是第 2 版，你手上是第 1 版），重新读取后再存" } })));
    assert.equal(hit, "「盘中」没存上：这套模版在别处改过了（现在是第 2 版，你手上是第 1 版），重新读取后再存。页面上是你刚改的这份，还没存到服务端。 重载服务端版本 用我的覆盖");
    const off = textOf(wrap(createElement(TemplateNotes, { ...base, sync: "offline", notice: "模版没从服务端取到（连不上本机服务），先显示本机存的那份；连上之前不能改模版。" })));
    assert.equal(off, "模版没从服务端取到（连不上本机服务），先显示本机存的那份；连上之前不能改模版。 重试");
    assert.equal(textOf(wrap(createElement(TemplateNotes, { ...base, notice: "本机原来存的 2 套模版已经迁到服务端，以后换浏览器也在。" }))), "本机原来存的 2 套模版已经迁到服务端，以后换浏览器也在。 知道了");
  });
});
