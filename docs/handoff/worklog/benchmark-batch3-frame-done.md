# 盯盘前端框架（看板、模版、联动、回放、封盘、截图、语音注册表）

分支 `benchmark-fupanbao`，2026-12-04。这一份给后面往盯盘里加面板的人看：怎么登记一个面板、怎么接联动和回放、三处存储怎么切到服务端。

## 1. 现在有什么

盯盘（`/watch`）有三种形态，共用一份面板注册表、一份画法、一个数据源：

| 形态 | 入口 | 文件 |
|---|---|---|
| 信息流 | 页头「信息流」（默认） | `shortline/TodayDesk.tsx` |
| 看板（自由排版） | 页头「看板」，或地址 `?form=board` | `shortline/watch/WatchBoardView.tsx` + `BoardGrid.tsx` |
| 全屏看板 | 「沉浸式 Shift+F」，`/watch/immersive` | `immersive/TodayImmersive.tsx`（现在 5 个场景：总览、盘前、盘中、行情、题材） |

以下路径都在 `desktop/src/verticals/finance/` 下。

| 这一层 | 文件 | 说明 |
|---|---|---|
| 面板注册表 | `shortline/todayBoard.ts` 的 `TODAY_PANELS` | id、标题、说明、图标、默认 / 最小尺寸、每套一个、回放要哪几路数据、联动收发什么；信息流排哪一章、全屏看板在哪个场景哪一格 |
| 面板画法 | `shortline/watch/panelViews.tsx` 的 `PANEL_VIEWS` | id → 组件；回放不支持时统一换成「这块不支持回放」 |
| 数据源 | `shortline/watch/WatchData.tsx` | `useWatchSource`（页面级取数）、`useWatchData(panelId)`（面板取数）、`useWatchLink()`、`<ThemeTag>` |
| 网格 | `shortline/watch/grid.ts`（纯函数）、`BoardGrid.tsx` | 24 列，一格高 24px，间距 8px；指针事件 + 绝对定位，吸附、碰撞下推、往上收紧；没有新依赖 |
| 模版 | `shortline/watch/templates.ts`（纯函数）、`stores.ts` 的 `useBoardStore` | 多套、改名、设默认、默认版面 `DEFAULT_PLACES` |
| 联动 | `shortline/watch/link.ts`（纯函数） | 编号 1–9 或不联动，选中的个股和题材跟模版一起存 |
| 回放 | `shortline/watch/replay.ts`（纯函数）、`replaySource.ts`、`ReplayBar.tsx` | 时钟、帧选择、回放源适配 |
| 封盘 | `shortline/watch/lockdown.ts`（纯函数）、`LockViews.tsx` | 时段、临时封盘、强制解锁、记录 |
| 存储适配 | `shortline/watch/storage.ts` | 模版、封盘两份文档存哪 |
| 页头工具 | `shortline/watch/Toolbar.tsx`、`capture.ts`、`status.ts` | 形态切换、数据状态条、折叠导航、全屏、分享截图 |
| 语音事件类型 | `shortline/voiceAlerts.ts` 的 `VOICE_EVENT_TYPES` | 设置界面按它渲染 |

## 2. 加一个面板

两步：注册表登记一条，`PANEL_VIEWS` 接一个组件。三种形态、面板库、默认模版就都有了（默认模版里没排位置的新面板自动按默认尺寸接在最下面；要排进首屏就在 `templates.ts` 的 `DEFAULT_PLACES` 里加一行）。

最小示例：加一个「题材资金流向」。

```ts
// shortline/todayBoard.ts → TODAY_PANELS 里加一条
{ id: "flow", title: "题材资金流向", desc: "主力净流入、净流出最多的题材各前几名。", icon: "bar",
  // 全屏看板：第 4 个场景（题材与排名），12 列网格里的位置；信息流：盘中、收盘后排进「题材与排名」一章
  scene: 4, grid: g(1, 3, 12, 1), priority: 2, feed: { live: "themes", closed: "themes" },
  // 看板：默认 12×10 格，最小 8×6 格
  size: sz(12, 10), min: sz(8, 6),
  // 回放要哪几路数据（见第 4 节）；点题材名会选中题材
  needs: ["frame"], emits: ["theme"], live: true, flush: true },
```

```tsx
// shortline/watch/panelViews.tsx → PANEL_VIEWS 里加一行
flow: d => <FlowPanel data={d.mode === "replay" ? flowFromFrame(d.frame) : liveFlow} />,
```

