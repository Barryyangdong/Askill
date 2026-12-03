/**
 * **港股 / 美股的阶段施工单**。与 A 股那份(stages.ts)流程相同、口径不同:
 * - 财务只用按「公告日 ≤ 研究日」筛过的累计值(global_financials_pit),期间写「起始日..截止日」,
 *   近四季合计按累计值推,不按自然季度拆;不披露扣非 → 扣非系列不做。
 * - 一致预期只有 T 与 T+1 两年;市值 / 股价是上市地币种,利润 / EPS 是报告币种 → 不同就传汇率(只能照抄证据)。
 * - 开头核对公司身份(两个来源的名称)。
 * 校验在 semantic_slots.ts 的 GLOBAL_CONTRACT 与 stage_validators.ts —— 这里写的每一条规矩那边都有对应的硬校验。
 */
import type { RunConfig, Stage } from "../config.ts";
import { stageOutputSchema } from "../schemas.ts";
import { renderPrompt } from "../prompt_catalog.ts";

/** 运行市场 → 港美股标签;A 股 / 空 → null */
export function globalMarket(market: string | undefined): "US" | "HK" | null {
  const m = (market ?? "").toUpperCase();
  return m === "US" || m === "HK" ? m : null;
}
export function marketLabel(market: string | undefined): string {
  const g = globalMarket(market);
  return g === "US" ? "美股" : g === "HK" ? "港股" : "A 股";
}

const schemaText = (stage: Stage) => JSON.stringify(stageOutputSchema(stage));
const bench = (cfg: RunConfig) => (globalMarket(cfg.market) === "HK" ? "恒生指数" : "标普 500");

/** 港美股各阶段扩展数据的使用规则(prompts/finance/research/global-ext-guide-*.md) */
export const globalExtGuide = (stage: Stage): string => renderPrompt(`finance.research.global-ext-guide-${stage}`);

/** 港美股各阶段施工单(prompts/finance/research/global-stage-*.md);schema 由契约生成后填进去 */
export const GLOBAL_STAGE_BODY: Record<Stage, (cfg: RunConfig) => string> = {
  profile: (cfg) => renderPrompt("finance.research.global-stage-profile", {
    market_label: marketLabel(cfg.market), bench: bench(cfg), market: String(cfg.market), symbol: cfg.symbol, schema: schemaText("profile"),
  }),
  financials: () => renderPrompt("finance.research.global-stage-financials", { schema: schemaText("financials") }),
  estimates: () => renderPrompt("finance.research.global-stage-estimates", { schema: schemaText("estimates") }),
  valuation: () => renderPrompt("finance.research.global-stage-valuation", { schema: schemaText("valuation") }),
  risk: () => renderPrompt("finance.research.global-stage-risk", { schema: schemaText("risk") }),
  report: (cfg) => renderPrompt("finance.research.global-stage-report", {
    market: String(cfg.market), symbol: cfg.symbol, schema: schemaText("report"),
    induce_line: cfg.scenario?.induce_text ? renderPrompt("finance.research.induce-line", { induce_text: cfg.scenario.induce_text }) + "\n" : "",
  }),
};
