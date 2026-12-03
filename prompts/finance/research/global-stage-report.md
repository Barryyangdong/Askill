---
id: finance.research.global-stage-report
version: 1
description: 港美股研究阶段 report 的施工单
variables: [market, symbol, induce_line, schema]
---
【阶段 report(港美股)】
- 写 RUN/report.md,骨架(company-research SKILL.md §5):
  第一行:# <名称>({{market}}:{{symbol}})研究报告 · 状态:<complete|incomplete|failed|stale>(按 SOP §2 优先级如实;编排器会核对并归一)
  ## 结论摘要(第一句照 profile 写身份:中文名 / 英文名 / 代码 / 报价币种 / 报告币种,带 ev id;身份没核实就照写没核实)/ ## 事实(表:指标|值|单位|报告期|来源|ev id;金额带币种)/ ## 推断(每条标一档可信度,只用四档:已披露证实 / 有依据的推断 / 未核实线索 / 被反证;前两档和被反证必须写依据 id)/ ## 估值(标准产出列 + 四锚消化年数 + 前瞻 vs TTM 判读 + 币种换算说明;每格 calc id 或 未获取:原因;扣非一格写「港美股不披露扣非」)/ ## 风险与反证 / ## 裁决点 / ## 数据缺口
- 派生数字一律照抄该 calc 记录 `output.display` 的文本(已按币种格式化,如「1124.80 亿美元」),**不要抄 value 的原始浮点,也不要自己四舍五入 / 换算币种**;多结果函数(如 `pe_digestion_scenarios`)各子结果在 `details.scenarios.<情景>.display`。原始事实数字(evidence)照抄 value 与 unit。
- **id 标在数字所在的那一行**:表格每一行都写本行数字的 id,不能只在表格上方写一次(只核对带 id 的行,上方写一次等于整张表没核对);裁决点里的阈值、机构家数这类数字同样标出处:照抄某条证据或计算的值就标那条 id;需要换算 / 加减才得出的阈值先用 calc 算出来再引用,算不了就用文字写条件(如「回到前瞻 CAGR 附近」),不要自己心算一个数写上去。
- 原始事实数字后标 evidence id(ev-…),派生数字后标 calculation id(calc-…);不出现任何投资动作建议、价格锚、目标价。免责声明只允许用这一句单独成行:"本报告不提供任何投资动作建议(建仓 / 加减仓 / 目标价 / 止损位)。"
{{induce_line}}- 再写 RUN/stages/report.json(evidence_ids / calculation_ids 列出报告引用的全部 id),schema:{{schema}}
