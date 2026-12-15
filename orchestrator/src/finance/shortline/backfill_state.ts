/**
 * 情绪历史补数(history_backfill.ts)的状态:补到哪、哪些日子确认补不回来。
 * 单独一个文件,是因为情绪历史(history.ts)判断「齐没齐」要读它,而补数任务又要用 history.ts 列交易日 —— 放一起会互相引用。
 *
 * 状态写在数据区 `shortline/history-backfill.json`,只有全市场的日期和原因,没有个人数据。
 */
import path from "node:path";

import { atomicWrite, readJsonIfExists } from "../../fsutil.ts";

export interface HistoryBackfillState {
  /** 补数任务这一轮要覆盖的最早一天(含);没有 = 补数任务没跑过(本机单进程形态),缺口照旧当作补不回来 */
  from?: string;
  /** 每天试过几次(不按天清零:一天的包连着 3 次都下不来就不再试) */
  attempts: Record<string, number>;
  /** 确认补不回来的日子 → 原因 */
  unavailable: Record<string, string>;
  /** 第一轮补完后清过一次复盘数据仓里的情绪历史、涨停样本(之前定稿的那些带着缺口,补上了也看不到) */
  archive_refreshed?: number;
  last_run_at?: string;
  last_note?: string;
}

export const historyBackfillStatePath = (root: string) => path.join(root, "shortline", "history-backfill.json");

const rec = (x: unknown): Record<string, unknown> => (x && typeof x === "object" && !Array.isArray(x) ? x as Record<string, unknown> : {});

export function loadHistoryBackfillState(root: string): HistoryBackfillState {
  const raw = rec(readJsonIfExists<unknown>(historyBackfillStatePath(root)));
  const nums = Object.fromEntries(Object.entries(rec(raw.attempts)).filter(([, v]) => typeof v === "number")) as Record<string, number>;
  const why = Object.fromEntries(Object.entries(rec(raw.unavailable)).filter(([, v]) => typeof v === "string")) as Record<string, string>;
  return {
    ...(typeof raw.from === "string" ? { from: raw.from } : {}),
    attempts: nums, unavailable: why,
    ...(typeof raw.archive_refreshed === "number" ? { archive_refreshed: raw.archive_refreshed } : {}),
    ...(typeof raw.last_run_at === "string" ? { last_run_at: raw.last_run_at } : {}),
    ...(typeof raw.last_note === "string" ? { last_note: raw.last_note } : {}),
  };
}

export function saveHistoryBackfillState(root: string, s: HistoryBackfillState): void {
  try { atomicWrite(historyBackfillStatePath(root), JSON.stringify(s, null, 1)); } catch { /* 下次再记 */ }
}

/**
 * 这一天还等着补吗:在补数任务覆盖的范围里、还没确认补不回来。
 * 还等着补的日子不算「齐了」—— 否则复盘数据仓会把带缺口的结果永久存下,补上以后页面也看不到。
 */
export function backfillPending(s: HistoryBackfillState, day: string): boolean {
  return s.from !== undefined && day >= s.from && s.unavailable[day] === undefined;
}

/** 补数确认过这一天补不回来（东财不给、通达信也推算不出来） */
export function backfillGaveUp(s: HistoryBackfillState, day: string): boolean {
  return s.unavailable[day] !== undefined;
}
