# 复盘栏目其余部分（AI 解读 / 历史与统计 / 次日验证）深度优化 · 完成记录

线名 review-rest，分支 `opt/review-rest`（基于 origin/main `becf3d5`）。盘面、题材、沉浸式的文件没动；`review/`、`immersive/`、`ReviewBoard`、`ReviewCheckSummary`（盘面在用）都没改。

## 提交

| 提交 | 内容 |
|------|------|
| `refactor(review): 删掉「市场解读」和不挂路由的「市场快照」页` | 单独一笔，方便回退 |
| `feat(review): 明日验证嵌进日报，09:15 后的条件在页面上就锁住` | 日报 + 明日验证合页；后端 `plan.locked` |
| `feat(review): 近 5 天 / 情绪历史 / 涨停样本 / 结构变化 合成一页「历史与统计」` | 新 `StatsPage.tsx` |
| `fix(review): 统计页情绪历史没取到时…写原因` | |
| `refactor(review): 日报和周报共用「写一版 / 停止」和版本条` | |

## 删了 / 合并了什么

1. **删「市场解读」（/shortline/market-report）**。它在浏览器里把整屏数据直接交给模型流式写：数字没有程序三级核对、写完不存版本（切走就没了），不符合 AGENTS 6.2；内容又和日报五段大面积重叠。旧地址 replace 到 `/shortline/review`，保留 `?date=` 等参数。
   `pages/DailyReview.tsx` 还在用（盘面、沉浸式的取数层 `useMarketReview` / `ReviewData` 都在这里），只删了 `DailyReview`（市场快照，`/watch/market` 早已跳转盘面，没有调用方）、`MarketInterpretation`、`ReportCard` 和 hook 里 AI 复盘那段状态与提示词。`section` 的 `snapshot` / `report` 取值和 `standalone` 分支暂时留着（没有调用方），留给盘面线顺手清。
2. **次日验证并进日报**：`/shortline/review` = AI 五段复盘 + 明日验证（昨晚条件对账、今晚条件、累计战绩）。AI 汇总的建议「加进明日验证」后下面立即重读。`/shortline/verify` 落到同一页并滚到明日验证；盘面「写下次日验证条件」过来再把焦点放进第一个输入。`VerifyTab` 外壳组件删除，`VerifyView` 等保留。
3. **四个统计分页合成一页「历史与统计」**（`shortline/StatsPage.tsx`）：今天在历史里 → 走势 → 龙头后来 → 涨停次日 → 结构变了没有 → 逐日读数。
   - 一个时间窗（近 10/20/30/60 交易日，localStorage `askill:stats-window` 记住）同时管情绪位置、走势、逐日读数、涨停样本；龙头谱系固定 5 天、结构变化固定 10 vs 20 天，段标题旁写明。原来涨停样本的 90 天档去掉（情绪历史后端上限 60）。
   - 涨停样本、结构变化滚到附近才取（IntersectionObserver），不和首屏抢连接；`/samples`、`/structure` 进来直接滚到那段并立即取。
   - 「统计视图」分段删掉，换成页内目录。`WeeklyTab` / `HistoryTab` / `SamplesTab` / `StructureTab` 外壳组件删除，视图组件和给 AI 的摘要函数保留；涨停样本事后名单警告抽成 `SamplesCaveat`，原文不弱化。
4. 日报和周报的「写一版 / 停止 / 没接 AI / 版本条」两份复制的代码抽成 `useRunActions` / `RunControls` / `VersionBar`；去掉「一键出复盘」营销腔。
5. 新 `shortline/busy.ts`：一页几份视图时，页头刷新按钮等全部回来才停转。

## 规矩核对（是否真做到）

- **AI 复盘每个数字三级核对**：日报、周报都在后端 `review.ts runStage` 里逐段 `auditText`（对得上资料包 / 算式重算通过 / 没交代出处，算式算错单列），汇总段对照全部资料包；证据编号 `citationsOf` 逐条核，编出来的编号单列。页面 `AuditLine` 三档分开显示。✔。被删的市场解读是唯一不合规的 AI 报告。
- **数据包不含复盘日之后的数据**：`selectEvidence` 按证据日期过滤并在缺口里说明；只给当天的来源（行业资金流）复盘旧日子时不取；指数用 `end: date`。✔。留意：没有日期字段（period 不是 YYYY-MM-DD）的证据会放行，目前各来源都带日期，新增来源时要注意。
- **版本只追加**：两种报告都 `ledgerInsertMany` 新增一条，按写完时刻排序，旧版可点开只读。✔。
- **09:15 后锁定、「事后」不进战绩**：后端写条件时按下一场 09:15 拒收、对账按写下时间标 `late` 并从战绩剔除，原本就有。新增：视图返回 `plan.locked / plan.next`（与写条件同一个 `nextSession` 判断），页面锁住后只读、不给编辑框，AI 建议也不给「加进明日验证」；下一场说不准（日 K、日历都没取到）时不锁，保存时后端照样判事后。
- **取不到写原因不显示 0**：统计页情绪历史失败时，走势和逐日读数写原因；其余视图原本就用「—」/「没取到」。
- **成交不进 AI**：周报「本周我的交易」仍只在页面本机算，不进上下文；日报合页后上下文只加了明日验证（条件属于可以给 AI 的范围，原来次日验证页就登记）。

