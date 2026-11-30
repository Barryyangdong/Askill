# 三个核心页面重做：完成记录（w2/pages）

工作区 `/home/claude/wt/pages`（分支 `w2/pages`），基于 `5ec15f6`，7 个提交（eba6436…1562122），没有 push。
没有改 `Layout.tsx`、`lib/nav.ts`、`router.tsx`、`core/ai/*`，没有新建 `lib/tradingDay.ts`、StockDrawer、CommandPalette、hotkeys。
页面上的日期选择器和“同日盘中 / 回到默认 / 回到今天 / 刷新”按钮保持原来的接线。

| 提交 | 内容 |
|---|---|
| eba6436 | refactor(review)：拆 DailyReview，6 段版面配置化，修空依赖 effect，结论行 / 漏斗 / 色阶纯函数 + 单测 |
| ae9e07d | style(review)：指标带分位细条、天梯断板合并、强调色收敛（text-primary 清理） |
| 62c3b85 | feat(themes)：题材页两栏，热力矩阵，Tabs nav，J/K，矩阵出错走 DataState，窄屏逐层进入 |
| 7e0f0bc | feat(watch)：今日页按交易阶段切换主视图 |
| 79e8def | fix(watch)：盘前 / 竞价下保留行情池；题材走势对照改单图两线 |
| 1d22759 | refactor(review)：盘面各块的加载 / 空态 / 出错统一走 DataState |
| 1562122 | style(review)：指标带分位挪到变化量一行、标签缩短、首板徽章加宽 |

## 一、做了什么

### 1. 盘面复盘（/shortline）
- **拆 DailyReview.tsx**（1121 → 510 行，只剩取数和三个入口）。各版块是 `review/blocks/` 下的独立组件；6 段版面是 `review/sections.tsx` 里的一份配置数组 `REVIEW_SECTIONS`，盘面（当日 / 收盘归档 / 历史按日取）和市场快照（/watch/market）共用。当日、归档、历史三种来源的差异收进 `useMarketReview()` 返回的 `ReviewData`，JSX 里不再写三遍。
- **effect 修正**：原 `:474 useEffect(() => loadPage(), [])` 改为依赖 `[selectedDay, archived, enabled, mode]`，换日时序号前进、互斥锁放开，上一天晚回来的结果按序号丢弃（`loadSeq`）。`ReviewMarket` 里按 `key={day}` 整树重挂去掉了。展开 / 折叠状态改存会话（`review/useFold.ts`，sessionStorage + 内存），换日、整页重挂都不丢（连板明细、首板明细、首板“展开全部”）。
  注：`pages/Shortline.tsx` 外层的 `<ReviewWorkspace key={date}>` 没动（那是整页工作区的约定，之后接全局交易日时可以去掉，盘面本身已不依赖它）。
- **结论行**（`review/conclusion.ts`，规则在 ⓘ 里原文展示）：`普涨 · 涨停 146 ↑ · 最高 5 板 · 1进2 32% ↑ · 炸板率 14% ↓`。涨跌面标签沿用盘面规则；1进2 / 炸板率变化 ≥5 个百分点、涨停家数变化 ≥8 家才标箭头；颜色按转热红 / 转冷绿（炸板率变低算转热）；缺数整段省略。右侧写日期、星期、收盘定稿 / 盘中。
- **指标带 8 格**（`blocks/MetricBand.tsx`）：上涨/下跌、成交额、涨停、跌停、炸板率（附封板率）、最高连板（点了跳天梯）、昨涨停今·中位、1进2。每格标签 / 22px 数值 / 较昨日变化 / 20 日分位（标签行右侧写数，格底 2px 细条，两头用正文色）。分位直接用“情绪历史”后端算好的（`shortline_history?days=20` 的 `context.items[].percentile`）；成交额、跌停两项情绪历史里没有，用同一算法（`review/percentile.ts`，和 `orchestrator/.../history.ts percentile` 一致）按近 20 日补算。变化量着色按转热 / 转冷，不按正负。
- **连板天梯改横向梯队**（`blocks/LadderBoard.tsx`）：高位在左，5板 → 4板 → 3板 → 2板 → 首板（首板一列更宽，默认 30 只，可展开）；每格是股票徽章（名称 + 首封时间 + 炸N）；断板股放在它没够到的那一层，灰色删除线，悬停显示“昨天 N 板 · 今天跌停 / 炸板 / 没涨停 + 涨跌幅”；断板超过 6 只合并成“另 N 只断板”。中间断层补一列“断层”。
- **晋级漏斗**（`review/funnel.ts` + `PromotionFunnel`）：首板 → 2板 → …，每级写今天只数、`k-1进k 晋级率 promoted/base`（口径同天梯），条长按开方压缩；昨天池子没取到写“—”不写 0。
- 章节锚点导航保留（吸顶，当前项下划线）。各块的加载 / 空态 / 出错统一走 DataState（含打板指标、情绪节奏、炸板池、龙虎榜、严重异动、涨停分档、今日情绪各 Slot）；整屏缺块只出一条“数据不全 · 缺 xx”提示，原因在悬停里。
- 接力段顺序：天梯 + 漏斗 → 首板明细（折叠）→ 打板指标 → 连板股成交明细（折叠）→ 封板质量 → 炸板池。

