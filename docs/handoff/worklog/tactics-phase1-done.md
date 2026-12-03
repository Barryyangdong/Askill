# 战法第一期：服务端与页面（2026-12-03）

分支 `benchmark-fupanbao`。Python 侧（面板、引擎、报告、契约）在上一个提交 `da6e577`，这里接上服务端视图和页面。
对接的唯一契约是 `backtest/tactics/CONTRACT.md`；页面规则见 `AGENTS.md` 6.1、6.2 里「交易模式」那两条。

## 做了什么

「研究 → 模式研究」`/modes` 的分段改成「战法 / 观察」，默认落在战法。

- **战法库**（左栏）：「我的 N / 预设 N」。每行是名称加最近一次回测的胜率与盈亏比；没回测过写「未回测」，样本少于 20 笔标「样本少」，上次没跑成也写明。我的战法可上移下移、启停、删除（要确认，连回测记录一起删）；预设可「另存为我的战法」。
- **战法详情**（右侧）：名称、版本（可看旧版本）、启停、历史回测（N 次）、查看完整报告、编辑、回测；六格统计；规则文字逐行（Python 渲染的原文）；回测设置小弹层（近 3/6/12/24 个月或自定义、佣金、滑点、样本外比例）；本机数据从哪天到哪天，不够的区间写明实际从哪天起算，没有数据的区间不让跑。
- **战法编辑器**（右侧抽屉）：基本信息；股票池剔除、择时、择题材、择股四层（各显示 n/10，后三层可选全部满足 / 任一满足）；每天取前几只；回测成交；卖点（断板、止损、止盈、移动止损、炸板，可增删）；最长持有多档与默认档、到期开盘卖 / 收盘卖、跌停顺延。指标选择器按层和数据来源分组、可搜索，每项写数据起点，快照类写「本机从某日起」。保存即新版本，提示「规则变了，要重新回测」；有改动时关闭要确认；校验错误显示在对应条件旁。
- **回测报告页** `/modes/report/:runId`：头部、本次用的规则、统计格、各持有期、单笔收益分布、按月、样本内外、样本去向、缺数据的条件、样本明细（排序、分页、按去向筛选、点一行开个股抽屉、导出 CSV）、页脚免责和口径披露；「对比上一次」开关。
- **观察**：原来的「我的规则」（组合、观察快照、盘中自动留存）原样保留，三条「经典战法」（`PatternLab`）排在它下面。旧地址 `view=rules`、`view=patterns`、带 `run` / `mode` / `pattern` 的链接都落到观察。
- **收盘后自动补面板**：定时任务「战法面板更新」16:45（排在 15:35 短线收盘取数之后，要用当天的涨停池快照）。

## 文件

服务端
- `orchestrator/src/finance/tactics.ts`：视图 `tactics`（读）和动作 `save / delete / reorder / toggle / clone_preset / run / run_get / runs / panel_update`；定时任务函数 `tacticsPanelJob`。
- `orchestrator/src/finance/register_tasks.ts`（加载）、`schedule.ts`（任务 `tactics_panel_update`）、`plugin.ts`（只加注释，说明为什么不登记成工具）。
- `orchestrator/test/tactics.test.ts`。

页面
- `desktop/src/verticals/finance/lib/tactics.ts`：类型和 `tacticsApi`。
- `desktop/src/verticals/finance/tactics/`：`TacticsTab.tsx`（取数与动作）、`Library.tsx`、`Detail.tsx`、`Editor.tsx`、`editorModel.ts`、`settingsModel.ts`、`ReportPage.tsx`、`ReportView.tsx`、`reportModel.ts`、`ModesRoute.tsx`、`tactics.css`。
- `pages/ModeStudio.tsx`（分段）、`router.tsx`（报告是 `/modes` 的子路由）。
- `desktop/test/tactics_editor.test.ts`、`tactics_library.test.ts`、`tactics_report.test.ts`；`research_desk.test.ts` 里「模式研究」那条跟着改。

## 口径

