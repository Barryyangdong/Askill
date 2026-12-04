# 盯盘第三批 · 取数与后端视图

分支 `benchmark-fupanbao`，2026-12-04。这一份给接前端的人看：每个视图怎么调、返回什么、数字是什么口径、多久刷新一次、哪些没做到。

**类型以 `desktop/src/verticals/finance/shortline/watchTypes.ts` 文件末尾追加的那一段为准**（从后端各文件的导出逐字抄的，约 340 行）。下面只写怎么调、口径和要留意的地方，不重复抄字段。

所有视图走现成的 `GET /view/<id>` 和 `POST /view/<id>`。出错一律 HTTP 400，`{ error: { code, message } }`。
每一块读数都是 `BoardBlock<T> = { data, reason, as_of, stale }`：`data` 为空时 `reason` 写原因，页面照着显示，**不要画成 0**；取到过再失败时 `data` 是上一份、`stale = true`、`reason` 写这次为什么没取到。

## 0. 新增的取数端点（197 个端点里的 4 个新的 + 1 个改动）

| 端点 | 取什么 | 源站 |
|---|---|---|
| `tx_board_rank` | 板块榜：申万一级 31 个、申万二级 124 个、概念约 810 个；涨跌幅、成交额、主力净流入 / 流入 / 流出（万元）、流通市值、成分股数、领涨股 | 腾讯 `proxy.finance.qq.com` rank/pt/getRank |
| `tx_board_members` | 成分股（一次最多 40 个板块）：代码、名称、现价、涨跌幅、流通市值、总市值 | 腾讯 rank/hs/getBoardRankList |
| `tx_board_series` | 板块指数或个股（一次最多 12 个）的当日分时、日线（最多 640 根）、当日逐分钟主力净流入（元，累计） | 腾讯 minute/query、newfqkline/get、fundflow/hsfundtab |
| `tx_auction_open` | 一批票（最多 60 只）当天 09:25 的竞价成交：价、量（手）、额（元） | 腾讯逐笔第一笔 |
| `cn_market_quotes`（改） | 全市场扫描报价多带：跌停价、流通市值、成交量；行情时间在 09:15–09:29 时另带匹配量、未匹配买量 / 卖量 | 腾讯报价 |

两点实测到的源站脾气，已经处理：
- 分时和日线挂在三个主机上（`web.ifzq.gtimg.cn`、`ifzq.gtimg.cn`、`proxy.finance.qq.com/ifzqgtimg`）。第一个连续请求多了会被风控拦下（回 501 跳转页，实测一百多次请求后出现），端点里按顺序换主机重试。
- `fqkline/get` 对板块代码只回当天一根日线，改用 `newfqkline/get`（板块和个股都回满）。

没用上的来源：东财 push2 的板块、成分股、板块资金流在这台机器上一直 502（现成的 `em_board_fund_flow` 也失败），所以主源定腾讯，东财留作可切换的备源；新浪概念板块是它自己的分类（229 个），和题材名单对不上号，只能当资金流的备源。

## 1. 题材名单与题材榜（`shortline_watch_themes` 的 `universe`、`themes`）

- **两级**：一级 = 申万一级行业；二级 = 申万二级行业 + 概念板块里滤掉属性 / 风格类的。滤法：名字含「融资融券、沪股通、MSCI、破净、次新、红利……」这类词（约 80 个，见 `watch_config.ts` 的 `concept_name_deny`），或成分股多于 500 只、少于 4 只。二级归到成分股重合只数最多的一级行业；重合不到三成的标 `cross: true`（跨行业）。
- **名单每天收盘后取一遍**（约 830 个板块的成分股，30 个一批、两批并行，实测 103 秒），落盘 `.local/snapshots/theme_universe-<日期>.json`，留 260 份。盘中用上一交易日的那份；收盘后还没取到新的时 `universe.stale = true`。成分股取到不足八成不落盘，留着上一份。收盘任务（`close_fetch.ts`）和打开页面都会带动它。
- **题材榜盘中用全市场扫描聚合**（扫描约 30 秒一轮，不另外发请求）：
  - 加权涨跌幅 `pct` = Σ(流通市值 × 涨跌幅) ÷ Σ流通市值，只算有当日报价的成分股；一只都没有流通市值时退成等权，`weighting` 标 `"equal"`。
  - 涨停 / 跌停家数 = 现价在涨停价 / 跌停价上的只数（是「此刻在涨停价上」，不等于封死）。
  - `up_ratio` = 上涨家数 ÷ 有当日报价的成分股数。`members` 是名单里的只数，`priced` 是有报价的只数。
  - `highest` = 今日涨停成分股里的最高连板（涨停池没取到时是 0，`notes` 里会写）。
