/**
 * 后台「大活」排队:复盘补数(review_prepare)、复盘今天常备(review_today_warm)、个股盘后预算(stock_prepare)、短线历史回补(history_backfill)和战法数据的夜间两趟(21:00 夜间补齐、02:00 夜间重算,tactics.ts)
 * 都是一口气做很多取数和整理,各自起子进程(Node 子进程 + 常驻 Python,或战法的 Python)。几样同时跑电脑吃不消,
 * 所以一次只放一个出去,做完一个再下一个。
 *
 * 两层:
 * - 同一个进程里按先来后到排成一队(下面的 `tail`);
 * - 几个进程之间(`scripts/start` 的双进程形态:API 进程和后台进程)再占数据根上的同一个名额(`HEAVY_SLOT_HOLD`),
 *   占不上就隔几秒再看,轮到了才开始。占位出错时不卡死:照常开始(这时退回只在本进程里排队)。
 *
 * 数据根按调用方给的 `ctx` 定位;没给(测试)时只在本进程里排队。
 */
import { coordination, type Release } from "../coordination.ts";
import type { ServiceContext } from "../service.ts";

export const HEAVY_SLOT_HOLD = "finance/heavy-slot";
/** 名额被别的进程占着时隔多久再看(测试里调小) */
export const heavySlotPoll = { ms: 5_000 };

let tail: Promise<unknown> = Promise.resolve();

async function takeShared(scope: string): Promise<Release | null> {
  for (;;) {
    let got: Release | null;
    try { got = await coordination(scope).tryHold(HEAVY_SLOT_HOLD); }
    catch { return null; }   // 占位出错:不因为排不了队就一直不做
    if (got) return got;
    await new Promise<void>((resolve) => setTimeout(resolve, heavySlotPoll.ms));
  }
}

/** 轮到这一个时才跑 `fn`;跑完(成败都算)放出名额。`ctx` 只用来定位数据根 */
export function inHeavySlot<T>(fn: () => Promise<T>, ctx?: Pick<ServiceContext, "dataRoot">): Promise<T> {
  const turn = async (): Promise<T> => {
    const scope = ctx ? ctx.dataRoot : null;
    const release = scope ? await takeShared(scope) : null;
    try { return await fn(); }
    finally { await release?.().catch(() => { /* 占位到期自己会放 */ }); }
  };
  const run = tail.then(turn, turn);
  tail = run.catch(() => undefined);
  return run;
}
