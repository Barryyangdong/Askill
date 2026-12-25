/**
 * 交易日清单(上证A股指数日 K 里有哪些日子),后台常备一份,页面定「近 N 个交易日」时直接读。
 *
 * 原来每处都带 5 分钟时限现问腾讯:过期的那一刻谁打开个股档案、复盘、明日验证,谁就在请求里等一次上游。
 * 但这份清单一天只多一个日子(开盘后出现今天那根),往日永远不变 —— 所以后台备好、存进数据根的 `stock-cache/index-days.json`:
 * - 后台(finance-index-days,只在独立的后台进程里跑)启动时取一次;交易日 09:15 起一分钟看一次,今天出现了就停,收盘后再取一次。
 * - 请求只读这一份。清单说得准那天就直接用:那天不晚于清单最后一天,或清单是最近一次收盘之后(盘中是几分钟内)取的。
 * - 说不准(还没有清单、后台没在跑、盘中今天还没出现而清单已经旧了)才现取一次并存下,同时来问的共用同一次;
 *   刚失败过的一分钟内不再问,手上那份只差今天就照用。宁可等这一次,也不回一个悄悄漏了几天的窗口。
 */
import { registerBackgroundService } from "../../background_services.ts";
import { fetchEndpoint, type ServiceContext } from "../../service.ts";
import { localClock } from "../../notify.ts";
import { klineBars } from "../abnormal.ts";
import { SCHEDULE_TZ } from "../schedule.ts";
import { dayValue, registerDayValue } from "./day_inputs.ts";
import { SETTLE_HM, beijingMs, freshEnough, inSession, lastSettle } from "./settle_clock.ts";
import { readStockCache, writeStockCache } from "./stock_cache.ts";

const FILE = "index-days";
/** 一页能取到的最多根数,约两年半;更早的日子由调用方按日期另取 */
const COUNT = 640;
/** 盘中今天还没出现时,多久以前取的清单还算数(和原来的缓存时限一致) */
const LIVE_MS = 5 * 60_000;
const FAIL_GAP_MS = 60_000;

/** 取数入口(测试换成假的) */
export const indexDaysDeps: { fetch: typeof fetchEndpoint } = { fetch: fetchEndpoint };

type Root = Pick<ServiceContext, "dataRoot">;
interface Kept { at: number; days: string[] }

function kept(ctx: Root): Kept | null {
  const f = readStockCache<string[]>(ctx, null, FILE);
  return f && Array.isArray(f.value) && f.value.length ? { at: f.at, days: f.value } : null;
}
registerDayValue("index_days", (ctx) => kept(ctx)?.days ?? []);

/** 这份清单说不说得准 date 这一天(在不在里面都算数) */
function covers(k: Kept, date: string, now: Date, root: string): boolean {
  return date <= k.days.at(-1)! || freshEnough(k.at, now, LIVE_MS, root);
}

const flights = new Map<string, Promise<boolean>>();
const failedAt = new Map<string, number>();

/** 取一次存下(同时只取一次,不跟某一个请求取消)。返回取没取到 */
export function refreshIndexDays(ctx: ServiceContext, now = new Date()): Promise<boolean> {
  const root = ctx.dataRoot;
  const flying = flights.get(root);
  if (flying) return flying;
  const run = (async () => {
    try {
      const r = await indexDaysDeps.fetch(ctx, { endpoint: "tx_kline", symbol: "sh000002", args: { count: COUNT }, consistency: { mode: "fresh" }, signal: AbortSignal.timeout(60_000) });
      const days = klineBars(ctx, r.envelope, r.out_dir).map((b) => b.date);
      const old = kept(ctx);
      // 源站偶尔回得比手上的旧(少了最新的日子):不拿它盖掉
      if (days.length && !(old && days.at(-1)! < old.days.at(-1)!)) {
        writeStockCache(ctx, null, FILE, days, now.getTime());
        failedAt.delete(root);
        return true;
      }
    } catch { /* 下面记一次失败 */ }
    failedAt.set(root, now.getTime());
    return false;
  })().finally(() => { flights.delete(root); });
  flights.set(root, run);
  return run;
}

function whileWaiting<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const off = () => reject(signal.reason);
    signal.addEventListener("abort", off, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", off));
  });
}

/** 只差今天这一根说不准(往日都齐):清单是今天以前最近一次收盘之后取的 */
function pastWhole(k: Kept, now: Date, root: string): boolean {
  return k.at >= lastSettle(new Date(beijingMs(localClock(now, SCHEDULE_TZ).day, "00:00")), root);
}

/** 交易日清单(升序,近两年半),够判断 date 和它之前的日子;一份都没有、或手上那份可能漏了往日又没取到新的 = 空数组 */
export async function indexDays(ctx: ServiceContext, date: string, signal: AbortSignal, now = new Date()): Promise<string[]> {
  const root = ctx.dataRoot;
  const have = kept(ctx);
  if (!have || !covers(have, date, now, root)) {
    const failed = failedAt.get(root);
    if (failed === undefined || Math.abs(now.getTime() - failed) >= FAIL_GAP_MS) await whileWaiting(refreshIndexDays(ctx, now), signal);
  }
  const k = kept(ctx);
  const days = dayValue<string[]>(ctx, "index_days", {});
  return k && (covers(k, date, now, root) || pastWhole(k, now, root)) ? days : [];
}

/** 后台下一次隔多久再看;要不要现在就取 */
export function indexDaysDue(ctx: Root, now = new Date()): { due: boolean; nextMs: number } {
  const root = ctx.dataRoot;
  const { day, hm } = localClock(now, SCHEDULE_TZ);
  const have = kept(ctx);
  if (!have) return { due: true, nextMs: 60_000 };
  if (inSession(now, root)) {
    if (have.days.at(-1)! >= day) return { due: false, nextMs: 5 * 60_000 };
    // 今天那根开盘前后出现;过了 10 点还没有多半是休市的工作日,放慢,但不超过清单的时限
    const every = hm < "10:00" ? 60_000 : 4 * 60_000;
    return { due: now.getTime() - have.at >= every - 5_000, nextMs: every };
  }
  // 09:15 就要开始看今天的,别一觉睡过头
  const open = beijingMs(day, "09:15") - now.getTime();
  return { due: have.at < lastSettle(now, root), nextMs: open > 0 ? Math.min(5 * 60_000, open + 1000) : hm < SETTLE_HM ? 60_000 : 5 * 60_000 };
}

registerBackgroundService("finance-index-days", (ctx) => {
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const loop = async () => {
    let next = 60_000;
    try {
      const plan = indexDaysDue(ctx);
      // 没取到的一分钟后再试
      next = plan.due && !(await refreshIndexDays(ctx)) ? 60_000 : plan.nextMs;
    } catch { /* 下一趟再看 */ }
    if (!closed) { timer = setTimeout(() => void loop(), next); timer.unref(); }
  };
  timer = setTimeout(() => void loop(), 1_000); timer.unref();
  return () => { closed = true; clearTimeout(timer); };
}, { workerOnly: true });

/** 测试用 */
export function resetIndexDays(): void { flights.clear(); failedAt.clear(); }
