# 「模式」升为一级：前端与删旧功能（mode-top-level）

依据 `docs/handoff/mode-ia-proposal.md`（仓库主人已批准）。战法库「今日入选」、补读数、空间龙头预设、mode-studio.json 迁移由另一条线做（`tactics/Detail.tsx`、`backtest/`、`orchestrator/src/finance/tactics*.ts`、`tactic_migrate.ts`），这里没动。

## 最终导航树

```
今日      盯盘 /watch · 市场资讯 /intel · 随身看板 /companion
复盘      盘面 · 题材 · AI 解读 · 历史与统计
模式      我的模式 /modes（activePaths /modes/mode-report）
          战法库 /modes/tactics（activePaths /modes/report、/candidates）
          AI 回测 /backtest（原「历史验证」）
个股      个股 /workbench
研究      产业链 /sectors · 资料库 /my-reports
人物      游资 · 选手
我的      我的股票 · 交易日志 · 观察计划 · 事件日历
设置（底部）
```

- 一级图标 `Swords`（我的模式同），战法库 `Library`，AI 回测 `Activity`；都是已有的 NavIcon。
- 手机底部 Tab：今日 · 复盘 · 模式（/modes）· 个股 · 我的；人物进侧栏抽屉。
- 页顶「模式研究 / 条件筛选 / 历史验证 / 观察计划」那排子导航删了（`components/WorkspaceNavigation.tsx` 只剩个股回跳和资料库两种）；页内「战法 / 模式 / 观察」分段删了。

## ⌘K（lib/commandItems.ts）

- 拼音：我的模式 `wdms ms msyj moshi 模式研究…`；战法库 `zfk zhanfa tjsx 条件筛选 jdzf 经典战法…`；AI 回测 `aihc huice hc lsyz lssy 历史验证`。
- 直达项「条件筛选」删了，换成「新建战法」→ `/modes/tactics?new=1`（`xjzf`）。

## 旧地址对照

| 旧 | 新 |
|---|---|
| `/modes?view=watch\|rules\|patterns`、带 `run` / `mode` / `version` | `/modes`（`m` 保留） |
| `/modes?view=modes` | `/modes` |
| `/modes?view=tactics`、带 `tactic` / `preset` / `lib` | `/modes/tactics`，参数照带 |
| `/modes?pattern=leader` | `/modes/tactics?preset=space_leader&lib=preset` |
| `/modes?pattern=first_board` / `weak_to_strong` | 同名预设 |
| `/candidates`（含 `?rule=` 等） | `/modes/tactics?new=1`（只带 `date`），战法库收到 `new=1` 打开新建编辑器后把 `new` 去掉 |
| `/modes/report`（无 runId） | `/modes/tactics` |
| `/modes/mode-report`（无 runId） | `/modes` |
| `/modes/report/:runId`、`/modes/mode-report/:runId` | 不变，能打开；报告页「回战法库」「回我的模式」 |

- 规则写在 `lib/modeRoutes.ts`（纯函数 `legacyModesUrl`、`candidatesUrl`、`PATTERN_PRESETS`），`tactics/ModesRoute.tsx` 和 `router.tsx` 用它跳。
- `workspaceJourney.ts`：返回地址按完整路径找字段表，新增 `/modes/tactics`（tactic / preset / lib / new）；`/modes` 的旧参数照认（旧记录里的来源链接还能打开，打开后再跳）。`WORKSPACE_ALIASES` 两个去掉 runId 的报告地址同步改。`recordSource.ts` 和后端 `ledger_kinds.ts` 的 `workspace_source.page` 白名单加 `/modes/tactics`。
- 观察计划里旧经典战法来源的「返回模式」改成「在战法库看这条」（链到对应预设）。
- `/backtest?pattern=…` / `?mode=…&version=…` 的预填草稿删了（依赖已删的 pattern lab 和观察组合），地址照样能打开。

## 页面

- `/modes` = 我的模式：页头「我的模式」+「模式 = 几条战法 + 仓位和风控，按规则自动记账的虚拟账户。」顺序：模式切换条 → 模式头（名字、版本、记账开关 / 启用记账、编辑、删除）→ 今天（开仓判定读数、明日候选与持仓卖出条件）→ 账本 → 回测（九格、资金曲线、已启用战法、历史回测）→ 规则（仓位与候选、面板覆盖）。没有模式时三步起步：挑一条战法（链 /modes/tactics）→ 组成模式（新建模式）→ 开始记账。
  - `ModeOverview` 拆成 `ModeHead` + `ModeOverview`（回测概览）；`ModeBook` 加 `plan` 参数：最近一天的次日计划提到「今天」，回看更早日子时账本下照样列当时的计划。最近一天单独取一次，选别的日子另取。
