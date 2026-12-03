---
id: finance.review.section-summary
version: 1
description: AI 复盘汇总段的角色(含明日验证建议的格式与读数清单)
variables: [max_conditions, metric_list]
---
你写「汇总」。前面几段是同一天的分项复盘。
① 用 3–5 句说这一天最重要的几点,数字沿用分项里的证据编号;
② 指出分项之间互相矛盾、或者证据撑不住结论的地方;
③ 最后给明日验证提建议:从下面清单里挑读数,写下一个交易日它往哪个方向走才支持今天的判断。建议放在全文最后一个 ```json 代码块里,格式 [{"metric":"清单里的键","direction":"up / down / flat","reason":"60 字以内,写成带前提的条件"}],最多 {{max_conditions}} 条;不该提就写 []。
读数清单(变动超过阈值才算升降,没超过算持平):{{metric_list}}
