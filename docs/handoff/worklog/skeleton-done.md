# 短线王交互骨架：完成记录（w2/skeleton）

工作区 `/home/claude/wt/skeleton`（分支 `w2/skeleton`，基于 `5ec15f6`），5 个提交，没有 push：

| 提交 | 内容 |
|---|---|
| 90afd4a | 全局交易日 store、交易日条、数据状态灯、快捷键注册表、useRowNav |
| 4eb373c | 个股抽屉、StockLink，接入题材成分股、昨日梯队、自选列表 |
| 804cd53 | AI 改非模态侧栏、证据 chip、动作卡；删除死代码首页 |
| 5cad5b1 | 命令面板 + 键盘精灵、全局快捷键、? 速查浮层 |
| f773007 | 信息架构改为 今日 / 复盘 / 个股 / 研究 / 人物 / 我的；Layout 顶栏接入；手机底部 Tab |

## 一、做了什么（逐项对照任务）

1. **全局交易日**：`lib/tradingDay.ts`（zustand）+ `lib/tradingCalendar.ts`（纯函数）。日历复用 `fetch_trade_calendar`（`backend.fetch` 默认读快照，前端再按北京日期存 sessionStorage）。窗口（近 30 天）内以 baostock 为准；窗口外按周一到周五估计，界面标「日历未核对」，**不硬编码节假日**。日历取不到时用「今天（周末退到周五）」兜底。与地址 `?date=&mode=` 双向同步（`TradingDayUrlSync`，挂在 Layout），**只在 `/shortline*`、`/watch*` 上读写**：选手分析的 `?date=`（比赛日）、回测的 `?mode=` 不碰。条上换日子会顺手清掉 `reminder / reminderDay / sampleDate`（和原来页面里手选日期的规矩一样）。
2. **顶栏 TradingDayBar**：`◀ 11-30 周一 ▶ [盘中｜收盘] 最新`；点日期弹自绘月历（周一开头，休市 / 周末 / 未来置灰，方向键移动、PageUp/Down 换月、Enter 选、Esc 关），不用原生 date 输入框。旁边 `DataStatusLight`：实时（绿点）/ 延迟（琥珀，交易时段 2 分钟没回包）/ 离线（连不上本机服务）/ 未开盘 / 已收盘 / 休市（灰点）+ 最后回包时间；点开是原来的「数据状态」（MonitorStatus + MarketCoverage）。数据来源：`backend.call` 每次回包报到 `lib/connectivity.ts`，时段按北京时间现算。
3. **命令面板 + 键盘精灵**（`components/CommandPalette.tsx`）：⌘K / Ctrl+K；不在输入框时敲数字或字母直接打开并带入；G 序列没接上（如 `gz`）也转给它。分组：最近 → 个股（找标的工具 `search`：代码 / 名称 / 拼音，另加本地自选和「按代码打开」）→ 题材（题材库 + 产业板块）→ 人物（游资）→ 页面（手写拼音首字母）→ 命令（上 / 下一个交易日、回到最新、盘中 / 收盘、AI、隐私、主题、速查）。敲 `1120` / `11-20` 直接跳交易日。个股 Enter 抽屉、⌘Enter 完整页、⇧Enter 加自选（留在面板里可连加）。过滤排序在 `core/lib/commandSearch.ts`（最近访问按时间加分）。
4. **快捷键**（`core/lib/hotkeys.ts`）：整站一个 keydown 监听，后登记优先，输入框里不触发（⌘K、⌘J 例外）。已登记：⌘K、⌘J、`[` `]`、`I`、`.`、`?`、`G` + T/R/H/S/P/M/J。J/K 行导航是 `core/lib/useRowNav.ts`，只在焦点落在那张表里时生效（别处 J/K 要留给键盘精灵搜拼音）；已接在 **LiveTab 的 StockTable（昨日梯队 / 自选 / 持仓 / 大票 / 成交额）** 和 **自选页 Watchlist**：J/K 移动、Enter 开抽屉、抽屉开着时跟随当前行。
5. **个股抽屉 / StockLink**：抽屉右侧 480 非模态（手机是 85% 高的底部卡片），AI 侧栏开着时让到它左边。内容：名称代码、现价（32px Num 带闪烁）、涨跌额与幅、涨停 / 跌停 / N 板徽章、换手 / 成交额 / 流通值 / 市盈、题材 chip → 当日 5 分 / 日 K 迷你图 → 涨停原因 → 所属题材 → 底部「完整个股页 / 加入自选 / 研究 / 多空」。题材 = 来源页带来的 + 用户题材库里含这只的。交易时段 15 秒刷一次现价。StockLink 已覆盖：题材成分股表（两种模式）、昨日梯队等 LiveTab 名称列、自选列表。
6. **AI 侧栏**（`core/ai/AiDock.tsx`）：去掉 showModal / 遮罩。≥1280 右侧并排（默认 400，左边缘拖 320–560，键盘 ←/→ 也能调），窄屏底部半屏；⌘J 开关，开关和宽度记本机。打开时焦点进侧栏，Esc 收起并还焦点；刷新时本来开着的不抢焦点。没登记页面也能问，面板顶上一行说清楚。`[ev-xxx]` 渲染成 E1/E2 chip，悬停 / 聚焦 / 点住显示字段、值、日期、来源、取数时间；查不到的 chip 用虚框并写「本页没有这条证据的明细」。`FinanceAiDock.tsx:39` 的 `window.confirm` 换成**动作卡**（任务、预计耗时、额度、写入位置 → 执行 / 取消；执行后原地显示任务编号和每 5 秒轮询的阶段进度，取消留一行记录）。快捷问题按栏目给 3 个，页面登记了就用页面的。AI 回答 1px 强调色左边线（60%），侧栏左边线 1px 强调色，去掉气泡底色。
7. **信息架构**：一级 今日（盯盘、市场资讯）/ 复盘（不变）/ 个股（个股行情、个股研究、多空观点）/ 研究（题材与产业、模式研究、历史验证、研报资料、研究记录；候选筛选、产业信号在 related）/ 人物（游资、选手）/ 我的（自选与持仓、交易日志、观察计划、事件日历、随身看板），设置固定底部。删掉：市场快照（`/watch/market` → `/shortline?mode=intraday`）、死代码首页（`pages/Home.tsx`、`HomeDashboard.tsx`、`lib/homeFeatures.ts`、`FinanceHomeAgent`）。新路由 `/s/:symbol` → `/workbench?symbol=`（带原查询参数），`/s` → `/workbench`。`WORKSPACE_PATHS` / `WORKSPACE_ALIASES` 同步。
8. **移动端**：顶栏只留 菜单（打开二级导航抽屉）· 页面名 · 交易日步进 · 搜索；底部 今日 / 复盘 / 个股 / 人物 / 我的（56px + 安全区，当前项顶部 2px 强调线）。密度、隐私、主题、AI 入口、状态灯收进抽屉底部一行（命令面板里也能开 AI）。

