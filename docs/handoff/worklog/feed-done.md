# 盘面复盘 · 非全屏模式（信息流）：完成记录（w3/feed）

工作区 `/home/claude/wt/feed`（分支 `w3/feed`，基于 `50d18fb`），7 个提交（079dcdf … edfcb66），没有 push。
我起的 vite（5977）已关，`orchestrator/node_modules` 临时软链已删；5961 上的 vite 是沉浸式那边的，没动。

## 一、做了什么

页面从「一栏到底的长表单」改成信息流，结构是：

```
盘中说明条（只在顶栏切到「盘中」时出现）
结论区：今日结论（程序按规则拼）+ 较昨日一句 + 日期 / 定稿状态（淡色光晕随强弱取色）
指标带 8 格（每格独立加载）
吸顶条：摘要行（滚过结论区后出现）+ 章节导航（滚动联动）+ 只看变化
6 章：每章 = 一句话读数 + 2–4 个关键读数 → 整行核心面板 → 主列 + 窄侧列 → 明细折成一行
```

逐条对照规格：

| 规格 | 实现 |
|---|---|
| 吸顶摘要条 | `review/feed/FeedBar.tsx`。滚过结论区后出现一行：结论短句 + 涨停 / 跌停 / 最高板 / 炸板率（各带较昨日）+ 第几章 / 6 + 回到顶部；底边一条细线是整页阅读进度 |
| 章节导航滚动联动 | 同上。每章名旁有状态点（空心 = 还在取、灰 = 就绪、亮 = 较昨日有显著变化、琥珀 = 读数没取到）和一句短读数；当前章下划线随章内阅读进度推进。J / K 换章，数字 1–6 直达；程序跳转后面板陆续挂载会挤位置，900ms 内自动再对齐，用户一滚就停 |
| 每章一句话 + 关键读数 | `review/feedMeta.ts` 的 `FEED_CHAPTERS`（纯函数，规则在每章标题旁 ⓘ 里原样展示） |
| 按优先级排布 | 1 整行 / 主列大卡；2 主列两两并排或进侧列；3 默认折成一行摘要（「首板明细 · 132 只 · 展开」）。折叠和「展开全部」记在本机（localStorage） |
| 说明 / 口径进 ⓘ | 面板统一外壳的 ⓘ；组件里原来的「说明」「口径」折叠用 CSS 收成 ⓘ 浮层 |
| 宽屏两列瀑布 | 内容区 ≥1100px：主列 + 328px 侧列（≥1560px 时 380px）；窄了侧列排到主列后面自动成两列 |
| 加载 | 见第二节。明细面板滚到附近才挂载、挂载才发请求；分档 / 指标 / 资金三组查询也改成面板要了才取 |
| 盘中时态 bug | 见第二节 |
| 柱图异常值 | 见第二节 |
| 只看变化 | 吸顶条右侧开关。指标带只留有显著变化的格，章节读数只留变化的，面板只留核心面板和关注读数有显著变化的，每章末尾写明收起了几块 |
| 较昨日标记 | 面板标题旁「较昨日 炸板率 −17.0点 ▼」，转热红、转冷绿 |
| 回到顶部、章节进度 | 吸顶条里 |
| 移动端 | 390 宽：指标带两列，章节读数换行，侧列并入主列，摘要行只留两项读数 |
| 沉浸式入口 | 按分工没做；`ReviewBoard` 留了 `actions` 属性，传进来的节点显示在吸顶条右侧 |

规格之外补的：面板进入视口时 180ms 浮现一次（遵守 prefers-reduced-motion）；面板左上角细角标、点阵底纹（按设计稿）；表格行悬停；天梯每层名单最多露 7 行、层内滚动；三所家数改成带涨跌比例条的三行读数；主要指数在侧列改成一行一个；结论行换行时分隔点不落在行首。

## 二、三个真实问题：原因与修法

