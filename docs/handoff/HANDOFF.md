# 交接说明（2026-11-30）

这份文档给接手本项目的 Claude Code 会话或开发者看，记录 2026-11-29 至 11-30 这一轮审查和改造的结论、当前状态和后续事项。

## 当前状态
- 分支 `askill-review-fixes`，基于 `main` 的 `45f793e`，约 90 个提交，尚未合并进 `main`。
- 审查文档（带结论、P0 清单、路线图）：https://claude.ai/artifact/9RBsDndYUarx7yKmPMqs4e
- 沉浸式复盘设计稿：https://claude.ai/artifact/WSFRvFrKebsZm3ZibUceVv
- 测试基线：desktop 716 例中 2 例失败（`distillation` 缺 Router、`kline_http_compat` 依赖 .venv），改造前就存在；orchestrator 的失败均为环境类（缺 .venv、以 root 运行）。desktop 测试用 `node --test --test-concurrency=1 test/*.test.ts` 跑，并发跑会抢 5173 端口。

## 2026-12-03 全站深度优化（分支 opt/integration）
- 按游资页、选手页重做的同一套做法（`docs/handoff/worklog/` 下的 opt-*-done.md 各线记录），把除盘面、题材、游资、选手外的页面逐页体检、合并、精简：今日、复盘其余（AI 解读、历史与统计）、个股（三页合一）、研究（产业链、模式研究、资料库）、交易日志（四个栏目）、我的股票总览、设置六分区。
- 导航改成 6 个一级、18 个侧栏入口，旧地址都保留；最终导航树见 `worklog/opt-integration-nav-done.md`，未落地的更大合并见 `ia-proposal.md`。
- 删掉的整页功能：市场解读（浏览器直连模型、数字不核对）、产业信号单页（并进产业链）。

## 2026-12-05 市场资讯重做成消息台（分支 intel-news-desk）
- 三栏：快讯（三源合流、程序打题材 / 个股标签、配盘面，顶上是可核对的消息解读）/ 我的票 / 政策与外围；复盘新增「收盘消息复盘」面板；赛道资讯挪到产业链的「海外产业线索」。详见 `worklog/intel-news-desk-done.md`。

## 2026-12-05 随身看板重做成今日速览（分支 companion-glance）
- 全站时间一律按北京时间显示（`desktop/src/core/lib/beijingTime.ts`，测试在日本时区下跑并拦住按本机时区格式化）；`/companion` 改成手机上的「今日速览」，按盘前 / 竞价 / 盘中 / 收盘后 / 休市换内容，手机底部「今日」进它，桌面侧栏不再列。详见 `worklog/companion-glance-done.md`。

## 2026-12-05 个股页重做成档案页（分支 stock-dossier）
- 定位：一只票的档案页，嵌套在各页面之下的落点（股票名 → 抽屉 → 整页），数据按代码从来源功能过滤、每块点回来源页；自己只拥有 K 线 / 分时、短线档案、深度研究和多空辩论。新视图 `stock_shortline`（近 20 日涨停、题材位置、龙虎榜、异动）和 `stock_minute`（分时），六个栏目，抽屉和整页同一份档案。详见 `worklog/stock-dossier-done.md`。

## 2026-12-05 「我的」重做：观察条件与催化日历（分支 my-hub）
- 「观察计划」改名「观察条件」，判定挪进这一页（`?due=1`），新建用快捷条件（含涨停 / 跌停提醒）和快捷复核日；事件日历分成我的票、题材催化、宏观要事、其余宏观和我的复核日，宏观条目按资讯词典对题材。详见 `worklog/my-hub-done.md`。

## 2026-12-07 点股票一律开个股抽屉（分支 ai-review-focus）
- 盯盘看板单击股票 = 打开右侧个股抽屉并联动选中（原来只联动，图在版面另一头变，双击才开抽屉）；看板「分时图 / 日 K 图」改成「题材分时 / 题材日 K」，只跟题材。
- 个股抽屉的走势换成个股页同一套：真分时（`StockMinuteChart`）+ 日 K（`KlineCard` 紧凑版）；盯盘回放时盯盘页把回放时刻写进 `useDrawerReplayAt`（`lib/stockDrawer.ts`），抽屉分时画到那一分钟、日 K 画到那一天。
- 题材页成分股表点股票改开抽屉，不再在表格里展开一行；抽屉「完整页面」带着样本日去个股页、能返回题材（`StockMeta.journey`）。
- 盯盘页滚轮分派（`core/lib/wheelRouting.ts`）：光标在面板上也能滚页面。
- 抽屉走势秒出：新视图 `stock_daily`（腾讯前复权日线，走常驻取数进程池，约 0.25 秒；原来的 kline 工具每次另起进程约 1.8 秒）；分时、日 K 打开时同时取；股票名悬停 120ms 预取（`lib/stockCharts.ts`）；查询不接 signal，免得开发模式重挂时掐掉预取；看板点股票先开抽屉、下一帧后再联动。

## 2026-12-07 盯盘指标带中途启动也有数（分支 fix/live-band-midday）
- 原来指标带的涨停 / 炸板 / 跌停 / 最高板 / 1进2 只读时点快照，快照只在 09:35 / 10:00 / 11:30 / 14:00 / 15:00 之后 8 分钟内存，中途才启动的话当天一整排空着。现在盯盘轮询另起一路每 20 秒取一次东财三池（`live_now`，`watch.ts` 的 `refreshLiveNow`），比最新快照新就用它；昨涨停中位按逐只报价现算。读数规则统一在 `todayReadings.ts` 的 `nowReading`，指标带、页头一句话、吸顶条、手机今日速览共用。

## 2026-12-07 打开页面、切换不等（分支 perf/fast-pages）
- 根因：本机启动用的是开发服务器（页面第一次打开现编译、可能现场重建依赖再整页刷新，React 开发版慢几倍），用户点「市场资讯」看到长时间「正在打开页面」。
- `scripts/start` / `start.cmd` 默认先打包页面再用 vite preview 提供（`orchestrator/src/ui_build.ts` 按源码戳记判断是否要重打，第一次约半分钟）；一键更新换后台进程前也会重打；`--dev`（Windows `-Dev`、`VRA_UI_DEV=1`）才用开发服务器；打包失败时这次退回开发服务器。
- 页面代码空闲时顺序预取（`lib/routePrefetch.ts`）；「正在打开页面」改成 300ms 后才出现的顶部细进度线。
- 切换不卡：分页、分段、页签用 `lib/useSwitch.ts`（按钮先翻、内容在过渡里换）；图表建实例排队（`EChart.tsx` 每帧约 8ms）；看板面板分批挂（`MountInTurn.tsx`）；长表格分批画（`useRevealRows.tsx`，全部题材、题材成分股先画 80 行，滚到底再画）。
- 实测（1440×900，打包版）：看板最长卡顿 340→140ms、总计 690→220ms、节点 2.8 万→1.2 万；信息流最长 240→60–100ms；市场资讯、沉浸式进出约 60–100ms 到位。

## 2026-12-08 东财池子重复行去重（分支 fix/zt-pool-dupes）
- 用户盯盘「昨日梯队没取到」：东财 2026-12-07 涨停池把 000521 回了两行，昨日梯队按「名单有重复」整份拒收。去重放在所有池子共用的 `eastmoney._em_zt_api`（同代码留最后封板时间晚的那行），涨停家数也不会多算。

