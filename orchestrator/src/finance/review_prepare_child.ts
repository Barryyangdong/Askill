/**
 * 备一天复盘数据的子进程(由 review_prepare.ts 的往日补数、review_today_warm.ts 的今天常备拉起):整理结果要把多天的原始数据一起读进内存,
 * 放在常驻的后台进程里做,内存只涨不落(小内存的机器上会被系统杀掉,连带停掉盯盘常备)。
 * 一天一个子进程、堆上限由父进程用 --max-old-space-size 定:做完退出,内存全还;超了只死它自己。
 *
 * 用法:node review_prepare_child.ts '<ServiceContext JSON>' <YYYY-MM-DD> [prepare|today|redo|redo_pools|redo_after] [块名]
 *   prepare(默认)= 备往日一天;today = 今天的常备算一轮(没定稿的写常备区,到点定稿的进仓);
 *   redo / redo_pools / redo_after = 重算(review_redo.ts:手动跑的,和涨停名单换过以后后台跟着算的),每块的结果打印到标准输出;带块名就只重算那一块。
 * 退出码:0 = 这一天备齐了(今天:各块都定稿进仓了),2 = 没备齐(做到哪算哪,已存的留着),1 = 出错。
 */
import "./register.ts";
import "./register_tasks.ts";
import { closeFetchPools, type ServiceContext } from "../service.ts";
import { prepareDay, prepareWindowOpen } from "./review_prepare.ts";
import { redoInChild, type RedoMode } from "./review_redo.ts";
import { warmTodayRound } from "./review_today_warm.ts";
import { clockOf } from "./shortline/intraday.ts";

async function main(): Promise<number> {
  const raw = JSON.parse(process.argv[2] ?? "") as Partial<ServiceContext>;
  const day = process.argv[3] ?? "";
  const mode = process.argv[4] ?? "prepare";
  if (!["prepare", "today", "redo", "redo_pools", "redo_after"].includes(mode)) return 1;
  if (typeof raw.repoRoot !== "string" || typeof raw.dataRoot !== "string" || typeof raw.python !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return 1;
  const ctx: ServiceContext = {
    repoRoot: raw.repoRoot, dataRoot: raw.dataRoot, python: raw.python, node: process.execPath,
  };
  const controller = new AbortController();
  for (const s of ["SIGTERM", "SIGINT"] as const) process.once(s, () => controller.abort());
  try {
    const done = mode === "today"
      ? await warmTodayRound(ctx, day, controller.signal)
      : mode !== "prepare" ? await redoInChild(ctx, day, mode as RedoMode, controller.signal, process.argv[5] || undefined)
      : await prepareDay(ctx, day, controller.signal, { windowOpen: () => prepareWindowOpen(clockOf(new Date()).hm) });
    return done ? 0 : 2;
  } finally {
    await closeFetchPools().catch(() => undefined);
  }
}

main().then((code) => process.exit(code), (e) => { console.error(`[review-prepare] ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });
