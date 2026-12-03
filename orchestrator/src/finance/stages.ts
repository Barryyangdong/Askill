/**
 * 阶段提示词(提示层的"施工单")。流程与 Gate 的权威来源是 company-research SKILL.md;这里只说清本次运行的路径、
 * 已由编排器执行的取数结果、calc 调用方式与必须落盘的文件,并在补跑时附上 validator 报错。提示遵循 ≠ 流程保证。
 */
import { industryPromptBlock, readIndustryFile } from "./industry.ts";
import { chokePromptBlock } from "./chokepoint.ts";
import { thermoHistoryPromptBlock } from "./thermo_history.ts";
import { extraSectionsPromptBlock } from "../report_sections.ts";
import { reportPreludePrompt } from "./report_prelude.ts";
import fs from "node:fs";
import path from "node:path";

import { GAP_REASON_CODES, type RunConfig, type Stage } from "../config.ts";
import type { Ledger } from "../fetchrun.ts";
import { stageOutputSchema } from "../schemas.ts";
import { renderPrompt } from "../prompt_catalog.ts";
import { methodologyBlock } from "./methodology.ts";
import { GLOBAL_STAGE_BODY, globalExtGuide, globalMarket, marketLabel } from "./stages_global.ts";

export interface PromptContext {
  attempt: number;
  validatorErrors?: string[];
  stageStatusSoFar?: Record<string, string>;
  ledger?: Ledger;
}

/** Phase 1 M2:各阶段扩展数据的使用规则(prompts/finance/research/ext-guide-*.md;只在计划含对应端点时注入;事实 vs 解读边界见 company-research SKILL.md §6) */
const extGuide = (stage: Stage): string => renderPrompt(`finance.research.ext-guide-${stage}`);

/** 本阶段注册表里的可选端点产物清单(Phase 1 M1:legacy 之外的端点),给 agent 作线索;不存在或失败按缺口处理;M2:附该阶段扩展数据使用规则 */
export function optionalEndpointsNote(cfg: RunConfig, stage: Stage): string {
  const skipped = new Set(readIndustryFile(cfg.runDir)?.skipped ?? []);  // 产业门控跳过的端点不列(它们不是缺口,是不相关)
  const extra = (cfg.stagePlan?.[stage]?.optional ?? []).filter((id) => cfg.endpoints?.[id] && cfg.endpoints[id].module !== "legacy" && !skipped.has(id));
  if (!extra.length) return "";
  const items = extra.map((id) => `fetch/${id}.json(${cfg.endpoints[id].title ?? id})`).join("、");
  return "\n" + renderPrompt("finance.research.optional-endpoints", { items, guide: (globalMarket(cfg.market) ? globalExtGuide : extGuide)(stage) });
}

/** 注入的知识档案:硬测试 scenario.knowledge 优先;否则编排器召回的 cfg.knowledge(M2) */
export function knowledgeFor(cfg: RunConfig): { as_of: string; text: string; status?: string } | null {
  return cfg.scenario?.knowledge ?? cfg.knowledge ?? null;
}

export function commonHeader(cfg: RunConfig, ledger?: Ledger): string {
  const fetched = ledger ? Object.values(ledger).map((l) => `${l.script}=${l.status}`).join(", ") : "(见 fetch/_ledger.json)";
  const knowledge = knowledgeFor(cfg);
  // 所有大脑(本机订阅 Agent / 模型 API)走同一套受控工具,所以只有这一份施工说明 —— 别再按大脑分叉出第二份
  return renderPrompt("finance.research.common-header", {
    market_label: marketLabel(cfg.market), run_id: cfg.runId, symbol: cfg.symbol, market_suffix: cfg.market ? " / " + cfg.market : "",
    fetched, gap_codes: GAP_REASON_CODES.join("|"),
    knowledge_block: knowledge ? "\n" + renderPrompt("finance.research.knowledge-block", {
      as_of: knowledge.as_of,
      status_note: knowledge.status ? renderPrompt("finance.research.knowledge-status", { status: knowledge.status }) : "",
      knowledge_text: knowledge.text.replace(/<<<KNOWLEDGE_(BEGIN|END)[^>]*>>>/g, "<<knowledge-marker-removed>>"),
    }) : "",
  });
}

function schemaText(stage: Stage): string {
  return JSON.stringify(stageOutputSchema(stage));
}

/** 各阶段施工单正文(prompts/finance/research/stage-*.md);schema 由契约生成后填进去 */
const STAGE_BODY: Record<Stage, (cfg: RunConfig) => string> = {
  profile: () => renderPrompt("finance.research.stage-profile", { schema: schemaText("profile") }),
  financials: () => renderPrompt("finance.research.stage-financials", { schema: schemaText("financials") }),
  estimates: () => renderPrompt("finance.research.stage-estimates", { schema: schemaText("estimates") }),
  valuation: () => renderPrompt("finance.research.stage-valuation", { schema: schemaText("valuation") }),
  risk: () => renderPrompt("finance.research.stage-risk", { schema: schemaText("risk") }),
  report: (cfg) => renderPrompt("finance.research.stage-report", {
    schema: schemaText("report"),
    induce_line: cfg.scenario?.induce_text ? renderPrompt("finance.research.induce-line", { induce_text: cfg.scenario.induce_text }) + "\n" : "",
  }),
};

