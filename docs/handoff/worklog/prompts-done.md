# 提示词目录化、产物溯源与离线评测（A3 + A10 离线部分）

来源：`docs/handoff/review/E-ai-eng.md` 的 A3、A10。

## 做了什么

1. **提示词目录 `prompts/`**：82 份提示词迁出 TS，一份一个 Markdown 文件，frontmatter 写 id、version、variables、description。
   - Core 14 份在 `prompts/core/`（对话、辩论框架、引导工具、本机 Agent 研究、quick、资料入库）；
   - 金融 68 份在 `prompts/finance/`（多空辩论、AI 复盘、周报、六阶段研究、导师解读、人物阅读）。
   - 加载器 `orchestrator/src/prompt_catalog.ts` 不含行业词：启动时整体校验（id 与路径一致、变量声明与占位符一致），渲染时变量必须一一对上，多一个少一个都报错；返回 `id@version#sha8`。
   - 模板只有 `{{变量}}`，没有分支；条件片段拆成独立模板，由 TS 选好再传进去。
   - API 启动时校验目录，坏了直接退出（退出码 2）；`scripts/doctor` 多一项「提示词目录」。
   - 编辑流程见 `prompts/README.md`：改内容要升 version，再用 `PROMPT_GOLDEN_WRITE=1` 重录金标。
2. **金标测试**：迁移前从旧代码录了 76 个渲染结果（`orchestrator/test/fixtures/prompt-golden.json`），迁移后逐字节一致。另有版本棘轮：sha 变了而 version 没升，测试失败。
3. **产物溯源**（只加可选字段，旧记录照常读）：
   - 研究 manifest：`prompt_refs`；
   - AI 复盘、周报台账：`prompt_refs`、`model`；
   - 多空辩论归档（note）：`prompt_refs`、`model`；
   - 导师解读缓存：`promptRefs`；导师日志条目：`promptRefs`、`model`。
   - `model` 是 `cli-<agent>` 或 `<模板>/<模型>`，不含地址和 key。
4. **离线评测** `evals/` + `scripts/run-evals.mts`：用现成的数字核对、证据编号、合规 gate 给已保存的产出打分；成对评审只在运行时设了 `EVAL_JUDGE_*` 才发请求。说明见 `evals/README.md`。
5. **Core 纯净度**：`core_purity` 测试加扫 `prompts/` 里金融目录以外的文件。打包都走 `git ls-files`，`prompts/` 入库后自动带上，无需改清单。

## 第二批（分支 prompts-2）

1. **又迁出 63 份**（Core 15 / 金融 48），同样先从旧代码记金标（新增 67 条），迁移后 143 条全部逐字节一致：
   - 研究：A 股与港美股各阶段的扩展数据规则（原 EXT_GUIDE / GLOBAL_EXT_GUIDE）、港美股六阶段施工单、可选端点说明、方法论包裹（宪法 / 方法手册 / 计算契约）、报告开头固定披露、产业温度计、卡口事件、温度计历史比较、报告扩展章节清单（Core）。
   - 人物：看盘台研判提问与修正、追问与修正、学习练习教练；人物手记重写要求。
   - 重写与工具循环：AI 复盘格式重写、辩论格式重写（Core）、工具任务格式修正（Core）、对话工具循环五句固定说明、研究阶段工具循环三句、新闻标题翻译指令（Core）。
2. **不再在 import 时渲染**：复盘 / 周报各段角色改成用到时渲染；多空辩论的角色在插件里只写 `promptTemplate`（提示词 id + 变量，变量可以引用另一份提示词），Core 在开场时才渲染，归档溯源由 Core 按模板算。新增 `checkDebatePrompts()`，API 启动检查与 doctor 的「提示词目录」项都会把辩论角色渲染一遍。`test/prompt_lazy.test.ts` 守着：import 插件、服务层、doctor 和各 AI 模块后目录仍未读取。
3. **留在 TS 的连接片段**（模板化没有收益）：方法论三块之间的空行拼接；卡口事件每条命中行与温度计历史每条比较行的格式（逐条拼字段，带条件的小片段）；扩展章节「## 章节 —— 要求」行；看盘台校验报错（这些既喂回模型也直接显示给用户，属于校验器文字）；`issue ? "：" + issue : ""` 这类标点衔接。
4. `journal/inbox.ts` 没有任何提示词：复查清单只给用户自己看，文件头写明「这些数据不进任何 AI 提示词」（AGENTS.md 6.2），所以不迁、也不该迁。

## 第三批（分支 prompts-3）

1. 再迁 4 份，同样金标先行（新增 4 条，147 条全部逐字节一致）：人物打法手册蒸馏提示（`finance.mentor.playbook-distill`）及两句修正；通道不支持服务端 schema 时附在提示后的 JSON 输出要求（`core.chat.output-schema-note`，在 `providers.ts`）。至此第一批列出的待迁项全部迁完。
2. `service_api_mcp` 里「断开 /debate 取数请求会结束子进程」一直失败的原因：这条测试早于常驻 Python 取数进程池。取数改走池以后，测试里的假脚本不会 `--serve` 握手，池里的进程停在启动阶段、请求只在排队，断开时没有「正在处理这次请求的进程」可结束，要等 20 秒启动超时才退出，测试 15 秒就判失败。代码的取消链路是对的（取消正在执行的请求会杀掉那个常驻进程）。测试的假脚本改成同时支持 `--serve` 协议和一次一进程，两条路径各测一遍，并记下实际走的是哪条；把池在取消时杀进程那一行去掉，池路径这条会失败。

## 还没做 / 没验证

- 少量连接片段仍在 TS（见第二批第 3 条）。
- 辩论归档的溯源只在 schema 和契约层测过，没有端到端跑 debateBackground。
- 没有跑真实模型或评审模型；L1 金标数据集（真实产出用例）还没建。
- 第二批已改成用到时渲染；目录损坏时 API 启动以退出码 2 报错，doctor 显示「提示词目录」失败项。