## 2026-12-09 盯盘打开就有数（分支 perf/instant-watch，从网站版搬来）
- 后台进程的 `finance-watch-warm`（`orchestrator/src/finance/shortline/watch_warm.ts`）不管页面开没开，按节拍算好盘中面板和题材面板写进 `.local/snapshots/watch/`（经 `src/snapshots.ts` 发布），API 进程的盯盘请求直接回文件；重启后第一轮不拿「正在取」盖掉上次读数。只在双进程形态（`scripts/start`）里起，单进程照旧由页面带动。
- 常驻取数进程一起来就备好一个（`pyworker.ts` 的 `keepWarm`），重启后第一个请求不等 Python 启动。
- 浏览器记住当天上一次看到的盯盘读数（`lib/query/lastSeen.ts`，不存持仓自选），打开先摆出来再换新；`GET /view-stream`（SSE）读数一变推通知，页面马上取，轮询退成 60 秒兜底（`lib/viewStream.ts`）。

## 2026-12-09 复盘数据仓：往日随点随看（分支 perf/review-archive，从网站版搬来）
- 复盘各面板的整理结果收盘定稿后存进 `.local/review-archive/<日期>/`（`orchestrator/src/finance/review_archive.ts`）：齐了永久存，后台尽力算出没齐的存 3 天，页面现算的不齐结果不存；当天 16:00 后才存。
- 后台进程的 `finance-review-prepare`（`review_prepare.ts`）在非交易时段（避开收盘那一阵 15:00–15:45）把近 20 个交易日逐日备齐，每天在一个堆上限 448 MB 的子进程里做（`review_prepare_child.ts`，网站版实测放在后台进程里会涨到约 680 MB 被系统杀掉），取数时限放宽到 2 分钟；顺带每 4 分钟热一次默认那天的大盘读数。
- 页面查询收 `day`，往日盘面也是整屏；复盘页上下文用本机记住的交易日历（`PageContextDef.probe`）；情绪节奏、打板指标刚没取到的日子 10 分钟内不再让页面干等。
- 盯盘和复盘的日期分开记，进盯盘一律看今天（`lib/tradingDay.ts` 的 `switchScope`）。
- 浏览器记住复盘、题材的公开读数（`cached.ts` 的 `remember`，只记有读数的），面板标题标「更新中」「没更新上 · 几点的数据」（`DataState.tsx` 的 `Freshness`）。

## 2026-12-09 模式两页秒开、复盘股票名点开抽屉、股票名新样式（分支 fix/modes-fast-stock-click）
- 战法库、我的模式：服务端把预设战法记到进程结束、指标目录和面板状态记 60 秒（面板在更新时不记，有操作就清，`tactics.ts` 的 `pyMemo`），原来每次打开新起 3 个 Python（服务器上 2–4 秒）；两页和模式侧栏共用一份视图（`tactics/tacticsViewQuery.ts`），鼠标移到「模式」入口就先取。
- 复盘盘面里的股票名（连板天梯、首板、连板表、龙虎榜、炸板池、异动、关键事件、题材树、成交额前排）都换成 `StockLink`：点开右侧同一个个股抽屉，往日按顶栏复盘日画日 K。
- 股票名不再画下划线：悬停铺淡底、按下更深，抽屉开着的那只强调色常亮、所在行淡淡标出（`index.css` 的 `.stock-link`）。`StockLink` 不在路由里也能画。
- 常驻取数进程池支持插队（`urgent`）：抽屉要的分时、日 K 排到队首，不再跟在复盘页一大批取数后面等十几秒。

## 2026-12-10 后台进程内存、联动默认不开、盯盘去掉信息流（PR #40）
- 网站版盯盘面板空着、出得慢的根因：后台进程每 30–40 秒被容器内存上限杀掉。一轮扫描给五千多条报价各 `new Intl.DateTimeFormat`，ICU 原生内存只涨不还（JS 堆不到 170MB、进程 600–800MB）。格式器一律走 `orchestrator/src/intl_cache.ts` 的 `dateFormat`（热路径别再直接 new）；Linux 子进程设 `MALLOC_ARENA_MAX` 等（`startup.ts` 的 `withMallocTuning`）；整市场报价端点登记 `snapshot: false` 不存快照；双进程形态下 API 进程不扫全市场（`monitor_state.ts` 的 `marketDrivenElsewhere`）。
- 龙头模式·实时：上一交易日收盘记录没存上时按东财已定稿涨停池补一天（`watch_themes.ts` 的 `withSettledPrev`），面板写明只有涨停股。
- 联动默认不开：存版面带 `link_opt_in: 1`，没有这个标记的旧模版读进来一律不联动（原来的联动 1 是默认给的，使用者没设过）。
- 盯盘只有看板和全屏看板：信息流形态、按阶段排章（`TODAY_FEED`、面板的 `feed`）和 `TodayDesk` 主体都删了，`?form=` 不再起作用；封盘配置里的 `feed` 键照旧收、不显示。

## 2026-12-15 战法回测换成网站版的列式引擎（分支 claude/backtest-columnar-port，搬自网站版）
- `backtest/` 整目录追到网站版 `origin/main`：列式引擎（`columnar.py` 存列式面板、`vector.py` 在数组上筛选排序），逐只读整份面板的老路径删掉，不留对照开关；回测方法核对的规则修正（停牌缺行、跌停开板当日卖出、同日多条止损线先后、持仓停牌净值沿用前值）一并带上，面板 `DERIVE_VERSION` 4→6，下一次更新面板整条重算（本机约 80 秒）。说明见 `docs/backtest-audit-2026-12.md`。
- 前置的研究验证一起搬来：逐日净值、预检、条件预演与逐条去掉对照、冻结后前推验证、回放到某天、组合压力与流水（编排器 `tactic_lab.ts`，动作 `preview / preflight / freeze / frozen / forward / compare_runs / ablate / replay_until`）。
- 和网站版的差别：涨停池快照起初仍按「取数日不早于当天」收；网站 `7f7295df`（涨停池 17:00 定稿）已在同一天另行搬来（见下面「涨停池 17:00 定稿」一节），现在只合并 17:00 以后取的天梯快照，和网站版一致；网站的容器内存、CPU 限速、排队、每人名额、访客预设目录、会员权限都没搬，本机同时最多 2 个回测照旧。
- 对账：本地 `.local` 面板复制两份按 v6 重算，本地代码和网站代码 489/492 天派生文件逐字段一致（差的 3 天就是涨停池口径）；同一面板上 69 份请求（13 条预设 × 2 区间、40 条随机战法、3 次今日入选）共 46405 条样本逐字段一致。

## 2026-12-15 网站版 12-11 以来的通用改动搬回本地（分支 claude/web-general-1215-95c984，搬自网站版）
- 范围：网站版 `94600b6a..1f2661fa`。两个仓库不能 merge，按补丁逐处搬，品牌保持「短线王」；每个提交写明「搬自网站版 <hash>」。回测、战法由 `claude/backtest-columnar-port` 另搬（上一节）。
- 后端：多空辩论改短线视角、综合判断交结构化结论（`debate_verdict.ts`，没写偏向的观察点记「待确认」）；新浪个股新闻备源、题材树列全、题材轮动可点名；盯盘回放按采集时刻截断（新视图 `shortline_watch_trace`）、双进程共用读数（cd053952）、题材详情取不到写原因；复盘原名单验证（新视图 `shortline_cohorts`）、游资手记对账与环境判断训练、交易日志归因与已清仓曲线、快讯改稿与首发版本、观察条件分触达 / 收盘核验 / 人工复核；盯盘语音打开时当场念一句解锁。板块资金流先走东财数据页接口、当天还没发布的盘后包 / 收盘页不再记成源站失败（`NotYetPublished`，1f2661fa）。
- 前端：网站版的通用界面底座（IconButton、InfoButton、OverflowMenu、StatusChip、Toolbar、Tooltip、页头插槽，新版 PageHeader / Panel / SegmentedToggle / MetricStrip），说明文字收进 ⓘ；复盘、盯盘、题材、个股、快讯、游资、选手、交易日志、研究、事件日历、观察条件逐页换成网站版新界面；辩论结果页结论优先；长文字草稿统一保管（`core/lib/draftStore.ts`，本机归属固定 `local`）。盯盘默认版面不再放「交易阶段与报价」面板，前后端默认模版同步。
- 没搬（网站专属）：会员、支付、订单、推广、管理后台、账号 / 邮件 / 登录、用户协议、埋点、部署、多用户任务队列、公开首页与访客入口、额度门槛、口径切换、站点导航与「复盘为首页」的导航重排、归档恢复视图 `shortline_archive_day`。本机打开仍进盯盘，侧栏导航不变。
- 网站版同步：这一段进 main 的提交要么搬自网站版、要么网站版已有（arch/async-data 已由网站 `94600b6a` 同步），所以网站版 `docs/web/askill-sync` 直接登记到这次合并后的本地 main，下次 `scripts/sync-from-askill` 从这里往后搬。
- 检查：desktop 1120 例只剩缺 `.venv` 的 `kline_http_compat`；orchestrator 2255 例只剩缺 `.venv` 的 `kline_cache` 和之前就挂着的 `page_query` 一条；Python 2077 例全过（`test_market_voice` 要 PATH 里有 node），mypy 无问题；本机实例逐页自查无整页报错、无网站口吻。
- 网站 `7f7295df`（涨停池 17:00 定稿）在上次同步点之前、本地原来没有，这次不在范围里；已在同一天另行搬来（见下一节），盯盘「收盘定稿进度」改成 17:00 定稿。

