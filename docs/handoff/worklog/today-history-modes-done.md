# 今日页、历史与统计页两种模式：完成记录（2026-12-03）

照盘面、题材两页的做法，给「今日（盯盘）」和「历史与统计」加上信息流和全屏看板两种模式。截图自查用了本机真实行情：12-03 盘中 10:55（今日），12-02 收盘（历史与统计）。窗口是 1440×900，手机宽度 390 看了历史与统计的信息流。

## 1. 共用件
- `review/feed/FeedBar.tsx` 改成泛型 `FeedBar<T>`。「只看变化」开关、目录名 `label`、快捷键分组 `group` 都变成可选项。新增 `target` / `onPick`：地址里的章节变了就滚过去，点目录时把章节写回地址。盘面页的用法不变。
- 新增 `review/feed/Flow.tsx` 和 `flow.css`。
  - `FlowHero`：页头的一句话结论，带规则 ⓘ。
  - `FlowChapter`：`section#review-<id>`，章节头包括一句话、最多 4 个读数和右侧控件。退出看板时按 `section[id^='review-']` 回到原位。
  - `FlowPanel`：priority 3 的面板默认折叠。
  - `.flow-cols`：容器宽 1100 以上时两栏。
- 新增 `immersive/boardBits.tsx`，有两个组件。
  - `BoardHero`：结论，`lead` 控制前一段还是前两段用大号字。
  - `BoardMetrics`：读数带。
- `useImmersiveDay({ blocks })`：历史与统计看板不取盘面块。
- 进出地址都在 `immersive/statsRoute.ts`。
  - 历史与统计：看板 `/shortline/stats/immersive`，地址带 date、mode。
  - 今日：看板 `/watch/immersive`。
  - 两个看板的路由都已登记进 `router.tsx` 和 `workspaceRoutes.ts`。

## 2. 历史与统计
### 注册表与读数
- 面板注册表在 `shortline/statsBoard.ts`，是信息流和看板的单一来源。四章各对应一个场景，共 14 个面板：
  - 近 5 天：热度、龙头谱系
  - 情绪历史：历史位置、较前日、六项走势、逐日读数
  - 涨停样本：口径提示、首板封板时间曲线、按打法分开看
  - 结构变化：结论、市场结构移位、字段变化、制度事件
- 总览场景另有 8 格。`statsBoardIssues()` 自检重复、越界、重叠、漏排。
- 读数规则在 `shortline/statsReadings.ts`，都是纯函数：
  - 每章一句话和读数
  - 页头四段结论：近 5 天涨停首尾、几项到了历史两头、全体涨停次日均、结构是否移位
  - 吸顶条 4 个核心读数
- 缺哪章就不写哪段，没取到写「—」，不写成 0。

### 取数与拆分
- 取数抽成 `shortline/statsDeskData.ts` 的 `useStatsDesk`，信息流和看板共用同一份缓存。
  - 情绪历史和涨停样本的窗口天数放在这里。
  - 页面上下文 `useStatsAiPage` 把四章摘要合成一份，交给 AI 助手。
- 原来四个 Tab 的组件拆成可复用的面板：
  - `WeeklyHeat`、`WeeklyLineage`
  - `StatsView`、`DiffView`、`SeriesTable`
  - `SampleCaveat`、`SamplesWindow`、`StrategyGrid`、`SamplesExcluded`
  - `StructureVerdict`、`ShiftView`、`DriftView`、`RegimeView`
- 原 Tab 的画法不变，面板画法统一登记在 `statsPanels.tsx`。

### 信息流（`shortline/StatsFeed.tsx`）
- 四个 Tab 合成一条信息流：页头结论，然后是吸顶目录（每章带一个短读数），再往下依次是四章。
- 地址 `/shortline/weekly|history|samples|structure` 表示打开时滚到哪一章。点目录换章时用 replace 写回地址，`symbol`、`returnTo` 照带。
- 情绪历史和涨停样本第一次取要几十秒，所以滚到附近 600px 才开始取。
- 原来的「统计视图」分段切换删掉了；页头分段只在报告类页面出现，名字叫「报告类型」。

### 看板（`immersive/StatsImmersive.tsx`）
- 五个场景：
  - 0 总览：结论、读数带、热度、历史位置、较前日、封板曲线、谱系、结构移位
  - 1 近 5 天
  - 2 情绪历史
  - 3 涨停样本
  - 4 结构变化
- 顶栏状态写「截至 MM-DD 收盘」。
- 退出规则：
  - 停在某章的场景上退出，回那一章。
  - 停在总览上退出，回进来时那一章；进来的不是统计章节时回近 5 天。

