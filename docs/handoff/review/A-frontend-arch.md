# 短线王（Askill）前端工程架构与代码质量审查（A 卷）

> 审查范围：`desktop/src` 全部（315 个文件，53,868 行，含 `index.css` 等 7 个 CSS 文件）、`vite.config.ts`、`tailwind.config.ts`、`remote-access.ts`、`vite-token.ts`、`desktop/test`（145 个文件，13,246 行）。
> 方法：逐文件阅读核心链路 + grep/wc 量化 + **真实构建**（`npm ci && vite build --sourcemap`，用 sourcemap 拆每个 chunk 的组成）+ **真实跑测试**（`node --test`，644 例）+ `tsc --noEmit`。仓库只读，构建产物与 node_modules 已清理，git 工作区干净。
> 严重程度：**P0** = 正在伤害用户或阻碍迭代，必须先做；**P1** = 明显的体验/维护成本，应排进下一轮；**P2** = 改进项。

---

## 0. 一页结论

| 维度 | 现状评分 | 一句话判断 |
|---|---|---|
| 类型安全 | **A-** | `strict` + `noUncheckedIndexedAccess` 全开，全仓仅 3 处 `any`，`tsc` 零错误。这是全仓最好的部分。 |
| 路由级代码分割 | **B** | 31 个路由全部 `lazy`，echarts 按需注册且单独成块；但 Shortline 一页 201 KB、页面之间互相 import。 |
| 数据获取/服务端状态 | **D** | 没有服务端状态层。228 个 `useEffect`、890 个 `useState`、36 个手写 `let active/alive` 竞态旗标、16 处 `refreshNonce` 比较、自研 LRU 缓存 + 动态 TTL + 会话持久化——本质上手写了一个残缺的 TanStack Query，散落在每个组件里。 |
| 设计系统 | **D** | Tailwind 只定义了颜色 token，**字号/间距零 token**：695 处 `text-[Npx]`、806 处任意值类、546 个裸 `<button>` 而**没有 Button 组件**；涨跌色语义与错误色撞车。 |
| 组件粒度 | **D** | DailyReview 1113 行 / 30 个 useState，且同一套版面被渲染了三遍；223 行代码单行 >300 字符（无格式化工具）。 |
| 测试 | **C** | 644 例很多，但 56 个测试文件是"读源码字符串做正则"，还手写了一个假 React 运行时；没有 DOM 环境、没有组件交互测试、没有视觉回归。当前 **2 例失败**。 |
| 可访问性 | **B-** | 541 处 aria、全局 `:focus-visible`、`pointer: coarse` 44px 触控高度都做了；但 Tab 用 `aria-pressed` 冒充、图表无文本替代、19 处原生 `confirm/alert`。 |

**用户能感知到的根因只有三个**：
1. **没有服务端状态层** → 每个卡片各自取数、各自 loading、各自报错，页面像"一格格亮起来"；刷新靠全局计数器 prop-drilling；同一接口被多处重复轮询。
2. **没有设计 token 和基础组件** → 截图里的"信息密、字号碎、按钮样式各不相同、色彩语义混乱"就是 695 处手写像素字号和 546 个手写按钮的直接结果。
3. **页面巨石化 + 无格式化/无 lint** → 每次改需求都要在 1000 行组件里加 `useState` + `useRef` + 旗标，回归风险高，开发速度被拖慢，这也是"改了几轮还不满意"的工程原因。

---

## 1. 量化基线（全部来自本次 grep / 构建）

| 指标 | 数值 | 命令要点 |
|---|---|---|
| src 文件 / 行数 | 315 / 53,868 | `find src -type f \| wc -l` |
| `verticals/finance/lib/` 文件数 | **97**（components 89、shortline 40、pages 31、ui 仅 22） | 每目录 `ls \| wc -l` |
| `core/` 文件数 | 12（唯一垂类，core/vertical 划分是名义上的） | |
| 超 500 行文件 | DailyReview 1113、backend.ts 1134、api.ts 789、Settings 696、Portfolio 693、marketReview.ts 666、Research 639、MyReports 584、Intel 584 | `wc -l` |
| `useState` / `useEffect` | **890 / 228** | `grep -o` |
| 手写竞态旗标 `let active/alive/off/cancelled = …` | **36** | |
| `refreshNonce` 出现次数 / `.current !== refreshNonce` 比较 | 139 / 16（12 个文件） | |
| `new AbortController` | 43（但多数 GET 读取未接 signal，见 §3） | |
| `setInterval` 轮询 | 12 处（另有 3 套递归 setTimeout 轮询器） | |
| `React.memo` | **0** | |
| zustand 实际使用 | **0**（依赖装了没用）；sonner 同样 **0** 使用 | `grep -rn zustand src` 为空 |
| `text-[Npx]` 任意字号 | **695**（`text-[11px]` 384、`[12px]` 159、`[10px]` 101、`[13px]` 41、`[12.5px]` 2、`[9px]` 5） | |
| 任意值类 `xxx-[...]` 总数 | **806** | |
| ts/tsx 中硬编码 hex | 67 处 / 50 种（CSS 里另 21 处）；`rgba(` 28 处 | |
| 裸 `<button>` / Button 组件 | **546 / 0**；`<button className="…">` 字面量样式 **76 种**不同写法 | |
| `<table>` / 虚拟化 | 62 / 0 | |
| 本地实现的 `pct/fmt/signed` 格式化函数 | **26** 份 | `^(const\|function) (pct\|fmt\|signed…)` |
| 本地实现的涨跌着色三元式 | **23** 处 | `? "text-danger" : … "text-success"` |
| 单行 >200 / >300 字符 | **807 / 223** 行 | `awk 'length>300'` |
| `any` / `as unknown as` / `@ts-ignore` | 3 / 3 / 0 | |
| ESLint / Prettier / Biome 配置 | **无**（仓库根和 desktop 均无） | |
| 测试 | 145 文件 / 644 例 / **2 失败** / 单线程跑 238 秒 | `node --test` |
| 读源码字符串做断言的测试文件 | **56** | `readFileSync(...src...)` |

### 构建产物（vite 6.4.3，真实构建）

| Chunk | min | gzip | 组成（sourcemap 拆解） |
|---|---|---|---|
| `EChart-*.js` | **640.8 KB** | **216.3 KB** | echarts 1983 KB 源 + zrender 476 KB 源（已按需注册，dataZoom 115、tooltip 87、visualMap 75、axisPointer 71 KB 源最大） |
| `index-*.js`（入口） | 431.8 KB | 142.8 KB | react-dom 532、react-router 395、**backend.ts 51 KB 源**、Layout 23、tailwind-merge 72、lucide 41 |
| `Shortline-*.js` | 201.3 KB | 63.9 KB | shortline/ 全部 40 个文件一次性打进来 |
| `noRemoteImages-*.js` | 157.3 KB | 47.7 KB | react-markdown + micromark + remark-gfm |
| `DailyReview-*.js` | 138.9 KB | 43.7 KB | |
| `MyStocks` / `Distillation` / `PlayerAnalysis` / `Research` | 121 / 105 / 101 / 95 KB | | |
| CSS | 88.6 KB | 16.2 KB | |
| 总计 | 112 个 JS chunk，3.0 MB | | |