- 返回里 `level1` 全给，`level2` 按涨停家数排、默认给前 300 个（`themes_limit` 可调，0 = 全给；`total.level2` 是总数，`truncated` 标有没有截）。
- 实测（2026-12-03 收盘）：31 个一级、827 个二级（124 个申万二级 + 703 个概念），5225 只票；基础化工 413 只成分股、涨停 34、跌停 1、加权 +1.54%、上涨占比 81.84%。

## 2. 题材成分股（`POST {action:"detail", kind:"theme", code}`）

返回 `ThemeDetail`：`members.ranked`（有地位的）和 `members.others`（其他）两组。

- 事实标签 `facts` 四条：题材内最高板、近 10 日涨停次数题材内最多、今日首封最早、今日涨幅第一。
- 简称 `roles` 按固定规则映射：今日涨停的成分股按「连板数高的在前、同高度首封早的在前」排，第 1 个是龙一、第 2 个是龙二；今日涨幅第一且不是龙一的是领涨。一只涨停都没有的题材没有龙一、龙二。
- 每行：现价、涨幅、总市值（名单快照里的总市值按现价折算，是估算）、流通市值、成交额、是否在涨停 / 跌停价、连板数、首封时间、近 10 日涨停次数。
- 同一次返回里还有这个题材的分时、日 K、逐分钟主力净流入、近 10 日逐日等级历史（见第 5 节）。

## 3. 题材资金流向（`flow`）

- 净流入榜 `net_in`、净流出榜 `net_out`、成交额榜 `amount`（各前 20，`flow.top` 可调），只列进了题材名单的二级题材。
- 分钟序列 `series`：净流入、净流出各前 5 个题材的逐分钟主力净流入（当日累计，元），`series.points[代码]`。60 秒取一次。
- **数据源可切**：`flow_source` = `tencent`（默认）/ `eastmoney` / `sina`。每个源的口径在 `flow.sources[].basis` 和当前的 `flow.basis` 里写明：
  - 腾讯：主力 = 超大单 + 大单（逐笔里单笔 ≥ 20 万元或 ≥ 6 万股），净额 = 主力流入 − 主力流出。
  - 东财：主力净额 = 超大单净额 + 大单净额。这台机器上取不到（502），切过去会看到原因。
  - 新浪：净额 = 流入 − 流出，不分大小单。
  - 东财和新浪的板块是它们自己的分类，行里 `level` 是 null、`code` 不是题材代码；它们也不给数据日期（`date` 是 null）、没有分钟序列（`series_reason` 写明）。
- 刷新：盘中 30 秒；午休和休市拉长到几分钟。

## 4. 竞价榜（`auction`）

- 09:15–09:25：`stage: "matching"`，按虚拟匹配额（匹配价 × 匹配量 × 100）排前 50，带匹配量、没匹配上的买量 / 卖量（手）。
- 09:25–09:30：`stage: "fixed"`，按竞价成交额排前 50，**定格落盘** `.local/shortline/auction/<日期>.json`，之后一直返回这一份。
- **腾讯五档没有委买额**，所以榜按竞价成交额排，`basis` 和 `notes` 里写明了。
- 09:25 那会儿程序没开：收盘后按候选名单（当日成交额前 240 + 涨停股，不含北交所）从逐笔第一笔补算一次，`rebuilt: true`，`basis` 写明「候选之外的票没算」。逐笔只有当天的，过了当天补不了，那时 `reason` 写明。
- 实测（12-03，补算）：常山北明竞价成交 14.6 亿元、65.4 万手；神州数码 2.70 亿元。
- 撮合前那一段（匹配量字段）只在真实竞价时段才有数据，写这份文档时是凌晨，**只有单测、没有实盘验证过**。

## 5. 分时与日 K（`POST {action:"detail", …}`）

- 个股：`kind:"stock", code:"300308"` → 分时（价、涨幅、均价线）、日 K（前复权，120 根）、逐分钟主力净流入、所属题材和各自的等级。
- 题材：`kind:"theme", code:"pt…"` → 分时、日 K、逐分钟主力净流入。
  - 题材分时有两个来源，`minute.source` 写明是哪个：本机每分钟按成分股流通市值加权聚合的（落盘 `.local/shortline/theme-minutes/<日期>.json`，攒够 30 个点才用），否则是腾讯板块指数的分时（腾讯自己编的指数，不是成分股加权）。
  - 日 K 只有腾讯板块指数这一个来源。
- 这个动作会等取数（一次请求，约 1 秒），不是后台缓存的；取不到时三条线各自写原因。

## 6. 实时题材天梯（`ladder`）