### 2. 题材（/shortline/themes）
- 三栏改两栏：`grid-template-columns: minmax(360px,.9fr) minmax(0,1.6fr)`。
- 左栏：轮动热力矩阵。色块深浅 = 涨停只数（`shortline/rotationHeat.ts`，按“只数 ÷ 窗口最大值”开方分 5 档，涨色透明度 .16 / .30 / .46 / .64 / .88，深两档白字）；格子无边框；排名移到悬停提示；只有当日（窗口最后一天）只数最多的格子描一圈；选中行 = 底色 + 左侧强调色细条。“轮动矩阵 / 题材目录”“近 5 日 / 近 10 日”“涨停只数 / 当日排名 / 最高板”都是 segment。
- 右栏：题材详情。头部（名称、状态、样本日 ‹ › 、游资观点、管理）→ 读数条（涨停 / 首板 / 连板 / 最高板 / 炸板 / 跌停 / 最早首封 / 口径）→ 走势对照（一张图两条线：题材等权 vs 上证，轴在右，只标最新值）→ 子视图 segment：**成分股 / 题材消息 / 预期与实测**。成分股不分页、可排序（新增“首封”列）、子 Tab 和表头吸顶；行内展开看涨停原因原文和日 K；“盘面驱动线索”收成折叠。去掉了详情里的“当日大盘”卡（和盘面重复）。
- 一屏一层导航：题材复盘 / 题材管理改为 `Tabs variant="nav"`，其余全是 segment / chip。
- J / K（焦点不在表格里时 ↑ / ↓ 也行）切换题材，右侧联动；矩阵里方向键仍按格子走（原逻辑保留）。监听挂在 window 上，先看 `event.defaultPrevented`，输入框、对话框里不触发。
- 矩阵出错：`DataState` 显示“题材轮动没取到 + 原因摘要 + 重试（只重取轮动）”，后端原文放“详情”折叠（`shortline/errorSummary.ts`：ProxyError / ConnectionPool → “连不上数据源 www.szse.cn”，超时 / 401 / 429 / 5xx 各有一句）。

### 3. 今日（/watch）
- 按交易阶段切换主视图（`shortline/TodayDesk.tsx`，`stageOf(phase, trading_day)`）：
  - 盘前：昨日复盘五个数（链到完整复盘）· 今日待验证条件（昨晚写的）· 昨日梯队（按板位分组），下方保留行情池。
  - 竞价：昨日涨停股竞价强弱（分板位、最高标）· 竞价最强 10 只 · 昨日梯队按竞价涨幅排，下方保留行情池。
  - 盘中：指标带（最新时点快照的涨停 / 炸板 / 跌停 / 最高板 / 1进2 / 昨涨停中位，加昨涨停此刻红绿家数）+ 三栏：行情池（昨日梯队 / 自选 / 持仓 / 大票 segment，原“成交额”并进“大票”下面）| 情绪路径图 + 明日验证盘中读数 | 带时间戳的异动流。
  - 收盘后：收盘定稿进度（15:00 快照、涨停池与情绪四项、龙虎榜两融）+ 「开始复盘」主按钮，下面保留当天的行情池、路径和异动。休市日按收盘后看上一个交易日。
- 去掉：两层 Tab（实时动态 / 竞价与盘中）、页头“游资观点台”、页面里堆叠的告警（`GapsAndSource`）和底部“数据状态”折叠。数据源提示、来源、后台监测、覆盖率收进状态行右侧一个“数据 · N 条提示”入口（浮层）。
- 实时数值（现价、今日涨跌、梯队红绿家数、指标带）用 `Num flash`；价格统一两位小数。
- 带 `?date=` 回看历史日：仍是原来的“竞价与盘中时点快照”视图（`IntradayTab`）。

### 4. 强调色收敛
- 三个页面用到的组件里 `text-primary / bg-primary / border-primary` 清掉（FactsPanels、EmotionCards、ReviewCheckSummary、ReviewTiersCard、ReviewAbnormalAlerts、ReviewDragon、ThemeNews、ThemeManagement 股票名、ThemeRotationPanel、ThemeReview、LiveTab、Shortline）。股票名统一 `.stock-name`（正文色、悬停下划线），文字链接改次文字色 + 悬停下划线。
- 每屏强调色：盘面 = 章节导航下划线；题材 = 导航下划线 + 选中行细条 +（展开成分股时）选中行细条；今日盘中 = 异动的两个筛选 chip +（梯队池）板位 chip；收盘后多一个“开始复盘”主按钮。