结论：**体积不是主要矛盾**（入口 143 KB gzip 对本地应用可接受，echarts 已延迟加载），真正的问题在运行时的数据流与渲染组织。体积优化放到 P2。

---

## 2. 目录与模块边界

### A-1【P1】`lib/` 97 个文件是"什么都往里扔"的抽屉，按技术类型而不是按业务功能组织

**证据**
- `src/verticals/finance/lib/` 同时装着：HTTP 客户端（`backend.ts` 1134 行、`api.ts` 789 行）、领域模型（`holdings.ts`、`journal.ts`）、视图模型（`xrayView.ts`、`backtestView.ts`、`klineView.ts`、`perfView.ts`、`replayView.ts`、`auditView.ts`、`eventStudyView.ts`、`runCompareView.ts`）、基础设施（`pollLoop.ts`、`storage.ts`、`serialQueue.ts`、`download.ts`）、AI 提示词（`sectorPrompts.ts` 313 行）、品牌常量（`brand.ts`）、甚至图片（`askill-logo.png`）。
- 同一业务"复盘"被拆散在 `pages/DailyReview.tsx` + `lib/dailyReviewData.ts` + `lib/dailyMarketOverview.ts` + `lib/marketReview.ts`（666 行）+ `lib/historicalBreadth.ts` + `lib/historicalFunds.ts` + `components/Review*.tsx`（8 个）+ `shortline/reviewCache.ts` 四个目录里。
- 反向依赖：`shortline/summary.ts:6  import { ladderSummary } from "./BoardLadderPanel";`（纯逻辑模块依赖 UI 组件文件）；12 个文件从业务组件 `shortline/FactsPanels.tsx` 里 import 通用的 `Section` 组件；`ViewTabProps` 类型从 `shortline/WeeklyTab.tsx` 导出给 8 个文件用。

**用户影响**：间接——改一个"复盘"需求要碰 4 个目录 10+ 文件，迭代慢、容易漏改（典型例子见 A-3 的"同一版面渲染三遍"）。

**方案：按功能切片（feature-sliced 的简化版）**
```
src/
  app/            router.tsx, providers.tsx(QueryClient/Theme/Toaster), layout/
  shared/
    ui/           Button, Card, Tabs, Dialog, DataTable, Stat, Change, EmptyState, ErrorState, Skeleton, EChart
    lib/          format.ts(唯一的 pct/signed/yi/wan), tone.ts, storage.ts, cn.ts
    api/          http.ts(原 backend.call), queryKeys.ts, schemas/
  entities/       quote/, stock/, theme/, market-day/   ← 跨功能复用的数据与小组件
  features/
    market-review/  api.ts(queryOptions) hooks/ components/ model/(原 marketReview.ts)
    shortline/      …
    watch/ journal/ players/ research/ settings/
  pages/          只做组合，每个 < 200 行
```
规则用 `eslint-plugin-boundaries`（或 `dependency-cruiser`）机器强制：`shared` 不能 import `features`，`features` 之间不能互相 import，`pages` 不能被任何人 import。项目已有"前端边界棘轮"的意识（`core/lib/cn.ts:4` 的注释），把它从注释变成 lint 规则。

### A-2【P1】页面互相 import、core/vertical 划分名不副实

**证据**
- `pages/Shortline.tsx:12  import { MarketInterpretation } from "./DailyReview";`
- `shortline/ReviewBoard.tsx:3  import { MarketOverview } from "../pages/DailyReview";`
- `pages/Settings.tsx:3  import { Inbox } from "./Inbox";`（Inbox 自带 15 秒轮询，进设置页也在轮询 `/notify`）
- `pages/MyStocks.tsx:6-7` import 了 `Watchlist`、`Portfolio` 两个"页面"。
- `core/` 仅 12 个文件，唯一的垂类 `verticals/finance` 有 303 个；`vite.config.ts` 把 `@` 别名指向垂类（注释："上游代码一行都不用改"），core 只能靠 `../../../../core/ai/AiConsole` 这种 4 级相对路径引用（46 处）。

**影响**：DailyReview 被 Shortline 静态引用，导致打开"短线"页也必须下载 139 KB 的 DailyReview chunk；页面级组件无法独立重构。

**方案**：把 `MarketOverview/MarketInterpretation` 下沉到 `features/market-review/components`，页面只做组合；`Watchlist/Portfolio/Inbox` 改为 feature 组件。别名改为 `@app/ @shared/ @features/ @entities/`，取消"兼容上游"的 `@` 指向——上游搬运已经结束（`api.ts` 里的 `loadAccessKey/saveAccessKey/authHeaders` 空实现 `lib/api.ts:39-41` 在全仓零引用，就是遗留证据）。

### A-3【P0】DailyReview.tsx：1113 行、30 个 useState、同一版面写了三遍

**证据**
- `pages/DailyReview.tsx` 19 个组件/函数挤在一个文件；`DailyMarketContent`（418 行起）一个函数里有 30 个 `useState`、多个 `useRef` 互斥锁（`fetchingRef`、`forceTiers`、`tiersSeq`、`seenRefresh`）。
- 同一套 6 段式版面（market / emotion / relay / themes / risk / background）**写了三遍**：历史版 `:330-355`、报告版 `:918-945`、概览版 `:984-1105`，例如：
  ```tsx
  // :339  历史
  <ReviewMarketCharts day={day} revision={refreshNonce} />
  // :924  报告
  {day && <ReviewMarketCharts day={day} revision={refreshNonce} />}
  // :984  概览
  {overview && dayMatches && bizDay && <ReviewMarketCharts key={bizDay} day={bizDay} revision={refreshNonce} />}
  ```
  三处条件、key 策略都不一样——这就是"历史日看到的盘面和今天看到的盘面不一致"类问题的温床。
- `:474  useEffect(() => { void loadPage(); }, []);` —— 空依赖 + 闭包捕获 `mode/selectedDay`，日期变化靠父组件 `key={day}` 强制整树重挂（`:376-378`），代价是用户展开/折叠状态（`shortOpen/longOpen/fundsOpen`）在切日期时全部丢失。
- `loadPage`（`:451-472`）里 `readDailyIndices(...).then(setGlobalIdx)` 没有卸载/过期保护，组件卸载后仍会 setState。

**影响**：用户切换复盘日 → 整页闪白、折叠状态复位、10+ 个卡片各自重新 loading；开发侧任何改动都要在三处同步。

**方案**
1. 抽出声明式的区块注册表，**一份版面、三种数据源**：
   ```ts
   // features/market-review/sections.ts
   export const SECTIONS = [
     { id: "market",  title: "市场全景", blocks: [ClosingStats, IntradayIndexChart, IndexQuotes, BreadthCard] },
     { id: "emotion", title: "短线情绪", blocks: [SentimentRhythm] },
     { id: "relay",   title: "涨停与接力", blocks: [BoardMetrics, TradeDetails, BrokenPool] },
     ...
   ] satisfies SectionDef[];
   // 每个 block 只接收 { day, mode }，自己用 useQuery 取数；历史/实时差异在 queryOptions 里，不在 JSX 里
   ```
