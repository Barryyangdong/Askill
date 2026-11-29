/**
 * 自选股 —— **存在用户自有台账里**（`watch` 种类），不是浏览器缓存。
 * 理由与研究记录相同：清缓存不该让自选消失，而且 agent 要读得到。
 *
 * 读取使用最后确认的快照，保存由服务端在台账锁内按代码执行。
 */
import { backend, type LedgerRecord } from "./backend.ts";
import { normalizeMarketSymbol } from "./marketSymbol.ts";

let cache: string[] = [];
let names = new Map<string, string>();
let seq = 0;

function acceptRows(rows: LedgerRecord[]) {
  const codes = new Set<string>();
  const fresh = new Map<string, string>();
  for (const row of rows) {
    const code = normalizeMarketSymbol(row.symbol);
    if (!code) continue;
    codes.add(code);
    if (typeof row.name === "string" && row.name && !fresh.has(code)) fresh.set(code, row.name);
  }
  cache = [...codes];
  names = fresh;
}

/** 台账里该代码的名称；没有则 null（调用方再往代码兜底） */
export function watchNameOf(code: string): string | null {
  return names.get(code) ?? null;
}

/** 自选页显示用的名称:行情名 → 台账里存的名称 → 代码。显示、排序、提示文字都用这一个,免得排序和显示对不上 */
export function watchDisplayName(code: string, quoteName?: string | null): string {
  return quoteName || watchNameOf(code) || code;
}

/**
 * 🔴 慢快照不许覆盖新缓存:hydrate 在途时若有写入完成,先发的那次 hydrate 会带回
 *    **不含新记录的旧快照**,落地后表现为"刚存的东西不见了"。用序号丢弃过期结果。
 */
export async function hydrateWatch(request?: ReturnType<typeof backend.ledger>): Promise<void> {
  const mine = ++seq;
  const snapshot = await (request ?? backend.ledger());
  if (mine !== seq) return;
  acceptRows(snapshot.records.watch ?? []);
}

/** ⚠️ 返回**副本**:直接交出内部数组的话,调用方一个 `sort()` / `push()` 就改了缓存而没写台账 */
export function loadWatch(): string[] {
  return [...cache];
}

let saveQueue: Promise<void> = Promise.resolve();

function change(action: "add" | "remove" | "replace", codes: string[]): Promise<number> {
  const symbols = new Set<string>();
  for (const code of codes) {
    const symbol = normalizeMarketSymbol(code);
    if (!symbol) return Promise.reject(new Error(`代码不对：${code}`));
    symbols.add(symbol);
  }
  const work = saveQueue.then(async () => {
    try {
      const result = await backend.watchChange(action, [...symbols]);
      ++seq;
      acceptRows(result.records);
      return result.added;
    } catch (e) {
      // 服务端可能已落盘而响应丢失。网络恢复后同一动作可安全重试。
      await hydrateWatch().catch(() => undefined);
      throw e;
    }
  });
  saveQueue = work.then(() => undefined, () => undefined);
  return work;
}

export const addWatchBatch = (codes: string[]) => change("add", codes);
export const addWatch = async (code: string): Promise<void> => { await change("add", [code]); };
export const removeWatch = async (code: string): Promise<void> => { await change("remove", [code]); };
/** 显式整表替换，仅供确实要替换全部自选的操作使用。 */
export const replaceWatch = async (codes: string[]): Promise<void> => { await change("replace", codes); };