- 等级 1–5 档，从高到低逐档看「涨停家数达标 且（最高连板达标 或 持续天数达标）」：
  5 档主线（≥ 8 只，且最高 ≥ 3 板或持续 ≥ 3 天）、4 档强势（≥ 5，2 板或 2 天）、3 档活跃（≥ 3，1 板或 1 天）、2 档零星（≥ 1）、1 档沉寂。持续天数 = 连续多少个交易日涨停家数 ≥ 2。全部可在配置里改（第 15 节）。
- `rows[].history` 和 `dates` 对齐，每格 `[等级, 涨停家数, 最高连板]`，近 10 个交易日；`today` 是当日实时等级，`change` 是相对上一交易日的升降。只列近期或今日到过 3 档的二级题材，最多 80 个。
- 历史从哪来：本机收盘记录 `.local/shortline/theme-days/<日期>.json`（每天收盘后记一份全市场的涨跌停、连板数、涨跌幅、首封时间）优先，没有的日子读回测面板 `.local/tactics/panel/`。
- **历史是按今天这份成分股名单回算的**（历史上的名单没有逐日留存），和当时实际看到的会有出入；`notes` 里写了，页面要显示这句。

## 7. 龙头模式（`dragon`）

- `prev`：上一交易日的龙头池——那天的主线题材和最强题材（最多 8 个），各自的龙一、龙二、领涨，带当日涨幅和今天此刻的涨幅。
- `today.themes`：今日主线题材（等级 ≥ 4 档；一个都没有时取涨停家数最多的前 3 个）的实时龙头 `leaders` 和涨停梯队 `tiers`（按连板数从高到低）。
- `new_entry / entered_at`：盘中才进入涨停家数前 5 的题材（09:35 之前就在的不算）。

## 8. 今日风向标 / 大盘风向标（`vane`）

- `strongest`：二级题材里按涨停家数排一个名次、按加权涨跌幅排一个名次，两个名次相加最小的前 5 个。
- `divergent`：昨日最强的那几个题材里，分歧度 = min(上涨家数, 下跌家数) ÷ 有报价家数，≥ 0.3 的前 3 个；没有时 `divergent_reason` 写原因。
- `market.indices`：上证、深成、创业板指、科创 50、沪深 300、北证 50（15 秒一次）；`market.weights`：流通市值最大的 8 个一级行业。
- 「昨日风向标」是上一批做的，在 `shortline_watch_board` 的 `vane` 里，没动。

## 9. 开仓管理读数（`gate`）

全部是按固定规则算出的读数和判定，**不带操作措辞**；规则和阈值都能在配置里改。

**公式和回测战法的开仓判定是同一套**（2026-12-04 对齐）：照 `backtest/tactics/gate.py` 的 `evaluate`（契约 `backtest/tactics/CONTRACT.md` 第 9 节）逐条移到 `open_gate.ts` 的 `gateRead`，读数名也用同一套。两边各有一条测试读同一份夹具 `backtest/tests/fixtures/open_gate_parity.json`（`backtest/tests/test_open_gate_parity.py`、`orchestrator/test/shortline_open_gate_parity.test.ts`），改公式要两边一起改。

**情绪指数（0–100）** `read.score` = 六项打分的加权平均。每项把读数线性映射到 0–100（`lo` 记 0 分、`hi` 记 100 分，`lo` 大于 `hi` 表示越小越好，超出截断）：

| 项 | 读数（盯盘这边按「此刻」算） | 权重 | lo | hi |
|---|---|---|---|---|
| `zt_count` | 此刻在涨停价上的家数（不含 ST） | 20 | 20 | 100 |
| `zb_rate` | 炸板率 % = 今天摸过涨停价、此刻不在涨停价的 ÷（它 + 涨停家数），不含 ST | 15 | 50 | 15 |
| `promote_rate` | 连板晋级率 % = 昨日涨停股（不含 ST）里此刻仍在涨停价的占比 | 15 | 10 | 50 |
| `zt_premium` | 昨日涨停溢价 % = 昨日涨停股（不含 ST）今日涨跌幅的中位数 | 20 | −3 | 4 |
| `up_ratio` | 全市场上涨家数占比 % | 15 | 20 | 75 |
| `dt_count` | 此刻在跌停价上的家数（含 ST） | 15 | 30 | 2 |

