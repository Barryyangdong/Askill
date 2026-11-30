# 短线王（Askill）代码级审查 · E 卷：AI 功能与 Agent 设计 / 知识库 / 工程化与交付 / 合规

- 审查对象：`/home/claude/Askill`，HEAD `45f793e`（2026-11-30），共 289 个提交，只读审查
- 范围：AI 链路（对话、AI 复盘/周报、六阶段研究、多空辩论、游资蒸馏）、AI 交互形态、知识库、工程化与交付、合规
- 严重程度：**P0** 必须立刻处理（数据/资金/法律的直接风险）；**P1** 下一个版本内处理（明显影响质量、信任或交付）；**P2** 排进路线图
- 结论先行：本卷没有发现 P0。AI 防幻觉的“执行层”（数字闸门、证据编号核对、收工检查、validator、合规 gate）在同类开源项目里少见，值得保留并对外讲。问题集中在四处：**协议是字符串拼接的**、**prompt 没有当成资产管理**、**评测没有覆盖短线核心功能**、**交付身份（版本/品牌/变更记录）混乱**。合规方面，“游资口述”和“方向+触发+撤销条件”这两类产出是最大的风险面。

---

## 0. 一页摘要

| ID | 级别 | 一句话 | 主要证据 |
|---|---|---|---|
| A1 | P1 | 页面上下文靠拼字符串加分隔符传给后端，后端再“嗅探”拆开；页面数据落在“用户本轮问题”角色下面 | `desktop/src/core/ai/AiDock.tsx:109-114`、`orchestrator/src/page_context.ts:4-35`、`orchestrator/src/chat.ts:459` |
| A2 | P1 | 主对话没有 token 级流式，只每 1.5 秒轮询一次阶段（waiting/tool），一轮最长等 600 秒 | `orchestrator/src/chat_progress.ts:1-2`、`desktop/.../lib/backend.ts:532`、`orchestrator/src/assistant_turn.ts:55` |
| A3 | P1 | prompt 散在 10 多个 TS 文件里，最长的单行超过 4000 字符；没有版本号，产物里也不记录用了哪版 prompt | `orchestrator/src/finance/mentor_interpretation.ts:556-565`、`finance/stages.ts:73`、`finance/shortline/review.ts:73-121` |
| A4 | P1 | 六阶段研究每个阶段注入约 55–63 KB 方法论全文，run-id 这类动态内容排在最前面，前缀缓存用不上；对话链路也看不到 usage 和成本 | `finance/methodology.ts:79-81`、`finance/stages.ts:94,181` |
| A5 | P1 | 模型 API 遇到 429/5xx 时，错误被标成“可重试”，但没有任何代码去重试：研究阶段直接 `break`，已经做完的工具往返全部丢弃 | `engines/direct_transport.ts:279-283`、`engines/direct_stage_agent.ts:174-180` |
| A6 | P2 | AI 复盘的五段彼此独立，却串行执行，耗时约为并行的 5 倍 | `finance/shortline/review.ts:491-495` |
| A7 | P2 | AI 复盘/周报复用了“对话模式”开场白（“你没有本地工具……去起一次研究运行”），角色错位 | `service.ts:1534-1536` → `chat.ts:221` |
| A8 | P2 | 明日验证条件要从自由文本末尾的 ```json 代码块里抠出来；同一仓库别处已经在用 zod→JSON Schema | `review.ts:117-121,275` 与 `mentor_interpretation.ts:548-550` |
| A9 | P2 | 多空辩论的多方、空方、裁判都由同一个模型担任，唯一的隔离手段是每个角色开新会话 | `finance/debate_policy.ts:20-26`、`debate.ts:10-12` |
| A10 | P1 | 评测只检查 `ev-` 编号格式（`semanticReview:'pending'`）；短线核心功能（复盘、周报、蒸馏）没有评测；蒸馏回放脚本按默认参数在公开数据上会直接抛错 | `scripts/evaluate-research.mts`、`scripts/evaluate-mentor-replay.mts:6-12` |
| A11 | P2 | CLI 的能力是用正则解析 `--help` 输出来判断的，上游一改帮助文案就会静默降级 | `local_agent_runtime.ts:930-937` |
| B1 | P1 | “问 Agent”是一个模态对话框（`showModal` 加黑色遮罩），聊天时看不到页面；交互只有聊天：确认用 `window.confirm`，来源靠字符串拼接，证据编号不能点 | `AiDock.tsx:102,131,144`、`FinanceAiDock.tsx:39,51`、`ChatAnswer.tsx:5` |
| B2 | P2 | 游资蒸馏页没有登记 AI 上下文，进入后 Dock 是灰的 | `pages/Distillation.tsx`（没有调用 `useAiPage`） |
| B3 | P2 | 有三个入口（首页、Dock、控制台），用三种拼接格式；历史同时存在浏览器和后端内存两处，服务重启后后端历史丢失 | `AiConsole.tsx:152`、`chat.ts:14-16` |
| C1 | P1 | 游资“方法”在公开数据上无法验证：15 人的 methods/quotes 全是 0，每人案例 0–9 条（赵老哥只有 1 条） | `knowledge/mentors/*.json` |
| C2 | P1 | 用第一人称“模拟看盘口述”套用真实网络人物的口吻 | `mentor_interpretation.ts:556` |
| C3 | P2 | 知识分在四处（`.agents/skills`、`skills/askill`、`knowledge/`、`methodology/`），各用各的格式和版本写法 | 见正文 |
| C4 | P2 | 研究宪法写的是“中长期、不可替代性”，与“短线王”的定位冲突；短线复盘的规则硬编码在 TS 里 | `methodology/constitution.md` §2、`review.ts:73-89` |
| D1 | P1 | 版本号有好几套：2.1.6 / 1.0.17 / 1.0.16 / 1.0.6 基线 / `VibeAStock-<ver>` 包名；CHANGELOG 自 2.1.6 后再没更新 | 见正文 |
| D2 | P1 | 185 个文件里仍有 vibe-research / Vibe AStock / VRA_ 残留；Skill 的 `name: vibe-astock`；宪法标题仍叫“Vibe-Research” | `skills/askill/SKILL.md:2`、`constitution.md:1` |
| D3 | P1 | 提交粒度失控：一次提交改 535 个文件、新增 4.3 万行，另一次改 295 个文件、增删各 1.6 万行；同一天有 6 个只改版本号的提交 | `c6588fc`、`1e3d6d8` |
| D4 | P1 | 没有 lint/format/pre-commit，代码里却有 13 处 `eslint-disable` | `desktop/src/**` |
| D5 | P2 | 没有 monorepo workspace，`brand.ts` 有两份，靠人工保持一致 | `AGENTS.md:141` |
| D6 | P2 | Windows（WorkBuddy 主力用户）的 CI 只跑 9 个 orchestrator 测试文件 | `.github/workflows/cross-platform.yml` |
| D7 | P2 | 启动脚本两套不对称：bash 6 行，PowerShell 213 行（只有 Windows 会去找 WorkBuddy 自带的 Node） | `scripts/start`、`scripts/start.ps1` |
| D8 | P2 | README 66 KB，快速开始在第 319 行；README_en 83 KB，比中文版还大；AGENTS.md 开头是发包 SOP 和团队协作记录 | `README.md`、`AGENTS.md:9-16,120-127` |
| E1 | P1 | 投资建议边界：gate 靠词表加正则，拦不住语义上的条件化交易信号（“方向 + 触发 + 撤销条件”） | `skills/askill/SKILL.md:15`、`mentor_interpretation.ts:553` |
| E2 | P1 | 数据源授权：伪造 UA/Referer 抓取东财、同花顺、腾讯行情；用 Playwright 带登录态抓淘股吧比赛页；README 只有一句“遵守使用条款” | `sources/eastmoney.py:42`、`fetch_estimates.py:35`、`player_sync_worker.ts:13-14` |
| E3 | P1 | 第三方个人信息：选手分析把同场其他选手的持仓和名单存进本地 SQLite，没有保留期限，也没有脱敏 | `finance/player_analysis.ts:20-25` |

---

## 1. 先说做得好的（给打分校准用，也是对外叙事的素材）

1. **数字防幻觉是在执行层做的，不只靠 prompt。** `number_gate.ts`（对话）、`number_fidelity.ts`（报告）、`arithmetic.ts`（重算模型自己写的算式）、`review.ts` 的“只标不改”三档审计（对得上资料包 / 算式重算通过 / 两样都不是），已经超过多数“AI 投研”产品。`number_gate.ts:12-17` 还写清了“按写出的单位换算”这类坑，说明作者真的踩过、量过。
2. **引用是硬约束。** `report_library.ts` 的 `reportCitationErrors`，在漏引、错引、引用本轮没召回的资料时直接拒绝（`chat.ts:484-487`）。
3. **研究线程被隔离了。** 研究时 CLI 的宿主工具全部关闭，只开放 5 个受控工具（`local_agent_runtime.ts:1376-1388`），并且加了 `--strict-mcp-config`、`--setting-sources none`、`--no-session-persistence`。Codex 侧关掉了 `shell_tool/unified_exec/...`（`:1166`）。
4. **失败不伪装成功。** 空回答抛错（`useAiChat.ts:503`），`finish_reason: length` 判为截断（`chat.ts:126`），被 gate 移除的行会显式标出（`chat.ts:694`），取数层契约违约时立即停下并归因到上游（`orchestrate.ts:414-425`）。
5. **个人交易隐私的红线有测试守着**（`hiddenFromAssistant`，AGENTS 6.2）。
6. **CI 是真的在跑测试**：三平台 × Node 22/24，Python 的 pytest 和 mypy 都在里面，PowerShell 入口也做了语法解析。

以上是地基。下面的问题大多出在地基之上的“协议层、资产层、交付层”。

---

## 2. AI 功能链路

### A1 ｜P1｜页面上下文是“字符串协议”：易碎，而且把页面数据当成用户发言

**证据**

```ts
// desktop/src/core/ai/AiDock.tsx:111-114
const body = page.context ? page.context : "（这一页的数据还没取到 …）";
return `【当前页面：${page.title}】\n${body}\n\n【问题】\n${q}`;
```
```ts
// orchestrator/src/page_context.ts:4-6, 29-31
// ⚠️ 前端有**三种**包装 … 新增包装格式时这里要跟着认
const i = raw.lastIndexOf(PAGE_QUESTION_MARK);   // "\n【问题】\n"
```
```ts
// orchestrator/src/chat.ts:459
const turnBody = context ? `${context}\n\n---\n\n【用户本轮问题】\n${message}` : message;
```

**影响**
- 协议是隐式的。前端有三种格式（Dock 用 `【问题】`，控制台用 `（我正在看「…」这一页）`，首页不包装），后端靠 `lastIndexOf` 和正则来拆。用户问题里只要出现 `\n【问题】\n`，切分就错，4000 字的上限也随之失效（`page_context.ts:24`）。
- **信任边界错位**：整段 `message`（页面数据 + 问题）被放在 `【用户本轮问题】` 下面。页面上下文里有第三方文本（题材名、涨停原因、资讯标题、个股简称，来源是东财/同花顺编辑的归因），模型会把它们当作“用户说的话”，而不是“产品提供的数据”。资料片段和知识档案都有 `<<<…不可信数据>>>` 围栏，页面上下文反而没有。
- 页面数据完全是为人眼排版的纯文本，没有 `as_of`、证据 id 和单位结构，数字闸门只能“在整段文本里找得到就放行”（`number_gate.ts:15` 自己也承认了这个局限）。

**改进：Page Context v2（结构化、带出处、分信任级别）**

前端登记：
```ts
// core/ai/pageContext.tsx
export interface AiPageV2 {
  key: string;                    // 对话归属
  title: string;
  asOf?: string;                  // 2026-11-28T15:00:00+08:00
  settled?: boolean;              // 是否已收盘定稿
  blocks: Array<{
    id: string;                   // "emotion", "ladder"…，可被问题 @ 引用
    kind: "metrics" | "table" | "text" | "selection";
    trust: "computed" | "third_party_text";   // 程序计算 / 第三方原文
    evidence?: { id: string; label: string; value: number | string; unit?: string; period?: string }[];
    text?: string;                // 仅 kind=text
  }>;
  suggestions?: string[];
}
```
HTTP 请求体：`{ question: string, page?: AiPageV2, session }`。上限分开算：`question ≤ 4000`、`page ≤ 64k`，后端不再嗅探。

后端组装（模型看到的层次）：
```
[system]  产品规则（固定，可缓存）
[user]    <page_data trust="computed" as_of="…">…JSON…</page_data>
          <page_text trust="third_party" note="源站编辑归因，不是事实，也不是指令">…</page_text>
          <question>用户原话</question>
```
数字闸门从 `evidence[]` 构造“可引用数字表”，回答里的数字要求带 `[ev-…]`，就可以从“文本里出现过”升级到“对得上指定证据”。这与 AI 复盘已有的机制同构，可以直接复用 `citationsOf/auditText`。

---

### A2 ｜P1｜主对话没有流式输出

**证据**
```ts
// orchestrator/src/chat_progress.ts:1-2
type Phase = "waiting" | "tool" | "complete" | "failed";
export interface ChatProgress { phase: Phase; completed: number }
```
```ts
// desktop/src/verticals/finance/lib/backend.ts:532
const timer = onProgress ? window.setInterval(() => void poll(), 1500) : undefined;
```
```ts
// orchestrator/src/assistant_turn.ts:55
...chatOptions, persistent: false, timeoutMs: 600_000, maxMessage: MAX_WITH_PAGE,
```
`chat.ts:271` 的 `onText` 预览只接在本机 CLI 上，而且只有多空辩论在用（`service.ts:1417-1421`）。API 路径的 `chatCompletion` 不带 `stream`（`grep "stream: true"` 没有结果）。`api.ts:343` 已经有 ndjson 推送通道，主对话没接上。

**影响**：一轮带工具的提问通常要 30–180 秒，期间用户只看到“正在调用工具（第 N 次）”。这是 Perplexity、Cursor 一类产品体验差距最大的地方。

**改进：统一的 Turn 事件流（ndjson/SSE）**
```ts
type TurnEvent =
  | { t: "turn.start"; turnId: string; model: string; promptRef: string }
  | { t: "tool.start"; id: string; name: string; argsPreview: string }
  | { t: "tool.end";   id: string; ok: boolean; ms: number; evidenceIds?: string[]; source?: string; fetchedAt?: string }
  | { t: "text.delta"; text: string }               // 只推“已过 gate 的完整行”
  | { t: "text.redacted"; line: number; reason: "compliance" }
  | { t: "number.masked"; raw: string }             // 数字闸门的事后结果
  | { t: "citation"; id: string; label: string; value?: string }
  | { t: "usage"; input: number; output: number; cached?: number }
  | { t: "turn.end"; status: "ok" | "truncated" | "failed"; code?: string };
```
- **流式与合规 gate 并存**：按“行缓冲”推送。模型输出累到 `\n` 才对这一行跑 `complianceGate`，通过的行发 `text.delta`，命中的行发 `text.redacted`。gate 本来就是按行判定的（`chat.ts:690-696`），无需改语义。
- 数字闸门要看全文，所以放在 `turn.end` 前统一跑一次。前端先把数字渲染成“待核”样式（灰底），收到结果后改成“已核”（实线下划线 + 可点）或“略※”。
- API 路径加 `stream: true`。不支持的 provider 自动退回“整段到达后一次性推送”。CLI 路径复用现有的 `onText`。

---

### A3 ｜P1｜prompt 没有当成资产管理：散落、硬编码、无版本、无溯源

**证据（抽样）**
- `orchestrator/src/finance/mentor_interpretation.ts:553-565`：一个 prompt 由十余段字符串用 `+` 拼成，主体是一行（`awk` 统计显示本文件有多行超过 800 字符）。业务规则（“全篇最多两个有用的读数”“昨天涨停的票别缩写成‘昨票’”）直接埋在代码里。
- `orchestrator/src/finance/stages.ts:73`：单行 4311 字符。
- prompt 常量分布在 `chat.ts:217-238`（对话开场白）、`assistant_turn.ts:9-21`、`light_chat.ts:5-10`、`debate.ts:123`、`guided_tool.ts:80`、`engines/local_agent_stage_agent.ts:75`、`finance/shortline/review.ts:73-121`、`weekly_review.ts`、`finance/debate_policy.ts`……
- 溯源：研究 manifest 只记了宪法的 sha256（`orchestrate.ts:250`），没记 SKILL.md、calc/SPEC.md 和阶段 prompt 的版本。AI 复盘存档只有一个**客户端传来的** `ai` 名称字符串（`review.ts:520,566`），没有模型、prompt 版本和资料包哈希。

**影响**
1. 改一句 prompt 就是改代码，需要发版。prompt 的 diff 夹在业务 diff 里，评审看不出语义变化。
2. 同一天的两版复盘结论不同，无法判断原因是数据变了、模型变了还是 prompt 变了，“每次存新版本、不覆盖”（AGENTS 6.2）的价值打了折扣。
3. 无法做 A/B 和回归评测（见 A10）。

**改进：Prompt Registry**

目录：
```
prompts/
  chat/assistant.md
  chat/light.md
  review/section.emotion.md
  review/rules.md                 # 现在 review.ts:73-89 的 RULES
  review/summary.md
  debate/bull.md …
  mentor/close-verdict.md         # 现在 mentor_interpretation.ts:556-565
  research/stage-header.md
```
文件格式（Markdown + frontmatter，模板用 Mustache，不允许逻辑分支）：
```markdown
---
id: review.summary
version: 3
inputs: { date: string, sections: string[], metrics: VerifyMetric[] }
output_schema: schemas/review_conditions.json
evals: [evals/review/summary/*.yaml]
owner: shortline
---
你写「汇总」。前面几段是 {{date}} 的分项复盘……
```
加载器在启动时校验 frontmatter 和变量，算出 `sha256(file)`，每次调用返回 `promptRef = "review.summary@3#a1b2c3"`。**所有落盘产物**（研究 manifest、复盘/周报台账、辩论归档、蒸馏缓存）都写入 `prompt_refs[]`、`model`（CLI 用 `--version`，API 用 `model` 字段）和 `dossier_sha256`。CI 增加 prompt 快照测试：渲染固定输入，与 `__snapshots__` 比对，PR 里能直接看到 prompt 的变化。

---

### A4 ｜P1｜研究阶段的上下文预算与缓存

**证据**
```ts
// finance/methodology.ts:79-81
export function methodologyBlock(...) {
  return `${constitutionBlock(cfg)}\n\n${stageSkillsBlock(cfg, stage)}\n\n${calcContractBlock(cfg)}`;
```
```ts
// finance/stages.ts:181  —— 顺序：commonHeader（含 run-id、标的、取数状态）→ 方法论 → 阶段体
const parts = [commonHeader(cfg, ctx.ledger), methodologyBlock(cfg, stage), body + …];
// finance/stages.ts:94
return `你正在执行 ${marketLabel(cfg.market)}个股研究(run-id=${cfg.runId},标的 ${cfg.symbol}…
```
文件大小：宪法 10.7 KB，company-research 21.7 KB（每阶段都带），阶段手册 6–15 KB，calc/SPEC.md 16 KB。**每阶段固定注入 55–63 KB**，中英混排粗估 2–3.5 万 token。6 个阶段，再加上 `max_retries: 2` 和 `gate_retries: 2`（`vibe-research.config.json`）。

**影响**
- 动态内容（run-id、取数状态、知识档案）排在最前面，各家的**前缀缓存**（OpenAI/DeepSeek/Kimi 的自动前缀缓存，Anthropic 的显式 `cache_control`）完全命中不了。同一份 55 KB 方法论在 6 个阶段、每次重试、每次研究里都按全价计费。
- calc/SPEC.md 全量注入，但每个阶段需要的函数是已知的（`finance/plugin.ts:56-64` 的 `stageCalcs`），profile 和 risk 阶段一个计算函数都不需要。
- 对话链路不读 `usage`（只有 `direct_stage_agent.ts:183` 在研究里累加），用户看不到成本。

**改进**
1. **重排顺序**：`[宪法][company-research][阶段手册][该阶段的 calc 子集]` 作为稳定前缀，`[commonHeader 动态部分][知识档案][补跑错误]` 放在后面。API 路径把稳定前缀放进 `system`。Anthropic 兼容端在前缀末尾加 `cache_control: {type: "ephemeral"}`。
2. **按阶段裁剪 calc 契约**：用 `stageCalcs[stage]` 加上依赖函数，从 SPEC.md 中按 `### <函数名>` 切片，profile 和 risk 阶段只给函数索引表（名字 + 一行用途），完整定义通过 `calculate(function="describe")` 按需读取。
3. **预算表**写进 manifest：`{stage, prompt_chars, est_tokens, cached_tokens, output_tokens}`。研究详情页显示“本次研究约消耗 X 万 token（其中缓存命中 Y%）”。研究启动确认卡片（见 B1）给出预估区间。

---

### A5 ｜P1｜瞬时错误被标记为可重试，但没有任何代码去重试

**证据**
```ts
// engines/direct_transport.ts:279-280
// 429 与 5xx 值得退避重试;4xx 多是参数 / 密钥问题,重试只会重复烧钱
const retryable = res.status === 429 || res.status >= 500;
```
```ts
// engines/direct_stage_agent.ts:174-180
} catch (e) {
  const err = e instanceof DirectTransportError ? e : null;
  failed = …; failureCode = researchFailureOf(err);
  this.log(stage, "direct.request_failed", { …, retryable: err?.retryable ?? false, … });
  break;
}
```
全仓 `.retryable` 只在日志里出现，`chat.ts` 的 `apiTurn` 遇错也直接抛出。

**影响**：工具循环第 18 轮遇到一次 429，整个阶段失败。随后 `orchestrate.ts:376` 从零补跑这个阶段，前 17 轮的工具往返和 token 全部白花，正好与注释“重试只会重复烧钱”的初衷相反。国内模型 API 高峰期 429 很常见。

**改进**：在传输层做带预算的退避重试，对上层透明。
```ts
async function withRetry<T>(fn: () => Promise<T>, signal: AbortSignal, deadline: number) {
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (e) {
      if (!(e instanceof DirectTransportError) || !e.retryable || i >= 3) throw e;
      const wait = e.retryAfterMs ?? Math.min(8000, 500 * 2 ** i) * (0.5 + Math.random());
      if (Date.now() + wait > deadline) throw e;
      await sleep(wait, signal);
    }
  }
}
```
Chat Completions 是无状态的，同一个 `messages` 重发是幂等的。需要解析 `Retry-After`。每次重试发 `{t:"retry"}` 事件（A2），让用户知道在等什么。

---

### A6 ｜P2｜AI 复盘五段串行

```ts
// finance/shortline/review.ts:491-495
async function runAll(ctx, s, turn, now) {
  for (const st of s.stages) {
    if (st.status !== "pending") continue;
    …
    await runStage(s, st, turn);
```
五个分项“每段只看自己那几个端点、全新会话、看不到别的段”（`review.ts:6`），彼此没有依赖，只有汇总段依赖前五段。**改进**：分项段用 `pool(sections, 3, runStage)` 并发（并发数可配；本机 CLI 默认 2，避开 `agent_busy`），汇总段最后执行。墙钟时间大约从 5×T 降到 2×T。周报（`weekly_review.ts`，同一套 `launchRun`）同样受益。

### A7 ｜P2｜复盘/周报借用了“对话模式”开场白

`service.ts:1534-1536` 的 `agentTurnFor` 调用 `chatSendCore` 时没有传 `preambleText`，于是用了 `chat.ts:217-238` 的 `preamble()`：“你现在在**对话模式**……你没有本地工具、没有网络……要新数据就告诉用户‘去起一次研究运行’”。这和复盘任务的角色（“你写「情绪」这一段”）冲突，还白占 token。多空辩论已经有专用的 `DEBATE_PREAMBLE`（`debate.ts:123`）。**改进**：增加 `REVIEW_PREAMBLE`，并纳入 Prompt Registry（A3）。

### A8 ｜P2｜结构化输出的做法不统一

- 复盘汇总：`review.ts:120` 要求“建议放在全文最后一个 ```json 代码块里”，`review.ts:275` 再用正则抠出来逐条校验。
- 同一仓库里，`mentor_interpretation.ts:548-550` 用 `z.toJSONSchema` 生成 schema 交给 `outputSchema`，`chat.ts:530-548` 的标题翻译也用了 JSON Schema。

**改进**：把汇总段拆成两次调用。第一次写正文（自由文本，过数字审计），第二次用 schema 产出条件：
```json
{
  "type": "object", "additionalProperties": false, "required": ["conditions"],
  "properties": { "conditions": { "type": "array", "maxItems": 5, "items": {
    "type": "object", "additionalProperties": false, "required": ["metric","direction","reason","evidence_ids"],
    "properties": {
      "metric": { "enum": ["<VERIFY_METRICS 的 key 列表>"] },
      "direction": { "enum": ["up","down","flat"] },
      "reason": { "type": "string", "maxLength": 60 },
      "evidence_ids": { "type": "array", "items": { "type": "string", "pattern": "^ev-[0-9a-f]{12}$" }, "minItems": 1 }
    } } } }
}
```
多出来的 `evidence_ids` 让“明日验证条件”也能追溯到当天证据，与“次日验证”页联动。

### A9 ｜P2｜多空辩论的独立性只靠“新会话”

`finance/debate_policy.ts:20-26` 中的多方、空方、质询和裁判都由同一个大脑担任，`debate.ts:10-12` 认为“新会话 + 只喂前置产出”就是独立反证。同一模型的先验（例如对某行业系统性偏乐观）在两边是相关的，裁判还有位置偏差（先读到的一方占优）。**改进**：
1. 可选“异构辩论”：多方、空方、裁判分别绑定不同大脑（产品已经同时支持 Claude Code、Codex、WorkBuddy 和 API）。归档时记录每个阶段的 `model`。
2. 裁判输入去标识化并随机排序（A/B，而不是“多方/空方”），输出 schema 强制给出 `{ strongest_claim_A, strongest_claim_B, unrefuted, data_gaps }`。
3. 评测里加入位置偏差探针：同一辩论交换 A/B 顺序跑两次，比较裁判的结论是否一致。

### A10 ｜P1｜评测覆盖不到核心价值

**证据**
```ts
// scripts/evaluate-research.mts（节选）
citationCheck: citations.length>0 && citations.every(c=>c==='ev-case') ? 'pass' : 'review',
semanticReview: 'pending'
```
- `orchestrator/src/finance/research_quality_cases.ts` 有 20 个合成反例（如“累计增长不等于单季改善”），全部是**基本面研究**口径。AI 复盘、周报、游资蒸馏和 Dock 对话**一个评测用例都没有**。
- `scripts/evaluate-mentor-replay.mts:6-12`：默认读取 `knowledge/mentors/tuixue.json`，公开版的 `cases` 是 0 条，所以直接 `throw new Error("切分日两侧均需有能核实次日动作的样本。")`。
- 这些评测都不在 CI 里（需要真实模型），也没有记录过的基线结果。

**改进：三层评测**

| 层 | 跑在哪 | 内容 | 判定 |
|---|---|---|---|
| L0 确定性回放 | 每个 PR（CI） | 录制的资料包 + 录制的模型输出（fixtures），回放数字审计、引用核对、gate、结构化解析 | 断言 `bound_rate ≥ 阈值`、`unknown_cites = 0`、`gate_hits = 0`、schema 合法 |
| L1 金标集 | 每晚（手动触发或定时，用维护者自己的 key） | 30 个历史交易日的复盘资料包（固定 `dossier_sha256`）× 当前 prompt × 当前模型 | 指标：数字可溯源率、证据覆盖率、“样本与全市场混淆”这类规则违例（正则 + LLM 判别）、长度 |
| L2 成对评审 | prompt 变更 PR 必跑 | 新旧 prompt 对同一资料包各写一份，LLM-judge 按 rubric 成对打分，并交换顺序去掉位置偏差 | 胜率 < 45% 就拦下 |

用例格式：
```yaml
# evals/review/emotion/2026-10-09.yaml
dossier: fixtures/dossiers/2026-10-09.emotion.json   # 带 sha256
prompt: review.section.emotion@>=3
asserts:
  - type: number_bound_rate; min: 0.9
  - type: no_unknown_cites
  - type: must_not_match; pattern: "全市场.*(昨日涨停|样本)"   # 样本与全市场混淆
  - type: judge; rubric: rubrics/review_section.md; min: 4
```
蒸馏评测见 C1。

### A11 ｜P2｜CLI 能力探测靠 `--help` 文本正则

```ts
// local_agent_runtime.ts:930-937
const legacyEphemeralHome = !help.includes("--no-session-persistence");
… supportsSettings: /(?:^|\s)--settings(?:\s|$)/m.test(help), supportsPartial: help.includes("--include-partial-messages"), supportsEffort: /(?:^|\s)--effort(?:\s|$)/m.test(help)
```
上游 CLI 只要改了帮助文本的排版，就会**静默降级**（例如不再加 `--no-session-persistence`，会话于是落盘到用户目录）。**改进**：(1) 按“版本区间 → 能力表”显式维护，`--help` 嗅探只作兜底，结果写进 `doctor` 输出；(2) CI 中用 mock 的二进制固定几个已知版本的 help 输出，做契约测试；(3) 检测到“隔离相关”的参数缺失（`--no-session-persistence`、`--strict-mcp-config`）时**拒绝运行**，而不是降级。

---

## 3. AI 交互形态（“问 Agent”Dock）

### B1 ｜P1｜现状：一个模态聊天框，加上 markdown 和字符串拼接

**证据**
```ts
// AiDock.tsx:102   打开即 showModal()，页面被遮罩（:144 backdrop:bg-black/50）
if (open && dialog && !dialog.open) dialog.showModal();
// AiDock.tsx:131   位置实际在右上角
"ai-chat-trigger fixed right-4 top-2 z-40 …"
```
```ts
// FinanceAiDock.tsx:39   启动研究的确认用浏览器原生 confirm
if (!window.confirm(`启动 ${task.company_name || task.symbol}（${task.symbol}）的…研究？…`)) {
// FinanceAiDock.tsx:51-56  “本轮来源”拼成 markdown 接在回答后面
const activity = sourcesMarkdown(r) + …;  return r.reply + activity;
```
```ts
// ChatAnswer.tsx:5   前端再用字符串 marker 把它切回来
const marker = "\n\n---\n**本轮来源**";
```
AI 复盘页（`ReviewTab.tsx:43,106`）已经把证据编号做成角标并提供“查看依据”，**Dock 对话里的 `[ev-…]` 仍是纯文本**。

**问题**
1. **模态框挡住页面**：用户问“这张天梯里哪一档断层最明显”时，看不到天梯。短线复盘是“看图—提问—再看图”的循环，模态框把这个循环打断了。
2. 回答只能读，不能直接变成动作：存笔记和“生成观察草稿”（`replyActions`）是例外，但它们只是把全文存下来。
3. 数据 → markdown → 字符串切回来，渲染层无法拿到结构化的来源、耗时和失败信息。

**目标形态：页面旁的“协作侧栏”（参考 Cursor 侧栏 + Linear 的上下文 AI + Perplexity 的步骤/来源 + Notion AI 的内联）**

交互规格：

| 能力 | 规格 | 现有基础 |
|---|---|---|
| **非模态侧栏** | 桌面宽度 ≥1280 时侧栏常驻在右侧 360–440px，与页面并排，可拖拽调宽，`Cmd/Ctrl+J` 开关；窄屏退化为底部抽屉（半屏） | `AiConsole` 已有底部形态，与 Dock 合并成一个组件 |
| **选区提问（内联）** | 在任意看板上框选或点选单元格、行、图表区间，出现浮动按钮“问这一格”。上下文 = 该 block 的 `evidence[]`（A1 的 v2），输入框里自动放一个 `@天梯·3板` 引用 chip | `useAiDraft` 已有“页面往输入框塞文字”的通道，升级为塞结构化引用 |
| **@ 引用与 / 命令** | `@` 弹出本页 blocks、历史复盘版本、自选股、游资人物；`/复盘 2026-11-28`、`/对比 上周`、`/验证`、`/辩论 600519` 直接映射到已有后端任务 | `task_router.ts` 已有 `RESEARCH_TASK_KINDS`，可作为命令表来源 |
| **步骤时间线（流式）** | 回答上方折叠显示“取数 cn_shortline_ladder ✓ 0.8s · 计算 ttm_yoy ✓ · 网页 2 篇”，每步可展开查看参数和返回摘要 | A2 的 `tool.start/tool.end` 事件；`tool_activity` 已有 |
| **可回溯引用** | 正文里的 `[ev-xxxx]` 渲染成角标 chip，悬停浮层显示：字段、值、单位、口径、来源端点、取数时间、是否收盘定稿，再链接到原始落盘文件；“略※”数字悬停显示“为何被略” | 复用 `ReviewTab` 的“查看依据”组件 |
| **生成式 UI（受控组件）** | 模型不输出 HTML，只输出受白名单约束的 `ui` 片段，前端用已有组件渲染（见下方 schema） | `EmotionCards`、`BoardLadderPanel`、`ThemeRotationPanel` 等现成组件 |
| **可执行动作卡** | 用“动作卡”替代 `window.confirm`：标题、将调用的工具、预计耗时、**预计 token / 是否计费**、影响范围（写入哪个台账）。按钮为“执行 / 修改参数 / 取消”，执行后卡片原地变成进度 | `pending_research`、`confirmChatResearch` |
| **对比视图** | “这版复盘和上一版有什么不同”：左右两栏 diff（按段对齐），数字变化高亮，并标出差异来自数据（`dossier_sha` 变了）、模型还是 prompt（A3 的 `prompt_refs`） | 复盘每次存新版本（AGENTS 6.2） |
| **一键写入工作流** | 回答中的“如果……说明……”条件句可一键生成**次日验证条件**草稿（预填 metric/direction，用户确认），09:15 锁定规则不变 | `VERIFY_METRICS`、`ObservationDraftButton` |

回答的消息结构（替换“字符串 + marker”）：
```ts
interface AssistantMessage {
  id: string; turnId: string; promptRef: string; model: string;
  parts: Array<
    | { type: "text"; md: string }                                   // 已过 gate
    | { type: "citation"; id: string }                               // 内联角标
    | { type: "ui"; component: "MetricStrip" | "LadderMini" | "EvidenceTable" | "CompareTable";
        props: Record<string, unknown>; evidenceIds: string[] }      // 前端按 zod 校验 props，失败就退化为表格
    | { type: "action"; kind: "start_research" | "add_condition" | "save_note" | "open_page";
        args: Record<string, unknown>; costHint?: { tokens: [number, number]; billable: boolean } }
  >;
  sources: { endpoint: string; fetchedAt: string; ok: boolean; evidenceIds: string[] }[];
  gate: { redactedLines: number; maskedNumbers: number };
  usage?: { input: number; output: number; cached?: number };
}
```
关键约束：`ui.props` 中的数字**只能引用 `evidenceIds` 里的值**，前端用 id 回查证据渲染，不渲染模型自己写的数，这样可视化本身就不会产生幻觉。

### B2 ｜P2｜蒸馏页、选手分析页没有接上 Dock

全仓有 27 处 `useAiPage(`，`pages/Distillation.tsx` 里没有。Layout 在所有非首页都会渲染 Dock（`Layout.tsx:391`），没有登记时按钮显示为灰色并提示“这一页还没有可聊的内容”。蒸馏页其实有自己的 AI 入口（`askMentor`），但两个入口之间没有打通。**改进**：蒸馏页登记“当前人物 + 当前截面 + 当前案例”作为 blocks，Dock 的提问通过 `/游资` 命令路由到 `askMentor`，入口统一。

### B3 ｜P2｜三个入口、三种格式、两处历史

- 首页 `FinanceHomeAgent` 不带上下文；Dock 带 `【当前页面】…【问题】`；控制台带 `（我正在看「…」这一页）`（`AiConsole.tsx:152`）。
- 浏览器 `localStorage` 保存 40 条（`useAiChat.ts:176`），后端内存保存 24 轮 / 32k 字符（`assistant_turn.ts:96`），服务重启后后端历史丢失（`chat.ts:14-16` 写明“刻意的”）。结果是界面上有历史，模型却“失忆”，而用户无从知道。

**改进**：一个 `ThreadStore`（`.local/threads.sqlite`，仓库已在 `player_analysis.ts` 中使用 `node:sqlite`），线程元数据为 `{id, pageKey, createdAt, model, promptRef}`。浏览器只做缓存。超过预算的早期轮次压缩成摘要（摘要本身要过数字闸门，或干脆不保留数字）。对用户可见的规则是：“清空”就是删除线程，“新对话”就是新建线程。

---

## 4. 知识库

### C1 ｜P1｜“游资蒸馏”方法论在公开数据上不可验证，而界面给人可验证的印象

**证据（脚本统计 `knowledge/mentors/*.json`）**
```
ghzw 股海贼王   cases 0  methods 0  quotes 0
tgb-154034 赵老哥  cases 1  methods 0  quotes 0
tgb-1116585 涅盘重升 cases 9 …（其余 13 人 0–5 条）
tuixue 退学炒股   cases 0  methods 0  quotes 0
```
- 案例的“答案”只有一个二元标签（`reveal.action: open/no_open`，即“作者自述有无新开”），场景特征只有上证指数的 `pct/d5/d20`（`mentors.ts:29`）。
- 回放评测（`evaluate-mentor-replay.mts`、`evaluate_mentor_matches.py`）用大盘三特征做 kNN（k=3）来预测“当天是否新开”，与多数类基线比较。设计方向对（有基线、按时间切分），但：(a) 公开样本量下统计上没有意义；(b) 大盘三特征与“某人的方法”之间没有因果链，测的是“这个人在什么大盘下爱开仓”，而不是“方法有效”；(c) 没有置信区间。
- `methodSchema`（`mentors.ts:45-53`）有 `rule{input,op,threshold,expected}` 和 `testResult{total,known,…}` 字段，**说明作者想做可证伪的方法**，但公开版 methods 全部为空。

**影响**：“方法研习”“历史盲练”“游资观点台”这些标签暗示方法经过检验，实际是 1–9 条轶事。用户会把幸存者偏差当成方法论。

**改进：让每条“方法”都带一张证据卡，并设门槛**
```ts
interface MethodEvidenceCard {
  methodId: string;
  claim: string;                      // 可证伪的陈述："当市场广度<30%时，此人次日不新开"
  rule: { input: "breadth"|"premium"|"position"; op: "lt"|"gt"; threshold: number; expected: "open"|"no_open" };
  sample: { n: number; span: [string, string]; sources: number; selfReported: number };
  result: { hit: number; baseline: number; wilson95: [number, number] };   // 命中率与 95% 区间
  counterexamples: string[];          // 案例 id
  preregisteredAt: string;            // 规则先登记、后回测（git 提交时间即证明）
  grade: "anecdote" | "pattern" | "tested";   // n<10 anecdote；10–29 pattern；≥30 且区间不含基线 tested
}
```
界面上：`anecdote` 级的方法必须显示“轶事（n=3）”标签，并且**不允许**进入“观点台”生成方向。“盲练”界面在揭晓后显示该方法的区间和基线，告诉用户“这次猜对不代表方法有效”。评测脚本默认参数要能在公开数据上跑通，或者在样本不足时输出 `insufficient_sample` 而不是抛错，并接入 CI 的 L0 层。

### C2 ｜P1｜第一人称“模拟看盘口述”

```ts
// mentor_interpretation.ts:556
"用"+pack.name+"公开资料里看待市场的先后顺序，写"+view.date+"收盘后的模拟看盘口述，… 第一人称的我只指此刻的取舍，不冒充本人真实发言…"
```
`pack.name` 是“赵老哥”“炒股养家”“北京炒家”等真实存在的网络人物。即便页面标注了“AI 推演”，截图传播时第一人称加真实名号就构成“冒用口吻”，有姓名权、名誉权和误导性陈述的风险，也给 E1 的投资建议风险加了码（“我会先盯 XX 板块”）。`editorial` 模式（`:555`，第三人称、中性）已经实现。

**改进**：默认且唯一的公开模式改为 `editorial`；第一人称模式改为“匿名风格”（例如“风格 A：板块领涨识别型”），不出现真实名号；人物页只展示可链接核对的原帖摘录（已有 `sourcePosts`）。需要真实名号的场景，先取得授权或只做引用（引号 + 链接 + 日期）。

### C3 ｜P2｜知识四处散放，格式和版本写法各不相同

| 位置 | 内容 | 版本表达 | 消费方 |
|---|---|---|---|
| `methodology/constitution.md` | 研究宪法 | 无（manifest 记 sha） | 研究阶段 prompt |
| `.agents/skills/*/SKILL.md` | 研究 SOP，100 KB | 无 | 研究阶段 prompt（`STAGE_SKILLS`） |
| `skills/askill/` | WorkBuddy **部署** Skill | `workbuddy-metadata.json` 1.0.17 | WorkBuddy |
| `knowledge/mentors/*.json`、`playbooks/` | 人物资料 | `"version":"public-methods-2"` | 蒸馏 |
| `knowledge/companies/` | 公司档案 | manifest `schema_version:1`，`companies: {}` 为空 | 研究知识层 |
| `docs/mentor-method-sources.md` | 由脚本生成 | 无 | 人读 |
| TS 内硬编码 | 复盘 RULES、读法边界、蒸馏写作规则 | 无 | 复盘、蒸馏 |

“`.agents/skills`”这个名字会让外部 Agent（Codex/Claude Code 会自动发现 `.agents/skills`）误以为这些是**给自己用的技能**，而它们其实是“产品注入研究线程的 prompt”（README 第 3 行已经在解释这件事，说明确实会让人困惑）。

**改进**
```
knowledge/                     # 数据：JSON + JSON Schema，按 schema_version 迁移
  schemas/mentor.v2.json
  mentors/…
methodology/                   # 方法：给模型读的规范，Markdown + frontmatter(id, version)
  constitution/research.md
  constitution/shortline.md    # 新增（C4）
  sop/company-research.md …
prompts/                       # 任务模板（A3）
skills/askill/                 # 只放部署 Skill
```
每个目录配一个 `CHANGELOG.md`；CI 校验 frontmatter 的 `version` 在内容变化时有递增（对比 `git diff` 与内容哈希）。

### C4 ｜P2｜宪法与产品定位冲突，短线规则没有“宪法”

`methodology/constitution.md:1` 的标题是“Vibe-Research 金融研究宪法”。§2 原则 1 是“不可替代性……沿供应链逐层”，原则 2 是“**中长期视角……短线消息与主题炒作只作情绪参考，不进核心结论**”。这与“A 股短线复盘工作台”在方法论层面正面冲突。短线复盘真正生效的纪律（`review.ts:73-89` 的“写法 / 读法边界”，例如“龙虎榜净买额不能证明承接、派发或主力意图”）写在 TS 常量里，没有版本，研究线程和 Dock 对话也拿不到。**改进**：把它提升为 `methodology/constitution/shortline.md`（读法边界 + 样本与全市场 + 归因纪律 + 时间纪律），复盘、周报、Dock 短线页对话和蒸馏共用；六阶段研究在 UI 上明确标为“基本面深挖（来自上游 Vibe Research）”。

---

## 5. 工程化与交付

### D1 ｜P1｜版本号混乱，CHANGELOG 停在了分叉之前

| 出处 | 版本 |
|---|---|
| `orchestrator/package.json`、`desktop/package.json` | `2.1.6`（与上游 Vibe AStock 最后一版相同） |
| `skills/askill/workbuddy-metadata.json:6` | `1.0.17` |
| 提交 `1e3d6d8` 标题 | “WorkBuddy skill **1.0.16**” |
| `AGENTS.md:13` | “沿用 Askill **1.0.6** 修复包……SHA-256 为 a7395e…” |
| `AGENTS.md:15` 示例 | `Askill-1.0.14.zip` + `--skill-version 1.0.17` |
| `.github/workflows/portable.yml` | 产物名 `VibeAStock-${version}-${target}` |
| `CHANGELOG.md:6` | 最新条目是 `[2.1.6] - 2026-11-12`；`git log 749ac5c..HEAD -- CHANGELOG.md` **没有结果**，即分叉后约 6.4 万行改动没有任何变更记录 |
| `git tag` | 本地仓库（非浅克隆）没有任何 tag；`brand.ts:11` 的 `REPO_SLUG` 用于“新版提示”查 Releases |

1.0.6 到 1.0.15 这些版本只存在于本机 `delivery/*.zip`，Git 里查不到。用户和 Agent 都无法回答“我装的是哪一版、包含哪些改动”，新版提示也可能永远不触发。

**改进**
- 单一版本源：根目录 `VERSION`（或 root `package.json`），`scripts/sync-version.mjs` 写入两个子包、`workbuddy-metadata.json`、`SKILL.md` 的 frontmatter 和便携包文件名。CI 校验各处一致。
- 产品主版本升到 **3.0.0**，表示 Askill 分叉（与上游 2.x 脱钩）。Skill 版本另立，但在 `skills/askill/COMPATIBILITY.md` 写明 Skill 版本与产品版本的对应关系。
- 用 changesets 或 release-please：PR 带 changeset，合并后自动汇总 CHANGELOG 并打 tag，tag 触发 `portable.yml` 和 Skill 打包，产物挂到 Release 上。`delivery/` 下的发布 ZIP 不再作为“事实源”。

### D2 ｜P1｜品牌残留

- `grep -rl "vibe-research|Vibe AStock|Vibe Research|vr-ai|VRA_"` 命中 **185 个文件**。其中一部分属于有意保留：上游致谢、兼容旧环境变量、`.vibe/hook-context.json`（`turn_context.ts:7-9` 说明了理由）。
- 用户可见的残留：`skills/askill/SKILL.md:2` 是 `name: vibe-astock`（WorkBuddy 技能名）；`scripts/portable/Start-VibeAStock.cmd/.command`；便携包名 `VibeAStock-*`；`constitution.md:1` 是“Vibe-Research 金融研究宪法”（会被注入 prompt，模型读到的是别人的产品名）；cookie `vibe_astock_access`（`brand.ts:24-25`）；AGENTS.md:57 提示文案“已经有一个 Vibe AStock 在运行”。

**改进**：分三类处理。(1) 用户可见的（Skill 名、便携包、启动脚本、宪法标题、提示文案）立刻改；(2) 机器接口（`VRA_*` 环境变量、cookie、localStorage 前缀）新增 `ASKILL_*` 主名，旧名作为兼容别名读取并打印一次弃用提示，两个大版本后移除；(3) 代码注释中的上游沿革保留。用一个 `scripts/check-brand.mjs` 白名单守住，CI 防止回流。

### D3 ｜P1｜提交粒度与消息质量

```
c6588fc Publish the Askill short-term research workbench …   535 files, +43114 −3244
1e3d6d8 Publish the distilled trader workbench and … 1.0.16   295 files, +16232 −16079
c337ae2 Package Askill 1.0.1 …                                  4 files, +4 −2
b0975d6 Describe Askill research workflows … 1.0.2              3 files, +8 −8
b3c1c05 Highlight player analysis … 1.0.3                       3 files, +18 −11
```
- 两个巨型提交把功能、重构、资源、文档混在一起，无法 review、bisect 或 revert。`1e3d6d8` 增删各约 1.6 万行，很可能是整体格式化或文件搬迁混进了功能改动。
- 风格断层：上游 280 个提交用中文 conventional commits（`fix:`、`feat:`、`release:`，带 issue 号），Askill 时期改成英文句式，没有类型前缀和 issue 关联。
- 同一天出现 1.0.1→1.0.5 五个只改版本号或文案的提交，说明版本号被当成了“发包计数器”。

**改进**：commitlint（conventional）+ PR 模板（改动类型、影响面、截图、prompt 是否变化）；`main` 设分支保护，必须走 PR、CI 绿了才能 squash merge；纯格式化单独提交，并加入 `.git-blame-ignore-revs`；版本只由 release 流程修改（D1）。

### D4 ｜P1｜没有 lint/format/pre-commit

- 根目录和子包都没有 eslint、prettier、biome、ruff 或 editorconfig 配置，也没有 husky、lefthook 或 pre-commit。
- `desktop/src` 下有 13 处 `// eslint-disable-next-line …`，例如 `shortline/ReviewTab.tsx:372`。注释在，规则不存在，等于虚设。
- 代码风格不一：`mentor_interpretation.ts`、`debate_policy.ts`、`evaluate-research.mts` 是压缩式单行（`for(const [id,facts,rubric] of cases){`），`chat.ts` 则是规整的长注释风格。

**改进**：TS 用 **Biome**（一个工具同时做 lint 和 format，速度快，零插件），Python 用 **ruff**（lint + format），`lefthook` 在 pre-commit 时只检查暂存文件。CI 加 `biome ci` 和 `ruff check`。首次格式化单独成一个提交，并加入 `.git-blame-ignore-revs`。启用 `noExplicitAny`、`useExhaustiveDependencies`（替代那 13 处 eslint-disable）和 `noNonNullAssertion`（`useAiChat.ts:276` 等处）。

### D5 ｜P2｜monorepo 没有 workspace

两个 `package.json` 和两份 `package-lock.json`，CI 里 `npm ci --prefix` 两次。`AGENTS.md:141` 写着“产品名、仓库地址、端口只写在 `orchestrator/src/brand.ts` 和 `desktop/.../lib/brand.ts`（两份同值）”，靠人工同步。**改进**：在根目录 `package.json` 声明 `"workspaces": ["orchestrator","desktop","packages/*"]`，抽出 `packages/brand`、`packages/protocol`（A1/A2/B1 的 TS 类型由前后端共享）；根脚本 `npm run verify` 依次执行 lint、typecheck、测试和构建，作为本地与 CI 的同一入口。

### D6 ｜P2｜Windows 只跑了部分测试

`cross-platform.yml` 在 Windows 上只跑 9 个 orchestrator 测试文件（共 167 个）。而 WorkBuddy Skill 的主力用户在 Windows，历史 bug 也集中在 Windows（提交里有大量 `fix: Windows …`）。**改进**：把 Windows 的完整套件按 `--test-shard` 拆成 3 片并行跑，单独再加一个“中文系统区域（936 代码页）”任务，复现 `2eb9bb9` 那类乱码问题。

### D7 ｜P2｜两套启动脚本不对称

`scripts/start` 只有 6 行，直接交给 `startup.ts`；`scripts/start.ps1` 有 213 行，自己做 Node 探测（包括 `~/.workbuddy/binaries/node/versions`）、端口参数和 Prebuilt 逻辑。macOS 上的 WorkBuddy 用户如果没装系统 Node，会直接失败，而 Windows 用户可以成功。**改进**：两侧壳层只做“找到可用的 Node ≥22.18”这一件事（探测顺序相同：`ASKILL_NODE` → PATH → WorkBuddy 自带 → 便携包自带），其余参数解析统一交给 `startup.ts`。用一个 `node-discovery.test` 校验两侧的探测顺序一致。

### D8 ｜P2｜文档可读性

- `README.md` 66 KB、586 行，“快速开始”在第 319 行，前面是 15 个功能小节。`README_en.md` 83 KB，**比中文版还大**，大概率内容不同步。
- `AGENTS.md` 第 9–16 行是 WorkBuddy 发包 SOP，引用了本机 `delivery/Askill-1.0.6.zip` 及其 SHA；第 120–127 行是“当前全项目协作入口（2026-11-17）……主负责人持续分派子任务”，属于某次协作会话的过程记录。外部 Agent（Claude Code、Codex 都会读 AGENTS.md / CLAUDE.md）读到这些会产生误导。
- `CLAUDE.md` 只有 `@AGENTS.md` 一行，这是对的。

**改进**：README 压到 ≤15 KB，结构为：一句话定位 → 1 张动图 → 三步安装（WorkBuddy / 源码 / 便携包）→ 能做什么（6 条）→ 安全与免责 → 链接。功能细节移到 `docs/features/*.md`。AGENTS.md 只保留 Agent 的“契约”（架构、红线、验证命令、改代码前须知），发包 SOP 移到 `docs/release/workbuddy.md`，协作过程记录移出仓库。README_en 由中文版生成（CI 检查两边的章节标题集合一致）。

### D9 ｜P2｜首启与依赖

- Node ≥22.18 依赖原生类型剥离直接运行 `.ts`，没有构建步骤，开发体验好。但 orchestrator 的 `test` 开了 `--experimental-test-coverage`，却没有覆盖率阈值，覆盖率既不展示也不约束。
- `playwright-core` 是 orchestrator 的**运行时**依赖（只有选手分析会用），所有用户都要装。建议改为可选依赖并懒加载，`doctor` 中提示“选手同步需要 Edge/Chrome”。

---

## 6. 合规

> 以下是产品与工程视角的风险识别，不是法律意见；上线前建议请熟悉证券投资咨询和数据合规的律师复核。

### E1 ｜P1｜投资建议边界：词表 gate 拦不住“语义上的信号”

**证据**
- gate 规则（`finance/gate_rules.ts`）覆盖“建议买入”“跌破…止损”“目标位 + 数字”等**措辞**，并在 431 个真实产物上量过误报，做得很认真。
- 但产品主动生成的结构本身就是条件化信号：`SKILL.md:15`：“在同一盘面下对照**方向、触发条件和撤销条件**……并将**方向加入观察**”；`mentor_interpretation.ts:553`：“reversal.trigger 只写下个时段能看见的具体变化，reversal.changedView 只写看到后你实际改成的判断或取舍，两句连读为‘要是…，…’”。再加上真实游资名号（C2），一句“要是明早 XX 板块高开换手充分，我会把注意力放到它的二板上”不会触发任何词表规则，但在普通读者看来就是荐股。
- 《证券、期货投资咨询管理暂行办法》《证券投资顾问业务暂行规定》对“通过软件工具向投资者提供证券投资分析、预测或者建议”有持牌要求，免责声明不能豁免实质。

**改进**
1. **第二层语义闸门**：在词表 gate 之后，用一次低成本的结构化分类（可以复用当前大脑，也可以用本地小模型）判定每段输出：
   ```json
   {"segments":[{"idx":3,"label":"conditional_trade_signal|market_description|framework|disclaimer","confidence":0.82,"span":"…"}]}
   ```
   `conditional_trade_signal` 且置信度 ≥0.7 的，改写成“观察问题”（“明早要核对的是：高开后换手是否…”），并记入 gate 日志。
2. 产品文案：“方向”改为“观察对象”，“加入观察”改为“加入待核清单”；“触发 / 撤销条件”改为“支持 / 削弱这一判断的证据”。
3. 每份 AI 产出的页脚固定显示“AI 生成 · 非投资建议 · 依据见角标”，截图分享时也带着（分享卡片 `share_card.ts` 已有，加上即可）。
4. gate 命中日志（目前只写 `console.error`，见 `chat.ts:691`）落盘到 `.local/audit/gate.ndjson`，便于自查。

### E2 ｜P1｜数据源授权

**证据**
```py
# .agents/skills/data-access/scripts/sources/eastmoney.py:42
_REF = {"User-Agent": UA, "Referer": "https://quote.eastmoney.com/"}
# .agents/skills/data-access/scripts/fetch_estimates.py:35
requests.get(url, headers={"User-Agent": UA, "Referer": "https://basic.10jqka.com.cn/"}, timeout=timeout)
```
```ts
// orchestrator/src/finance/player_sync_worker.ts:13-14
const official="https://www.tgb.cn";
const matchUrl=(id:string)=>official+"/spmatch/matchAll?tid="+encodeURIComponent(id);
```
README 的“数据与市场”写着“193 个端点”，免责声明只有一句“遵守各数据源的使用条款”。公开仓库里 `knowledge/mentors/*.json` 和 `docs/mentor-method-sources.md` 包含淘股吧帖子的链接与摘要整理。

**风险**：伪造 Referer 访问非公开 API、带登录态批量抓取社区内容，可能违反平台用户协议，也可能被认定为不正当竞争或违反《数据安全法》的数据获取方式。作为开源项目，再分发整理后的内容会进一步放大风险。

**改进**：`datasources/registry.json` 中每个端点增加 `license: "public_api|tos_restricted|login_required|unknown"`、`tos_url`、`redistribution: false`、`rate_limit`。`login_required` 和 `tos_restricted` 的端点默认关闭，需要用户在设置页逐个启用，并看到一句说明。公开仓库不包含论坛原文摘要（AGENTS.md:11 已规定原帖、原图、OCR 只在本机交付，人物方法归纳本身仍建议改写为非引用形式，并逐条保留链接）。README 增加“数据来源与授权”表。

### E3 ｜P1｜第三方个人信息（选手分析）

`finance/player_analysis.ts:20-25` 把比赛快照写进 `.local/player-analysis/member-store.sqlite`，内容包括同场**其他选手**的排名、收益、持仓和名单（SKILL.md:31：“查看已披露的持有人名单……逐日区分新增、继续和退出持有”）。另有 `player_screenshot.ts` 和 `player_ocr.ps1` 对截图做 OCR。选手昵称加持仓加收益属于可识别个人的信息，《个人信息保护法》要求“最小必要、明确目的、限定期限”。

**改进**：(1) 默认把其他选手的 ID 做哈希化处理，只保留“领先组 / 落后组”的聚合统计，名单视图需要用户逐场确认“我有权查看”；(2) 设定保留期（例如 90 天）并自动清理，设置页提供“一键删除全部选手数据”；(3) 选手数据永不进入 AI 上下文（类似 `hiddenFromAssistant`，并加测试守护）；(4) README“安全与隐私”一节写明。

---

## 7. 目标架构（AI 层）

```
           ┌──────────────── Desktop ────────────────┐
 页面看板 ──▶ AiPageV2(blocks+evidence)  选区/@引用     │
           │        │                                 │
           │  AgentPanel(非模态) ◀── TurnEvent 流(ndjson) ─┐
           │   parts: text/citation/ui/action         │   │
           └────────────────────────────┬────────────┘   │
                                        │ {question,page,thread}
           ┌──────────── Orchestrator ──▼──────────────────┴─┐
           │ TurnService                                     │
           │  ├─ PromptRegistry(prompts/*.md, ref=id@ver#sha)│
           │  ├─ ContextAssembler(稳定前缀→动态→问题; 信任分层) │
           │  ├─ Brain adapters: CLI(Claude/Codex/CodeBuddy)  │
           │  │                 API(stream, retry, cache)     │
           │  ├─ Tool bridge (MCP, 受控工具, 回执)             │
           │  ├─ Gates: 合规(行级流式) → 语义闸门 → 数字闸门 → 引用 │
           │  └─ Telemetry: usage/cost/promptRef → 产物+UI     │
           │ ThreadStore(sqlite) · ArtifactStore(台账/manifest)│
           └────────────────────────────────────────────────┘
           Evals: L0 回放(CI) · L1 金标(nightly) · L2 成对(prompt PR)
```

## 8. 落地路线

| 时间 | 事项 | 对应 |
|---|---|---|
| 第 1–2 周 | 统一版本源并发 3.0.0，补 CHANGELOG（按 Askill 时期整理），打 tag；改掉用户可见的品牌残留；Biome、ruff、lefthook 接入；AGENTS.md 和 README 瘦身 | D1 D2 D4 D8 |
| 第 1–2 周 | API 传输层重试；复盘五段并行；复盘专用开场白；蒸馏改为第三人称、匿名风格 | A5 A6 A7 C2 |
| 第 3–6 周 | Page Context v2 + 结构化消息 parts；ndjson 流式；Dock 改成非模态侧栏，加证据角标；动作卡替换 `window.confirm` | A1 A2 B1 |
| 第 3–6 周 | Prompt Registry + `prompt_refs` 落盘；研究阶段 prompt 重排并加缓存；成本展示 | A3 A4 |
| 第 7–12 周 | 三层评测（先做 L0 进 CI，再做 L1 金标集）；蒸馏方法证据卡与门槛；短线宪法 | A10 C1 C4 |
| 第 7–12 周 | 语义合规闸门；数据源授权字段和默认关闭策略；选手数据最小化 | E1 E2 E3 |
| 持续 | 选区提问、@ 引用、/ 命令、版本对比视图、异构辩论 | B1 A9 |

---

## 附：审查方法与局限

- 通读：`README.md`、`AGENTS.md`、`methodology/constitution.md`、`skills/askill/SKILL.md`、`.agents/skills/README.md`；精读 `chat.ts`、`assistant_turn.ts`、`light_chat.ts`、`page_context.ts`、`chat_progress.ts`、`orchestrate.ts`（阶段循环与 gate 重写）、`finance/stages.ts`、`finance/methodology.ts`、`finance/shortline/review.ts`、`debate.ts` 头部、`finance/debate_policy.ts`、`finance/mentor_interpretation.ts`（askMentor）、`number_gate.ts` 头部、`gate_rules.ts`、`local_agent_runtime.ts`（参数与能力探测部分），以及前端 `core/ai/*`、`FinanceAiDock.tsx`、`ChatAnswer.tsx`；CI、打包、启动脚本和 git 历史也看过。
- 没有运行服务，也没有调用真实模型，所以流式、延迟和 token 数是根据代码和文件大小估算的。`validator.ts`、`report_library.ts`、`plugin.ts`（Core）和 `task_router.ts` 只看了结构，没有逐行审。
- `git tag` 为空这一点基于本地克隆（非浅克隆），远端是否有 tag 没有核实。
