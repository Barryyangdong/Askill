import assert from "node:assert/strict";
import { test } from "node:test";

import { clearLastSeen, lastSeen } from "../src/verticals/finance/lib/query/lastSeen.ts";
import { beijingToday } from "../src/core/lib/beijingTime.ts";
import { publicPart } from "../src/verticals/finance/shortline/watchPublic.ts";
import type { WatchView } from "../src/verticals/finance/shortline/watchTypes.ts";

/** 像浏览器 localStorage 一样:条目是自身属性(Object.keys 拿得到),方法在原型上 */
class MemStorage {
  [k: string]: unknown;
  getItem(k: string) { return Object.hasOwn(this, k) ? String(this[k]) : null; }
  setItem(k: string, v: string) { this[k] = String(v); }
  removeItem(k: string) { delete this[k]; }
}
function fresh() {
  const s = new MemStorage();
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: s } });
  return s;
}

test("记住上一次:打开时先摆出来,带着当初收到的时刻;只认今天的;坏的、别的日子的丢掉", () => {
  const s = fresh();
  const a = lastSeen<{ date: string; n: number }>(["market", "watch", "board"]);
  assert.equal(a.initial().initialData(), undefined, "没存过");
  const before = Date.now();
  a.save({ date: beijingToday(), n: 1 });
  const b = lastSeen<{ date: string; n: number }>(["market", "watch", "board"]);
  assert.deepEqual(b.initial().initialData(), { date: beijingToday(), n: 1 });
  assert.ok(b.initial().initialDataUpdatedAt()! >= before);
  // 别的日子
  const old = lastSeen<{ date: string }>(["k2"]);
  old.save({ date: "2020-01-02" });
  assert.equal(lastSeen<{ date: string }>(["k2"]).initial().initialData(), undefined);
  // 坏的
  const id = Object.keys(s).find((k) => k.includes("k2")) ?? "";
  assert.equal(id, "", "别的日子的读出来就删了");
  s.setItem(Object.keys(s).find((k) => k.includes("board"))!, "{");
  assert.equal(lastSeen<{ date: string }>(["market", "watch", "board"]).initial().initialData(), undefined);
});

test("10 秒内只存一次;单份太大不存;合计超了先删最旧的;退出登录整组清掉", () => {
  const s = fresh();
  clearLastSeen();
  const a = lastSeen<{ date: string; n: number }>(["a"]);
  a.save({ date: beijingToday(), n: 1 });
  a.save({ date: beijingToday(), n: 2 });
  assert.equal(lastSeen<{ date: string; n: number }>(["a"]).initial().initialData()!.n, 1, "10 秒内不重存");
  lastSeen<{ date: string; pad: string }>(["big"]).save({ date: beijingToday(), pad: "x".repeat(700_000) });
  assert.equal(lastSeen<{ date: string }>(["big"]).initial().initialData(), undefined);
  for (let i = 0; i < 6; i++) lastSeen<{ date: string; pad: string }>([`p${i}`]).save({ date: beijingToday(), pad: "y".repeat(500_000) });
  const kept = [0, 1, 2, 3, 4, 5].filter((i) => lastSeen<{ date: string }>([`p${i}`]).initial().initialData() !== undefined);
  assert.ok(kept.length >= 3 && kept.length < 6 && kept.includes(5), `留下最新的几份:${kept}`);
  assert.equal(lastSeen<{ date: string }>(["a"]).initial().initialData(), undefined, "最旧的先删");
  clearLastSeen();
  assert.deepEqual(Object.keys(s), []);
});

test("盯盘轮询存进浏览器前去掉持仓、自选和因它们才有的异动", () => {
  const v = {
    date: beijingToday(), holdings: [{ code: "600000" }], watchlist: [{ code: "000001" }],
    alerts: [{ code: "600000", sources: ["持仓"] }, { code: "000002", sources: ["昨日梯队"] }, { code: "000001", sources: ["自选", "大票"] }],
  } as unknown as WatchView;
  const p = publicPart(v);
  assert.deepEqual([p.holdings, p.watchlist], [[], []]);
  assert.deepEqual(p.alerts.map((a) => a.code), ["000002"]);
});

