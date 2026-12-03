---
id: finance.research.ext-guide-valuation
version: 1
description: A 股研究阶段 valuation 的扩展数据使用规则
variables: []
---
- 扩展数据(可选):bs_valuation_history(PS/PCF/换手 / ST / 停牌天数)、em_dividend_history(分红送转)→ 只陈述最新值与记录数,写 extra_findings(topic ∈ {"估值历史","分红","其他交叉核对"});PS/PCF 分位等派生量需要时走 calc(percentile_rank 读 raw),不得手算。
