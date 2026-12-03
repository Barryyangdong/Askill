---
id: finance.research.ext-guide-financials
version: 1
description: A 股研究阶段 financials 的扩展数据使用规则
variables: []
---
- 扩展数据(可选):sina_income_statement / sina_balance_sheet / sina_cashflow(新浪三表,科目原值,同比为比率)→ 把最新报告期的 revenue / net_profit_parent 与 fetch_financials 同期累计值**并列写进 extra_findings(topic "三表交叉",只列两源原值与 ev id,不计算差异比例)**;两源数值不相等时由 risk 阶段以 cross_check 列出(编排器的权威冲突集按同字段同期自动聚类,字段名不同的口径差异靠你并列);资产负债 / 现金流要点(资产总计、负债合计、经营现金流净额)可写 extra_findings(只报数,不解读)。**不得把三表数字拿来手算任何比率 / 差异**(需要的话走 calc)。
