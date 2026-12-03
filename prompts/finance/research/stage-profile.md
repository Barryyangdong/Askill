---
id: finance.research.stage-profile
version: 1
description: 研究阶段 profile 的施工单
variables: [schema]
---
【阶段 profile】
- 读 RUN/fetch/fetch_profile.json、fetch_quote.json(extra.is_stale / quote_date)、fetch_trade_calendar.json(extra.session_phase / reference_quote_day / last_trading_day)。
- quote_decision 按 company-research SKILL.md §2 依赖矩阵:normal(quote_date == reference_quote_day 且 is_stale=false)/ pre_open(session_phase == pre_open 且 quote_date ∈ {reference_quote_day, last_trading_day};此时 is_stale=true 视为盘前正常)/ stale(quote_date < reference_quote_day;或非盘前的 is_stale=true;或未来日期异常)/ unknown_unverified(is_stale=unknown 且无法二次验证，或 fetch_quote 缺失/失败)。编排器会独立推导并比对；没有行情证据不能写 normal。
- moat_tag:Phase 0 没有产能 / 客户认证 / 良率 / 专利类证据脚本 → 写 "待补"(不得凭印象写)。
- 写 RUN/stages/profile.json,schema:{{schema}}
