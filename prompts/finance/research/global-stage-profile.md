---
id: finance.research.global-stage-profile
version: 1
description: 港美股研究阶段 profile 的施工单
variables: [market_label, bench, market, symbol, schema]
---
【阶段 profile({{market_label}})】
- 读 RUN/fetch/global_quote_ref.json(报价;extra.quote_date / reference_quote_day / session_phase / is_stale / quote_currency)与 em_global_profile.json(公司资料)。reference_quote_day 是基准指数({{bench}})的报价日:港美股没有可查的假期日历,以它作参考交易日。
- **先核对公司身份**:global_quote_ref 的 security_name / security_name_en 与 em_global_profile 的 company_short_name / company_name / company_name_en 是不是同一家公司。summary 第一句写「身份:<中文名>(<英文名>,{{market}}:{{symbol}}),报价币种 <quote_currency>」并引两边的 ev id。两边对不上、或任一边没有名称 → 写 gaps(operation="identity_check",reason_code="source_partial",detail 写清两边各叫什么);编排器会独立比对两边名称。
- quote_decision 规则同 company-research SKILL.md §2:normal(quote_date == reference_quote_day 且 is_stale=false)/ pre_open(session_phase == pre_open 且 quote_date == reference_quote_day;此时 is_stale=true 视为盘前正常)/ stale(quote_date < reference_quote_day;或非盘前的 is_stale=true;或 quote_date 晚于参考日)/ unknown_unverified(global_quote_ref 缺失 / 失败,或缺 reference_quote_day)。编排器独立推导并比对。
- moat_tag 写 "待补"(不得凭印象写)。
- 写 RUN/stages/profile.json,schema:{{schema}}
