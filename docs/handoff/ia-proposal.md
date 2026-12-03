# 全站信息架构提案（2026-12，settings-ia 线）

依据 PLAYBOOK 第 1 条（这页要不要）和第 3 条（栏目说人话、数量少），按「交易日节奏」重排导航。
本提案只是建议：其他六条线正在改各自页面，最终去留由主负责人汇总后再落到 `lib/nav.ts`、`router.tsx`、`lib/commandItems.ts`。
这次 settings-ia 线**没有删除或改名任何其他线的路由**。

## 一、现状盘点

来源：`desktop/src/verticals/finance/lib/nav.ts`（`NAV_SECTIONS`、`MOBILE_TABS`）、`router.tsx`、`lib/commandItems.ts`、`components/layout/Layout.tsx`。

- 一级栏目 **7 个**：今日、复盘、个股、研究、人物、我的、设置（设置固定在侧栏底部）。
- 侧栏二级入口 **23 个**，另有 4 个「related」（不在侧栏、但归属某栏目）、2 个顶栏图标页（任务进度、提醒）、2 个全屏看板，以及按 `sectors.json` 动态接在产业研究下的各板块页。
- `router.tsx` 共 **39 条路由**，其中 8 条是旧地址跳转（`/`、`/watch/market`、`/daily-review`、`/s`、`/stock-data`、`/watchlist`、`/portfolio`，以及 `/s/:symbol` 指向个股行情）。
- 页面内部还有一层分页：复盘页 `:tab` 有 10 个（today、themes、review、market-report、weekreview、weekly、history、samples、structure、verify），交易日志 5 个，市场资讯 4 个，设置 6 个（本次整理后）。
- 手机底部 5 个 Tab：今日、复盘、个股、人物、我的。

| 一级 | 侧栏二级（路由） | related / 隐藏入口 |
|------|------------------|--------------------|
| 今日 | 盯盘 `/watch`、市场资讯 `/intel` | 今日 `/`（跳盯盘）、竞价与盘中 `/watch/intraday` |
| 复盘 | 盘面 `/shortline`、题材 `/shortline/themes`、AI 解读 `/shortline/review`、历史与统计 `/shortline/weekly`、次日验证 `/shortline/verify` | 沉浸式复盘、题材看板 |
| 个股 | 个股行情 `/workbench`、个股研究 `/research`、多空观点 `/debate` | `/s/:symbol` |
| 研究 | 题材与产业 `/sectors`、模式研究 `/modes`、历史验证 `/backtest`、研报资料 `/my-reports`、研究记录 `/notes` | 产业信号 `/signals`、候选筛选 `/candidates`、各板块 `/sectors/:key` |
| 人物 | 游资 `/distillation`、选手 `/player-analysis` | |
| 我的 | 自选与持仓 `/my-stocks`、交易日志 `/journal`、观察计划 `/observations`、事件日历 `/calendar`、随身看板 `/companion` | |
| 设置 | 设置 `/settings` | 任务进度 `/tasks`、提醒 `/inbox`（顶栏图标） |

### 现状的问题

1. **入口太多、同一件事散在几处**：「AI 解读」「次日验证」「历史与统计」各占一个侧栏位，但都是「复盘这一天」的不同角度；个股被拆成行情、研究、多空三页，用户心里只有「这只票」。
2. **按功能分而不是按一天的节奏分**：盘前要看的事件日历、观察计划在「我的」；盘中要看的市场资讯在「今日」，但资讯里一半是英文 RSS 和海外事件概率，短线盘中用不上。
3. **同名同义的页面重叠**：「模式研究」（`/modes`）和交易日志里的「模式卡」讲的是同一套模式；「题材」（复盘）和「题材与产业」（研究）都叫题材；「产业信号」只有一个 GPU 租金分页。
4. **「随身看板」是给手机的窄屏入口**，现在手机已有底部 Tab，侧栏再列一次是重复。
5. 术语和英文：Investment News、AI 解读、structure、samples 等标签不是用户会说的话。

## 二、目标导航（更少的入口）

按一天的节奏排：**盘前 / 盘中 → 收盘复盘 → 看一只票 → 我自己的 → 周末研究**。一级 6 个（含设置），侧栏二级从 23 个降到 **12 个**。

```
今天            盘前和盘中：一页看完
  └ 今天          /watch（分页：盘前 · 竞价与盘中 · 消息；顶部是今天的事件和我在盯的条件）
复盘            收盘以后
  ├ 盘面          /shortline（信息流 + 沉浸式 F；AI 日报、市场解读收进盘面里的「AI 怎么看」一章）
  ├ 题材          /shortline/themes（信息流 + 题材看板）
  ├ 说过的对不对  /shortline/verify（次日验证 + AI 日报 / 周报的历史版本对账）
  └ 历史          /shortline/weekly（近 5 天、情绪历史、涨停样本、结构变化）
个股            看一只票
  └ 个股          /s/:symbol（分页：行情 · 研究 · 多空；进门是上次看的那只）
人物
  ├ 游资          /distillation
  └ 选手          /player-analysis
我的
  ├ 自选与持仓    /my-stocks
  ├ 交易日志      /journal（模式卡并入「模式」，见下）
  └ 笔记          /notes
研究            周末和盘后有空时
  ├ 产业          /sectors（并入产业信号、候选筛选的「按题材筛」）
  ├ 模式          /modes（和交易日志的模式卡合成一处）
  ├ 回测          /backtest
  └ 资料          /my-reports
设置（底部）    /settings（AI 大脑 · 数据与更新 · 手机与远程 · 隐私与备份 · 通知 · 关于）
```

