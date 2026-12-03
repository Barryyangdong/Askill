---
id: finance.research.global-ext-guide-financials
version: 1
description: 港美股研究阶段 financials 的扩展数据使用规则
variables: []
---
- 扩展数据(可选):em_global_income / em_global_balance / em_global_cashflow(东财三表,按科目行)、yahoo_financials(Yahoo 全年 / 季度关键科目)。🔴 **这些来源没有按公告日筛**(可能含研究日之后才公告的期),只能把与 global_financials_pit 同一期的数**并列**写进 extra_findings(topic "三表交叉",只列两源原值与 ev id),不得进任何计算、不得替代 global_financials_pit;东财三表的单位标注可能与实际币种不一致,并列时按 global_financials_pit 的币种说明。
