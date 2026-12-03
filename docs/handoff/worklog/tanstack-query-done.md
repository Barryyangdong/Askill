# TanStack Query 数据层（2026-12-03）

分支 `tanstack-query`，从 `round-2026-12` 的 `6f402a9` 切出，已合并 `round-2026-12` 最新的 `b658508`（无冲突）。

## 做了什么

### 底座（`desktop/src/verticals/finance/lib/query/`）
- `client.ts`：全站一个 `QueryClient`。默认新鲜期 30 秒，不随窗口聚焦或重连重取，只对幂等读的网络类失败（状态 0 / 502 / 503 / 504）重试一次，写操作不重试。
- `keys.ts`：查询键分四个根。`mkt` 是公开行情读数，页面「刷新」只作用在这一根下；`app` 是应用状态（收件箱等）；`own` 是个人台账；`kb` 是资料库。
- `cached.ts`：`cachedQuery` 取代旧的 `shortline/reviewCache.ts`，补上 TanStack Query 本身没有的三样东西：
  1. **按内容定新鲜期**。`ttl(value)` 返回 0 表示这份内容不算数，例如错日或缺块。
  2. **按交易阶段隔开**。北京时间 09:15 / 09:30 / 11:30 / 13:00 / 15:00 一过就换成新的查询键。
  3. **本机快照**。键名沿用 `askill:market:v2:<namespace>:`，旧快照照常读。收盘归档仍存在 localStorage。

  这里还有强制重取的函数：`forceFetch` / `refreshQueries` 会让查询函数带上 `refresh=1`，取代以前一路往下传的 `refreshNonce`。
- `Provider.tsx`：根部的 `QueryProvider`。devtools 只在开发构建里按需加载，已列为开发依赖；`vite build` 的产物里没有它。
- `backend.call` 会把查询的 `AbortSignal` 透传下去（`withSignal`）。切走页面或换日时，请求会真的撤掉。

### 已迁移
- **复盘**
  - `useReviewDay` 负责表头和今日情绪几块，盘面页与沉浸式看板共用。
  - 页面刷新改用 `useMarketRefresh`。
  - 每日复盘和市场解读：`DailyReview.tsx`，概览三组为 `useMarketOverview` + `overviewOf`。
  - 历史涨跌面、资金榜单、涨停分档、海外指数。
  - 各复盘面板：龙虎榜、断板池、异动、情绪节奏、连板指标、涨跌停与分时、信息流读数、结论条、指标带。
  - 历史与统计各分页（`useShortlineView`）。AI 复盘写作中改用 `refetchInterval` 跟进度。
- **盯盘**
  - `useWatchPoll` 用 `refetchInterval`：按后端给的 `poll_ms` 扣掉请求耗时，后端还在更新时 500ms 后再问，失败时翻倍退避，上限 30 秒。页面切走就停，切回来立刻问一次。
  - `useIntraday`：看今天时每分钟重读一次。手动存快照改用 `useMutation`。
  - 盯盘页的刷新按钮。
- **题材**
  - 十日轮动、矩阵、分档趋势、成员历史、行业分类、消息与公告、成分股日线。
  - 公告保留两路并发上限，日线保留四路。
  - 工作台的逐股公告与题材页共用同一份查询。
- **提醒**：侧栏未读数改用查询轮询（2 分钟）。收件箱写完后用 `setQueryData` 更新，取代 `NOTIFY_CHANGED` 全局事件。
- **交易日志**
  - 主视图和三个慢视图放在 `own` 键下，不做本机快照，也不进 AI。
  - 写动作改用 `useMutation`，仍按 `serialQueue` 的先后顺序写。
  - **不做乐观更新**：等后端写完，用它返回的视图换掉旧的，再让慢视图失效重取。

### 删除的旧代码
- `shortline/reviewCache.ts`。
- `loadMarketOverview`、`failedView`，以及 `NOTIFY_CHANGED`。
- `ThemeMarketClose`：没有任何地方用到它。
- 页面、面板、分页上所有的 `refreshNonce`、`revision`、`onBusy` 参数。

