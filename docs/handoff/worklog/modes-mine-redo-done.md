# 模式重做、日志并进「我的」：网站版搬到本地（2026-12-22）

分支 `port/modes-mine-redo`，基于本地 main `8c5b6980`（v2.22.0），版本升到 2.23.0。
来源：网站版 `modes/redo`，范围 `origin/main..modes/redo`（网站 origin/main = `078c67f5`），88 个非合并提交。两个仓库不能 merge，按文件三方合并后逐处改成本机说法；每个本地提交正文写「搬自网站版 <提交号>」。

## 搬了什么

### 通用修复（各自单独一个提交）
- `ca33dd32` 盯盘逐只报价现取只给本轮用；`acb9c601` 端点表、现成结果的正文不再每个请求重读重算；`d88ed617` 原始文件环形清理和北京时间换算少申请内存；`996a836e` 快照引用的原始文件只记不同的；`d8c7f7f7` 通达信盘后包名称截在半个汉字上的日子不再整天拒收。

### 打法目录与内置模式（`acbd9628`）
- 搬自 `f01335a4`、`e31d02be`、`6023ad5f`、`b4368b84`、`1abee931`、`60a47b8f`、`f0987e8d`、`2cd0938e`、`6a6a15cb`、`62aa42e5`、`be0b3d66`、`368b7e4d`。
- `backtest/tactics/catalog.py` / `evaluate.py` / `portfolio.py`，`scripts/build_mode_catalog.py` 生成前端 `tactics/catalog/modeCatalog*.json` 和后端 `orchestrator/src/finance/tactic_catalog/modeCatalog.json`；长历史 2022-01-04 至 2026-12-21。
- 内置模式：情绪轮动第 3 版观察中；冰点首板模式五年累计 −74.1% 下线（`tactic_modes.ts` 的退役表，后端回 `mode_retired`）；乌江望月改名「收盘版」。

### 模式后端
- 搬自 `01bc4b19`、`77a22f0b`、`229b7933`、`62243731`、`6a16a0a5`、`ce3cc737`、`6f752fec`、`f03f7d8e`、`3fb14e5f`、`c2418b2f`、`4af9a0d4`、`eed8cd22`、`3365f303`、`aa9acd42`、`b61c73dd`、`be472396`、`bcbb66f8`、`a36d1bc2`、`20bdc512`、`163a5bcf`、`26caa4be`、`6e15cd74`、`38a5ff40`、`5b0c319a`、`d0fc71fe`、`f789fb18`、`57ea1914`。
- `mode_views.ts`（四个读取视图 + `my_modes` 动作）、`mode_plain.ts`（规矩大白话）、`mode_catalog.ts`、`mode_records.ts`（实跑记录只追加、哈希链，`tactics/records/<模式>.jsonl`）、`schedule.ts` 的 `mode_plan_notice`（17:50）。

### 「我的」与交易记录
- 搬自 `5e47684e`、`d109b75d`、`7a9c7bcf`、`c795e7db`、`ded40840`、`5a926189`、`1836c051`、`f4c645cc`、`60046022`、`98df9f0a`、`baa257f0`、`878eb555`、`76956d8f`、`b39d6de2`、`7de7c333`、`1991ed31`、`c15c8a3e`、`0b9eb244`、`cfcd9bed`、`73bfa335`、`33e17c93`。
- 后端：`journal/mode_check.ts`（挂了模式的买入按前一交易日计划核对）、`journal/mode_sell.ts`（视图 `mode_holdings`）、`journal_tag.mode_id`、提醒和判据改叫法。
- 前端：`pages/Reminders.tsx`（收到的 = 嵌入的 `Inbox`，我设的 = `Observations`）、`lib/reminders.ts`、`components/TradeEntry.tsx`、`MyModeLine.tsx`、`ModeSellLine.tsx`、`journal/AnalysisTab.tsx`、`AttributionPanel.tsx`、`OldModes.tsx`、`discipline.ts`、`lib/stockNames.ts`、`pages/ReviewDays.tsx`。

### 模式前端
- 搬自 `424bc26a`、`16bf5876`、`8be81fab`、`c3dae2a8`、`386b282f`、`59016285`、`5aba1617`、`55e5e51c`、`62c5c156`、`43ce7722`、`aa12fdaf`、`e6bd2ec3`、`9950fe0c`、`93a4ee24`、`15a0fa8d`。
- `desktop/src/verticals/finance/modes/`；旧工作台 `tactics/ModesRoute.tsx` 的 `AdvancedRoute` 挂在 `/modes/advanced`，高级里新建、编辑模式只留完整的规则表单（模式编辑器的「快速创建 / 完整设置」两套删掉，三步定我的模式取代快速创建；战法编辑器不动）。