2. 状态拆分：UI 状态（折叠、tab）放 URL（`?sec=relay`）或 `useLocalPreference`；服务端数据全部交给 Query（见 §3）；剩余的"AI 复盘"流程状态用一个 `useReducer` 或 XState 小状态机（`idle → loadingTiers → ready → generating → done/error`），取代 `reviewLoading/reviewErr/needConfig/tiersFor/tiersLoading` 五个互相牵制的布尔。
3. 目标：`DailyReview.tsx` < 150 行，每个 block < 200 行。

### A-4【P1】其余巨石页面

| 文件 | 行数 | useState | 主要问题 |
|---|---|---|---|
| `pages/Settings.tsx` | 696 | 19 | 把 Inbox、AI 接入、更新、备份、WorkBuddy 全塞一页；应拆成 `/settings/:section` 嵌套路由，每节独立 lazy |
| `pages/Portfolio.tsx` | 693 | 15 | `:146 setInterval(() => load(), REFRESH_MS)` 自己定时刷新，和 `useLiveQuotes` 的轮询是两套机制 |
| `pages/Research.tsx` | 639 | 24 | `:217 timer.current = window.setInterval(...)` 手写任务轮询 |
| `pages/MyReports.tsx` | 584 | 21 | 单行最长 442 字符 |
| `pages/Intel.tsx` | 584 | 8 | 单行最长 452 字符 |
| `lib/backend.ts` | 1134 | — | 206 个端点方法塞在一个对象字面量里，入口 chunk 因此多 51 KB 源码 |

---

## 3. 数据获取与状态（本次审查最严重的部分）

### B-1【P0】没有服务端状态层：每个组件手写"取数 + 竞态 + 缓存 + 刷新"

**证据（同一模式被复制了几十次）**
```tsx
// shortline/ThemeReview.tsx:313-322
const rotationRefresh = useRef(refreshNonce);
useEffect(() => {
  if (!longWindow) return;
  let active = true;
  const refresh = rotationRefresh.current !== refreshNonce;
  rotationRefresh.current = refreshNonce;
  void readExtendedRotation(day,refresh).then(panel => { if (active) setExtended({day,revision:refreshNonce,panel}); })
```
```tsx
// pages/DailyReview.tsx:397-414（useMarketDetail）—— 同样的 previous ref + active 旗标 + peek 缓存
const previous = useRef(refreshNonce);
useEffect(() => { … let active = true; const refresh = previous.current !== refreshNonce; …
```
- 量化：36 处 `let active/alive/off/cancelled`，16 处 `.current !== refreshNonce/revision`，`refreshNonce` 在组件树里被 prop-drilling **139 次**；69 处重复写 `e instanceof Error ? e.message : String(e)`。
- 自研缓存：`shortline/reviewCache.ts`（123 行，LRU + sessionStorage 持久化 + archive）被 `lib/dailyReviewData.ts:46-67` 实例化 5 次，并且用回调返回**动态 TTL**（`:100-114`：盘中 30/60 秒、收盘 5/30 分钟、归档 7 天）。另有 `components/EventStudyCard.tsx:15`、`components/SymbolSearch.tsx:12` 两个模块级 `Map` 缓存。这正是 TanStack Query 的 `staleTime`（可为函数）+ `gcTime` + `persistQueryClient` 的功能，只是没有去重、没有 devtools、没有统一失效。
- `useLiveQuotes`（`hooks/useLiveQuotes.ts:94`）的 `useEffect(..., [codes, fetchOnce])` 依赖数组身份，调用方必须自己 memo，否则每次渲染都重新取：`components/HomeDashboard.tsx:338` 的注释 `// 🔴 按内容记：每次渲染都是新数组的话，实时行情那边会当成名单变了、立刻重取`——**这种"需要靠注释提醒的契约"就是缺少 query key 的表现**。

**用户影响**
- 盘面页一打开并发 10+ 个独立请求（ReviewMarketCharts、SentimentRhythm、BoardMetrics、BrokenPool、Dragon、AbnormalAlerts、TradingSignals、tiers、indices、page…），各自 loading、各自出错，页面"一格格亮"，没有整体骨架。
- 点"刷新"＝ `refreshNonce+1` → 所有组件比较 ref → 全部强刷，无法"只刷过期的"。
- 同一份数据在不同页面不共享（例如题材页和复盘页都要 `readDailyTiers`，靠自研缓存勉强命中，但 in-flight 请求不去重）。

**方案：引入 TanStack Query v5（推荐）**
理由：① 项目里已经手写了它 70% 的能力（动态 staleTime、持久化、竞态丢弃），迁移是"删代码"；② v5 原生支持 `signal` 取消、`staleTime` 函数、`placeholderData: keepPreviousData`（切日期不闪白）、`refetchInterval` 函数（可按交易时段/可见性/失败次数返回间隔，直接替代 3 套轮询器）、`useSuspenseQueries`；③ Devtools 能让产品经理也看到"哪个卡片在等哪个接口"。SWR 也可，但缺少 mutation/乐观更新/持久化的一体化方案，不推荐。

```ts
// shared/api/queryKeys.ts
export const qk = {
  market: (day: string, mode: ReviewMode, q: ReviewQuery) => ["market", day, mode, q] as const,
  tiers:  (day: string) => ["tiers", day] as const,
  quotes: (codes: readonly string[]) => ["quotes", [...codes].sort().join(",")] as const, // 内容即 key，不再依赖数组身份
  notify: ["notify"] as const,
};

// features/market-review/api.ts
export const marketQuery = (day: string, mode: ReviewMode, q: ReviewQuery) => queryOptions({
  queryKey: qk.market(day, mode, q),
  queryFn: ({ signal }) => http<PageResult>(`/page/${q}?${params(day, mode)}`, { signal }),
  staleTime: ({ state }) => marketStaleTime(state.data, day, q),   // 直接复用 dailyReviewData.ts:100-114 的规则
  placeholderData: keepPreviousData,
});

// 刷新按钮：不再 prop-drill refreshNonce
const qc = useQueryClient();
const refresh = () => qc.invalidateQueries({ queryKey: ["market", day] });
```
```ts
// 行情轮询（替代 useLiveQuotes + useWatchPoll + startPollLoop + pollWhileVisible 四套实现）
useQuery({
  ...quotesQuery(codes),
  refetchInterval: (q) => !isTradingHours(codes) ? false
      : q.state.fetchFailureCount ? Math.min(3000 * 2 ** q.state.fetchFailureCount, 30_000) : 3000,
  refetchIntervalInBackground: false,          // 页面隐藏自动暂停
  select: (all) => pick(all, codes),           // 只让关心的行重渲染
});
```
持久化：`@tanstack/query-sync-storage-persister` + `dehydrateOptions.shouldDehydrateQuery` 只持久化"已收盘确认"的 key，替代 `reviewCache.ts` 的 archive 逻辑。

迁移预估：§3 涉及的约 40 个取数 hook/effect，可按功能逐个迁移，与旧代码共存。

### B-2【P1】三套半轮询器重复实现，同一接口被多处独立轮询

