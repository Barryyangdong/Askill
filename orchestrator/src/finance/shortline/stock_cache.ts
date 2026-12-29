/**
 * 个股公共读数的缓存:按股票代码存在本机数据区 `stock-cache/<种类>/<键>.json`,几处页面读同一份。
 *
 * - 种类:kline(整段 K 线,完整个股页用)、daily(同一次算出来的最后 120 根日 K,个股抽屉用)、minute(分时)、
 *   dossier(短线档案的公共部分)、theme(题材走势,按 `<题材代码>.<分时 / 日 K / 资金>` 一条一份,见 theme_series.ts)、
 *   daybars(题材走势用的一段不复权日线,theme_bars.ts)、notices(某只某天的公告,`<代码>-<日期>`,day_notices.ts)、
 *   earnings(算好的财报卡,earnings_brief.ts),
 *   另有几份整表:names.json(代码 → 名字)、macro.json(宏观日历)、index-days.json(交易日清单)。
 * - 🔴 这里只放按代码的公开行情 / 公告读数。谁的自选、持仓、成交、提醒都不进来;
 *   后台预算时把所有人的股票合成一个代码集合只在内存里用,不落盘,这里也看不出哪只是谁关注的。
 * - 每个文件 `{at, value}`:at 是写下的时刻(毫秒),新不新由调用方按 settle_clock 的规则判断。
 * - 读按文件的修改时间和大小记在内存里(最多 400 份,整段 K 线和题材日线不记),同一个文件没变就不重读。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { safePath, type ServiceContext } from "../../service.ts";

export type StockCacheKind = "kline" | "daily" | "minute" | "dossier" | "theme" | "daybars" | "notices" | "earnings";
export interface Cached<T> { at: number; value: T }

const KEY_RE = /^[0-9A-Za-z][0-9A-Za-z._-]{0,79}$/;
const DIR = "stock-cache";

export function stockCacheFile(ctx: Pick<ServiceContext, "dataRoot">, kind: StockCacheKind | null, key: string): string {
  if (!KEY_RE.test(key)) throw new Error(`共用缓存的键不合法:${key.slice(0, 40)}`);
  return kind ? safePath(ctx, DIR, kind, `${key}.json`) : safePath(ctx, DIR, `${key}.json`);
}

const mem = new Map<string, { stamp: string; value: Cached<unknown> | null }>();
const MEM_MAX = 400;

export function readStockCache<T>(ctx: Pick<ServiceContext, "dataRoot">, kind: StockCacheKind | null, key: string): Cached<T> | null {
  let file: string;
  try { file = stockCacheFile(ctx, kind, key); } catch { return null; }
  let stamp: string;
  try { const st = fs.statSync(file); stamp = `${st.mtimeMs}:${st.size}`; } catch { return null; }
  const hit = mem.get(file);
  if (hit && hit.stamp === stamp) return hit.value as Cached<T> | null;
  let value: Cached<T> | null = null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Cached<T>;
    if (raw && typeof raw.at === "number" && Number.isFinite(raw.at) && raw.value !== undefined) value = raw;
  } catch { value = null; }
  // 整段 K 线一份上百 KB,不留在内存里(几百只就是几十上百 MB),每次从磁盘读
  // 题材日线一次读一两百只,留着会把别的都挤出去
  if (kind === "kline" || kind === "daybars") return value;
  mem.delete(file);
  mem.set(file, { stamp, value });
  if (mem.size > MEM_MAX) mem.delete(mem.keys().next().value!);
  return value;
}

export function writeStockCache(ctx: Pick<ServiceContext, "dataRoot">, kind: StockCacheKind | null, key: string, value: unknown, at = Date.now()): void {
  const file = stockCacheFile(ctx, kind, key);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ at, value } satisfies Cached<unknown>), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** 删掉一个种类里超过 maxAgeMs 没更新的文件(后台预算每轮收尾时清一次,缓存区不无限长) */
export function purgeStockCache(ctx: Pick<ServiceContext, "dataRoot">, kind: StockCacheKind, maxAgeMs: number, now = Date.now()): number {
  let dir: string;
  try { dir = path.dirname(stockCacheFile(ctx, kind, "x")); } catch { return 0; }
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return 0; }
  let n = 0;
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      const st = fs.lstatSync(file);
      if (st.isFile() && now - st.mtimeMs > maxAgeMs) { fs.rmSync(file, { force: true }); n++; }
    } catch { /* 别的进程刚删 */ }
  }
  return n;
}

/** 测试用 */
export function resetStockCacheMemory(): void { mem.clear(); }

// ---------------------------------------------------------------- 后台预算的进度(只有日子、时刻和条数,没有代码)

export interface PrepareState {
  /** 预算的是哪个交易日收盘后的读数 */
  day?: string;
  /** 这一轮从什么时候开始取(事件日历的公告类读数认这一刻之后取到的快照) */
  started_at?: string;
  finished_at?: string;
  /** 各部分做了多少只 */
  counts?: Record<string, number>;
  note?: string;
  /** 连着没做完的次数(按日子算,换日清零) */
  attempts?: { on: string; n: number };
  /** 正在做哪一部分(names / minute / kline / daybars / notices / dossier / events / macro / tactics / purge);做完了不写 */
  step?: string;
  /** 这一轮子进程的堆用到过多少(MB,隔几秒看一次的最高值);和堆上限比,看还有多少余地 */
  heap_mb?: number;
  /**
   * 最近一次子进程异常退出(堆满了、被杀、出错):哪天、什么时候、停在哪一部分、当时堆多大、怎么退的。
   * 子进程的报错只打在启动它的终端里,关了就没了,所以记在这里;下一轮开始时照旧带着,直到下一次异常退出才换掉。
   * 只有步骤名、数字和退出原因,没有股票代码。
   */
  failure?: PrepareFailure;
}

export interface PrepareFailure {
  /** 备的是哪个交易日 */
  day: string;
  /** 什么时候退出的(ISO) */
  at: string;
  step?: string;
  heap_mb?: number;
  /** 子进程的堆上限(MB) */
  limit_mb: number;
  /** 退出码或信号,如 `134`、`SIGABRT`、`SIGKILL` */
  exit: string;
  /** 给人看的原因 */
  reason: string;
}

export function readPrepareState(ctx: Pick<ServiceContext, "dataRoot">): PrepareState {
  return readStockCache<PrepareState>(ctx, null, "prepare")?.value ?? {};
}

export function writePrepareState(ctx: Pick<ServiceContext, "dataRoot">, s: PrepareState): void {
  try { writeStockCache(ctx, null, "prepare", s); } catch { /* 下次再记 */ }
}

/** 最近一轮盘后预算开始的时刻(毫秒);太久以前的(后台停了一天多)不算 = null */
export const BATCH_VALID_MS = 30 * 3600_000;
export function lastBatchAt(ctx: Pick<ServiceContext, "dataRoot">, now = Date.now()): number | null {
  const at = Date.parse(readPrepareState(ctx).started_at ?? "");
  return Number.isFinite(at) && at <= now && now - at < BATCH_VALID_MS ? at : null;
}

/** 代码 → 名字(全市场公开的名字表,后台预算时顺手存;事件日历补名字先查它) */
export function cachedNames(ctx: Pick<ServiceContext, "dataRoot">): Record<string, string> {
  const v = readStockCache<Record<string, string>>(ctx, null, "names")?.value;
  return v && typeof v === "object" ? v : {};
}