## 没搬（网站专属）
- 会员与名额：`cc407312`（名额）、`lock_days` / `locked` / `open_day` 锁最近 3 个交易日、`MemberChip`、`usePlan` / `useEntitlement`、`plan_caps` / `plan_gates`、`3ce96162`（`openToFreeAccounts`）。
- 访客与登录：`a4009666`、`guestWorkspace`、公开视图、`requestGuestLogin`。
- 埋点 `9b23b11c`（`track`）、数据密钥 `3c4fe706`（`no_data_key`，本地不加密存，`UserStoreError` 不加 `no_key`）。
- 运维：`0e600a10`、`cc224d9c`、`bd39242d`（`ops modes examples`、`web/ops.ts`）。
- 文档与引导：`937ae62c`、`f4d8b37b`、`a0cbe5f4`、`8e9c1c4a`（`docs/web/*`、使用引导 `steps.ts`、`releases.ts`、帮助页）；网站 worklog `modes-redo-backend.md` 不搬（满是服务器、会员口径）。
- 顶部导航 `siteGroups`、资讯台。

## 和网站版的差别
- 我的模式本机不限个数，「再定一个」一直能点；没有锁住的形态，「今天」「战绩」一律看当天。
- 正式回测区间说明写「本机面板现有的 …」；数据都在本机数据根。
- 盘中版：网站「今天」写「盘中实时更新在后续版本」；本地保留原有的本机盘中选股（交易时段每分钟刷新，页面在前台才刷新），`IntradayMode` 加 `embedded`：嵌在模式页时不画自己的页头和分页，四组打法只在「规矩」页放。
- 事件日历放在「今日」（网站放「资讯」）；本地「市场资讯」不动。
- 「我的」页面里的说法：网站 `lib/wording.ts` 的 `pick(本地, 网站)` 一律取本地那句；「仅本机」「不进入 AI」照旧。
- 隐私：交易记录、提醒、守规矩了吗都不调 `useAiPage`；模式页只登记内置模式的规矩（公开内容）；七种 `hiddenFromAssistant` 不变，`journal_tag` 新字段 `mode_id` 随种类一起藏。

## 发版前又补的
- 搬自网站版 2.32.1–2.32.4（`1c107480`、`8ca48dab`、`5dad02de`、`cde9bfc4`）：
  - 向导连点几档「不做」或几个仓位选项都记上：分段切换在 transition 里改状态，连点时后一下拿旧状态盖掉前一下；向导各步改成给「在最新状态上怎么改」的函数（`WizardUpdate`）。估算剩不到 0.1 万写「几乎亏光，剩不到 0.1 万」。
  - 乌江望月 · 收盘版：一年回测照旧要整年分钟线；实跑账本只要从开始记账日起每个交易日都有分钟线（`tactics.ts` 的 `minuteGap`），缺哪天就停在前一天、写明等哪天的分钟行情，补齐后接着记。
  - 设了「亏多少卖」，确认屏只写换上的这条止损（保存时 `tunedTactic` 就是换掉打法原来的止损），第 3 步说明照实写「换掉打法原来的止损」。
  - 高级页、战法库和出错提示里「系统模式 / 系统示例 / 系统战法」改叫「内置」；搜索别名保留「系统模式」。「系统回测」指程序跑的标准回测，没改。
- 本地另修：盘中版嵌进模式页时，盘中选股只写「按规矩模拟，不会真实下单」，「历史统计不代表未来收益」交给页面底部的出处那一行；「战绩」页签补上出处，三个页签都一屏一遍。
- 网站 2.32.1 的运维命令退出修复（`web/ops.ts` 关协调层连接）本地没有这条命令，不搬。

## 检查
- orchestrator：`npm test` 2537 例，2517 过、0 失败、20 跳过；`npm run typecheck`、`npm run lint` 无问题；API 特征快照按本地重录（`API_CHAR_UPDATE=1`）。
- desktop：`node --test --test-concurrency=1 test/*.test.ts` 1402 例全过（含 `modes_pages_browser.test.ts` 无头浏览器那一例）；`npx tsc --noEmit` 无错；`npm run build` 通过（只有包体大于 500 kB 的老提示）。
- Python：`calc/tests backtest/tests .agents/skills/data-access/scripts/tests` 2376 例全过（`test_market_voice` 要 PATH 里有 node）；`mypy` 无问题。
- 浏览器自查（本机起服务，`VRA_SCHEDULER=off`，面板是复制来的本机数据）：模式首屏；情绪轮动「今天」写「休息（行情不符合出手条件）」并逐条说明；盘中版三个页签各一遍免责；三步向导连点四档「不做」和第 3 步两项都记上，估算写「几乎亏光，剩不到 0.1 万」，确认屏只写「跌 5% 止损」；保存后模式页「今天」给预演、「战绩」正式回测跑完、「规矩」四句；「我的」四项和提醒、交易记录、守规矩了吗；旧地址 `/inbox`、`/journal/profile`、`/journal/review`、`/journal/modes`、`/modes?view=…`、`/modes/report` 都落到新页面；高级页能打开。
