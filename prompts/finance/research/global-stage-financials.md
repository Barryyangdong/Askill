---
id: finance.research.global-stage-financials
version: 1
description: 港美股研究阶段 financials 的施工单
variables: [schema]
---
【阶段 financials(港美股)】
- 读 RUN/fetch/global_financials_pit.json。编排器已按「公告日 ≤ 研究日」筛过(extra.as_of = 研究日;每条证据的 as_of = 该期公告日),**财务数字只能用这里的**。
  field revenue_cum / net_profit_parent_cum / eps_basic_cum 是年初至今累计值(含全年;note 写明「全年」或「年初至今 N 个月」),period 写「起始日..截止日」;*_quarter 是三个月期间的单季值,只作参照。
  金额单位 = **报告币种**(港股、中概常以人民币列报,unit 写 元;美元 / 港元同理),不是上市地币种;extra.report_currency 是列表 = 不止一种币种,只用与最新一期同币种的几期,不混算。
- 港美股不披露扣非:扣非系列不做,也不用写缺口。单季环比本版不算。
- 对 revenue_cum、net_profit_parent_cum 各调一次 calc `ttm_from_ytd`:--args '{"cumulative": [{"period": "起..止", "value": ...}, ...], "end_period": "<本次取到的最新一期 period>", "unit": "<证据 unit 原样>", "money": true}',--evidence 列出 cumulative 里每一期的 ev id(一次只放一个字段)。
  需要的期:当期累计 + 上一财年全年 + 上年同期累计;当期本身是全年就只要它。**cumulative 每一项照抄证据的 period 与 value,end_period 必须是本次取到的最新一期**(编排器逐项核对,也核对是不是最新)。
- 对 net_profit_parent_cum 调一次 calc `ttm_yoy_from_ytd`(参数同上;还需要再往前一年的全年与同期累计);营收可选。
- 缺期 → 计算返回 not_meaningful:照样记录并列进 calculation_ids,同时写 gaps(operation = 函数名,reason_code insufficient_periods);某字段整段没有 → gaps operation="<函数名>:<字段>"。
- 写 RUN/stages/financials.json(calculation_ids 列出本阶段全部 calc id),schema:{{schema}}