**证据**
- `lib/pollLoop.ts`（`startPollLoop` + `pollWhileVisible`）被 4 处使用；
- `shortline/useWatchPoll.ts:33-95` **完整重写了一遍** pollLoop 的锁、定时器、可见性逻辑（自身注释："做法照 hooks/useLiveQuotes.ts"）；
- 12 处裸 `setInterval`：`components/MarketCoverage.tsx:8` 每 5 秒 `setInterval(load, 5000)` 且请求无取消——后端慢于 5 秒就会叠加请求；`pages/Portfolio.tsx:146`、`pages/Inbox.tsx:139`、`pages/Research.tsx:217`、`shortline/IntradayTab.tsx:284`、`lib/backend.ts:532`。
- `/notify` 被两处独立轮询：`hooks/useNotifyUnread.ts:24`（Layout 侧栏，120 秒）和 `pages/Inbox.tsx:139`（15 秒 + focus + visibilitychange），两者靠自定义 DOM 事件 `NOTIFY_CHANGED` 同步（全仓 3 个这种 `*_CHANGED` 事件总线）。

**影响**：盯盘时网络面板里请求密度不可控；后台标签页返回时多处同时触发 `visibilitychange` 刷新，形成请求尖峰；`MarketCoverage` 在慢网下请求堆叠。

**方案**：全部改为 `useQuery({ refetchInterval })`，共享同一 query key 的组件自动共享一次请求；跨组件同步用 `invalidateQueries`，删掉 `NOTIFY_CHANGED/UPDATE_CHANGED/AI_RUNTIME_CHANGED` 事件总线。若盯盘需要秒级推送，下一步应由编排器提供 SSE（`/view/shortline_watch/stream`），前端用 `queryClient.setQueryData` 写入，彻底去掉 3 秒轮询。

### B-3【P1】HTTP 层无运行时校验、两层适配器并存、GET 普遍未接取消

**证据**
- `lib/backend.ts:214  async function call<T>(path: string, init?: RequestInit): Promise<T>` … `:251 return body as T;` —— 206 个端点全部"信任后端形状"，类型安全止步于网络边界。项目里大量防御代码（`dailyReviewData.ts:46 valid: page => !!page?.context?.review_date && Array.isArray(page.blocks) && …`）就是在弥补这个缺口。
- `lib/api.ts`（789 行，"上游 UI 的数据接口，实现全部改接我们的底座"）+ `lib/backend.ts`（1134 行）两层，页面一会儿用 `api.quote`、一会儿用 `backend.shortlineView`。
- `hooks/useLiveQuotes.ts:76  const data = await api.quote(requested, true);` 没有 signal——名单切换时旧请求不取消，只靠 generation 计数丢弃结果。
- `backend.ts:625 sourceHealth: () => call<{endpoint:string;requests:number;…}[]>("/source-health")` 这种 200 字符的内联类型散落各处。

**方案**
- 编排器已是 TS（`orchestrator/`），把响应类型和 zod（或 valibot，体积更小）schema 放进共享包 `packages/contracts`，前后端同源；前端 `http(path, schema, {signal})` 在边界 `safeParse`，失败给统一的 `ApiError("bad_shape")`。
- `api.ts` 与 `backend.ts` 合并按功能拆进 `features/*/api.ts`，每个文件只导出 `queryOptions`/`mutationOptions`。
- 所有 queryFn 透传 TanStack 提供的 `signal`，取消问题自然消失。

### B-4【P1】加载 / 空 / 错误状态没有统一组件，文案与样式各自为政

**证据**
- `role="status"` 241 处、`role="alert"` 116 处，全部手写 `<p className="text-xs text-muted-foreground">`；"正在…"加载文案 47 处 43 种写法；骨架屏 `animate-pulse` 全仓 **2 处**，`animate-spin` 64 处。
- 唯一一个状态组件是 `DailyReview.tsx:86 function Pending`，只给本文件用。
- `sonner` 在依赖里但 0 使用，`<Toaster>` 0 处；成功/失败反馈靠 19 处原生 `confirm()/alert()` 和就地 `<p role="alert">`。
- 截图证据（`/tmp/themes.png`）：右侧"当日涨停"表中 7 行的收盘、涨跌幅、10 日列显示为 `…`（`shortline/ThemeReview.tsx:223-225  {pendingPrice ? "…" : price?.close?.toFixed(2) ?? "—"}`）——加载中与缺数用相邻的两个字符区分，用户无法判断是"还在取"还是"取不到"。

**方案**：`shared/ui` 提供 `<QueryBoundary query={q} skeleton={<StatSkeleton/>} empty="…" />`（内部统一 loading/empty/error/retry 与 `aria-live`），表格单元格级用 `<Cell state="loading|missing|value">`，loading 用 shimmer 骨架而非字符；全局反馈统一 sonner（已安装），`confirm()` 换成 Radix AlertDialog。

### B-5【P2】客户端状态：zustand 装了没用，localStorage 直读 29 处

**证据**：`package.json:29 "zustand": "^5.0.0"` 全仓 0 import；`localStorage.getItem/setItem` 直接调用 29 处、封装的 `storageGet/storageSet/useLocalPreference` 65 处，两套并存；28 个以上的存储键名字符串散落（`"vr-sort-watchlist"`、`"Askill-table-density"`、`"askill-theme"`、`"vr-nav3-…"`，大小写前缀都不统一）。主题 `useTheme` 是 Layout 内局部 state（`hooks/useTheme.ts:26`），其他组件只能通过 MutationObserver 间接感知（见 D-3 的 bug）。

**方案**：客户端偏好统一一个 zustand store + `persist` 中间件（版本号 + migrate 处理旧键），键名集中在 `shared/lib/prefs.ts`：
```ts
export const usePrefs = create<Prefs>()(persist((set) => ({
  theme: "dark", density: "compact", privacy: false, navOpen: {},
  setTheme: (theme) => set({ theme }),
}), { name: "askill:prefs", version: 4, migrate: migrateLegacyKeys }));
```
服务端数据**不要**放 zustand——那是 Query 的职责。

---

## 4. 渲染性能

### C-1【P1】主题切换后图表颜色不更新（真实 bug）

**证据**
```ts
// components/ui/chartPalette.ts:36
mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
// hooks/useTheme.ts:31-33
root.dataset.theme = theme;
root.classList.toggle("dark", DARK_THEMES.has(theme));
root.classList.toggle("light", !DARK_THEMES.has(theme));
```
四套主题里"深色↔午夜量化"同属 dark、"浅色↔同花顺红"同属 light。在同组内切换时 `classList.toggle(x, true)` 对已存在的类不产生 DOM 变更，`class` 属性不变 → MutationObserver 不触发 → `usePalette()` 不重算 → 16 个用 `usePalette` 的图表仍用旧主题的 `--primary/--chart-*`（深色主色蓝 `217 91% 63%` vs 午夜量化青绿；浅色蓝 vs 同花顺红 `0 72% 48%`）。

**影响**：用户切主题后图表主色和页面不一致，必须刷新页面。

