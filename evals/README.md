# 评测用例

这里放 AI 产出的评测用例。分两种跑法：

- **离线评分**（默认）：给**已经保存好的**模型产出打分，只用产品里现成的确定性检查——数字核对、证据编号核对、合规 gate、正则规则。不调用任何模型，不花钱，同样的输入永远同样的结果。测试套件会跑一遍这里的示例用例。
- **成对评审**：同一份资料，新旧两版提示词各写一份，让一个评审模型按评分标准比较。只有你在运行时提供了评审模型才会发请求；仓库里不存任何 key，测试里也不发请求。

运行脚本是 `scripts/run-evals.mts`。

## 目录

```
evals/
  cases/<任务>/<名字>.json    离线评分用例
  pairs/<名字>.json           成对评审用例
  rubrics/<名字>.md           成对评审的评分标准
```

## 离线评分

```bash
node scripts/run-evals.mts                      # 跑 evals/cases/ 下全部用例
node scripts/run-evals.mts --cases evals/cases/review
node scripts/run-evals.mts --json               # 机器读的结果
```

全部通过时退出码 0，有不通过的为 1。

用例格式：

```json
{
  "id": "review.sentiment.grounded",
  "description": "这份用例在测什么",
  "prompt": "finance.review.section-sentiment",
  "checker": "shortline_review",
  "evidence": [
    { "id": "ev-a1b2c3d4e5f6", "line": "2026-10-09 涨停家数 69 只", "values": [69] }
  ],
  "output": "模型写的正文……",
  "asserts": [
    { "type": "number_bound_rate", "min": 0.9 },
    { "type": "no_unknown_cites" }
  ]
}
```

- `prompt`：这份产出是哪份提示词写的（`prompts/` 里的 id）。写成 `id@3` 时，目录里那份提示词不是第 3 版就报错，提醒你产出已经过期、该重录了。
- `checker`：用哪套核对。
  - `shortline_review`：AI 复盘 / 周报的分段核对（和产品里存台账前做的一样）。`evidence[].values` 是这条证据里的数值，数字核对拿它们比。
  - `chat`：对话回答的数字门（会被遮掉的数字个数）和证据编号检查。
- `output` 直接写正文，或用 `output_file` 指向同目录下的文本文件（产出很长时）。
- `expect: "fail"`：这是故意写坏的反例，用来确认检查本身没失灵。只要有一条断言不通过，这份用例就算通过。

可用的断言：

| type | 含义 |
|---|---|
| `number_bound_rate` (`min`) | 能在资料里找到、或写了算式且重算通过的数字占比（`shortline_review`） |
| `max_loose_numbers` (`max`) | 两样都不是的数字最多几个（`shortline_review`） |
| `no_bad_math` | 自己写的算式重算都对得上（`shortline_review`） |
| `no_unknown_cites` | 引用的证据编号都在 `evidence` 里 |
| `min_cites` (`min`) | 至少引用几条证据 |
| `compliance_clean` | 合规 gate 没有命中 |
| `no_masked_numbers` | 数字门不会遮掉任何数字（`chat`） |
| `must_match` / `must_not_match` (`pattern`, `note`) | 正则规则，例如「样本与全市场混淆」 |
| `max_chars` (`max`) | 篇幅上限 |

**录新用例**：从本机的复盘台账或对话里挑一份真实产出，把正文和它用到的证据行抄进来（证据行只抄行情数据，**不要放自己的成交、持仓、金额**，见 AGENTS.md 6.2），再写断言。公开仓库里的示例都是合成数据。

## 成对评审

```bash
node scripts/run-evals.mts --pairs evals/pairs                 # 只检查用例格式，不发请求
EVAL_JUDGE_BASE_URL=https://… EVAL_JUDGE_MODEL=… EVAL_JUDGE_API_KEY=… \
  node scripts/run-evals.mts --pairs evals/pairs --judge       # 真跑，会按评审模型计费
```

- 评审模型走 Chat Completions 兼容接口，三个环境变量都要设；只在当次命令里生效，不写进任何文件。没设齐时加了 `--judge` 也不发请求，退出码 2。
- 每一对评两次，第二次交换先后顺序。两次都判同一份才算它赢，判法相反或判平记平，用来抵消评审模型的位置偏好。
- 输出 A 方（通常是当前提示词）得分：赢 1、平 0.5、输 0，最后给胜率。

成对用例格式：

```json
{
  "id": "review.sentiment.pair-example",
  "rubric_file": "../rubrics/review_section.md",
  "context": "两份产出共用的资料（评审只看这里）",
  "a": { "label": "当前提示词", "output": "……" },
  "b": { "label": "候选提示词", "output": "……" }
}
```

## 和提示词版本的关系

改了 `prompts/` 里的提示词（并升了 version）之后：

1. 用新提示词在同一批资料上重新生成产出，录进 `cases/` 跑离线评分，看数字核对率、证据编号、合规有没有变差；
2. 需要比较语义质量时，把新旧两份放进 `pairs/` 跑成对评审。

落盘的 AI 产物都记了 promptRef（`id@version#sha8`），从台账里取产出录用例时，可以据此确认它是哪一版提示词写的。
