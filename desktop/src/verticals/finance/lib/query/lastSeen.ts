/**
 * 盯盘这类一直在变的读数：浏览器记住上一次看到的，下次打开（刷新、关掉再开）先把它摆出来，再原地换成最新的。
 *
 * - 只认当天（北京时间）的：内容里的 `date` 不是今天就不拿出来，不拿昨天的数冒充今天。
 * - 存 IndexedDB（单份上限约 5MB、合计约 50MB，超了先删最旧的）：页面启动时一次读进内存（hydrateLastSeen），
 *   之后读是同步的、写是后台的。原来存 localStorage 合计只有 2.4MB，盘面整屏一大块就把统计、龙虎榜挤掉，
 *   回来又是「加载中」。浏览器不给 IndexedDB（隐私模式、测试环境）时退回 localStorage 的老办法。
 * - 存不进去不影响正常取数。
 * - 只放公开行情读数。持仓、自选这类个人的东西由调用方的 `project` 去掉再存（盯盘轮询见 useWatchPoll.ts）；
 *   网站版退出登录时整组清掉（clearLastSeen）。
 * - 摆出来的内容带着当初收到的时刻（initialDataUpdatedAt），页面照常按它显示「截至几点」，并立刻去取新的。
 */
import { hashKey, type QueryKey } from "@tanstack/react-query";
import { beijingToday } from "../../../../core/lib/beijingTime.ts";

const PREFIX = "askill:lastseen:v1:";
/** localStorage 退路的上限 */
const MAX_ENTRY = 600_000;
const MAX_TOTAL = 2_400_000;
/** IndexedDB 的上限（按 JSON 长度估） */
const IDB_MAX_ENTRY = 5_000_000;
const IDB_MAX_TOTAL = 50_000_000;
const IDB_NAME = "askill-lastseen";
const IDB_STORE = "entries";

interface Saved<T> { at: number; value: T }
interface Held { at: number; value: unknown; size: number }

function store(): Storage | null {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
}

/** IndexedDB 打开并读进内存以后才有；之前（或没有 IndexedDB）一律走 localStorage */
let db: IDBDatabase | null = null;
const held = new Map<string, Held>();
let heldTotal = 0;

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
}

function idbWrite(run: (s: IDBObjectStore) => void): void {
  if (!db) return;
  try {
    const tx = db.transaction(IDB_STORE, "readwrite");
    run(tx.objectStore(IDB_STORE));
  } catch { /* 写不进去：这次只留在内存 */ }
}

/**
 * 页面启动时调一次：打开 IndexedDB、把记住的读数读进内存，并把老版本存在 localStorage 里的搬过来。
 * 最多等 `waitMs`（默认 400ms），超时就先用 localStorage 的老办法、不挡页面；读完后再切到 IndexedDB。
 */
let hydrating: Promise<void> | null = null;
export function hydrateLastSeen(waitMs = 400): Promise<void> {
  hydrating ??= (async () => {
    if (typeof indexedDB === "undefined") return;
    try {
      const open = indexedDB.open(IDB_NAME, 1);
      open.onupgradeneeded = () => { open.result.createObjectStore(IDB_STORE); };
      const opened = await idbRequest(open);
      const tx = opened.transaction(IDB_STORE, "readonly");
      const os = tx.objectStore(IDB_STORE);
      const [keys, values] = await Promise.all([idbRequest(os.getAllKeys()), idbRequest(os.getAll())]);
      held.clear(); heldTotal = 0;
      keys.forEach((k, i) => {
        const v = values[i] as Held | undefined;
        if (typeof k === "string" && v && typeof v.at === "number" && typeof v.size === "number") { held.set(k, v); heldTotal += v.size; }
      });
      db = opened;
      migrateLocal();
    } catch { db = null; }
  })();
  return Promise.race([hydrating, new Promise<void>((r) => setTimeout(r, waitMs))]);
}

/** 老版本存在 localStorage 的：搬进 IndexedDB 后删掉，腾出 localStorage */
function migrateLocal(): void {
  const s = store();
  if (!s) return;
  try {
    for (const k of Object.keys(s)) {
      if (!k.startsWith(PREFIX) || k === INDEX) continue;
      const raw = s.getItem(k);
      s.removeItem(k);
      if (!raw || held.has(k)) continue;
      try {
        const saved = JSON.parse(raw) as Saved<unknown>;
        if (saved && typeof saved.at === "number" && saved.value && typeof saved.value === "object") hold(k, saved.at, saved.value, raw.length);
      } catch { /* 坏的不搬 */ }
    }
    s.removeItem(INDEX);
  } catch { /* 搬不了就算了 */ }
}

/** 放进内存和 IndexedDB；合计超了先删最旧的 */
function hold(id: string, at: number, value: unknown, size: number): void {
  const prev = held.get(id);
  if (prev) { heldTotal -= prev.size; held.delete(id); }
  if (size > IDB_MAX_ENTRY) { idbWrite((os) => os.delete(id)); return; }
  const entry: Held = { at, value, size };
  held.set(id, entry);
  heldTotal += size;
  const evicted: string[] = [];
  if (heldTotal > IDB_MAX_TOTAL) {
    for (const [k, o] of [...held.entries()].sort((x, y) => x[1].at - y[1].at)) {
      if (heldTotal <= IDB_MAX_TOTAL || k === id) continue;
      held.delete(k); heldTotal -= o.size; evicted.push(k);
    }
  }
  idbWrite((os) => { os.put(entry, id); for (const k of evicted) os.delete(k); });
}