**方案**：`attributeFilter: ["class", "data-theme"]` 是一行修复；根治是把 theme 放进 zustand（B-5），`usePalette = () => useMemo(readPalette, [usePrefs(s => s.theme)])`，或用 echarts `registerTheme` 每套主题注册一次、`init(el, themeName)`。

### C-2【P1】轮询驱动的整页重渲染，全仓 0 个 React.memo

**证据**
- `shortline/useWatchPoll.ts:69-73` 每 0.5–3 秒 `setData(v)`（整个 `WatchView` 新对象）→ `LiveTab`（406 行）整棵树重渲染，`StockTable` 内 `:91-92` 每次渲染重新 `filter + sort`，无 memo。
- `hooks/useLiveQuotes.ts:147` 每次渲染 `Object.fromEntries(codes.filter(...))` 生成新 `quotes` 对象 → `HomeDashboard.tsx:341` 的 `useMemo(..., [view, live.quotes])` 每次都失效。
- `components/PlayerComparison.tsx:21  <EChart height={220} option={{ …` 内联 option，配合 `ui/EChart.tsx` 的 `setOption(option, true)`（notMerge 全量替换），任何父组件重渲染都会让图表**整图重绘并重放动画**。
- `useMemo` 69 处 / `useCallback` 47 处，对 890 个 useState 的规模而言几乎是"没做"。

**方案**
1. **启用 React Compiler**（`babel-plugin-react-compiler`，React 19 正式支持，Vite 插件一行配置）：自动 memo 化组件和派生值，比手工补 `memo/useMemo` 覆盖面大一个数量级。前置条件是遵守 hooks 规则——先上 `eslint-plugin-react-hooks` v6（含 compiler 规则）清理违规（例如 `DailyReview.tsx:474` 的空依赖 effect）。
2. 行情数据按行订阅：Query 的 `select` 或 zustand selector，让"一只股票价格变了只重绘那一行"。
3. `EChart` 改为 `setOption(option, { notMerge: false, lazyUpdate: true, replaceMerge: ["series"] })`，并在组件内部对 option 做浅比较；序列数据频繁更新的图（分时）只 `setOption({ series: [{ data }] })`。

### C-3【P2】大表格无虚拟化（当前数据量尚可，但缺统一表格基建）

**证据**：62 个 `<table>`、0 处虚拟化；各表自行 `slice(0, limit)` 或分页（`components/ReviewBrokenPool.tsx:109`、`shortline/BoardLadderPanel.tsx:95`、题材页"1 / 2 · 39 只"分页），排序逻辑 `hooks/useTableSort.ts` + `lib/tableSort.ts` + `LiveTab.tsx:92` 内联三套。

**方案**：`shared/ui/DataTable` = TanStack Table v8（排序/列显隐/列宽持久化）+ TanStack Virtual（>100 行自动启用）+ 粘性表头 + 统一的 `<Change>` 涨跌单元格。题材页右侧表格的"分页 + 横向滚动截断"（截图中 10 日、20 日列被截）可改为虚拟滚动 + 固定首列。

### C-4【P2】Bundle 与代码分割的剩余空间

**证据（真实构建）**：Shortline chunk 201 KB（40 个 tab 组件静态 import，`pages/Shortline.tsx:13-22`），但用户一次只看一个 tab；Shortline 静态引用 DailyReview（A-2）；入口 chunk 含 `backend.ts` 全部 206 个端点（51 KB 源）；EChart chunk 216 KB gzip，其中 dataZoom(115 KB 源) + visualMap(75 KB 源) 只有回测/热力图用到。

**方案**：Shortline 各 tab `lazy()`；`backend.ts` 拆到各 feature 后自然随路由分割；echarts 拆两档注册（基础：line/bar/grid/tooltip；高级：dataZoom/visualMap/heatmap/candlestick 按需 `echarts.use` 再 init）；对时间序列开启 `sampling: "lttb"`；在 CI 加 `size-limit` 预算（入口 ≤150 KB gzip，单路由 ≤80 KB gzip）。

---

## 5. 设计系统

### D-1【P0】只有颜色 token，没有字号 / 间距 / 圆角层级 —— 695 处手写像素字号

**证据**
- `tailwind.config.ts` 只扩展了 `colors`、`fontFamily`、`borderRadius`，`fontSize`/`spacing` 未定义；于是业务代码自己发明了一套字号：`text-[11px]` ×384、`text-[12px]` ×159、`text-[10px]` ×101、`text-[13px]` ×41、`text-[12.5px]` ×2、`text-[9px]` ×5——**与 Tailwind 自带的 `text-xs`(12px) ×969、`text-sm`(14px) ×529 并存**，即 12px 有 `text-xs` 和 `text-[12px]` 两种写法。
- CSS 里又有第三套：`index.css:266 .workspace-tabs button { … font-size: 12.5px; }`、`PageHeader.tsx:19 text-[12.5px]`、`index.css:277 .emotion-card .text-2xl { font-size: 28px; }`（用后代选择器**改写 Tailwind 工具类的含义**，`text-2xl` 在不同容器里大小不同）。
- `borderRadius` 把 `3xl/2xl/xl` 映射成 8/6/5px，`lg = var(--radius)=8px` —— `rounded-3xl` 与 `rounded-lg` 一样大，命名失去意义。
- 7 个 CSS 文件共 982 行（`mentorDesk.css` 217、`themeReviewDesk.css` 166 行）是 Tailwind 之外的第二套样式体系。

**用户影响**：截图里"字很小且大小参差"（10/11/12/12.5/13px 在一屏里同时出现）、信息层级不清，就是这个原因。9–10px 的中文在 Windows 非高分屏上可读性很差（截图中题材矩阵的 `#1/#9` 角标、股票代码均为 10px）。

**方案：建立 token 层级，并用 lint 禁止任意值**
```ts
// tailwind.config.ts
fontSize: {
  "2xs": ["11px", { lineHeight: "16px" }],   // 只用于角标/代码
  xs:    ["12px", { lineHeight: "18px" }],   // 次要信息
  sm:    ["13px", { lineHeight: "20px" }],   // 正文/表格（交易软件惯例）
  base:  ["14px", { lineHeight: "22px" }],
  lg:    ["16px", { lineHeight: "24px" }],   // 卡片标题
  xl:    ["20px", { lineHeight: "28px" }],   // 区块标题
  "num-lg": ["24px", { lineHeight: "28px", fontWeight: "600" }], // KPI 数字
  "num-xl": ["28px", { lineHeight: "32px", fontWeight: "600" }],
},
spacing: { /* 保持 4px 网格，禁用 [Npx] */ },
borderRadius: { sm: "4px", md: "6px", lg: "8px", xl: "12px" },
```
- 一次性 codemod：`text-[11px]→text-2xs`、`text-[12px]→text-xs`、`text-[13px]/[12.5px]→text-sm`、`text-[10px]/[9px]→text-2xs`（10px 以下全部取消）。
- 加 `eslint-plugin-tailwindcss` 的 `no-arbitrary-value` 和 `no-custom-classname`，CI 卡住新增任意值。
- 迁移到 **Tailwind v4**（`@theme` 指令直接在 CSS 里声明 token，四套主题用 CSS 变量切换更自然），并把 7 个独立 CSS 文件收编为组件内 `cva` 变体。