- 取不到的项不参与打分（`note` 写明），只在取到的权重里平均；能算的权重不到一半就不出分数（`reason` 写明）。`coverage` 是能算的权重占比。
- **五档** `band / band_label`：< 20 冰点、20–40 低迷、40–60 中性、60–80 活跃、≥ 80 高潮。
- **多空日** `read.day`：五条判据（上证涨跌幅 ≥ 0、上涨占比 ≥ 50、昨日涨停溢价 ≥ 0、炸板率 ≤ 35、连板晋级率 ≥ 25），`criteria[]` 每条给 `met`（取不到是 null）。满足 ≥ 4 条 `long` 多头日；满足的加不知道的 ≤ 1 条 `short` 空头日；缺的判据足以改变结论时 `verdict` 是 null；其余 `neutral` 中性日。
- **开仓打分（0–100）** `read.open.score`：情绪指数（0→100，权重 40）、连板晋级率（10→50，15）、昨日涨停溢价（−3→4，15）、主线题材涨停家数 `main_zt_count`（3→10，15）、上证距 20 日均线 `sh_ma20_dist`（−3→3，15）；明细在 `read.open.items`。主线题材 = 涨停家数到 3 只的二级题材里涨停最多的。20 日均线要回测面板里有前 19 个交易日的上证收盘，凑不齐这一项不参与（`notes` 写明）。
- **绝对规则** `read.rules`（每条给当前值、阈值、命没命中；取不到时 `hit` 是 null；布尔读数的 `value` 是 1 / 0）：主线题材跌停 `main_dt_count` ≥ 2；龙头跌停 `leader_dt_count` ≥ 2（上一交易日龙头池各题材的龙一和最高板的票，今天在跌停价的只数）；昨日最高板今日跌停 `prev_top_dt`。命中任意一条 `read.blocked = true`、`read.blocked_text` 写哪条。
- **风险档** `read.open.risk / risk_label`：绝对规则触发 = 高；否则开仓打分 ≥ 65 低、≤ 35 高、其间中。
- `read.verdict`：触发绝对规则是 `blocked`，否则同 `read.day.verdict`；`verdict_label` 是「多头日 / 空头日 / 中性日 / 绝对规则触发 / 读数不够，不判定」。`read.statement` 是那句「不构成投资建议」，页面要原样显示。
- **10:30 / 14:30 定格** `morning` / `closing`：到点后第一次算出读数就定格落盘 `.local/shortline/gate/<日期>.json`，之后不跟着变；晚于目标时刻 3 分钟以上的标 `late: true`。那一刻程序没开就没有定格，`*_reason` 写明，**不拿后来的读数补**。
- 判据另给：`breadth`（全市场广度）、`strongest`（最强题材的涨幅和相对日内高点的回落）、`divergent`、`prev_limit_up`（昨日涨停股今天的平均涨跌幅、中位数 `median_pct`、仍在涨停价的占比 `promote_rate`、下跌占比、平均回落）、`mainline`。
- 配置 `gate`：`items`（情绪指数打分项）、`bands / band_labels`、`criteria`（`{ind, op, value}`）、`long_min / short_max`（**是满足几条判据，不是分数**；对不上判据条数的旧值自动退回默认）、`score_items`、`rules`、`risk_low_min / risk_high_max`、`morning_at / closing_at`。
- 和回测面板的差别只在读数的时点：盯盘按此刻的价格判涨停、跌停、炸板，回测面板按收盘；收盘后两边才对得上。主线题材、龙头名单用的是盯盘这边的题材名单，和回测面板的题材表不是同一份。
- 对齐之前（七项打分、按分数判多空）的实测数不再适用；新公式还没有拿 12-03 的真实收盘数据跑过。

## 10. 持仓管理读数（`shortline_watch_positions`）

**只在本机计算和显示。** 返回里带 `local_only: true` 和一句 `privacy`，页面不得把这个视图的任何内容放进给 AI 的上下文。

- 这个视图不登记成 AI 工具、不进 MCP、不进聊天上下文，不落盘、不进回放帧。测试 `shortline_watch_themes.test.ts` 守着：助手、MCP、对话、页面上下文这些源码不引用这个模块，也不能按名字跑视图。
- `GET` 读手上的；`POST {action:"poll"}` 先带动一轮题材读数再算。
- 每只：所属题材（所在二级题材里等级最高的那个）、健康分、状态标签、市值、当日盈亏、占持仓市值的比例。
- **健康分** = 50 起步，加减：当日涨跌幅 × 3（封顶 ±20）；现价在分时均价上方 +8 / 下方 −8；低于开盘价 −5；在涨停价 +10 / 跌停价 −20；所属题材（等级 − 3）× 4；所属题材每只跌停 −5（最多 −15）；所属题材加权涨跌幅 × 2（封顶 ±10）。封在 0–100。`health.parts` 列出每一项加减了多少。
- 状态标签只陈述事实（站上 / 跌破分时均价、跌破开盘价、此刻在涨停价、所属题材今日跌停 N 只……）。
- 汇总 `summary`：持仓市值合计、当日盈亏、平均健康分、按题材的占比。**这里没有账户总资产，占比是占持仓市值的比例，不是占总资产的仓位**（`notes` 里写了）。

