/**
 * 往日的涨停类名单重取一遍,名单变了的那几天复盘跟着重算。一次性的活,接在后台补数(review_prepare.ts)后面,做完就不再扫。
 *
 * 为什么:东财有的服务器把往日的名单存坏了(行数不变,有的票出现两遍、有的行是两只票拼起来的),2026-12-25 以前没挑出来,
 * 存下的定稿里可能混着拼错的行(见取数层 eastmoney.py 的 _SETTLED_READS)。
 *
 * 1. 按老办法存的名单(东财的第 1、2 版)从新到旧各取一次:取数层重取、换成现在的写法;东财已经不给的日子留着原来那份。
 * 2. 读数真变了的日子(pool_marks.ts 的 fixed),那天读名单的各块重取重算,做完记进 redone。
 * 3. 再往后的日子,只重算带着前几天读数的多日块。
 *
 * 一次只做一天,从早到晚(后面的日子要用前面的);进了交易时段就停,没做完的下次重做。
 */
import fs from "node:fs";
import { atomicWrite, readJsonIfExists } from "../fsutil.ts";
import { fetchEndpoint, type ServiceContext } from "../service.ts";
import { daySettled, LAST_SETTLE_HM } from "./review_archive.ts";
import { clockOf } from "./shortline/intraday.ts";
import { poolDir, poolMarks } from "./shortline/pool_marks.ts";

const ENDPOINTS: Readonly<Record<string, string>> = { getTopicZTPool: "em_zt_pool", getTopicZBPool: "em_zb_pool", getTopicDTPool: "em_dt_pool", getYesterdayZTPool: "em_yzt_pool" };
/** 一天最多扫几遍(东财连不上时,剩下的明天再取) */
export const RECHECK_TRIES = 3;
/** 一天的重算最多做几遍(原来齐的、这次没算齐的才再做) */
export const REDO_TRIES = 2;

const names = (dir: string): string[] => { try { return fs.readdirSync(dir); } catch { return []; } };

/** 按老办法存的东财名单,新的在前 */
export function oldPools(root: string): { endpoint: string; date: string }[] {
  return names(poolDir(root)).filter((y) => /^\d{4}$/.test(y)).flatMap((y) => names(poolDir(root, y)).flatMap((name) => {
    const m = /^(\d{8})-(\w+)\.json$/.exec(name), endpoint = m && ENDPOINTS[m[2]!];
    if (!endpoint) return [];
    const doc = readJsonIfExists<{ version?: unknown; source?: unknown }>(poolDir(root, y, name));
    // 第 1 版只有东财的,没写来源
    return doc?.version === 1 || (doc?.version === 2 && doc.source === "em_push2ex") ? [{ endpoint, date: m[1]! }] : [];
  })).sort((a, b) => b.date.localeCompare(a.date));
}

/** 名单换过、复盘还没跟着重算的日子,旧的在前 */
export function daysToRedo(root: string): string[] {
  const redone = poolMarks(root, "redone");
  return [...poolMarks(root, "fixed")].filter(([day, at]) => !((redone.get(day) ?? 0) >= at)).map(([day]) => day).sort();
}

interface State {
  /** 老名单都取过了 */ checked?: boolean; /** 今天扫了几遍 */ on?: string; tries?: number;
  /** 正在重算的那天做了几遍 */ day?: string; n?: number;
  /** 还要重算多日块的日子 */ after?: string[];
}

export interface RecheckDeps {
  tradingDates: string[];
  now: Date;
  windowOpen: () => boolean;
  /** 重算一天(redo_pools = 读名单的各块重取重算,redo_after = 只重算多日块),返回是不是都算齐了 */
  redo: (day: string, mode: "redo_pools" | "redo_after") => Promise<boolean>;
  fetch?: typeof fetchEndpoint;
}

/** 做一步。返回 true = 重算完一天,后面可能还有,很快接着来 */
export async function recheckPools(ctx: ServiceContext, signal: AbortSignal, deps: RecheckDeps): Promise<boolean> {
  const root = ctx.dataRoot, file = poolDir(root, "recheck.json"), { day: today } = clockOf(deps.now);
  const state = readJsonIfExists<State>(file) ?? {};
  const save = (change: State) => atomicWrite(file, JSON.stringify(Object.assign(state, change)));
  const stopped = () => signal.aborted || !deps.windowOpen();

  if (!state.checked) {
    const tries = state.on === today ? state.tries ?? 0 : 0;
    let left = oldPools(root);
    if (left.length && tries < RECHECK_TRIES) {
      save({ on: today, tries: tries + 1 });
      for (const { endpoint, date } of left) {
        if (stopped()) return false;
        try { await (deps.fetch ?? fetchEndpoint)(ctx, { endpoint, args: { date }, consistency: { mode: "fresh" }, signal }); } catch { /* 这张没取到,下一遍再取 */ }
      }
      left = oldPools(root);
      // 还有没取到的:先不重算,免得同一天算两遍
      if (left.length && tries + 1 < RECHECK_TRIES) return false;
    }
    if (!left.length) save({ checked: true });
  }

  const dates = [...deps.tradingDates].sort();
  const settled = (d: string) => daySettled(d, deps.now, LAST_SETTLE_HM);
  const redo = daysToRedo(root).filter((d) => dates.includes(d));
  if (redo.length) save({ after: [...new Set([...state.after ?? [], ...dates.filter((d) => d > redo[0]! && settled(d) && !redo.includes(d))])].sort() });
  const day = redo.find(settled);
  if (day) {
    const n = state.day === day ? (state.n ?? 0) + 1 : 1;
    const whole = await deps.redo(day, "redo_pools");
    if (stopped()) return false;
    save({ day, n });
    if (whole || n >= REDO_TRIES) atomicWrite(poolDir(root, "redone", day.replaceAll("-", "")), new Date().toISOString());
    return true;
  }
  const [next, ...rest] = state.after ?? [];
  if (!next) return false;
  await deps.redo(next, "redo_after");
  if (stopped()) return false;
  save({ after: rest });
  return true;
}