```tsx
// shortline/FlowPanel.tsx（示意）
import { Panel } from "@/components/ui/Panel";
import { StockLink } from "@/components/StockLink";
import { ThemeTag, useWatchLink } from "./watch/WatchData";

export function FlowPanel({ data }: { data: FlowData | null }) {
  const link = useWatchLink();                       // 这一格的联动编号和同编号面板选中的东西
  if (!data) return <Panel title="题材资金流向" dense><p className="text-caption text-3">还没取到。</p></Panel>;
  const rows = link.selection.theme ? data.rows.filter(r => r.tag === link.selection.theme) : data.rows;   // 跟着选中的题材换内容（要 consumes: ["theme"]）
  return <Panel title="题材资金流向" dense>
    {rows.map(r => <p key={r.tag}><ThemeTag tag={r.tag} /> <StockLink code={r.lead.code} name={r.lead.name} /></p>)}
  </Panel>;
}
```

要点：

- 面板组件照信息流里的样子写（自己带 `<Panel title>`）。看板和全屏看板里外框会把标题画在格子头上，`Panel` 读 `usePanelVariant()` 自己去掉卡片底色和标题；内容不带内边距的（表格、图）在注册表里写 `flush: true`，本身就是一条的（状态行、指标带）写 `bare: true`。
- `size` / `min` 的单位是格：宽 1 格 ≈ 看板宽度的 1/24，高 1 格 = 24px（加 8px 间距）。定默认尺寸时在 1440 和 1920 两个宽度下各看一眼，内容不要一打开就要滚。
- `single: true` = 一套模版里只放一个（面板没有自己的筛选状态，放两个内容一样）。
- `icon` 用 `WatchPanelIcon` 里已有的名字；要新图标就在类型里加一个名字，再到 `panelViews.tsx` 的 `PANEL_ICONS` 对上 lucide 组件。
- 注册表自检 `todayBoardIssues()` 会查：说明没写、尺寸小于最小值、场景格子重叠、`needs` 和 `noReplay` 都没写。`desktop/test/watch_frame.test.ts` 和 `today_stats_modes.test.ts` 里有断言守着，另外「全屏看板 1 号以后的场景把全部面板放下」也有断言——新面板一定要给 `scene` 和不重叠的 `grid`。
- 持仓、成交、金额相关的面板：金额、股数的元素加 `data-private`（或 `data-sensitive`），分享截图时一律遮掉；不要把这些读数登记进 `useAiPage` 的上下文（AGENTS.md 6.2）。

## 3. 联动

- 每个面板头上有联动编号下拉（不联动 / 1–9）；注册表里 `emits`、`consumes` 都没写的面板不画。同编号的面板共用「选中的个股」和「选中的题材」，编号和选中的东西都存在模版里。
- 发出选中：用 `StockLink`（已有的个股链接）和 `<ThemeTag tag>` 就行，不用自己写点击。看板外框接住点击：单击 = 联动选中，双击或回车 = 打开个股抽屉，⌘ / Ctrl 点击照旧开完整页；所在格子不联动（编号 0）时单击照旧开抽屉。自己画的元素（比如图上的点）被点时调 `link.pickStock({ code, name })` / `link.pickTheme(tag)`。
- 选中态：外框按 `data-stock-link` / `data-theme-link` 统一画（蓝色描边 + 浅底），面板不用写样式。面板头上显示当前选中的东西，点一下清除。
- 跟着换内容：`const link = useWatchLink()`，读 `link.selection.stock`（`{ code, name }`）、`link.selection.theme`、`link.selection.last`（最近选的是哪一样），并在注册表写 `consumes`。信息流、全屏看板里 `link.group` 恒为 0、`selection` 为空，按没选中处理即可。
- 现有 18 个面板都只发出选中（点了别的面板高亮同一只票 / 同一个题材），还没有哪个面板跟着选中换内容——分时图、题材成分股这类面板加进来时用上面这一条。

## 4. 回放

