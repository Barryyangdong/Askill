/**
 * 复盘「今天」的常备区:今天还没定稿的复盘读数,由后台进程按节拍算好写成文件(review_today_warm.ts),
 * 本机 API 进程收到今天的复盘请求时直接回文件,不现取、不现算 —— 收盘后到各块定稿前那一阵(15:00 到傍晚),
 * 打开复盘和往日一样快,页面开几个都只算一份。
 *
 * - 存在数据区 `review-today/<日期>/<面板>-<参数指纹>.json`,只放全市场的公开读数(和数据仓同一套指纹,见 review_archive.ts)。
 * - 每份带着写下的时刻;太旧(后台停了)就不认,请求退回原来的路(读仓或现算)。
 * - 只认后台进程(另一个进程)拿着常备锁 `review-today.owner` 时写的文件:单进程形态(直接跑 api.ts、测试)没有常备,照旧现算。
 * - 写这里的只有后台常备;定稿了的那份进数据仓(review-archive),这里的只管今天、只当过渡。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { readJsonIfExists } from "../fsutil.ts";
import { ownershipHeld } from "../process_ownership.ts";
import { type ServiceContext } from "../service.ts";
import { clockOf } from "./shortline/intraday.ts";
import { writePrivateJson } from "./shortline/monitor_state.ts";

/** 口径变了就加一 */
export const TODAY_VERSION = 1;
/** 文件超过这么久没更新(后台进程停了、或今天的常备已经收工),不再回给页面 */
export const TODAY_MAX_AGE_MS = 30 * 60_000;
/** 收盘后从这时起常备今天 */
export const TODAY_START_HM = "15:00";
/** 最迟收工(最晚那块的定稿时刻 18:30 之后再留一阵给源站迟到);之后今天还没齐的交给往日补数 */
export const TODAY_END_HM = "20:00";
/** 盘中「看今天」的读数:常备 90 秒一轮,超过这么久就是后台停了,不拿它冒充此刻 */
export const LIVE_MAX_AGE_MS = 5 * 60_000;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[a-z][a-z0-9_-]{0,39}$/;

export interface TodayFile { version: number; id: string; day: string; at: number; query: Record<string, string>; result: unknown;
  /** 算这一份时用到的输入(day_inputs.ts 的 Probe):下一轮核对没变就不重算,只续上 at */
  probes?: unknown[] }

/** 参与指纹的参数:去掉 refresh,按键排序 */
function keyQuery(query: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(query).filter(([k]) => k !== "refresh").sort(([a], [b]) => a.localeCompare(b)));
}

export function todayFile(root: string, id: string, query: Record<string, string>): string | null {
  const day = query.date;
  if (!day || !DAY_RE.test(day) || !ID_RE.test(id)) return null;
  const sig = crypto.createHash("sha1").update(`${TODAY_VERSION}\u0000${id}\u0000${JSON.stringify(keyQuery(query))}`).digest("hex").slice(0, 16);
  return path.join(root, "review-today", day, `${id}-${sig}.json`);
}

export const todayOwnerFile = (root: string) => path.join(root, "review-today.owner");

/** 今天常备的状态文件:各块没算出来的原因(review_archive.ts 的 noteFailures) */
export const todayStatusFile = (root: string) => path.join(root, "review-today", "status.json");

const localOwner = new Set<string>();
/** 本进程拿着常备锁(后台进程自己不读自己写的文件,免得拿旧的顶着新的) */
export function markTodayLocal(root: string, on: boolean): void {
  if (on) localOwner.add(path.resolve(root)); else localOwner.delete(path.resolve(root));
}

const heldCache = new Map<string, { at: number; value: boolean }>();
/** 常备在**另一个**进程里跑(探测结果缓存 2 秒) */
export function todayWarmElsewhere(root: string, now = Date.now()): boolean {
  const key = path.resolve(root);
  if (localOwner.has(key)) return false;
  const hit = heldCache.get(key);
  if (hit && now - hit.at >= 0 && now - hit.at < 2_000) return hit.value;
  let value = false;
  try { value = ownershipHeld(todayOwnerFile(root)); } catch { value = false; }
  heldCache.set(key, { at: now, value });
  return value;
}

