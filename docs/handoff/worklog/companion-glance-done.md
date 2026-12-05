# 随身看板重做成「今日速览」（2026-12-05，分支 companion-glance）

方案文档：https://claude.ai/artifact/A2XY5odpiiAhBXq4Td4Khm （三期一起做完）。

## 为什么重做
旧随身看板 = 盘面一眼 + 4 个入口按钮 + 到期待办 + 每 5 秒轮询一次研究任务。盘面一眼是盯盘的缩小版，入口按钮和手机底部 Tab 重复，研究任务轮询在手机上没人看；
桌面侧栏还列了一次。同时发现全站 58 处时间按电脑时区显示（实测本机是日本时区，「15:40 收盘摘要」显示成 16:40）。

## 一期：先改错
- 新 `desktop/src/core/lib/beijingTime.ts`：`beijingText(时间, 样式)`、`beijingToday`、`sameBeijingDay`。全站 `toLocaleString / toLocaleTimeString / toLocaleDateString / getHours` 这类按本机时区的写法都换成它（30 多个文件），`orchestrator/src/finance/tactic_migrate.ts` 的日期也按上海时区。
- `test/beijing_time.test.ts`：在日本时区下跑；「绝不能出现」扫描 src，按本机时区格式化日期的写法一出现就失败。
- 收件箱时间 `formatInboxTime` 按北京时间判断同一天。

## 二期：今日速览（`pages/Companion.tsx` + 纯计算 `lib/glance.ts`）
- 五个时段（`glanceStage`）：盘前 / 集合竞价 / 盘中（含午休）/ 收盘后 / 休市（周末、节假日）。首屏一句话 + 4–6 个读数（`glanceHero`），取不到写「—」并在句子里说清，不写 0。
- 各段的卡片顺序见 `GlanceView`：盘前先摊开盘前提醒；竞价看自选竞价；盘中先看「和我的票有关」；收盘后看收盘摘要、今天的条件对了几条、收盘消息复盘、下一个交易日；休市看这一周和下一个交易日。
- 提醒卡与收件箱已读联动：展开全文或点「标为已读」都调 `inbox/read`。
- 日历卡里到期 / 逾期的观察、条件、待办可点，进事件日历定位到那一条（替代被删的 `HomeTasks`）。
- 删掉：4 个入口按钮、研究任务 5 秒轮询（`CompanionJobs`）、`CompanionMarket.tsx`、`HomeTasks.tsx`、页内「在手机上打开」说明（挪进 设置 → 手机与远程）。
- 导航：`/companion` 从「今日」侧栏挪进 related（地址保留，⌘K 搜「今日速览 / jrsl / ssbk」）；手机底部「今日」Tab 改指 `/companion`。

## 三期：和我的票有关 + 休市
- `mineStream`：自选、持仓的盘中异动 + 点名它们的快讯（消息台存档，盘前 / 休市连上个交易日收盘以后）+ 它们的公告（最多 12 只），去重、新的在前。
- 休市：「这一周」（近 5 个交易日涨停、最高板、炸板率）+ 下一个交易日日历（日子按明日验证给的下一场，拿不到按工作日估）。
- 🔴 持仓只在本机比对：页面上下文只写时段说明；隐私模式下只因持仓出现的条目、公司事件不列，提醒正文遮金额。

## 验证
- desktop 976 通过（新 `test/companion.test.ts` 6 例：五个时段、首屏句子、我的票合流与隐私、日历、卡片顺序渲染、提醒挑选），`npm run build` 通过；orchestrator 全量通过（含 lint）。
- `watch_workspace_browser.test.ts` 的随身看板段改成点日历卡里的条件进事件日历。
- 截图自查：手机宽度下休市时段（今天周六）。

## 已知限制
- 盘前、竞价、盘中、收盘后四段只在渲染测试里看过，真实行情下要等交易日再看一眼。