### 1. 顶栏切「盘中」整屏报「这一页不支持看法 "live"」
- **原因**（代码确认）：后端 `orchestrator/src/finance/page_queries.ts` 里 `CLOSED_MARKET_REVIEW` 声明了 `modes: []`，`review / review_limits / review_breadth / review_trend / review_indicators / review_funds` 全部只有收盘口径；`service.ts` 的 `pageQuery` 对没声明的 mode 抛 `bad_mode`。前端 `Shortline.tsx` 在盘中时态把 `mode="live"` 传给盘面和市场解读，`readDailyMarket` 原样带上 `mode=live`，三组查询全部被拒，整屏报错。
- **修法**：
  - 前端 `review/tense.ts` 的 `resolveTense()`：只有市场快照认 live，盘面和市场解读要「盘中」时回落到收盘口径，`useMarketReview` 里统一处理，并在 `ReviewData.fellBack` 上标出来。万一别处仍把 live 传过去，`isModeRejected()` 认出这类报错，不当成取数失败。
  - 页面顶上出一条说明（`review/feed/LivePulse.tsx`）：当天盘中的涨停 / 炸板 / 跌停、上涨 / 下跌家数和取数时刻，说明「下面是 xx 收盘的数据」，给「去今日页」「切到收盘」两个出口。不在交易时段时写「未在交易时段」。
  - **后端小改**：新增查询 `review_pulse`（盘中那一屏的情绪计数 + 涨跌分布两块，沿用垂类上下文的 `[live]`）。没有改 `review_*` 的 modes，也没改报错文案。测试在 `orchestrator/test/page_query.test.ts`：收盘查询带 live 被拒、脉搏带 live 通过校验并注入当天日期。
- 没做的：盘中时态下把整页换成当天盘中数据。后端按日的收盘核验（`verifyBusinessDate`）和前端的归档缓存都是收盘口径，要改得动整条取数链。

### 2. 指标带 6 格长期骨架、「个股涨跌分布」一直空
先说明：这是读代码得出的原因，沙箱里取不到真实行情，没法在用户机器上复测耗时。
- **原因一（字段依赖，不是字段对不上）**：炸板率、昨涨停今中位、1进2 三格的当日值只认 20 日情绪历史（`shortline_history?days=20`）。后端 `history.ts` 每个交易日要算一遍 `cn_shortline_daily`（约 4 次上游请求、并发 3），注释里写着冷缓存实测 82 秒。这三格在它回来前一直是骨架，而当日值其实在已经取到的「今日情绪」那一块里就有。
- **原因二（互相等）**：涨停、跌停、最高板和「个股涨跌分布」用整屏的 `ovDone` 判断是否结束，`ovDone` 要等 `review_limits / review_breadth / review_trend` 三组全部回来。`review_breadth` 走通达信全市场盘后日包（`cn_market_breadth_history`），`review_trend` 取 8 条指数 300 天，任何一组慢，其余格子和涨跌分布都跟着挂骨架。后端单个端点的超时是 180 秒，前端没有任何超时。
- **原因三（抢连接）**：首屏一次发 22 个盘面请求，面板全部挂载、全部取数；同源 HTTP/1.1 下浏览器每个源 6 条连接，慢请求会占住连接。
- **修法**：
  - 指标带每格独立：当日值谁先到用谁（整屏那一组 → 今日情绪那几块 → 情绪历史 → 涨跌停序列），不等别的格。「较昨日」和分位是后补的。
  - 情绪历史分两步：先取近 5 日（只为较昨日），回来后再取近 20 日（补分位），串行不抢上游。
  - 三组查询各自上报进度（`OverviewParts`：loading / done / error / timeout）。45 秒没回先标超时让这一轮结束，请求不撤，回来了照常补上。
  - 单格等 8 秒写「比平时慢 · 重试」；所有来源都回来仍没数写「没取到 · 重试」。涨跌分布没取到时写出后端给的原因并给重试，不再是空白块。
  - 明细面板滚到附近才挂载；`review_indicators / review_funds / review_tiers` 改成面板要了才取。首屏不滚动时盘面请求 22 → 14 个。
- 用模拟的慢接口验证：三组查询 + 情绪历史 + 两块今日情绪全部挂住时，8 格里 5 格立即有数，其余 3 格 8 秒后给出「比平时慢 · 重试」（`d-slow.png`）。

### 3. 15 日柱图被异常值压扁
- **原因**：`ReviewLimitTrend` 的刻度按全体最大值定，417 把平时 30–60 的柱子压到看不清。
- **修法**：`review/outlier.ts` 的 `clipOutliers()`。规则：至少 5 个读数；先按 Tukey 远离群栅栏（Q3 + 3×IQR）找疑似值，还要 ≥ 其余最大值的 2 倍才截断；截断的柱子超过读数的四分之一就不截。刻度按其余日子定，截断的柱子画成「主体 + 断口 + 柱头」，柱头标真实值，图下写一句说明，悬停提示也标明已截断。平常日子（如 146 对 118）不触发，刻度和原来一样。