## 前后数量（`desktop/src`，按行计数）

| 指标 | 改造前 `6f402a9` | 现在 |
|---|---|---|
| `useEffect(` | 311 | 271 |
| `useState` | 939 | 847 |
| 存活标志（`let active/alive/… = true`） | 41 | 18 |
| `refreshNonce` | 175 | 1（注释） |
| `useQuery` / `useQueries` / `useMutation` | 0 | 38 |
| 文件数 / 行数 | 413 / 52189 | 417 / 52110 |

## 行为差异（有意为之，记一笔）
- **强制刷新途中**，屏上保留旧内容直到新的回来（TanStack 的默认做法）。以前每日复盘会先把业务日撤下。现在由 `dataReady` 包含「盘面查询不在取」来保证刷新当帧不能发起 AI 复盘，提示词里会写【加载中】。
- **分页视图（历史与统计）点刷新失败时**，留着上一次的内容并标一句「最近一次刷新没取到」。以前只在静默刷新失败时这样做，非静默的会整块换成失败。
- **首取进行中点刷新**会并进那次请求，因为它本来就是刚从后端取的。已经有内容时点刷新，会撤掉在途请求并带 `refresh=1` 重发。

## 测试
- 新增 `test/query_hooks.test.ts`：预置查询缓存后渲染，断言交易日志、盯盘轮询、未读数、复盘分页视图里用户看得到的内容。
- 改写的测试：
  - `shortline_revisit`：去重、强刷带 refresh、跨收盘、按内容定新鲜期。
  - `daily_review_context`：`loadPage` 改为测查询请求参数与去重，盘面三组改为测 `overviewOf`，`runReview` / `dataReady` / `tiersReady` 按新变量。
  - `review_feed`：`overviewOf` 的分组进度与超时。
  - `review_tiers`、`shortline_views`、`review_training_shell`、`calendar_task_flow`：页面依赖的模块换成 `useReviewDay`。
  - `notify_inbox`。
- 逐文件串行跑过约 70 个相关测试文件，全部通过。`tsc --noEmit` 干净，`vite build` 通过。全量套件没有跑，留给主负责人。
- 目测：起了 5980 端口的 vite，代理到本机 8770，看了盘面、盯盘、题材三页，都正常出数，控制台没有报错。盯盘轮询约 3 秒一拍，看完已关掉 vite。

## 还没迁的（下一轮）
- **人物与游资**：`Mentor*.tsx`、`Player*.tsx`、`Distillation.tsx`、`PlayerAnalysis.tsx`，约 20 个文件，大多是「进页面取一次 + 存活标志」。
- **研究与报告**：`Research.tsx`、`MyReports.tsx`、`ReportCompare.tsx`、`ReportAnswer.tsx`、`Debate.tsx`、`HistoricalDebate.tsx`、`Tasks.tsx`。后两者靠 `pollWhileVisible`。
- **持仓与自选**：`Watchlist.tsx`、`PortfolioPerf.tsx`、`PortfolioXray.tsx`，以及行情报价 `hooks/useLiveQuotes.ts`。`useLiveQuotes` 和 `lib/pollLoop.ts` 有专门的源码断言测试（`poll_loop`、`market_async`、`quote_snapshot`），迁移时要一起改写。
- **其余**：`Settings.tsx`、`Notes.tsx`、`Companion.tsx`、`Workbench.tsx` 的自选与 K 线、`StockDrawer.tsx`、`KlineCard.tsx`、`SymbolSearch.tsx`、`CommandPalette.tsx`、`UpdateBanner.tsx`、`LivePulse.tsx`、`MonitorStatus.tsx`、AI 侧栏（`core/ai`）。
- **收件箱页本身**（`Inbox.tsx`）的读取和重试仍是手写的。它在 `calendar_task_flow` 里有一组按定时器驱动的行为测试，迁移时要一起重写。
- **复盘快照只沿用了 sessionStorage / localStorage**，没有接 TanStack 的持久化插件。
