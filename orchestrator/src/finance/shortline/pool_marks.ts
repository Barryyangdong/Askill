/**
 * 涨停类名单换过的日子,记在 `<数据根>/shortline/day-pools/` 下的两个目录里,一天一个文件(YYYYMMDD),内容是时刻:
 * - fixed/:往日的名单重取以后读数变了,那天和用到它的后两个交易日(取数层 limit_pools.py 的 _note_fixed 记);
 * - redone/:复盘跟着重算好了(pool_recheck.ts 记)。在这之前从那天的名单算出来的都不再用:个股档案看 poolsRedoneAt,
 *   回测面板(backtest/tactics/panel.py)自己读这个目录。
 */
import fs from "node:fs";
import path from "node:path";

export const poolDir = (root: string, ...sub: string[]) => path.join(root, "shortline", "day-pools", ...sub);

/** 日子(YYYY-MM-DD)→ 时刻(毫秒,写坏了的是 NaN) */
export function poolMarks(root: string, kind: "fixed" | "redone"): Map<string, number> {
  const dir = poolDir(root, kind);
  let names: string[] = [];
  try { names = fs.readdirSync(dir); } catch { /* 没换过 */ }
  return new Map(names.filter((d) => /^\d{8}$/.test(d)).map((d) => {
    let at = Number.NaN;
    try { at = Date.parse(fs.readFileSync(path.join(dir, d), "utf8").trim()); } catch { /* 当写坏了 */ }
    return [`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`, at];
  }));
}

const seen = new Map<string, { mtime: number; days: Map<string, number>; latest: number }>();
/** 这一天的名单换过、复盘跟着重算好的时刻(毫秒),没换过 = 0;不给日子 = 所有日子里最近的一次 */
export function poolsRedoneAt(root: string, day?: string): number {
  const mtime = fs.statSync(poolDir(root, "redone"), { throwIfNoEntry: false })?.mtimeMs;
  if (mtime === undefined) return 0;
  let hit = seen.get(root);
  if (hit?.mtime !== mtime) {
    const days = poolMarks(root, "redone");
    seen.set(root, hit = { mtime, days, latest: Math.max(0, ...[...days.values()].filter(Number.isFinite)) });
  }
  return day === undefined ? hit!.latest : hit!.days.get(day) || 0;
}