### D-2【P0】涨跌色语义与错误色撞车

**证据**
- `index.css:6-7` 注释："A 股约定：`--danger` 表示涨（红），`--success` 表示跌（绿）"；同时 `--destructive`（错误）也是红：深色主题 `--destructive: 0 84% 62%` 与 `--danger: 0 82% 62%` 几乎同色。
- 用法：`text-danger` ×57 表示"涨"，`text-destructive` ×116 表示"错误"，`text-success` ×67 表示"跌"——**"success = 跌"** 在代码语义上完全反直觉，新人/AI 改代码时极易写反（例如把"保存成功"标成 `text-success` 在业务上没错，但与"下跌"同色）。
- 同花顺红主题 `--primary: 0 72% 48%`：主操作按钮、链接、涨、错误四者全是红色。
- 涨跌着色三元式被复制 **23 处**（`BacktestCharts.tsx:25`、`EventStudyCard.tsx:27`、`HomeDashboard.tsx:35`、`ReviewDragon.tsx:73`、`ScenarioReplay.tsx:73`、`KlineCard.tsx:130`、`ThemeReview.tsx:225` …），格式化函数 `pct/fmt/signed` 复制 **26 份**，且实现不一致：`Watchlist.tsx:28` 不做 `toFixed`、`HomeDashboard.tsx:36` 保留 2 位、`xrayView.ts:140` 乘 100 后保留 1 位。

**影响**：同一个涨跌幅在不同页面小数位不同；错误提示和上涨数字视觉无法区分；在同花顺红主题下"哪里能点"不可辨。

**方案**
```css
/* 语义 token：行情色与状态色彻底分开 */
--rise: …; --fall: …; --flat: …;          /* 行情 */
--positive: …; --negative: …; --caution: …; /* 状态：成功/错误/警告，错误色与涨色拉开色相（如偏品红/橙） */
```
```tsx
// shared/ui/Change.tsx —— 全仓唯一的涨跌展示
export function Change({ value, unit = "%", digits = 2, as = "span" }: Props) {
  const tone = value == null ? "text-muted-foreground" : value > 0 ? "text-rise" : value < 0 ? "text-fall" : "text-flat";
  return <span className={cn("tabular-nums", tone)}>{formatSigned(value, digits, unit)}</span>;
}
```
`shared/lib/format.ts` 用 `Intl.NumberFormat("zh-CN")` 统一 `pct/yi/wan/price`，删除 26 份本地实现。再加一个"红涨绿跌 / 绿涨红跌"偏好开关（港美股用户和部分用户需要），在 token 层一次切换即可。

### D-3【P1】基础组件库残缺：没有 Button / Tabs / Dialog / Input / Select

**证据**
- `components/ui/` 22 个文件里，真正的设计系统原语只有 `GlassCard`、`PageTabs`、`SegmentedToggle`、`SortTh`、`PageHeader`；其余（`ThesisPanel`、`VerdictPanel`、`FinanceAiDock`、`QuickAiConnect`、`ReportHistory`、`SaveNoteButton`…）是业务组件放错了目录。
- 546 个裸 `<button>`，字面量 className 就有 76 种；52 个 `<select>`、144 个 `<input>` 全部手写样式；对话框 4 处各自实现。
- 同一视觉的"标签切换"有三套：`PageTabs`（`.workspace-tabs` CSS）、`SegmentedToggle`（Tailwind）、截图中"轮动矩阵/题材目录"、"涨停只数/当日排名/最高板"又是各自手写的按钮组。
- `GlassCard`（116 处使用）名称是上游遗留（注释自承"保留公共组件名"），`glow` 属性对应的 `boxShadow.glow: "none"`（`tailwind.config.ts`）已被清空。

**方案**：采用 **shadcn/ui 模式（Radix Primitives + cva + tailwind-merge）**——项目已有 `clsx`、`tailwind-merge`、`cn`，零额外心智成本，代码 vendored 可完全按 A 股交易软件风格改造；Radix 提供 Tabs/Dialog/Popover/Select/Tooltip 的完整键盘与 aria 行为（同时解决 §7 的 a11y 问题）。
```tsx
const button = cva("inline-flex items-center gap-1.5 rounded-md font-medium transition-colors focus-visible:ring-2 disabled:opacity-50", {
  variants: {
    variant: { primary: "bg-primary text-primary-foreground hover:bg-primary/90",
               secondary: "border border-border bg-card hover:bg-muted",
               ghost: "hover:bg-muted", danger: "bg-negative text-white" },
    size: { xs: "h-6 px-2 text-2xs", sm: "h-7 px-2.5 text-xs", md: "h-8 px-3 text-sm" },
  }, defaultVariants: { variant: "secondary", size: "sm" },
});
```
最小集合：`Button, IconButton, Card(Header/Body), Tabs, SegmentedControl, Select, Input, DatePicker, Dialog, AlertDialog, Popover, Tooltip, Badge, Stat, Change, DataTable, EmptyState, ErrorState, Skeleton, Toast`。配 **Storybook 8（或 Ladle）**，每个组件 × 4 主题截图，给产品经理一个能直接评审视觉的地方——这比在业务页里改样式高效得多。

### D-4【P1】图表样式绕过 token

**证据**：`pages/Signals.tsx:24-28  const AXIS_COLOR = "#78716c"; … textStyle: { color: "#e7e5e4", fontSize: 12 }`（浅色主题下 tooltip 文字接近白色、不可读），`lib/klineView.ts:124 MA_COLORS = ["#8b8f98", "#d4a017", "#a855f7", "#3b82f6"]`、`components/KlineCard.tsx:123-124` 硬编码 `#d4a017/#667085`、`lib/api.ts:329 RADAR_ACCENTS`。15 个图表文件里 2 个（`PlayerComparison`、`Signals`）完全没接 palette。

**方案**：给 echarts 做一套 `registerTheme("askill-dark" | …)`，由 token 生成；MA 线、标注色进 `--chart-series-1..8` token；EChart 组件接收 `theme` 而不是让每个调用方读 palette。

### D-5【P2】响应式实现：JS 与 CSS 双轨，移动端头部与 Tab 体验差

**证据**
- `components/layout/Layout.tsx:115,159` 用 `matchMedia("(max-width: 767px)")` 在 JS 里判断移动端，同时 CSS 有 24 处 `@media`，Tailwind 响应式前缀 `sm:` 97、`md:` 27、`lg:` 30、`xl:` 27——三套断点来源。
- 截图 `/tmp/market-mobile.png`：页头 4 个操作按钮换成两行占据首屏 1/4；6 个分区 Tab 横向被截断（"风险与验"），且出现灰色滚动条；4 张 KPI 卡在 2 列下"题材热度 亢奋"折行。
- 截图 `/tmp/market-review.png`：KPI 卡片行与下方图表卡之间无间距（卡片边框直接相贴），与下方"主要指数表现"的间距不一致。

**方案**：断点只用 Tailwind（必要时 `@container` 容器查询——卡片在侧栏收起/展开时按容器而非视口自适应，Tailwind v3.2+ 有官方插件，v4 内置）；移动端页头收为"标题 + 日期 chip + ⋯ 菜单"，日期/模式放 Sheet；分区 Tab 用可滚动 TabsList + 两侧渐隐遮罩，并与滚动位置联动（scroll-spy）。