- 入口：页头「回放」；交易日条选了以前的日子也进回放（原来的「盯盘回看」并进来了，退出按钮写「回到今天」）。
- 时钟：09:25–15:00 跳过午休共 245 分钟，1× = 现实 1 秒走 1 分钟，可 2×、4×；播放 / 暂停、回到开头、拖时间轴、退出。全在 `replay.ts` 的 `replayReducer`。
- 面板取数：`const d = useWatchData("面板 id")`。`d.mode === "replay"` 时 `d.poll` / `d.r` / `d.board` 是回放帧里的，不是实时的；`d.frame` 是后端分钟帧里这一分钟的读数（见下）。面板不用自己判断支不支持：注册表的 `needs` 里有回放源没带的那一路时，`WatchPanelView` 原地画「这块不支持回放」+ 原因；任何回放源都不支持的写 `noReplay: "原因"`。
- 四路数据（`WatchChannel`）：`poll` 盯盘轮询、`intraday` 时点快照、`board` 盘中面板轮询、`frame` 后端分钟帧。
- **现在的回放源是当天存下的 6 张时点快照**（`replaySource.ts` 的 `REPLAY_SOURCE_KIND = "snapshots"`），只有 `intraday` 一路：指标带、情绪路径、验证读数、竞价强弱、各时点读数能回放；行情池、异动、连板天梯、涨跌分布、题材涨停、排名、风向标、状态行原地写不支持。
- 接后端分钟帧：后端的 `orchestrator/src/finance/shortline/watch_replay.ts`（视图 `shortline_watch_replay`）写这份文档时后端这一批还没提交（视图刚登记进 `register.ts`），前端没有连着它跑过，所以默认没有打开。要用时把 `REPLAY_SOURCE_KIND` 改成 `"minutes"`：
  - `GET ?date=` 返回的 `times` 画成时间轴刻度；`GET ?date=&time=HH:MM` 一次取一分钟的帧（`parseFrameTimes`、`parseMinuteFrame`、`minuteSource`，都在 `replay.ts`，有单测）。那天没有帧时退回时点快照。
  - 帧是面板读数的精简版（`indices`、`breadth`、`themes`、`theme_limits`、`ranks`、`flow`、`gate`、`vane`、`dragon`），形状和实时轮询不一样，所以单算一路 `frame`：新面板在注册表写 `needs: ["frame"]`，回放时从 `d.frame` 读自己的那一块（类型 `MinuteFrame`，键照后端 `ReplayFrame`）。
  - 现有的涨跌分布、题材涨停、排名这几个面板读的是 `board` 那一路的完整形状，帧里的精简读数对不上（题材涨停没有个股、排名没有现价），**没有做转换**；要让它们回放，需要在面板里加一条「回放时从 `d.frame` 画精简版」的分支，再把 `needs` 改成 `["frame"]`。
  - 这条通路只有纯函数单测，没有连真实后端跑过。

## 5. 模版

- 页头下面一条：模版下拉、「编辑模版」、「新建模版」（照当前这套抄一份并进入编辑）。编辑态工具条：改名、添加面板（面板库：说明、已添加几个）、重置（回到默认排法）、清空、设为默认、删除模版（二次确认，最后一套不能删）、取消、完成。改动点「完成」才保存。
- 拖面板头移动、拖右下角改大小；键盘：选中格子后方向键移动、Shift+方向键改大小、Delete 删除；Esc 取消拖动。窄于 720px 时不按网格排，叠成一列。
- 最多 12 套，名字最多 16 个字。文档带 `version`（现在是 1），读回来时不认识的面板丢掉、重叠的重新放、尺寸收进最小值；以后加字段在 `parseTemplateDoc` 里写迁移。

## 6. 封盘

- 页头「封盘」：按时段封盘（默认关；打开后交易日 09:00–15:00，午休照封可关）、遮哪些形态（看板、信息流、全屏看板，默认都遮）、临时封盘（30 分钟、1 小时、到 15:00；不看配置和休市）、封盘记录。
- 封着的时候页面只剩一条说明和「强制解锁」：原样输入「我确认解锁」+ 至少 4 个字的原因，解锁后当天不再封，记进封盘记录。封盘生效期间不能改配置。封盘时语音不播、页面不登记 AI 上下文。
- **只遮盯盘的这三种形态**，个股页、题材页、交易日志等其它页面没有接（界面上写明了）。要接别的页面：`lockdown.ts` 的 `LOCK_PAGES` 加一项，在那个页面用 `useLockNow` + `pageLocked` + `<LockScreen>`。
- 判定按北京时间；是不是交易日取盯盘轮询返回的 `trading_day`，没取到时看交易日历里今天是不是最近一个交易日。

## 7. 三处适配层，怎么切到服务端

| 存什么 | 现在 | 切换 |
|---|---|---|
| 看板模版（含联动编号和选中） | 本机浏览器 `localStorage["Askill-watch-templates"]` | `storage.ts` 的 `WATCH_STORE_KIND.templates` 改成 `"server"` |
| 封盘配置、临时封盘、记录 | 本机浏览器 `localStorage["Askill-watch-lockdown"]` | `WATCH_STORE_KIND.lockdown` 改成 `"server"` |
| 回放帧 | 时点快照 | `replaySource.ts` 的 `REPLAY_SOURCE_KIND` 改成 `"minutes"`（见第 4 节） |

**切之前要先对接口。** `storage.ts` 的 `serverDocStore` 是前端先按「整份文档读写」定的（`GET` 返回 `{ doc }`，`PUT` 请求体 `{ doc }`，路径在 `SERVER_PATHS`）。后端同一批后来落的是另一种形状（`orchestrator/src/finance/shortline/watch_store.ts`，写这份文档时还没提交）：