## 3. 今日（盯盘）
### 注册表与读数
- 面板注册表在 `shortline/todayBoard.ts`，共 13 个面板：
  - 昨日复盘、今日待验证、竞价快照、竞价最强、昨日梯队
  - 收盘定稿、指标带、情绪路径、验证条件、各时点读数
  - 状态行、行情池、盘中异动
- 每个面板记着两件事：在四个阶段（盘前 / 竞价 / 盘中 / 收盘后）各排进信息流的哪一章，以及看板格子的位置。`todayBoardIssues()` 自检。
- 各阶段信息流的章节顺序：
  - 盘前：昨日复盘 → 今日计划 → 行情与异动
  - 竞价：竞价 → 昨日梯队 → 行情与异动
  - 盘中：盘中读数 → 行情与异动 → 情绪路径与验证
  - 收盘后：收盘定稿 → 情绪路径与验证 → 行情与异动
- 读数规则在 `shortline/todayReadings.ts`，都是纯函数。
  - 用到的数据：最新时点快照的全市场家数、昨日涨停股中位和红盘比例、昨日梯队的红绿和封住数、异动条数。
  - 持仓、浮动盈亏一律不进读数，有单测守着。

### 信息流（`shortline/TodayDesk.tsx`）
- 页面依次是：「此刻」一句话（状态行在里面）、吸顶目录（今日目录），然后按阶段排章节。
- 每章开头是一句话和读数，再放原来的面板。
- 计划、竞价、路径三章用两栏。
- 「沉浸式 F」按钮放在目录右侧。回看历史日时这个按钮放在页头。

### 看板（`immersive/TodayImmersive.tsx`）
- 四个场景：
  - 0 总览：此刻、读数带、情绪路径、验证条件、行情池、盘中异动
  - 1 盘前与竞价
  - 2 盘中读数
  - 3 行情与异动
- 13 个面板全部有格子。
- 回看历史日时，实时面板（行情池、异动、竞价最强、梯队此刻涨幅、状态行、收盘定稿）明说「只在看今天时实时刷新」，不拿今天的行情冒充那一天。
- AI 上下文沿用 `liveSummary`，回看时不登记。
- 为放进看板格子，`LiveTab` 加了 `PoolTile`、`AlertTile`；`LiveView` 加了 `alerts` 开关。

## 4. 入口、快捷键、地址
- 两页的入口和盘面、题材相同：`ImmersiveEntry` 按钮加 Shift+F（合并 `round-2026-12` 后由 F 改为 Shift+F，裸 F 留给键盘精灵）。
- 看板里的快捷键：数字键切场景，← → 翻场景，Esc 分层退出，巡航和真全屏照旧。
- 信息流里 Shift+↑↓ 随时跳章；J / K 只在焦点落在信息流（`.review-feed`）里时跳章，别处交给键盘精灵。
- 「只看变化」开关改用公共的 `Switch` 组件；新增和挪动过的界面文字用全角标点。
- 场景号写进地址 `?scene=`。

## 5. 验证
- `npx tsc --noEmit -p .` 通过。
- 新测试 `test/today_stats_modes.test.ts`，6 例全过，覆盖这些内容：
  - 两份注册表的自检
  - 1 号以后的场景放下全部面板
  - 历史与统计读数：用 `shortline-views-2026-10-09.json` 验
  - 今日读数：阶段、此刻结论、各章读数、持仓不出现
  - 看板总览和信息流章节的渲染文字（SSR）
  - 看板退出规则
- 相关测试逐个串行跑，全过：
  - `review_training_shell` 已按新的信息流改了断言
  - `lazy_routes` 的懒加载数 31→33
  - 其他：`shortline_views`、`shortline_watch`、`theme_board`、`review_feed`、`review_panels`、`immersive_state`、`hotkeys`、`abnormal`、`home_agent`、`table_sort`、`symbol_search`、`workspace_phase2`
- 全量套件没有跑，由主负责人集中跑。
- 截图自查：
  - 历史与统计：信息流顶部、点目录跳到涨停样本、看板总览和场景 2–4、Esc 回到对应章节、390 宽手机（没有横向滚动）。
  - 今日：盘中信息流、看板总览和场景 1–3、Esc 回到 /watch。
- 截图中发现今日看板总览的结论被截成「涨停 48、炸板 11、…」，改成只有阶段用大号字、读数放小字一行。

## 6. 没验证到的
- 真全屏（浏览器全屏 API）、巡航的自动翻页节奏。
- 今日页的盘前、集合竞价、收盘后三个阶段，只有单测，没在真实行情下看过；截图时正好是盘中。
- 今日页的手机宽度，以及 1920×1080。
- 情绪历史和涨停样本冷启动要几十秒，看板里这两个场景首次进入时长时间是加载态。
- 观察到一条数据问题（不是这次改动引入的）：近 5 天热度里 2026-11-27 的涨停家数显示 417，明显异常，需要查取数端。
