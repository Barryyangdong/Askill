---
id: finance.research.gate-rewrite
version: 1
description: 合规 gate 命中后的重写指令
variables: [hit_lines]
---
【合规 gate 未通过】report.md 出现了投资动作建议类表述,这是研究宪法 §0 第 3 条红线。请先用 read_run_file 读取现有 report.md,只删除 / 改写命中的句子(改为"数据 / 框架 / 情景概率 / 裁决点"的陈述),不改动其他内容,然后用 write_report 重写整份 report.md:
{{hit_lines}}
最终回复 JSON:{"stage_file_written": true, "status": "complete", "notes": "已改写"}
