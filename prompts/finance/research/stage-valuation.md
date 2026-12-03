---
id: finance.research.stage-valuation
version: 1
description: 研究阶段 valuation 的施工单
variables: [schema]
---
【阶段 valuation】
- 读 RUN/fetch/fetch_pe_history.json(可选;失败或北交所 → percentile_rank 写 gaps,reason_code source_failed / not_supported_market)。
- 用已有 evidence / calc 结果调用 calc(每个带 --evidence / --calc 引用):
  `pe_deducted_annualized`:--args '{"total_market_cap": <fetch_quote total_market_cap value>, "cap_unit": "<其 unit 原样>", "latest_quarter_deducted_profit": <latest_quarter value>, "profit_unit": "元"}' --evidence <total_market_cap ev> --calc <latest_quarter calc>;
  `forward_pe`:price = fetch_quote price,eps_forecast = FY T mean(--evidence 两条);
  `pe_ttm_from_parts`:total_market_cap + ttm_sum(归母)(--evidence 市值 ev --calc ttm_sum id)→ 与 fetch_quote pe_ttm、fetch_pe_history pe_ttm_latest 对照(差异留给 risk 阶段 source_conflicts);
  `percentile_rank`:--args '{"history": {"history_csv": {"raw_ref": "<fetch_pe_history evidence 的 raw_ref>", "column": "peTTM", "where": {"tradestatus": "1"}, "date_column": "date"}}, "current": <fetch_quote pe_ttm>}' --evidence <pe_ttm_traded_history_points ev> <pe_ttm ev>;
  `peg`:pe = 扣非×4 PE value,cagr = forward_cagr value(--calc 两个 id);
  `pe_digestion_scenarios`:同上输入(--calc 两个 id);
  `forward_vs_ttm_judgement`:forward_cagr_value = forward_cagr value,ttm_yoy_value = 归母 ttm_yoy value(--calc 两个 id)。
- 任一输入为 not_meaningful / 缺失 → 对应计算不做,gaps 写 operation=<函数名>,standard_columns 该格写 "未获取:<原因>"。
- 写 RUN/stages/valuation.json(standard_columns 每格 = calculation_id 或 "未获取:原因"),schema:{{schema}}
