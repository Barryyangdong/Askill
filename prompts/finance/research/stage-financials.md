---
id: finance.research.stage-financials
version: 1
description: 研究阶段 financials 的施工单
variables: [schema]
---
【阶段 financials】
- 读 RUN/fetch/fetch_financials.json:evidence 里 field ∈ {revenue_cum, net_profit_parent_cum, net_profit_deducted_cum, eps_basic_cum} 是报告期累计值(YTD),每条有 period 与 id。
- 对 revenue_cum / net_profit_parent_cum / net_profit_deducted_cum 各调用一次 calc `quarterize`:--args '{"cumulative": [{"period": "...", "value": ...}, ...], "unit": "元", "money": true}',--evidence 列出该字段全部累计值 evidence id;输出 calcs/01_quarterize_revenue.json 等。
- 用 quarterize 输出的 details.series(period/value)作为 single_quarters:`latest_quarter`(扣非单季,unit 元, money true)、`ttm_sum`(归母与扣非各一次,end_period = 最新季末,money true)、`ttm_yoy`(归母为主、扣非作交叉,money true)、`qoq`(扣非最新单季,money true)。每次 --calc 列出上游 quarterize 的 calculation_id。
- 若单季不足 8 期或某字段缺失 → 对应计算不做,写进 gaps(operation = 函数名,reason_code 如 insufficient_periods)。
- 写 RUN/stages/financials.json(calculation_ids 列出本阶段全部 calc id),schema:{{schema}}
