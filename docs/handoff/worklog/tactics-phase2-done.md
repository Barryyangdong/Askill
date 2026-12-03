# 交易模式第二期：模式、模拟账本与次日计划（2026-12-03）

分支 `benchmark-fupanbao`。Python 侧（组合回测、模拟账本、次日计划、面板写入锁）在提交 `2cddf2f`，这里接上契约变化、服务端和页面。
对接的唯一契约是 `backtest/tactics/CONTRACT.md`（第 0、3、4、7、8 节）；页面规则见 `AGENTS.md` 6.1、6.2。

提交顺序：

1. `a861f47` 跟上面板与报告契约的变化；回测报告登记成工作台地址；战法库可拖动排序
2. `17e9734` 服务端的模式、模拟账本与次日计划
3. `d62c76c` 页面：模式页
4. `20fa7a7` 页面：模式报告页
5. `2250939` 两个报告地址去掉 runId 时跳回模式研究（`/modes/report` → 战法，`/modes/mode-report` → 模式）
6. 本提交：README 的功能介绍与免责声明，加这份记录

## 做了什么

「研究 → 模式研究」`/modes` 的分段从「战法 / 观察」改成「战法 / 模式 / 观察」。带 `m=<模式 id>` 的地址落到模式；旧地址里的 `mode=`（观察组合）仍落到观察。

**模式页**（`/modes?view=modes`），从上到下：

- **模式切换条**：每个模式一格，名称、最近一次回测的胜率和盈亏比、是否在记账；右边「新建模式」（最多 20 个）。
- **模式概览**：名称、版本、区间、回测时间；操作有启用记账（给开始记账日和初始资金）、历史回测（N 次）、查看报告、回测设置（区间、佣金、滑点、样本外、初始资金）、编辑、回测、删除。九格：胜率、盈亏比、笔数、累计收益、最大回撤、初始资金、期末资金、最大单笔盈利、最大单笔亏损。资金曲线（最大回撤那一段换成跌色，虚线是初始资金，下方是每天的仓位）。已启用战法表：战法、笔数、胜率、盈亏比、版本。
- **当日账本**：面板头上常驻「模拟盘」标记和「程序按这套规则记的虚拟账户，不是你的真实持仓」。总资产、当日盈亏、累计盈亏、总仓位、开始记账日与已记天数；持仓表（股票、战法、买入日、成本、收盘、浮盈、市值、仓位）；今日买入、今日卖出（带原因）；按规则该买而没买的单列。右上角能切日期回看，「记到最近交易日」手动接着记。
- **次日计划**：明日开不开仓及原因、仓位上限、空余名额；候选票（出自哪条战法哪个版本、排序依据、买入时点、计划金额）；持仓计划（卖出条件、最晚卖出日）。推算的日期带「约」，按当天收盘估的金额和移动止损触发价带「估」。底部常驻「历史统计不代表未来收益，不构成投资建议」。
- **仓位与候选**：只读列出仓位档位与默认档、最多持有、单票上限、同题材上限、模式候选上限、取票方式、战法分配（顺序、每天最多候选、每只几成或等分、启用条件、预留）、风控规则；「编辑」开右侧抽屉。
- **编辑抽屉**：基本信息、战法分配（能选我的战法的最新版本或预设；模式里钉住的旧版本也保留着可选）、仓位档位、名额、候选、风控规则。条件行和战法编辑器是同一个组件：仓位档位和启用条件只能选大盘层指标，风控规则是大盘层加账户层。校验由 Python `mode_validate` 判，错误逐条显示在对应位置。

**模式报告页** `/modes/mode-report/:runId`：头部（可对比上一次）、模式配置（只读、可折叠）、资金、单笔统计、仓位影响、资金曲线与最大回撤起止和修复日、按月资金收益、按月单笔、各战法拆分（跳到那条战法单独回测的报告；没单独回测过就跳到战法库）、单笔收益分布、样本内 / 样本外（多一行资金收益）、样本去向、样本明细（按去向筛选、排序、分页、导出 CSV、点行开个股抽屉）、页脚声明与口径。统计格、分布、按月、样本内外、样本去向复用战法报告的组件。

