/**
 * 持续监测在进程之间的交接(双进程形态:监测循环在后台进程,页面请求在本机 API 进程,见 background_services.ts)。
 *
 * 全部经数据目录里的文件,不开任何端口:
 * - `monitor-control.json`:用户的开关意图(API 进程写,循环每一轮读);
 * - `monitor.json`:循环的运行状态(循环所在进程写,API 进程读);
 * - `monitor-loop.owner`:循环所在进程持有的内核锁 —— 能判断「循环正在别的进程里跑」,进程被强杀也会自动释放;
 * - `shortline/watch-live.json`:循环每一轮的盯盘结果,API 进程直接拿来回给页面,不再自己重复取数和判异动
 *   (异动只由循环所在进程判一次、只追加一次)。
 *
 * 单进程形态下循环就在本进程,这些文件照写,读的时候直接用内存里的状态。
 */
import fs from "node:fs";
import path from "node:path";

import { backgroundInSeparateProcess } from "../../background_services.ts";
import { ownershipHeld } from "../../process_ownership.ts";

export interface MonitorControl { enabled: boolean; changed_at: string }

export const controlFile = (dataRoot: string) => path.join(dataRoot, "monitor-control.json");
export const statusFile = (dataRoot: string) => path.join(dataRoot, "monitor.json");
export const loopOwnerFile = (dataRoot: string) => path.join(dataRoot, "monitor-loop.owner");
export const liveWatchFile = (dataRoot: string) => path.join(dataRoot, "shortline", "watch-live.json");

/** 本进程正在跑监测循环的数据目录 */
const localLoops = new Set<string>();
export function markLocalLoop(dataRoot: string, on: boolean): void {
  if (on) localLoops.add(path.resolve(dataRoot)); else localLoops.delete(path.resolve(dataRoot));
}
export function loopIsLocal(dataRoot: string): boolean { return localLoops.has(path.resolve(dataRoot)); }

/** 写成临时文件再改名,别的进程读到的要么是旧的、要么是新的完整内容 */
export function writePrivateJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function readJson(file: string): unknown {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

export function readControl(dataRoot: string): MonitorControl | null {
  const raw = readJson(controlFile(dataRoot)) as Partial<MonitorControl> | null;
  return raw && typeof raw.enabled === "boolean" ? { enabled: raw.enabled, changed_at: typeof raw.changed_at === "string" ? raw.changed_at : "" } : null;
}

export function writeControl(dataRoot: string, enabled: boolean): MonitorControl {
  const control = { enabled, changed_at: new Date().toISOString() };
  writePrivateJson(controlFile(dataRoot), control);
  return control;
}

export function readStatusFile(dataRoot: string): Record<string, unknown> | null {
  const raw = readJson(statusFile(dataRoot));
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
}

/** 用户当前的开关意图:有开关文件以它为准,否则沿用旧版只写在 monitor.json 里的 enabled */
export function monitoringWanted(dataRoot: string): boolean {
  const control = readControl(dataRoot);
  if (control) return control.enabled;
  return readStatusFile(dataRoot)?.enabled === true;
}

/** 监测循环正在某个活着的进程里跑(本进程也算) */
export function loopRunningAnywhere(dataRoot: string): boolean {
  if (loopIsLocal(dataRoot)) return true;
  try { return ownershipHeld(loopOwnerFile(dataRoot)); } catch { return false; }
}

const elsewhereCache = new Map<string, { at: number; value: boolean }>();
/**
 * 监测开着、且循环在**另一个**进程里跑。这时本进程(本机 API)的盯盘请求不自己判异动,
 * 直接用循环写下的结果;探测结果缓存 2 秒,盯盘页每 2.5 秒一轮不会每次都去碰锁文件。
 */
export function monitorLoopElsewhere(dataRoot: string, now = Date.now()): boolean {
  if (loopIsLocal(dataRoot)) return false;
  const key = path.resolve(dataRoot);
  const hit = elsewhereCache.get(key);
  if (hit && now - hit.at >= 0 && now - hit.at < 2_000) return hit.value;
  let value = false;
  try { value = monitoringWanted(dataRoot) && ownershipHeld(loopOwnerFile(dataRoot)); } catch { value = false; }
  elsewhereCache.set(key, { at: now, value });
  return value;
}

// ---------------------------------------------------------------- 盯盘读数常备(watch_warm.ts)

/** 常备取数所在进程持有的内核锁:和监测循环分开,监测关着也照常备着全市场读数 */
export const warmOwnerFile = (marketRoot: string) => path.join(marketRoot, "watch-warm.owner");
/** 常备取数写下的盯盘读数(全市场一份,所有页面共用) */
export const warmViewFile = (marketRoot: string, name: "board" | "themes") => path.join(marketRoot, "shortline", "watch-views", `${name}.json`);

const localWarm = new Set<string>();
export function markLocalWarm(marketRoot: string, on: boolean): void {
  if (on) localWarm.add(path.resolve(marketRoot)); else localWarm.delete(path.resolve(marketRoot));
}
export function warmIsLocal(marketRoot: string): boolean { return localWarm.has(path.resolve(marketRoot)); }

const warmCache = new Map<string, { at: number; value: boolean }>();
/**
 * 常备取数在**另一个**进程(后台进程)里跑:本进程(本机 API)的盯盘请求不自己取数、不自己算,
 * 直接回它写下的文件。探测结果缓存 2 秒。
 */
export function warmElsewhere(marketRoot: string, now = Date.now()): boolean {
  if (warmIsLocal(marketRoot)) return false;
  const key = path.resolve(marketRoot);
  const hit = warmCache.get(key);
  if (hit && now - hit.at >= 0 && now - hit.at < 2_000) return hit.value;
  let value = false;
  try { value = ownershipHeld(warmOwnerFile(marketRoot)); } catch { value = false; }
  warmCache.set(key, { at: now, value });
  return value;
}

/**
 * 全市场读数由别的进程推(监测循环或常备取数):本进程不推题材、不扫全市场、不写共用文件。
 * 双进程形态(scripts/start)里,本机 API 进程一律不推 —— 常备在后台进程里跑;后台进程刚好在重启的那几秒,
 * API 原来会顶上自己扫一轮,两边同时扫、内存翻倍,小内存的机器上会把后台进程挤死,越挤越重启(2026-12-10 网站版)。
 */
export function marketDrivenElsewhere(marketRoot: string, now = Date.now(), env: NodeJS.ProcessEnv = process.env): boolean {
  if (backgroundInSeparateProcess(env) && !warmIsLocal(marketRoot) && !loopIsLocal(marketRoot)) return true;
  return monitorLoopElsewhere(marketRoot, now) || warmElsewhere(marketRoot, now);
}

/** 测试用 */
export function resetMonitorState(): void { localLoops.clear(); elsewhereCache.clear(); localWarm.clear(); warmCache.clear(); }
