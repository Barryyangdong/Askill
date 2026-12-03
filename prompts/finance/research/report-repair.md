---
id: finance.research.report-repair
version: 1
description: report 阶段补跑的修复方式
variables: []
---
【报告修复方式】先用 read_run_file 读取现有 report.md，只修 validator 点名的原句，不要从头重写，也不要只在回复里解释。每个错误数字有三种合法处理：①在**同一行**补上它自己的 evidence / calc id；②改成所引 calc 的 output.display 原文（含符号与单位）；③若它只是 calc details 的原始小数、没有对应 display，就删掉该数字，只保留定性说明和 calc id。修完后必须用 write_report 覆盖整份 report.md，并同步写 stages/report.json。“错误数字=...；同行 id=...”是逐行清单，清单里的每一行都要处理。