const busy = new Set<string>();
/**
 * 今天的常备正在收盘后那一阵里干活(各块还没全部定稿进仓):同一个后台进程里的往日补数这时候先停,
 * 两边都要在子进程里把多天的数据读进内存,叠在一起内存扛不住。
 */
export function setTodayBusy(root: string, on: boolean): void {
  if (on) busy.add(path.resolve(root)); else busy.delete(path.resolve(root));
}
export function todayBusy(root: string): boolean { return busy.has(path.resolve(root)); }

/** 测试用 */
export function resetTodayState(): void { localOwner.clear(); heldCache.clear(); busy.clear(); parsed.clear(); }

export function writeToday(ctx: Pick<ServiceContext, "dataRoot">, id: string, query: Record<string, string>, result: unknown, now = Date.now(), probes?: unknown[]): boolean {
  const file = todayFile(ctx.dataRoot, id, query);
  if (!file) return false;
  writePrivateJson(file, { version: TODAY_VERSION, id, day: query.date!, at: now, query: keyQuery(query), result, ...(probes ? { probes } : {}) } satisfies TodayFile);
  return true;
}

/** 按文件的修改时间和大小记住解析结果:几百人同时看,一份文件只解析一次(一屏几百 KB) */
const parsed = new Map<string, { stamp: string; value: TodayFile | null }>();
const PARSED_MAX = 64;

/** 文件本身(不管谁在写、新不新) */
export function readTodayFile(ctx: Pick<ServiceContext, "dataRoot">, id: string, query: Record<string, string>): TodayFile | null {
  const file = todayFile(ctx.dataRoot, id, query);
  if (!file) return null;
  let stamp: string;
  try { const st = fs.statSync(file); stamp = `${st.mtimeMs}:${st.size}`; } catch { return null; }
  const hit = parsed.get(file);
  if (hit && hit.stamp === stamp) return hit.value;
  const raw = readJsonIfExists<TodayFile>(file);
  const value = !raw || raw.version !== TODAY_VERSION || raw.id !== id || raw.day !== query.date || typeof raw.at !== "number" || raw.result === undefined ? null : raw;
  if (parsed.size >= PARSED_MAX) parsed.clear();
  parsed.set(file, { stamp, value });
  return value;
}

/**
 * 页面请求能直接用的常备结果:日期是今天、后台常备在别的进程里跑着、文件没停更太久。
 * 后台进程自己(放宽了取数时限的 ctx)一律不读,它要的是新算的。
 */
export function servedToday(ctx: ServiceContext, id: string, query: Record<string, string>, now = Date.now(), maxAgeMs = TODAY_MAX_AGE_MS): unknown | undefined {
  if (ctx.fetchTimeoutFloorMs || query.refresh === "1") return undefined;
  if (query.date !== clockOf(new Date(now)).day) return undefined;
  const root = ctx.dataRoot;
  if (!todayWarmElsewhere(root, now)) return undefined;
  const raw = readTodayFile(ctx, id, query);
  if (!raw) return undefined;
  const age = now - raw.at;
  return age >= -60_000 && age < maxAgeMs ? raw.result : undefined;
}

/** 删掉今天以前的常备文件(换日以后就没用了,定稿的那份在数据仓里) */
export function pruneToday(root: string, today: string): number {
  const base = path.join(root, "review-today");
  let removed = 0;
  let days: string[] = [];
  try { days = fs.readdirSync(base).filter((d) => DAY_RE.test(d) && d < today); } catch { return 0; }
  for (const d of days) {
    try { fs.rmSync(path.join(base, d), { recursive: true, force: true }); removed++; } catch { /* 下次再删 */ }
  }
  return removed;
}