## 2026-12-15 涨停池 17:00 定稿、各面板读同一份名单（分支 port/zt-pool-day-snapshot，搬自网站版 7f7295df）
- 东财涨停池收盘后还会变（2026-12-09 好当家 15:00 回封，15:28 那份还没有它，复盘侧栏 52、盘面 53）。取数层 `eastmoney._em_zt_api` 过了 17:00（往日一律）把涨停 / 炸板 / 跌停 / 昨日涨停池按日期存进 `<数据根>/shortline/day-pools/`，所有进程共读；没定稿的进程内只复用 30 秒。
- 统一定稿时刻 `orchestrator/src/finance/shortline/settle_clock.ts` 的 `POOL_FINAL_HM = "17:00"`：读池子的 15 个端点 `cache_settles_at`、复盘数据仓（本地统一的 `TODAY_SETTLED_HM` 16:00 → 17:00，`ARCHIVE_VERSION` 3）、战法面板合并快照、盯盘「收盘定稿进度」都按它；收盘取数 17:05、战法面板 17:30、模式账本 17:45。编排器把本机数据根经 `VRA_DATA_ROOT` 交给取数进程。
- 网站版的「先回旧」时段边界（`stale_window.ts`）本地没有这一层，不搬。详见 `worklog/zt-pool-day-snapshot-done.md`。
- 一并搬了网站 `c3ba31f1`：收盘后到 17:00 定稿前各池每次取三次合并（没定稿的只复用 30 秒），一次要近 20 秒，盯盘「此刻情绪」这一路收盘后的取数时限从 15 秒放到 45 秒（`watch.ts` 的 `LIVE_NOW_CLOSED_TIMEOUT_MS`），盘中照旧 15 秒。

## 2026-12-15 网站版 210531dc..bfac039e 的通用改动搬回本地（分支 claude/web-sync-1215b，搬自网站版）
- 搬了：龙虎榜半张不定稿（`8622d340`：沪市或深市一只都没有就写哪边没公布、partial 不进仓；席位缺口只在 18:30 前算；收盘摘要只报已公布数；回测龙虎榜半张不落盘、18:30 前的暂定再核对；本机复盘数据仓按 17:00 定稿，旧龙虎榜可能是半张，`review_dragon` 单块口径版本升到 2）；东财板块榜、成分、逐只主力净额先走数据页转发（`143ae38f`）；定时任务重排（`f7aa3d6b`、`604311fb`、`8992f375`）；重活名额（`046fb620` 的 heavy_slot 部分）；快照内存层淘汰（`a8f8d69c` 的快照部分，带 `readSnapshot` 的 `remember: false`）；notify 接口特征快照按本地重录（`bfac039e`）。`1f2661fa`（板块资金流走数据页、「还没发布」不算源站失败）上一批已搬（本地 `18a725a3`）。
- 战法定时任务（北京时间）：16:45 题材成分快照（只联网）→ 17:05 短线收盘取数 → 17:30 面板更新（只算增量；口径升级还没整条重算时面板不往后算，新旧口径不混）→ 17:45 模式账本 → 21:00 夜间补齐（交易日：口径升级的整条重算、面板没到当天先补、近 10 天龙虎榜和缺的分钟线、股本增量；整条重算后当晚补记账本）→ 02:00 夜间重算（每天，`everyDay` 不看开门判断：股本每周全量、整条重算兜底、列式文件清理、回收区；09:00–20:30 开机不补跑）。16:05 旁路回补撤掉。
- 重活名额 `orchestrator/src/finance/heavy_slot.ts`：本进程排队 + 数据根上的 `finance/heavy-slot` 占位，复盘补数（`review_prepare` 的子进程）和 21:00、02:00 两趟排同一个队；`scripts/start` 双进程形态下 API 进程和后台进程互相让，单进程形态只在本进程里排。本地没有网站的 market / tasks 容器、行情共用根，一律按本机数据根。
- 本机特有的补跑（`tactics.ts` 的 `localCatchUp`，网站版没有）：Core 定时任务只在当天到点之后跑，所以电脑 21:00 关着的话那一趟第二天白天**不会**补；02:00 那趟早上 09:00 前开机会补跑、09:00–20:30 开机跳过。只按网站搬，晚上不开机的电脑在口径升级后面板会一直停着、股本全量和回收区永远不做，所以：17:30 面板更新发现口径升级 → 不等 21:00，在后台马上做 21:00 那一趟（整条重算、面板补到当天、补记账本）；17:45 模式账本记完 → 今天凌晨 02:00 那趟没做成就在后台补做。21:00 其余的活（晚到的龙虎榜、缺的分钟线）由第二天 17:30 面板更新后那一趟旁路回补补上。手动「立即运行」不连带补跑。
- 这一批当时没搬的「复盘今天常备只现算今天、往日读存档、输入没变不重算、龙虎榜两块接上」（`ffba8ddc`、`a8f8d69c` 其余部分、`046fb620` 的 fetched_at 部分、`717a3a50`）连同它们依赖的 12-09 复盘底座，已在下一节补齐。网站专属的 `docs/web/`、`web_roles`、`web_notify_public` 测试、通知的 `audience` / `userFacing`、排队上限不搬。

