# 对标复盘宝 · 第四批：盯盘补齐 21 个面板、联动、服务端状态（2026-12-04）

分支 `benchmark-fupanbao`。目标是让「今日 → 盯盘」在功能和交互上对齐复盘宝的实时盯盘看板。文案、图标、配色仍按本项目的设计规范。

## 一、21 个面板

每个面板都登记在看板面板库（`desktop/src/verticals/finance/shortline/todayBoard.ts` 的 `TODAY_PANELS`、`watch/panelViews.tsx` 的 `PANEL_VIEWS`），信息流和全屏看板（沉浸式）也能用。

| 面板 | 组件（`desktop/src/verticals/finance/shortline/`） | 数据视图 | 联动 | 回放 |
|---|---|---|---|---|
| 全部题材（一级 / 二级，可排序） | `watch/ThemesPanels.tsx` `AllThemesPanel` | `shortline_watch_themes` 的 themes 块 | 发出题材 | 支持；帧里只有全部一级和最热的几十个二级，标「帧里精简」或「回填，精简」 |
| 题材成分股（「有地位」一组 + 其他） | `watch/ThemesPanels.tsx` `MembersPanel` | `shortline_watch_themes` detail（kind=theme） | 跟随题材，发出个股 | 不支持：成分股逐只的报价不留帧，就地写明 |
| 题材资金流向（净额榜 / 成交榜，对比图或折线，可换数据源并写明口径） | `watch/FlowPanel.tsx` `FlowPanel` | themes 的 flow 块（腾讯 / 东财 / 新浪） | 发出题材 | 支持（帧里净流入、净流出各前 10） |
| 题材全览 | `watch/ThemesPanels.tsx` `ThemeOverviewPanel` | themes 块 + 各题材 detail | 跟随题材（选中的排最前），发出个股 | 只有题材一级读数，成分股不留帧，就地写明 |
| 竞价榜（写明「无委买额，按竞价成交额」） | `watch/LeaderPanels.tsx` `AuctionRankPanel` | themes 的 auction 块 | 发出个股 | 支持（当天定格的那一份） |
| 分时图 | `watch/ChartPanels.tsx` `MinutePanel` | detail 的 minute | 跟随个股或题材 | 用实时接口取当天整条线，截到回放时刻 |
| 日 K 图 | `watch/ChartPanels.tsx` `KlinePanel` | detail 的 kline | 跟随个股或题材 | 截到回放那天，涨幅按那天和前一根收盘算 |
| 自选股 | `watch/DeskPanels.tsx` `WatchStocksPanel` | 盯盘轮询的自选 + `shortline_watch_stocks` | 跟随个股（置顶），发出个股 | 帧里的自选报价 |
| 自选题材 | `watch/ThemesPanels.tsx` `WatchThemesPanel` | `shortline_watch_theme_picks`（服务端存，带版本） | 发出题材 | 题材读数取帧里的 |
| 今日风向标 | `watch/LeaderPanels.tsx` `VaneTodayPanel` | themes 的 vane 块 | 发出题材、个股 | 支持 |
| 大盘风向标 | `watch/LeaderPanels.tsx` `VaneMarketPanel` | themes 的 vane 块（指数、权重行业） | 发出题材 | 支持 |
| 开仓管理（只写数字和文字，不画表盘） | `watch/DeskPanels.tsx` `GatePanel` | themes 的 gate 块（`open_gate.ts`） | 不联动 | 支持（帧里的开仓读数全文；10:30、14:30 定格） |
| 持仓管理（只在本机，不进 AI，隐私遮挡） | `watch/DeskPanels.tsx` `PositionsPanel` | `shortline_watch_positions` | 跟随个股（置顶），发出个股 | 不支持：持仓不落帧，就地写明 |
| 实时题材天梯（左边历史，右边当日） | `watch/LeaderPanels.tsx` `ThemeLadderPanel` | themes 的 ladder 块 | 发出题材 | 支持（逐日历史取实时读数） |
| 龙头模式·实时 | `watch/LeaderPanels.tsx` `DragonPanel` | themes 的 dragon 块 | 发出题材、个股 | 支持；回填帧里龙头此刻的涨幅从分钟池补 |
| 盘中计划对照（复用「明日验证·盘中读数」） | `watch/DeskPanels.tsx` `PlanLivePanel` | `shortline_intraday`（时点快照） | 不联动 | 支持（时点快照不晚于回放时刻） |
| 语音盯盘 | `watch/VoicePanel.tsx` | 盯盘事件流 + 本机语音设置 | 不联动 | 列出到回放时刻为止会播的事件，不出声 |
| 实时连板天梯 | `LiveLadderPanel.tsx`，联动包装 `watch/LinkedPanels.tsx` | 盯盘轮询的昨日梯队 | 跟随题材 | 支持；回填帧的昨日梯队逐只报价从分钟池补 |
| 盘中异动 | `LiveTab.tsx` `AlertTile`，联动包装 `LinkedAlerts` | 盯盘轮询的 alerts | 跟随个股、题材 | 到回放时刻为止的异动 |
| 题材涨停 | `ThemeLimitsPanel.tsx`，联动包装 `LinkedThemeLimits` | `shortline_watch_board` 的 themes 块 | 跟随（含选中的栏排最前） | 支持；回填帧每栏的票从涨停池加分钟池补 |
| 综合排名 | `RanksPanel.tsx`，联动包装 `LinkedRanks` | board 的 ranks 块；选中题材时用成分股排 | 跟随题材 | 盘中实录的帧支持；回填帧没有全市场逐分钟数据，就地写明 |