## 11. 回放（`shortline_watch_replay`）

- `GET` → 有帧的日子、每个面板支不支持回放和不支持的原因（`panels`）。
- `GET ?date=YYYY-MM-DD` → 那天有哪些帧（`times`）。
- `GET ?date=…&time=HH:MM` → 不晚于那一分钟的最近一帧 `frame`，另带那一刻之前的个股异动 `alerts`、盯盘事件 `events`、当天定格的竞价榜 `auction`。
- `POST {action:"backfill"}` → 用分钟线和涨停池首封时间回填最近一个交易日（约 1 分钟，150 次左右请求）。

**帧怎么来**：交易时段每分钟落一帧到 `.local/shortline/replay/<日期>.jsonl`（一行一帧，同一分钟先到的留下），留近 20 个有帧的交易日；换日后前一天的压成 `.jsonl.gz`。带完整读数的帧大小是按字段估的（一帧 50–80 KB、一天约 15 MB、压完约 2 MB），没有实测过；回填的精简帧实测一天 3.6 MB。由负责落盘的那个进程写（持续监测在后台进程跑时是后台进程，否则是 API 进程）；盯盘页开着就会带动。

**每个面板从帧里读哪些字段**：

| 面板 | 帧字段 | 说明 |
|---|---|---|
| 行情池 | `pool.watch` / `pool.holdings` | 每只：代码、名称、现价、涨幅、是否在涨跌停价。**含「持有哪几只」，不带股数成本；只在本机，不进 AI** |
| 异动 | 视图返回的 `alerts`（不在帧里） | 当天异动记录里这一分钟之前的，新的在前，最多 200 条，形状同实时的 `WatchAlert` |
| 连板天梯 | `board_ladder.levels[].stocks[]` | 连板数、标签、首封时间、炸板次数、题材标签、现价、涨幅、是否在涨跌停价 |
| 昨日梯队（第四批新增） | `cohort.rows[]`（`cohort.sample_date` = 上一交易日） | 上一交易日涨停股的连板数、标签、题材标签、此刻的现价、涨幅、是否在涨停价（没报价时三项都是 `null`）；上一交易日的天梯没取到时 `cohort` 是 `null`。实时连板天梯、昨日梯队、竞价最强三个面板回放用它。取哪一天见 `watch_themes.ts` 的 `prevLadderDay`：今天这一场涨停池写的上一交易日优先，涨停池还没到时用历史面板早于今天的最后一天 |
| 涨跌分布与量能 | `board.breadth` | 和实时 `shortline_watch_board` 的 `breadth.data` 同形状（分布 11 档 + 量能推算） |
| 题材涨停 | `board.themes` | 同实时 `themes.data`（每栏带个股） |
| 综合排名 | `board.ranks` | 同实时 `ranks.data`；全市场每个榜留前 20，其余分组留前 10 |
| 昨日风向标 | `board.vane` | 同实时 `vane.data` |
| 大盘情绪 | `indices`、`breadth` | 六个指数；上涨 / 下跌 / 平、涨停 / 跌停家数、成交额 |
| 全部题材 | `themes[]` | 全部一级 + 最热的 40 个二级 + 涨幅前后各 10：涨幅、涨停 / 跌停家数、上涨占比、等级、成交额 |
| 题材资金流向 | `flow.net_in` / `net_out` | 各前 10 |
| 实时题材天梯 | `themes[].grade` | 逐日历史不随回放时间变，用实时视图 `ladder.rows[].history` |
| 龙头模式 | `dragon_today` | 同实时 `dragon.data`；`dragon` 是精简版 |
| 今日 / 大盘风向标 | `vane_today` | 同实时 `vane.data`；`vane` 是精简版 |
| 开仓管理 | `gate_read` | 完整的打分明细和绝对规则；`gate` 是精简版（分数、档、判定） |
| 竞价榜 | 视图返回的 `auction`（不在帧里） | 当天定格的那一份 |
| 语音事件 | 视图返回的 `events`（不在帧里） | 这一分钟之前的公共事件；持仓那一类只在内存里，回放没有 |
| 题材成分股 | 不支持 | 成分股逐只的报价不留帧（一帧要存五千多只） |
| 分时 / 日 K | 不支持 | 不进帧；回放时用实时接口取当天整条线，页面按回放时刻截断 |
| 持仓管理 | 不支持 | 持仓只在本机实时计算，不落帧 |