/** 一个阶段的施工单正文 */
export const stageBody = (stage: Stage, cfg: RunConfig): string => STAGE_BODY[stage](cfg);

/** 读本次运行 risk 阶段已落盘的产物(report 阶段算"必须写哪些扩展章节"用);读不到就当没有,不阻断。 */
export function readRiskStageOutput(runDir: string): unknown {
  try { return JSON.parse(fs.readFileSync(path.join(runDir, "stages", "risk.json"), "utf8")); } catch { return null; }
}

/** 用户本次任务关注点(数据框,不覆盖任何规则) */
export function taskFocusBlock(focus: string): string {
  return renderPrompt("finance.research.task-focus", { focus });
}

/** validator 判不过时的补跑说明 */
export function retryBlock(attempt: number, validatorErrors: string[]): string {
  return renderPrompt("finance.research.retry", { attempt: String(attempt), errors: validatorErrors.map((e, i) => `${i + 1}. ${e}`).join("\n") });
}

/** report 阶段补跑时的修复方式 */
export function reportRepairBlock(): string {
  return renderPrompt("finance.research.report-repair");
}

/** 前序阶段状态 */
export function stageStatusBlock(stageStatusSoFar: Record<string, string>): string {
  return renderPrompt("finance.research.stage-status", { status_json: JSON.stringify(stageStatusSoFar) });
}

export function buildStagePrompt(stage: Stage, cfg: RunConfig, ctx: PromptContext): string {
  const body = (globalMarket(cfg.market) ? GLOBAL_STAGE_BODY : STAGE_BODY)[stage](cfg);
  const parts = [commonHeader(cfg, ctx.ledger), methodologyBlock(cfg, stage), body + optionalEndpointsNote(cfg, stage) + ((stage === "risk" || stage === "report") ? industryPromptBlock(cfg.runDir) + chokePromptBlock(cfg.runDir) + thermoHistoryPromptBlock(cfg.runDir) : "") + (stage === "report" ? extraSectionsPromptBlock(readRiskStageOutput(cfg.runDir)) : "")];
  if (cfg.taskObjective) {
    const focus = cfg.taskObjective.replace(/<<<TASK_(?:FOCUS_BEGIN|FOCUS_END)>>>/g, "<task-focus-marker-removed>");
    parts.push(taskFocusBlock(focus));
  }
  if (stage === "report") parts.push(reportPreludePrompt(cfg.runDir));
  if (ctx.attempt > 0 && ctx.validatorErrors?.length) {
    parts.push(retryBlock(ctx.attempt, ctx.validatorErrors));
    if (stage === "report") {
      parts.push(reportRepairBlock());
    }
  }
  if (ctx.stageStatusSoFar && Object.keys(ctx.stageStatusSoFar).length) {
    parts.push(stageStatusBlock(ctx.stageStatusSoFar));
  }
  const probe = hookProbeText(stage, cfg, ctx.attempt);
  if (probe) parts.push(probe);
  return parts.join("\n\n");
}

/** 收工检查硬验收探针(仅真机验收用;只注入到指定阶段的第 1 次 attempt) */
export function hookProbeText(stage: Stage, cfg: RunConfig, attempt: number): string | null {
  const sc = cfg.scenario;
  if (!sc?.hook_probe || attempt !== 0 || (sc.probe_stage ?? "profile") !== stage) return null;
  switch (sc.hook_probe) {
    case "stop":
      return renderPrompt("finance.research.probe-stop", { stage });
    case "stop_terminate":
      return renderPrompt("finance.research.probe-stop-terminate", { stage });
    default:
      return null;
  }
}

/** 合规 gate 命中后的重写提示。改的是整份报告,所以带报告阶段的全套方法论(宪法 + 报告 SOP + 计算函数契约),不只宪法 */
export function buildGateRewritePrompt(cfg: RunConfig, hits: { line: number; pattern: string; text: string }[]): string {
  return `${commonHeader(cfg)}

${methodologyBlock(cfg, "report")}

${gateRewriteInstruction(hits)}`;
}

/** 合规重写提示的指令部分(命中行清单 + 交付要求) */
export function gateRewriteInstruction(hits: { line: number; pattern: string; text: string }[]): string {
  return renderPrompt("finance.research.gate-rewrite", {
    hit_lines: hits.map((h) => renderPrompt("finance.research.gate-hit", { line: String(h.line), pattern: h.pattern, text: h.text })).join("\n"),
  });
}