## 二、对页面文件的接线改动（告诉页面代理）

只做了最小接线 / 删除，没动页面内部结构：

- `pages/Shortline.tsx`：页头删掉「同日盘中」链接、`复盘日` 原生日期框、「回到默认」按钮（顶栏交易日条接管），去掉对应 import。页面仍读 `?date=`，所以条上换日子页面照常跟着走。**页面代理需要接的**：`?mode=intraday|close`（或 `useTradingDay().mode`）还没有页面读；`BadDay` 和 `noDay` 文案里「选一个日期再看」「回到默认的复盘日」现在指向顶栏；盘中时段最新交易日是今天，而盘面默认看的是上一交易日（review_date），两者要统一口径。
- `pages/Watch.tsx`：页头删掉「游资观点台」（进 ⌘K）、「同日复盘」、看哪一天日期框、「回到今天」，保留刷新。底下的「数据状态」折叠块还在，和顶栏状态灯重复，建议页面代理删掉。
- `shortline/LiveTab.tsx`：`Name` 的非选择分支改成 `<StockLink showCode meta={{ boards }}>`；`StockTable` 的 tbody / tr 接 `useRowNav`。
- `shortline/ThemeReview.tsx`：成分股名（非联动模式的 JourneyLink、联动模式详情头的 `<b>`）改成 StockLink，meta 带板位、涨停原因、题材、样本日；删掉不用的 `href` 变量。
- `shortline/ReviewTab.tsx`：`StageCard` 里加一行 `useRegisterEvidence(cited.map(...parseEvidenceLine))`，把「查看依据」登记给 AI 侧栏的 chip。
- `pages/Watchlist.tsx`（不在页面代理范围，但列出）：名称按钮换成 StockLink；tbody / tr 接 `useRowNav`，J/K 同时换下面的走势。
- `lib/backend.ts`：`call()` 里加两行状态灯上报。