- 帧分两层：精简读数（`indices / breadth / themes / theme_limits / ranks / flow / gate / vane / dragon`，前端 `MinuteFrame` 已经在解析）和能让面板原样重画的完整读数（`board / board_ladder / pool / gate_read / vane_today / dragon_today`，这次新加的键）。
- **回填的帧只有精简读数**，`rebuilt: true`，`approx` 写明哪些是近似：题材涨跌幅是腾讯板块指数的分时；涨停家数按收盘涨停池的首封时间累计（盘中炸板、收盘没封住的不在内）；涨跌分布、综合排名、开仓读数没有（null）。已经有的帧不覆盖。
- 实测：回填 12-03 得 243 帧（09:25、09:30–11:30、13:00–15:00），71 个题材、88 只涨停股。**盘中实录的帧（带完整读数的那种）还没有在真实行情下跑过**，只有单测。

## 12. 语音其余规则的事件源（盯盘轮询返回里的 `events`）

`POST /view/shortline_watch {action:"poll"}` 的返回多了 `events: WatchEvent[]`（新的在前，最多 100 条），和原有的 `alerts` 并列。

| `kind` | 什么时候记一条 |
|---|---|
| `vane_limit` | 风向标个股（昨日 / 今日最强题材里有地位的票）此刻到了涨停价或跌停价 |
| `market` | 指数 3 分钟内涨跌 ≥ 0.4%；全市场涨停家数 3 分钟内增加 ≥ 10 家、跌停增加 ≥ 5 家 |
| `grade` | 题材等级升降（升降前后有一边到了 3 档才记） |
| `new_theme` | 题材盘中第一次进入涨停家数前 5 且至少 3 只涨停（09:35 之前已经在的不记） |
| `position` | 持仓的状态标签多了一条；带 `personal: true`，只在进程内存里，不落盘、不进 AI |

- 形状 `{ id, ts, at, kind, title, msg, code?, theme?, personal? }`；`msg` 是程序拼好的一句话，写的是已经发生的事。`id` = 去重键 + `|HH:MM`，同一件事 5 分钟内不重复记。
- 公共事件落盘 `.local/shortline/watch-events/<日期>.jsonl`。程序刚启动的第一轮只记下当时的状态、不出事件。
- 持仓事件只有在页面轮询 `shortline_watch_positions` 时才会产生（那个视图不轮询就没有）。
- 事件靠题材读数那一轮带出来：盯盘轮询会顺带推一轮（不等它），所以题材面板没开着也有事件；事件比触发它的那一轮扫描晚一次轮询出现。
- 阈值都在配置的 `events` 和 `vane` 里。**这五类只有单测，没有在真实行情下响过。**

## 13. 封盘（`shortline_watch_lock`）

判定在服务端做。`GET` 返回 `LockView`：

- `state`：`locked`、`source`（`schedule` 时段 / `lunch` 午休 / `temp` 临时）、`until`（ISO）、`until_hm`（北京时间）、`reason`（一句话，封着或没封都有）、`pages`（此刻哪些形态要遮）、`unlocked_until`、`trading_day`、`trading_day_basis`。
- `config`：`enabled`、`windows`（多段 `{start, end}`，HH:MM，最多 6 段）、`lunch_locked`（午休 11:30–13:00 照不照封；false 时即使时段盖住了午休也不封）、`trading_days_only`、`pages`（`board` 看板 / `feed` 信息流 / `immersive` 全屏看板）。默认：关；09:00–11:30、13:00–15:00；午休照封；三种形态都遮。
- `temp`、`records`（新的在前，留 500 条）、`unlock_phrase`（`我确认解锁`）、`unlock_reason_min`（4）。

动作（`POST`，都返回新的 `LockView`，都进记录）：

| 请求体 | 做什么 |
|---|---|
| `{action:"config", config}` | 改配置。封盘中不能改（要先强制解锁） |
| `{action:"lock", minutes, reason?}` | 临时封盘 1–480 分钟（30 分钟、1 小时就传 30、60） |
| `{action:"lock", until:"close", reason?}` | 临时封盘到今天 15:00 |
| `{action:"unlock", confirm, reason}` | 强制解锁：`confirm` 要一字不差等于 `unlock_phrase`，`reason` 至少 4 个字 |

- 临时封盘不看配置和休市，三种形态都遮。
- 强制解锁**只解到当前这一段结束**（连着封的时段和照封的午休算一段），下一段照封；临时封盘是直接取消，如果此时正落在时段封盘里，这一段也一起解开。
- 交易日：看交易日历（盯盘共用的那份 baostock 日历，取到一次按天缓存）；没有当天的缓存时封盘视图自己去取一次（最多等 8 秒，没取到 1 分钟内不再问）。实在取不到才按周一到周五估：`trading_day_basis` 标 `weekday`，`trading_day_note` 和封着时的 `reason` 里都写明「节假日可能被当成交易日」。周末不问日历，直接不封。
- 和前端本机版的差别，接的时候要改：前端是一个起止时间（分钟数）、解锁后当天不再封、判定在前端；服务端是多段 HH:MM、只解当前一段、判定在服务端。前端 `LockDoc` 的 `start / end / lunch / pages` 对到 `windows / lunch_locked / pages`，`temp`、`unlockedDay`、`log` 不用再自己存，读 `state`、`temp`、`records`。