**收盘后自动记账**：定时任务「模式账本更新」17:00，排在 16:45 的「战法面板更新」之后。

## 文件

服务端
- `orchestrator/src/finance/tactics.ts`：面板状态跟上契约（`updating` 是对象、`update_refused`）；导出模式要用的公共件；`mode_*` 动作交给 `tactic_modes.ts`。
- `orchestrator/src/finance/tactic_modes.ts`（新）：模式的存储、校验、回测、账本推进和定时任务函数 `tacticModeBooksJob`。
- `register_tasks.ts`、`schedule.ts`（任务 `tactics_mode_books`）。
- `orchestrator/test/tactics.test.ts`、`tactics_modes.test.ts`（新）、`schedule.test.ts`、`verdicts.test.ts`、`fixtures/api_characterization.json`（只有定时任务清单那一项变了）。

页面
- `desktop/src/verticals/finance/lib/tactics.ts`：模式的类型和 `tacticsApi.mode*`。
- `desktop/src/verticals/finance/tactics/`：`ModesTab.tsx`（取数与动作）、`ModeOverview.tsx`（切换条、概览、已启用战法、历史回测）、`ModeBook.tsx`（账本与次日计划）、`ModeRules.tsx`（仓位与候选只读）、`ModeEditor.tsx`（抽屉）、`ModeCharts.tsx`（资金曲线）、`modeModel.ts`；`ModeReportPage.tsx`、`ModeReportView.tsx`、`modeReportModel.ts`。
- 第一期文件里跟着改的：`Detail.tsx`（面板覆盖范围）、`Library.tsx`（拖动排序）、`Editor.tsx` / `editorModel.ts`（条件行导出、能选几层）、`ReportView.tsx` / `reportModel.ts`（组件导出、盈亏比没算出来的原因、各档状态）。
- `pages/ModeStudio.tsx`（分段）、`router.tsx`、`lib/workspaceRoutes.ts`（两个报告地址都是工作台地址）。
- `desktop/test/tactics_modes.test.ts`、`tactics_mode_report.test.ts`（新）；`tactics_library.test.ts`、`tactics_editor.test.ts`、`tactics_report.test.ts`、`research_desk.test.ts`、`lazy_routes.test.ts` 跟着改。

## 服务端口径

视图 `tactics`（`GET /view/tactics`）多一个 `modes: ModeView[]`：

```
ModeView { id, version, name, versions[{version, created_at, name, spec, rules_text, rules}],
           refs[{index, kind, id, version, name, latest_version, state, enabled}], problems[],
           last_run: ModeRunSummary | null, run_count, running, book: BookSummary & {updating} | null }
```

动作（`POST /view/tactics`，`action` 字段）：

| action | 请求 | 返回 |
|---|---|---|
| `mode_save` | `{id?, base_version, mode}` | `{ok: true, id, version, view}` 或 `{ok: false, errors[{path, message}]}`；版本对不上报 `tactic_conflict` |
| `mode_delete` | `{id}` | `{ok, view}`；在回测或在记账时拒绝 |
| `mode_toggle` | `{id, enabled, start?, capital?, commission_bps?, slippage_pct?}` | `{ok, view}`；启用后后台从开始记账日记到最近交易日 |
| `mode_run` | `{id, settings, version?}` | `{run_id, status}`；后台跑，同一模式同时只许一个，全局最多 2 个 |
| `mode_run_get` | `{run_id, samples?: false}` | `ModeRunRecord`（带 `report`、`previous`、`links`、`samples_omitted`） |
| `mode_runs` | `{id}` | `{runs}`，新的在前，每个模式留 20 次 |
| `mode_book_get` | `{id, date?}` | `{book, dates, date, sim}` |
| `mode_book_refresh` | `{id, full?}` | `{ok, view}` |

