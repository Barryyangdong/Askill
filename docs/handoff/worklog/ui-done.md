# 短线王视觉地基：完成记录（fix/ui）

工作区：`/home/claude/wt/ui`（分支 `fix/ui`），基于 `45f793e`，共 8 个提交，没有 push。
没有改 `orchestrator/`、`lib/holdings.ts`、`lib/journal.ts`。

## 一、做了什么

| 提交 | 内容 |
|---|---|
| 7dc3c5a | 设计 token（墨/纸两套）、8 级字号、圆角、控件高度、动效变量；旧语义变量统一映射到新 token；主题收成两项，旧值自动迁移；离线打包 Inter 子集；`.num`、`.floating`、骨架、状态灯、闪烁样式 |
| d45ce92 | 基础组件 Num / Delta / MarketBadge / Panel / MetricStrip / DataState / Tabs / Button，以及 numFormat.ts |
| 4014010 | ECharts 全局主题 askill-dark / askill-light，EChart 默认套用并随主题重建；修 chartPalette 只监听 class 的 bug；重做复盘的上证分时和涨跌停趋势 |
| e1f196a | 全局去噪：侧栏广告卡、抖音、上游项目、GitHub 移到“设置 → 关于”；去 emoji、英文 kicker、胶囊、glow、卡片阴影、毛玻璃；AI 入口改为“AI ⌘J”文字按钮（支持 ⌘J/Ctrl+J），AI 面板状态改读真实接入状态；“已连接”等不再用绿色；蓝色收敛 |
| 5374cb4 | 字号批量收敛到 8 级（脚本），透明度文字色改为 text-1~4，数值的 font-mono 改为 `.num`；扩展 tailwind-merge，让它认识新 token 类 |
| 3a933d6 | 涨跌着色收口到 `signClass`（替换 14 个文件里的三元式和 signColor），盘面“收盘概况/主要指数表现”改为指标带，题材页迁到 Num；错误提示统一为橙色底 + 圆圈图标（`.alert-error`/`.err-icon`），警告为琥珀三角；题材右栏截断、成分股分页修掉 |
| 9cb3a11 | 控件描边用控件描边色；涨跌停镜像图刻度对称；分时只标极值 |
| 292f912 | 老代码里的描边小卡片改成无边浮层底色；描边按钮里的蓝字改主文字色；更新被样式改动打破的源码断言 |

### 逐项对照任务