test("复盘读数记住上一次:不限当天;新鲜快照过期后先摆上次的(带当初时刻、立刻去取),取失败也留着;不记的查询不存", async () => {
  const s = new MemStorage();
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: s, sessionStorage: new MemStorage() } });
  clearLastSeen();
  const { cachedQuery } = await import("../src/verticals/finance/lib/query/cached.ts");
  const { QueryClient } = await import("@tanstack/react-query");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let fail = false;
  const def = (remember?: boolean) => cachedQuery<{ date: string; n: number }, string>({
    client, key: (day) => ["test-remember", String(remember), day], id: (day) => day,
    persist: { namespace: "test-remember", limit: 4, project: (v) => v, valid: (v) => !!v?.date },
    ...(remember === false ? { remember: () => false } : {}),
    fetch: async (day) => { if (fail) throw new Error("源站超时"); return { date: day, n: 7 }; },
    ttl: () => 60_000, acrossPeriods: true,
  });
  const q = def();
  const before = Date.now();
  await q.read("2026-12-01");
  // 新鲜快照(sessionStorage)没了,换一个新的查询客户端 = 关掉再打开
  (globalThis as { window: { sessionStorage: MemStorage } }).window.sessionStorage = new MemStorage();
  const opts = def().options("2026-12-01");
  const init = (opts.initialData as () => unknown)();
  assert.deepEqual(init, { date: "2026-12-01", n: 7 }, "往日的也记得");
  assert.ok((opts.initialDataUpdatedAt as () => number)() >= before, "带当初的时刻");
  fail = true;
  await assert.rejects(client.fetchQuery({ ...opts, queryKey: [...opts.queryKey, "again"] }));
  assert.deepEqual((def().options("2026-12-01").initialData as () => unknown)(), { date: "2026-12-01", n: 7 }, "取失败不删上次的");
  fail = false;
  const off = def(false);
  await off.read("2026-12-02");
  (globalThis as { window: { sessionStorage: MemStorage } }).window.sessionStorage = new MemStorage();
  assert.equal((def(false).options("2026-12-02").initialData as () => unknown)(), undefined, "不记的查询不存");
  clearLastSeen();
});

/** 够 lastSeen.ts 用的 IndexedDB 替身:一个库、一张表,请求异步回调,事务做完回调 oncomplete */
function fakeIndexedDB() {
  const tables = new Map<string, Map<string, unknown>>();
  const later = (f: () => void) => setTimeout(f, 0);
  const request = <T>(run: () => T) => {
    const req: { result?: T; error?: unknown; onsuccess?: () => void; onerror?: () => void } = {};
    later(() => { try { req.result = run(); req.onsuccess?.(); } catch (e) { req.error = e; req.onerror?.(); } });
    return req;
  };
  const db = {
    transaction(name: string) {
      const t = tables.get(name)!;
      const tx: { oncomplete?: () => void; onerror?: () => void; onabort?: () => void; objectStore: () => unknown } = {
        objectStore: () => ({
          getAllKeys: () => request(() => [...t.keys()]),
          getAll: () => request(() => [...t.values()].map((v) => structuredClone(v))),
          put: (v: unknown, k: string) => request(() => { t.set(k, structuredClone(v)); }),
          delete: (k: string) => request(() => { t.delete(k); }),
          clear: () => request(() => { t.clear(); }),
        }),
      };
      later(() => later(() => tx.oncomplete?.()));
      return tx;
    },
    createObjectStore(name: string) { tables.set(name, new Map()); },
  };
  return {
    tables,
    api: {
      open() {
        const req: { result?: unknown; onupgradeneeded?: () => void; onsuccess?: () => void; onerror?: () => void } = { result: db };
        later(() => { if (!tables.size) req.onupgradeneeded?.(); req.onsuccess?.(); });
        return req;
      },
    },
  };
}

