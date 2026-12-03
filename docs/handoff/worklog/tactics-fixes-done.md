# 交易模式遗留 13 项（2026-12-04）

分支 `benchmark-fupanbao`。接着 `tactics-phase1-done.md`、`tactics-phase2-done.md` 往下做，把两期「没做的」里属于页面和服务端的 13 项补完。回测引擎（`backtest/**`）没有动。

## 逐项

| # | 事项 | 做法 | 在哪 |
|---|---|---|---|
| 1 | 时间按电脑时区显示 | 一个格式化入口 `whenParts` / `fmtWhen` / `fmtWhenZone` / `zoneLabel`，组件 `<When>` 和 `TimeNote`。回测时间、账本更新时间、删除时间按这台电脑的时区显示，旁边写「（UTC+x）」，悬停给完整的年月日和时区名；数据截止、区间、账本和表里的日期是交易日，标「交易日，北京时间」 | `lib/tactics.ts`、`tactics/When.tsx` |
| 2 | 最大回撤画在资金曲线上 | 公共 `EChart` 登记 `MarkAreaComponent`；回撤区间用 markArea，峰、谷用 markPoint，初始资金用 markLine；图例写在图上方一行。别的图不受影响（只多登记一个组件） | `components/ui/EChart.tsx`、`tactics/ModeCharts.tsx` |
| 3 | 英文 README 同步 | 功能介绍加 Trading modes 一条，免责声明加「AI 不荐股」和交易模式那一段 | `README_en.md` |
| 4 | 功能文档 | 中英两份各加「交易模式」一节：战法、回测报告、模式、模拟账本、次日计划、时间怎么显示、删除、局限 | `docs/features/research.md`、`research_en.md` |
| 5 | 报告页「返回」回到原来的分段 | 报告地址不带 runId 时，战法报告回「战法」、模式报告回「模式」，并带着原来选中的那一条 | `lib/workspaceRoutes.ts`、`lib/workspaceJourney.ts` |
| 6 | 17:00 自动记账真实验证 | 见下一节 | — |
| 7 | 「对比上一次」补全 | 各持有期、按月、样本内外、样本去向、资金、仓位影响、各战法拆分都有「较上次」一列：箭头加数字，只改文字颜色，不铺底色；上一次没有这一行写「没法比」 | `tactics/compare.ts`、`Delta.tsx`、`ReportView.tsx`、`ModeReportView.tsx` |
| 8 | 明细表键盘 | 焦点在表里时 J / K（或 ↑ ↓）换行，回车打开个股抽屉，用全站的 `core/lib/useRowNav.ts` | `tactics/Samples.tsx` |
| 9 | 取消回测 | 「回测中」旁边有「取消」；取消后这次记成「已取消」，不出统计 | `Detail.tsx`、`ModeOverview.tsx`、`ReportPage.tsx`、`ModeReportPage.tsx`、两个 Tab |
| 10 | 浮层 | `Floating`：画在 `<body>` 下，跟着按钮走（滚动、改窗口大小、内容变短都重算），下面放不下向上展开；打开时焦点进浮层，↑ ↓ Home End 在选项间移动，Esc 只关这一层并把焦点还给按钮。指标选择器、加条件、回测设置、启用记账都用它 | `tactics/Floating.tsx`、`Editor.tsx`、`Detail.tsx`、`ModeOverview.tsx`、`tactics.css` |
| 11 | 回收区 | 删除 = 移进回收区，30 天内可恢复，到期连回测记录（模式还有账本）一起清；确认文案写明；回收区里能恢复、能彻底删除（再确认一次） | `tactics/Trash.tsx`、`Library.tsx`、`ModesTab.tsx` |
| 12 | 明细分页走服务端 | 报告首屏不带明细（`samples: false`），明细一页一页取；排序、筛选、导出 CSV 都在服务端 | `tactics/Samples.tsx`、服务端在提交 `3090ea7` |
| 13 | 不跟引擎线正在改的契约 | 见最后一节 | — |