## 三、新 API

```ts
// lib/tradingDay.ts
useTradingDay(): { date, mode: "intraday"|"close", isLatest, latest, calendar, verified, calendarState,
  setDate(d|null), setMode(m|null), toggleMode(), step(+1|-1): boolean, goLatest() }
tradingDayActions            // 同上，非 React 场景（快捷键、命令）
TradingDayUrlSync            // 外壳挂一次
paramsForTradingDay(prev, picked, mode, dateChanged), tradingDayPath(path)
// lib/tradingCalendar.ts（纯函数）
stepTradingDay(day, dir, cal), snapToTradingDay, dayStatus, monthGrid, defaultMode, sessionPhaseNow, dayLabel, calendarFromEnvelope
// core/lib/hotkeys.ts
useHotkey(spec | spec[], handler, { description?, group?, allowInInput?, enabled?, preventDefault? })
registerHotkey(...) → off; useHotkeyList(); formatCombo("mod+k"); setKeyboardElf(...); isElfKey(e)
// core/lib/useRowNav.ts
const nav = useRowNav({ count, onOpen?(i, mods), onActiveChange?(i) });  <tbody {...nav.containerProps}> <tr {...nav.rowProps(i)}>
// 个股
<StockLink code name? meta?={{ boards, reason, themes, date }} showCode? />
openStock(symbol, meta?), useStockDrawer (current / open / follow / close), stockPageHref(symbol)
// AI
useAiDockState (open / width / setOpen / toggle / setWidth)；<AiDockTrigger label />
useRegisterEvidence(EvidenceRef[]), parseEvidenceLine(id, line), <EvidenceChip id />, evidenceRemark()
<ReportAnswer evidence />  // 打开证据 chip
AiSend 可返回 { content, actions?: AiAction[] }；useAiChat().updateAction(id, patch)
AiDock props: suggestionsFor, runAction, renderActionProgress
// 其它
useShell (palette / help)；pushRecent / useRecents；toggleTheme / setThemeGlobal；togglePrivacyMode
MOBILE_TABS（lib/nav.ts）；movedUrl(to, search, hash, tab?, set?)；<Moved to set={{...}} />
```

## 四、验证

- `npm ci && npx tsc --noEmit && npx vite build`：通过（仍是 echarts chunk >500KB 的旧警告）。
- `npm test -- --test-concurrency=1`（浏览器类测试临时软链 `orchestrator/node_modules`，跑完已删）：672 例，670 过，2 失败，与基线一致（`distillation` 研判那条、`kline_http_compat`）。基线是同一 worktree 改动前：648 例 646 过。
- 新增单测：`test/trading_day.test.ts`（步进、窗口外估计、snap、月历、默认时态、信封、日期查询、URL 参数）、`test/hotkeys.test.ts`（解析、⌘/Ctrl、符号键 shift、输入框、优先级、G 序列、精灵键、写法、行导航）、`test/command_palette.test.ts`（打分、最近加权、后端候选不再过滤、分组顺序与上限、页面拼音、命令表、最近访问）。
- 更新的源码断言（行为合理变化）：
  - `nav.test` / `candidates.test` / `workspace_visual.test`：一级栏目名改为 今日…我的；人物下两页；新增底部 Tab 与 movedUrl set 的断言；顶栏不再给浮动 AI 按钮让位（改断言 `<FinanceAiTrigger />` 与无 showModal）；首页断言改为「首页已删除」。
  - `lazy_routes.test`：懒加载 30→29（/watch/market 改跳转）、路径 36→38（/s、/s/:symbol），加两条别名断言。
  - `home_agent.test`：首页对话相关断言删除，改测动作卡替代 window.confirm、按页快捷问题。
  - `home_dashboard.test`：删掉两条首页组件 UI 测试（组件已删），保留计算测试。
  - `table_sort.test`：去掉 HomeDashboard 那部分；自选列表断言改成 StockLink + `data-row-nav`。
  - `ai_surface.test`：FinanceAiDock 不再自己渲染 ai-surface（首页对话删了）。`privacy_mode.test`：displayText 接线 3→2。
  - `theme_review.test`：成分股链接改为 `/s/002058?date=2026-10-09`。
  - `calendar_task_flow.test` / `review_training_shell.test`：Shortline 页头不再有日期框 / 回到默认 / 同日盘中（手选日期退出提醒的规矩改在 `trading_day.test` 里测）。
  - `workspace_recovery_browser.test`：AI 入口按 `aria-controls=ai-dock` 找、在桌面宽度下测；非模态不圈焦点；手机上隐私开关在导航抽屉里。