1. **token**：`desktop/src/index.css` 顶部 + `desktop/tailwind.config.ts`。旧 id 兼容：`[data-theme=dark|original]` → 墨，`[data-theme=light|tonghuashun]` → 纸；`hooks/useTheme.ts` 的 `normalizeTheme()` 把已保存的旧值（`askill-theme`、更老的 `vr-theme`）迁成 `ink` / `paper` 并回写；`index.html` 首帧脚本同样迁移，避免闪屏。主题菜单只剩“墨 / 纸”两项。错误色 `--destructive` → 橙 `--error`；涨跌色 `--danger`/`--success` → `--up`/`--down`；`--info` → 次文字色。
2. **字体**：`desktop/src/assets/fonts/InterAskill-wght.woff2`（30KB，来自 npm `inter-ui@4.1.1` 的 InterVariable，用 fonttools 固定 opsz=14、字重裁到 400–600、只留拉丁和数字常用字符，保留 tnum/cv11/ss01/case/zero 等特性），许可 `Inter-OFL.txt`。body 开 `tnum`+`cv11`；`.num` 类 = Inter + tnum + cv11 + ss01。font-mono 从 263 处降到 143 处（剩下的是股票代码、日期时间、路径、输入框、日志、多行内容）。
3. **组件**：见第二节。已接入的地方：复盘的分时/涨跌停（Panel + DataState + Num + Delta）、盘面收盘概况和指数（指标带 + Num + 骨架）、题材页成分股表和“当日大盘”（Num）、`signClass` 替换了 BacktestCharts、EventStudyCard、PortfolioPerf、ScenarioReplay、KlineCard、ReviewDragon（signColor）、ReviewBoardMetrics、ReviewBrokenPool、ThemeManagement、Research、HomeDashboard、Watchlist、Portfolio、DailyReview 和 shortline/format.ts 的 pctColor（短线页面共用）。
4. **图表**：`components/ui/echartsTheme.ts` 注册两套主题，`EChart` 默认按 `data-theme` 选用，主题变了整图重建；`chartPalette.ts` 的 MutationObserver 现在监听 `class` 和 `data-theme`（抽成 `useThemeVersion()`）；调色板主序列改主文字色、基准改琥珀。`ReviewMarketCharts.tsx`：涨跌停改为镜像柱（涨停红柱在上、跌停绿柱在下，0 轴居中、刻度对称），只标最新点和区间极值，图例内联到标题行（● 涨停 146 ● 跌停 3）；后端如果给 `broken`/`broken_rate` 就叠加炸板率折线（右轴 %），现在后端还不给，所以暂时不画。分时：价格线主文字色、均价线 #F5A524、昨收细虚线、量柱按涨跌着色 .6，只标高/低，最新值放在标题行右侧。
5. **去噪**：见提交 e1f196a / 3a933d6 / 292f912。“设置 → 关于”新增四个外链。界面上的 ⚠️ 🔴 ⚠ 全部换成 lucide 图标（新组件 `Notice`）或去掉；Sparkles 图标全部换掉（导航“AI 解读”改文档图标）。AI 面板没有改成非模态（下一轮）。
6. **字号**：脚本 `/home/claude/work/tools/codemod_fontsize.py`：`text-[9/10/11px]` → `text-micro`(11)，`[12px]` → `text-xs`，`[12.5/13px]` → `text-sm`(13)，`[15px]` → `text-title`；`text-muted-foreground/≥80` → `text-2`，`/40–79` → `text-3`，`<40` → `text-4`；`text-foreground/NN` → `text-1/2`。CSS 文件里的 px/rem 字号映射到 `--fs-*`。Tailwind 自带的 xs/sm/base/lg/xl/2xl/3xl 也重新定义到 8 级里（base=13、lg=15、xl=20、2xl=22、3xl=32），字重 bold/extrabold/black 统一成 600。现在 `text-[Npx]` 为 0 处。
7. **题材页**：右栏最小宽度 400px（`themeReviewDesk.css`），6 列不截断；成分股取消分页，整表在容器里滚动（表头吸顶），行情取全（上限 200 只，3 路并发，按日缓存）；排序改为全表排序。
8. **移动端**：`.workspace-tabs`、二级导航、章节导航都不换行，改横向滚动（隐藏滚动条）；页头按钮 `flex-wrap: nowrap` + 横向滚动。

## 二、新组件 API（`desktop/src/verticals/finance/components/ui/`）

```ts
// numFormat.ts（纯函数）
formatNum(value, { digits=2, signed, unit, scale: "none"|"auto"|"yi"|"wan", grouping=true, fallback="—" }): string
toneOf(value, base=0, digits?): "up"|"down"|"flat"      // 给 digits 时按显示精度判断，+0.00 算平
signClass(value, base=0, digits?): "text-up"|"text-down"|"text-flat"   // 替代各处 signColor 三元式

<Num value digits=2 signed unit scale colorBy="none|sign|up|down" base=0 flash grouping fallback prefix className title />
<Delta value base? percent unit digits=2 arrow=true suffix className />      // “+12.30% ▲ 较昨日”
<MarketBadge kind="limitUp|limitDown|broken|board|first" n? />              // 涨停/跌停实底、炸板琥珀描边、首板控件描边、N板实底
<Panel title meta actions dense as="section" className bodyClassName>       // 无描边，头部 32px
<MetricStrip items={[{ label, value, delta?, hint? }]} />                   // 竖线分隔指标带（样式类 .metric-strip / .metric-strip-cell 也可直接用）
<DataState status? loading error empty emptyText emptyAction errorTitle="没取到" onRetry staleAt
           skeleton="text|metric|table|chart" rows slowAfter=8000 source onCancel>children</DataState>
<Skeleton shape rows />
<Tabs variant="nav|segment|chip" value options={[{ key, label, badge?, disabled? }]} onChange label size="sm|md" />  // role=tablist，←/→/Home/End
<Button variant="primary|secondary|ghost|danger" size="sm(28)|md(32)" icon />
<Notice tone="warn|error" as="p|span|div">一句话</Notice>                     // 替代 ⚠️/🔴
// echartsTheme.ts
ECHARTS_THEMES, currentEchartsTheme(), chartTokens(); <EChart theme?="askill-dark|askill-light" />
// chartPalette.ts
useThemeVersion()（主题变化计数），usePalette()
```