## 2026-12-15 网站版 12-09 复盘底座和这一批剩下的复盘几项（分支 claude/web-review-base，搬自网站版）
- 先回旧与打开就有数（`b5eeef9e`、`2193ba65`、`752a9da5`、`fe9b8a96`、`a4897264`、`f2d66a70`、`f46a38b8`、`8cd644e6` / `0f28a19f` / `4ffd07fc` 的个股与取数部分、`058e03f1`、`7659c197`）：统计面板进仓、定稿标记、浏览器记住上一次换 IndexedDB；公共读数过期先回上一份、后台补（`finance/stale_window.ts`，盘中最多旧 10 分钟）；取数进程分两档、点开的图再高一档；资讯后台定时抓；明日验证拆两半；个股档案公共部分、分时、日 K 存一份（`stock_cache.ts`），盘后预算涨停、龙虎榜和自选持仓的档案（`stock_prepare.ts`）；战法指标目录、预设、面板状态按版本缓存（`cachedPy`）。
- 复盘「今天」后台常备（`cc908305`、`651edf8c`、`89157519`、`b905e624`）：`review_today.ts` / `review_today_warm.ts` / `review_page_store.ts`，收盘后到各块定稿（最晚龙虎榜 18:30、最迟 20:00）在子进程里一轮一轮算，各块按自己的定稿时刻（`review_archive.ts` 的 `SETTLE_HM`）进仓；往日补数让路（`todayBusy`），个股预算也让路；排进重活名额。
- 短线历史回补（`94da4bb0`、`4d0c6ed0`、`a933770e`、`bff4e375`、`ff67898a`、`d898c1e1`、`a2a9238b`、`7a00f797`）：新端点 `cn_shortline_daily_tdx`（东财保留期以外用通达信盘后包按收盘价推算情绪六项，端点 206 个），`history_backfill.ts` 在子进程里补；往日现问没拿到记进 `shortline/source-miss.json`（12 小时、三周以前的记 7 天）；推算补数确认补不回来的日子算齐；`VRA_FEEDS_OFF`（逗号分隔的端点）后台不取。
- 复盘只现算今天（`ffba8ddc`、`a8f8d69c` 其余部分、`046fb620`、`717a3a50`）：多日块和龙虎榜两块往日读那天定稿时存的逐日一行（`review-archive/<日>/rows/`），今天的取数一轮只取一次；定稿前输入没变不重算、只续常备区时间并把「取于」写成核对时刻（`shortline/day_inputs.ts` 的 `TRACED_VIEWS`）；短线历史回补也排重活队。
- 前端统一查询层（`9f471be9`、`61951262`、`b7326adb`、`1ea24e37`、`0dc2b8dd`、`702984ae`、`53e1d51e`）：导航入口悬停预取（`lib/pagePrefetch.ts`）、台账与侧栏共用一次读取、写入后标个人数据过期（`backend.onBackendWrite`）；复盘日先用本机日历定、各分页同时发；今日速览定稿后用定稿涨停池；盘中抽屉开着的票由后台推送分时（`minute_push.ts`）。
- 没搬（网站专属）：`9a8c27f4`（公共盯盘放宽到 25 分钟；资讯和速览预取那部分已搬）、`43d5c288`（公共盯盘名单先回旧、网站隐私文案）、`dd0418e9`（网站仓库没有 workflows 时的测试跳过），以及登录 / 退出、会员、容器内存、多用户公开快照、`deploy/` 与 `docs/web/`。搬来的注释里「共用数据区 / 谁打开 / 这台服务器 / 小容器」都改成了本机说法。
- 网站版同步：这一段都搬自网站版，网站版 `docs/web/askill-sync` 登记跳过到这次合并后的本地 main。
- 检查：orchestrator 2370 例只剩缺 `.venv` 的 `kline_cache`、之前就挂着的 `page_query` 一条，和设了 `VRA_PYTHON` 时 API 特征快照多出 `env` 来源（不设时通过）；desktop 1153 例只剩缺 `.venv` 的 `kline_http_compat`，打包通过；Python 2114 例全过（`test_market_voice` 要 PATH 里有 node），mypy 无问题。

## 2026-12-17 游资重做成大厅和房间，能看票、能聊（分支 mentor/port，搬自网站版）
- 范围：网站版 `a87e6f6a..9499e898`（`mentor/next`），按补丁搬，品牌保持「短线王」；版本升到 2.13.0。详见 `worklog/mentor-next-done.md`。
- 人物档案 23 位（`knowledge/mentors/personas/`、`sources/`），新增 8 位近期人物，档案多了说话方式、看票顺序、近况和名片；原帖出处随仓库发布（只有编号、日期、网址）。
- 后端：`mentor_voice.ts`（口气、越线、数字核对，不过就重写一次）、`mentor_stock.ts` / `mentor_stock_facts.ts`（看票，态度由程序按逐条结果定）、`mentor_chat.ts`（聊天）、`mentor_shared.ts`（数据目录下 `mentor-public/`，不带提问的看盘看票写过就直接用）、`mentor_views.ts`（`mentor_hall` / `mentor_room` / `mentor_stock` 三个读取视图）。旧的研判、观点追问、圆桌、收盘剧本、观点证据与检索整条链路连同提示词和测试删掉。
- 页面：`desktop/src/verticals/finance/mentor/`，大厅（一句大字、偏守—偏攻轴、拿一只票来问、大家都在盯、名片）和房间（看盘、看票、聊两句、他的打法、实战记录、说过的对不对、跟他练、原帖）；个股页、个股抽屉加「游资怎么看」。每处标「AI 模拟 · 非本人」，不给目标价和买卖建议。
- 和网站版的差别：网站版 11:38、17:12 两趟后台看盘由平台的模型写，本机的模型 key 只在浏览器里、后台拿不到，所以本地不登记这两个任务，`mentor_daily.ts` 只留名单和焦点票排序；看盘、看票、聊天都由用户点了才写，大厅焦点票按最新那天各人点名多的现算。登录、访客、AI 次数、`/public/view/` 都不搬。

## 2026-12-18 AI 用量逐项核过：按需给、少思考、吃缓存（分支 perf/ai-cost-port，搬自网站版）
- 范围：网站版 `de308136`、`a68378e5`、`1b312660`、`76c64c2f`、`846c8235`（只搬复盘和周报）、`c85e6d30`、`b3292ec0`、`31fe009a` 的通用部分，版本升到 2.15.0。没搬：资讯台（本地没有）、用量账本和成本页、管理后台、记账种类。
- 计费事实（DeepSeek 官方接口，2026-12-18 核实）：输入命中缓存比没命中便宜 50 倍，按「从开头起完全相同的前缀」自动命中；思考默认开、按输出计费。所以真正花钱的是每次新塞进去的内容和输出；固定内容排在请求最前、时间和会变的内容放最后；不要为省字按阶段裁剪固定提示词（会让前缀对不上）。
- 模型模板的 `request_controls`（`providers/*.json`）声明「不要思考 / 低档 / 高档」和输出上限各自的请求参数；`engines/direct_transport.ts` 的 `controlParams` 照它拼。没声明的模板请求体不变。写到输出上限会按「回答被截断」报错，上限只为拦失控输出，要放宽。
- 和网站版的差别：网站版在轻任务、游资、复盘周报里直接给 `thinkingEnabled:false`；本地版这几处改走 `apiDefaults`（只对模型 API 生效），本机 Agent 的思考不受影响；辩论保留 `reasoningEffort:"low"`。以后从网站版同步这几处要留意。
- 对话助手的「盘面速查」（`finance/assistant_market.ts`，经 `Plugin.assistantTools` 插槽接入）只回点名的题材、个股、读数那几行；`tool_present.ts` 取数默认给 `extra.text` 摘要，带 `detail: { match, limit }` 才给匹配的明细行；研究的 `read_run_file` 读取数文件给压缩后的文本（`compactEnvelopeText`），第一行是读取信息。
- 题材树每个题材多一项 `broken_members`（「炸 N」是哪几只，和个数同一口径）；旧存档没有这一项。

## 2026-12-21 盯盘、今日速览加「昨日涨停 · 分板位反馈」（分支 feat/live-board-feedback，搬自网站版 e7422d14）
- 来自用户建议：竞价时就想看复盘那张「昨日强势股分板位反馈」。前端 `shortline/liveFeedback.ts`（纯计算）和 `LiveFeedbackPanel.tsx`：和复盘 `feedback_matrix` 同分档、同样本（不含昨日炸板），用盯盘轮询的逐只报价现算，列名按竞价 / 盘中 / 收盘换；后端梯队行多一项 `limit`（`watch.ts` 的 `priceAtLimit`，不分时段），回放帧同记，旧帧按幅度推算。
- 默认看板「盘中结构」第一行，前后端默认版面同步；今日速览竞价、盘中把它放最前；竞价 09:25 快照存下之前，首屏一句话改用逐只竞价报价现算（`glance.ts` 的 `auctionNow`）。盯盘总览不再给语音开关占格（`atlas/watch.ts` 的 `ATLAS_SKIP`），保持 6 × 6。
- 和网站版的差别：本地没有游客固定数据，`panelViews` 里游客那一段不搬；本地速览没有资讯卡，只把它插到竞价、盘中两段最前。2026-12-18 收盘读数与复盘定稿表逐格对过。

