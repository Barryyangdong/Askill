#!/usr/bin/env node
/**
 * 重算复盘的某一天:取数、口径修好以后,把已经存下的那一天换成对的。手动跑,不会自己执行。
 *
 * 用法:node orchestrator/src/finance/review_redo.ts <YYYY-MM-DD> [--also-after] [--only <块名>]
 *   那一天要备的每一块(review_prepare.ts 的 dayTasks)都带刷新重取、重算;算齐了才换掉旧的,没齐的旧的留着。
 *   --also-after:之后每个已经定稿的交易日,把窗口里含这一天的多日块(TRACED_VIEWS)和情绪周期、题材轮动两屏也重算一遍。
 *   --only <块名>:只重算这一块(名字就是每行结果开头那个,不带「(N 天)」;如 review_board_metrics),别的块不碰。
 *     只有一块的口径改了时用它:整天重算会把那天别的块也按现在源站给的重取一遍,没必要。
 *
 * - 一天一个子进程(堆上限同往日补数),和别的大活排队(heavy_slot.ts);只在非交易时段跑,做到一半进了交易时段就停,没轮到的写明。
 * - 每块打印一行结果:重算了 / 没齐,旧的留着 / 失败。
 * 退出码:0 = 都重算了,2 = 有没齐或失败的,1 = 没开始(日期不对、时段不对、出错)。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { closeFetchPools, fetchEndpoint, serviceContext, snapshotFileOf, type FetchResult, type ServiceContext } from "../service.ts";
import { readSnapshot, settledSnapshot } from "../snapshot.ts";
import { inHeavySlot } from "./heavy_slot.ts";
import { daySettled, errorLine, LAST_SETTLE_HM, recomputing, whyIncomplete } from "./review_archive.ts";
import { archiveSlot, blockName, dayTasks, failedFetch, prepareWindowOpen, runDayInChild, runTask, slowCtx, type PrepareDeps, type Task } from "./review_prepare.ts";
import { TRACED_VIEWS } from "./review_today_warm.ts";
import { cachedCalendar } from "./shortline/calendar_cache.ts";
import { inTodayRound } from "./shortline/day_inputs.ts";
import { clockOf, fetchTodayCalendar } from "./shortline/intraday.ts";

export interface RedoLine { block: string; state: "redone" | "kept" | "failed" | "skipped"; why?: string }
/** 重算一天给多久:每块都真取一遍源站,比补数慢 */
const REDO_LIMIT_MS = 60 * 60_000;
/** 一屏里也带着前几天读数的 */
const MULTI_DAY_PAGES = new Set(["shortline_cycle", "shortline_rotation"]);

/** 之后那些天要跟着重算的块 */
export const tasksAfter = (): Task[] => dayTasks().filter((t) => (t.kind === "view" && TRACED_VIEWS.has(t.id)) || (t.kind === "page" && MULTI_DAY_PAGES.has(t.query)));

/** 块名去掉「(N 天)」:同一块的几个窗口算一块 */
export const blockId = (t: Task): string => blockName(t).replace(/\(\d+ 天\)$/, "");
/** --only 指定了就只留那一块 */
export const onlyTasks = (tasks: Task[], only?: string): Task[] => only ? tasks.filter((t) => blockId(t) === only) : tasks;

/** 没取全也会写快照的几个逐日端点(登记里的 cache_partial):重取没取全时,原来那份定稿快照要放回去 */
const PARTIAL_SNAPSHOTS: [string, string][] = [["cn_review_dragon", "day"], ["cn_review_broken_pool", "day"], ["em_daily_dragon_tiger", "trade_date"]];

interface Kept { root: string; key: string; file: string; settlesAt: string | null; body: string }
function keepSettled(ctx: ServiceContext, day: string): Kept[] {
  return PARTIAL_SNAPSHOTS.flatMap(([endpoint, arg]) => {
    try {
      const at = snapshotFileOf(ctx, { endpoint, args: { [arg]: day } });
      return settledSnapshot(readSnapshot(at.root, at.key, { remember: false }), day, at.settlesAt) ? [{ ...at, body: fs.readFileSync(at.file, "utf8") }] : [];
    } catch { return []; }
  });
}
function putBack(kept: Kept[], day: string): void {
  for (const k of kept) {
    if (settledSnapshot(readSnapshot(k.root, k.key, { remember: false }), day, k.settlesAt)) continue;
    const tmp = `${k.file}.${process.pid}.redo`;
    fs.writeFileSync(tmp, k.body);
    fs.renameSync(tmp, k.file);
  }
}

/** 重算一天的这些块。`refresh` = 源站的数也重取(只重算之后那些天的多日块时不用) */
export async function redoDay(ctx: ServiceContext, day: string, tasks: Task[], refresh: boolean, signal: AbortSignal,
  deps: Pick<PrepareDeps, "page" | "fetch" | "view" | "windowOpen"> = {}, say: (line: RedoLine) => void = () => undefined): Promise<RedoLine[]> {
  const slow = slowCtx(ctx), open = deps.windowOpen ?? (() => true);
  const kept = refresh ? keepSettled(ctx, day) : [];
  const lines: RedoLine[] = [];
  const add = (line: RedoLine) => { lines.push(line); say(line); };
  await inTodayRound(day, () => recomputing(async () => {
    for (const t of tasks) {
      const block = blockName(t);
      if (signal.aborted || !open()) { add({ block, state: "skipped", why: signal.aborted ? "被叫停" : "到交易时段了" }); continue; }
      try {
        const result = await runTask(slow, t, day, signal, deps, refresh || t.kind === "page");
        if (t.kind === "fetch") {
          const why = failedFetch(result as FetchResult) ?? ((result as FetchResult).envelope?.status === "partial" ? whyIncomplete({ blocks: [{ title: block, status: "partial", envelope: (result as FetchResult).envelope }] }) : null);
          add(why ? { block, state: "kept", why } : { block, state: "redone" });
        } else if ((result as { archive_final?: unknown } | null)?.archive_final === true || !archiveSlot(t, day)) add({ block, state: "redone" });
        else add({ block, state: "kept", why: whyIncomplete(result) });
      } catch (e) {
        add(signal.aborted ? { block, state: "skipped", why: "被叫停" } : { block, state: "failed", why: errorLine(e) });
      } finally { putBack(kept, day); }
    }
  }));
  return lines;
}