服务端那一半（回测可取消、并发上限跨进程、回收区、明细分页与 CSV）在提交 `3090ea7`。

## 17:00 自动记账的真实验证

做法：把 `.local/tactics/` 拷到临时目录当独立数据根，拿掉面板最后一天（2026-12-03 的日文件和 meta 里的登记），面板回到「只到 2026-12-02」。脚本直接调 `tacticModeBooksJob` 和 `tacticsPanelJob`，Python 是真跑的，面板更新真去下载了盘后包。模式：预设首板加预设二板确认，最多 4 只，默认 6 成；开始记账日 2026-11-02，初始资金 20 万。

| 步骤 | 结果 |
|---|---|
| 启用记账 | 账本记到 2026-12-02，23 个交易日，总资产 195,269.53，次日计划有 6 只候选、4 只持仓 |
| 面板没到当天，以 2026-12-03 为当天跑账本任务 | 抛出「面板还没到今天（2026-12-03），只到 2026-12-02，今天的账本和次日计划还没记；面板补到后自动接着记」；账本没动，同一句话写进 `pending` |
| 面板更新任务（当天 = 2026-12-03） | 「面板已补到 2026-12-03，这次补了 1 天」，487 天 |
| 再跑账本任务 | 账本记到 2026-12-03，24 个交易日，总资产 192,894.93，`pending` 清掉，次日计划按 2026-12-03 收盘重新出 |
| 同一天再触发一次 | 天数、总资产、当天账页的内容指纹都不变，只有更新时间变了：不会重复记 |
| 真实的今天 2026-12-04（凌晨跑的） | 面板任务抛「今天（2026-12-04）的盘后包还没发布，面板只到 2026-12-03」；账本任务不记，写明原因 |

接着记出来的数和从头重算的数一致（单独对过：从 12-02 的状态接着记到 12-03，与不带状态直接算到 12-03，总资产都是 192,894.93）。

验证中碰到的一件事：第一遍跑的时候，引擎线正好在这两分钟里改了 `backtest/tactics/portfolio.py` 和 `presets.json`（预设战法的内容变了），账本状态的指纹对不上，服务端按设计从开始记账日重算了一遍，账本上留了一句「账本状态和现在的面板对不上」。行为是对的，但这句话只提了面板，实际原因是规则变了。已改成「账本状态和现在的规则或面板对不上，已从开始记账日重算（预设战法、回测程序更新过，或回补了更早的行情，都会这样）」。引擎稳定后重跑第二遍，全程没有重算，上表是第二遍的数。

没验证到的：没有等到真实的 17:00 让 Core 的定时器自己触发，是直接调任务函数；「隔 10 分钟再试、最多 3 次」是 Core 定时机制的行为，这里只确认了任务会抛出让它重试的那个错。

## 截图自查时顺手修的

- 战法库里点删除，确认那句话把一行撑破了（文字不换行，盖住名称）：确认区改成单独一行。
- 指标选择器打开后焦点没进搜索框（第一帧是藏着量尺寸的，`autoFocus` 落不上），按 Esc 会把整个编辑抽屉关掉：改成摆好位置后把焦点送进浮层，Esc 在捕获阶段接住，只关浮层。
- 模式报告打开对比后，「各战法拆分」在 1440 宽下横向溢出：表头不换行，「样本不足」那句长说明在格子里截短、全文放悬停。样本内外表的行名不再折成两行。
- 回收区那一行「回收区」三个字被挤成两行。

## 包体积

`EChart` 多登记一个 `MarkAreaComponent`：主包 1,221,119 → 1,226,043 字节（gzip 406,409 → 407,789）；全部 JS 合计 +4,810 字节（gzip +1,089）。

## 测试