## 三、feedMeta 结构（给注册表合并用）

文件 `desktop/src/verticals/finance/review/feedMeta.ts`，纯函数，不引 React。

```ts
FEED_PANELS: Record<string, FeedPanelMeta>      // 键 = `${章节 id}.${面板键}`
interface FeedPanelMeta {
  id; section; title;
  priority: 1 | 2 | 3;                           // 1 核心 / 2 重要 / 3 明细（默认折叠）
  place: "hero" | "full" | "main" | "half" | "side";
  chrome: "own" | "inner" | "bare";              // 统一外壳 / 组件自带头 / 无外壳
  defaultOpen?; summary?(r): string;             // 折叠成一行时的摘要
  watch?: ChangeKey[];                           // 关注的读数：较昨日标记、只看变化
  keep?; info?; clamp?; lazy?;
}
feedPanelMeta(id, section)                       // 没登记的面板按「重要 / 主列 / 自带头」兜底
defaultOpen(meta) / foldSummary(meta, r) / panelVisible(meta, r, onlyChanges) / panelChanges(watch, r)

FeedReadings                                     // 一份扁平读数，review/feed/readings.ts 的 collectReadings() 产出
CHANGE_DEFS / readingChange(key, r)              // 显著变化阈值与判定
FEED_CHAPTERS / chapterReadout(section, r)       // 每章一句话 + 关键读数；CHAPTER_RULES 是规则原文
coreReadings(r) / changeSentence(r) / moodOf(r)  // 吸顶条 4 项、结论区副句、光晕强弱
```

面板键的来源：
- 和 `review/sections.tsx` 的 block 一一对应、直接沿用 `章节.key` 的：`market.band / notices / charts / indices / breadth / live`、`relay.metrics / lianban / broken`、`themes.tiers / funds / dragon`、`risk.alerts`、`background.charts / global`。
- 一个 block 拆成几块、键是我起的：`market.exchanges`（从 breadth 拆出三所家数）、`emotion.rhythm / cycle`（原 rhythm block）、`emotion.money / premium / matrix / loss`（原 today 插槽）、`relay.ladder / firstboard`（原 ladder 插槽）、`relay.seal / system`（原 seal 插槽）、`themes.tree / timing`、`risk.events / check`（原 today 插槽）。拆分和画法在 `ReviewBoard.tsx` 的 `custom` 表里。

## 四、对共享文件的改动

- **没动** `review/sections.tsx`、`pages/Shortline.tsx`、`components/ui/Panel.tsx`、`index.css`。
- `pages/DailyReview.tsx`：`ReviewData` 新增 `parts / fellBack / onRetryParts / demand`；`useMarketReview` 新增 `lazyDetails` 选项（不传 = 和原来一样全取）；`loadPage` 里多调一个 `setParts`。
- `lib/dailyMarketOverview.ts`：`loadMarketOverview` 的回调多了第三个参数（各组进度），多了可选的超时参数。
- `review/blocks/`：`MetricBand`（新增可选的 `extra / onlyChanges`）、`BreadthCard`（新增 `part="chart"` 和 `ExchangeBreakdown`）、`IndexQuotes`（新增 `layout="list"`）、`Lianban`（新增 `flat`）。都是可选属性，默认行为不变。沉浸式那边加 `variant` 时这几个文件可能有冲突。
- `components/ReviewMarketCharts.tsx`：柱图截断 + 可选 `height`。`components/ReviewSentimentRhythm.tsx`：可选 `height`。
- `review/useFold.ts`：第三个可选参数 `scope`（默认仍是会话级）。`review/percentile.ts`：`historyReading` 从 `useReviewExtras.ts` 挪进来（原处保留导出）。
- 合并时注意：`sections.tsx` 里 `BreadthCard` 和 `IndexQuotes` 仍用 `d.ovDone`，建议换成 `d.parts.breadth / d.parts.trend`，沉浸式和市场快照才能同样不互相等。

## 五、页面高度

