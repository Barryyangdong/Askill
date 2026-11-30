# 第二批前端集成：完成记录（askill-review-fixes）

仓库 `/home/claude/Askill`，分支 `askill-review-fixes`，没有 push。4 个提交：

| 提交 | 内容 |
|---|---|
| 22560fb | merge：合入 w2/skeleton（解决 3 个冲突） |
| 0f56bc5 | feat(trading-day)：盘面、题材、今日三页接上全局交易日 |
| 05c442d | fix(desktop)：题材走势图、情绪节奏双轴、手机 AI 入口、横向溢出等 |
| aff9937 | test(orchestrator)：首页删除后 ui_boundary 跟上，Core 注释去掉行业词 |

## 一、冲突怎么解决的

原则：页面结构和内容用 w2/pages 的版本，再加上骨架的改动。两边的功能都保留了。

- `pages/Watch.tsx`：保留 pages 版本：按阶段切换的 TodayDesk、`date / stage` props、`TodayLive`、`today-shell`。按骨架的意图删掉页头的日期框、「同日复盘」「回到今天」「游资观点台」，只留「刷新」。骨架那边的 `/watch/intraday` 双 Tab 和底部「数据状态」折叠不再保留（pages 已经并进状态行，骨架也建议删）。
- `shortline/LiveTab.tsx`：
  - 行情池里没有选择上下文的名称改用 `<StockLink showCode meta={{ boards }} className="stock-name">`。
  - 有选择上下文的仍是点一下就看走势的按钮（pages 的行为）。
  - `StockTable` 的 tbody / tr 接上 `useRowNav`：J/K 移动，Enter 打开抽屉，抽屉跟着当前行。
  - 空态仍走 pages 的 DataState，`data-col` 保留（手机列表行依赖它）。
- `shortline/ThemeReview.tsx`：
  - 非联动模式的成分股名、联动模式行内展开的头部、「盘面驱动线索」列表都改成 StockLink（meta 带板位、涨停原因、题材、样本日）。
  - 骨架里单独的 `theme-member-detail` section 不再用，pages 已经改成行内展开。
  - 骨架自动合并时删了 `href`，但行内展开里的「个股工作台」还在用它，已恢复。
- 自动合并的 `pages/Shortline.tsx` 已经是骨架删掉日期框后的版本。

## 二、接线（全局交易日）

- **口径**（`lib/tradingCalendar.ts`）：
  - `latestClosedDay`：交易日 15:00 之前取上一交易日，15:00 之后取今天，休市日取最近交易日。
  - `latestForMode`：盘中时态取最新交易日（今天），收盘时态取最近一个已收盘的交易日。
  - `calendarForMode`：收盘时态下，今天还没收盘，就按「还没到」处理。
  - `defaultMode`：盘前也算盘中，因为那时今天还没有收盘数据。
- **store**（`lib/tradingDay.ts`）：
  - `computeTradingDay(s, now)` 先定时态，再按时态算「最新」。用户钉了时态，才用它限制能走到哪天；没钉的时候能一路走回今天，到今天自动变回盘中。
  - `setDate` 只在「不钉住也会落到这一天」时才不钉住。例如盘中时段选昨天要钉住，不然又回到今天。
  - `goLatest` 回到当前时态下的最新那天，不改时态。
  - 每 30 秒重算一次交易时段（`phase`），跨过 09:30 / 15:00 时各页会跟着重算。
  - 首屏直接从地址读 `?date=&mode=`。
  - 新增 `usePageTradingDay()`：地址里的 `?date= / ?mode=` 优先，旧书签、站内带日期的链接、浏览器后退第一帧就是那天。新增纯函数 `watchView()`。
- **盘面 / 市场解读**（`Shortline.tsx`）：
  - 日期和盘中/收盘都从 `usePageTradingDay()` 读：钉住某天就传 `date`；跟着最新时不带日期，用后端默认复盘日。
  - 盘中跟着最新时，`ReviewBoard / MarketInterpretation` 收到的是 `mode="live"`、`recentDay=null`，取当天盘中；收盘时收到的是 `mode="close"`、`recentDay=defaultDay ?? td.latest`。
  - 去掉外层 `<ReviewWorkspace key={date}>`。
  - BadDay 的「回到默认」改为 `td.goLatest()`；提示文案指向顶栏交易日条。
  - `useDailyMarket` 外部时态变了会同步切内部 mode，并按新时态重取。以前只有 effect 依赖了它，取数仍用旧 state。
