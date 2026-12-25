import type { StrategyRef, TacticsView, TacticAst, TacticVersion, RunSummary } from "@/lib/tactics";
import { refKey } from "./modeModel";
import { comparisonRows, type presetResult } from "./TacticHistory";
import "./tradingDesk.css";

type DeckFilter = "all" | "selected" | "mine" | "preset";
export type DeckSearch = { filter: DeckFilter; text: string };
export const defaultSearch: DeckSearch = { filter: "all", text: "" };

type Card = {
  ref: StrategyRef; ast: TacticAst; kind: string; valid: boolean;
  /** 不能用的原因，跟在名字后面：已停用 / 不可用 / 规则要改；能用时是空的 */
  status: string;
  /** 规则过不了现在的校验（条件的可选项变了等）时要改什么 */
  problem: string;
  fixed?: ReturnType<typeof presetResult>; last: RunSummary | null;
  rules: string[];
};

/** 这个版本要改了才能用：改什么写成一句；能用就是空的 */
export const versionProblem = (v: Pick<TacticVersion, "problems"> | null | undefined): string => v?.problems?.join("；") ?? "";

export function cardsFor(view: TacticsView, refs: StrategyRef[]): Card[] {
  const chosen = new Map(refs.map((ref,i)=>[refKey(ref),i]));
  const items: Card[] = [];
  for (const t of view.tactics) {
    for (const v of t.versions) {
      const ref = {kind:"tactic", id:t.id, version:v.version} as const;
      if (v.version !== t.version && !chosen.has(refKey(ref))) continue;
      const problem = versionProblem(v);
      items.push({ ref, ast:{ ...v.tactic, name:v.name || v.tactic.name }, valid:t.enabled && !problem, problem,
        status:problem ? "规则要改" : t.enabled ? "" : "已停用", kind:(v.version === t.version ? "我的" : "旧版")+" v"+v.version,
        rules:v.strict_rules_text ?? v.rules_text, last:t.last_run?.owner.version === v.version ? t.last_run : null });
    }
  }
  for (const {preset:p,result} of comparisonRows(view.presets,refs)) {
    items.push({ ref:{kind:"preset",id:p.id}, ast:p.tactic, kind:p.archived ? "旧版预设" : p.experimental ? "预设" : "预设 · 原始规则",
      valid:p.valid, problem:"", status:p.valid ? "" : "不可用", fixed:result, rules:p.strict_rules_text ?? p.rules_text, last:p.last_run });
  }
  return items;
}
