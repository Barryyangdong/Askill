// 看盘和看票（没带提问的）只用公开行情写成：存在数据目录下的 mentor-public，一位人物对同一份盘面、同一只票只写一次，再打开直接用。
// 目录：mentor-public/journal/<人物>/<日期>.json、mentor-public/stock/<代码>/<人物>.json、mentor-public/featured.json
import fs from "node:fs";
import path from "node:path";
import { readJsonIfExists,writeJson } from "../fsutil.ts";
import { localClock } from "../notify.ts";
import { likelyTradingDay } from "./cn_trading_days.ts";
import { safePath, type ServiceContext } from "../service.ts";

const ID = /^[a-z0-9-]+$/, DAY = /^\d{4}-\d{2}-\d{2}$/, CODE = /^\d{6}$/;
const rows = <T>(file: string): T[] => { try { const v = readJsonIfExists<unknown>(file); return Array.isArray(v) ? v as T[] : []; } catch { return []; } };
const names = (dir: string) => fs.existsSync(dir) ? fs.readdirSync(dir).filter(n => n.endsWith(".json")).map(n => n.slice(0, -5)) : [];
function append<T>(file: string, row: T, keep: number): number {
  const all = [...rows<T>(file), row].slice(-keep);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJson(file, all);
  return all.length;
}

const journalFile = (ctx: ServiceContext, id: string, date: string) => safePath(ctx, "mentor-public", "journal", id, date + ".json");
export const sharedJournals = <T>(ctx: ServiceContext, id: string, date: string): T[] => ID.test(id) && DAY.test(date) ? rows<T>(journalFile(ctx, id, date)) : [];
export const sharedJournalDates = (ctx: ServiceContext, id: string): string[] => ID.test(id) ? names(safePath(ctx, "mentor-public", "journal", id)).filter(n => DAY.test(n)).sort().reverse() : [];
export const addSharedJournal = <T>(ctx: ServiceContext, id: string, date: string, row: T) => append(journalFile(ctx, id, date), row, 20);

const stockFile = (ctx: ServiceContext, symbol: string, id: string) => safePath(ctx, "mentor-public", "stock", symbol, id + ".json");
export const sharedTakes = <T>(ctx: ServiceContext, symbol: string, id: string): T[] => CODE.test(symbol) && ID.test(id) ? rows<T>(stockFile(ctx, symbol, id)) : [];
export const sharedTakers = (ctx: ServiceContext, symbol: string): string[] => CODE.test(symbol) ? names(safePath(ctx, "mentor-public", "stock", symbol)).filter(n => ID.test(n)) : [];
export const addSharedTake = <T>(ctx: ServiceContext, symbol: string, id: string, row: T) => append(stockFile(ctx, symbol, id), row, 8);
/** 这位人物最近看过哪些票：sinceMs 之后写过的，新的在前，每只给最近一份 */
export function sharedTakesBy<T>(ctx: ServiceContext, id: string, sinceMs: number, limit: number): T[] {
  if (!ID.test(id)) return [];
  const dir = safePath(ctx, "mentor-public", "stock");
  if (!fs.existsSync(dir)) return [];
  const recent = fs.readdirSync(dir).filter(n => CODE.test(n)).flatMap(symbol => {
    try { const at = fs.statSync(stockFile(ctx, symbol, id)).mtimeMs; return at >= sinceMs ? [{ symbol, at }] : []; } catch { return []; }
  }).sort((a, b) => b.at - a.at).slice(0, limit);
  return recent.flatMap(r => { const last = rows<T>(stockFile(ctx, r.symbol, id)).at(-1); return last ? [last] : []; });
}

/**
 * 写于 at 的一份还能不能直接给：收盘后写的，到下一个交易日 09:25 前都算新；盘中写的 15 分钟内算新。
 * 节假日盘面没变，不用重写。原来只跳过周末，工作日休市的那天从 09:25 起每隔 15 分钟就会把同一份盘面再写一遍。
 */
export function stillFresh(entry: { date: string; slot: string; generatedAt: string }, now: Date): boolean {
  const age = now.getTime() - Date.parse(entry.generatedAt);
  if (!(age >= 0)) return false;
  if (age < 15 * 60_000) return true;
  if (!entry.slot.startsWith("收盘")) return false;
  const clock = localClock(now, "Asia/Shanghai");
  for (let t = Date.parse(entry.date + "T00:00:00Z") + 86_400_000; ; t += 86_400_000) {
    const day = new Date(t).toISOString().slice(0, 10);
    if (day > clock.day) return true;
    if (!likelyTradingDay(day)) continue;
    if (day < clock.day || clock.hm >= "09:25") return false;
  }
}