## 14. 盯盘模版（`shortline_watch_layouts`）

一套模版 = `{ id, name, version, updated_at, builtin, doc }`。**`doc` 是页面的整份版面文档，服务端原样存取**：`doc.items`（面板清单，每项的网格位置、联动编号、设置）、`doc.links`（各联动编号当前选中的个股与题材）、以及页面以后加的任何键。服务端不解析面板内部的设置，只校验：`doc` 是对象；`doc.items` 是数组、最多 80 项，每项有非空的 `panel` 和不小于 0 的 `x / y / w / h`；`doc.links` 有的话是对象；整份不超过 256 KB。面板认不认识、联动编号合不合法由页面自己管。

| 调用 | 做什么 |
|---|---|
| `GET` | 列出全部：`{ schema: 2, cols: 24, default_id, layouts, limits }`，每套带自己的 `doc` |
| `GET ?id=` | 取一套：`{ layout, is_default }` |
| `POST {action:"save", id?, name, doc, version?}` | 整份写。`id` 已存在 = 改，必须带和服务端一致的 `version`，否则报 `conflict`；`id` 不存在或不给 = 新建（页面可以自己带 id，1–40 位字母数字 `-` `_`） |
| `POST {action:"delete", id}` | 删。删的是默认那套时默认回到内置 |
| `POST {action:"set_default", id}` | 设为默认 |
| `POST {action:"copy_builtin", name?}` | 把内置默认复制成一套用户模版 |
| `POST {action:"reset"}` | 删掉全部用户模版，默认回到内置 |

- 内置默认模版 `id = "builtin"`，不能改、不能删。它的 `doc.items` 和前端 `templates.ts` 的 `DEFAULT_PLACES` 是同一份排法（18 个面板，`link: 0`）。**这是抄过来的两份**，前端改了默认排法要同步改 `watch_store.ts` 的 `BUILTIN_PLACES`，否则「从内置默认复制」出来的和页面看到的默认不一样。
- 用户模版最多 20 套，名字 1–30 个字。存在 `.local/shortline/watch-layouts.json`。
- 和前端本机版的差别：前端的默认模版可以改、`TemplateDoc` 是「所有模版一份文档」；服务端是一套一条、内置默认不可改。前端的每个 `BoardTemplate` 的 `{ items, links }` 放进 `doc`，`id / name / updatedAt` 对到外层。

## 14.1 自选题材（`shortline_watch_picks`，第四批新增）

盯盘「自选题材」「题材全览」两个面板共用的一份题材清单，存在 `.local/shortline/watch-picks.json`（权限 600）。

| 调用 | 做什么 |
|---|---|
| `GET` | `{ themes: [{ code, name }], version, updated_at, limits: { themes: 40 } }`；没存过是空清单、`version: 0` |
| `POST {action:"save", themes, version}` | 整份写，顺序就是显示顺序。`version` 和服务端不一致（含没带）报 `conflict`；成功后 `version + 1` |

- 最多 40 个；`code` 是 1–24 位字母、数字、`.`、`_`、`-`，`name` 去空白后 1–30 个字；有一项不合规整份拒绝（`bad_request`）；重复的代码只留第一个。
- 只存题材代码和当时的名字，不带任何读数；读数由页面拿 `shortline_watch_themes` 的题材榜对上。

## 14.2 一批个股的读数（`shortline_watch_themes` 的 `POST {action:"stocks", codes}`，第四批新增）

自选股面板用。`codes` 是最多 200 个六位代码（有一个不是六位数字、或超过 200 个，整批 `bad_request`；重复的只算一次）。返回 `{ quote_day, as_of, rows, reason, notes }`，
每行 `{ code, name, price, pct, amount_yuan, float_cap_yuan, total_cap_yuan, limit, theme, other_themes }`：

- 都取自最近一轮全市场扫描和题材名单，不另外取数；还没算过题材读数时 `rows` 是空的、`reason` 写原因。
- 没有今日报价的票（停牌、没扫到）`price / pct / amount_yuan / limit` 是 `null`，不是 0；`notes` 里写有几只。
- `total_cap_yuan` 是名单快照里的总市值按现价折算的估算；`theme` 的挑法和持仓管理同一个函数（`theme_calc.ts` 的 `mainThemeOf`：二级题材里等级最高的，并列看涨停家数、再看加权涨幅；没有二级用一级）。
- 只收代码，不读台账，不带股数、成本。