---

## 6. TypeScript、代码规范、重复与死代码、测试

### E-1【P0】没有格式化与 lint，代码被压成"一行流"

**证据**：仓库根与 `desktop/` 均无 ESLint/Prettier/Biome 配置；807 行超过 200 字符、223 行超过 300 字符（ModeStudio 16 行、PlayerResults 10 行、DailyReview 8 行）。典型：
```tsx
// components/MarketCoverage.tsx:8（一行内完成 state、effect、轮询、错误处理）
useEffect(()=>{let alive=true;const load=()=>{if(document.hidden)return;void backend.marketScan(q).then(d=>{if(alive){setData(d);setError('');}}).catch(()=>{if(alive)setError('覆盖状态读取失败，已有数据可能过期');});};load();const timer=setInterval(load,5000);return()=>{alive=false;clearInterval(timer);};},[q]);
```
同一仓库内单引号/双引号、有无分号、缩进 1/2 空格混用（例如 `MarketCoverage.tsx` 1 空格缩进 + 单引号，`DailyReview.tsx` 2 空格 + 双引号）。

**影响**：代码评审几乎不可能（diff 一行就是整段逻辑）；hooks 依赖错误（如 `DailyReview.tsx:474`）没有工具能发现。

**方案**：引入 **Biome**（格式化 + lint 单工具、比 ESLint+Prettier 快 20 倍以上，适合这个规模）做格式化；另配最小 ESLint flat config 只跑 Biome 尚未覆盖的 `eslint-plugin-react-hooks`（含 React Compiler 规则）、`eslint-plugin-boundaries`、`eslint-plugin-tailwindcss`、`eslint-plugin-jsx-a11y`。一次性 `biome format --write` 全仓提交（单独 commit，`.git-blame-ignore-revs` 忽略），CI 加 `biome ci`。

### E-2【P2】TypeScript：严格度高，但类型止步于网络边界

**证据（正面）**：`tsconfig.json` 开启 `strict`、`noUncheckedIndexedAccess`、`verbatimModuleSyntax`、`noUnusedLocals/Parameters`；全仓 `any` 3 处、`as unknown as` 3 处、`@ts-ignore` 0 处，`tsc --noEmit` 零错误。
**问题**：`backend.call<T>` 的 `body as T`（B-3）；`package.json:"build": "tsc --noEmit && vite build"` 串行，CI 里 typecheck 与构建可并行。
**方案**：见 B-3 的 zod 共享契约；可选开启 `exactOptionalPropertyTypes`（项目大量 `?:` + `null` 语义，见 `api.ts` 文件头"取不到的数给 null 不给 0"的纪律，这个选项能在编译期强制它）。

### E-3【P2】死代码与未用依赖

| 项 | 证据 |
|---|---|
| 未被任何模块引用的文件 | `hooks/useDarkMode.ts`、`components/ResearchWorkflow.tsx`、`components/ui/PhoenixTreeLogo.tsx`（`lib/ndjson.ts` 仅测试引用） |
| 未用依赖 | `zustand`、`sonner`（0 import） |
| 上游兼容空壳 | `lib/api.ts:39-41 loadAccessKey/saveAccessKey/authHeaders` 全仓 0 引用；`GlassCard` 的 `glow` |
| 与 A 股短线定位无关的上游模块仍在主包路由里 | `pages/Signals.tsx`（GPU 租赁价格 `"B200"/"H100 SXM"`）、`/sectors` 产业研究等，侧栏 `Layout.tsx:4-8` 为此引入 50 个图标 |

**方案**：加 **knip**（检测未用文件/导出/依赖）进 CI；与产品确认后把非短线模块移出主导航或删除。

### E-4【P1】测试：数量多但"测源码文本"、没有 DOM、当前有失败

**证据**
- 145 个测试文件、644 例；**56 个文件 `readFileSync` 读源码后正则断言**，例如 `test/route_error.test.ts:35  assert.match(fs.readFileSync(`${root}/src/verticals/finance/router.tsx`, "utf8"), /element:\s*<Layout\s*\/>\s*,\s*errorElement:\s*<RouteErrorPage\s*\/>/);`——换行、换个写法就红，而行为没变；反之行为错了它也可能绿。
- `test/market_async.test.ts:13-24` **手写了一个假的 React 运行时**（自己实现 `useState/useMemo/useEffect` 槽位 + `ts.transpileModule` + `runInNewContext`）来测 `useLiveQuotes`——这是缺少 jsdom/happy-dom + Testing Library 的代价。
- 组件测试只用 `renderToStaticMarkup`（9 个文件），无法测交互、effect、键盘。
- 单线程跑完需 **238 秒**；当前 **2 例失败**：
  - `test/distillation.test.ts:184` "研判保留收盘事实…"：`Cannot destructure property 'basename' of useContext(...) as it is null`——组件里新加了 `<Link>`，测试没包 Router，属于**真实回归**，说明测试没在本地被常跑。
  - `test/kline_http_compat.test.ts:13`：依赖 `/home/claude/Askill/.venv/bin/python`，前端测试耦合了 Python 环境（应 mock 后端）。

**方案**
- **Vitest**（与 Vite 同配置、复用别名、并行 + watch，预计把 238 秒降到 30 秒内）+ `@testing-library/react` + `happy-dom` + **MSW** 模拟 `/api/*`（顺带解决 kline 测试依赖 Python）。
- 纯函数测试（`lib/*View.ts`、`marketReview.ts`）保留并直接迁移（API 兼容 `node:test` 的 `assert`）。
- 把 56 个"源码正则"测试逐步替换为行为测试；确实需要的结构约束（"路由必须 lazy"）改成 lint 规则或构建产物断言。
- **Playwright** 端到端 + 视觉回归：针对本次提供的 3 张截图场景（盘面桌面/移动、题材页）× 4 主题建立基线，配 `@axe-core/playwright` 自动 a11y 扫描。这是防止"界面又被改乱"的唯一可靠手段。

---

## 7. 可访问性与交互基础

### F-1【P1】Tab 用 `aria-pressed` 冒充，分区导航不可用方向键

**证据**：`components/ui/PageTabs.tsx:14 <button … aria-pressed={value === key}`，容器 `role="group"`；全仓 `role="tablist"` 0 处、`aria-selected` 2 处。截图中的"市场全景/短线情绪/…"、"题材复盘/题材管理"、"盘面概览/题材消息/预期与实测"均为此实现。
**影响**：读屏用户听到的是 N 个开关按钮；键盘用户需 Tab 遍历每个标签。
**方案**：Radix Tabs（roving tabindex + 方向键 + `aria-controls`），分区锚点导航则用 `<nav>` + `aria-current="location"`。

### F-2【P2】其他

