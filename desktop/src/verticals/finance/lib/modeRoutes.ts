/** 模式、战法详情和新建战法共用 /modes。旧书签只迁移地址，不执行保存或回测。 */
export const PATTERN_PRESETS: Record<string, string> = {
  leader: "space_leader",
  first_board: "first_board",
  weak_to_strong: "weak_to_strong",
};

/** 仅清除旧版观察参数。战法和模拟账户都可能引用具体版本。 */
export function legacyModesUrl(search: string, hash = "", library = false): string | null {
  const q = new URLSearchParams(search);
  const pattern = q.get("pattern");
  const from = q.get("fromMode");
  const preset = pattern && Object.hasOwn(PATTERN_PRESETS, pattern) ? PATTERN_PRESETS[pattern] : undefined;
  if (preset && !q.has("tactic")) q.set("preset", preset);
  if (from && !q.has("m")) q.set("m", from);
  if (!q.has("simulate") && !q.has("tactic") && !q.has("rule")) q.delete("version");
  if ((library || q.get("view") === "tactics") &&
      !["tactic", "preset", "rule", "lib", "new", "simulate"].some(k => q.has(k))) q.set("lib", "preset");
  for (const k of ["view", "run", "mode", "pattern", "fromMode"]) q.delete(k);
  const next = q.toString();
  if (!library && next === new URLSearchParams(search).toString()) return null;
  return "/modes" + (next ? "?" + next : "") + hash;
}

/** 旧「条件筛选」/candidates：在交易模式新建一条战法（条件筛选能做的，战法的选股层都能做） */
export function candidatesUrl(search: string, hash = ""): string {
  const q = new URLSearchParams(search);
  const keep = new URLSearchParams();
  // 只带日期这类全站参数；rule / universe / 读数区间是条件筛选自己的，战法编辑器不认
  for (const k of ["date"]) { const v = q.get(k); if (v) keep.set(k, v); }
  // 带 rule 的是「修订某条规则」：那条规则已迁成我的战法，按迁移记录打开详情；不带的是新写条件，打开新建
  const rule = q.get("rule");
  if (rule) keep.set("rule", rule); else keep.set("new", "1");
  return `/modes?${keep.toString()}${hash}`;
}
