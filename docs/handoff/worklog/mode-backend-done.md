# 模式升一级：后端（今日入选、补指标、空间龙头、模式研究迁移）完成记录

日期：2026-12-04，分支 `mode-top-level`。对应 `mode-ia-proposal.md` 里需要后端补的四件事和战法详情里的「今日入选」一块。
全部是程序确定性计算，不经过模型；战法、入选结果不登记给 AI，不进台账。

## 做了什么

1. **今日入选**：按战法的盘后选股层（股票池、择时、择题材、择股、排序取前几只）在最近一个已收盘交易日选一次。
   - Python `backtest/tactics/today.py`，CLI 动作 `today`；引擎抽出 `screen()` / `ranked()`，回测的 `_select` 改用它们，行为不变。
   - 入选股票带逐条依据（股票池剔除条件「未触发」、择题材命中哪个题材、择股每条的读数）；前一交易日已入选、排在前 N 名之后、缺数据的分别列出，缺数据写明哪一条缺、为什么，不当成不满足。
   - 服务端 `tactics.ts` 动作 `today`：`{preset}` 或 `{tactic_id, version?}`，可带 `date`；预设和我的战法都能用。
   - 页面：战法详情里新加「今日入选」一块（`tactics/TodayPicks.tsx`），点「选一次」才算；股票链到 `/workbench?symbol=`，每行有「建立观察计划」（`/observations?symbol=`），底部带 `TACTIC_FOOTNOTE`。
2. **补指标**（个股盘后层，目录 139 → 144 项）：
   - `pe_ttm` 市盈率(TTM)、`pb` 市净率：腾讯行情快照，规则用到时按需取（`sources/valuation.py`）；其余日子按每股收益 / 净资产不变回推，标近似，说明写进报告。
   - `in_watchlist` 在我的自选里：服务端只读自选台账里的 6 位代码随请求带上（`tactic_watchlist.ts`），标「现在的名单，存在前视」。
   - `index_member` 指数成分：沪深300、中证A500、中证500、中证1000、中证2000、上证50、科创50、创业板指（和 candidates.ts 原 UNIVERSES 同一份），官网成分文件每天最多取一次（`sources/indexes.py`），标前视。
   - `mkt_top_lb` 是否全市场最高板（给空间龙头用）。
   - 没有加「属于我的持仓」。
3. **空间龙头预设** `space_leader`：剔除 ST；择股「是否全市场最高板：是」；成交额从大到小取前 10；次日开盘买；断板当天卖、止损 7%；默认看 1 日。示例参数。
4. **模式研究规则一次性迁移**（`orchestrator/src/finance/tactic_migrate.ts`，不依赖 mode_studio.ts）：战法页第一次读视图时发现 `<数据根>/mode-studio.json` 就迁；只迁股票池和择股，持仓范围跳过并记进 `tactics/mode-studio-migration.json`；卖出用编辑器新建战法的默认；战法 id 由原规则 id 推出，重复跑不重复建；加锁防并发；Python 校验没跑成就不改名、下次再迁；完成后源文件改名 `mode-studio.migrated-<日期>.json`。

## 改动的文件

- Python：`backtest/tactics/{today.py,extras.py}`（新）、`backtest/tactics/sources/{valuation.py,indexes.py}`（新）、`engine.py`、`report.py`、`portfolio.py`、`cli.py`、`indicators.json`、`presets.json`、`CONTRACT.md`（第 0、1、12 节和新第 14 节）
- Python 测试：`backtest/tests/test_tactics_today.py`（新）、`test_tactics_ast.py`、`test_tactics_phase3.py`
- 服务端：`orchestrator/src/finance/tactics.ts`、`tactic_modes.ts`、`tactic_watchlist.ts`（新）、`tactic_migrate.ts`（新）；测试 `orchestrator/test/tactics_today.test.ts`（新）
- 页面：`desktop/src/verticals/finance/lib/tactics.ts`（类型、`tacticsApi.today`、`TACTIC_FOOTNOTE` 挪到这里，Detail 原样再导出）、`tactics/Detail.tsx`、`tactics/TodayPicks.tsx`（新）；测试 `desktop/test/tactics_today.test.ts`（新）

## 测试

- `pytest backtest/tests/test_tactics_*.py`：121 passed（今日入选 10 例新加）；`python -m mypy`：通过。
- orchestrator `npm run typecheck` 通过；`tactics_today` + `tactics` + `tactics_modes`：64 pass。
- desktop `tactics_today`（3）、`tactics_fixes`（12）、`tactics_library`（8）、`tactics_mode_report`（5）、`tactics_editor`（11）、`tactics_modes`（16）全过。
- 本机真数据（面板到 2026-12-04）：空间龙头入选 3 只；首板 26 只符合、取前 5；带市盈率、市净率和沪深300的战法首次取腾讯行情约 15 秒，落了估值快照和成分文件，入选合理。

## 要在真实数据下确认

- 收盘后定时任务把面板补到当天后，今日入选的日期是否当天（面板没算好派生数据时会看前一天，`notes` 里有说明）。
- 腾讯行情取估值偶尔返回不全（少于一半不落盘，沿用旧快照）；北交所没有股本记录，回推只按股价。
- 中证 / 国证官网成分文件地址变动时，指数成分会退回旧缓存或缺数据，说明里会写。
- 有旧 `mode-studio.json` 的机器打开战法页后，看迁过来的战法和迁移记录是否对得上，旧地址 `?rule=` 的跳转由页面那边按记录接。
