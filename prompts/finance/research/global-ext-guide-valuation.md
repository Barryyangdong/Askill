---
id: finance.research.global-ext-guide-valuation
version: 1
description: 港美股研究阶段 valuation 的扩展数据使用规则
variables: []
---
- 扩展数据(可选):yahoo_key_statistics(Yahoo 口径的 PE / PB / EV 等)、yahoo_events(分红 / 拆合股)、em_hk_dividend(港股派息方案)→ 只陈述最新值与记录数,写 extra_findings(topic ∈ {"估值历史","分红","其他交叉核对"});Yahoo 口径的 PE 与财报算的不一致时留给 risk 阶段 cross_check。
