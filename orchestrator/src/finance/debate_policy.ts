import type { Plugin } from "../plugin.ts";

// 角色指令在 prompts/finance/debate/;共用纪律 rules 拼在每个角色前面。
// 只写提示词 id,不在这里渲染:注册插件发生在 import 时,目录坏了要由启动检查 / 体检报出来
const RULES = { prompt: "finance.debate.rules" } as const;
// 多空两方各自的立场含义与有效 / 无效论法(stance-pro / stance-con),拼进立论、质询、回应三个环节
const STANCE: Record<string, { prompt: string }> = { 多方: { prompt: "finance.debate.stance-pro" }, 空方: { prompt: "finance.debate.stance-con" } };
const role = (id: string, side?: string) => {
  const vars: Record<string, string | { prompt: string }> = { rules: RULES };
  if (side !== undefined) { vars.side = side; vars.stance = STANCE[side]!; }
  return { promptTemplate: { id: `finance.debate.${id}`, vars } };
};
const opening = (side: string) => role("opening", side);
const challenge = (side: string) => role("challenge", side);
const reply = (side: string) => role("reply", side);

export const FINANCE_DEBATE: NonNullable<Plugin["debate"]> = {
  outputLanguage: "zh",
  // 涨跌家数不再单列端点:短线档案的大环境一块按涨跌分布合计给出(三所分交易所家数辩论用不上,东财那路常被拒连)
  dossierEndpoints: ["tx_quote", "fetch_profile", "fetch_financials", "indicators_cn", "cninfo_announcements", "em_stock_news", "em_concept_blocks"],
  // 字数预算:短线档案(四块)占大头;财务、公司资料、技术指标压到摘要后只留小份额。7 个环节每个都带一遍资料包
  budget: { total: 40000, rest: 3, shares: {
    shortline_stock: 16, shortline_theme: 12, shortline_dragon: 8, shortline_market: 14,
    tx_quote: 4, em_stock_news: 6, sina_stock_news: 6, cninfo_announcements: 5, "document_*": 5, em_concept_blocks: 3,
    fetch_financials: 3, fetch_profile: 2, indicators_cn: 2,
  } },
  documents: { endpoint: "cninfo_announcements", field: "announcement_title", hosts: ["static.cninfo.com.cn"], titlePattern: "风险|异常波动|重组|购买资产|业绩|季度报告|年度报告|审计|评估|减持|诉讼|停牌|复牌", limit: 3 },
  comparisonStage: "referee",
  // 综合判断除正文外交一份结构化结论(倾向、双方论点下场、关键数字、观察点),页面据此排结论区和交锋两栏
  verdictStage: "referee",
  // 「五板」「三连板」这类把读数写成汉字的写法也拦下(Core 已认亿、万、家、次、名等)
  spelledUnits: ["板", "连板"],
  // 资料里记的是负值(-7.34%、-2.22 亿元),正文常把负号写成字:「收跌 7.34%」「净流出 2.22 亿元」「同比降 12%」。
  // 数字前面紧挨着这些词时,数字核对按相反数去对
  negativeWords: ["跌", "降", "亏", "流出", "卖出", "回撤", "回落", "缩"],
  // 方向词和数字之间夹着这些词就不按相反数对:「缩量上涨 7.34%」「止跌回升 7.34%」「涨跌幅 7.34%」说的都不是负数,
  // 「跌停价 9.02 元」「扭亏为盈 1.2 亿元」里的跌、亏也不是在说这个数是负的
  positiveWords: ["涨", "升", "增", "盈", "流入", "买入", "反弹", "止跌", "跌停"],
  // 成立 / 失效条件和观察点里常见的设阈值说法:「跌破 13.9 元」「站上 50 家」「放大到 2 倍」
  thresholdWords: ["跌破", "站上", "突破", "守住", "失守", "放大到", "缩到", "回升到", "回落到"],
  // 「数据截至」用行情快照的所属交易日(交易所时间戳,不是抓取日)。同一份快照里的流通市值一并记下:
  // 观察点回看时拿「流通市值 ÷ 价位」算出当时的流通股本,和回看那一刻的对一下,中间变没变过(解禁、增发、送转)
  asOf: { script: "tx_quote", field: "price", keep: ["float_market_cap"] },
  supplement: {afterStages:["bull_rebut","bear_rebut"],keywords:["审计","评估","重组","减持","诉讼","扣非","单季","现金流"],expansions:{"审计":["保留意见","持续经营","无法表示意见"],"评估":["估值增值","收益法","业绩承诺"],"重组":["购买资产","交易对方","交割"],"减持":["股份变动","持股比例"],"诉讼":["仲裁","被执行","判决"],"扣非":["非经常性损益","政府补助"],"单季":["第三季度","本报告期"],"现金流":["经营活动","现金净额","应收账款"]}},
  archive: { kind: "note", category: "debate", title: "多空辩论", sourcePage: "/debate" },
  // 东财个股新闻取不到时改用新浪个股资讯页(另一家站点,每条带时间和原文链接,能回查)
  fallbackEndpoints: { em_stock_news: "sina_stock_news" },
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