CSS 工具类（index.css）：`.num`、`.panel`/`.glass`（无描边面板）、`.floating`（唯一有阴影的浮层）、`.skeleton`、`.status-dot`、`.num-flash-up/down`、`.metric-strip`/`.metric-strip-cell`、`.alert-error`/`.alert-warn`（带图标的提示条）、`.err-icon`/`.warn-icon`（行内图标）、`.data-stale`。
Tailwind 新类：颜色 `up/up-strong/down/down-strong/flat/warn/error/live/canvas/panel/layer/selected/line/line-strong`（都支持 `/透明度`）；文字 `text-1~4`；背景 `bg-0~3`；字号 `text-micro/caption/body/title/page/metric/hero`；圆角 `rounded-xs(2)/rounded(4)/rounded-lg(6)/rounded-xl(8)`；`shadow-float`；`h-control(32)/h-control-sm(28)/h-touch(44)`。

## 三、token 清单

| token | 墨（默认） | 纸 | 用途 |
|---|---|---|---|
| --bg-0 | #07080A | #F5F6F8 | 画布 |
| --bg-1 | #0D0F12 | #FFFFFF | 面板、侧栏 |
| --bg-2 | #14171C | #EEF0F3 | 浮层、表头、悬停 |
| --bg-3 | #1B1F26 | #E6E9EE | 选中、输入框 |
| --line | #1C2027 | #E4E7EC | 分隔线 |
| --line-strong | #2A2F38 | #D0D5DD | 控件描边 |
| --text-1/2/3/4 | #E8EAED / #9BA3AE / #646C78 / #434A55 | #121417 / #4B5360 / #7B8390 / #A9AFB8 | 主 / 次 / 三级 / 禁用 |
| --accent | #4C8DFF | #2563EB | 焦点、选中、主按钮、导航指示条 |
| --up / --up-strong | #F23645 / #E0202F | #D92D3A / #C81E2B | 涨 / 涨停实底 |
| --down / --down-strong | #12B76A / #0A9958 | #0E9F5E / #0A8A50 | 跌 / 跌停实底 |
| --flat | #8A929D | #7B8390 | 平盘 |
| --warn | #F5A524 | #B7791F | 警告、延迟 |
| --error | #FF6A3D | #D9531E | 错误（配图标） |
| --live / --delay / --offline | #12B76A / #F5A524 / #646C78 | 同色系 | 数据状态灯 |
| --shadow-float | 0 8px 24px rgb(0 0 0/.45) | 0 6px 20px rgb(16 24 40/.12) | 只给浮层 |

字号 `--fs-micro 11 / --fs-caption 12 / --fs-body 13 / --fs-title 15 / --fs-page 20 / --fs-metric 22 / --fs-hero 32`；圆角 `--radius-badge 2 / --radius-control 4 / --radius-panel 6 / --radius-float 8`；控件高 `--h-compact 28 / --h-default 32 / --h-touch 44`；间距 `--gap-terminal 8 / --gap-reading 16`；动效 `--ease cubic-bezier(.2,0,0,1) / --dur 120ms / --dur-drawer 180ms / --dur-flash 600ms`；字体 `--font-sans / --font-num / --font-mono`。
旧变量映射：`--background→bg-0`、`--card→bg-1`、`--popover/--muted→bg-2`、`--foreground→text-1`、`--muted-foreground→text-2`、`--border→line`、`--primary/--accent→accent`、`--danger→up`、`--success→down`、`--destructive→error`、`--warning→warn`、`--info→text-2`、`--shadow-card→none`、`--radius→6px`。

## 四、还没迁移 / 已知遗留

- **text-primary 还有约 170 处**：大多是链接、文字按钮和选中态，属于交互色；装饰图标、蓝底蓝字选中块、描边按钮里的蓝字已经改掉。下一轮重排页面时按“每屏 ≤3 处强调色”逐页收。
- **font-mono 还有 143 处**：脚本只改了能确定是数值的地方；多行 JSX、模板字符串里的数值没改。
- **Num/Delta 只覆盖了盘面复盘、题材页和 14 个着色函数**；其余页面仍用各自的 `pct/fmt/signed` 格式化（26 份），着色已经统一。`lib/journal.ts` 的 `tone` 按要求没动。
- **MarketBadge、Tabs、Button、MetricStrip 组件已就绪但还没有页面直接使用**（盘面指标带用的是同一套样式类）。`PageTabs`/`SegmentedToggle`/`.workspace-tabs` 还是 `aria-pressed` 的老实现，只换了皮。
- **DataState 只用在复盘分时和涨跌停趋势**；其他块仍是各自的“加载中…/没取到”文字（颜色和图标已统一）。题材矩阵出错时会直接显示后端原始异常文本（`HTTPSConnectionPool…`），要在数据层给出人话。
- **炸板率折线**等后端在 `shortline_limit_trend` 的 series 里给 `broken` 或 `broken_rate`，前端已经接好。
- **ECharts 其它图**（回测、K 线、题材走势、情绪节奏等）已经套上全局主题，但 option 里写死的颜色和 `grid`/`legend` 还在，图例块没去；`Signals.tsx`、`klineView.ts` 的硬编码色没改。
- 描边小卡片是用全局 CSS 规则（`.rounded*.border` → 透明边 + 浮层底色）兜底的，没有逐个改 JSX；带状态色描边（warning/destructive/primary）的保留。
- 错误提示条也是 CSS 兜底（`.alert-error` 用 mask 画图标），23 处提示条、46 处错误文字是脚本加的类。
- `shareCard.ts` 导出的分享文本里还有 `⚠`（不是界面元素）；发给 AI 的提示词里的 ⚠️/🔴 没动。
- 中文半角标点、“说明”折叠、页头说明性副标题、`Disclaimer` 每页一条：属于文案/结构，留给下一轮。

