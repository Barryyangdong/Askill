# 沉浸式复盘：完成记录（w3/immersive）

工作区 `/home/claude/wt/immersive`（分支 `w3/immersive`，基于 `50d18fb`），3 个提交，没有 push：

| 提交 | 内容 |
|---|---|
| 9a7fc6d | feat(review)：面板注册表；6 段版面从注册表派生；面板支持 feed / board 两种容器 |
| c28084e | feat(immersive)：沉浸式复盘全屏看板（路由、入口、7 个场景、顶栏、放大、巡航、退出回原位） |
| 11eb813 | test(immersive)：注册表覆盖 / 场景状态 / 地址同步单测；排布按看板自身大小分档；输入法判断 |

## 一、做了什么

- **入口**：盘面页头部按钮「沉浸式 F」和快捷键 F → `/shortline/immersive?date=&mode=&scene=`。点击 / 按键那一下请求浏览器真全屏（Fullscreen API，支持时用 Keyboard Lock 把 Esc 留给页面）；直接打开地址（分享、刷新）没有用户手势，页面仍铺满窗口，顶栏有「全屏」按钮（F）。
- **外壳**：页面是一个铺满窗口的固定层（z-20，低于个股抽屉 z-30、命令面板 z-60），挂在原 Layout 下面，所以 ⌘K、⌘J、个股抽屉、交易日地址同步照常；侧栏 / 常规顶栏 / 手机底栏靠 `html[data-immersive]` 隐藏（样式在 immersive.css，Layout.tsx 一行没改）。AI 侧栏并排打开时看板让出右侧并自动转成分页排布。
- **顶栏 52px**：品牌 · 交易日步进（`usePageTradingDay`）· 定稿状态（加载中 / 盘中 / 收盘定稿 HH:MM / 这一屏没取全）· 7 个场景导航（序号、短名、关键读数如「涨停 146」「情绪 82 升温」「最高 5 板」，加载中琥珀点、有没取到的橙点、就绪不显示）· 快捷键提示（≥1800 宽才显示）· 巡航 · 全屏 · Esc 退出。
- **场景**：0 总览（按设计稿：结论 + 7 格指标带 + 上证分时 + 天梯 + 题材强度 + 晋级漏斗 + 赚钱与亏钱 + 昨日涨停反馈），1–6 由注册表排布（12 列栅格）。只挂载当前和相邻场景，横向滑动 220ms（环形最短路，6 → 0 也是往右滑一格）。
- **看板格 PanelFrame**：36px 面板头（标题 · 一句话读数 · 放大），正文内部滚动，左上角细角标；图表高度跟格子走（`BoardChartHeightContext`）。
- **面板放大**：点面板头 / Tab 选中后回车、双击、或点右上角 → 从格子位置长到整屏（WAAPI，220ms），Esc / 「Esc 收回」缩回。放大后明细全部摊开（首板全列、连板明细展开、图表吃满高度）。
- **巡航**：空格开关，每场景 20 秒，顶栏底边细进度条；任意按键 / 点击暂停（这一下按键只用来暂停，不再触发别的）。
- **键盘**：←/→、0–6 切场景；↑/↓ 小屏场景内翻屏；[ ] 换日（全局已有，所有场景联动，总览数字滚动过渡）；Enter 放大；Esc 按层收（浮层 → 抽屉 → 放大的面板 → 退出）；F 浏览器全屏。
- **退出回原位**：来路没变（同一天）就 `navigate(-1)`；在沉浸式里换过日子则回到带新日期的盘面。滚动位置按「当时所在章节 + 偏移」恢复，头 5 秒内容每长高一次重新对位（各块异步加载，单按像素恢复会偏），用户一动就停。实测进入前 2400、退出后 2400。
- **小屏降级**：看板不到 1280×720 时每个场景分两屏（核心面板在第一屏，顶栏显示 1/2），≤760 宽变成单列纵向滚动。
- **炫酷感**：面板按栅格顺序浮现（40ms 间隔 / 180ms）；总览数字滚动到位（RollNum）；结论区光晕随强弱变色（上涨占比 ≥55% 涨色、<45% 跌色、其余中性）；点阵底纹；角标。全部遵守 `prefers-reduced-motion`。没有胶囊、emoji、任意 px 字号；渐变只有点阵底纹和结论光晕两处（设计稿原样）。

## 二、注册表结构

- `review/panelRegistry.ts`（纯数据，测试可直接 import）：
  `PanelMeta { id, title, section, scene(1–6), grid{col,row,colSpan,rowSpan}, priority(1/2/3), feedBlock, bare?, flush?, chart?{reserve,min} }`
  另有 `REVIEW_SECTION_META`（6 段）、`SCENES`（7 个场景：标题、短名、grid-template-rows、keyPanels）、`feedBlocksOf(section)`、`registryIssues()`（重复 / 越界 / 重叠 / 段与场景对不上）。
