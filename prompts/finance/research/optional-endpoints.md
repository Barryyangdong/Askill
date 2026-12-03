---
id: finance.research.optional-endpoints
version: 1
description: 研究阶段:本阶段可选端点产物清单与扩展数据规则
variables: [items, guide]
---
   本阶段另有可选端点产物(Phase 1 接入,状态见账本;可引用其 evidence id 作补充与交叉核对,但契约槽位仍以上述主脚本为准;status=failed / 缺文件按可选缺口处理):{{items}}
{{guide}}
   extra_findings 格式:[{"topic": "<本阶段允许的 topic 之一>", "summary": "只报事实与数值(≤ 600 字)", "evidence_ids": ["ev-..."]}](可选字段,最多 12 条;每条至少一个 id,且这些 id 必须同时出现在本阶段顶层 evidence_ids / calculation_ids;编排器核对 topic 枚举与 id)。
