# 个股页重做成「一只票的档案页」（2026-12-05，分支 stock-dossier）

方案文档：https://claude.ai/artifact/SWbuWxb3jgQioiywuE8cGr （定位 + 三期，一起做完）。

## 定位（先想清楚再动手）
- **是什么**：一只票的档案页。别的页面按「一天 / 一个题材 / 一个人」横着看市场，个股页竖着看一只票，把涨停池、连板天梯、题材树、龙虎榜、异动、快讯、公告、我的观察、我的交易里和这只有关的部分按日子串起来。
- **什么时候用**：盘后复盘看到一只（最常见）、盘中异动、快讯点名、盘前写观察条件、交易后回看、主动查一只。
- **和别的功能的关系**：嵌套在各页面之下的落点，不是独立功能。进来：股票名 → 抽屉（这是谁）→ 整页（怎么走到今天）；数据：按代码从来源功能过滤，不存副本、不另下判断；出去：每块点回来源页面。自己只拥有 K 线 / 分时、短线档案、深度研究和多空辩论。
- 写在 `desktop/src/verticals/finance/lib/stockPage.ts` 文件头和 `orchestrator/src/finance/contract/stock.ts` 文件头，`docs/features/research.md`「个股」一节。

## 做了什么
### 后端（orchestrator/src/finance/shortline/stock_dossier.ts，契约 contract/stock.ts）
- 视图 `stock_shortline`：近 20 个交易日逐日连板天梯（涨停、板数、首封 / 末封、开板、封单、原因）、最近涨停所属题材在所看交易日题材树里的位置、龙虎榜（复用复盘龙虎榜的逐日读取和游资席位匹配）、盯盘异动存档；程序拼一句话。🔴 只因持仓记下的异动不收，视图里没有任何持仓、成交。
- 题材位置：所看那天的题材树里已经没有它的题材（题材退了）时，换成它最近一次涨停那天的位置，一句话和页面都写明是哪天的。
- 东财涨停池只留最近三周左右，更早的日子源站给空池：照实写进缺口（不当成没涨停）；过去日子没取到的涨停池、过去日子的龙虎榜在档案这边记 30 分钟，免得每开一只都重取（龙虎榜某天是 partial 时取数层不缓存，一次要十几秒）。冷启动后第一只约半分钟，之后同一天的票毫秒级。
- 视图 `stock_minute`：腾讯个股分时 + 逐分钟主力净流入，算均价。

### 页面（desktop）
- `components/StockPage.tsx`：页头加短线标签和一句话；首屏三格（价、成交额 / 换手、距涨停 / 距跌停）；六个栏目（走势、短线档案、消息、财报和事件、深度研究、多空辩论），研究和辩论近况写在栏目名旁边；市盈率、市值挪进「财报和事件」；去掉右侧整份自选列表，改成页头下的「最近 / 自选」快速切换；手机页头一行。
- 走势：A 股交易时段默认分时（`components/StockMinuteChart.tsx`），其余默认 K 线，K 线上标涨停日（`lib/klineView.ts` 的 `limitUpDays`）；右侧短线档案摘要、当日公告、我的观察、我的交易。
- 新目录 `stock/`：`Dossier.tsx`（档案摘要、完整栏目、标签）、`StockNews.tsx`（异动 + 快讯 + 公告合流）、`MyTrades.tsx`（交易日志里这只的持有段，仅本机，隐私模式遮金额）、`MinutePanel.tsx`。
- 个股抽屉用同一份档案：从 ⌘K、自选、直接链接打开也有板位、涨停原因、题材位置。
- 小错：图表取数时间按北京时间写（只有日期的不补时间）；栏目切换在宽屏没生效（`.sp-grid` 的 display:grid 盖过了 hidden 属性，改动前就有）；删 `StockComparison.tsx`（没人用）和 `WatchStatus`（随自选栏一起去掉）。

## 验证
- orchestrator：typecheck、biome lint 通过；`npm test` 2072 例只有「断开 /debate 取数请求会结束子进程」一例偶发失败（单独跑三次两次过，和个股无关的计时用例）。新增 `test/stock_dossier.test.ts` 13 例。
- desktop：tsc、build 通过；`node --test --test-concurrency=1 test/*.test.ts` 本改动范围内全过，新增 `test/stock_dossier_view.test.ts`、`test/stock_minute_chart.test.ts`，`kline_view` 加涨停标记一例。
- 真实数据（002281 光迅科技，12-04 / 12-02）：一句话、二十格、涨停记录、题材位置回退到 12-02、龙虎榜席位、消息合流都对；宽屏、手机、个股抽屉都截图看过。
- 没在真实盘中验过：分时自动刷新、交易时段默认落分时（这一轮在休市日做）。