## 颠覆性建议（这条线没做或做不了的）

- **AI 解读只留「日报 / 周报」两段**已做。进一步：周报其实就是「本周每一天日报 + 验证回看」的汇总，可以考虑周五收盘后在日报页顶部直接给「写本周周报」，周报不单独占分段。
- **中长线视角**：市场解读里的「指数离均线 / 一年高点、估值与国债收益率差、海外指数」日报不覆盖。若仍需要，正确做法是在后端 `review.ts` 加一段「大盘位置」（同一套资料包 + 核对 + 存版本），不要再回到前端直连模型。
- **沉浸式 / 信息流铺到历史与统计**：评估后不做沉浸式。统计页是查口径、对比窗口、点开逐日行的阅读型页面，没有「实时跳动、扫一眼」的场景；盘面沉浸式已有情绪周期场景。合并后的统计页本身就是信息流（一屏一段，从结论到明细），没有再拆两种模式的必要。
- 逐日读数表可加表头排序和 J/K 行切换（PLAYBOOK 第 7 条），这轮没做。

## 需要 settings-ia 线改导航（我这条线不能改 nav.ts / router / commandItems）

1. 侧栏去掉「次日验证」（`/shortline/verify` 已落到日报页的明日验证段，入口留在日报里和盘面「写下次日验证条件」）；`nav.ts` 里 `/shortline/review` 的 `activePaths` 加上 `/shortline/verify`，去掉 `/shortline/market-report`（地址仍会被 Shortline 页 replace 掉）。`commandItems.ts` 的「次日验证」可改成指向日报并带 `focusVerifyPlan`。
2. 侧栏「AI 解读」可改名「日报与周报」或保持；「历史与统计」入口建议直接指 `/shortline/history`（地址更达意，四个旧地址都已落到同一页）。
3. `router.tsx` 可以给 `/shortline/market-report` 加一条 `Moved` 到 `/shortline/review`（现在由页面自己 replace，效果一样）。

## 跑过的测试

- desktop：`npx tsc --noEmit -p .` 通过；`shortline_review`、`shortline_views`、`shortline_weekly_review`、`shortline_today`、`review_training_shell`、`calendar_task_flow`、`nav`、`lazy_routes`、`daily_review_context`、`audit_round3`、`markdown_images`、`null_semantics`、`review_tiers`、`symbol_search`、`workspace_phase2`、`workspace_phase2_handlers`、`askill_workflow` 全部通过。
- orchestrator：`npx tsc --noEmit -p .` 通过；`shortline_verify`（新增锁定用例）、`shortline_weekly_review`、`shortline_review`、`shortline_review_strict`、`shortline_history`、`shortline_samples`、`shortline_structure` 全部通过。
- 删掉的测试：只测市场解读 / 市场快照的 5 个用例（提示词、chatStream、保存日、全球指数摘要、加载中不能复盘）。
- 没跑全量，没起开发服务器，没截图（按 PLAYBOOK）。

## 遗留 / 需要真实行情确认

- 统计页首屏同时取情绪历史（窗口天数）和近 5 天：冷启动时情绪历史可能要几十秒，看真实耗时是否要再把近 5 天往后挪。
- 日报页多了一次 `shortline_verify`（60 天日序列 + 一次日 K/日历），收盘后缓存命中应很快，盘中首开需要看耗时。
- `plan.locked` 在节假日前后（日 K 里还没下一场、日历取不到）按「说不准不锁」处理，请在长假后第一个交易日早上确认显示。
- `DailyReview.tsx` 中 `snapshot` / `report` 的死分支、`ReviewCheckSummary` 的「写下次日验证条件」文案（盘面线的文件）未动。
- 每段正文超过 2 万字会截断并记缺口（`SECTION_TEXT_MAX`），与 AGENTS「不得为通过存储校验而截断已完成报告」有张力；实际提示词要求 300–400 字，触发概率很低，未改。