## 二、联动

- 每个面板右上角有一个联动编号（不联动、1–9）。点题材或个股后，同编号的面板会跟着换内容。
- 新面板会发出联动，也会跟随联动。原有的连板天梯、行情池、异动、题材涨停、昨日风向标、综合排名也接上了，由 `watch/LinkedPanels.tsx` 先筛选或调整顺序，再交给原组件画。这些面板顶上有一条「跟随联动 N」，写明是怎么跟随的，可以一键清除。
- 信息流和全屏看板里没有联动编号，面板按原样画。

## 三、服务端状态

- **模版**：存在服务端，带版本号乐观锁。保存冲突时提示，可以「重载服务端版本」，也可以「用我的覆盖」。第一次用时，本机的模版迁到服务端。
- **内置默认模版**：`watch/templates.ts` 的 `DEFAULT_PLACES` 和 `orchestrator/src/finance/shortline/watch_store.ts` 的 `BUILTIN_PLACES` 是同一份。`desktop/test/watch_panels_batch4.test.ts` 读后者的源码逐项比对，并检查：注册表里每个面板都排进去、互不重叠、不超出 24 列、不小于各自的最小尺寸。默认模版已按 1440 和 1920 重新排过，不拥挤、不重叠。
- **封盘**：由服务端判定。交易日先主动取交易日历再判（2b66600）。
- **回放**：读服务端的分钟帧。支持 1×/2×/4×、暂停、拖动。拖到过去的日子也能播：选了日期就进入回放（`WatchData.tsx`）。
  - 回填帧标「回填，精简」，盘中实录的精简读数标「帧里精简」。
  - 回放不支持的面板就地写明原因。
  - 回填帧取出时，再用交易模式那条线的分钟池补上昨日梯队、题材涨停、昨日风向标、龙头逐只的报价，见第六节。

## 四、语音

新增五类事件：风向标涨跌停、大盘监控、题材等级升降、新题材、持仓状态变化。每类有自己的开关和冷却时间。`desktop/test/voice_events_chain.test.ts` 从读数一路测到播报。

## 五、已知问题与修正

- (a) 连板天梯名称在格子窄时被截断：窄格子里只写名称、不写涨幅。纵轴矮的时候少写几个刻度字（`ladderTickLabels`），1280×720 全屏下不再重叠。
- (b) 异动来源显示英文键：改成中文。窄格子里，来源换到第二行，不再盖住名称。
- (c) 1280 全屏看板小格被截断：场景改成短版编排（sceneMode "short"）。
  - 持仓表窄时收起「所属题材」「占比」两列，悬停名称能看到题材。
  - 盘中计划对照的条件名一栏留够宽度，整表横向滚动。
