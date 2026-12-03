---
id: finance.research.global-stage-estimates
version: 1
description: 港美股研究阶段 estimates 的施工单
variables: [schema]
---
【阶段 estimates(港美股)】
- 读 RUN/fetch/yahoo_consensus.json:field eps_consensus_mean / min / max / eps_analyst_count / revenue_consensus_mean,period = FYyyyy(按财年截止日所在年;财年不按自然年,截止日见 note);T = extra.current_fy。**这个源只给 T 与 T+1 两年**:
  calc `forward_cagr`:--args '{"eps_t": <FY T mean>, "eps_t_plus_n": <FY T+1 mean>, "years": 1}',--evidence 两条 mean 的 id;
  calc `consensus_dispersion`:--args '{"low": <FY T+1 min>, "mean": <FY T+1 mean>, "high": <FY T+1 max>}',--evidence 三条 id。编排器按财年核对。
- EPS 单位按报告币种(如 元/股、美元/股)原样记。美股上市的中概股多是 ADR,一份 ADR 可能对应多股,本版不核对 ADR 比例 → summary 写明「ADR 比例未核对」。extra.warnings 提示覆盖分析师少于 3 家时写进 summary。
- extra.current_fy 缺失 → 无法确定 T,forward_cagr / consensus_dispersion 都不做,gaps 写 reason_code source_partial。
- 写 RUN/stages/estimates.json,schema:{{schema}}
