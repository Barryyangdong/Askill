---
id: core.research.continuation
version: 1
description: 收工检查没通过时同一阶段续跑的提示
variables: [prompt, message]
---
{{prompt}}

---

**这是同一阶段的续跑会话。** 上一次会话结束时，产品的收工检查没有通过：

{{message}}

上一次会话已经写好的产物仍在运行目录里：先用 list_run_files / read_run_file 看清现状，只补缺的、改错的，不要从头重来。
