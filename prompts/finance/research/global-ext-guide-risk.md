---
id: finance.research.global-ext-guide-risk
version: 1
description: 港美股研究阶段 risk 的扩展数据使用规则
variables: []
---
- 扩展数据(可选,全部只报事实与数值,**不得解读成买卖信号 / 方向判断**):yahoo_kline(K 线)、yahoo_institutional_holders(机构持仓)、em_global_fund_flow(资金流)、finra_short_volume(美股空头成交占比)、em_southbound_holding(港股通持股)→ 写 extra_findings(topic ∈ {"资金行为","股东结构","其他线索"}),每条带 ev id。
