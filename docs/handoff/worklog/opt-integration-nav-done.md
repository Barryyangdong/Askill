# 集成分支：导航统一与跨线遗留（opt/integration）

依据七条线的收尾记录（today、review-rest、stock、research、journal、mine、settings-ia）里的「导航改动建议」。只落实各线已经实现的合并，没有新造页面、没有删路由。

## 最终导航树

```
今日
  ├ 盯盘        /watch            （activePaths /watch/intraday）
  ├ 市场资讯    /intel
  └ 随身看板    /companion        （从「我的」挪来）
  related：今日 /（跳盯盘）、盯盘回看 /watch/intraday（原「竞价与盘中」）
复盘
  ├ 盘面        /shortline        （activePaths /daily-review）
  ├ 题材        /shortline/themes
  ├ AI 解读     /shortline/review （activePaths /shortline/verify、/shortline/weekreview；去掉 market-report）
  └ 历史与统计  /shortline/history（activePaths /shortline/weekly、/samples、/structure）
  （侧栏去掉「次日验证」）
个股            一项，侧栏直接是一级链接
  └ 个股        /workbench        （activePaths /s、/research、/debate）
研究
  ├ 产业链      /sectors          （activePaths /signals）
  ├ 模式研究    /modes            （activePaths /candidates）
  ├ 历史验证    /backtest
  └ 资料库      /my-reports       （activePaths /notes）
  （related 去掉 /signals、/candidates）
人物
  ├ 游资        /distillation
  └ 选手        /player-analysis
我的
  ├ 我的股票    /my-stocks        （原「自选与持仓」）
  ├ 交易日志    /journal
  ├ 观察计划    /observations
  └ 事件日历    /calendar
设置（底部）    /settings
```

手机底部 Tab 不变：今日 · 复盘 · 个股 · 人物 · 我的（个股仍指 /workbench）。

## ⌘K（lib/commandItems.ts）

- 拼音表按新名字重写：随身看板、盯盘回看（保留 jjypz / 竞价与盘中）、个股（含 gghq / 行情）、产业链（含 tcycy）、资料库（含 ybzl / 研报）、我的股票（含 zxycc / 自选 / 持仓）、历史与统计（tj）等；测试守着每项都有拼音。
- 新增直达项：次日验证（/shortline/verify，带 `state.focusVerifyPlan` 把焦点放进第一个输入）、个股 · 深度研究（/workbench?tab=research）、个股 · 多空辩论（/workbench?tab=debate）、产业信号（/sectors/ai-computing?view=signal）、条件筛选（/candidates）、研究记录（/notes）、我的股票 · 总览（/my-stocks?tab=all）、记一笔（/my-stocks?tab=hold&entry=1）、哪里亏的（/journal/review）、按计划了吗（/journal/plans）。
- `PageItem` 加可选 `state`，命令面板跳页和「最近」里重开都带上。
- 产业板块条目的副标题「产业」改「产业链」。

## router.tsx

- 路由没增删；旧地址全部能打开：/research、/debate 仍渲染个股页对应栏目（/debate?job= 照旧进历史辩论），/signals 由页面跳产业链信号视图，/shortline/verify、/shortline/market-report、/shortline/weekly 等由盘面页落到日报 / 统计页。
- /stock-data 改跳 /workbench（原跳 /research，现在 /research 默认是深度研究栏目，旧「个股数据」对应的是走势）；`WORKSPACE_ALIASES` 同步。
- 注释更新（StockAlias、盯盘回看、产业信号、个股栏目）。

## 跨线遗留

- `components/ui/FinanceAiDock.tsx`：/my-stocks 的快捷问题只问自选和观察计划（这页给 AI 的就这两样）；/journal 只问通用复盘方法（止损与仓位规矩、计划外交易怎么复盘、情绪弱时怎么控制出手），不再暗示 AI 看得到持仓和成交。个股快捷问题也覆盖 /debate。
- `components/ui/VerdictPanel.tsx`：空状态改成「在个股页选一只股票，『走势』栏目右侧的『我的观察』里写…」，链接 /workbench?tab=chart。
- 「资讯雷达」残留：Layout 注释、lib/api.ts 注释、orchestrator `finance/page_queries.ts` 的 radar 标题统一成「市场资讯」（Notes.tsx 空状态研究线已改）。
- `components/StockDrawer.tsx` 底部「研究」「多空」改到 /workbench?symbol=…&tab=research|debate。
- 删除 `lib/workbenchIntel.ts` 和 `lib/chartRequest.ts#intelEntry`（联动组没了，只剩测试引用）；Intel 页「返回个股工作台」改成「返回个股」，直接 /workbench?symbol=…。
- `lib/workspaceJourney.ts`：/workbench 的 group / firstSymbol 白名单换成个股页的 `tab`（chart / fundamentals / research / debate / overview），/intel 的 group 三项删掉；`lib/recordSource.ts` 不再存 group / firstSymbol / groupSymbol（旧记录里带这些字段的链接照样能打开，有测试）。
- 顺手的文案：WorkspaceFocus「竞价与盘中」→「盯盘回看」；个股子导航「公告与资讯 / 研究 / 多空观点」→「公告与新闻 / 深度研究 / 多空辩论」；Intel 空状态「到『自选与持仓』」→「我的股票」。
- 预先就挂着的失败：`hotkeys.test.ts`「所有自己处理按键的地方都先看输入法是否在组字」因 journal 线的 `RecordsTab.tsx`、research 线的 `Candidates.tsx` 没走 `isImeComposing` 而失败，已补上。

## 测试

- `npx tsc --noEmit -p .`（desktop）通过。
- desktop（`--test-concurrency=1`，逐文件列出）：nav、command_palette、candidates、calendar、hotkeys、home_agent、notify_inbox、review_training_shell、trading_day、workspace_visual、lazy_routes、library_handlers、workspace_identity、market_experience、record_source、workspace_journey、audit_round3、workspace_navigation、askill_workflow、stock_page、research_desk、workspace_completion、workspace_phase2、workspace_phase2_handlers、ai_surface、shortline_review、personal_data_ai、workspace_layout、journal_page、shortline_watch、companion、my_stocks_overview、privacy_mode：全过。
- orchestrator：review_business_day 通过。
- 改了的测试：nav（新目标导航断言）、command_palette（新增直达项与旧名不再出现）、candidates、lazy_routes、library_handlers / workspace_identity / market_experience（删联动组用例）、record_source、workspace_journey、audit_round3。
- 没跑全量、没起服务器和浏览器。

## 遗留

- 个股页上方的 `WorkspaceNavigation` 子导航（行情 / 公告与新闻 / 深度研究 / 多空辩论）和个股页自己的四个栏目重复，且高亮按路径不按 `tab`；建议个股线收掉这排，只在 /intel 带 symbol 时留「返回个股」。
- 侧栏「AI 解读」是否改名「日报与周报」、ia-proposal 里的「说过的对不对」「笔记挪到我的」、手机 Tab 换「搜索」等都没做（各线未实现对应合页）。
- 题材页样本行的「个股工作台」链接文字没改（浏览器测试 `watch_workspace_browser` 按这个名字点）。
- 浏览器测试（watch_workspace_browser、workspace_recovery_browser、observation_plan_browser）没跑，全量时确认；/notes 页顶栏标题现在显示「资料库」。