- (d) 昨日复盘显示 [object Object]：DataState 嵌套错误改成正常文字。
- 资金流向里「共封装光模块(CPO) .」：名称格里放的是可点的题材按钮，省略号改由按钮自己出，不再多出一个孤立的点。
- e591027（开仓口径和回测战法对齐）、2b66600（封盘的交易日判定）都在本分支上。

## 六、交易模式线要求的两项

- **开仓读数带单位**（b9b1e46）：
  - `open_gate.ts` 的读数单位与 `backtest/tactics/gate.py` 的 UNITS 一致（涨停家数用「家」，龙头跌停用「只」）。
  - 规则文字逐字一致，比如「炸板率 ≤ 35%」「主线题材跌停家数 ≥ 2 家」「昨日最高板今日跌停：是」。
  - 判据和规则带 `op`、`unit`。面板里的读数带单位，布尔规则写是 / 否，「绝对规则触发」不再写两遍。
  - `orchestrator/test/shortline_open_gate_parity.test.ts` 读 gate.py 源码，比对 LABELS、UNITS 和规则文字。
- **回填帧用分钟池补读数**（`orchestrator/src/finance/shortline/replay_minute_pool.ts`）：
  - 只读两类数据文件，不改 backtest/ 下的代码：
    - `<数据根>/tactics/side/minute/<年>/<日期>.json.gz`（分钟池，通达信逐笔合成的 1 分钟线）；
    - `<数据根>/tactics/panel/<年>/<日期>.json.gz`（面板日文件，取 pc / up / dn / c 四列）。
  - 价格取不晚于这一分钟的最后一根 1 分钟线收盘价，09:25 用竞价价。昨收和涨跌停价取面板日文件；没有面板时，退到上一交易日分钟池的收盘价。两样都没有就不给涨幅，不写 0。
  - 补上的内容：
    - 昨日梯队（实时连板天梯、昨日梯队、竞价最强、行情池的昨日梯队一栏都能重画）；
    - 题材涨停：今天涨停池里首封不晚于这一分钟的票按涨停原因分栏；
    - 昨日风向标：此刻涨幅、昨日涨幅、近 3 日；
    - 龙头此刻的涨幅。
  - 全市场涨跌分布和综合排名要全市场逐分钟数据，分钟池覆盖不了，保留原来的说明。上一交易日龙头池也照旧写明没有。

## 七、验证

- 测试的原始数字：
  - 收尾前完整跑过一遍：desktop `node --test --test-concurrency=1 test/*.test.ts` 共 978 例，975 过、0 败、3 跳过；`npm run build` 通过。
  - 之后另跑 orchestrator `npm test`（含 biome lint）共 2040 例，2001 过、0 败、39 跳过；`npm run typecheck` 通过。
  - 期间 orchestrator 第一遍全量里 `pyworker:取消` 失败过一次；单独连跑三遍都过，判断是机器负载下的时序抖动，第二遍全量也通过了。这个文件本批没有改。
- 实例：独立数据根加 5968/8798 端口。2026-12-04 盘中，逐一走过全部面板、联动（题材、个股、换联动组）、今天和 12-03 的回放（回填帧）、封盘（临时封盘刷新后还在、强制解封）、模版冲突（重载服务端版本）。
- 截图存在 本机临时目录 `scratchpad/watch-batch4/`（不入库）：
  - 01 默认看板（1440 共 8 屏，1920 共 7 屏）；
  - 02 各新面板（1440 和 1920）；
  - 03 联动前后；
  - 04 回放（今天 11:05、12-03 10:30，含分钟池补出的连板天梯、题材涨停、风向标、龙头）；
  - 05 封盘；
  - 06 模版冲突；
  - 07 1280×720 全屏看板 9 个场景。
- 每张截图都看过，看到的问题已修好并重拍。看完后实例已停掉。

## 八、要真实交易时段才能确认的

- 盘中实录帧的「帧里精简」标记、早盘 10:30 和尾盘 14:30 的开仓定格，在一整天连续运行下的表现。本次只在 12-04 上午和午休时段看过。
- 新增五类语音事件在真实行情里的触发频率和冷却是否合适。
- 1920 下「题材涨停」格子在涨停原因少的日子会留白，要看更多交易日决定要不要把格子高度改成随内容变化。
