# 个股线（opt/stock）收尾

分支 `opt/stock`，基于 `origin/main`（becf3d5）。按 `PLAYBOOK.md` 12 条体检「个股行情 / 个股研究 / 多空观点」三页及个股抽屉的去向。

## 做了什么

### 1. 三页合成一个个股页（颠覆性简化，已实现）
- 新文件 `components/StockPage.tsx`（页面）、`lib/stockPage.ts`（纯逻辑）、`pages/stockPage.css`（`sp-` 前缀样式）。
- 一只股票一页，四个栏目：**走势**（K 线、当日公告、我的观察、自选）· **财报和事件** · **深度研究** · **多空辩论**。
- `/workbench`、`/research`、`/debate`、`/s/:symbol` 都渲染这一页，只是默认栏目不同；旧链接 `?tab=overview`（→走势）、`?tab=debate`、`?run=`、`?job=`（任务中心的历史辩论，仍走 `HistoricalDebate`）照常可用。路由没改。
- 进门：地址里的 `?symbol=` → 本机记住的上次那只（`localStorage askill-stock-page`，连同上次栏目）→ 最近访问的个股 → 自选第一只；都没有时是三步起步页，主操作「搜一只股票」。
- 首屏指标带：最新价与涨跌、成交额与换手、市盈率与市值，加「深度研究」「多空辩论」这只最近一次的状态（点了直达栏目）。
- 页头：名称、代码、市场标签、行情快照状态灯（快照时间 / 回看日 / 未轮询）；一个搜索框管全部栏目；「最近」一行可点。
- 交易日接顶栏：`[` `]` 翻到哪天，K 线和当日公告截到哪天；地址里站内链接带来的 `?date=` 先听它的，顶栏一翻日子就让位。回看时不显示最新报价、AI 上下文也不带最新报价（不混入复盘日之后的数据）。
- 研究、辩论栏目第一次点开才挂载，之后切走只藏起来，跑到一半切栏目不中断；栏目上标进行中。
- AI 上下文：走势 / 财报栏目由个股页登记（行情快照 + 财报卡 + 事件回看，只拼当前这只的结果）；研究、辩论栏目各自登记。

### 2. 研究与辩论本体拆成组件
- `components/StockResearch.tsx`：原 `pages/Research.tsx` 的六阶段研究（开始、阶段进度、取消、失败说明、轮询断了照实说、归档、报告、对比、分享卡）。逻辑原样保留，股票由页头传入；港美股字母代码的二次确认改成「从下拉选过的免确认」。
- `components/StockDebate.tsx`：原 `pages/Debate.tsx` 的辩论本体；`pages/Debate.tsx` 保留旧导出名（`Debate`、`DebateDossier`、`restoredDebateRounds`）re-export。
- 带 `/research?run=…`（没带 symbol）进来：个股页不再先补上次那只，由研究栏目按那次运行把股票切过去；打开别的股票的归档报告时保留 `run`，刷新还能定位。

### 3. AI 输出可核对、失败照实说
- 后端 `orchestrator/src/debate.ts`：每段数字复核新增 `unsourced`（资料里找不到、也没写算式的数字原文，去重、最多 30 个）。界面在每段下逐个列出，旧后端没有这一项时只给计数。
- 后端 `orchestrator/src/service.ts`：辩论归档的「数字复核」追加待核对数字清单；没完成 / 被中止的环节写明是哪一段和原因。
- 辩论每段没完成的原因、综合判断失败的原因在页面上照实显示（原来只写「未完成」）。
- 任务中心打开的历史辩论：环节状态原来直接显示 `done` / `failed`，改成中文，补上原因和数字复核。
- 研究报告：引用是证据编号（`ev-*` / `calc-*`），点了定位到证据附录，没有对应记录的编号保留为普通文字；失败用 `ResearchFailureNotice` 说原因和下一步。`[资料:<id> p.<页码>]` 是对话里用户资料的引用格式，研究和辩论不读用户上传资料（辩论读的是公开公告 PDF 摘录），这两条链路不适用；辩论归档在「我的记录」里用 `ReportAnswer` 渲染，已支持资料引用。

## 删了 / 合并了什么
- 合并：个股行情 + 个股深挖「概览」（两页重复放 K 线、我的论点）+ 多空辩论页 → 一个个股页。
- 删除：工作台的自定义面板网格（联动组 1–3、锁定当前股票、宽度、高度、拖拽排序、「盘中观察」「研究对照」两套预设、恢复默认布局）；「多周期对照」面板（K 线卡自带日 / 周 / 月切换）；个股深挖页的重复页头和「先在上面选一只股票」长说明；多空辩论页单独的选股表单。服务端偏好 `/preferences/workbench` 不再读写（旧值留着无害）。
- 删除：`components/ResearchWorkflow.tsx`（全仓无引用）；`KlineCard` 的 `syncGroup` / `intelGroup*` 参数（只给联动组用）。
- `lib/workbenchIntel.ts`、`lib/chartRequest.ts#intelEntry` 页面上已不再使用，只剩测试引用；`lib/workspaceJourney.ts` 里 `/workbench` 的 `group` / `firstSymbol` 白名单也已无意义。这几处不在本线文件范围，留给 settings-ia 线或后续清理。

