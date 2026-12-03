---
id: core.guided.correction
version: 1
description: 工具任务:唯一一次格式修正
variables: [code, message]
---
【唯一一次格式修正】上一条输出未通过 {{code}}。原因：{{message}}。重新回答本轮问题，必须符合全部 schema 与产品边界；不改变已执行的工具结果，不编造字段或数字。
