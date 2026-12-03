---
id: finance.research.ext-guide-profile
version: 1
description: A 股研究阶段 profile 的扩展数据使用规则
variables: []
---
- 扩展数据(可选):sw_industry(申万行业归属 / 变迁)、em_concept_blocks(板块 / 概念归属)、em_stock_info(东财股本 / 市值 / 上市日)、bs_stock_basic(上市 / 退市状态)→ 与 fetch_profile 交叉:行业归属不一致写进 summary;股本 / 市值 / 上市日若有出入留给 risk 阶段 cross_check(东财与腾讯市值单位不同不算冲突)。结论写 extra_findings(topic ∈ {"行业归属","股本与市值","上市状态","板块归属","其他交叉核对"},每条带 evidence id 且同时列入顶层 evidence_ids)。