### 5. 移动端（390）
- 指标带两列网格（盘面、今日、盘中指标带）；结论行缩到 13px。
- 表格改列表行：今日行情池（名称 | 现价 | 涨跌，持仓多一行盈亏）、连板股明细（名称一行 + 字段带标签）、题材成分股（名称 | 板位 | 涨跌，排序按钮横排）。
- 题材逐层进入：先矩阵列表，点题材进详情，详情左上角“‹ 题材”返回（容器 ≤720px）。
- 天梯竖排（每层一段），漏斗两列；今日三栏变单栏。

## 二、组件结构

```
pages/DailyReview.tsx          取数层 + 三个入口
  useDailyMarket()             当日整屏 / 归档：loadPage、AI 复盘(runReview/dataSummary)、分档、指标与资金明细
  useHistoricalDay()           历史日：收盘涨跌分布 + 涨停分档按日取
  useMarketReview({day, recentDay, refreshNonce, mode, section}) → { data: ReviewData, daily, historical }
  MarketOverview / MarketInterpretation / DailyReview(市场快照) / closedReviewPage
review/
  sections.tsx                 REVIEW_SECTIONS（6 段配置）、ReviewSections、SectionSlots（复盘页塞今日情绪各块）
  conclusion.ts  funnel.ts  percentile.ts      纯函数（有单测）
  useReviewExtras.ts           情绪历史 20 日 / 涨跌停 15 日序列（走现有缓存）
  useFold.ts                   折叠状态（会话级）
  review.css                   .stock-name、结论行、指标带、天梯、漏斗、ⓘ 悬停卡、移动端列表行
  blocks/ MetricBand ConclusionLine LadderBoard(+PromotionFunnel) BreadthCard FundsCards(+HistoricalFundsCards)
          IndexQuotes Background(+GlobalSnapshot) Lianban(+DragonSummary) InfoTip common
shortline/
  ReviewBoard.tsx              结论行 + 章节导航 + ReviewSections（插槽：周期、情绪、天梯、封板、题材树、首封时段、关键事件 + 次日验证）
  ThemeWorkspace.tsx           Tabs nav（复盘 / 管理）
  ThemeReview.tsx              两栏 desk、J/K、ThemeMembers（首封列、行内展开）
  ThemeRotationPanel.tsx       热力矩阵（rotationHeat）、DataState 出错
  rotationHeat.ts errorSummary.ts themeReviewDesk.css
  TodayDesk.tsx                stageOf、LiveBand、PathChart、盘前 / 竞价 / 收盘后视图、closeSteps
  LiveTab.tsx                  LiveView（状态行 TodayStatusBar、行情池 segment、异动流、WatchStatusEntry）
  IntradayTab.tsx              useIntraday、latestSnapshot、导出 Auction / PathTable / Checks
  todayDesk.css
pages/Watch.tsx                页头（日期 / 回到今天 / 刷新，接线未变）+ TodayLive / IntradayTab
```

## 三、日期与模式的接线点（接全局交易日条）

| 页面 | 现在从哪读 | 接线点 |
|---|---|---|
| 盘面 | `Shortline.tsx` 的 `?date=` → `ReviewBoard date={date} recentDay={defaultDay}` | `ReviewBoard` props：`date`（所选日，不给 = 默认复盘日）、`recentDay`（最近已收盘日）、`mode?: "live" \| "close"`（默认收盘）、`refreshNonce`。换 `date` 不需要重挂：`useMarketReview` 内部按日重取、丢弃旧日结果。外层 `<ReviewWorkspace key=…>` 可以去掉。 |
| 市场解读 | 同上 → `MarketInterpretation day recentDay` | 同 `MarketProps`：`{ day, recentDay, refreshNonce, mode }` |
| 市场快照 /watch/market | 后端默认日 | `useMarketReview({ section: "snapshot" })`，`daily.switchMode` 切盘中 / 收盘 |
| 题材 | `ThemeWorkspace` 收 `day`（`Shortline.tsx` 的业务日），`?sampleDate=` 是题材样本日 | `ThemeReviewTab` props：`day`、`selectedDate`、`refreshNonce`；`ThemeWorkspace key={day}` 仍在 `Shortline.tsx` |
| 今日 | `Watch` 读 `?date=`；阶段来自 `shortline_watch` 轮询的 `phase` | `Watch({ date?: string \| null, stage?: "pre" \| "auction" \| "live" \| "closed" })`：传 `date` = 回看那天的时点快照；传 `stage` = 强制主视图（不传按轮询）。`TodayDesk({ poll, intraday, stage })` 也可单独用。 |

