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

## 还没做 / 没验证

- 未迁移：全球市场阶段正文、EXT_GUIDE、methodologyBlock、report_prelude、行业/卡脖子/温度计提示块；`mentor_viewpoint.ts`、`mentors.ts`、`methodology.ts`、`journal/inbox.ts` 里的提示词；复盘、交易日志、对话工具循环里的重试与纠错短句；少量连接片段（编号、指标列表行格式等）仍在 TS。
- 辩论归档的溯源只在 schema 和契约层测过，没有端到端跑 debateBackground。
- 没有跑真实模型或评审模型；L1 金标数据集（真实产出用例）还没建。
- 部分提示词在模块加载时就渲染，目录坏了会在 import 时报错退出（信息清楚），而不是在 doctor 里显示为失败项。