- 模版：视图 `shortline_watch_layouts`，按动作改（`save` / `delete` / `set_default` / `reset`，带 `version` 防并发覆盖），有一套不能改的内置默认模版，面板的联动编号用 `null` 表示不联动，没有「同编号选中了什么」这一项。
- 封盘：视图 `shortline_watch_lock`，时段是多段 `windows`，临时封盘按分钟数（`{action:"lock", minutes}`），强制解锁（`{action:"unlock", confirm, reason}`）只解到当前这一段结束，判定在服务端做。

两边对不上的地方（要有人拍板再接）：前端封盘是「一个起止时间 + 午休开关、解锁后当天不再封、判定在前端」；前端模版把联动选中存在模版里、默认模版可以改。接的时候在 `storage.ts` 里给这两样各写一个 `DocStore`（`load` 把后端返回转成前端文档，`save` 拆成后端的动作），调用方 `stores.ts` 不用动。**这一步没有做**，现在两样都只存本机；封盘记录在本机可以被清浏览器数据绕过，要当真的纪律工具用，应该接服务端。

## 8. 语音事件类型注册表

`voiceAlerts.ts` 的 `VOICE_EVENT_TYPES`：每一类有 key、名称、分组、说明、默认开关、默认冷却、冷却按什么算同一个对象、文案拼法。「语音播报」设置按它渲染（分组：个股异动、风向标、大盘、题材、持仓）。加一类 = 加一条。

- 已登记：急拉、急跌、封板、开板（来自盯盘轮询的 `alerts`），风向标涨跌停、大盘监控、题材等级升降、新题材、持仓状态变化（来自盯盘轮询返回里的 `events`）。
- `events` 的形状照后端 `watch_events.ts`：`{ id, ts, kind, title, msg, code?, theme?, personal? }`，`kind` 对到注册表的 key（`market` → `market_monitor`、`grade` → `theme_level`、`new_theme` → `theme_new`、`position` → `holding_state`）；文案用后端拼好的 `msg`，冷却按 `id` 去掉末尾时分后的键算。没给 `events`、给了不认识的类型都只是不播。
- 带买卖措辞的文案不念；持仓那一类再拦一层金额、股数，只在本机播。
- 写这份文档时后端还没有把 `events` 接进盯盘轮询的返回，这五类只有单测，没有真的响过。

## 9. 分享截图

页头相机按钮：把看板（或信息流）那一块克隆出来，逐个元素把算出来的样式写进行内，canvas（ECharts）转成图片，放进 SVG `foreignObject` 再画到 canvas 导出 PNG；底部打一行「短线王 · 盯盘 · 看板 · 模版名 · 日期时间」。

- 不管隐私模式开没开，`[data-private]`、`[data-sensitive]`、持仓表的盈亏列一律换成 ••••（`capture.ts` 的 `SENSITIVE_SELECTORS`；新面板里的金额、股数元素加 `data-private` 即可）。
- 带 `data-capture-skip` 的元素不进截图（编辑工具、浮层）。
- 滚动的面板只截可见的那一段；很长的看板自动降低倍率（canvas 面积上限 2400 万像素）。

## 10. 测试

- `desktop/test/watch_frame.test.ts`：网格、注册表、默认模版、模版读写与迁移、联动、回放时钟与帧、分钟帧适配、封盘、截图遮蔽、存储适配、状态条、语音注册表与后端事件（24 例）。
- `desktop/test/watch_frame_ui.test.ts`：模版条、面板库、面板外框与联动、题材名、看板、回放条、回放不支持、封盘遮罩与浮层、页头工具、盯盘页三种形态（10 例）。
- 改过的旧测试：`voice_alerts.test.ts`、`watch_board.test.ts`、`today_stats_modes.test.ts`（场景从 4 个变 5 个、回看历史日的文案改成「这块不支持回放」、语音规则按注册表）。

## 11. 没做的、要留意的

- 现有面板里没有「跟着联动选中换内容」的（见第 3 节）。
- 回放只有时点快照一路；后端分钟帧的通路没连真实后端跑过；老面板没有从分钟帧画的分支（见第 4 节）。
- 模版、封盘没有接后端的 `shortline_watch_layouts` / `shortline_watch_lock`，两边形状不一样（见第 7 节）。
- 封盘只遮盯盘（见第 6 节）。
- 触屏上的拖动、缩放没有在真机上试过（用的是指针事件，理论上通用）。
- 默认模版里连板天梯那一格在样本少的日子下半截是空的（格子高度按涨跌幅 ±10% 的坐标留的）。
- 截图在 Chrome 里验证过；Safari 对 `foreignObject` 里的网页字体和 canvas 有已知限制，没试。