页面里的复盘日选择器、同日盘中、回到默认 / 回到今天、刷新都还是原来的 URL 接线，没动。

## 四、验证

- `npm ci && npx tsc --noEmit && npx vite build`：通过（仍有 echarts chunk >500KB 的旧警告）。
- `npm test --test-concurrency=1`（临时软链 `orchestrator/node_modules`，跑完已删）：655 例，除 2 个旧失败外全部通过。基线 648 例 646 过，旧失败是 `distillation`“研判保留收盘事实…”（测试没包 Router）和 `kline_http_compat` 实际 HTTP（依赖主目录 .venv），本分支没有新增失败。全量跑时 `watch_workspace_browser` 曾因另一个代理同时占用 5173 端口报 `Port 5173 is already in use`，端口空出后单独重跑通过。
- 新增单测 `test/review_rules.test.ts`（7 例）：结论行规则（阈值、转热 / 转冷、缺数省略、标签现算）、晋级漏斗（首板无率、断层补 0、昨天没取到不写 0、高位合并）、矩阵色阶（5 档、0 / 缺数不上色、深档白字、当日最高并列）、异常摘要。
- 被合理改动打破、已更新的源码断言：
  - `daily_review_context`：`loadPage` 的 vm 上下文加 `loadSeq`；“各自入口”一例改为配置化版面（`renderSection` 收到段定义、`slots` 插槽顺序、文案“市场全景 / 个股涨跌分布”）。
  - `shortline_views`：题材轮动表头只写只数、名次移到悬停提示；加载 / 出错改走 DataState（“题材轮动没取到 数据源响应超时 … 详情 同花顺超时”）。
  - `shortline_watch`：价格统一两位小数（12.00 / 250.50 / 8.80 / 1400.00 / 60.00）。
  - `shortline_today`：Slot 改 DataState 后的加载中 / 没取到文案。
  - `watch_workspace_browser`：重试按钮文案“重试”；行情池改 `Tabs`（tablist / tab / aria-selected）；“成交额”并入“大票”；个股工作台链接文案去掉“↗”。

## 五、遗留

- 盘面里的老块（情绪节奏图、打板指标、龙虎榜、涨停分档、事件树、反馈矩阵、封板质量）只换了状态和强调色，内部版式还是旧的 glass + 图标标题；情绪节奏图的双轴刻度会重叠，`ReviewTiersCard` 的卡片还偏重。
- 今日盘中的指标带来自最近一张时点快照（09:35 / 10:00 / 11:30 / 14:00 / 15:00），不是逐笔实时；真正 3 秒刷新的只有行情池和昨涨停红绿家数。后端如果在 `shortline_watch` 里直接给全市场涨停 / 炸板家数，`LiveBand` 换数据源即可。
- 收盘定稿进度的第 2、3 步是按北京时间判断（15:30 / 18:00），后端没有“已定稿”标志；有了再换。
- 题材页 J/K 监听在 window 上，全局快捷键接好后建议改成“页面注册的行导航”，避免和表格行 J/K 冲突（已用 `defaultPrevented` 兜底）。
- 今日页标题仍是“盯盘”（导航文案归导航那边改）。
- 移动端顶栏的 AI 按钮会压住吸顶的章节导航（Layout 层）。
- 图表里 `ThemePriceChart` 非紧凑版、`PathTable` 还是旧配色（`bg-danger/60` 等，有测试断言）。

## 六、截图

`/home/claude/work/shots-pages/`（`d-` = 1440×900，`m-` = 390×844，墨主题；`-paper` 为纸主题）：
- 盘面：`d-review.png`（首屏：结论行 + 指标带 + 图）、`d-review-ladder.png`（横向天梯 + 漏斗）、`d-review-full.png`（整页）、`d-review-paper.png`、`m-review.png`、`m-review-ladder.png`
- 题材：`d-themes.png`、`d-themes-jk.png`（按两次 J 后联动 + 成分股行内展开）、`d-themes-detail.png`、`m-themes.png`（列表层）、`m-themes-detail.png`（详情层）
- 今日：`d-watch-pre_open.png`、`d-watch-auction.png`、`d-watch-morning.png`、`d-watch-closed.png` 及对应 `m-` 版

截图数据：沙箱取不到行情，用 Playwright 拦截接口，返回构造的 2026-11-23 收盘数据（涨停 146、跌停 3、最高 5 板、人形机器人 39 只；部分由 `desktop/test/fixtures/shortline-2026-10-09.json` 改日期而来）。数据和脚本只在 `/home/claude/work/tools/pages/`（`mock_data.py`、`shoot.py`，`PHASE=pre_open|auction|morning|closed` 切今日页阶段），不在仓库里。没有拦截的接口（资金流、龙虎榜明细、炸板池、严重异动等）显示的是真实的空态 / 出错态。