## 五、验证

- `npm ci && npx tsc --noEmit && npx vite build`：通过（仍有 echarts chunk >500KB 的旧警告）。
- `npm test`（644 例）：**642 过，2 失败，和基线一致**——`distillation.test.ts`“研判保留收盘事实…”（测试没包 Router）和 `kline_http_compat.test.ts`（依赖 Askill 主目录的 .venv）。基线是在 `45f793e` 的干净副本上跑的。
  注意：浏览器类测试要用到 `orchestrator/node_modules`（playwright-core、ajv）。worktree 里没有，跑测试时我临时软链到 `/home/claude/Askill/orchestrator/node_modules`，跑完已删除。不链的话会多出约 8 个环境性失败。
- 更新过的测试断言（行为没变，只是断言写死了旧样式或旧文案）：`watch_workspace_browser`、`workspace_visual`（侧栏外链移到“关于”）、`workspace_recovery_browser`（AI 入口文字）、`ai_surface`（侧栏 AI 状态行 class）、`event_study_view`/`portfolio_perf`/`replay_view`（着色改走 signClass）、`home_dashboard`/`table_sort`（font-mono→num）、`notify_inbox`（未读点）、`shortline_review`/`shortline_views`/`shortline_watch`/`shortline_weekly_review`（正文不再含 emoji；text-danger/success→text-up/down）、`theme_review`（“按本页X排序”→“按X排序”）、`abnormal`/`earnings_brief`/`review_tiers`/`share_card`（“不用红绿”的断言补上 text-up/text-down）。
- 自查（src 内）：`text-[Npx]` 0 处；`bg-gradient/linear-gradient` 0 处；`rounded-full` 3 处，都是状态圆点；`shadow-[…]` 1 处，是选中行左侧 2px 指示线；`backdrop-blur` 0 处；界面 emoji 0 处（只剩注释和 AI 提示词里的）。

## 六、截图

改后截图：`/home/claude/work/shots-ui/`（`d-` = 1440×900，`m-` = 390×844）
- `d-market.png` / `m-market.png`：盘面（墨）；`d-market-paper.png` / `m-market-paper.png`：盘面（纸）
- `d-themes.png` / `m-themes.png` / `d-themes-paper.png`：题材
- `d-watch.png`、`d-journal.png`、`d-research.png`、`d-mystocks.png`、`d-settings.png`、`d-settings-about.png`（含移过来的外链）
- `d-aidock.png` / `m-aidock.png`：AI 面板（状态和侧栏一致）；`m-drawer.png`：手机抽屉（无广告卡）

沙箱取不到行情。**盘面的上证分时和涨跌停两张图用的是 Playwright 拦截接口后填的演示数据**（`/home/claude/work/tools/mock_routes.py`，数值是虚构的，只用来看视觉），其余块显示的是真实的空态和错误态。
改前对照：`/tmp/market-review.png`、`/tmp/themes.png`、`/tmp/market-mobile.png`，以及 `/home/claude/review/shots/`（`d-watch.png`、`d-settings.png`、`m-drawer.png` 等）。

工具脚本：`/home/claude/work/tools/shoot_ui.py`（`MOCK=1` 开演示数据；路由前缀 `paper@` 用纸主题，名字后缀 `+` 截整页）、`shoot_ai.py`、`codemod_fontsize.py`、`codemod_mono2.py`、`codemod_primary.py`、`mock_routes.py`。
截图用的服务：API `node orchestrator/src/api.ts --port 8771`（在 /home/claude/Askill 跑）、前端 vite `--port 5941`（worktree），都还开着。