- `review/panels.tsx`：按 id 接上 `component(PanelProps{data, today, variant})` 和 `takeaway(input)`，导出 `REVIEW_PANELS`、`reviewPanel(id)`。
- `review/panelVariant.ts`：`PanelVariantContext`（feed / board）、`BoardChartHeightContext`、`BoardExpandedContext`。
- `review/sections.tsx`：`REVIEW_SECTIONS` 由注册表派生（段顺序、每段的块）。合成一块的版式写在 `FEED_RENDER`（键 = 段.块），没写的块按注册表逐个画组件；`AUX_BLOCKS` 是两条不是面板的块（数据不全提示、看今日盘中）。信息流的 DOM 和原来一致。
- 沉浸式侧：`immersive/scenes.tsx` 的 `SCENE_DEFS`（1–6 直接来自注册表，0 是 8 个摘要格，各带 `focusId` 指回注册表面板）。

## 三、场景与面板对照表（35 个面板）

| 场景 | 面板 id（标题） |
|---|---|
| 1 市场全景 | band 收盘指标带 · indices 主要指数 · intraday 上证指数分时 · breadth 个股涨跌分布 · limits 涨跌停家数（15 日）。成交额在指标带里 |
| 2 短线情绪 | rhythm 市场情绪节奏 · cycle 涨停池周期位置 · feedback 分板位反馈 · moneyEffect 昨日涨停股表现 · consecPremium 连板溢价 · lossEffect 亏损分布 |
| 3 涨停与接力 | ladder 连板天梯（含晋级漏斗）· boardMetrics 打板指标 · firstboard 首板明细 · brokenPool 炸板池 · lianban 连板股成交明细 · seal 封板质量 · boardSystem 不同涨跌幅制度表现 |
| 4 题材与资金 | themeTree 当日题材 · tiers 涨停行业分布 · timing 首封时段与行业分布 · flow 行业资金流向 · turnover 个股成交额前 20 · dragonTrend 龙虎榜成交趋势（含净买卖摘要）· dragonSeats 龙虎榜席位明细 |
| 5 风险与验证 | events 关键盘面事件 · abnormalNear 严重异动预警 · abnormalDisclosures 严重异动公告 · abnormalMonitor 严重异动监控中 · checks 昨日条件验证 |
| 6 市场背景 | trendTable 指数中长期位置 · amounts 两市成交额趋势 · valuation 估值与国债 · margin 两融余额 · global 全球指数 |
| 0 总览（摘要，可重复） | 结论 · 指标带(→band) · 上证分时(→intraday) · 天梯(→ladder) · 题材强度(→themeTree) · 晋级漏斗(→ladder) · 赚钱与亏钱(→events) · 昨日涨停反馈(→moneyEffect) |

## 四、对共享文件的改动（和 w3/feed 合并时注意）

接线（最小）：
- `router.tsx`：+1 条路由 `/shortline/immersive`（懒加载，排在 `:tab` 前）。
- `lib/workspaceRoutes.ts`：`WORKSPACE_PATHS` 加 `/shortline/immersive`。
- `pages/Shortline.tsx`：import + 页头动作区一行 `{tab === "today" && !blocked && <ImmersiveEntry />}`（按钮、F、退出后的滚动恢复都在这个组件里）。
- `Layout.tsx`：没改。

面板组件（都是向后兼容的可选项，信息流渲染不变）：
- `components/ui/Panel.tsx`：board 容器下不画外框和标题，只留 meta / actions 行；新增可选 `variant`。
- `components/ui/EChart.tsx`：读 `BoardChartHeightContext`，有值就用它当高度。
- `components/ReviewMarketCharts.tsx`：导出 `ReviewIndexIntraday`、`ReviewLimitTrend`（原来只导出合体）。
- `review/blocks/Background.tsx`：`BackgroundCharts` 加 `only?: "trend"|"amount"|"margin"|"valuation"`（成交额、两融两块提成变量，内容没动）。
- `review/blocks/FundsCards.tsx`：`FundsCards` / `HistoricalFundsCards` 加 `only?: "flow"|"turnover"`。
- `components/ReviewDragon.tsx`：`only?: "trend"|"seats"`。
- `components/ReviewAbnormalAlerts.tsx`：`only?: Kind`，单独成格时小标题只留只数。
- `review/blocks/Lianban.tsx`：board 下直接展开、不显示折叠标题，且不改写会话里的折叠状态。
- `review/blocks/LadderBoard.tsx`：放大时首板全列。
- `review/blocks/BreadthCard.tsx`：board 下横轴标签允许自动隐藏重叠。
- `shortline/FactsPanels.tsx`：「不同涨跌幅制度表现」标题加 `data-panel-title`（看板里隐藏重复标题）。
- `review/sections.tsx`：整体改为从注册表派生（见上），对外 API（`REVIEW_SECTIONS`、`ReviewSections`、`SectionSlots`、`SectionDef`）不变，`BlockDef` 多了 `panels`。