## 2026-12-21 网站版 bfac039e..3d5d4fce 逐个核过，通用改动补齐（分支 port/web-sync-1221，v2.22.0）
- 范围：网站版 12-15 19:35 之后到 12-21 的 156 个非合并提交逐个核对。结论分四类：已在本地（同步自本地、之前已搬、或 Codex 两边各做一份的交易模式）、网站专属（会员 / 支付 / 登录 / 游客 / 资讯台 / 使用引导 / AI 悬浮球与大抽屉 / 分享长图 / SEO / 邮件 / 管理后台 / 用量账本 / 部署）、已搬、部分搬。每个提交的结论写在各提交正文里。
- 交易日志（搬自 7751f42a、281a5ed4、1a4dc668、fc17da59 的候选部分）：同花顺与券商交割单批量导入（浏览器里解析、Excel 在 Web Worker 里读，新依赖 `xlsx` 0.20.3 取自 SheetJS 官方 CDN，和网站版同一个校验值）、导出图解、本批完整交易复盘、「个人报告」`/journal/profile`（新视图 `journal_entry`，读本机数据目录的 `tactics/panel`；只给交易日志页用，聊天助手和 MCP 都走不到）。预设候选 `journal/presetSignals.json` 由 `scripts/build_journal_signals.py` 生成，战法历史快照一变就要重跑（`test_journal_signals.py` 守着指纹）。**没搬**：ec780d58、3e21fbbe、a484fea0、08200f78、b5b8f5f8（个人 AI 深度报告及其核查链，会把个人成交和盈亏交给模型，违反本地「不进 AI」）。
- 交易模式（搬自 09011a6b、1396026b 的对比回测，dbcdcca5、ed2e2ca4、28486d01、6bf34d7c、003fc30d 去掉会员门槛的部分）：战法库「对比回测」（`compare_tactics`，复用 `conflicts`）、每日模拟「多模式持续验证」（`tactic_book_compare.ts` 的 `mode_books_compare`，只读）、「专属盯盘」`/watch/personal`（`personal_watch*.ts`，核对挂在 `watch_warm.warmOnce` 里、只在交易时段跑，所以只有 `scripts/start` 双进程形态采样；读本机数据目录，不读持仓成交、不进 AI；侧栏放在「今日」里盯盘下面，和网站版同位置）。网站的选购页、会员页、PlanGuide、共享系统示例、埋点不搬。
- 其余（搬自 f1ff2435、82f9114c 复盘部分、e0d05441、c80a483a、5252d919、8066ef37、9e82caf9 改名部分、3cbcb51b 任务中心部分、aad0d87c、ede8b578 字体部分、a05daae8 / cb22ead2 回放死代码）：个股抽屉关闭不拆（`core/lib/useLingering.ts`）、`:has()` 规则收窄、复盘 / 盯盘 / 沉浸式页面组件不再订阅 `useIsFetching`（`RefreshButton`）、个股盘后预算进度文件记 `step` / `heap_mb` / `failure`、任务中心改进度中心（`lib/taskLists.ts`，详情按 seq 增量取）、「人物」改名「游资」、快讯标签留 ST、截图只内嵌同源字体、盯盘回放删掉延迟行情和访客快照分支；观察条件页「站内收件箱」改成「提醒」。
- 没搬、本地不适用：AI 名额按任务种类分开算（f8548155，本地没有名额机制）、顶栏单一实底按钮（8763ffb0，本地页头本来只有一个实底按钮）、iPad 顶部导航选中线（87c94d87，本地没有顶部导航）、「游资」栏目名上的 AI 角标（9e82caf9，网站推广样式）。
- 反方向：本地 0777444e（Codex 结构化输出改严格模式，`strict_schema.ts`）网站版原来没有，这次一并补到网站版，网站版 `docs/web/askill-sync` 推进到这次合并后的本地 main。

## 2026-12-22 模式重做和「我的」整合撤回（v2.24.0）
- 2.23.0（PR #66，合并 `11b5d2a1`）搬来的网站版模式重做和「我的」整合，仓库主人看过效果后不满意，当天撤回；网站版同时撤回到 2.31.5 的样子（网站 2.33.0）。代码回到 `7846e005`（2.22.0 加 5 个搬自网站版、和模式无关的修复），v2.23.0 的标签和正式版留在历史里。
- 撤回时发现：搬运通达信名称截断那次（`7846e005`）误把 `desktop/src/verticals/finance/journal/ModesTab.tsx`（交易日志「我的打法」页签）一起删了；2.23.0 的新页面不再用它，所以当时没暴露。2.24.0 从 2.22.0 原样恢复。
- 改版的设计、实现和检查记录都在 `8c5b6980..11b5d2a1` 的历史里（工作记录 `docs/handoff/worklog/modes-mine-redo-done.md` 在 `11b5d2a1` 里能看到），要再做先从那里看起。

## 2026-12-23 数据源报警线、停牌票不留在涨停池（分支 feat/source-alert-lines，v2.25.0）
- 按网站版服务器五个交易日（12-17、12-18、12-21、12-22、12-23）按小时的真实成败定了报警线：`orchestrator/src/finance/source_alarm.ts`（只看盘中，故障率看端点来源、冷却次数看候补链的主用），`source_overview` 的 `alarms`，任务中心「数据源」醒目标出。阈值、依据、常态水平和回放结果见 `docs/data-routing.md`「报警线」。网站版另接健康检查和告警推送（`source_admin.ts`）。
- 主用和候补的先后按数据看过，不用调。
- 定线时查出 12-22、12-23 整天「内容不全」是停牌票 603360 造成的：东财把它带着 -100% 留在涨停池里。`limit_pools.py` 的 `_drop_suspended` 去掉这种行，`suspended_on` 判断昨天涨停、今天停牌的，天梯写「停牌」。

## 2026-12-24 找股票改成本机匹配（分支 perf/instant-search，v2.26.0，搬自网站版 9ec007eb、53a56a65）
- 原来每个搜索词都由后台去问东财 / 腾讯联想，一次 0.8–1.8 秒。现在沪深京 A 股和场内基金的名单放进浏览器，敲字在本机匹配（实测 5 到 20 毫秒出候选、不发请求）；港股、美股仍联网，搜到过的记在本机。
- 后台：`orchestrator/src/finance/symbol_index.ts`（视图 `symbol_index`、后台服务 `finance-symbol-index`）。A 股名单用全市场扫描那份（`market_scan.ts` 的 `marketInventory`；没有、超过 3 天或缺页时自己取），场内基金每 20 小时取一遍（`cn_market_inventory` 加了 `node` 参数：`etf_hq_fund` / `lof_hq_fund`）。双进程形态下后台进程取数并发布 `.local/symbol-index/index.json`，接口进程只读这一个文件；单进程形态由页面请求带着取。`version` 只跟代码和名称走，页面带 `?v=` 来问，没变只回一句。
- 页面：`lib/pinyin.ts` + `lib/pinyinTable.ts`（按字查读音，多音字在 `READINGS` / `WORDS` 里；表是生成的，按需加载）、`lib/symbolIndex.ts`（纯函数：建名单、打分、合并、要不要联网）、`lib/useSymbolSuggest.ts`（名单记在 IndexedDB、空闲预取、联网补充防抖 250ms 并缓存 10 分钟、`suggestOnce` 给一次性核对用）。搜索框 `SymbolSearch`、命令面板、游资 `useStockPicker` 都用这一个；旧的 `liveMatches` 删了，「只认当前输入」由 `composeSuggest` 保证。
- 排序：完全一致 > 开头一致 > 中间出现 > 同音 > 漏字 > 错一个；同档里自选、最近看过的在前，再按成交额。场内基金的名称不算「开头一致」（不然搜「银行」「证券」全是 ETF）。拼音不从一串字母中间起算（tme 不该对上 *ST美芝）。本机已经整名对上的（名称、完整代码、整个名称的拼音）不再联网（`needsRemote`），只对上一部分的照旧联网。
- 和网站版的差别：本地没有访客和公开入口，名单一律走 `/view/symbol_index`；联网补充走「找标的」工具。