## 15. 规则与阈值（`shortline_watch_config`）

`GET` 返回 `{ config, defaults, customized }`；`POST {action:"save", config}` 存（只认默认值里有的键和对得上的类型，写错的忽略）、`{action:"reset"}` 恢复默认。存在 `.local/shortline/watch-config.json`，改完下一轮生效；已经定格落盘的读数不回头重算。覆盖：题材名单过滤、等级规则、地位、风向标、开仓读数、健康分、事件阈值、资金流榜长度、竞价榜长度、回放保留天数。

## 16. 涨停股逐分钟封单金额（给战法回测攒数据）

盘中（09:30–15:00）每分钟把涨停池里每只票的封单金额记一行，文件 `.local/shortline/seal-minutes/<日期>.jsonl`，追加写、不清理旧文件：

```json
{"t":"10:31","at":"2026-12-04T02:31:05.000Z","pool_date":"2026-12-04","n":63,"rows":[["000158",320000000,6,"092500","101500",1], …]}
```

`rows` 每项 = `[代码, 封单金额(元) 或 null, 连板数, 首封 HHMMSS 或 null, 最后封板 HHMMSS 或 null, 炸板次数]`。

- 数据来自东财涨停池（盯盘本来就在轮询它，没有多发请求）。只记那一分钟还在涨停池里的票：开板掉出去的那一分钟没有它。封单金额源站没给时是 null，不写 0。
- 一分钟一行，先到的留下。程序没开着的分钟没有行。
- 由负责落盘的进程写，和回放帧一样要盯盘页开着或持续监测在跑。
- **从这一版开始攒，之前的日子没有。只有单测，没有在真实盘中写过。**

## 17. 刷新间隔一览

| 读数 | 盘中 | 来源 |
|---|---|---|
| 题材榜、等级、龙头、风向标、开仓读数 | 跟全市场扫描，约 30 秒 | 本机聚合 |
| 板块资金流榜 | 30 秒 | `tx_board_rank` |
| 板块分钟资金流（10 个题材） | 60 秒 | `tx_board_series` |
| 指数 | 15 秒 | `tx_quotes_batch` |
| 备用资金流源 | 60 秒（切过去才取） | `em_board_fund_flow` / `sina_board_flow` |
| 回放帧、题材分时、封单金额 | 每分钟一次落盘 | 本机 |
| 题材名单 | 每天收盘后一次 | `tx_board_rank` + `tx_board_members` |

页面轮询 `shortline_watch_themes` 用返回的 `poll_ms`（盘中 15 秒，有哪块第一次还在取时 2 秒）。`parts` 可以只要用到的块，少算少传。

## 18. 本机文件

都在 `.local/`（私有，不提交）：`snapshots/theme_universe-<日期>.json`、`shortline/theme-days/`、`shortline/theme-minutes/`、`shortline/gate/`、`shortline/auction/`、`shortline/replay/`、`shortline/watch-events/`、`shortline/seal-minutes/`、`shortline/watch-lock.json`、`shortline/watch-layouts.json`、`shortline/watch-config.json`。

## 19. 没做到的、要留意的

- **盘中才有的行为都没有在真实行情下跑过**（这一批是在收盘后和凌晨做的）：竞价撮合前的匹配量榜、10:30 / 14:30 定格、题材分时的本机聚合、五类事件、实录的回放帧、封单金额落盘。这些只有单测。下一个交易日开着盯盘页跑一天，逐项核对。
- 东财的板块资金流在这台机器上取不到（502），备源里实际能用的只有新浪。
- 竞价榜没有委买额（腾讯五档不给），北交所不在补算范围内（腾讯逐笔对北交所是空的）。
- 题材天梯的历史按今天的名单回算，是近似。
- 开仓读数的公式已和 `backtest/tactics` 的 `open_gate` 对齐成同一套（见第 9 节），有共用夹具守着。
- 封盘的交易日判定已改成主动取交易日历（第 13 节）；只有日历源站取不到时才按星期几估，并在返回里写明。
- 内置默认模版的排法是从前端抄的一份，两边要手工保持一致。
- 实录回放帧的体积是估的（见第 11 节），跑一天后看实际大小；嫌大可以把配置里的 `replay.keep_days` 调小。
- 概念板块的过滤词表是人工定的，可能把个别真题材滤掉或漏掉个别属性板块；名单文件里的 `excluded` 列出了被滤掉的每个板块和原因（12-03 是 106 个），可以对着调。