- **存储**：`<数据根>/tactics/tactics.json`（战法与版本，版本只追加；数组顺序就是用户排的顺序；每条战法的回测摘要也在里面）；`tactics/runs/<战法 id 或 preset-<预设 id>>/<runId>.json` 是每次回测的完整记录，每条只留最近 20 次。读改写在 `tactics.json.owner` 这把跨进程锁里。
- **不是真实成交**：不建台账种类、不写台账。不登记进 `Plugin.tools`（登记了助手的 `list_tools` / `run_tool` 就能看到、能跑），进程由 `tactics.ts` 自己起并显式带上数据根。页面不向 AI 登记页面上下文。三条都有测试守着。
- **保存**：先过 Python `validate`，不通过逐条返回 `{path, message}`；`base_version` 对不上报 `tactic_conflict`。
- **回测**：后台跑，`run` 立即返回 `run_id`，页面每 1.5 秒问一次 `run_get`。超时 300 秒。同一条战法同时只许一个（内核锁，跨进程有效），全局最多 2 个，超了拒绝并说明（`tactic_busy`）。Python 的三种回复分开记：`done` / `refused`（原样带 reason 和 remedy）/ `failed`。读到「在跑」而锁没人持有的，按「服务中途重启，没跑完」显示成失败。
- **对比上一次**：`run_get` 带 `previous`，是同一条战法（或预设）更早的、最近一次跑完的摘要；只比默认档的统计格，两次区间或设置不同会提示只能粗看。
- **面板更新**：页面点的和定时任务共用 `panel-update.owner` 这把锁，`panel.updating` 跨进程可见。定时任务补完后面板没到当天，按「今天的盘后包还没发布」抛出，Core 隔 10 分钟再试，最多 3 次；第二天的更新会一起补上。面板是空的只写说明，不自动回补历史。
- **读数**：没回测过、没跑成、样本不足 20 笔、没有样本各有写法，不显示成 0。

## 没做的

- 「模式」（多战法加仓位、名额、风控的虚拟账户）、账本、次日计划：第二期。
- 盘中买点组、量比、竞价、历史概念归属等指标：面板里没有，见契约第 5 节。
- 报告里没有资金曲线、最大回撤、名额挤占（第一期按单笔收益率统计，没有资金量）。
- 没有取消回测的动作；全局并发上限只数本机 API 进程内的。
- 拖动排序做成了上移 / 下移按钮。
- 报告页不在 `lib/workspaceRoutes.ts` 的 `WORKSPACE_PATHS` 里（那个文件和守着它的 `lazy_routes.test.ts` 不在这次的改动范围内），所以做成 `/modes` 的子路由。后果：从报告点进个股页再「返回」时回不到报告（`workspaceReturn` 不认这个地址）。要补就在 `WORKSPACE_PATHS` 加 `/modes/report/:runId` 并改那条测试的数量。
- 明细表整行点开抽屉只支持鼠标，键盘走股票名上的链接；没接全站 J/K 行移动。
- 没在真实 Windows 上跑过；16:45 这个时刻没核对过通达信盘后包实际几点发布。

## 待仓库里别处配合改的两条断言

`desktop/test/research_desk.test.ts` 里「模式研究」那条已按「战法 / 观察」改好。下面两个测试文件不在这次的改动范围内，按新行为会红：

- `orchestrator/test/schedule.test.ts`「金融定时任务在 API 入口注册,形状合法」和 `orchestrator/test/verdicts.test.ts`「注册:判据到期任务排在自选变化之后…」：写死的任务清单末尾要加 `["tactics_panel_update", "16:45"]`。

## 契约里发现的问题（没改 `backtest/`）

- 回补历史面板期间，`run` 一律被拒绝（「面板 X 还没有算派生列」），remedy 是一条命令行，页面只能原样显示。
- `panel_status` 没有「正在更新」的标志，Python 侧也没有跨进程的锁；命令行直接跑的 `panel build` 页面看不到，可能和页面点的更新同时写面板。
- 回补进行中 `panel_status` 的 `first` 和 `columns.daily.start` 对不上。
- `panel_update` 的 `stopped` 没写明类型（按字符串日期处理，原因取 `status.failed[日期]`）。
- `samples[].tiers[档].status` 的取值（实际是 `done` 等）契约没列；`header.ran_at` 带的是本机时区，示例写的是 `+08:00`。
- 样本够 20 笔时 `profit_loss_ratio` 会不会是 null（比如没有亏损笔）契约没说，页面按「没算出来」显示。
- 预设实际 9 条（对标文档写 12 条），页面不写死数量。