手机底部 5 个 Tab 建议：**今天 · 复盘 · 个股 · 我的 · 搜索**（人物从「复盘」或搜索进；搜索 Tab 直接开 ⌘K 面板，手机上比抽屉好用）。

顶栏保留：⌘K 搜索、交易日条、数据状态灯、任务进度、提醒、隐私 / 主题 / 密度、AI。

## 三、每个页面的去留与合并建议

| 现在 | 建议 | 理由 | 归属线 |
|------|------|------|--------|
| 盯盘 `/watch` | **保留**，改名「今天」，成为今天栏目唯一入口 | 盘前盘中只需要一个地方 | 今日 |
| 竞价与盘中 `/watch/intraday` | **并入**今天的分页（地址保留） | 本来就是同一个组件 | 今日 |
| 市场资讯 `/intel` | **合并**：A 股公告、个股新闻进今天的「消息」分页；Investment News（英文 RSS）、事件概率收进研究 → 产业 | 盘中只看和自选、题材有关的消息 | 今日 / 研究 |
| 事件日历 `/calendar` | **合并**进今天顶部的「今天的事件」条，完整日历从条上点开 | 盘前看一眼就够；完整日历一两个人才用 | 我的 → 今日 |
| 观察计划 `/observations` | **合并**进今天的「我在盯的条件」 | 观察条件就是盘中要盯的东西 | 我的 → 今日 |
| 盘面 `/shortline` | **保留** | 复盘主页 | 复盘（盘面线） |
| AI 解读 `/shortline/review` 等 | **合并**进盘面信息流的一章（最新一版）+「说过的对不对」（历史版本） | AI 读数是对当天盘面的解读，不该单独一页 | 复盘其余 |
| 次日验证 `/shortline/verify` | **保留**，改名「说过的对不对」 | 用户会说的话 | 复盘其余 |
| 历史与统计 `/shortline/weekly` | **保留**，改名「历史」 | | 复盘其余 |
| 题材 `/shortline/themes` | **保留** | | 题材线 |
| 个股行情 `/workbench` | **合并**成统一个股页 `/s/:symbol` 的「行情」分页 | 用户心里只有「这只票」 | 个股 |
| 个股研究 `/research` | **合并**成个股页「研究」分页 | 同上 | 个股 |
| 多空观点 `/debate` | **合并**成个股页「多空」分页 | 同上 | 个股 |
| 游资、选手 | **保留**（刚重做过） | | 游资 / 选手线 |
| 自选与持仓 `/my-stocks` | **保留** | | 我的 |
| 交易日志 `/journal` | **保留**；「模式卡」分页与 `/modes` 合并 | 两处讲同一套模式 | 交易日志 |
| 研究记录 `/notes` | **保留**，挪到「我的」并改名「笔记」 | 是自己的东西 | 研究 → 我的 |
| 随身看板 `/companion` | **从侧栏去掉**（地址保留，手机「我的」里放入口） | 手机已有底部 Tab | 我的 |
| 题材与产业 `/sectors` | **保留**，改名「产业」；并入产业信号 | 两页都在讲产业 | 研究 |
| 产业信号 `/signals` | **合并**进产业（GPU 租金作为一个板块指标） | 只有一个分页 | 研究 |
| 候选筛选 `/candidates` | **合并**：按题材筛进题材页，按自选 / 持仓筛进自选与持仓 | 两个入口各自已有范围 | 研究 / 我的 |
| 模式研究 `/modes` | **保留**，改名「模式」，吸收交易日志的模式卡 | | 研究 / 交易日志 |
| 历史验证 `/backtest` | **保留**，改名「回测」 | 用户就叫它回测（拼音 huice 已在搜索里） | 研究 |
| 研报资料 `/my-reports` | **保留**，改名「资料」 | | 研究 |
| 任务进度 `/tasks`、提醒 `/inbox` | **保留**为顶栏图标 | | — |
| 设置 `/settings` | **保留**，本次已分成 6 个分区 | | settings-ia |

合并页面时旧地址一律在 `router.tsx` 里用 `<Moved>` 跳到新位置（带查询参数和 `tab`），书签、旧提醒里的链接不失效。

## 四、落地顺序（建议）

1. 各线先在自己页面里完成合并（分页、章节），**地址不变**。
2. 主负责人汇总后，settings-ia 线一次性改 `NAV_SECTIONS`、`MOBILE_TABS`、`commandItems` 的拼音表与额外入口，并补 `<Moved>` 跳转；同一个提交里改导航测试（`test/nav.test.ts`、`workspace_navigation.test.ts`、`command_palette.test.ts`）。
3. 统一个股页 `/s/:symbol`：现在 `StockAlias` 只是跳到 `/workbench?symbol=`，个股线把三页合成一页后，只改 `router.tsx` 里 `StockAlias` 这一处。

## 五、本次已修的全站问题

- 盘面页 F / J / K 开头的拼音不唤起键盘精灵：`core/lib/hotkeys.ts` 把页面登记的裸字母键先压住 320ms，接着敲字母就整串交给键盘精灵（fz → 方正证券），没接着敲才执行。i / u / v 不会打头拼音，不压。
- 手机端 AI 半屏盖住底部 Tab：`components/layout/layout.css` 让半屏停在 Tab 上方（沉浸式里 Tab 藏起来时照旧贴底）。
- ⌘K 与快捷键一致：键位只写在 `lib/commandItems.ts` 的 `GLOBAL_KEYS`；⌘K 能搜到沉浸式复盘、题材看板和设置的各分区。
