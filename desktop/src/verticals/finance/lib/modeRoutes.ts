/**
 * 「模式」一级的旧地址怎么落（2026-12-04 模式升为一级之后）。纯函数，单测可跑。
 *
 * 以前 /modes 一页里切「战法 / 模式 / 观察」三段，还挂着经典战法（?pattern=）和条件筛选（/candidates）。
 * 现在：/modes = 我的模式，/modes/tactics = 战法库；观察、经典战法、条件筛选都删了。
 * 收藏的书签、旧提醒和观察条件里的链接照样能打开，落到接替它的地方：
 * - view=tactics、带 tactic / preset / lib：战法库，参数照带
 * - pattern=leader / first_board / weak_to_strong：战法库里对应的预设（空间龙头、首板、弱转强）
 * - view=watch / rules / patterns、带 run / mode（观察快照、规则组合）：我的模式
 * - /candidates：战法库，打开新建编辑器；带 ?rule= 的落到那条规则迁成的战法
 */

/** 经典战法 → 战法库里接替它的预设 id（backtest/tactics/presets.json） */
export const PATTERN_PRESETS: Record<string, string> = {
  leader: "space_leader",
  first_board: "first_board",
  weak_to_strong: "weak_to_strong",
};

const DROP = ["view", "run", "mode", "version", "pattern", "rule"] as const;

/** /modes 带着旧参数时该去哪；不用跳就返回 null */
export function legacyModesUrl(search: string, hash = ""): string | null {
  const q = new URLSearchParams(search);
  const view = q.get("view");
  const pattern = q.get("pattern");
  const preset = pattern ? PATTERN_PRESETS[pattern] : undefined;
  const toTactics = view === "tactics" || q.has("tactic") || q.has("preset") || q.has("lib") || !!preset;
  // 战法报告带入的 version 锁定本次回测版本，只有旧观察链接的 version 应当清除。
  const drop = q.has("simulate") && !toTactics ? DROP.filter(k => k !== "version") : DROP;
  if (!toTactics && !drop.some((k) => q.has(k))) return null;
  for (const k of drop) q.delete(k);
  if (preset && !q.has("tactic")) { q.set("preset", preset); q.set("lib", "preset"); }
  const s = q.toString();
  return `${toTactics ? "/modes/tactics" : "/modes"}${s ? `?${s}` : ""}${hash}`;
}

/** 旧「条件筛选」/candidates：去战法库新建一条战法（条件筛选能做的，战法的选股层都能做） */
export function candidatesUrl(search: string, hash = ""): string {
  const q = new URLSearchParams(search);
  const keep = new URLSearchParams();
  // 只带日期这类全站参数；rule / universe / 读数区间是条件筛选自己的，战法编辑器不认
  for (const k of ["date"]) { const v = q.get(k); if (v) keep.set(k, v); }
  // 带 rule 的是「修订某条规则」：那条规则已迁成我的战法，战法库按迁移记录选中它；不带的是新写条件，打开新建
  const rule = q.get("rule");
  if (rule) keep.set("rule", rule); else keep.set("new", "1");
  return `/modes/tactics?${keep.toString()}${hash}`;
}