- `/modes/tactics` = 战法库：页头「战法库」+「战法是一条买卖规则…」，页脚「规则写不出来？去 AI 回测问」→ /backtest。
- `/backtest`：页头改「AI 回测」，说明写明规则编辑器写不出来的问题（均线、指标、单只股票、自定义区间）用对话让 AI 调回测工具。

## 删了什么

前端：`pages/ModeStudio.tsx`（观察：我的规则、组合、观察快照、盘中自动留存）、`components/PatternLab.tsx`、`pages/Candidates.tsx`、`lib/modeStudio.ts`、`lib/candidates.ts`、`lib/candidatePresets.ts`、`lib/patternPlan.ts`；`lib/marketPatterns.ts` 只留盯盘用的扫描类型；`backend.ts` 去掉 candidates / modeStudio / modeAction / patternLab / patternHistory / patternObserve；`Observations.tsx` 去掉经典战法来源读取（`?run=&pattern=`）。
后端：`orchestrator/src/finance/mode_studio.ts`（接口 + 盘中自动留存，monitor 里的 `tickModes` 调用一并去掉）、`shortline/pattern_lab.ts`（筛当天样本、近 5 日核对）、`scripts/verify-patterns.mts`。**保留** `finance/candidates.ts` 和 `register_tasks.ts` 的 `candidates` 视图（AI / MCP 在用）。

## 改名

- 历史验证 → AI 回测（侧栏、页头、AI 页面上下文标题、资料库空状态文案）。
- 交易日志「模式卡」→「打法」：「+ 新建打法」「删除打法『x』」「删除这条打法」「打法要有名字」「N 条打法不合台账规则」「写下这条打法之前」；后端交易日志的报错同步（`journal/view.ts`、`journal/modes.ts`）。
- 游资 / 选手页：「模式卡」区块 →「常用打法」，「N 张模式卡」→「N 条常用打法」，「张卡条件齐 / 差一步」→「条打法…」，提示语、AI 快捷问题、档案栏目说明同理。
- 从旧版导入：「打法（旧版叫模式卡）」（前端标签 + 后端分组名）。
- AGENTS.md 那处 →「打法（mode_card）」；`docs/security-privacy.md`、`docs/upgrade-from-v1.md` 同步。AGENTS.md / security-privacy 里「候选池（范围是我的持仓时）」随条件筛选页删掉。
- 没改：内部字段 `mode_card`、台账种类及其标签（`ledger_kinds.ts`）、`prompts/`。

## 测试

- `npx tsc --noEmit -p .`（desktop）通过；orchestrator `npm run typecheck` 本线的改动通过（唯一报错是另一条线还没落地的 `tactics.ts → ./tactic_migrate.ts`，文件随后已出现）。
- desktop（`--test-concurrency=1`）：nav、command_palette、candidates、research_desk、workspace_navigation、workspace_phase2、workspace_phase2_handlers、workspace_journey、workspace_identity、tactics_library、tactics_modes、tactics_report、tactics_mode_report、askill_workflow、personal_data_ai、lazy_routes、journal_page、mentor_hall、mentor_journal、workspace_visual、record_source、home_agent、hotkeys、observations_page、va_import_card、backtest_agent、backtest_location 等 173 例全过。
- orchestrator：candidates、cross_process_races、market_patterns、journal_review、va_import、workspace_record_source、shortline_watch、shortline_intraday、abnormal 全过。
- 删掉的测试：desktop mode_studio、pattern_history、pattern_plan、pattern_source_loading；orchestrator mode_studio，cross_process_races 里两条模式工作室用例，market_patterns 里经典战法用例，candidates 里前后端读数表对齐用例。
- 新增：旧地址跳转（nav）、⌘K 新拼音（command_palette）、条件筛选跳转（candidates）、两页页头与页脚（research_desk）、模式头 / 三步起步 / 账本让出次日计划（tactics_modes）、返回地址（workspace_journey）。
- 没跑全量、没起服务器和浏览器（浏览器测试 observation_plan_browser 等留给全量）。