| 问题 | 证据 | 方案 |
|---|---|---|
| 图表无文本替代 | `ui/EChart.tsx` 渲染纯 `<div ref>` canvas，无 `role="img"`/`aria-label`，echarts `aria` 选项未开 | `echarts.init` 后 `setOption({ aria: { enabled: true, decal: { show: false } } })`，容器加 `role="img" aria-label={summary}`；项目已有 `liveSummary()` 等文本摘要函数可复用 |
| 可点击表格行无键盘 | `shortline/ThemeReview.tsx:200`、`components/ScenarioReplay.tsx:189` `<tr onClick>` 无 `tabIndex/onKeyDown` | 行内主操作用 `<button>`，或 DataTable 统一行选择行为 |
| 遮罩用 `<span onClick>` | `shortline/Caliber.tsx:33 <span className="fixed inset-0 z-40" onClick={() => setOpen(false)} />` | Radix Popover（自带 Esc、焦点归还、点外关闭） |
| 原生对话框 | 19 处 `confirm()/alert()` | AlertDialog |
| 10px/9px 文本 | §5 D-1：`text-[10px]` ×101、`text-[9px]` ×5 | 最小 11px，数字信息 ≥12px |
| 正面 | 全局 `:where(button,a,input,textarea,select):focus-visible`（`index.css:170`）、skip link（`:237`）、`@media (pointer: coarse)` 44px 触控、`forced-colors` 适配、`role=status/alert` 大量使用 | 保留并纳入组件库 |

---

## 8. 其他配置文件速评

- `vite.config.ts`：代理注入 Bearer、每请求重读 token、502 返回 JSON、LAN 同源守卫、`onDemandPublic` 插件做了路径穿越防护——**工程质量好**。问题：`server.fs.allow` 硬编码引用 4 个 `orchestrator/src/finance/*.ts` 文件（前端构建依赖后端源码），应抽到共享包（与 B-3 的 contracts 包合并）；`build` 未配置 `manualChunks`/`chunkSizeWarningLimit`，构建一直有 >500 KB 警告（EChart chunk）。
- `remote-access.ts`：`timingSafeEqual` 比对、HttpOnly + SameSite=Lax + 按 https 证据加 Secure，合理。cookie 值即访问口令本身（`:104`），口令泄露 = cookie 永久有效，建议签发 HMAC 会话值 + 过期（属后端/安全卷，此处仅提示）。
- `tailwind.config.ts`：`plugins: [require(...)]` 在 `"type": "module"` 项目里用 `require`，依赖 Tailwind 的 jiti 加载才能工作，迁 v4 时一并改为 `@plugin`。

---

## 9. 分阶段前端重构路线

> 原则：**先立规矩和基建（不改界面），再迁数据层（体感变快），再换皮（体感变好），最后拆巨石**。每阶段都可独立上线，不做大爆炸重写。

### 阶段 0：护栏（1 周）—— 让后续改动可评审、可回归
1. Biome 全仓格式化（单独 commit + `.git-blame-ignore-revs`）；ESLint 只开 `react-hooks`（含 compiler 规则）、`jsx-a11y`、`tailwindcss/no-arbitrary-value`（先 warn）、`boundaries`（先 warn）。
2. Vitest + happy-dom + Testing Library + MSW 接入，修复 `distillation.test.ts:184` 回归、kline 测试改 MSW；旧 `node:test` 用例原样迁移。
3. Playwright + 视觉回归基线：盘面（桌面/移动）、题材、盯盘、复盘 × 4 主题；`axe` 扫描。
4. knip 删死代码与 `zustand/sonner` 以外的无用依赖；`size-limit` 预算进 CI。
5. 一行修复 C-1（`attributeFilter: ["class","data-theme"]`）。

**验收**：CI 绿、格式统一、截图基线建立。

### 阶段 1：服务端状态层（2–3 周）—— 用户感知"快、稳、不闪"
1. 引入 TanStack Query v5 + Devtools + persister；`shared/api/http.ts`（原 `call`）透传 `signal`；`queryKeys.ts`。
2. 先迁三条高频链路：**行情**（`useLiveQuotes`、`useWatchPoll`、`MarketCoverage`）、**通知**（`useNotifyUnread` + Inbox）、**复盘盘面**（`dailyReviewData.ts` 的 5 个缓存 → `queryOptions`，动态 TTL 原样搬进 `staleTime` 函数）。
3. 删除 `refreshNonce` prop-drilling → `invalidateQueries`；删除 `pollLoop.ts`、`reviewCache.ts`、`*_CHANGED` 事件总线。
4. 统一 `<QueryBoundary>` + Skeleton + sonner Toast。
5. zod 契约先覆盖上述三条链路的响应。

**验收**：盘面首屏请求数下降（同 key 去重）、切换复盘日无闪白（`keepPreviousData`）、Devtools 中无重复轮询。

### 阶段 2：设计系统（2–3 周，可与阶段 1 并行）—— 用户感知"整齐、好读"
1. Token：字号 6 档 + 数字 2 档、行情色 `rise/fall/flat` 与状态色 `positive/negative/caution` 分离、圆角 4 档、图表系列色 8 档；四套主题重算对比度（WCAG AA）。
2. codemod 消灭 695 处 `text-[Npx]`，lint 从 warn 升为 error。
3. shadcn/ui 模式落地 20 个原语（Button/Tabs/Select/Dialog/DataTable/Stat/Change…），Storybook × 4 主题，供产品评审。
4. `shared/lib/format.ts` + `<Change>` 替换 26 份格式化、23 处着色三元式。
5. echarts 主题注册，EChart 组件 `aria` + 增量 `setOption`。
6. 可选：升级 Tailwind v4（`@theme` + 容器查询内置）。

**验收**：视觉回归差异经产品确认；`grep text-\[` 为 0；裸 `<button` 仅出现在 `shared/ui`。

### 阶段 3：拆巨石 + 目录重组（3–4 周）—— 迭代速度回升
1. 按 §2 目标结构迁移，`features/market-review` 先行：DailyReview 三份版面合并为区块注册表，页面 < 150 行；AI 复盘流程改 reducer/状态机。
2. 依次拆 Settings（嵌套路由）、Portfolio、Research、MyReports、Intel；`backend.ts`/`api.ts` 解体进各 feature。
3. Shortline 各 tab `lazy`；页面间 import 归零（boundaries 规则升 error）。
4. 启用 React Compiler；行情表接入 TanStack Table + Virtual。
5. 与产品确认后下线与短线定位无关的上游模块（GPU 信号等）。

**验收**：无 >400 行组件；`pages/` 不被任何文件 import；Shortline chunk < 80 KB gzip；单测 < 60 秒。

### 阶段 4：实时化与体验深化（持续）
- 编排器提供 SSE/WebSocket 推送盯盘异动与行情，前端 `setQueryData` 写入，去掉 3 秒轮询。
- 移动端信息架构单独设计（页头收纳、Tab 吸顶 + scroll-spy、卡片容器查询）。
- 用户偏好（红涨绿跌/绿涨红跌、字号密度、默认复盘日）统一进 zustand persist，并纳入"偏好备份"。

---

## 附：本次审查中可直接交给主会话的记忆候选
- 无新的用户个人信息。项目事实（来自代码，非记忆）：前端 `desktop/` 目前无 ESLint/Prettier，测试为 `node --test`（644 例，2 例失败），zustand/sonner 已安装但未使用。
