---
id: finance.research.stage-estimates
version: 1
description: 研究阶段 estimates 的施工单
variables: [schema]
---
【阶段 estimates】
- 读 RUN/fetch/fetch_estimates.json:field eps_consensus_mean / min / max / eps_analyst_count,period 形如 FYyyyy;T = 当前财年(extra.current_fy)。**forward_cagr 必须 eps_t = FY T 均值、eps_t_plus_n = FY T+2 均值、years=2(--evidence 列这两条);consensus_dispersion 必须用 FY T+2 的 min / mean / max 三条**(编排器按财年核对,错财年不过)。
- calc `forward_cagr`:--args '{"eps_t": <FY T mean>, "eps_t_plus_n": <FY T+2 mean>, "years": 2}',--evidence 两条 mean 的 id。
- calc `consensus_dispersion`:--args '{"low": <FY T+2 min>, "mean": <FY T+2 mean>, "high": <FY T+2 max>}',--evidence 三条 id。
- 若走了东财逐篇备源(field eps_forecast_single_report)→ 不得当一致预期用、不得进 forward_cagr,写 gaps(reason_code source_partial);机构数 < 3 写进 summary。
- 写 RUN/stages/estimates.json,schema:{{schema}}
