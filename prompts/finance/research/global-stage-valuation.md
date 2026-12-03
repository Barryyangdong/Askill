---
id: finance.research.global-stage-valuation
version: 1
description: 港美股研究阶段 valuation 的施工单
variables: [schema]
---
【阶段 valuation(港美股)】
- 读 global_quote_ref(price 单位 美元 / 港元;total_market_cap 单位 亿美元 / 亿港元)、fx_rates(可选;field fx_usd_cny / fx_hkd_cny / fx_usd_hkd,unit「报价币种/基准币种」,如 CNY/USD = 1 美元兑多少人民币)、baidu_pe_history_3y(可选;pe_ttm_latest 与 pe_ttm_points,全序列在其 raw_ref 指向的 CSV,列 date / pe_ttm)。
- **币种**:市值 / 股价是上市地币种,利润 / EPS 是报告币种。两边不同(港股腾讯、美股中概这类)就必须传汇率:fx_rate = 对应汇率证据的 value,fx_unit = 它的 unit,并把汇率 ev id 列进 --evidence;两边相同就**不要**传汇率。汇率只能照抄 fx_rates 证据(编排器核对);fx_rates 失败而币种不同 → 该计算不做,gaps 写 reason_code source_failed。
- 用已有 evidence / calc 结果调用 calc(每个带 --evidence / --calc 引用):
  `forward_pe`:--args '{"price": <global_quote_ref price>, "price_unit": "<其 unit>", "eps_forecast": <FY T mean>, "eps_unit": "<其 unit>"[, "fx_rate": ..., "fx_unit": "..."]}' --evidence price ev、FY T mean ev[、汇率 ev];
  `pe_ttm_from_parts`:--args '{"total_market_cap": <global_quote_ref total_market_cap>, "cap_unit": "<其 unit>", "ttm_profit": <归母 ttm_from_ytd 的 output.value>, "profit_unit": "<其 output.unit>"[, "fx_rate": ..., "fx_unit": "..."]}' --evidence 市值 ev[、汇率 ev] --calc 归母 ttm_from_ytd id → 与 global_quote_ref 的 pe_vendor(口径未注明)、百度 pe_ttm_latest 对照(差异留给 risk 阶段 cross_check);
  `percentile_rank`:--args '{"history": {"history_csv": {"raw_ref": "<baidu_pe_history_3y 证据的 raw_ref>", "column": "pe_ttm", "where": {}, "date_column": "date"}}, "current": <pe_ttm_latest value>}' --evidence pe_ttm_points ev、pe_ttm_latest ev(百度口径,与财报算的 TTM 不一定一致,分位只作参照);
  `peg` / `pe_digestion_scenarios`:pe = pe_ttm_from_parts 的 value(港美股没有扣非,用 PE TTM),cagr = forward_cagr 的 value(--calc 两个 id);
  `forward_vs_ttm_judgement`:forward_cagr_value = forward_cagr 的 value,ttm_yoy_value = 归母 ttm_yoy_from_ytd 的 value(--calc 两个 id)。
- standard_columns:pe_deducted_x4 写 "未获取:港美股不披露扣非";qoq 写 "未获取:港美股本版不算单季环比";ttm_yoy 填归母 ttm_yoy_from_ytd 的 id;其余同 A 股。任一输入缺失 / not_meaningful → 对应计算不做,gaps 写 operation=<函数名>,该格写 "未获取:<原因>"。
- 写 RUN/stages/valuation.json(standard_columns 每格 = calculation_id 或 "未获取:原因"),schema:{{schema}}