没有抽新的独立组件：写死在 `ReviewBoard.tsx` 里的首板明细折叠、`TodayTab` 各 section 里的卡片，注册表里直接用现有的 `FirstBoardPanel`、`CycleCard`、`MoneyEffectCard`、`ConsecPremiumCard`、`Matrix`、`LossEffectSection`、`SealQualitySection`、`BoardSystemSection`、`ThemeTreeView`、`Themes`、`Ledger`、`ReviewCheckSummary`。取数没动 `Shortline.tsx`，沉浸式自己的 `useImmersiveDay` 照同一口径调同一批接口（同一份缓存）。

测试：新增 `test/review_panels.test.ts`（4 例）、`test/immersive_state.test.ts`（9 例）；`test/lazy_routes.test.ts` 懒加载 29→30、路径 38→39。

## 五、验证

- `npx tsc --noEmit`、`npx vite build`：通过（仍有 echarts chunk >500KB 的旧警告）。
- `npm test -- --test-concurrency=1`：703 例，701 过，2 失败 = 基线的 `distillation`、`kline_http_compat`，没有新增。浏览器类测试临时软链了 `orchestrator/node_modules`，已删除（中途误提交过一次，已从历史里去掉）。
- Playwright 实测（1440×900）：F 进入 → ←/→、数字切场景，地址跟着变 → Esc 退出回 `/shortline`，滚动 2400 → 2400；放大后 Esc 只收回面板；抽屉开着时 Esc 只关抽屉；命令面板开着时 Esc 只关面板；巡航中按字母键只暂停、不弹键盘精灵；`[` 换日后地址带 `date=`。
- 没有实测的：浏览器真全屏和 Keyboard Lock（无头浏览器没法验证），代码路径是标准 API 调用；横向滑动和放大动画只验证了起止状态，没有逐帧看。

## 六、遗留

- 模拟数据没覆盖的面板在截图里是真实的空态 / 出错态：行业资金流向、龙虎榜两块、两融、估值、昨日条件验证。这几格在有数据时的密度没有肉眼验证过。
- 老块内部版式没动（按分工不改 blocks 内部）：打板指标的 15 日图多根 y 轴标签会重叠；涨停行业分布的卡片偏重；各老块头部还带着日期徽章，和顶栏日期重复。看板里只是收掉了它们的外框、标题和孤立图标。
- 看板格里隐藏组件自带标题靠的是 CSS（`.imm-content h3 { display:none }` 等）。以后某个面板在正文里真要用 h3，会被一起藏掉，需要改用别的标签或加例外。
- 盘中时态：沿用盘面页口径原样传 `mode="live"`；「这一页不支持 live」的问题归 w3/feed 修，这里没处理。
- 模拟数据换日后仍返回 11-23 的内容，所以「换日联动」只验证了地址和请求，没看到真正换了一天的数字滚动。
- 手机宽度只做了能用（单列滚动），没有截图细看。
- `Board` 里用了两个模块级 ref（收回面板、当前场景屏数）给外层按键处理用，能用但不优雅。

## 七、截图清单（`/home/claude/work/shots-immersive/`）

- 7 个场景：`1920-scene0…6.png`、`1440-scene0…6.png`
- 面板放大：`1920-focus-ladder.png`、`1920-focus-rhythm.png`（双击）、`1440-focus-ladder.png`、`1440-focus-firstboard.png`（Tab + Enter）
- 个股抽屉：`1920-drawer.png`、`1440-drawer.png`
- 其它：`1440-cruise.png`（巡航进度条）、`1440-ai.png`（AI 侧栏并排，自动分页）、`1440-palette.png`、`1440-loading.png`（骨架）、`1440-blocked.png`（整屏没取到）、`1440-scene0-paper.png`（纸主题）、`1440-day-prev.png`、`1024-scene0.png` / `1024-scene3.png`（小屏分页）、`1440-entry-page.png` / `-after-f.png` / `-exit.png`（进出流程）

截图数据：复用 `/home/claude/work/tools/pages/mock_data.py` 和 `integration/shoot_final.py` 的拦截与固定时钟（2026-11-23 15:35），另在 `/home/claude/work/tools/immersive/extra_mocks.py` 补了炸板池、严重异动两份虚构数据。脚本 `/home/claude/work/tools/immersive/shoot.py`。都不在仓库里。截图用的 vite（5961）和 API（8791）已关闭，没有残留进程。
