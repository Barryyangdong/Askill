# 新规范铺到全站 + 新标志：完成记录（2026-11-30）

分支 `ui-rollout`，基于 `main` 的 `3cc47bc`。用本机真实行情在 1440×900 下逐页截图对照（墨为主，纸抽查蒸馏、提醒）。

## 1. 新标志
- 「王」字三横，竖画是一根阳线 K 线（上下影线 + 实体），横画在影线和实体两侧各留一道缝。寓意短线（K 线）+ 王。
- 侧栏用矢量组件 `components/ui/BrandMark.tsx`：横画用当前文字色（随墨 / 纸切换），K 线用涨色。
- 网页图标换成同一几何加深色底：`desktop/public/brand-mark.svg`（SVG 优先），`lib/askill-logo.png` 重新渲染为 PNG 兜底。
- 侧栏品牌字 15px、600、字距 .06em。README 封面、`assets/icon-source.png`、`assets/askill/avatar.png` 还是旧图，没动（属于对外材料，需要仓库主人确认后再换）。

## 2. 共享层
- `PageHeader`：说明压成一行三级文字，长口径说明放 InfoTip。
- `SegmentedToggle`：外观对齐 `<Tabs variant="segment">`，语义保留 `aria-pressed`。
- `Button` 加 `link` 样式；`index.css` 加 `.link` 工具类（主文字色 + 细下划线）。
- 全站兜底：输入框、下拉、文本框、描边按钮统一 4px 圆角，文本输入聚焦描边用强调色。
- InfoTip 悬停卡和 `.stock-name` 的样式从 `review/review.css` 挪到 `index.css`，任何页面都能用。
- **修了一个全站 bug**：`index.css` 里「控件描边」规则的 `.border-border` 被 Tailwind 编译成 `*`，所有 button / a / input / label 都被加上控件描边色，透明下划线的 Tab 多出一道灰边。改用属性选择器。
- `VerdictPanel`（事件日历顶部）状态行补样式，快照时间写成本地 `MM-DD HH:mm`（原始 ISO 放 title）；`ThesisPanel`、`QuickAiConnect`、`ReportHistory`、`ObservationDraftButton`、`ShareCardPanel`、`UpdateBanner`、`RouteErrorPage`、AI 面板去描边卡、蓝字链接和大圆角。

## 3. 页面（四组并行，按文件归属分工）
- **短线栏目**（竞价与盘中、次日验证、结构、日报 / 周报、近 5 天、情绪历史、涨停样本、题材管理）：共用面板只换 token 和内部小卡，不动信息流和看板依赖的外层结构；主按钮每屏一个；切换条统一分段样式；走势线去逐点圆点。
- **研究类**（回测、辩论、研报、个股深挖、日历、产业信号 / 研究、资讯雷达、个股行情）：图表去掉写死的橙蓝紫改走主题色，图例内联标题行；事件日历和辩论去彩虹色，用明暗和左侧细线区分。
- **人物类**（游资研判、选手分析、模式、随身看板）：蒸馏页顶部亮青大卡改无描边面板 + 2px 强调线，去金色和多色等级；选手分析改指标带和涨跌着色。
- **我的 / 日志 / 设置**：提醒页去掉整圈蓝框，未读改左侧 2px 强调线；交易日志共用件改无描边面板、指标带和骨架；选中态统一为选中底 + 左侧强调线。成交、持仓不进 AI 的边界没动。

## 4. 验证
- desktop：`tsc`、`vite build` 通过；`node --test --test-concurrency=1 test/*.test.ts` 722 例 720 过，失败 2 例（`开发服务按原始字节提供公开档案`：本机缺公开档案文件返回 404；`研判保留收盘事实…`：测试没包 Router），和改造前一样。
- 只因写死旧类名 / 旧格式而改的断言：`event_study_view`、`sector_prompts`、`shortline_review`、`shortline_views`、`shortline_watch`、`calendar_task_flow`（快照时间格式）。
- 盘面信息流 1440 宽现在是 4.15 屏：回退到改造前同样是 4.15，是当天数据量变多，不是这轮造成的。

## 5. 遗留
2026-12-03 收掉了下面打勾的几项：

- [x] 半角标点：交易日志全页、盘面各分页（竞价与盘中、次日验证、结构、样本、近 5 天、情绪历史、AI 复盘 / 周报、盘面事实面板、题材轮动）的界面文案改全角，测试按新文案断言。只动直接画在页面上的文案；函数里拼给 AI 的页面上下文、后端返回的原文没动。其余老页面（研究、产业、人物等）还没扫。
- [ ] 交易日志分页 Tab、设置分区 Tab 还是 `.workspace-tabs` 老实现（外观已一致）。
- [x] `FactsPanels` 的 `Section` 换成 `<Panel>`：口径和说明（InfoTip）放标题条右侧；Panel 的操作区带 `panel-actions` 类，信息流外壳挪右侧元素时不截断它（浮层不被裁）；看板里 Panel 自动换成 `panel-board`，`immersive.css` 不用改。
- [x] 共享层补上 `components/ui/Field.tsx`（`fieldClass` / `Input` / `Select` / `Textarea` / 带标签的 `Field`）和 `components/ui/Switch.tsx`（样式在 `index.css` 的 `.switch`）；提醒、交易日志、设置、候选、导入、结构、次日验证、工作台、观察卡改用。Button 加 `loading`（转圈顶替图标、不可点、`aria-busy`），七处手拼的转圈改用它。
- [x] `lib/calendar.ts` 的 `KIND_META.tone` 已删。
- [ ] 选手分析的结果页、历史 / 样本 / 次日验证的加载完成态没截到（本机没数据或截图时还在取数）。
- [ ] 还有几处表单（`ThemeManagement`、`PlayerTableImport`）输入框和文本框共用一个类名，没拆成 `fieldClass` 的单行 / 多行两种。