- **题材**：跟着 `Shortline` 的 `head.day` 走，换日子会重挂（`ThemeWorkspace key={day}` 还在）。地址里的 `sampleDate` 由 `paramsForTradingDay` 在换日子时清掉。
- **今日**（`Watch.tsx`）：`date / stage` 来自 `watchView(usePageTradingDay())`。规则：
  - 跟着最新时看实时台。只有收盘时态、且最近已收盘的那天不是最新交易日（盘中时段切到收盘）时，回看那天的时点快照。
  - 钉住今天看实时台，钉住更早的日子看那天的时点快照。
  - 收盘时态强制显示收盘后视图。收盘后或休市时明确切到盘中，强制显示盘中视图。其余情况按后端轮询的阶段。
  - props 仍然可以覆盖。
- **交易日条**：◀ ▶ 和月历都按当前时态裁过的 `navCalendar` 走；「最新」的提示写明是盘中还是已收盘。
- 联动实测（站内跳转，不刷新页面）：
  - 盘面按 ◀ → `/shortline?date=2026-11-20`
  - 点侧栏「题材」→ `/shortline/themes?date=2026-11-20`
  - 切「盘中」→ `?date=2026-11-20&mode=intraday`
  - 去今日 → `/watch?date=2026-11-20&mode=intraday`（回看快照）
  - 按 ▶ → `/watch?mode=intraday`（实时台）
  - 旧链接 `/shortline?date=2026-11-20` 直接打开，条上显示 11-20 周五。

## 三、修复

1. **题材详情的「走势对照」被压扁**：容器高度本身没问题，详情栏 670px，图固定 170px。问题出在展开靠下的成分股时，整栏滚了约 206px，正好停在只露出图底那一条的位置，看起来像被压扁。
   - 改法：行内展开的滚动定位改到详情整栏上（原来对 `overflow: visible` 的表格父元素设 `scrollTop`，没有作用），并把展开行一起露出来。
   - 如果要滚动，至少滚到子 Tab 吸顶的位置：图要么整张都在，要么整张滚走。
   - 整栏加了 `scroll-padding-top: 82px`。
   - 顺带修了一个合并后才出现的问题：题材页的 J/K 被全局键盘精灵抢走，会打开命令面板。现在 J/K 改走 `useHotkey`（页面后登记的先拿到），↑/↓ 仍在页面里监听。
2. **手机顶栏的 AI 按钮压住吸顶章节导航**：骨架之后手机顶栏已经没有浮动的 AI 按钮了（只在导航抽屉里）。现在在手机顶栏里正常排一个 AI 入口（仅手机渲染，不影响桌面测试的 `.first()`），不会盖住章节导航。AI 打开后是底部半屏（z-40），也不压导航。
3. **情绪节奏坐标轴标签重叠**：全局主题把数值轴都放在右边，两根轴叠在一起。现在：
   - 上涨家数轴放左边，最多 4 个刻度，写成 1k/2k。
   - 情绪轴放右边，只标 0/40/60/100，正好是退潮/震荡/升温的分界。
   - 图例并进标题行。
   - 只标最新值和极值，不再每 3 个点标一次。
   - 折线用主文字色。
4. 截图自查时另外修的：
   - 指标带改为按自身宽度（container query）折成 4 列/2 列。原来 AI 侧栏打开时 8 格数值被截断成「4,65…」。
   - 手机横向溢出（`/shortline` 410/390，`/shortline/themes` 516/390），已修到 390/390：
     - Panel 右侧动作区允许收缩，涨跌分布摘要截断。
     - 情绪段网格改成 `grid-cols-1`。
     - ⓘ 悬停卡收起时 `display: none`；题材工具行的卡片往左展开。
   - 章节导航判断当前章节的阈值放宽几像素。
   - orchestrator `tsc` 报错：`ui_boundary.test.ts` 还在导入骨架已删除的 `homeFeatures.ts`。已修，并顺带修好由骨架引入的两条 ui_boundary 失败：首页对话一例、Core 注释里的「复盘」。

## 四、测试结果