const SAID = { redone: "重算了", kept: "没齐,旧的留着", failed: "失败,旧的留着", skipped: "没轮到" } as const;
export const lineText = (l: RedoLine): string => `  ${l.block}:${SAID[l.state]}${l.why ? `(${l.why})` : ""}`;

/** 子进程里做一天(review_prepare_child.ts 调)。返回是不是每块都重算了 */
export async function redoInChild(ctx: ServiceContext, day: string, after: boolean, signal: AbortSignal, only?: string): Promise<boolean> {
  const lines = await redoDay(ctx, day, onlyTasks(after ? tasksAfter() : dayTasks(), only), !after, signal,
    { windowOpen: () => prepareWindowOpen(clockOf(new Date()).hm) }, (l) => console.log(lineText(l)));
  return lines.every((l) => l.state === "redone");
}

export interface RedoPlan { day: string; after: string[] }
/** 该重算哪些天;不能重算就给一句原因 */
export function redoPlan(day: string, alsoAfter: boolean, tradingDates: string[], now: Date): RedoPlan | { error: string } {
  const { day: today, hm } = clockOf(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day)) || new Date(Date.parse(day)).toISOString().slice(0, 10) !== day) return { error: "日期要写成 YYYY-MM-DD" };
  if (day > today) return { error: `${day} 还没到` };
  const dates = [...tradingDates].sort();
  if (!dates.length) return { error: "交易日历没取到,过一会儿再试" };
  if (day < dates[0]!) return { error: `只能重算 ${dates[0]} 以来的交易日(源站给不了更早的)` };
  if (!dates.includes(day)) return { error: `${day} 不是交易日` };
  if (!daySettled(day, now, LAST_SETTLE_HM)) return { error: `${day} 还没定稿,${LAST_SETTLE_HM} 以后再重算` };
  if (!prepareWindowOpen(hm)) return { error: `现在是 ${hm},交易时段不重算;收盘 15:45 以后再跑` };
  return { day, after: alsoAfter ? dates.filter((d) => d > day && daySettled(d, now, LAST_SETTLE_HM)) : [] };
}

const USAGE = "用法:node orchestrator/src/finance/review_redo.ts <YYYY-MM-DD> [--also-after] [--only <块名>]";
/** 命令行参数;写错了给一句怎么写(块名不认识时列出能写的) */
export function parseArgs(argv: string[]): { day: string; alsoAfter: boolean; only?: string } | { error: string } {
  let day = "", alsoAfter = false, only: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--also-after") alsoAfter = true;
    else if (a === "--only" || a.startsWith("--only=")) {
      only = a === "--only" ? argv[++i] : a.slice("--only=".length);
      if (!only || only.startsWith("--")) return { error: USAGE };
    } else if (a.startsWith("--") || day) return { error: USAGE };
    else day = a;
  }
  if (!day) return { error: USAGE };
  if (only !== undefined) {
    const known = [...new Set(dayTasks().map(blockId))];
    if (!known.includes(only)) return { error: `没有叫 ${only} 的块。能写的:${known.join("、")}` };
  }
  return { day, alsoAfter, ...(only !== undefined ? { only } : {}) };
}

async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  if ("error" in args) { console.error(args.error); return 1; }
  const { day, only } = args;
  const ctx = serviceContext();
  const controller = new AbortController();
  for (const s of ["SIGTERM", "SIGINT"] as const) process.once(s, () => controller.abort());
  const now = new Date(), { day: today, hm } = clockOf(now);
  await fetchTodayCalendar(ctx, today, fetchEndpoint, controller.signal);
  const plan = redoPlan(day, args.alsoAfter, cachedCalendar(ctx.dataRoot, today, hm)?.tradingDates ?? [], now);
  if ("error" in plan) { console.error(plan.error); return 1; }
  let all = true;
  for (const [d, mode] of [[plan.day, "redo"], ...plan.after.map((x) => [x, "redo_after"])] as [string, "redo" | "redo_after"][]) {
    if (controller.signal.aborted) return 2;
    if (only && !onlyTasks(mode === "redo" ? dayTasks() : tasksAfter(), only).length) { console.log(`${d}:${only} 不带前几天的读数,不用跟着重算`); continue; }
    console.log(only ? `${d} 只重算 ${only}:` : mode === "redo" ? `${d} 每一块重取重算:` : `${d} 的多日块重算:`);
    const done = await inHeavySlot(() => runDayInChild(ctx, d, controller.signal, { mode, print: true, limitMs: REDO_LIMIT_MS, ...(only ? { only } : {}) }), ctx);
    all &&= done;
  }
  console.log(all ? "都重算了" : "有几块没重算成,见上面");
  return all ? 0 : 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await import("./register.ts");
  main(process.argv.slice(2)).catch((e) => { console.error(errorLine(e)); return 1; })
    .then(async (code) => {
      await closeFetchPools().catch(() => undefined);
      process.exit(code);
    });
}