- **存储**：`<数据根>/tactics/modes.json`（模式与版本、回测摘要、账本摘要）、`tactics/mode-runs/<模式 id>/<run id>.json`、`tactics/books/<模式 id>.json`（逐日的账本，留最近 250 天）。
- **引用**：模式里的战法是引用，`{kind: "tactic", id, version}` 钉住版本，`{kind: "preset", id}` 指预设。校验、回测、记账时换成完整规则交给 Python。战法删了模式跑不了（`mode_broken`），战法库里停用的那条这次不参与并写明，战法有新版本提示但不自动换。
- **账本重算**：模式规则、开始记账日、初始资金或费率变了（指纹对不上），账本从开始记账日按新规则重算，并在账本上写明什么时候、为什么重算。
- **记账怎么往前走**：Python 的 `mode_book` 一次只给一天的账本，服务端按工作日逐天调用，用返回的 `sim.as_of` 去重（节假日会返回前一个交易日）；一次最多推 40 天，没推完下次接着来。
- **不是真实成交**：不建台账种类、不写台账、不登记进 `Plugin.tools`；模式页和报告页不登记 AI 页面上下文（`tactics/` 目录下所有文件有测试守着）。

## 试跑

独立数据根（面板和涨停池快照拷到临时目录）、独立端口（页面 5962、API 8792，没碰 5940 / 8770），试完已停。

- 新建模式「首板 + 二板」：预设首板（每只 2 成）、预设二板确认（等分、预留 2 成、涨停家数 ≥ 30 才启用）；两档仓位加默认 6 成；最多 5 只、单票 2 成、同题材 2 只；每天 6 只候选、各战法轮流；风控「账户当日盈亏 ≤ -3% → 2 个交易日不开新仓」。空着保存时校验错误回到对应位置。
- 回测近 6 个月（2026-06-03 至 2026-12-03，125 个交易日）：373 笔，胜率 43.7%，累计收益 -42.40%，最大回撤 49.37%。和命令行直接跑同一份规则的数一致。
- 启用记账，开始记账日 2026-11-03：记到 2026-12-03，23 个交易日，收盘持有 5 只；次日计划列出 6 只候选和 5 只持仓的卖出条件。
- 1280 / 1440 / 1920 三档宽度，模式页和报告页都没有横向溢出；浏览器控制台没有报错。

## 测试

- orchestrator：1966 例，通过 1927，失败 0，跳过 39；typecheck 通过。
- desktop：881 例，通过 878，失败 0，跳过 3；`npm run build` 通过。
- Python（`calc/tests backtest/tests .agents/skills/data-access/scripts/tests`）：1847 例通过；`test_market_voice.py` 里有一例要调 node，PATH 里没有 node 时会失败，带上 `.tools/node/bin` 就过。

## 没做的、要知道的

- **英文 README 没同步**。中文 README 加了「交易模式」的功能介绍、改了免责声明；`README_en.md` 没动（测试只守中英两版的小节结构，不守正文）。英文版的免责声明还是旧的，要不要同步由仓库主人定。
- **功能文档没写**：`docs/features/research.md` 里还没有「交易模式」这一节。
- **资金曲线上最大回撤那一段**：公共图表组件 `EChart` 没有登记区域标注（markArea），这里改用一条带底色的线来画，没有去动公共组件。
- **回测时间按本机时区显示**：报告里的 `ran_at` 是 Python 按本机时区写的，页面的 `fmtWhen` 也按本机时区；本机不是东八区时，会和顶栏的北京时间差出时区。第一期就是这样。
- **Python 没有给交易日历**：服务端只能按工作日逐天试、靠 `as_of` 去重。长假期间会多起几次进程（每次约 1.4 秒），结果不受影响。
- **回撤类风控不会自己恢复**：「回撤达到 X% 后 N 天不开新仓」空仓后回撤不再变小，会一直不开新仓。页面在仓位与候选和编辑抽屉里都写了提醒，引擎没改。
- **同题材上限**只在本机有涨停原因快照的日子生效（东财涨停池只留约一个月），页面和报告都写明了生效了几天。
- 没在真实行情的盘中验证过 17:00 的定时记账（任务函数有单元测试）。
