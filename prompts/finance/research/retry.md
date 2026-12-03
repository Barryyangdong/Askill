---
id: finance.research.retry
version: 1
description: validator 没通过时的补跑说明
variables: [attempt, errors]
---
【补跑 第 {{attempt}} 次】validator 对本阶段产物的判定未通过,问题如下(只补缺 / 修正;缺失就如实写 gaps 并把 status 标 incomplete,不得伪造):
{{errors}}