## 2026-12-25 网站版 2.39.0 的通用改动搬回本地（分支 port/web-2.39，v2.27.0）
- 范围：网站版 `956c0fdc..6101c380`（全站提速、逐块三方评审、回测六处修正、北交所成交配对）。以网站版 `956c0fdc` 为共同起点做三方合并，冲突按「本地现状 + 通用改动」逐处定，拆成七块同时做；怎么定的、没搬什么、怎么查的见 `worklog/web-2.39-port-done.md`。
- 没搬（网站专属）：会员和额度、访客与登录、协议、收银台、资讯台（时间轴、节点简报、自选简报）、使用引导、悬浮球与大抽屉、顶部分栏、公开页与 SEO、分享长图、管理后台、部署、请求计时（`request_meter`）和「只读现成的」名单，以及个人 AI 深度报告（会把个人成交交给模型）。
- 和网站版的差别：
  - 侧栏导航不变，选手和资料库照旧在侧栏里；研究记录并进任务中心，`/notes` 照样能打开。
  - 提醒去处多一种钉钉群（网站版去掉了，本地有人在用），另有系统通知；微信收消息由后台进程管，没有后台进程时由单进程自己管。
  - 复盘哪一天都能看，专属盯盘不按会员限条数。
  - 游资没有后台定时看盘（沿用 12-17 的约定）。
- 写新功能要守的（都有测试）：
  - 页面的读取不等数据源：后台备好的直接读；调用方自己要「多新」的、一份都没有的用 `orchestrator/src/finance/hand_fetch.ts` 的 `handFetch`（有就先回、标 `stale`，没有就抛「正在取」，后台补）。给 AI 的资料、后台任务、用户点「重新取」照旧等取全。没补齐的结果不进复盘存档。
  - 新端点必须写 `cache_max_age_sec`（`test_registry_sources.py` 守着，故意不写的列在 `NO_MAX_AGE`）。
  - 页面定时取数只用 `lib/query/pollRules.ts` 的 `pollEvery` 和 `lib/pollLoop.ts` 的 `pollWhileVisible`，没取到就让它抛错，不自己写重试。浏览器里取数接口的内容只经 `readReply` / `readReplyEach` 读（`fetch_reply_guard.test.ts` 守着）。
  - 图表经 `EChart.tsx` 异步取；重的面板用 `core/lib/preloadable.tsx`。
  - 从复盘归档、快照借来的读数带它自己存下的时刻，不写成「现在」。涨停池和题材树 17:02 以后、龙虎榜 18:30 以后存下的才算定稿（`dossier_days.ts` 的 `finalFrom`）。
  - 「当天涨停」「主线」按题材线算（`orchestrator/src/finance/shortline/theme_lines.ts`，前后端共用），别再拿单个涨停原因排名。
  - 龙虎榜席位只认 `sources/dragon_seats.py` 的对照表，加一条要带媒体报道出处（`docs/data-routing.md`「龙虎榜席位对照表」）；改了表，`SEATS_VERSION` 和 `dragon_review.ts` 的 `LABELS_VERSION` 一起升。回测用同一张表，`tactics/side/lhb/` 存报表原文、读的时候现分。
  - 带股票代码的记录读出来都过 `finance/ledger_read.ts`（北交所老代码换成现在的），存着的不改。
  - 游资人物档案是 `persona-3`：看票只判这只票自己的那几步（`look.order[].scope`），打法分进攻和防守（`modes[].side`），结论由程序定。
  - 「存进研究记录」加新种类，`lib/notes.ts` 的 `KIND_TO_CATEGORY` 和 `ledger_kinds.ts` 两边一起加。提醒要往外发走 `alertNotices`，不自己发请求。
  - 产业链的环节表 `knowledge/chains/chains.json` 只写「哪个环节看哪几个板块」，不写个股。
- 回测面板的派生版本从 6 升到 9：升级后第一次更新面板时发现口径变了，在后台整条重算一遍，不用手动做。

## 2026-12-25 第一次打开不再空等（分支 fix/first-open-evening，v2.27.1）
- 2.27.0 发出后用空数据目录查出来的：收盘后第一次打开盯盘要等 3 分多钟才有数。东财的请求全机排一条队（取数层 `common.py` 的 `_em_serial`，两次隔 1 秒多），快讯在页面进程和后台进程里各取一遍近五天的涨停名单，盯盘自己要的排在后面；排队的取数还占着取数进程，只要零点几秒的报价也跟着等。
- 现在：同一天同一张定稿的涨停池同一时刻只有一个进程在取（`limit_pools.py` 的 `_only_one`）；页面这边后台会取的只读手上的（`hand_fetch.ts` 的 `elsewhere`）；盯盘头一轮按「当场点开」的档取（`monitor_state.ts` 的 `openingFeed`），写全以后快讯配盘面、复盘补数、个股预备才开始（`afterFirstFeed`，最多让 90 秒）；今天头一轮全市场扫描不拦着面板和题材发布。
- 有人当场等着的取数在东财那条队里也排前面（`common.py` 的 `em_urgent`，进程池 now 档带过去）；昨日复盘等第一次轮询回来再取（`panelViews.tsx` 的 `firstReadPending`）；涨停家数没到手时页面几秒来问一次，到手以后照旧（`watch.ts` 的 `poll_ms`）。头一轮报价只等昨日梯队，「昨日成交额前十」（先下通达信盘后包）和大票名单（翻全市场）没到的写正在取、到了补进名单（`loadLists` 的 `late`）。
- 写新的后台服务时，起来头一阵要取东财的，先 `await afterFirstFeed(ctx.dataRoot)`。页面上「还在取」和「没取到」分开写：盯盘读 `preparing`，指标带读 `nowReading().pending`。
- 发布前要用空数据目录、只开一页查一遍第一次打开：拿有数据的副本走查看不出来。

## 2026-12-25 往日涨停名单里混着拼错的行（分支 fix/first-open-evening，v2.27.1）
- 发布 2.27.0 时发现盯盘「昨涨停」63 只、复盘 62 只，查下来 12-24 的名单里有两行是假的。东财每台服务器各存各的一份，往日的涨停池有的存坏了：行数不变，有的票出现两遍，有的行是两只票拼起来的（甚至拼出不存在的代码）。原来按代码去重、几份并在一起，错行也并了进来。
- 取数层（`eastmoney.fetch_pool`）：往日的逐行核对，一行至少两台给得一字不差才收；往日回空名单先看东财还给不给那天（`limit_pools._em_withholds`，不然过了保留期炸板、跌停会被存成 0 只）。存档升到第 3 版，第 1、2 版的东财名单用到时重取，东财不给了的留着原来那份。
- 名单读数变了的那天和后两个交易日，后台自己把读名单的各块重算（`orchestrator/src/finance/pool_recheck.ts`，接在 `review_prepare.ts` 后面，做完不再扫）；个股档案（`finalFrom`、`dossierUsable`）和回测面板（`panel.py` 的 `pool_fixes`）也认重算好的时刻。
- 发布前拿本机和网站版服务器两份存档整批重取核对过：本机近 14 个交易日里 12-14、12-22、12-24 三天混了错行，已改对；服务器上近期的都是对的。东财现在只给到 12-07，更早的改不了，本机 11-30、服务器 11-24 各有几行可疑的，存档里写明。
- 盯盘「昨日梯队」（`cn_shortline_ladder`）也从那天的名单来，但不属于复盘的哪一块，2.27.1 重算时漏了它，2.27.2 补上（`review_redo.ts` 的 `poolTasks`）。新加读涨停名单的端点，`review_redo.test.ts` 会按注册表核对有没有漏。
- 名单变了的那几天整条自动重算在数据副本上走过一遍：10 天约 13 分钟，一天半分钟到两分四十秒，做完自己停；前后逐块比过，没有少块、没有变差。
- 改这类「存档规则」先在数据副本上整批跑一遍再看结果：第一版就是这样发现会把老日子的炸板、跌停存成 0 只。