- `cd desktop && npx tsc --noEmit && npx vite build`：通过。仍有 echarts chunk 大于 500KB 的旧警告。
- `npm test -- --test-concurrency=1`：682 例，680 过，2 个失败。这 2 个就是基线的旧失败：`distillation`「研判保留收盘事实…」和 `kline_http_compat`「实际 HTTP…」，没有新增失败。用的是 orchestrator 里本来就有的 `node_modules`（实体目录，不是软链），没有新建软链。
  - 新增单测（`test/trading_day.test.ts`，+3 例）：
    - 统一口径（盘前/盘中/15:00/休市）
    - `computeTradingDay` 的时态、最新和钉住，含日历取不到时的兜底
    - `watchView`
  - 更新了两个页面源码测试（`calendar_task_flow`、`review_training_shell`）：harness 补上 `@/lib/tradingDay` 的模拟，因为页面现在读全局交易日。
- `orchestrator npx tsc --noEmit -p tsconfig.json`：通过（修好 homeFeatures 导入之后）。
- `orchestrator test/ui_boundary.test.ts`：12 例 10 过。剩下 2 例在 pages 分支（1562122）上就已经失败（「全局 AI 来源三处口径」「产品能力文案」，和更早的 UI 文案改动有关），不是这次引入的。

## 五、截图（`/home/claude/work/shots-final/`，d = 1440×900，m = 390×844）

| 文件 | 画面 |
|---|---|
| `d-review.png` | 盘面（收盘 11-23） |
| `d-review-chart.png` | 情绪节奏双轴修好 |
| `d-themes.png` | 题材 |
| `d-themes-jk.png` | 按两次 J 联动后，展开最后一只成分股：图整张滚走、子 Tab 吸顶 |
| `d-watch-intraday.png` | 今日（盘中 10:32，默认盘中时态） |
| `d-palette.png` | 命令面板 |
| `d-ai.png` | AI 侧栏，指标带折成 4 列 |
| `d-calendar.png` | 交易日历 |
| `d-drawer.png` | 个股抽屉（从题材成分股的 StockLink 打开） |
| `d-mode-switch*.png` | 换日子 / 换时态后盘面、题材、今日三页联动 |
| `m-review.png` | 手机盘面，顶栏 AI 入口在文档流里 |
| `m-review-scroll.png` | 手机吸顶章节导航，无遮挡 |
| `m-review-chart.png` | 手机情绪节奏 |
| `m-themes.png` | 手机题材 |
| `m-themes-detail.png` | 手机题材详情 |
| `m-watch-intraday.png` | 手机今日（盘中） |
| `m-ai.png` | 手机 AI 底部半屏 |

截图数据的来源：
- 复用 `/home/claude/work/tools/pages/mock_data.py` 的拦截数据。
- 另外拦截了交易日历和 `/api/ledger`（空台账，不让「个人台账读取失败」的横幅挡画面）。
- 浏览器时钟固定在北京时间 2026-11-23 15:35（收盘），今日页用 10:32（盘中）。

脚本在 `/home/claude/work/tools/integration/`（`shoot_final.py`、`probe.py`），不在仓库里，模拟数据也没有进仓库。没拦截的接口显示真实的空态/出错态，例如抽屉里的现价、回看历史日的快照（mock 总是返回 11-23 的数据）。我起的 vite（5942）已经关掉，没有残留进程。

## 六、遗留

- 交易日历只有近 30 天是核对过的。盘前「最新交易日 = 今天」依赖后端 `last_trading_day` 当天就返回今天；如果后端盘前还返回昨天，盘中口径会落在昨天。
- 盘中时态下，题材页仍看后端默认复盘日（盘中时段是上一交易日）：当天盘中没有完整的题材数据，没有做盘中题材。
- `ThemeWorkspace key={day}` 仍会在换日时重挂（题材页内部状态按日重置，属于预期）。
- 今日页回看历史日是旧的时点快照视图（IntradayTab），版式还是老样式。
- 手机 AI 底部半屏会盖住底部 Tab（骨架遗留）；抽屉同样如此。
- ui_boundary 有 2 例旧失败（pages 分支就有），desktop 有 2 个基线旧失败，都没有处理。
- 盘面里其余老块（打板指标、龙虎榜、涨停分档等）的内部版式仍是旧的 glass + 图标标题。
- echarts chunk 大于 500KB 的警告。