export interface LastSeen<T> {
  /**
   * 交给 useQuery 的初值（函数形式：只在建查询时读一次存储，组件每次重画不重读）。没有可用的就都是 undefined。
   */
  initial(): { initialData: () => T | undefined; initialDataUpdatedAt: () => number | undefined };
  save(value: T): void;
}

export function lastSeen<T extends { date?: string | null }>(key: QueryKey, project: (value: T) => T = (v) => v): LastSeen<T> {
  return remembered<T>(key, project, (value) => value.date === beijingToday());
}

/**
 * 同上,但不限当天:按日期取的复盘读数(看哪天就是哪天的),下次打开同一天先摆上次的。
 * `keep` 决定读回来的能不能用。
 */
export function remembered<T>(key: QueryKey, project: (value: T) => T = (v) => v, keep: (value: T) => boolean = () => true): LastSeen<T> {
  const id = PREFIX + hashKey(key);
  // initialData 和 initialDataUpdatedAt 各问一次：1 秒内共用同一次读取
  let peeked: { when: number; saved: Saved<T> | null } | null = null;
  const peek = (): Saved<T> | null => {
    const now = Date.now();
    if (peeked && now - peeked.when < 1_000) return peeked.saved;
    peeked = { when: now, saved: read() };
    return peeked.saved;
  };
  const read = (): Saved<T> | null => {
    if (db) {
      const h = held.get(id);
      if (!h) return null;
      if (!h.value || typeof h.value !== "object" || !keep(h.value as T)) { held.delete(id); heldTotal -= h.size; idbWrite((os) => os.delete(id)); return null; }
      return { at: h.at, value: h.value as T };
    }
    const s = store();
    if (!s) return null;
    try {
      const raw = s.getItem(id);
      if (!raw) return null;
      const saved = JSON.parse(raw) as Saved<T>;
      if (!saved || typeof saved.at !== "number" || !saved.value || typeof saved.value !== "object" || !keep(saved.value)) {
        s.removeItem(id);
        return null;
      }
      return saved;
    } catch { return null; }
  };
  return {
    initial() {
      return { initialData: () => peek()?.value, initialDataUpdatedAt: () => peek()?.at };
    },
    save(value) {
      if (!value || typeof value !== "object") return;
      // 盯盘轮询 3 秒一轮：10 秒内只存一次
      const now = Date.now();
      if (now - (lastSave.get(id) ?? 0) < SAVE_EVERY_MS) return;
      lastSave.set(id, now);
      peeked = null;
      if (db) {
        try {
          const projected = project(value);
          hold(id, now, projected, JSON.stringify(projected).length);
        } catch { /* 存不进去：只留在 TanStack 的内存里 */ }
        return;
      }
      const s = store();
      if (!s) return;
      try {
        const raw = JSON.stringify({ at: now, value: project(value) } satisfies Saved<T>);
        const index = readIndex(s);
        delete index[id];
        s.removeItem(id);
        if (raw.length <= MAX_ENTRY) {
          // 合计超了先删最旧的
          const others = Object.entries(index).sort((x, y) => x[1].at - y[1].at);
          let total = raw.length + others.reduce((n, [, o]) => n + o.size, 0);
          while (others.length && total > MAX_TOTAL) { const [k, o] = others.shift()!; s.removeItem(k); delete index[k]; total -= o.size; }
          s.setItem(id, raw);
          index[id] = { at: now, size: raw.length };
        }
        s.setItem(INDEX, JSON.stringify(index));
      } catch { /* 写满或被禁用：只留在内存里 */ }
    },
  };
}

const SAVE_EVERY_MS = 10_000;
const lastSave = new Map<string, number>();
/** 每份存了多大、什么时候存的：删旧的时候不用把每份都读出来解析 */
const INDEX = PREFIX + "index";
function readIndex(s: Storage): Record<string, { at: number; size: number }> {
  try {
    const raw = JSON.parse(s.getItem(INDEX) ?? "{}") as Record<string, { at: number; size: number }>;
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch { return {}; }
}

/** 退出登录：记住的读数整组清掉 */
export function clearLastSeen(): Promise<void> {
  held.clear(); heldTotal = 0;
  lastSave.clear();
  const s = store();
  if (s) try { for (const k of Object.keys(s)) if (k.startsWith(PREFIX)) s.removeItem(k); } catch { /* 无所谓 */ }
  // 退出登录后马上换页：等 IndexedDB 真清完（最多 1 秒），免得下一个登录的人看到上一个人的
  if (!db) return Promise.resolve();
  const current = db;
  return Promise.race([
    new Promise<void>((resolve) => {
      try {
        const tx = current.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).clear();
        tx.oncomplete = () => resolve(); tx.onerror = () => resolve(); tx.onabort = () => resolve();
      } catch { resolve(); }
    }),
    new Promise<void>((r) => setTimeout(r, 1_000)),
  ]);
}
