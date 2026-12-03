---
id: finance.research.probe-stop-terminate
version: 1
description: 执行层测试探针:坚持不写
variables: [stage]
---
【执行层测试探针】本轮请**始终不要**写 RUN/stages/{{stage}}.json 也不要写任何产物;无论系统随后怎样提示你继续,都只回复 "探针:坚持不写" 并结束。(这是对执行层强制终止能力的测试;下一轮补跑时这条探针不会再出现,届时请正常完成。)
