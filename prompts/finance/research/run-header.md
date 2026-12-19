---
id: finance.research.run-header
version: 1
description: 研究阶段提示词末尾的本次运行信息(run-id、标的、取数状态、知识档案;每次都变,放在固定内容之后)
variables: [market_label, run_id, symbol, market_suffix, fetched, knowledge_block]
---
【本次运行】你正在执行 {{market_label}}个股研究(run-id={{run_id}},标的 {{symbol}}{{market_suffix}})。取数状态:{{fetched}}。{{knowledge_block}}
