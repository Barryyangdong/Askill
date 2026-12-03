import type { Plugin } from "../plugin.ts";
import { promptRefs, renderPrompt } from "../prompt_catalog.ts";

// 角色指令在 prompts/finance/debate/;共用纪律 rules 拼在每个角色前面
const RULES = renderPrompt("finance.debate.rules");
const role = (id: string, side?: string) => ({
  prompt: renderPrompt(`finance.debate.${id}`, side === undefined ? { rules: RULES } : { rules: RULES, side }),
  promptRefs: promptRefs(["finance.debate.rules", `finance.debate.${id}`]),
});
const opening = (side: string) => role("opening", side);
const challenge = (side: string) => role("challenge", side);
const reply = (side: string) => role("reply", side);

export const FINANCE_DEBATE: NonNullable<Plugin["debate"]> = {
  outputLanguage: "zh",
  dossierEndpoints: ["tx_quote", "fetch_profile", "fetch_financials", "indicators_cn", "cninfo_announcements", "em_market_breadth", "em_stock_news", "em_concept_blocks"],
  documents: { endpoint: "cninfo_announcements", field: "announcement_title", hosts: ["static.cninfo.com.cn"], titlePattern: "风险|异常波动|重组|购买资产|业绩|季度报告|年度报告|审计|评估|减持|诉讼|停牌|复牌", limit: 3 },
  comparisonStage: "referee",
  supplement: {afterStages:["bull_rebut","bear_rebut"],keywords:["审计","评估","重组","减持","诉讼","扣非","单季","现金流"],expansions:{"审计":["保留意见","持续经营","无法表示意见"],"评估":["估值增值","收益法","业绩承诺"],"重组":["购买资产","交易对方","交割"],"减持":["股份变动","持股比例"],"诉讼":["仲裁","被执行","判决"],"扣非":["非经常性损益","政府补助"],"单季":["第三季度","本报告期"],"现金流":["经营活动","现金净额","应收账款"]}},
  archive: { kind: "note", category: "debate", title: "多空辩论", sourcePage: "/debate" },
  fallbackEndpoints: { em_stock_news: "exa_market_voice" },
  stages: [
    { id: "bull", label: "多方立论", sees: [], ...opening("多方") },
    { id: "bear", label: "空方立论", sees: [], ...opening("空方") },
    { id: "bull_rebut", label: "多方质询", sees: ["bull", "bear"], ...challenge("多方") },
    { id: "bear_rebut", label: "空方质询", sees: ["bull", "bear"], ...challenge("空方") },
    { id: "bull_reply", label: "多方回应与修正", sees: ["bull", "bear", "bull_rebut", "bear_rebut"], ...reply("多方") },
    { id: "bear_reply", label: "空方回应与修正", sees: ["bull", "bear", "bull_rebut", "bear_rebut"], ...reply("空方") },
    { id: "referee", label: "综合判断", sees: ["bull", "bear", "bull_rebut", "bear_rebut", "bull_reply", "bear_reply"],
      ...role("referee") },
  ],
  depths: {
    "1": ["bull", "bear", "referee"],
    "2": ["bull", "bear", "bull_rebut", "bear_rebut", "bull_reply", "bear_reply", "referee"],
  },
};
