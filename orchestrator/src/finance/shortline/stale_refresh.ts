/**
 * 先回旧、后台补(个股分时、整段 K 线):手里有一份今天早些时候存下的,先回它、标 `stale`,后台去取新的,
 * 页面一两秒后再要一次就是新的(desktop lib/stockCharts.ts 的 nextPoll)。
 *
 * - 同一把键同时只补一份;正在补时照样回旧的、标 stale。
 * - 补过一次(不管成没成)REFRESH_GAP_MS 内不再补,也不标 stale —— 源站这会儿取不到时,页面不会被一直告诉「马上有新的」、追着要。
 */
export const REFRESH_GAP_MS = 10_000;
const KEYS_MAX = 2000;

const flying = new Map<string, Promise<unknown>>();
const tried = new Map<string, number>();

/** 后台补一份。返回 true = 正在补(回给页面的那份标 stale),false = 刚补过、这次不补 */
export function refreshInBackground(key: string, run: () => Promise<unknown>, nowMs = Date.now()): boolean {
  if (flying.has(key)) return true;
  const last = tried.get(key);
  if (last !== undefined && nowMs - last < REFRESH_GAP_MS) return false;
  tried.delete(key);
  tried.set(key, nowMs);
  if (tried.size > KEYS_MAX) tried.delete(tried.keys().next().value!);
  const p = Promise.resolve().then(run).catch(() => undefined).finally(() => { flying.delete(key); });
  flying.set(key, p);
  return true;
}

/** 测试用:等某把键正在补的那份做完 */
export function refreshing(key: string): Promise<unknown> | undefined {
  return flying.get(key);
}

/** 测试用 */
export function resetRefresh(): void { flying.clear(); tried.clear(); }