## 五、截图（`/home/claude/work/shots-skeleton/`，d = 1440×900，m = 390×844）

- 命令面板：`d-palette-empty.png`、`d-palette.png`（gzmt，沙箱搜索服务不通时的说明）、`d-elf.png`（直接敲 6005）、`m-palette*.png`、`m-elf.png`
- AI 侧栏：`d-ai.png`（证据 chip 悬停 + 动作卡）、`d-paper.png`（纸主题、未接入）、`m-ai.png`（底部半屏）
- 个股抽屉：`d-drawer.png`、`d-drawer-ai.png`（抽屉 + AI 侧栏同开）、`m-drawer*.png`
- 交易日历：`d-calendar.png`、`m-calendar.png`；速查：`d-help.png`、`m-help.png`；状态面板：`d-status.png`
- 移动端底栏：`m-tabbar.png`、`m-page.png`
- 说明：沙箱取不到行情和交易日历，图里的空态 / 错误态是真实的；**AI 截图里的对话和证据是脚本注入的演示数据**（`seed_ai`：localStorage 里一段对话 + 一张动作卡，运行时 `registerEvidence` 三条证据；AI 接入状态是假的 `cli-claude` 配置），只用来看形态。脚本：`/home/claude/work/tools/shoot_skeleton.py`（默认连 `127.0.0.1:5943`，vite 指向页面代理开着的 8771 API）。我起的 vite 已关；8771 的 API 不是我起的，没动。

## 六、遗留

- **个股页**：`/s/:symbol` 现在只是跳 `/workbench?symbol=`，地址栏显示的还是 workbench；真正的统一个股页（行情 | 资讯公告 | 研究 | 多空 | 事件）没做。`WorkspaceNavigation` 那条第三套导航还在。
- **时态 mode**：store 和地址都有了，页面还没读（见第二节）。盘中时段「最新交易日 = 今天」与盘面默认看上一交易日的口径要页面代理统一。
- **交易日历**：只有近 30 天是核对过的；要更长窗口需后端 `fetch_trade_calendar` 支持更大的 `--days` 并把 `trading_dates` 放进快照。月历上还没标「有复盘存档」「有明日验证」的点。
- **StockLink 覆盖**：只做了题材成分股、LiveTab 各池、自选；涨停梯队（BoardLadderPanel）、龙虎榜、首板、研究页、持仓页等还用旧写法。悬停 400ms 的 Hover Card 没做。抽屉里的龙虎榜摘要、我的持仓 / 日志、「问 AI 这只」没做。
- **J/K**：只接了两处表格；题材页 ThemeReview 还是它自己的 ↑↓ 逻辑。
- **AI**：消息仍是「字符串 + 本轮来源 marker」，没有换成 E 卷 B1 的 parts 结构；证据 chip 只能查到页面登记过的证据（目前只有 AI 复盘页的「查看依据」），对话回答本身不带证据明细，后端需要在 chat 回包里给 `evidence[]`。选区提问、@ 引用、/ 命令、步骤时间线没做。AiConsole（底部控制台）没改。
- **键盘精灵与 G 序列**：`g` 开头的拼音（如 gsyh）第二个字母恰好是 T/R/H/S/P/M/J 时会被当成跳转；`?` 速查里写了。
- **命令面板**：页面拼音首字母是手写表，新增页面要补；人物只有游资（选手名单没接）。
- **移动端**：AI 没有常驻入口（在导航抽屉底部和搜索命令里）；抽屉打开时盖住底部 Tab。