| 视口 | 改造前 | 改造后（默认状态，面板全部挂载后） | 只看变化 |
|---|---|---|---|
| 1440×900 | 9079px，10.1 屏（`shots-pages/d-review-full.png`） | 3647px，4.05 屏 | 2949px，3.3 屏 |
| 1920×1080 | 没量 | 3647px，3.38 屏 | 3015px，2.8 屏 |
| 390×844 | 没量 | 约 7360px，8.7 屏 | 4937px，5.8 屏 |

1440 宽比目标的「3–4 屏」多出约 50px；其中页头（标题 + 副标题 + 刷新，在 `Shortline.tsx`，不归我改）占了 105px。

## 六、验证

- `cd desktop && npx tsc --noEmit && npx vite build`：通过（仍是 echarts chunk >500KB 的旧警告）。
- `npm test -- --test-concurrency=1`：698 例，696 过，2 个失败，就是基线的 `distillation` 和 `kline_http_compat`。
- 新增 `desktop/test/review_feed.test.ts`（8 例）：章节读数规则、折叠摘要与默认折叠、只看变化的判定、异常值截断、盘中时态回落、章节导航、读数归一、三组查询的进度与超时。
- 改了两处旧断言：`daily_review_context`（vm 上下文补 `setParts`）、`review_training_shell`（目录顺序只数吸顶条里的导航链接，页头指标带里跳天梯的链接不算）。
- 后端：`orchestrator/test/page_query.test.ts` 新增 1 例通过；该文件另有 2 例失败是改动前就有的（依赖 Python 取数环境）。`npx tsc --noEmit -p tsconfig.json` 通过。

## 七、遗留

- **快捷键和规格有两处出入**：规格写「J/K 或 ↓↑」，我没让裸的 ↓↑ 换章（会抢走页面滚动），做成 Shift+↓/↑，以及焦点在导航上时 ←→↑↓。数字 1–6 按规格做了，代价是在盘面页直接敲 1–6 开头的股票代码不再唤起命令面板（⌘K 和字母照常）。要不要保留请定。
- 盘中时态只给了脉搏读数 + 回落，没有盘中版的整页。
- 统一外壳隐藏组件自带标题、把标题行里的日期 / 图例挪到外壳头部，是靠 CSS（`:has(> h3)`）做的，没改各组件。沉浸式那边给组件加了 `variant` 之后，建议换成组件自己不画标题，把这段 CSS 删掉。
- 「昨日强势股分板位反馈」「涨停行业分布」「市场背景的四张图」默认折叠了，是为了压到 4 屏；觉得该常开的改 `feedMeta.ts` 里的 `priority` 即可。
- 侧列里「首封时段与行业分布」的行太长，右侧被截掉；组件本身没改。
- 情绪节奏、打板指标等老图表里写死的颜色没动（只套了全局主题）。
- 截图用的是模拟数据。没拦截的接口（严重异动、次日验证）显示的是真实的出错态。模拟数据在盘中场景下收盘日仍返回 11-23，真实环境里回落到的是上一个交易日。

## 八、截图（`/home/claude/work/shots-feed/`）

前缀 `d-` = 1440×900，`w-` = 1920×1080，`m-` = 390×844。脚本和模拟数据在 `/home/claude/work/tools/feed/`（`shoot_feed.py`、`measure.py`、`count_requests.py`），不在仓库里。

| 文件 | 画面 |
|---|---|
| `d-full-s1…s5`、`w-full-s1…s4`、`m-full-s1…s11` | 默认状态逐屏 |
| `*-stuck`、`*-stuck-j`、`*-stuck-2` | 吸顶摘要条收起态；按 J 到下一章；按 2 直达第 2 章 |
| `d-fold-closed / d-fold-open`、`m-fold-*` | 首板明细折叠 / 展开 |
| `*-changes`、`*-changes-2` | 只看变化 |
| `d-slow` | 慢接口：5 格先有数，3 格「比平时慢 · 重试」 |
| `d-empty`、`d-empty-2`、`m-empty*` | 空数据 / 出错：各块写原因和重试 |
| `d-extreme`、`w-extreme` | 涨停 417 家的极端日：柱子截断并标真实值 |
| `d-live`、`m-live` | 盘中时态：说明条 + 回落 |
| `d-paper`、`d-paper-2` | 纸主题 |