test("IndexedDB:启动时读进内存、老 localStorage 的搬过来;大份也存得下;退出登录清空;重开能读回", async () => {
  const s = fresh();
  clearLastSeen();
  s.setItem("askill:lastseen:v1:old", JSON.stringify({ at: 1, value: { date: beijingToday(), n: 9 } }));
  const idb = fakeIndexedDB();
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: idb.api });
  const mod = await import(`../src/verticals/finance/lib/query/lastSeen.ts?idb=${Date.now()}`) as typeof import("../src/verticals/finance/lib/query/lastSeen.ts");
  await mod.hydrateLastSeen(2_000);
  assert.equal(s.getItem("askill:lastseen:v1:old"), null, "localStorage 的搬走了");
  const big = mod.lastSeen<{ date: string; pad: string }>(["big"]);
  big.save({ date: beijingToday(), pad: "z".repeat(1_500_000) });
  assert.equal(mod.lastSeen<{ date: string; pad: string }>(["big"]).initial().initialData()!.pad.length, 1_500_000, "1.5MB 的也存得下");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(idb.tables.get("entries")!.size, 2, "写进了 IndexedDB(搬来的 + 新存的)");
  assert.equal(Object.keys(s).length, 0, "localStorage 不再占");
  const reopened = await import(`../src/verticals/finance/lib/query/lastSeen.ts?idb2=${Date.now()}`) as typeof import("../src/verticals/finance/lib/query/lastSeen.ts");
  await reopened.hydrateLastSeen(2_000);
  assert.equal(reopened.lastSeen<{ date: string; pad: string }>(["big"]).initial().initialData()!.pad.length, 1_500_000, "重开页面能读回");
  await mod.clearLastSeen();
  assert.equal(idb.tables.get("entries")!.size, 0, "退出登录清空 IndexedDB");
  assert.equal(mod.lastSeen<{ date: string }>(["big"]).initial().initialData(), undefined);
  Reflect.deleteProperty(globalThis, "indexedDB");
});

test("服务器标了定稿的记住内容:新开标签直接用、不重取,跨交易阶段同一份;没定稿的照旧先摆再取", async () => {
  const s = new MemStorage();
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: s, sessionStorage: new MemStorage() } });
  clearLastSeen();
  const { cachedQuery, FINAL_TTL, isFinal, pastDay } = await import("../src/verticals/finance/lib/query/cached.ts");
  const { QueryClient } = await import("@tanstack/react-query");
  let calls = 0, final = true;
  const make = () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const q = cachedQuery<{ date: string; archive_final?: boolean; n: number }, string>({
      client, key: (day) => ["test-final", day], id: (day) => day, remember: () => true, acrossPeriods: pastDay,
      fetch: async (day) => ({ date: day, n: ++calls, ...(final ? { archive_final: true } : {}) }),
      ttl: (v) => isFinal(v) ? FINAL_TTL : 30 * 60_000,
    });
    return { client, q };
  };
  const tab1 = make();
  await tab1.client.fetchQuery(tab1.q.options("2026-11-20"));
  assert.equal(calls, 1);
  assert.equal(tab1.q.key("2026-11-20").length, 2, "往日不带交易阶段");
  const tab2 = make();
  const hit = await tab2.client.fetchQuery(tab2.q.options("2026-11-20"));
  assert.deepEqual([hit.n, calls], [1, 1], "定稿的:新标签直接用");
  final = false;
  await tab2.client.fetchQuery(tab2.q.options("2026-11-21"));
  const tab3 = make();
  await tab3.client.fetchQuery(tab3.q.options("2026-11-21"));
  assert.equal(calls, 3, "没定稿的:新标签照旧去取");
});
