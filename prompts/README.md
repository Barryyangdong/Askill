# 提示词目录

产品交给模型的任务提示词放在这里，一份一个 Markdown 文件。加载器是 `orchestrator/src/prompt_catalog.ts`。

## 目录

- `core/`：和行业无关的底座提示词（对话、辩论框架、工具任务、研究执行器）。Core 纯净度测试会扫这里，不许出现行业词。
- `finance/`：短线复盘这个垂类的提示词（AI 复盘、周报、多空辩论角色、研究阶段施工单、人物方法与手记）。
- 根目录下的 `.md`（本文件）是说明，不当提示词加载。

研究宪法、研究 SOP 仍在 `methodology/` 和 `.agents/skills/`，不在这里。

## 文件格式

```markdown
---
id: finance.review.head
version: 1
description: AI 复盘每段开头的日期说明
variables: [date, unsettled_note]
---
复盘日:{{date}}。……{{unsettled_note}}
```

- `id` 必须等于文件路径换成点号（`finance/review/head.md` → `finance.review.head`）。
- 模板只认 `{{变量名}}`，没有分支和循环。要按条件拼的部分，由代码先渲染好另一份提示词，再当变量传进来。
- `variables` 和正文里的占位必须一一对应；渲染时传入的变量也必须正好是这几个，否则直接报错。
- 正文是 frontmatter 之后到文件末尾，去掉文件末尾的一个换行。不要让正文以空行开头或结尾。

## 改提示词

1. 改正文，同时把 `version` 加一。
2. 跑 `PROMPT_GOLDEN_WRITE=1 node --test orchestrator/test/prompt_golden.test.ts` 重写金标，提交时金标的 diff 就是这次提示词的实际变化。
3. 有对应评测用例的，按 `evals/README.md` 跑一遍离线评分。

每份提示词有一个 promptRef：`<id>@<version>#<文件 sha256 前 8 位>`。研究 manifest、AI 复盘 / 周报台账、多空辩论归档、人物手记和深入研判缓存都会记下用到的 promptRef，回头能分清两版结果的差别来自资料、模型还是提示词。
