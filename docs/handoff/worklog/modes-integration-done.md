# 盘面复盘两种模式集成：完成记录

仓库 `/home/claude/Askill`，分支 `askill-review-fixes`，7 个提交（46e1af5 … e9b918e），没有 push。
我起的 vite（5983）和无头浏览器都已关闭，没有残留进程。

| 提交 | 内容 |
|---|---|
| 46e1af5 | merge：合入 w3/feed，3 个冲突两边都保留 |
| 51f1edb | refactor：信息流元数据并入面板注册表 |
| 2f2c59b | feat：「沉浸式 F」入口移到信息流吸顶条 |
| a37b0f2 | fix(hotkeys)：信息流数字键还给键盘精灵 |
| 38b3aad | fix(immersive)：晋级漏斗、首封时段分布 |
| 9670cb7 | fix(review)：打板指标坐标轴、晋级率 |
| e9b918e | fix(review)：信息流收进 4 屏 |

## 1. 冲突
- `ReviewMarketCharts.tsx`：两张图既 `export`（沉浸式）又接受 `height`（信息流）。
- `BreadthCard.tsx`：`board`（看板格隐藏重叠标签）与 `part="chart"` / `ExchangeBreakdown` 并存。
- `Lianban.tsx`：`board`（直接摊开、不写折叠状态）与 `flat` / `LianbanRows` 并存。
- 合并后还有一处不报冲突的错位：两边给「今日情绪」那几块起的键不一样（`today-emotion` / `today-risk` 对 `emotion.today` / `risk.today`），
  信息流里短线情绪和风险两章的今日情绪面板没画出来（`review_training_shell` 失败）。在 51f1edb 里一并修掉。

## 2. 注册表（单一来源）
- `review/feedMeta.ts` 没有了。读数规则改名 `review/readingRules.ts`；面板怎么排进了 `review/panelRegistry.ts`：
  - `FEED_UNITS`：信息流的每一块 = 哪几个注册表面板、放哪一列、外壳、默认折不折、折叠摘要、关注读数、截断高度。**不写优先级**。
  - `FEED_PANELS` / `feedUnitsOf(section)`：解析后的元数据，`priority` 取成员面板里最高的，`fold = unit.fold ?? priority === 3`。
  - `REVIEW_SECTION_META[].readout / rule`、`sectionReadout(id, readings)`：章节读数。信息流章节头、吸顶条导航、沉浸式顶栏场景读数都走它。
  - `feedIssues()`：自检（注册表之外的面板、跨章节、漏排、一个面板排两处、aux 标记）。
- 为了让优先级只有一份，对齐了注册表里 6 个面板：分板位反馈、炸板池、涨停行业分布、首封时段与行业分布 → 3（明细）；周期位置、昨日条件验证 → 2。
  沉浸式里优先级只影响小屏分页的先后，1–6 场景的格子位置没动。
- `ReviewBoard.tsx` 按 `feedUnitsOf` 逐块画；单独画法在 `views` 表（键 = 块 id），没写的沿用 `sections.tsx` 的合成版式，再没有就按注册表逐个画组件。
- 沉浸式顶栏的场景读数换成和信息流导航同一条（原来的 `keyPanels` / `sceneReading` 删了）。读数因此变了：
  市场「涨停 146」→「普涨 86%」，情绪「情绪 82 升温」→「中位 +3.20%」，背景「成交 15,528.8 亿」→「量 +24%」。面板头上的一句话读数（`takeaway`）没动。
- 沉浸式的主要指数、涨跌分布改看各自那组查询的进度（`d.parts.*`），不再等整屏。
- 测试：`review_feed`（版面读注册表、feed 里没有注册表之外的面板）、`review_panels`（信息流和沉浸式都引注册表、feedMeta.ts 不存在）、`immersive_state`（场景读数 = 章节短读数）。

## 3. 入口
`Shortline.tsx` 把 `<ImmersiveEntry />` 经 `actions` 传给 `ReviewBoard`，显示在吸顶条右侧「只看变化」旁；页头不再有。样式 `.feed-action`（细线框、次级文字色，≤720 宽只留图标）。
F 在输入框里不触发：全局快捷键注册表本来就拦打字目标，这次补了单测，并实测命令面板输入框里按 F 只是输入字符。

