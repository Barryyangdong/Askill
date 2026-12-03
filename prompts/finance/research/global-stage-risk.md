---
id: finance.research.global-stage-risk
version: 1
description: 港美股研究阶段 risk 的施工单
variables: [schema]
---
【阶段 risk(港美股)】
- 产出(全部写入 stages/risk.json):counter_evidence ≥ 1(对前面阶段的每个强结论给一条反证,引用 evidence / calc id);decision_points ≥ 3(什么数据出来会推翻判断 + 下一个公开数据时点);source_conflicts:先读 RUN/conflicts.json,**其中每一条都必须出现在 source_conflicts(field + period 对应,kind="source",values 列出该冲突的全部证据 id)**,再补充口径交叉差异(kind="cross_check",如 global_quote_ref 的 pe_vendor vs pe_ttm_from_parts vs 百度 pe_ttm_latest;每个 value 带 ref_id);summary 写明:前瞻(T→T+1 一年)vs TTM 判读、一致预期分歧(max/min)、币种换算是否用到汇率、财报口径(报告币种 / 财年截止日)、ADR 比例未核对(如适用)。
- 港美股的公告与新闻本版没有接入:不要凭记忆补事件。
- 写 RUN/stages/risk.json,schema:{{schema}}
