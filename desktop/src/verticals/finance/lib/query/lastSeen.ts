/**
 * 盯盘这类一直在变的读数：浏览器记住上一次看到的，下次打开（刷新、关掉再开）先把它摆出来，再原地换成最新的。
 *
 * - 只认当天（北京时间）的：内容里的 `date` 不是今天就不拿出来，不拿昨天的数冒充今天。
 * - 存 localStorage，单份上限约 600KB、合计约 2.4MB，超了先删最旧的；存不进去不影响正常取数。
 * - 只放公开行情读数。持仓、自选这类个人的东西由调用方的 `project` 去掉再存（盯盘轮询见 useWatchPoll.ts）；
 *   网站版退出登录时整组清掉（clearLastSeen）。
 * - 摆出来的内容带着当初收到的时刻（initialDataUpdatedAt），页面照常按它显示「截至几点」，并立刻去取新的。
 */
import { hashKey, type QueryKey } from "@tanstack/react-query";
import { beijingToday } from "../../../../core/lib/beijingTime.ts";

const PREFIX = "askill:lastseen:v1:";
const MAX_ENTRY = 600_000;
const MAX_TOTAL = 2_400_000;

interface Saved<T> { at: number; value: T }

function store(): Storage | null {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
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
      const s = store();
      if (!s || !value || typeof value !== "object") return;
      // 盯盘轮询 3 秒一轮：10 秒内只存一次
      const now = Date.now();
      if (now - (lastSave.get(id) ?? 0) < SAVE_EVERY_MS) return;
      lastSave.set(id, now);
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
export function clearLastSeen(): void {
  const s = store();
  if (!s) return;
  try { for (const k of Object.keys(s)) if (k.startsWith(PREFIX)) s.removeItem(k); } catch { /* 无所谓 */ }
  lastSave.clear();
}
