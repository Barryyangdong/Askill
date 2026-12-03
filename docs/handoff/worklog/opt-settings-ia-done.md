# settings-ia 线完成记录（2026-12-03）

分支 `opt/settings-ia`，基于 `origin/main`（becf3d5）。范围：设置页、接入 AI 相关页面、全站信息架构。

## 做了什么

### 设置 `/settings`
- 分区从 4 个（AI 接入、通知、数据与维护、关于）改成 6 个：**AI 大脑 · 数据与更新 · 手机与远程 · 隐私与备份 · 通知 · 关于**（`components/SettingsPanels.tsx` 的 `SETTINGS_TABS`）。`?setup=` 一律进 AI 大脑，认不出的分区也进 AI 大脑。
- 顶部三盏状态灯（除通知、关于外每个分区都有）：AI 大脑（接的哪家 / 未接入）、本机服务（已连接 · 版本 / 未连接）、访问方式（本机 / 远程 · 地址），点开到对应分区。本机服务信息整页只取一次，AI 分区沿用，不再各取一遍。
- 没接 AI 时，原来的一句提示换成三步起步（选大脑 → 测试并保存 → 回到复盘按 ⌘J 用）和「开始连接」按钮（跳到连接表单）。
- 新增「手机与远程」：按当前是本机还是远程地址说话；WorkBuddy 开手机链接的说法；云端远程模式的启动、让所有设备下线、换新链接的命令；链接只发给自己的提醒。纯说明，不开端口、不代办授权。
- 新增「隐私与备份」：隐私模式开关（与快捷键 `.` 同一份状态）、什么不交给 AI（成交 / 持仓 / 金额，唯一例外是主动识别截图）、key 和 CLI 登录存在哪；设置备份从数据页挪到这里。
- 「数据与维护」改名「数据与更新」，加入后台监测（`MonitorStatus`）；更新、从旧版导入、SEC 联系方式照旧。
- AI 接入本身没动：测试成功才保存、失败不覆盖、key 只存 localStorage、WorkBuddy 一键授权与位置设置的代码原样保留，相关测试全过。

### 全站问题
- **盘面页 F / J / K 开头的拼音不唤起键盘精灵**：`core/lib/hotkeys.ts` 让页面登记的裸字母键先压住 320ms（`HOLD_MS`）；期间接着敲别的字母或数字就当是在打拼音，两个字一起交给键盘精灵（fz → 方正证券）；没接着敲、再按同一个字母、按住连发、按了别的键才执行。i / u / v 不会打头拼音，不压；登记时可写 `immediate: true` 不压。只改了 core 的分派逻辑，盘面 / 题材 / 沉浸式的文件没动。
- **手机端 AI 半屏盖住底部 Tab**：`components/layout/layout.css` + `Layout.tsx` 的 `data-mobile-tabbar`，半屏停在 Tab 上方；沉浸式里 Tab 藏起来时照旧贴底。没改 `components/ui` 和 core 的 AI 侧栏。
- **⌘K 与快捷键一致**：键位只写在 `lib/commandItems.ts` 的 `GLOBAL_KEYS`，`GlobalHotkeys` 登记、命令面板旁的提示都从它取；⌘K 新增沉浸式复盘、题材看板、数据与更新、手机与远程、隐私与备份、通知设置，`jrai` 直达接入 AI。

### 信息架构提案
`docs/handoff/ia-proposal.md`：现状 7 个一级、23 个侧栏二级、39 条路由；目标 6 个一级、12 个二级，按「今天 → 复盘 → 个股 → 人物 → 我的 → 研究」排，逐页列去留与合并、归属线和落地顺序。**没有删除或改名任何其他线的路由。**

## 删了 / 合并了什么
- 没有删除页面或路由。设置页内部：设置备份从「数据」挪到「隐私与备份」，「先连接 AI」卡换成三步起步。

## 测试
只跑了相关文件（`--test-concurrency=1`），全部通过：
- desktop：`hotkeys`、`command_palette`、`trading_day`、`settings_panels`（新增，渲染断言）、`sec_contact_card`、`va_import_card`、`update_notice`、`workspace_visual`、`workspace_layout`、`ai_surface`、`ai_connection`、`ai_runtime`、`ai_settings_persistence`、`privacy_mode`、`workbuddy_authorize`、`nav`、`workspace_navigation`；`tsc --noEmit` 干净。
- orchestrator：`llm_wiring`、`ui_boundary`、`startup`、`codebuddy_connect`、`workbuddy_handoff`。
- 没跑：要起浏览器的 `workspace_recovery_browser`（已把「数据与维护」改成「数据与更新」）和 `workbuddy_workspace_browser`，留给最后统一全量跑。

## 需要真实浏览器确认
- 压住 320ms 后再执行 F：沉浸式要进浏览器全屏（`requestFullscreen` 需要用户手势）。Chrome / Firefox 的手势有效期约 5 秒，应无影响；Safari 需实测。若不行，给 `immersive/entry.tsx` 和 `immersive/shell.tsx` 的 `f` 加 `immediate: true`（那两处属盘面线，需协调）。
- J / K 换章多了 320ms 延迟，连按时第二下会把第一下立即执行；手感需要真机看一眼。
- 手机上 AI 半屏与底部 Tab 的位置、iPhone 安全区。

## 导航改动建议（汇总后再做）
见 `ia-proposal.md` 第三、四节。要点：个股三页合成 `/s/:symbol`；AI 解读并入盘面和「说过的对不对」；事件日历、观察计划、市场资讯并入「今天」；产业信号、候选筛选并入产业 / 题材 / 自选；模式研究与交易日志模式卡合并；随身看板从侧栏去掉；手机 Tab 改为 今天 · 复盘 · 个股 · 我的 · 搜索。

## 遗留
- 交接说明里的另一项小问题「`sections.tsx` 的合成版式与 `FEED_UNITS` 两套分组未合并」属盘面线，没碰。
- 「AI 大脑」分区里「二、接入后能做什么」和「高级运行信息」仍偏长，受多条源码文字测试钉住（`ui_boundary.test.ts`），要再压缩需先改测试口径。