- desktop：`node --test --test-concurrency=1 test/*.test.ts` 928 例，通过 925，失败 0，跳过 3；`npm run build` 通过。新增 `desktop/test/tactics_fixes.test.ts`（时间格式化含跨日与非东八区、回撤标注、浮层放哪、对比差值、回收区、明细表），`workspace_journey.test.ts` 加一条报告页返回。
- orchestrator：`npm test` 2010 例，通过 1971，失败 0，跳过 39；`npm run typecheck` 通过。
- 浮层的焦点和 Esc 是浏览器里的行为，界面测试在 Node 里渲染首屏测不到，是用无头浏览器实测的（打开后焦点在搜索框，↓ 三次到第三项，Esc 后浮层关、抽屉还在、焦点回到按钮）。

## 页面写死、以后要跟契约走的地方

引擎线这几次提交（`94e2fac`、`336bc7b`、`a7497f9`）已经加了页面还不认识的东西。这次按要求没有跟，下面是页面里写死的、契约定稿后要一起改的位置：

| 位置 | 写死了什么 | 引擎现在多了什么 |
|---|---|---|
| `lib/tactics.ts` `IndicatorLayer` / `CatalogLayer`，`editorModel.ts` `LAYER_LABEL` | 指标层只认 market、theme、stock、account、holding | 目录里有 19 项 `intraday` 层指标；页面的选择器按层过滤，这些现在选不到 |
| `Editor.tsx` 卖点区，`editorModel.ts` | 卖点只有断板、炸板、止损、止盈、移动止损五种，并写着「跌破分时均价、题材退潮这一期不支持」 | 引擎已支持跌破分时均价、题材退潮、断板后观察、自定义卖出条件；那句说明届时要删 |
| `editorModel.ts`、`Editor.tsx` 成交 | 买入只有 T+1 开盘 / 收盘 | 盘中买点组 `buy_groups`（某一分钟满足、下一分钟开盘价成交） |
| `editorModel.ts` `HOLD_CHOICES` | 最长持有的可选档 1、2、3、5、10、20 | 契约是 1–60 的整数、最多 6 档 |
| `ModeReportView.tsx` `ACTION`，`ModeEditor.tsx`，`modeModel.ts` | 风控动作只有 no_new、clear_all、reduce_to，判定时点只有收盘后 | `sell_matched`（按持仓条件卖出）、`when: intraday` 加 `at` |
| `ModeEditor.tsx`、`modeModel.ts` | 模式里没有开仓判定 | `open_gate` |
| `modeReportModel.ts` `capitalCells` | 资金一排的字段名 | `capital.tracked`（区间结束后继续跟踪没了结的持仓） |
| `ModeBook.tsx` | 账本一次只认一天的 `sim` | 一次推进多天时的逐日 `steps`、面板真实交易日历（服务端现在仍按工作日逐天调） |
| `lib/tactics.ts` 样本状态，`Samples.tsx` 筛选标签的顺序 | counted、holding、ex_right、halted、limit_open、no_buy_data 等 | 盘中买点带来的新去向（如「盘中买点没触发」「缺分钟线」，漏斗里已经出现，页面按服务端给的 label 显示，但筛选顺序是写死的） |
| 服务端 `tactic_samples.ts` | CSV 的列和列名 | 盘中成交的时刻、分红等新字段没有进 CSV |
| `reportModel.ts` `STAT` 那一组键，`compare.ts` `STAT_UNIT` | 统计格的键和单位 | 新增统计项要两处一起加，否则不显示、也不比 |
| `README.md` 功能介绍 | 「41 个可选指标」 | 目录现在是 139 项（页面能选到的不含盘中层）。中文 README 不在这次的改动范围内，没有动；英文版没有写数量 |

## 没做的、要知道的

- 第 6 项没有等真实的 17:00 定时触发，见上。
- 截图用的机器时区是 UTC+9，所以时间旁边写的是「（UTC+9）」，正好能看出和北京时间的交易日是分开标的。
- `docs/features/README.md`、`README_en.md`（功能总览）没有加交易模式的入口，那两个文件当时有别的线在改。