## 4. 快捷键
- 信息流：去掉 1–6 直达；J / K、Shift+↓ / ↑ 保留。实测敲 `6` 唤起命令面板并带入「6」。导航上的 1–6 序号也去掉了。
- 沉浸式：0–6 切场景保留。
- 速查浮层：行是动态的，自动少了「直达第 1–6 章」；数字键被占用的那一屏（沉浸式）脚注改成「搜股票用 ⌘K 或敲拼音字母」。
- 测试在 `hotkeys.test.ts`。

## 5. 五处修复
| 问题 | 原因 | 修法 |
|---|---|---|
| 晋级漏斗行距散 | `.imm-bars` 用 space-between | 独立的 `.imm-funnel`：行高 32px、条 16px、靠上；≤4 行时补一行「今日各层」只数 |
| 打板指标 y 轴标签重叠 | 全局图表主题把数值轴默认放右，两根轴都没写位置 | `lib/boardMetricsView.ts` 的 `trendAxes()`：左百分比、右连板高度，对齐刻度；补图例；横轴按个数隔开标日期 |
| 「晋级 0.32%」 | **不是产品代码少乘 100**。后端 `_ratio` 已乘 100（Python 单测断言 `100.0`），是模拟数据 `mock_data.py` 按 0~1 填的 | 模拟数据改成百分数（仓库外）；显示从两位小数改成取整「32%」；单测钉住两头单位。信息流用同一个组件，同样生效 |
| 信息流 4.05 屏 | — | 实测合并后 3662px（4.07 屏）→ 3554px（3.95 屏）：章节间距 18/20 → 14/14，三个截断高度各收一档，首封时段折叠 |
| 首封时段柱子过重 | `hsl(text-1 / .85)` 满宽 | 强调色 30%（最多的一段 62%），柱宽 ≤28px，柱高封顶 132px，数值在柱顶 |

## 6. 验证
- desktop：`npx tsc --noEmit`、`npx vite build` 通过。`npm test -- --test-concurrency=1`：716 例，714 过，2 失败 = 基线 `distillation`、`kline_http_compat`。
- orchestrator：`npx tsc --noEmit -p tsconfig.json` 通过。`test/page_query.test.ts`：9 过 2 失败，这 2 例是改动前就有的（要 Python 取数环境），本轮没碰后端。
- Python 的 `test_review_board_metrics.py` 没跑（沙箱里没有 .venv），单位约定是读源码和它的断言确认的。
- 截图（`/home/claude/work/shots-modes/`，模拟数据，每张都看过）：
  - `feed-1440-first.png` 信息流首屏、`feed-1440-stuck.png` 吸顶态、`feed-1440-relay.png`、`feed-1440-themes.png`
  - `immersive-1920-scene0.png`、`immersive-1920-scene3.png`、`immersive-1440-scene0.png`、`immersive-1440-scene3.png`
  - `feed-1440-help.png`、`imm-1440-help.png`（速查浮层）、`feed-1440-palette.png`（敲 6 唤起命令面板）
- 脚本 `/home/claude/work/tools/modes/shoot.py`（不在仓库）。改了共用的 `/home/claude/work/tools/pages/mock_data.py` 一行（晋级率单位）。

## 7. 遗留
- 信息流侧列和沉浸式场景 2（1440 宽）里「涨停池周期位置」的日期一行右侧被截（`09/30 11…`）。合并前就有，这次没改。
- 模拟数据里 600148 在同一张列表出现两次，控制台有 React 重复 key 警告；是模拟数据的问题，真实数据没验证过。
- F、J、K 都是拼音首字母：在盘面页直接敲以它们开头的拼音不会唤起键盘精灵（数字和其它字母可以）。按既定取舍保留。
- 速查浮层里一组键只显示第一个（`left`、`0`），是注册表原有的列法。
- `sections.tsx` 的 6 段合成版式（`feedBlock`）还在：市场快照页在用，信息流里几块没单独写画法的也借它。和 `FEED_UNITS` 是两套分组，没有合并。
- 真全屏、Keyboard Lock、真实行情下的耗时仍然没法在沙箱里验证；截图里「昨日条件验证」是没起 API 的真实出错态。