## 2026-12-26 周末打开盯盘也有数（分支 fix/ladder-follows-pools、fix/weekend-panels，v2.27.2、v2.27.3）
- 休市日的盯盘停在上一个交易日收盘：`cn_shortline_live` 给了往日的 `date` 就回那一场收盘时的同一组数（`watch.ts` 的 `refreshLiveNow` 在休市日取一次就停），顶上那排写「12-25 收盘」。前端数昨日涨停股的逐只报价一律经 `todayReadings.ts` 的 `sessionRows`，别直接按 `r.today` 数：休市日没有「今天的报价」，会整排空着。
- 整张名单（自选、持仓、大票、成交额前十）用 `sessionView`，时点快照用 `sessionSlots`（`WatchData` 的 `session`，只在休市日有）；面板按时点快照出的都经 `panelViews.tsx` 的 `bySlots`；`d.r` 仍是今天那一份，「今日待验证」和顶上那排的收盘判断要的是它。没指定日期时点「回放」，放的也是上一个交易日（`useWatchSource` 的 `lastDay`）。

## 2026-12-26 涨停样本不丢一个月以前的日子（分支 fix/samples-from-archive，v2.27.4）
- 定稿的名单（`shortline/day-pools/`）永久留着，取数快照 7 天没人读就清。过了东财保留期的日子要不要从存档重算，只在 `history.ts` 一处判断：`consistencyFor(ctx, 端点, 日子, …)` 自己查 `poolsSaved`，不再是一个可以忘了传的参数。原来涨停样本、近 5 天热度、盯盘核对的基准三处漏了，缺着日子的涨停样本还按「齐了」永久存下。
- `poolsSaved` 按端点定：`cn_shortline_settled`（涨停样本）只要昨日涨停那一张、谁家的都行，它把一段日子的票放在一起统计，不逐日比；其余端点要三张都是东财原生的。新加读名单的端点，先想清楚属于哪一种。
- 名单存着、这一次却没算出来的日子（`fetchPastDay`）：一律抛「正在取」，不记进 `source-miss.json`（老日子记一笔，比它更早的一整周都不再取），也不让缺着这天的结果当齐了进仓。
- 情绪历史的推算补数：同花顺顶上的那天不算东财原生（`hasNative`），照样推算，不然历史中间空一段。

## 2026-12-30 盘中逐项看出来的修复（分支 fix/live-1228，v2.27.5，搬自网站版 2.39.3）
- 做法：12-28 整天、12-29 早上对着真实行情逐项看，每处先量出差多少再改。网站版 2.39.3 里和会员、部署无关的都在这里；「观察条件自动核对」那个开关、资讯简报的说法是网站版专有，没搬。
- 写新功能要守的（都有测试）：
  - 逐只报价什么时候现取只问 `watch.ts` 的 `quotesMoving`、`closingDown`：竞价、连续竞价、收盘后到 15:08 都算在动。
  - 涨跌家数 09:25 撮合前是「还没有」，不是 0；东财没给时按手上的全市场报价照同一个范围数。
  - 一个题材涨停几家，盯盘也按题材线数了（`watch_board.ts` 的 `boardLines`、`lineGroups`，并线看近 5 个交易日的名单，前几天的后台补）。规则只有 `theme_lines.ts` 一份，别再按 `tags` 自己数。
  - 要列「哪几个行业」，东财的板块资金用 `board_type: "industry1"`（31 个一级行业）；`industry` 把三级混在一张榜里，前三名常常是同一笔钱。
  - 源站坏一次歇 1 分钟、歇完还坏才歇 5 分钟（`source_fallback.ts` 和取数层 `limit_pools.py` 同一条规则）。
  - 只当候补的端点在登记表标 `backup_only`，不算进它登记的来源，报警线不为它响。
  - 往日不会再变的端点要写 `cache_settles_at`，不然存过一天就作废、下一个打开的人等现取。
  - 页面请求里读按行存的大文件（`shortline/market-alerts/` 这种一天几千行的），先找到要的那几行再解析，别整份 `JSON.parse`：占的内存会逼整个进程停下来回收。
  - 往后看的是哪一段一律用 `mentor_slot.ts` 的 `aheadOf(时点, 日期)`，提示词和页面标题共用，别再写死「明天」。
  - 把以前写的文字再给模型看，正文先过 `mentor_day_words.ts` 的 `datedWords(文字, 写的那天)`，把「今天」「昨天」换成日期；预案是替第二天写的，不换。
  - 天梯的 `settled` 只说这一场收完了；要「17:00 定稿以后的名单」看 `LadderDay.final`（同 `dossier_days.ts` 的 `finalFrom`）。
  - 要拿日 K 存成定稿、当齐的，先看 `abnormal.ts` 的 `lacksToday`：收盘后个别票当天那根出得晚，取数层（`sources/tx_kline.py`）按报价补，补不上的在信封 `extra.today_bar` 写明。停牌（`halted`）不算缺。
  - 页面代码（和页面引用的后端文件）里不写带「往回看」的正则 `(?<=`、`(?<!`：iOS 16.3 及更早一载入就报错、整页起不来。换成 `core/lib/notAfter.ts` 的写法；打包时再出现会直接报错（`vite.config.ts` 的 `noLookBehind`），`old_browser.test.ts` 守着。
  - 页面要用较新的浏览器接口，先看 `core/lib/oldBrowser.ts` 补没补；它要排在 `main.tsx` 第一条引用。
  - 页面没打开都落到 `RouteErrorPage`：这一页的代码没下到时先看是不是换过版本，换过就自己重开一次（`core/lib/siteUpdated.ts`），断网、服务没起来的照常显示出错页。
  - 某只某天的公告读视图 `day_notices`（`day_notices.ts`，按代码和日期存，「那天没有」也存）。取数层把「一条都没有」当成没取到、不留快照：按日期问、多半是空的读数，都要自己把「没有」存下。