## 需要导航改动（本线不能改，写在这里）
1. `lib/nav.ts`：「个股行情」「个股研究」「多空观点」三项合成一项「个股」（`/workbench`，`activePaths: ['/s', '/research', '/debate']`）。三项分开时，点任何一项都会进同一页的不同栏目，侧栏高亮会跟着地址跳，容易让人以为是三个页。
2. `router.tsx`：`/research`、`/debate` 可改成 `<Moved to="/workbench" set={{ tab: "research" | "debate" }} />`（保留 `?run=` `?job=` 等参数；`?job=` 仍要进 `HistoricalDebate`，可以把它挪到 `/tasks` 下或在 `/workbench` 里判断）。`/s/:symbol` 已指向 `/workbench`。
3. `lib/commandItems.ts` / `CommandPalette.tsx`：⌘K 里个股回车开抽屉、⌘ 回车进 `/s/:symbol`（即本页），已能直达。页面命令里「个股行情 / 个股研究 / 多空观点」三条可合成「个股」，另加「个股 · 深度研究」「个股 · 多空辩论」两条带 `tab` 的命令。
4. `components/StockDrawer.tsx` 底部的「研究」「多空」链接现在落到同一页对应栏目，能用；合并导航后建议改成 `/workbench?symbol=…&tab=research|debate`。抽屉对外接口没动。
5. `components/ui/VerdictPanel.tsx`（ui 目录，本线不改）文案写的是「在 个股研究 页选一只股票，「概览」最下面的「我的论点与判据」」，链接到 `/research`。现在判据写在个股页「走势」栏目右侧的「我的观察」里，`/research` 会落到深度研究栏目。建议改成链接 `/workbench`、文案「在个股页「走势」右侧的「我的观察」里写」。

## 跑过的测试
- `cd desktop && npx tsc --noEmit -p .`：通过。
- desktop（逐个文件，`--test-concurrency=1`）：stock_page（新，8 例，渲染断言）、audit_round3、candidates、earnings_brief、event_study_view、kline_view、report_diff、share_card、research_report、run_compare_view、symbol_search、backtest_agent、debate_experience、workspace_identity、market_experience、calendar_task_flow、debate_cancel、debate_history、research_cancel、lazy_routes、workspace_navigation、nav、workspace_journey、workspace_phase2、workspace_phase2_handlers、workspace_completion、workflow_loading、note_source_compat、record_source、library_handlers、mode_studio、theme_review、review_training_shell：全部通过。
- orchestrator：`npx tsc --noEmit -p .` 通过；debate（新增 1 例）、debate_archive_baseline、debate_documents、core_purity 通过。
- 改过但**没跑**：`desktop/test/watch_workspace_browser.test.ts`（Playwright 浏览器测试，规矩不让起浏览器）。已把工作台部分改成新结构（起步页文案、去掉布局编辑断言、改成「不带代码再进来落到上次那只」），需要全量测试时确认；其中「第一次进 /workbench 是起步页」依赖此前没有访问过个股（最近访问为空）。
- 没有起开发服务器，界面没截图自查。

## 遗留和需要真实行情确认的
- 界面截图自查：指标带在窄屏折两列、走势栏 1100px 以下单列（图 → 公告 → 观察 → 自选）、起步页三步卡，需要在浏览器里看一遍。
- 盘中：页头快照状态灯随 `useLiveQuotes` 轮询（交易时段 3 秒一轮、非交易时段暂停）；自选列表和页头这只共用一个轮询，确认自选多时不拖慢。
- 顶栏 `[` `]` 翻日子后 K 线截到那天、公告跟着换；`?date=` 从题材页样本日带进来时先听地址，再翻一次顶栏就跟顶栏走——这条交互要实际点一遍。
- 「多空辩论」格子的近况读本机已同步的台账记录（`hydrateNotes`），辩论刚归档时要等一次读取才会变成「已归档」。
- 研究归档列表只取最近 30 次（沿用原来口径），指标带的「深度研究」状态也只在这 30 次里找；很久以前研究过的股票会显示「没做过」。如要准，需要后端按代码查最近一次运行的接口。
- 美股 / 港股的六阶段研究、事件回看照旧；多空辩论仍只支持 A 股，港美股栏目里给说明、开始按钮置灰。