## 2026-12-31 元旦前：工作日休市、跨年会算错的地方，收盘定稿后不再反复取数（分支 fix/after-close-idle，v2.27.6，和网站版 2.40.0 里的那一批相同）
- 2027-01-01（周五）是这套代码遇到的第一个工作日休市，也是第一次跨年。查法：把整套测试的钟拨过去跑一遍，再起整站拨到那天逐页看。
- 写新功能要守的（都有测试）：
  - 收盘后不会再变的读数，定稿时刻（17:02）以后取全过一次就停，别整晚、整个周末按节拍取：源站夜里断一阵，就会一直失败、往外报警，而页面早就用不着了。照 `watch_board.ts` 的 `every`、`watch.ts` 的 `refreshLiveNow` 写。涨停名单要看它自己的 `LadderDay.final`，不看几点读的：手上那份可能是 17:00 刚过存下的，17:05 才换成定稿后取的。
  - 后台只在读数变了时才重写发布文件，收盘后停取，文件就一直停在那一刻：判断它还能不能用，先看 `watch.ts` 的 `dayDone`，别只看隔了多久。
  - 「下一个 / 上一个交易日」「那天开不开市」别按周一到周五数：取数的交易日历只有过去一个月，没列到的日子用 `cn_trading_days.ts` 的 `nearTradingDay`、`likelyTradingDay`（要分清「安排还没公布」的用 `isCnTradingDay`）。元旦、清明常常是工作日休市。每年 12 月底交易所公布下一年的安排，在那里补一行。
  - 往后看的那天怎么叫，只用 `cn_trading_days.ts` 的 `nextOpenWord(日期)`（「明天」「下周一」「下个交易日」），提示词和页面共用；模型照习惯还会写「明天」，收稿时用 `mentor_day_words.ts` 的 `openDayWords` 换掉。写在某一天名下、哪天都能翻回来看的标签写「次日」「上一个交易日」，不写「明日」「昨晚」。
  - 财年 T 是一致预期表的第一年，也就是第一个还没出年报的财年（`fetch_estimates.py` 的 `fiscal_t`），不是今天的年份：1–4 月还是上一年。东财研报列表里「今年 / 明年」的预测按它返回的 `currentYear` 数，不是研报发布那年（`common.em_report_fy`）。
  - 09:15–09:25 撮合前，报价里的 0 和挂单价都不是今天的读数：指数、成交额榜、资金流向、开仓读数、回放第一帧，都等 09:25 以后才开扫的那一轮（看扫描的 `completed_from`，不看此刻几点；`watch_themes.ts` 的 `unmatched`、`indexOpened`）。指数的时刻会先跳到 09:25:00、价还是昨收，要有成交或涨跌才算开出来。
  - 当天还没到发布时间的，取数层抛 `NotYetPublished`、信封标 `extra.not_yet_published`，不当取不全、不当源站坏了；报警线、健康检查都认它。编排器按「源站回得好好的、只是没有」办（`series_chain.ts`）。
  - 源站写的「更新时间」不当数据的日期：同花顺指数行情停在前一天收盘，更新时间照写当天这一分钟。没有成交时间的读数，要和带成交时间的那份对得上才用（`eastmoney._breadth_backup` 拿成交额对；`docs/data-routing.md` 七条纪律第 3 条）。
  - 涨停原因同花顺 9:40 前后才写第一批，之前有一两只不等于「有了」：手上的盖不住一半就照「还没写」办（`watch_board.ts` 的 `withKnownTags`），页面写还有几只没写，不写「没取到」。
  - 存进文件的墙上时刻（排队、冷却、快照），读的时候要防「将来」：电脑的钟走快过再校准回来，照着等就是几小时。等待最多一个间隔，比最长的冷却还远的不认（`shared_throttle.py` 文件头、`source_fallback.ts` 的 `merged`、`snapshot.ts` 的 `within`）。拨钟做演练时给 `VRA_THROTTLE_DIR` 另指一个目录，默认那份是全机共用的。
  - 后台轮着看的服务，休市日也按 1 分钟看：各块多久取一次有自己的间隔，看得勤不多取数，看得少页面就一直「正在取」（`watch_warm.ts`）。

## 2026-12-31 收盘价换得快、第一次打开题材名单提前（分支 fix/first-open-themes，v2.27.7）
- 收盘后头几分钟（`closingDown`，15:00–15:08）后台照盘中的节拍走，补扫的次数按分钟算（`watch_warm.ts` 的 `warmDelay`、`CLOSE_TRY_MS`）。各块取到的要等下一圈才写出去，原来 15:00 一到就一分钟一圈，收盘价要三分多钟才换上。和网站版 2.40.1 相同。
- 手上一份题材名单都没有时，按「当场点开」的档取，不排在补历史数据后面（刚装好的第一次）。昨日梯队没取到的隔 15、30、60 秒再取（`watch.ts` 的 `LADDER_RETRIES`）。
- 收盘后在不在涨跌停一律按东财的名单核对（`watch.ts` 的 `limitByPools`），和复盘同一口径；盘中才只看价格。
- 后台补一份、排队也算时间的，时限用 `calendar_sources.ts` 的 `FILL_TIMEOUT_MS`（3 分钟）；`openDayWords` 不动「明天休市」这类说的就是不开市那天的话。
- 网站版 2.40.1 另外几处是它专属的（请求计时、健康检查、逐只报价共用一份、外围面板），不搬。

## 用户的偏好（项目主人是产品经理，用中文沟通）
- 界面气质：扁平、极简、高级、有科技感、带一点炫酷，参考苹果和谷歌的克制；不要 AI 味（渐变铺色、光晕堆叠、emoji、胶囊按钮、仪表盘或粒子装饰、营销腔文案）。详见 `design-brief.md`。
- 复盘要两种模式并存且都做深：非全屏是上下滚动的信息流；全屏“沉浸式”是大屏看板，不对面板做取舍，全部面板靠场景编排纳入。详见 `review-modes-spec.md`。
- 希望直接动手改，而不是只给文档；可以拆子代理并行。改动要有测试，界面改动要截图自查。
- 提交身份：Barryyangdong <243870007@qq.com>，conventional commit，中文消息。

## 这一轮做了什么
1. 五条线代码级审查（`review/`）：前端架构、界面交互、后端与安全、数据计算、AI 与工程化。
2. 第一批修复：数据计算正确性、后端稳定性与安全、设计系统与去噪（`worklog/data-done.md`、`backend-done.md`、`ui-done.md`）。
3. 第二批：交互骨架（全局交易日、⌘K 键盘精灵、快捷键、个股抽屉、非模态 AI 侧栏、新导航）和盘面、题材、今日三页重做（`skeleton-done.md`、`pages-done.md`、`integration-done.md`）。
4. 独立复核及其修复（`independent-review.md`）。
6. 题材页两种模式（`theme-modes-done.md`）。
5. 盘面复盘两种模式：面板注册表 `desktop/src/verticals/finance/review/panelRegistry.ts`，沉浸式 `desktop/src/verticals/finance/immersive/`，信息流 `review/feed/`（`immersive-done.md`、`feed-done.md`、`modes-integration-done.md`）。

7. 新规范铺到全站和新标志（「王」字 + 阳线 K 线），分支 `ui-rollout`（`worklog/ui-rollout-done.md`）。
8. 2026-12-03 标志换成字母 K（竖画是一根 K 线，红色折角是两臂）：侧栏、网页图标、README 头像、`assets/icon-source.png` 都已换；512 像素原图和矢量在 `assets/askill/logo*`。

## 后续事项
- 信息流和沉浸式两种模式已铺到题材页（`worklog/theme-modes-done.md`，看板框架已抽成通用的 `immersive/shell.tsx`）；还要铺到今日、历史与统计等页面。
- 审查里尚未做的大项：TanStack Query 数据层、Hono + zod 接口契约、常驻 Python worker、进程拆分、状态数据迁 SQLite、prompt 目录化与评测、品牌与版本号统一、README 瘦身、lint/format 接入。优先级见审查文档的路线图。
- 需要在真实行情下确认：沉浸式真全屏与换日数字滚动；情绪历史后台预热后的首屏耗时；盘中时态说明条。
- 全站铺开的遗留已收掉 `<Field>`、开关组件、Button loading、交易日志和盘面分页的半角标点、FactsPanels 的 Section（见 `worklog/ui-rollout-done.md` 第 5 节）；剩下的也在那一节。README 封面和 assets 里的旧标志待仓库主人确认后再换。
- 已知小问题（2026-12-03 已修）：盘面页沉浸式入口改 Shift+F、J/K 只在焦点落在信息流里时换章，F/J/K 开头的拼音照常唤起键盘精灵；6 段版面与信息流合用 `FEED_UNITS` 一套分组；手机端 AI 半屏停在底部 Tab 上面；交易日历每天取到的 30 天窗口在本机接成连续的已核对历史，核对范围随使用往前延（不加大窗口、不多发请求，日历源仍是 baostock 的原有调用；首次使用或断开一个多月后，更早的日子仍按工作日估计，交易日条上写明从哪天起核对过）。

## 本机启动
双击仓库根目录的 `启动短线王.command`（未入库，见 `.git/info/exclude`）：缺 Node / Python 时下载到 `.tools/`，首次运行 `scripts/setup`，然后 `scripts/start`，页面在 http://127.0.0.1:5940。
