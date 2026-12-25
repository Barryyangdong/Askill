# 战法契约（战法 + 模式 + 开仓读数）

「战法」是用户配置的一条买卖规则；「模式」是几条战法加仓位、名额、风控合成的一个虚拟账户（第 7、8 节）。
规则由程序确定性回测，不经模型；模型拿不到也改不了这里的任何数字。
前端和 Node 侧按本文件对接。字段以本文件和 `indicators.json` 为准，两者冲突时以代码为准并请改文档。

- 入口：`python -m backtest.tactics.cli`（stdin 一份 JSON 请求，stdout 一份 JSON 结果）
- 指标目录：`backtest/tactics/indicators.json`
- 预设战法：`backtest/tactics/presets.json`
- 做不了或只能做一部分的指标：`backtest/tactics/not_in_phase1.json`（也见本文第 5 节）
- 旁路数据（股本与分红、龙虎榜、分钟线、题材成分、交易日历）：`<数据根>/tactics/side/`，回补入口 `python -m backtest.tactics.sources.backfill`（第 12 节）
- **最近一次契约变化集中列在第 13 节**，服务端和页面对接先看那一节
- 面板：`<数据根>/tactics/panel/<年>/<日期>.json.gz` 与 `meta.json`。数据根 = 环境变量 `VRA_DATA_ROOT`，否则仓库下 `.local/`
- 列式面板：`<数据根>/tactics/panel-columnar/`（`columnar.py`）。引擎只读这一种形式：面板的每一列是一个「交易日 × 股票」的数组文件，
  回测进程内存映射着读，全市场筛选在数组上一次算完（`vector.py`），数组上拿不准或没有实现的条件只对留下来的候选逐只判定。
  它是面板的派生物，可以整个删掉重建：`panel_update` / `panel_build` 写完面板顺手补到最新（返回里的 `columnar`）；
  回测、今日入选、模式回测开跑时按面板文件的大小和修改时间核对，旧了当场重建（别的进程正在建就等它，最多等 4 分钟，等不到按「面板正在重算」拒绝）。
  手动：`python -m backtest.tactics.columnar sync | status`。目录可用环境变量 `VRA_TACTICS_COLUMNAR_DIR` 改到别处。
  `VRA_TACTICS_TRACE=1` 时单战法回测往 stderr 记一行各条路径走了多少天

## 0. 进程契约

与 `backtest/cli.py` 相同，三种结果分得清：

```json
{"ok": true,  "result": {...}}
{"ok": false, "refused": {"reason": "为什么不成立", "remedy": "怎么办"}}
{"ok": false, "error": "真出错了"}
```

`refused` 不是错误，是结论（面板是空的、区间在未来、规则没通过校验……），界面要把 reason 和 remedy 原样显示。

| action | 请求里还要带 | result |
|---|---|---|
| `indicators` | 无 | `{indicators[], panel, not_in_phase1[{label, indicator, reason, tried[]}], side, note}` |
| `presets` | 无 | `{note, presets[{id, note, description, tactic, valid, rules_text[], strict_rules_text[], explore?, experimental?}], buy_group_templates[{id, name, note, description, group, valid, text}]}` |
| `validate` | `tactic` | `{valid, errors[{path, message}], rules[{section, text}], rules_text[], strict_rules_text?, tactic(补完默认值)}` |
| `render` | `tactics[]`（最多 500 条） | `{items[{valid, rules[], rules_text[], strict_rules_text?, problems?}]}`：按现在的写法重新渲染已存战法的规则文字，每条各自校验，没通过的给空规则和 `problems[]`（要改哪里，就是 `validate` 的那几句话） |
| `run` | `tactic`、`range`、可选设置 | 回测报告，见第 3 节 |
| `panel_status` | 无 | 面板覆盖范围与缺口，见第 4 节 |
| `panel_update` | 无 | `{fetched[], stopped, status}`：补到最近交易日（联网，慢） |
| `panel_build` | `start`、`end` | 同上：回补一段历史（联网，每个交易日约 10 秒外加限速） |
| `mode_validate` | `mode` | `{valid, errors[{path, message}], rules[{section, text}], rules_text[], mode(补完默认值), statement}`，见第 7 节 |
| `mode_run` | `mode`、`range`、可选设置 | 模式回测报告，见第 7 节 |
| `mode_book` | `mode`、`start`、可选 `as_of` / `state` / 设置 | `{sim, steps[], statement, state}`：模拟账本与次日计划，见第 8 节 |
| `open_gate` | 可选 `date` / `readings` / `config` / `session` | 开仓管理读数：情绪指数、多空日、开仓打分、绝对规则，见第 9 节 |
| `side_status` | 无 | 旁路数据回补到哪了，见第 12 节 |
| `today` | `tactic`、可选 `date` / `context` | 今日入选：按战法的盘后选股层在最近一个已收盘交易日选一次，见第 14 节 |

`panel_update` / `panel_build` 的返回：

- `fetched`：这次新下载的日期数组（字符串，可能为空）。
- `stopped`：`null`，或 `{"date": "YYYY-MM-DD", "reason": "错误类型: 说明"}`。是**对象**，不是日期字符串：这一天重试 3 次后仍下载失败，
  停在这里（它之前的已经存好并算过派生列）；同一条原因也记在 `status.failed[date]`。下次再跑从这一天接着来。
- `status`：补完后的 `panel_status`（第 4 节）。
- 另一个进程正在写面板时不排队，直接 `refused`：`reason` 形如「另一个任务正在回补历史 2024-12-02 至 2026-04-02（2026-12-03 20:37 开始，
  正在下载行情，到 2025-03-04），等它结束再更新」，`remedy` 是「面板一次只能有一个任务在写；等它结束后再点一次」。

`run`、`today`、`mode_run`、`mode_book` 还可以带 `context: {watchlist: ["600519", …]}`：现在的自选名单（只含 6 位代码，最多 5000 只），规则里用到「在我的自选里」时由服务端从台账读出来带上（只读代码，不带金额、数量、持仓）；没带就按缺数据处理。

可以用 `python -m backtest.tactics.cli`，也可以直接 `python backtest/tactics/cli.py`。

预设和校验通过的自建战法都返回 `strict_rules_text` 字符串数组，用于严格执行说明。`rules_text` 保留原规则文字。`experimental` 标记经过历史筛选的实验模板，与样本极少的 `explore` 标记独立。两个标记都不改变执行设置，实验模板也默认严格回测。

首次使用且日线面板为空时，用户可以在战法库主动下载近 3 个月的行情。服务层将该次更新转为固定日期范围的 `panel_build`，沿用面板互斥锁。定时更新不会触发首次下载。

「我的模式」有独立的服务层动作 `panel_prepare_examples`。用户明确点击后，按服务端固定的近 16 个月补日线，再补股本及派生数据。已有日线复用，浏览页面本身不会触发首次下载。面板的 `example_history_problem` 说明近一年行情跨度、交易日缺口或股本覆盖不足的原因。

服务层在 `examples` 下返回 `mode_presets.json` 定义的三个只读模式。个人模式仍在 `modes` 下。进入模式页通过 `mode_examples_sync` 复用相同行情、规则和执行口径的结果，首次账本从最近 20 个交易日开始，此后按日续记。准备不足时展示带日期的汇总存档，个人模式不继承示例的业绩和账本。手动复核命令为 `python -m backtest.tactics.mode_probe`，仅指定 `--write-history` 时更新汇总存档。

`panel.example_history_problems` 按示例键返回额外缺口。`wujiang_halfway` 依赖盘中买点和分时均价退出，须核对近一年每个交易日是否在 `coverage.minute` 内。缺日只暂停该示例的回测和账本更新，前端回退到随包存档，已有报告与账本仍保留。分钟覆盖按日记录，具体个股仍可能缺价。离线日线探针把分钟规则标为跳过，生成历史曲线时另核对分钟覆盖和买点缺数。

`wujiang_halfway` v2 对应六条新预设，保留 v1 的 `wujiang_breakout` 定义。按示例键和版本隔离模拟账本。上一收盘 `up_ratio` 达到 60 / 35 时依次匹配 90% / 70% 仓位，默认 45%。模式层 gate 定义可参与范围，独立战法仍按自己的择时规则筛选。预览不改规则。新股仅用已有日线选股，最早上市第二天成交。半路候选前日已触板，避免按买入日是否触板决定分钟样本。核心滚动按隔日开盘退出与重复入选近似。

## 1. 指标目录

`indicators.json` 的每一项：

```json
{
  "id": "ret_n",
  "label": "近 N 日涨幅",
  "layer": "stock",
  "type": "number",
  "unit": "%",
  "ops": [">=", "<=", ">", "<", "between"],
  "offsets": true,
  "param": {"name": "N", "label": "N（交易日）", "min": 2, "max": 60, "default": 5},
  "group": "prev",
  "data_start": "2022-01-05",
  "approx": false,
  "source": "通达信盘后包（不复权日线）自算",
  "note": "今日收盘 ÷ N 个交易日前收盘 − 1，按除权因子复权",
  "rankable": true
}
```

- `layer`：`market` 大盘（战法的择时、自定义卖出条件；模式的仓位档位、启用条件、风控）、`theme` 题材（只能放在择题材）、
  `stock` 个股盘后（股票池、择股、自定义卖出条件）、`intraday` 个股盘中（**只能放进盘中买点组** `buy_groups`）、
  `holding` 持仓（战法的自定义卖出条件、模式风控的 `sell_matched`）、`account` 账户（只能放在模式的风控规则里）。
  放错地方会被 `validate` 拒绝，错误文字里写明这一层能放在哪。
- `type`：`number` / `bool` / `enum`（带 `values: [{value, label}]`）/ `text`（题材词）。
- `ops`：这个指标能用的比较符。`number` 是 `>= <= > < between`；`bool` 是 `is`；`enum` 和 `text` 是 `is in not_in`。
- `offsets`：能不能取 T−1、T−2（`false` 的只能取 T 日）。
- `param`：带参数 N 的指标给出范围和默认值；没有参数的是 `null`。标签里的「N」渲染时替换成实际值。
- `group`：数据分组，决定本机从哪天起有数——`daily`（当日日线自算）、`prev`（要用到前一交易日）、`lb`（连板数）、`pool`（涨停池快照）、
  `cap`（历史股本；没有股本时退回涨停池快照日）、`lhb`（是否上龙虎榜）、`seat`（龙虎榜的席位类型和游资名，见第 12 节）、`minute`（分钟线）、`seal`（涨停池快照或逐笔推算，有一个就有）、
  `theme`（题材成分快照）、`theme_any`（题材成分快照或涨停原因快照，有一个就有）、`roll`（近 250 日滚动）、`algo`（自定算法，要若干天历史）、
  `sim`（模式的模拟账户逐日记账算出来的，有行情就有）、`live`（没有历史来源，回测里恒为缺数据）。
- `data_start`：源头上最早能有数的日子（含近似口径）；`live` 组是 `null`。本机实际起点看 `effective_start`。
- `approx`：近似口径，原因写在 `note` 里（沿用此前最近的题材成分、逐笔推算首封、分钟池内排名……）。
- `algo`：我们自己定的确定性算法（公式在第 9、10 节），不是行情源直接给的数，也不是竞品的公式。界面应当标出来。
- `rankable`：能不能当排序依据（个股层的数值指标）。

`indicators` 动作在每一项上多返回两个字段：`effective_start`（本机实际从哪天起有数，`null` = 本机完全没有）和 `available`。
界面应当按 `effective_start` 提示，而不是静态的 `data_start`。

### 最初的 41 个指标

大盘层（13）：`zt_count` 涨停家数、`dt_count` 跌停家数、`max_lb` 最高连板、`zb_rate` 炸板率、`up_ratio` 上涨占比、
`first_board_count` 首板家数、`multi_board_count` 连板家数、`zt_premium` 昨日涨停溢价、`promote_rate` 连板晋级率、
`promote_1to2` 1 进 2 晋级率、`amount_total` 两市成交额（亿元）、`amount_chg_pct` 两市成交额较前一日变化、`sh_index_pct` 上证指数涨跌幅。

个股层·日线（19）：`zt` 收盘涨停、`zb` 炸板、`yz` 一字涨停、`dt` 收盘跌停、`touch_dt` 盘中触及跌停、`lb` 连板数、
`zt_count_n` 近 N 日涨停次数、`pct` 涨跌幅、`open_pct` 开盘涨幅、`amp` 振幅、`close_pos` 收盘位置、`ret_n` 近 N 日涨幅、
`new_high_n` 创近 N 日新高、`ma_dist_n` 距 N 日均线、`close_vs_prev_open` 收盘相对前日开盘、`amount` 成交额（亿元）、
`board` 板块（`main` 主板 / `gem` 创业板 / `star` 科创板 / `bse` 北交所）、`list_days` 上市交易日数、`st` 是否 ST。

个股层·涨停池快照（6）：`first_seal` 首封时间（四位数字 HHMM，09:31 写 `931`）、`seal_fund` 封单金额（亿元）、
`broken_times` 开板次数、`turnover` 换手率、`float_cap` 流通市值（亿元）、`reason_tag` 涨停原因题材。
**只有当日涨停、且本机存了那天涨停池快照的股票有值**，其余一律是缺数据。

题材层（3）：`theme_zt_count` 题材涨停家数、`theme_max_lb` 题材最高连板、`theme_rank` 题材内连板数排名（1 = 龙一）。
题材的口径后来换了：有题材成分快照时，题材 = 腾讯概念板块（成分 5 至 300 只）+ 申万二级行业，看得到没涨停的成分股；
没有快照的机器退回「当日涨停原因按『+』拆开的题材词」。一只股票可以属于多个题材。见第 10 节。

### 第二期加的 6 个指标（模式用）

账户层（4，`layer: "account"`，都只能取当日、不带参数）：`acct_holdings` 当前持有几只、`acct_position_pct` 已用仓位（%）、
`acct_day_pnl_pct` 账户当日盈亏（%）、`acct_drawdown_pct` 账户自峰值回撤（%，正数 = 回撤了多少）。
持仓层（2，`layer: "holding"`）：`hold_float_pct` 持仓浮盈亏（%）、`hold_days` 持有天数（买入日 = 0）。
它们的值来自模式的模拟账户（不是真实账户），口径见每一项的 `note`。

### 对标补齐后：139 项（加估值、自选、指数成分后 144 项）

大盘 40、题材 26、个股盘后 42（现 47）、个股盘中 19、持仓 5、账户 7。逐项的口径、来源、是否近似、是否自定算法都在 `indicators.json` 的
`note / source / approx / algo` 里，这里不重抄；自定算法的公式在第 9、10 节，盘中指标的口径在第 11 节。
原来在涨停池快照里才有的 `turnover`、`float_cap` 现在用历史股本算（`group: cap`），全市场任意日都有；
`first_seal`、`broken_times` 在快照日以外用逐笔成交价推算（`group: seal`，近似，只覆盖分钟池）。

口径要点：

- 涨停 = 收盘价 ≥ 涨停价；炸板 = 最高价触及涨停价而收盘没封住；一字 = 最低价 ≥ 涨停价。
- 涨跌停价 = 前收 × (1 ± 比例)，Decimal 四舍五入到分；比例和新股不设涨跌幅的天数取自 `backtest/engines/china_a.py`
  （主板 10%、主板 ST 5%（2026-07-06 起 10%）、创业板 / 科创板 20%、北交所 30%；新股上市头几天不设涨跌幅，不算涨停；
  进退市整理期、恢复上市的第一天同样，见第 4 节）。
  北交所例外：涨停价向下取到分、跌停价向上取到分（例：前收 18.92，涨停价 24.59，四舍五入会是 24.60）。
  取整和回测页的引擎同一份（`china_a.band_prices`，见 `limits.limit_prices`），两边对北交所的涨跌停判定一致。
- 大盘层的涨停、炸板、连板不含 ST，跌停含 ST（与 `scripts/build_market_history.py` 相同）；当天不设涨跌幅的股票都不计。
  昨日涨停溢价取的是中位数。
- 连板数从面板起点起数。面板第一天就在涨停的股票不知道是第几板，在它断板之前 `lb` 是缺数据；
  那几天的 `max_lb`、`first_board_count`、`multi_board_count` 也是缺数据。
- 带 N 的指标按股票自己的连续面板日算，不足 N 天是缺数据。

### 估值、自选、指数成分、全市场最高板（5 项，个股盘后层）

| id | 名称 | 类型 | group | 口径 |
|---|---|---|---|---|
| `pe_ttm` | 市盈率(TTM) | 数值（倍），可排序 | `val` | 腾讯行情快照；亏损为负，空或 0 为缺数据 |
| `pb` | 市净率 | 数值（倍），可排序 | `val` | 同上 |
| `in_watchlist` | 在我的自选里 | 布尔 | `watch` | 请求里 `context.watchlist`（现在的名单） |
| `index_member` | 指数成分 | 枚举（`is / in / not_in`） | `index` | `hs300 a500 zz500 zz1000 zz2000 sz50 kc50 cyb`，中证 / 国证官网最近公布的成分文件 |
| `mkt_top_lb` | 是否全市场最高板 | 布尔 | `lb` | 收盘涨停、连板数 ≥ 2 且等于全市场最高连板数；没涨停为否，连板数数不全是缺数据 |

- 前四项不在面板日文件里，代码在 `backtest/tactics/extras.py`：CLI 跑 `run / today / mode_run / mode_book` 前按规则里用到的指标装一次，没用到的不取。
- **都是近似（`approx: true`）**。严格历史回测中，当前自选名单按缺数据处理。探索时沿用当前自选，有前视风险。指数成分日期和实际获取日期都不能晚于选股日。
  估值只取当日或此前最近的快照，首次快照前缺数据。快照日取原值，其他日期假设每股收益和每股净资产不变，用 `基准值 × (当日收盘 × 当日总股本) ÷ (快照价 × 快照日总股本)` 回推
  （缺股本记录的北交所只按股价比），财报更新看不到。这些说明写进报告 `header.notes`、模拟账本 `sim.notes` 和今日入选的 `notes`。
- 估值快照：规则用到 `pe_ttm` / `pb` 且本机最近一份早于面板最后一天时，先按面板最后一天的全市场代码取一轮腾讯行情（约 15 秒），
  存 `side/valuation/<年>/<日期>.json.gz`（`items: {code: [pe, pb, price, total_shares]}`）；返回少于一半就不落盘，沿用旧快照并在说明里写明。
- 指数成分：每个指数每天最多取一次，存 `side/index/<id>.json`；取不到用上次存下的那份（说明里写「今天没取成，用的是某日存下的那份」），从没取到过是缺数据。
- 股票池里写「在我的自选里：否」= 只在自选里选，写「指数成分 不属于 沪深300」= 只在沪深300成分里选（股票池是剔除条件）。
- 不提供「属于我的持仓」：持仓不进任何规则。

## 2. 战法 AST

```json
{
  "name": "二板确认（示例）",
  "scope": "stock",
  "pool_exclude": [
    {"ind": "st", "op": "is", "value": true},
    {"ind": "list_days", "op": "<", "value": 60},
    {"ind": "board", "op": "in", "value": ["bse"]}
  ],
  "timing": {"mode": "all", "items": [
    {"ind": "zt_count", "op": ">=", "value": 30},
    {"ind": "zb_rate", "op": "<=", "value": 40, "offset": -1}
  ]},
  "theme": {"mode": "all", "items": []},
  "stock": {"mode": "all", "items": [
    {"ind": "lb", "op": "between", "value": [2, 2]},
    {"ind": "yz", "op": "is", "value": false},
    {"ind": "ret_n", "op": "<=", "value": 40, "param": 10}
  ]},
  "rank": {"by": "amount", "dir": "desc", "top": 5, "skip_prev_selected": true},
  "buy_groups": [],
  "fill": {"at": "open", "skip_limit_open": true, "defer_days": 0},
  "exits": [
    {"type": "board_break", "when": "same_day"},
    {"type": "stop_loss", "pct": 7},
    {"type": "take_profit", "pct": 20},
    {"type": "trailing", "pct": 8},
    {"type": "limit_broken"}
  ],
  "hold_days": [1, 3, 5, 10],
  "default_hold": 10,
  "expire_at": "close",
  "defer_on_limit_down": true
}
```

条件 `C = {"ind", "op", "value", "offset", "param"}`：

| 字段 | 说明 |
|---|---|
| `ind` | 指标 id |
| `op` | `>=` `<=` `>` `<` `between` `is` `in` `not_in`，必须在该指标的 `ops` 里。没有「等于」，数值相等写 `between [x, x]` |
| `value` | 数值比较给数字；`between` 给 `[下限, 上限]`；`is` 给 `true/false`（bool）、枚举值或一个题材词；`in / not_in` 给字符串数组（最多 50 个） |
| `offset` | `0`（T 日，默认）、`-1`、`-2` |
| `param` | 带参数的指标必填，整数，范围见目录 |

各字段：

| 字段 | 默认 | 说明 |
|---|---|---|
| `name` | 必填 | 最多 40 字 |
| `scope` | `stock` | `stock` 独立个股；`theme` 看题材（才能填 `theme` 条件） |
| `pool_exclude` | `[]` | 股票池：满足任一条就剔除。只能用个股层指标，最多 10 条 |
| `timing` | 空 | 择时，只能用大盘层指标。`mode`：`all` 全部满足 / `any` 任一满足。最多 10 条 |
| `theme` | 空 | 择题材，只能用题材层指标。对股票的每个题材分别判，任一题材通过即通过。最多 10 条 |
| `stock` | 空 | 择股，只能用个股层指标。最多 10 条。`stock` 和 `theme` 至少有一条条件 |
| `rank.by` / `rank.param` | `amount` | 排序依据，`rankable` 的指标；带参数的要给 `param` |
| `rank.dir` | `desc` | `desc` 从大到小 / `asc` 从小到大 |
| `rank.limit_tiers` | 不启用 | 可选布尔值。启用时只接受 `by: "amount"` 和 `dir: "desc"`。先选收盘封住 20% 涨停的，再选 10% 涨停的，档内按成交额降序。其余股票按涨幅降序，同值按代码升序。分档用选股日面板涨停标记和实际涨停价，读数分别为成交额（亿元）或涨幅（%）。 |
| `rank.top` | `5` | 每天取前几只，1–50 |
| `rank.skip_prev_selected` | `true` | 先去掉前一交易日条件已满足的（连续入选只算首次），再排序取前 N |
| `buy_groups` | `[]` | 盘中买点组，最多 5 组：`[{name?, items: [C…]}]`，每组 1–10 条，只能用 `intraday` 层指标、不能带日偏移。组与组之间任一满足即买，组内要同一分钟全部满足。见第 11 节 |
| `fill.at` | `open` | `open` T+1 开盘价买 / `close` T+1 收盘价买 / `intraday` T+1 盘中按买点组买。填了 `buy_groups` 时 `normalize` 一律把它归成 `intraday`；没填 `buy_groups` 而写 `intraday` 会被拒绝 |
| `fill.skip_limit_open` | `true` | 开盘（`close` 时是收盘；盘中买点时是触发后下一分钟的开盘）在涨停价，或加上滑点会越过涨停价，视为买不进 |
| `fill.defer_days` | `0` | 买不进或停牌最多顺延几个交易日，0–5 |
| `exits` | `[]` | 卖点，可叠加，同一类型只能一条，最多 8 条 |
| `hold_days` | `[1,3,5,10]` | 最长持有的档位，1–60 的整数，最多 6 档，各档同时回测 |
| `default_hold` | 最大的一档 | 报告的主统计、漏斗、明细按这一档 |
| `expire_at` | `close` | 到期 `open` 开盘卖 / `close` 收盘卖 |
| `defer_on_limit_down` | `true` | 跌停卖不出顺延到能卖出的那天 |

卖点：

默认的严格口径（`execution: "strict"`）下，收盘后才确认的卖点（`board_break`、`limit_broken`、`theme_fade`、`custom`）一律次日开盘才卖，`when: same_day` 和 `observe` 结果相同；
只有探索口径（`explore`）的 `same_day` 才按当天收盘价卖。到期收盘卖是事先就知道的，两种口径都按收盘价。

| type | 参数 | 判法（日线） |
|---|---|---|
| `board_break` | `when`: `same_day` / `observe` / `watch`；`days` 1–5（只在 `watch` 时） | 当日收盘没涨停。`same_day` / `observe` 次日开盘卖（探索口径的 `same_day` 当天收盘卖）；`watch` 断板后观察：之后 `days` 个交易日内重新涨停就取消，否则第 `days` 天收盘确认、次日开盘卖（探索口径当天收盘卖） |
| `stop_loss` | `pct` (0, 50] | 当日最低价 ≤ 买入价 × (1 − pct%)。成交价取开盘价和止损价里较低的 |
| `take_profit` | `pct` | 当日最高价 ≥ 买入价 × (1 + pct%)。成交价取开盘价和止盈价里较高的 |
| `trailing` | `pct` | 当日最低价 ≤ 买入后（到前一日为止）最高价 × (1 − pct%) |
| `limit_broken` | 无 | 当日炸板（触及涨停没封住），次日开盘卖（探索口径当天收盘卖） |
| `below_vwap` | `pct` 0–5（默认 0）、`after` HHMM（默认 935） | 用 1 分钟线判：`after` 起某一分钟收盘价 < 到那一刻的分时均价 × (1 − pct%)，按**下一分钟的开盘价**卖。那天这只持仓没有分钟线就不判（报告的 `minute.missing_hold_days` 记数） |
| `theme_fade` | `drop` 1–5（默认 2）、`when`: `observe`（默认）/ `same_day` | 入选时的主题材（样本的 `theme`）退出龙头池（阶段 = `fading`），或天梯等级一天降了 `drop` 级以上。没有题材成分的日子不判 |
| `custom` | `mode`: `all` / `any`、`items: [C…]`（1–10 条）、`when`: `same_day`（默认）/ `observe` | 自定义卖出条件，每天收盘后判。条件可以用持仓层（`hold_float_pct`、`hold_peak_pct`、`hold_drawdown_pct`、`hold_days`、`hold_no_high_days`）、个股盘后层和大盘层指标；缺数据按不满足 |

同一天多个卖点触发时的顺序：开盘的卖单（顺延下来的、到期开盘卖）→ 盘中的止损 / 移动止损 / 跌破分时均价 / 模式的盘中风控（同一天都触发时：有分钟线、分得出时刻的按时刻先后，先触发的那个成交，它的成交价不一定更高；分不出时刻的，价格往下走先碰到高的那条线，取成交价高的那个）→ 止盈 → 收盘的断板、炸板、题材退潮、自定义条件、到期。
止损和止盈同一天都触及、又分不出先后时按止损算（有分钟线按触发先后，见第 6 节）。同一时刻、同一价格有几个卖点一起触发时，卖出原因按固定顺序写一个：止损、移动止损、盘中风控、跌破分时均价、止盈。
**买入当天不能卖（T+1）**；买入当天收盘就断板、炸板或题材退潮的，最早次日开盘卖。
持仓层读数的峰值从买入那一刻算起：开盘买的含当日最高价，收盘买的从买入价起，盘中买的只含成交之后的分钟最高价；买入次日起逐日并入当日最高价。

### 校验与规则文字

`backtest/tactics/ast.py`：`validate(tactic)` 返回 `[{path, message}]`（中文，`path` 指到出错位置，如 `stock.items[2].value`），空数组即通过；
`render(tactic)` 返回 `[{section, text}]`，`render_text(tactic)` 返回带【】的字符串数组。前端直接显示，不要自己再拼一套。

`validate` 动作的返回：

```json
{"ok": true, "result": {
  "valid": true, "errors": [],
  "rules": [{"section": "选股范围", "text": "独立个股"}, {"section": "股票池", "text": "满足任一条即剔除：是否 ST：是；上市交易日数 < 60 日；板块 属于 北交所"}],
  "rules_text": [
    "【选股范围】独立个股",
    "【股票池】满足任一条即剔除：是否 ST：是；上市交易日数 < 60 日；板块 属于 北交所",
    "【择时】（全部满足）涨停家数 ≥ 30 家；上个交易日（T−1）炸板率 ≤ 40%",
    "【择股】（全部满足）连板数 = 2 板；一字涨停：否；近 10 日涨幅 ≤ 40%",
    "【每天取前几只】先去掉前一交易日已入选的，再按「成交额」从大到小取前 5 只（同值按代码顺序）",
    "【回测成交】收盘后选股，下个交易日（T+1）开盘价买入；开盘即涨停视为买不进；买不进或停牌不顺延，这一笔不计入",
    "【卖点】断板卖出（收盘没涨停，当天收盘卖）；止损 7%（相对买入价）；止盈 20%（相对买入价）；移动止损 8%（从买入后最高价回落）；炸板卖出（触及涨停没封住，当天收盘卖）（任一触发即卖；买入当天不能卖）",
    "【最长持有】1 / 3 / 5 / 10 个交易日分别回测，默认看 10 日；到期按收盘价卖出；跌停卖不出顺延到能卖出的那天"
  ],
  "strict_rules_text": ["…", "【卖点】断板卖出（收盘没涨停，观察到次日开盘卖）；…；炸板卖出（触及涨停没封住，次日开盘尝试卖出）（任一触发即卖；买入当天不能卖）", "…"],
  "tactic": {"…": "补完默认值后的 AST"}
}}
```

校验不过时 `valid: false`，`errors` 逐条列出，例如：

```json
{"path": "stock.items[0].op", "message": "「收盘涨停」不支持比较符 '>='，可用：is"}
{"path": "stock.items[1].param", "message": "「近 N 日涨幅」要填参数 N（2 到 60）"}
{"path": "theme", "message": "选股范围是「独立个股」时不能填择题材条件；要用题材条件请把选股范围改成「看题材」"}
```

## 3. 回测请求与报告

### 请求

```json
{
  "action": "run",
  "tactic": {"…": "第 2 节的 AST"},
  "range": {"start": "2026-09-01", "end": "2026-12-02"},
  "commission_bps": 2.5,
  "slippage_pct": 0.1,
  "oos_ratio": 0.3,
  "ex_right": "adjust"
}
```

| 字段 | 默认 | 说明 |
|---|---|---|
| `range` | 必填 | `{"start","end"}`，或 `{"months": 3 \| 6 \| 12 \| 24}`（从面板最后一天往回数） |
| `commission_bps` | `2.5` | 佣金，万分之几，单边，0–30 |
| `slippage_pct` | `0.1` | 滑点 %，买入加价、卖出减价，0–2 |
| `oos_ratio` | `0.3` | 样本外比例，0–0.5；0 = 不切 |
| `ex_right` | `adjust` | `adjust` 跨除权复权 / `drop` 跨除权的样本剔除 |

区间会被夹到面板「已算好派生列的连续日期段」内（第 4 节的 `first` 至 `last`），头部 `notes` 里说明实际用的区间和原因。
回补历史进行中也能跑：已下载但还没算好的日子不用，用已有的最长连续段，`notes` 里会有一条
「请求从 … 起；… 至 … 的行情已下载但派生数据还没算好（面板正在回补历史），这次用已算好的最长连续段，实际从 … 起算」。
确实没法跑才 `refused`，`reason` / `remedy` 都是给人看的话（不含命令行）：

| 情形 | reason（大意） |
|---|---|
| 面板是空的 | 本机还没有战法面板数据 |
| 行情下载了但一天都没算好 | 行情已经下载，但派生数据还一天都没算好，现在没法回测（后面带正在跑的任务说明） |
| 请求的区间整段都还没算好 | … 至 … 的行情已经下载，但派生数据还没算好（面板正在回补历史）；现在能回测的是 … 至 … |
| 与面板没有交集 | 本机面板只覆盖 … 至 …，和请求的区间没有交集 |
| 读的中途面板正在被重算 | 面板正在重算派生数据，这一刻读到的内容不完整（重读 3 次仍不稳才拒绝） |
| 结束日在未来、区间写反、设置越界、规则没过校验 | 各有说明 |

### 报告

```json
{
  "header": {
    "ran_at": "2026-12-03T19:02:11+08:00",
    "data_as_of": "2026-12-02",
    "range": {"requested_start": "2026-09-01", "requested_end": "2026-12-02", "start": "2026-09-01", "end": "2026-12-02"},
    "trading_days": 60,
    "panel": {"first": "2026-08-20", "last": "2026-12-02", "days": 68,
              "files": {"first": "2026-08-20", "last": "2026-12-02", "days": 68}, "pending": null, "updating": null},
    "missing_dates": [{"date": "2026-10-20", "reason": "下载失败：…"}],
    "no_package_weekdays": {"count": 6, "dates": ["2026-10-01"], "note": "…"},
    "pool_snapshot_days": {"count": 7, "first": "2026-11-23", "note": "…"},
    "costs": {"commission_bps": 2.5, "slippage_pct": 0.1, "ex_right": "adjust", "note": "…"},
    "notes": ["请求从 … 起，本机面板从 … 才有，实际从 … 起算"]
  },
  "tactic": {"…": "补完默认值后的 AST"},
  "rules_text": ["【选股范围】…"],
  "rules": [{"section": "选股范围", "text": "…"}],
  "default_hold": 5,
  "stats": {
    "n": 143, "win_rate": 48.25, "profit_loss_ratio": 1.31, "avg_return": 0.42, "avg_return_ci90": [-0.35, 1.19],
    "median_return": -0.18, "avg_excess": 0.31, "max_gain": 21.4, "max_loss": -12.7, "max_consecutive_losses": 6,
    "covered_days": 52, "total_days": 60, "low_sample": false, "low_sample_reason": null, "profit_loss_ratio_reason": null
  },
  "tiers": [
    {"hold_days": 1, "stats": {"…": "同 stats"}, "holding": 0, "ex_right_dropped": 0},
    {"hold_days": 3, "stats": {"…": "…"}, "holding": 2, "ex_right_dropped": 0}
  ],
  "distribution": [
    {"lo": null, "hi": -10.0, "label": "低于 -10%", "count": 3},
    {"lo": -10.0, "hi": -7.0, "label": "-10% ~ -7%", "count": 8},
    {"lo": 10.0, "hi": null, "label": "10% 及以上", "count": 5}
  ],
  "monthly": [{"month": "2026-09", "n": 41, "avg_return": 0.8, "win_rate": 51.2, "low_sample": false}],
  "split": {
    "ratio": 0.3, "split_date": "2026-11-05",
    "in_sample": {"start": "2026-09-01", "end": "2026-11-04", "trading_days": 42, "stats": {"…": "…"}},
    "out_of_sample": {"start": "2026-11-05", "end": "2026-12-02", "trading_days": 18, "stats": {"…": "…"}},
    "note": "按事件日的先后切……"
  },
  "funnel": {
    "selected": 1830,
    "items": [
      {"id": "missing", "label": "条件缺数据，无法判定", "count": 12},
      {"id": "consecutive", "label": "连续入选只算首次（前一交易日已入选）", "count": 0},
      {"id": "rank_cut", "label": "排序后不在每天前几只里", "count": 1530},
      {"id": "no_buy_data", "label": "买入日还没有行情（面板只到这里）", "count": 5},
      {"id": "halted", "label": "买入日停牌", "count": 1},
      {"id": "limit_open", "label": "开盘涨停买不进", "count": 131},
      {"id": "ex_right", "label": "持有期跨除权且无法复权，剔除", "count": 0},
      {"id": "holding", "label": "还在持有，没有了结", "count": 8},
      {"id": "counted", "label": "计入统计", "count": 143}
    ],
    "sum": 1830, "sum_matches": true,
    "passed_before_rank": 1818,
    "missing_by_condition": [{"condition": "连板数 = 1 板", "count": 12}],
    "missing_examples": [{"event_date": "2026-09-01", "code": "600000", "name": "…", "conditions": ["连板数 = 1 板"]}],
    "timing_blocked_days": 0, "timing_missing_days": 0,
    "note": "漏斗按默认持有档统计；各项相加等于选中数……"
  },
  "samples": [
    {
      "event_date": "2026-09-01", "code": "600000", "name": "…", "status": "counted", "status_label": "计入统计",
      "buy_date": "2026-09-02", "buy_price": 11.211, "sell_date": "2026-09-03", "sell_price": 10.889,
      "exit_reason": "断板卖出", "return_pct": -2.98, "excess_pct": -3.35, "holding": false, "float_return_pct": null,
      "tiers": {"1": {"status": "done", "sell_date": "…", "sell_price": 10.889, "exit_reason": "断板卖出",
                      "return_pct": -2.98, "excess_pct": -3.35, "holding": false, "float_return_pct": null}}
    }
  ],
  "event_days": 60,
  "rejected_conditions": [
    {"where": "择股", "indicator": "first_seal", "condition": "首封时间 ≤ 1000", "data_start": "2026-11-23",
     "affected_days": 52, "total_days": 60,
     "reason": "这个指标本机从 2026-11-23 起才有，回测区间里有 52 个交易日早于它",
     "handling": "这些交易日里该条件不参与判定，按缺数据处理：受影响的股票记入样本去向的「条件缺数据」，不计入统计"}
  ],
  "disclosures": ["这是历史上符合这套规则的样本的统计，不是买卖建议，也不预测以后。", "…"]
}
```

上面的数字只是为了说明形状，不是任何一次真实回测的结果。

要点：

- **`header.ran_at`**：跑这次回测的时刻，ISO 8601、精确到秒、**带时区偏移，用的是本机时区**（`datetime.now().astimezone()`），
  例如东八区的机器是 `+08:00`，别的时区是别的偏移；面板的 `built_at`、`updating.since`、账本的 `computed_at` 同一写法。
  页面按偏移换算显示即可，不要假设一定是 `+08:00`。
- **`header.notes`** 里有三条口径说明，这次回测真的碰到才写（单战法和模式回测都有，`report.method_notes`）：有买入因分钟数据不够被剔除（笔数和偏差方向；买入日没有分钟线的，和有分钟线但盘中条件要用的读数算不出来的，都算在这里）、
  样本跟踪到最后一天仍有持仓（笔数，浮动盈亏算在哪；单战法的累计收益算不出来时不写「计入累计收益」）、用了盘中止损 / 移动止损 / 止盈（按触发价成交）。
- **`header.panel`**：`first / last / days` 是回测能用的那一段；`files`、`pending`、`updating` 与 `panel_status` 同义（第 4 节），
  回补进行中时页面可据此提示「数据还在补」。
- **统计**（`stats`、`tiers[].stats`、`split.*.stats` 同一形状）：收益单位是 %，已扣佣金、印花税、过户费和滑点。
  `n < 20` 时 `avg_return`、`avg_return_ci90`、`avg_excess`、`profit_loss_ratio` 是 `null`，`low_sample: true`，原因在 `low_sample_reason`；
  胜率、中位数、最大单笔盈亏、最长连亏仍给。`n = 0` 时全部是 `null`。
- **盈亏比何时是 null**：`profit_loss_ratio = 盈利样本的平均收益 ÷ |亏损样本的平均收益|`。样本够 20 笔时它仍可能是 `null`：
  没有一笔亏损（没有分母）、没有一笔盈利、或所有样本收益都是 0。原因写在 `profit_loss_ratio_reason`
  （「没有亏损的样本，盈亏比没有分母」「没有盈利的样本，盈亏比没有分子」「所有样本收益都是 0」）；样本不足时它与 `low_sample_reason` 相同；
  有值时是 `null`。页面应显示这个原因，不要显示成 0 或「没算出来」。
- **`avg_excess`** 样本够 20 笔时也可能是 `null`：有样本的买卖日缺上证指数（盘后包里没有），或有样本是盘中触发卖出的，就不出平均超额。
- **超额**：这一笔的净收益 − 同一买卖时点的上证指数涨跌幅（开盘对开盘、收盘对收盘）。盘中触发的卖出（止损、止盈、移动止损、
  跌破分时均价、盘中风控）没有同一时刻的指数，这一笔不给超额；只要有一笔没有超额，`avg_excess` 就是 `null`。
  所以带止损的战法只要触发过一次止损，平均超额就不显示。
- **90% 区间**：按信号日聚类、把连续信号日分成块重采样 500 次（块宽约 √信号日数，种子固定，同一份输入结果不变）。
  少于 20 笔或 5 个信号日不给。它只处理「相邻几天的信号一起涨跌」，处理不了同一只股票反复入选、整段行情同涨同跌，仍然偏窄。
- **按月**：按事件日所在月份；`n < 10` 的月份 `low_sample: true`，界面淡化。
- **样本内外**：按事件日先后切，`split_date` 起是样本外；两段同一套规则，各自统计。`oos_ratio = 0` 时 `split` 是 `null`；交易日太少切不出时 `split_date` 是 `null`。
- **漏斗**：按默认持有档统计，`items` 各项相加等于 `selected`（`sum_matches` 是自检）。
  选中 = 条件满足的股票·日 + 因缺数据无法判定的股票·日。`passed_before_rank` 是条件满足的股票·日数（排序之前）。
- **样本明细**：只列排序后进入前 N 的样本（计入、持有中、除权剔除、买入日停牌、涨停买不进、买入日还没有行情）。
  缺数据、连续入选、排序被挤掉的只有计数；缺数据另给 `missing_by_condition` 和最多 50 条 `missing_examples`。
  `status`：`counted` / `holding` / `ex_right` / `halted` / `limit_open` / `no_buy_data`。
  `tiers[档].status` 是这一档自己的状态，取值只有三个：`done`（已了结，对应顶层的 `counted`）、`holding`（还在持有）、
  `ex_right`（持有期跨除权且无法复权，剔除；这时 `exit_reason` 写的是剔除原因）。没买进的样本 `tiers` 是空对象 `{}`。
  顶层 `status` 与默认档的对应：`done → counted`、`holding → holding`、`ex_right → ex_right`。
  `holding: true` 的样本没有 `return_pct`，`float_return_pct` 是按面板最后一个收盘价算的浮动收益（不含卖出费用），不进统计。
  `tiers` 是每一档自己的结果；顶层的卖出字段是默认档。
- **被拒绝的条件**：条件用到的指标在回测区间的一部分（或全部）交易日里本机没有数据。这些日子里该条件不参与判定，
  受影响的股票记入「条件缺数据」，既不当满足也不当不满足。`data_start: null` = 本机完全没有这个指标。排序依据也会列在这里。
  `affected_days` 数的是信号日，和引擎一个口径，两种都算：这条条件要看的那天早于 `data_start`；或者在 `data_start` 之后、但那天整天没取到
  （龙虎榜、席位、分钟线、涨停池快照这几类按天取的，比如最后一天的龙虎榜还没回补），`reason` 里点名是哪几天。
  「要看的那天」：写了「上个交易日」的看上个交易日，盘中买点看信号日的下一个交易日。数组为空才表示所有条件在整个区间都有数据。
- **`no_buy_data` 与 `halted`**：`no_buy_data` 只剩「面板还没到买入日」这一种。买入日面板已经有了、只是没有这只股票的行，
  记 `halted`（盘后包不收停牌的股票，缺行就是停牌），按 `defer_days` 顺延。
- **样本的成交额**：`buy_day_amount` 是买入日这只股票全天成交额（元），`open_auction_amount` 是买入日开盘集合竞价成交额
  （元，竞价手数 × 100 × 开盘价；只有分钟池里的股票有，没有是 `null`）。回测不按成交量限制买入量，这两项只是让读者自己比资金量。
- **`audit.liquidity`**：`day_amount_median / day_amount_p10`、`open_amount_median / open_amount_p10`（万元），
  `n / open_n` 是各自有数的成交笔数，不足 20 笔那一组是 `null`。
- **`audit.windows[]` 的两种归法**：原有的 `n / avg_pct / win_pct` 只算「买和卖都落在这个窗里」的样本，持有久的被挤掉，
  窗越短越偏向卖得快的（多半是止损单）。新增 `event_n / event_avg_pct / event_win_pct` 按信号日归窗，
  当天还有样本没了结的信号日整天不计。两组并列，原字段口径不变。
- **`audit.tail`**：`open_days` 是区间里「当天还有样本没了结」的信号日数；`n / avg_pct` 是把这些信号日整天去掉后的逐笔统计。
  主统计只算已了结的样本，区间末尾几天里卖得快的（止损）进了统计、还拿着的没进，这一项用来看差多少。
- **`split.embargo`**：原有的 `in_sample / out_of_sample` 去掉的是「跨过分界才卖出」的样本（`cross_boundary`），
  去掉的恰好是分界前拿得久的那几笔，样本内会偏低或偏高。`embargo` 改成按信号日整天隔离：
  分界前 `days`（默认持有天数 + 2 + 顺延天数）个交易日的信号整天不计，当天还有样本没了结的信号日整天不计；
  `in_sample / out_of_sample` 直接是统计对象（和 `stats` 同一形状）。原字段口径不变。
- **`disclosures`** 必须随报告显示。

### 单战法净值与成交路径

`run` 报告顶层的 `nav` 独立于原来的事件统计。旧报告没有此字段，不能通过累加单笔收益或使用已结算样本倒推净值。

- 初始现金和净值均为 1。`hold_days` 取 `default_hold`。每日开仓预算为 `min(昨日现金, 昨日净值 / hold_days)`，在已知的待买委托（包括顺延）间等分。买不进的份额留在现金，卖出款次日再用。`skipped` 记录因无可用现金跳过的笔数。按比例成交，不模拟整手和最低佣金。
- `points` 按交易日连续保存 `date`、收盘净值 `nav`、累计收益率 `return_pct`、当日收益率 `day_pct`、相对历史峰值的非正回撤 `drawdown_pct`、现金占比 `cash_pct`，以及 `buys / sells / holdings` 三类笔数。同股多批独立计数。所有比率使用百分数。区间末持仓按收盘价估值，停牌沿用前值，区间后的成交不会改变路径。
- `trades` 按实际模拟成交顺序保存 `event_date / code / name / theme`、`buy_date / buy_price / buy_time`、`sell_date / sell_price / sell_time / exit_reason`。没有平仓时卖出字段为空。`allocated` 是含费开仓投入的净值单位，`weight_pct` 是开仓投入占前日净值的百分比，`marks` 是从买入日到平仓或期末逐日持有收益率，末项为 `return_pct`。`contribution_pp` 为该笔对区间总收益率的贡献，单位为百分点，可直接加总。
- `return_pct` 等于 `(期末净值 - 1) × 100`。`max_drawdown_pct` 是最大回撤的绝对值。`closed` 笔区间内平仓的利润率算术平均值为 `avg_return_pct`，盈利笔数占比为 `win_rate`，均在无平仓时返回 `null`。页面对少于 20 笔的平仓统计提示样本量。事件统计原有的样本门槛保持不变。
- 持仓停牌：盘后包不收停牌的股票，「这一天没有它的行」和「有行但成交量为 0」都按停牌，沿用停牌前收盘估值，净值路径不作废。
  `suspended_marks` 是这样估值的持仓·日数。退市后不再出现的股票同样一直按最后收盘价挂着，数字大时要留意。
- `avg_position_pct` 是逐日「持仓市值 ÷ 净值」的平均（百分数），主 `stats` 里是 `nav_avg_position_pct`。
  每日预算是净值 ÷ 持有天数，买入次日就卖的战法大部分时间是现金，总收益和回撤要对着这个仓位看。
- `partial` 标记因行情或筛选数据缺失导致的覆盖不足。无法连续估值、区间内无成交时 `available=false`，`reason` 提供原因，收益字段为空。
- 主 `stats` 另存 `nav_return_pct / nav_drawdown_pct / nav_closed / nav_win_rate / nav_avg_return_pct / nav_reason / nav_trades / nav_day_count`，供战法库和历史回测展示。服务端用 `samples: false` 读取时只省略事件样本，保留净值与模拟成交。

## 4. 面板

`panel_status` 的返回：

```json
{
  "empty": false, "first": "2026-04-03", "last": "2026-12-03", "days": 164, "ready": true,
  "files": {"first": "2025-04-07", "last": "2026-12-03", "days": 405},
  "pending": {"count": 241, "first": "2025-04-07", "last": "2026-04-02", "reason": "这些日子的行情已经下载，派生数据……要等这一轮回补结束后一起算，算好之前回测不用它们"},
  "updating": {"active": true, "inferred": false, "pid": 77010, "since": "2026-12-03T20:37:02+08:00", "action": "build",
               "range": {"start": "2024-12-02", "end": "2026-04-02"}, "phase": "fetch", "current": "2025-04-07",
               "text": "另一个任务正在回补历史 2024-12-02 至 2026-04-02（2026-12-03 20:37 开始，正在下载行情，到 2025-04-07）"},
  "no_package": ["2026-10-01"], "failed": {}, "gaps": [], "pool_days": ["2026-11-23"],
  "columns": {
    "daily": {"start": "2026-04-03", "source": "…", "note": "…"},
    "prev": {"start": "2026-04-07", "source": "…", "note": "…"},
    "lb": {"start": "2026-04-10", "source": "…", "note": "…"},
    "pool": {"start": "2026-11-23", "source": "…", "days": 7, "note": "…"},
    "lhb": {"start": "2026-04-03", "source": "…", "days": 163, "note": "…"}
  },
  "built_at": "2026-12-03T18:50:00+08:00", "source_first_day": "2022-01-04", "note": "…"
}
```

- **`first / last / days`**：已算好派生列、回测能用的**连续日期段**（等长取靠后的一段）。与 `columns.daily.start` 永远是同一个口径：
  回补历史的中途，新下载的日子还没算派生列，`first` 不会提前变成它们。`ready: false` = 一天都还不能用（这时 `first / last` 是 `null`）。
- **`columns`**：各组数据从哪天起能用（`start`，`null` = 一天都没有），都只按已算好的日子算。引擎用的起点就是它：早于 `start` 的日子按缺数据算。
  龙虎榜、分钟线这两组取**最近连续都有的那一段**：末尾几天还没取到（当天的还没发布、取数失败）不影响 `start`，只有那几天自己是缺数据；
  中间有洞的从洞之后算。`days` 和 `coverage` 里的逐日清单是同一段日子。连板数（`lb`）也是这个算法。
- **`files`**：磁盘上已下载的范围（含还没算好的）。**`empty`** 按 `files` 判：一个文件都没有才是 `true`。
- **`pending`**：已下载、还没算好派生列的日子（`null` = 没有）。向前回补时，更早的一天会改变后面所有日子的连板数、除权因子起点，
  所以要等这一轮下载结束后整条链一起重算；重算前回测继续用上一版完整的数据。
- **`updating`**：有没有进程正在写面板，`null` = 没有。
  - `active`：恒为 `true`（没有就是整个字段为 `null`）。
  - `inferred: false`：对方拿着写入锁，下面的字段是它自己登记的。`since` 从何时起（本机时区）；`action`：`build` 回补历史 /
    `update` 补到最近交易日 / `rederive` 重算派生数据；`range` 在补哪一段（`rederive` 时是 `null`）；`phase`：`fetch` 下载中 / `derive` 重算中；
    `current` 进行到哪一天；`pid`。
  - `inferred: true`：没有锁，是推断的——有 `pending` 的日子，且最近 3 分钟内面板目录有新文件写入。升级到带锁的版本之前起的回补进程
    （或别的不走锁的写入）就是这样；这时 `since`、`pid`、`current` 是 `null`，`range` 是 `pending` 的范围。
  - `text`：一句给人看的话，可以直接显示。
  - 服务端自己的 `panel-update.owner` 锁只管页面点的和定时任务的更新；命令行直接跑的 `panel build` 要靠这里的 `updating` 才看得到。
    两个标志合并显示（任一为真即「正在更新」）。
- **写入锁**：`build` / `update` / `rederive` 全程持有 `<面板目录>/.writer.lock`（`flock`，Windows 上是 `msvcrt.locking`），
  进度写在同目录的 `updating.json`，结束（或进程死掉、锁自动释放）后失效。拿不到锁不排队，返回 `refused`（见第 0 节）。读的一方不拿锁。
- **重算派生列是先写后换**：结果先写进 `<面板目录>/.derive/`，全部算完再逐个文件改名换上去，所以重算进行中别的进程读到的仍是上一版
  完整的派生数据。换文件的那一小会儿在 `meta.json` 里留 `deriving: {since}`；进程在这中间死掉，`since` 及之后的日子回到 `pending`，
  下一次更新（没有新日子要取也会）从那里重算。回测读面板时逐日自检派生链（`prev_date`、`chain_index`），读到半新半旧的就重读，
  3 次仍不稳才拒绝。
- `gaps`、`pool_days` 只列 `first` 至 `last` 之间的日子。

- 行情来自通达信每日盘后包（`tdx_daily_package`，不复权日线，实测最早 2022-01-04）。一个交易日约 2.7MB，下载约 10 秒。
- 面板是一条不断的链：只能从已有范围向两头接着补；回补区间和已有范围之间隔着的日子会一起补上。
  任何一天下载失败（重试 3 次后）就停在那一天并记进 `failed`，再跑一次从那天接着来。
- 源站返回 404 的工作日记进 `no_package`（节假日，或源站缺包），以后不再问；距今 4 个自然日内的 404 不记（可能只是当天的包还没发布）。
- 非交易日和未来日期：`panel_build` 的结束日在未来直接拒绝；周末不发请求；404 的日子不产生面板文件，也不会写出一份全是 0 的行情。
- `gaps`：某天有超过 20% 的股票前收对不上前一个面板日的收盘，判为中间缺了交易日（源站缺包）。
  这一天起连板数和除权因子重新起算，报告头部 `missing_dates` 会列出。
- 涨停池字段只在本机有 `cn_shortline_board_ladder` 定稿快照的日子合并（`<数据根>/snapshots/`，只读不联网）。
  东财涨停池只留约一个月，更早的取不回来；快照是产品平时用的时候存下的，所以这一组会随使用慢慢变长。
  每次回补或更新面板时会重新合并。

### 除权口径

盘后包是不复权价，但它的「前收」是交易所公布的除权参考价：除权日当天的前收不等于前一交易日的收盘。面板据此算出每只股票每天的
除权因子 `xr = 前一面板日收盘 ÷ 当日前收`（没有除权是 1）。这就是涨跌幅复权法用的因子，不需要另取复权因子，也不用启发式去猜。

- 涨跌停价按当日前收（除权后的参考价）算，除权日不会误判涨跌停。
- 近 N 日涨幅、N 日新高、距 N 日均线、收盘相对前日开盘用因子复权后的价格算。
- 持有期跨除权日：默认（`ex_right: "adjust"`）用因子把卖出价换回买入时的口径再算收益，止损止盈的价位同样换算；
  `ex_right: "drop"` 时这类样本剔除，记进漏斗的 `ex_right`。
- 因子未知的情形（面板起点的第一天、缺口日）：跨过这一天的持仓无法复权，剔除并记进漏斗的 `ex_right`；
  这只股票的历史序列从这天重新起算。

### 停牌缺行

盘后包不收当天停牌的股票：停牌日这只股票整行没有（实测两年里 463 只股票共 654 段），少数是有行、成交量为 0。
派生时前一面板日找不到这只股票，就接着它最近一次出现时的状态算（`History.carry`：连板天数、上市天数、收盘价），
缺口日之后和面板起点除外：

- 连板：停牌不打断连板。停牌前两连板、复牌当天再涨停是三连板；复牌当天没涨停才断。和行情软件的口径一致。
- 除权因子：`xr = 停牌前收盘 ÷ 复牌日前收`。停牌期间除权的，复牌日的因子不再是 1。
- 上市天数接着数，不会把复牌的老股当成新股、当天按不设涨跌幅处理。
- 从没在面板里出现过的代码仍按新股。

派生版本 6 起如此（`DERIVE_VERSION`）。版本变了，下一次更新面板会把整条链重算一遍。

### 近 250 日涨停、触板次数

`zt250`、`touch250`、`n250`（近 1 年涨停次数、封板成功率用的就是它们）数的是**这只股票自己**最近 250 个面板日，含当天：

- 停牌当天整行没有的不算，往前顺延，一直数到凑满 250 天或面板第一天。少数停牌日有行、成交量为 0，照算一天。
- `n250` 是实际数到几天。上市不久、面板不够长的不到 250；不足 120 时两个指标都是缺数据。缺口日（`gaps`）起重新数。
- **往后加一天和整条重算是同一个数**：从哪天开始算都一样，先从面板第一天起把每天算好的结果重放一遍（`panel._rederive` 逐日 `readings.History.push`），
  恢复出前一天的滚动状态，再往后算。不设重放天数的上限：停牌多久就要往回多看多久，截多长都有凑不满的。
  代价是面板越长、往后加一天越慢，内存不变，数字见 `docs/web/tactics-operations.md`。

派生版本 9 起如此。原来往后加一天只重放前 260 个交易日，见第 13 节。

### 北交所换代码

2024-04-22 以前上市的 248 家北交所公司原来用 43 / 83 / 87 开头的代码，2025-05-06 先换了 6 家、2025-10-09 换完其余 242 家，都改成 920 开头。
盘后包里换代码以前的日子仍是老代码，东财、腾讯把更早的历史也改成了新代码。面板一律存现在的代码：派生时先按对照表把老代码换过来再算
（`panel.derive_day`），所以同一只股票从头到尾一条线，连板、上市天数、近 250 日次数、除权因子、N 日涨幅和均线都不在换代码那天断开，
换代码以前的龙虎榜对得上，跨过那天的持仓照常卖出。派生版本 7 起如此。

- 对照表是北交所官网公布的「新旧代码对照表」，只有 `knowledge/market/bse-code-map.json` 一份，面板读它（`bse_codes.py`），
  服务端、页面（`orchestrator/src/finance/bse_codes.ts`）和取数脚本（`common.py`）读的也是它。不按后三位推：有 26 家后三位撞号，改了第四位（831832 → 920932）。
- 用户带来的老代码：自选（`context.watchlist`）、单股反查（`explain_code`）、回放（`replay_until` 的 `code`）查面板以前先换成现在的代码，返回里是现在的代码。
  战法规则里不能写股票代码，没有这个问题。
- 模拟账本是从面板算出来的，派生版本变了就从开始记账日整本重算，里面的代码跟着换成现在的；不改写的那份「当时记下」（`kept`）2026-12 才开始有，没有老代码。
- 同一天里同一只股票老代码、新代码各有一行，`derive_day` 报错停下，不挑一行往下算。
- 名称不改，当天叫什么就是什么。2022-01-04 起的盘后包里出现过的老代码共 248 个，都在对照表里（2026-12-25 核过）。

### ST 与上市天数

- ST：当日盘后包里的简称带 `ST`（盘后包的简称是当日口径，XD、N、C 等前缀也在）。按字面判，标为近似。
  `knowledge/market/stock-name-history.json` 的历次简称有不少区间没有确切日期，没有拿来当主判据。
- 上市交易日数：上市日取自 `stock-name-history.json`。面板起点之后上市的逐日数，是准的；
  起点之前上市的按自然日 × 244 ÷ 365 估算，标为近似。新股头几天是否不设涨跌幅，按上市日与当日简称的 N / C 前缀判。

### 进退市整理期、恢复上市的第一天

退市整理期现在是 15 个交易日，第一天不设涨跌幅，第二天起照板块比例（主板 10%、创业板和科创板 20%、北交所 30%）。沪深从 2020-12-31 起、
北交所从 2021-11-15 开市起都是这样；恢复上市、重新上市的第一天一直不设。规则出处逐条写在 `knowledge/market/no-limit-first-days.json` 的 `rules`。

派生版本 8 起，这一天和新股上市头几天一样处理：`nolimit` 为真，`up`、`dn` 为空，涨停、触板、炸板、跌停都不算，大盘层的家数和占比不计它；
回测里没有封板这回事，手上的票照开盘价或收盘价卖得出，要买也买得进。规则只有 `backtest/engines/cn_first_days.py` 一份，通用回测（`china_a._band_for`）用的也是它。

- 怎么认：这只股票上一个有行情的日子，简称不带「退」，这天带「退」。深市、北交所停牌的日子盘后包里整行没有，和停牌前最后一次的简称比
  （`History.carry` 的 `name`）。简称已经改了、当天还停着牌的（有行、成交量为 0）不算开始，开始交易那天才算。
- 看不到前一个简称的（面板起点那天就带「退」，或停牌跨过面板起点）：说不准是第几天，只认对照表里写着的日期；表里也没有的按普通涨跌幅算，不猜。
  例：300280 停牌前最后一天是 2025-07-18，2025-09-15 进整理期，面板从这两天中间开始的，就靠对照表认出来。
- 例外（表里的 `limited`，14 家）：新规施行前就暂停上市等、仍走原规则的，整理期 30 个交易日，第一天照样限价。2021 年进整理期的 13 家全是，
  2022 年起只有德奥退（002260，2022-05-05），那天的跌停是真的。
- 恢复上市、重新上市：简称看不出来，按对照表（`resumed` 69 家 70 次、`relisted` 3 家），记的是真正开始交易那天。暂停上市 2020-12-31 起取消了，
  最后一家恢复上市的是盈方微（000670，2022-08-22）。以后再有重新上市的，照公告把日期加进表里，并升派生版本。
- 通用回测没有每天的简称，只认对照表。表里退市整理期那部分是 `scripts/build_no_limit_first_days.py` 从面板生成的，发版前跑一次，把新进整理期的补上。
  只补这部分不影响面板，不用升派生版本。
- 核对（2026-12-25）：2022-01-04 起认出 108 只。深市 62 只，连同走原规则的 8 只，和深交所更名报表里的日期一天不差；把对照表里这 108 只清空、只按简称认，
  1203 天的结果一处不差。照公告抄的 87 条（恢复上市、重新上市、例外）用新浪日线逐条对过，那天都是停牌以后的第一根。

## 5. 做不了、或只能做一部分的

完整清单（含每一项试过哪些来源）在 `not_in_phase1.json`，`indicators` 动作原样返回在 `not_in_phase1`。

| 项 | 现状 | 原因 |
|---|---|---|
| 盘中封单金额 `i_seal_fund` | 目录里有，回测恒为缺数据（`group: live`） | 要逐分钟的委托队列快照；历史逐笔只有成交，没有挂单 |
| 竞价委买额 | 用 09:25 撮合成交额 `auction_amt` 代替，标近似 | 集合竞价阶段的委托量历史上取不到 |
| 封单金额 `seal_fund`（快照日以外） | 只有本机存过涨停池快照的日子有 | 东财涨停池只留约一个月 |
| 北交所的分钟线、股本 | 北交所股票没有盘中指标；换手率、市值只在快照日有 | 通达信历史逐笔、除权除息接口对北交所返回空 |
| 分钟池以外股票的盘中指标 | 挂了买点组而买入日不在分钟池的记「缺分钟数据」 | 逐笔合成分钟线每只每天一次请求，只回补了当日或前两日触及过涨停的沪深股票 |
| 按日的真实历史题材归属 | 选股当日及此前没有成分快照时缺数据，部分指标另可用当天的涨停原因标签 | 概念 / 行业成分只有当前口径 |
| 严重异动的交易所原口径 | `leader_abn_room` 是近似 | 偏离基准统一用上证指数，没有算同向异常波动次数那一条 |
| 题材资金流向 | 没做 | 没有历史来源 |

单条战法提供净值和最大回撤。固定本金、跨战法名额竞争、同刻被挤掉的笔数和无持仓日占比见第 7 节模式回测。

## 6. 引擎口径汇总

- T 日收盘后用日期 ≤ T 的面板选股；引擎是流式的，选股那一刻读不到更晚的数据。T 日停牌的股票不参与选股。
- 三值逻辑：`all` 里有一条不满足就是不满足，否则有一条缺数据就是缺数据；`any` 里有一条满足就是满足，否则有缺数据就是缺数据。
  股票池剔除按 `any`。缺数据的股票记进漏斗，不计入统计。
- 排序：值缺失的排在最后；同值按代码升序。
- 买入：T+1 开盘价或收盘价加滑点；有盘中买点组时按第 11 节逐分钟撮合。买入日停牌、涨停买不进、买点没触发时按 `defer_days` 顺延，用完仍买不进就记进漏斗；买入日没有分钟数据直接记「缺分钟数据」，不顺延。
  `skip_limit_open: false` 时涨停也按能买进算，成交价不超过涨停价。
- 卖出：跌停价卖不出（价格在跌停价、或减去滑点后低于跌停价）时顺延到下一个交易日开盘；开盘封跌停、盘中打开过的按当日收盘卖
  （日线看不到打开的时刻）。盘中触发的卖点（止损、止盈、移动止损、分时均价、盘中风控）触发那一刻封在跌停的，同一条规矩：
  当天后面打开了就当天卖，有分钟线按触发之后第一根能卖的开盘价，没有分钟线按收盘价；全天没打开才顺延到次日开盘。
  持有期内停牌的日子不能卖，到期日停牌顺延到复牌开盘。`defer_on_limit_down: false` 时跌停也按能卖出算。
- 同一天几条价格线（止损、止盈、移动止损）都碰到：有分钟线按触发的先后；先后比不出来时向下的先，向下的线里价位高的先
  （价格往下走一定先碰到高的那条）。某条线在分钟线里找不到触发的那一分钟（逐笔少了那一笔）时，它的时刻不明，
  这一天几条线改按日线规矩排，不把它当成最早。`ambiguous`（先后冲突）只记「谁先谁后会改变结果、又比不出来」的：
  一上一下、有时刻的和没时刻的混在一起、或牵涉分时均价和盘中风控。两条都向下的价格线不算冲突。
- 持有天数按市场交易日数，买入日是第 0 天，第 H 天到期。
- 费用（单条战法回测）：佣金按请求给的比例单边计（按净值比例模拟，不设 5 元最低；模式回测有资金量，按 5 元最低收，见第 7 节）；印花税、过户费按成交日查
  `datasources/cn_equity_fees.json`（`china_a.fee_rates_on`）。整手口径不适用，原因相同。
- 单条战法的回测分别提供等权事件样本和按日净值路径。模拟账本和次日计划见第 7、8 节。

## 7. 模式（组合回测）

「模式」= 几条战法 + 仓位档位、名额、单票 / 同题材上限、每天候选上限、取票方式、预留、风控，合成一个虚拟账户逐日记账。
代码在 `backtest/tactics/portfolio.py`。每条战法的选股、排序、去连续入选、成交假设、卖点、费率、滑点、T+1、涨跌停顺延都用第一期的引擎，口径不另写。
这是程序按用户规则算的确定性结果：不经模型；页面要写明每一笔出自哪条战法的哪个版本（字段里都带着），并显示 `statement`。

### 模式 JSON

```json
{
  "name": "首板 + 二板",
  "strategies": [
    {"id": "t_ab12", "version": 3, "tactic": {"…": "第 2 节的完整 AST"}, "enabled": true,
     "pick_cap": "auto", "lot": 2, "gate": {"mode": "always", "items": []}, "reserve": 0},
    {"preset": "second_board", "lot": "equal", "reserve": 2,
     "gate": {"mode": "all", "items": [{"ind": "zt_count", "op": ">=", "value": 30}]}}
  ],
  "tiers": [
    {"weight": 8, "conditions": [{"ind": "zt_count", "op": ">=", "value": 60}]},
    {"weight": 3, "conditions": [{"ind": "zt_count", "op": "<", "value": 30}]}
  ],
  "default_tier": 6,
  "max_holdings": 5,
  "max_per_stock": 2,
  "max_per_theme": 2,
  "pick_cap": 6,
  "take_order": "round_robin",
  "risk": [
    {"when": "close", "conditions": [{"ind": "acct_day_pnl_pct", "op": "<=", "value": -3}], "action": "no_new", "value": 2},
    {"when": "close", "conditions": [{"ind": "acct_drawdown_pct", "op": ">=", "value": 10}], "action": "reduce_to", "value": 3},
    {"when": "close", "conditions": [{"ind": "hold_drawdown_pct", "op": ">=", "value": 8}], "action": "sell_matched"},
    {"when": "intraday", "at": 1030, "conditions": [{"ind": "acct_day_pnl_pct", "op": "<=", "value": -2}], "action": "clear_all"}
  ]
}
```

仓位字段以总资产的十分之一为单位（`5` = 50%），可以带小数；写给人看的一律是百分比（见下面「仓位的单位」）。条件 `C` 与第 2 节同一形状。

| 字段 | 默认 | 说明 |
|---|---|---|
| `name` | 必填 | 最多 40 字 |
| `strategies` | 必填 | 1–10 条，至少启用一条。数组顺序就是「按战法顺序取票」的顺序 |
| `strategies[].tactic` | 与 `preset` 二选一 | 完整的战法 AST（Python 读不到服务端存的战法，**引用要由服务端换成完整 AST 再传**） |
| `strategies[].preset` | — | 预设战法的 id（`presets.json`），Python 自己取；`normalize` 后 `id` 是 `preset:<id>` |
| `strategies[].id` / `version` | `null` | 只是标签：原样带进样本、账本、计划的 `strategy_id` / `strategy_version`，名称显示成「战法名（v3）」 |
| `strategies[].enabled` | `true` | 停用的不参与，也不占预留 |
| `strategies[].pick_cap` | `"auto"` | 这条战法每天最多出几只候选，1–50；`auto` = 战法自己的「每天取前几只」 |
| `strategies[].lot` | `"equal"` | 每只仓位（0–10]，单位是总资产的十分之一（见表后说明）；`equal` = 当天仓位上限 ÷ 最多持有只数 |
| `strategies[].gate` | `{"mode": "always"}` | 启用条件：`always` 一直启用；`all` / `any` + `items`（大盘层条件，1–10 条）。当天不满足时这条战法当天选出的票不买，也不占预留 |
| `strategies[].reserve` | `0` | 预留仓位（0–10，十分之一）：这部分额度别的战法不能用。启用的战法预留相加不能超过 10 |
| `tiers` | `[]` | 仓位档位，最多 6 档：`{weight: 仓位(0–10，十分之一), conditions: [大盘层条件，1–10 条，全部满足]}`。每天收盘后从上往下判，先满足的一档生效 |
| `default_tier` | `10` | 没有一档满足时的仓位（0–10，十分之一）。0 = 空仓 |
| `max_holdings` | `5` | 最多同时持有几只，1–50 |
| `max_per_stock` | `2` | 单票上限（0–10]，十分之一 |
| `max_per_theme` | `null` | 同题材最多几只（1–50）；`null` = 不限 |
| `pick_cap` | `10` | 模式每天候选上限，1–100 |
| `take_order` | `"by_order"` | `by_order` 按战法顺序依次取完 / `round_robin` 各战法轮流各取一只 |
| `risk` | `[]` | 风控规则，最多 6 条：`{when, conditions, action, value}` |

**仓位的单位。** `lot`、`reserve`、`tiers[].weight`、`default_tier`、`max_per_stock` 和 `reduce_to` 的 `value` 存的是总资产的十分之一（`5` = 50%），已经存下的模式、账本和指纹都按这个单位，不改。**写给人看的一律是百分比**：规则文字、计划原因、校验提示由 `_share()` 输出「50%」，页面的输入框也填百分比、保存时除以 10。不再出现「几成」的说法（2026-12-25 起）。

风控规则：

| 字段 | 说明 |
|---|---|
| `when` | `"close"`（默认）：每天收盘后判一次，下一个交易日执行。`"intraday"`：每天在 `at`（HHMM，0931–1455）那一刻判，当场执行，口径见下面第 11 条 |
| `conditions` | 1–10 条，全部满足才触发。`close` 的规则可用大盘层、账户层、持仓层指标（账户层、持仓层只能取当日）；`intraday` 的规则只能用账户层的四个读数：`acct_holdings`、`acct_position_pct`、`acct_day_pnl_pct`、`acct_drawdown_pct` |
| `action: "no_new"` | 不开新仓。`value` = 几个交易日（1–20，默认 1） |
| `action: "clear_all"` | 下一个交易日开盘全部卖出（跌停卖不出按战法的顺延规则），当天不开新仓。不填 `value` |
| `action: "reduce_to"` | 下一个交易日开盘减仓到 `value`（0–10，十分之一）以内，当天仓位上限不超过 `value`。**整只卖**，从浮亏最多的卖起（同值按代码），卖到够为止 |
| `action: "sell_matched"` | 只用于 `close`：规则里用了持仓层条件时必须是这个动作（反过来它也至少要有一条持仓层条件）。逐只持仓判，大盘层 / 账户层条件对所有持仓相同；满足的那几只下一个交易日开盘卖，卖出原因「风控卖出（持仓条件满足）」。不填 `value` |
| `open_gate`（模式顶层字段） | 开仓判定配置，结构见第 9 节；`null`（默认）= 不配。`enforce: true` 时，收盘后判出高风险（绝对规则触发，或开仓打分 ≤ `risk.high_max`）则下一个交易日不开新仓 |

几条规则同时触发时全部执行。条件缺数据按不满足算（天数记在报告的 `condition_missing_days`）。
注意规则是照字面执行的：例如「账户自峰值回撤 ≥ 8% → 不开新仓」，空仓之后回撤不会自己变小，这条规则会一直触发、再也不开仓。
页面最好在用户这样配时提醒一句（Python 不拦）。

`mode_validate` 的返回与 `validate` 同形：`errors[].path` 指到出错位置（如 `strategies[1].tactic.stock.items[0].value`、`risk[0].value`、`tiers[0].conditions`）；
通过时 `rules` / `rules_text` 是逐行中文（【战法 1】【仓位档位】【名额】【候选】【风控 1】【记账】），`mode` 是补完默认值、预设换成完整 AST 的结果。

### 记账口径（逐日）

T 日 = 任意一个交易日。

1. **T 日收盘后选股**：每条启用的战法照第一期的口径出当天的前 N 只（筛选、缺数据、去掉前一日已入选的、排序）。
   然后：启用条件不满足的整条去掉（`gate_off`）→ 超过战法 `pick_cap` 的去掉（`strategy_cap`）→ 按 `take_order` 合并 →
   同一只票被后面的战法再选中、或已经在待买候选里的，判重去掉（`duplicate`，记在先取到它的那条战法名下）→ 超过模式 `pick_cap` 的去掉（`mode_cap`）。
   剩下的是 T+1 的候选，顺序就是买入时的先后。
2. **T 日收盘后定 T+1 的仓位上限和风控**：按 T 日的大盘读数判仓位档位；按 T 日收盘后的账户读数判风控。
3. **T+1 当天的先后**：开盘的卖出（风控卖出、顺延下来的卖单、到期开盘卖）→ 开盘买入（`fill.at = open` 的战法）→ 盘中的止损 / 止盈 →
   收盘的卖出 → 收盘买入（`fill.at = close` 的战法）。开盘卖出回笼的资金开盘就能用；盘中和收盘卖出的资金只有收盘买入时能用。
   盘中、收盘才卖掉的持仓，在开盘那一刻仍占着名额。
4. **一只候选买不买得进**，按这个顺序判，第一条不过就记在那一项：
   买入日停牌（`halted`）、涨停买不进（`limit_open`）、盘中买点没触发（`no_trigger`）——这三项按战法的 `defer_days` 顺延，用完才记；买入日没有分钟数据（`no_minute`）不顺延 →
   仓位上限是 0 或风控禁止开新仓（`no_open`）→ 已经持有这只（`already_held`，不分是哪条战法买的）→
   这一刻开始时一个空余名额都没有（`slot_full`）→ 这一刻开始时有名额、但被排在前面的候选用完了（`crowded`）→
   同题材已满（`theme_full`）→ 额度不够买一手（`no_quota`）→ 买入。
5. **买多少**：金额 = min（这条战法的每只金额，单票上限，仓位上限剩余的额度，现金）。
   仓位上限剩余的额度 = 仓位上限 − 已占用 − 其他战法还没用完的预留（启用条件当天不满足的战法不占预留）。
   「总资产」「已占用」都按**前一交易日收盘**的数算（当天新买的按成本算），所以 T 日收盘后就能把 T+1 的额度算出来，
   次日计划和回测里实际发生的买入是同一套数。
   手数：主板、创业板 100 股一手；科创板 200 股起、之后 1 股递增；北交所 100 股起、之后 1 股递增。金额不够起买量记 `no_quota`；够起买量但不够原定金额的，按够得着的买。佣金不到 5 元按 5 元收，可能因此少买一手。
6. **卖出**：每条战法用自己的卖点和默认持有档（`default_hold`），判法与第一期完全相同（第 2、6 节）。
7. **题材**：一只持仓的题材 = 它入选当天的主题材（所属题材里当日涨停家数最多的那个；有题材成分快照时）。没有成分快照的机器退回「入选当天涨停原因里的题材词」。
   没有题材的候选不受 `max_per_theme` 限制。报告的 `position_impact.theme_note` 写明区间里有几天有题材数据。
8. **除权**：除权日有分红送转明细（面板日的 `xdiv`，来自通达信除权除息记录）的，现金分红按每股派现记进现金（不扣红利税），送转股加到股数（向下取整）；没有明细的（北交所、含配股的）把除权因子折进持仓。卖点的触发价始终按除权因子换算。
   面板缺口（除权因子未知）当天，持仓按缺口前的收盘市值了结、不计入统计（`ex_right`）。
9. **费用**：佣金按成交金额单边计，**每笔最低 5 元**（佣金比例设成 0 时不收）；印花税、过户费按成交日查；滑点买入加价、卖出减价。单笔的 `return_pct` = (卖出回笼 + 持有期现金分红 − 买入总成本) ÷ 买入总成本，按这一笔实际的现金进出算。
10. **区间之后**：区间最后一天之后不再选股，但已经选出的候选和没卖掉的持仓接着记，直到全部了结或面板最后一天（`capital.tracked`）。到面板最后一天还没卖掉的记 `holding`，还没等到买入日的记 `no_buy_data`。资金曲线、复利总收益、最大回撤只算区间内。
11. **盘中风控**（`when: "intraday"`）：在 `at` 那一刻，按「开盘前的持仓 × `at` 那根分钟线的收盘价」估算账户读数（停牌的按上一次估值；当天开盘那一轮的买卖不算进去；没有持仓时不判）。
    触发后：`clear_all` / `reduce_to` 按下一根分钟线的开盘价卖（14:57 起不成交；停牌的、之后没有可成交分钟线的卖不了；当天买的受 T+1 限制不卖），卖出原因「盘中风控卖出」；
    `no_new` 和 `clear_all` 让当天 `at` 之后的盘中买入和收盘买入都记 `no_open`，`reduce_to` 把它们的仓位上限压到 `value`。
    **缺分钟价不估价**：没停牌的持仓里有任何一只没有 `at` 那一分钟的线，这条规则当天就算未验证——不卖出，当天 `at` 之后不开新仓，记进 `condition_missing_days.risk`，
    `risk_log` 里 `action` 是 `unverified`。例外是条件只用持仓只数（`acct_holdings`）、动作又不是 `reduce_to` 的规则：不需要价格，照常判，缺分钟价的那几只不卖。
12. **当天的先后（有盘中买点时）**：开盘卖出 → 开盘买入 → 盘中买点（按成交时刻先后，同一分钟按候选顺序）→ 收盘买入。盘中买入只用得上开盘卖出回笼的资金。

### 请求

```json
{"action": "mode_run", "mode": {"…": "上面的模式 JSON"}, "range": {"months": 6},
 "capital": 200000, "commission_bps": 2.5, "slippage_pct": 0.1, "oos_ratio": 0.3}
```

`range`、`commission_bps`、`slippage_pct`、`oos_ratio` 与第 3 节相同；`capital` 是初始资金（元），默认 200000，范围 1 万到 10 亿。
除权固定按复权处理（没有 `ex_right` 选项）。拒绝的情形与第 3 节相同，外加模式没通过校验。

### 同条件对照与候选复核

`mode_run.contrast` 默认为 `none`。每次只选一项。两个账户共享输入面板和选股日历，分别模拟持仓、可用现金、成交费用与风险限制。对照不更新战法、模式版本、模拟账本或计划。原有 `slots`、`liquidity`、`theme`、`picks` 依次解除名额、前日成交额、同题材和候选数限制。

| 对照项 | 仅在第二个账户改变的条件 |
|---|---|
| `buy_clock` | 同一买入日，开盘与收盘互换，分钟买点不变 |
| `expiry_clock` | 持有到期的开盘与收盘互换，提前卖出条件保持原样 |
| `sell_clock` | 研究假设。收盘确认的条件按信号当天收盘价尝试成交，仍遵守 T+1、跌停顺延、滑点和费用。该假设可能无法在真实交易执行 |

`contrast.path` 对应 `curve` 的逐日净值金额。收益、回撤与买入数截至区间最后一天，逐笔差异含区间后跟踪。报告按选股日期、战法位置、代码和战法内名次对应两套样本。未一一对齐则拒绝给出对照。

`rank_cut_summary` 记录全期因排名落选的次数及展示次数。每个选股日每条战法最多保留门槛之后三只，整份最多 3000 条。只在模式路径分页明确传入 `trace:true,include_cuts:true` 时列入查询，落选行不进成交明细、导出或业绩分母。占位说明保留当时最多三只持仓。额度不足时列实际可用预算和最小起买成本。成交额排序的读数以亿元计。

`attribution` 按跟踪截止时已平仓的正盈利统计笔数、盈利合计及最大的五笔。战法贡献独立按各战法含浮动盈亏的合计计算。早期报告没有逐笔聚合时不从分页样本推算。

### 报告

```json
{
  "header": {"…": "与第 3 节相同；costs 里多一个 capital"},
  "mode": {"…": "补完默认值的模式"},
  "rules_text": ["【战法 1】首板（v3）：每天最多 5 只候选……", "【仓位档位】……"],
  "rules": [{"section": "战法 1", "text": "…"}],
  "stats": {"…": "与第 3 节的 stats 同形", "holding": 5, "holding_float_pnl": 268.26, "holding_float_pct": 0.34},
  "capital": {
    "initial": 200000.0, "final": 213400.5, "total_return_pct": 6.7, "pnl": 13400.5,
    "realized_pnl": 13132.24, "float_pnl": 268.26, "pnl_matches": true,
    "max_drawdown": {"pct": 12.38, "amount": 27782.22, "peak_date": "2026-06-25", "trough_date": "2026-07-06",
                     "recovered_date": null, "peak_equity": 224489.92, "trough_equity": 196707.7, "note": "到区间结束还没有回到回撤前的高点"},
    "flat_days": 12, "flat_days_pct": 9.6, "note": "…"
  },
  "position_impact": {"slot_full": 31, "crowded": 83, "no_quota": 131, "no_open": 0, "theme_full": 2, "already_held": 21,
                      "flat_days_pct": 9.6, "risk_triggered": 4, "theme_limit_days": 8, "theme_note": "…", "note": "…"},
  "curve": [{"date": "2026-06-03", "equity": 200000.0, "cash": 200000.0, "market_value": 0.0, "position_pct": 0.0,
             "holdings": 0, "day_pnl": 0.0, "day_return_pct": 0.0, "drawdown_pct": 0.0, "cap": 6.0, "no_new": false,
             "buys": 0, "sells": 0}],
  "monthly_equity": [{"month": "2026-06", "end_equity": 223780.0, "pnl": 23780.0, "return_pct": 11.89}],
  "monthly": [{"month": "2026-06", "n": 41, "avg_return": 0.8, "win_rate": 51.2, "low_sample": false}],
  "strategies": [{"index": 0, "name": "首板", "label": "首板（v3）", "id": "t_ab12", "version": 3,
                  "n": 251, "win_rate": 44.62, "profit_loss_ratio": 0.94, "avg_return": -0.63, "stats": {"…": "…"},
                  "selected": 7246, "top_ranked": 625, "bought": 254, "holding": 3, "duplicates_removed": 0, "pnl": -35929.4,
                  "timing_blocked_days": 0, "rejected_conditions": []}],
  "distribution": [{"lo": null, "hi": -10.0, "label": "低于 -10%", "count": 3}],
  "split": {"ratio": 0.3, "split_date": "2026-10-14",
            "in_sample": {"start": "…", "end": "…", "trading_days": 87, "stats": {"…": "…"}, "equity_return_pct": -4.1},
            "out_of_sample": {"start": "…", "end": "…", "trading_days": 38, "stats": {"…": "…"}, "equity_return_pct": 2.3},
            "note": "…"},
  "funnel": {"selected": 8290, "items": [{"id": "missing", "label": "条件缺数据，无法判定", "count": 0}],
             "sum": 8290, "sum_matches": true, "passed_before_rank": 8290, "note": "…"},
  "samples": [{
    "event_date": "2026-06-03", "code": "600000", "name": "…", "strategy": 1, "strategy_name": "二板确认",
    "strategy_id": "preset:second_board", "strategy_version": null, "status": "counted", "status_label": "计入统计",
    "rank_in_strategy": 1, "rank_value": 63.3327, "themes": null,
    "buy_date": "2026-06-04", "buy_price": 93.093, "shares": 400, "amount": 37246.88, "position_pct": 18.62,
    "sell_date": "2026-06-05", "sell_price": 95.904, "exit_reason": "断板卖出", "return_pct": 2.91, "excess_pct": 3.13,
    "pnl": 1085.56, "holding": false, "hold_days": 1
  }],
  "risk_log": [{"date": "2026-07-03", "rule": 0, "action": "no_new", "sell": []}],
  "event_days": 125,
  "condition_missing_days": {"tier": 0, "gate": 0, "risk": 0, "note": "…"},
  "statement": "历史统计不代表未来收益，不构成投资建议",
  "disclosures": ["历史统计不代表未来收益，不构成投资建议。", "…"]
}
```

上面的数字只是为了说明形状。要点：

- **统计 `stats`**：已了结的每一笔的净收益率（%），形状和口径同第 3 节（含 `profit_loss_ratio_reason`、样本少于 20 笔不出均值）；
  多三项：`holding` 持有中笔数、`holding_float_pnl` 浮动盈亏（元）、`holding_float_pct`（相对这些持仓的成本）。
  `covered_days` 是有了结样本的事件日数。
- **`capital`**：`total_return_pct` 是复利总收益 = 区间最后一天总资产 ÷ 初始资金 − 1。总资产 = 现金 + 持仓按当日收盘价的市值（停牌按最近收盘价）。
  `max_drawdown`：`peak_date` 回撤前的高点日、`trough_date` 最低点日、`recovered_date` 回到高点的那天（`null` = 到区间结束没回去，或没有回撤过，看 `note`）。
  `flat_days_pct` 无持仓日占比（收盘时一只都没有的交易日 ÷ 区间交易日）。`pnl_matches` 是自检：总盈亏 = 已了结盈亏 + 浮动盈亏。
- **`position_impact`**：`slot_full` 因名额已满没买的信号数、`crowded` 同刻被挤掉的笔数，其余是别的没买原因的笔数；`risk_triggered` 风控触发次数。
- **`curve`**：区间内每个交易日一条。`position_pct` 仓位 %；`cap` 当天生效的仓位上限（成）；`no_new` 当天是否禁止开新仓。
  第一天只选股不买入，总资产等于初始资金。
- **`monthly_equity`**：按月的资金收益（月末总资产 ÷ 上月末总资产 − 1，第一个月对初始资金）。`monthly` 是按事件日所在月份的单笔统计，同第 3 节。
- **`strategies`**：各战法拆分。`selected` 该战法选中的股票·日；`top_ranked` 进了该战法每天前 N 的；`bought` 买进的；
  `duplicates_removed` 被判重去掉的；`pnl` 这条战法的盈亏（元，含持有中的浮动）；`stats` 是它自己的整套统计；
  `rejected_conditions` 同第 3 节（它用到的指标本机哪些日子没有）。
- **`split`**：单笔统计按事件日归段；`equity_return_pct` 是切分日前后两段的资金收益，是同一个账户接着记的（样本外开始时可能带着样本内买的持仓）。
- **样本去向 `funnel`**：`selected` = 各战法「条件满足 + 因缺数据无法判定」的股票·日逐条相加（同一只票被两条战法选中算两次，其中一次在 `duplicate`）。
  `items` 依次是（`id`）：`missing` 条件缺数据、`consecutive` 连续入选只算首次、`rank_cut` 排序后不在该战法每天前几只里、
  `gate_off` 启用条件不满足、`strategy_cap` 超出该战法每天候选上限、`duplicate` 被判重去掉、`mode_cap` 超出模式每天候选上限、
  `no_buy_data` 买入日还没有行情、`halted` 买入日停牌、`limit_open` 开盘涨停买不进、`no_open` 空仓未买（档位为 0 或风控禁开）、
  `already_held` 已持有、`slot_full` 名额已满未买、`crowded` 同刻被挤掉、`theme_full` 同题材已满未买、`no_quota` 额度不足未买、
  `ex_right` 面板缺口了结不计入、`holding` 还在持有、`counted` 计入统计。各项相加等于 `selected`，`sum_matches` 是自检。
- **样本明细 `samples`**：进了各战法每天前 N 的每一只（`missing` / `consecutive` / `rank_cut` 只有计数）。`status` 是上面 `gate_off` 起的那些 id。
  `strategy` 是模式里第几条战法（从 0 数），`strategy_name` 带版本；`shares` 买入股数、`amount` 买入金额（含费用）、`position_pct` 买入时占总资产 %；
  `pnl` 这一笔的盈亏（元）；持有中的另有 `float_pnl`、`float_return_pct`、`float_as_of`。没买进的这些字段是 `null`。
- **`statement`、`disclosures`** 必须随报告显示。

## 8. 模拟账本与次日计划

`mode_book`：给定模式、开始记账日和截至日，输出截至日（T 日）收盘后的账本和下一个交易日（T+1）的计划。

可选 `recent: true` 让同一次计算额外返回 `recent[]`，只含本轮推进中最近 20 个交易日内早于截至日的模拟账本，最后一天单独见 `sim`。每份账本的 `plan.screening[]` 按战法列出序号、名称、当日初筛候选数 `shortlist`、本日选入计划数 `taken`、缺数据数 `missing` 和未入选原因 `reason`。上日顺延的股票保留在 `candidates`，不计入本日的 `taken`。旧快照可能没有这个字段。
和模式回测是同一个模拟器、同一套口径；只用到日期 ≤ T 的面板。这是虚拟账户，不是真实成交，和用户真实的成交、持仓分开，服务端要分开存。

### 请求

```json
{"action": "mode_book", "mode": {"…": "模式 JSON"}, "start": "2026-11-02", "as_of": "2026-12-03",
 "capital": 200000, "commission_bps": 2.5, "slippage_pct": 0.1, "state": null, "include_state": true}
```

| 字段 | 默认 | 说明 |
|---|---|---|
| `start` | 必填 | 开始记账日。那天收盘后第一次选股，下一个交易日第一次买入。早于本机能用的行情起点时从起点记起，`sim.notes` 里说明 |
| `as_of` | 面板最后一天 | 截至日 T。不是交易日或面板还没到，就落到它之前最近的一个交易日并说明 |
| `capital` / `commission_bps` / `slippage_pct` | 同 `mode_run` | |
| `state` | `null` | 上一次返回的 `state`，原样传回来就从它记到的那天接着算；不给就从 `start` 从头算。两种算法结果相同（有测试守着） |
| `include_state` | `true` | `false` 时返回里 `state` 是 `null` |

`state` 是不透明的 JSON 对象（账户、持仓、待买候选、资金曲线、样本记录；几百 KB 以内，不含行情），服务端只管存和传回，不要读里面的字段。
它带着模式、资金、费率、开始记账日的指纹：这几样任一变了，带旧 `state` 会被拒绝（「账本状态和现在的模式或设置对不上」），应当不带 `state` 重算。
续算时引擎用面板重放之前 70 个交易日来预热，所以面板里要有 `state` 记到的那一天。
**回补了更早的历史之后**（面板起点前移会改变起点附近的连板数和除权因子），旧 `state` 仍能接着用，但它之前那些天是按旧面板算的；
要完全一致就不带 `state` 重算一遍。

拒绝的情形：模式没过校验、日期格式不对或在未来、开始记账日之后还没有算好的行情、`state` 对不上、面板空或正在重算（同第 3 节）。

### 返回

```json
{
  "statement": "历史统计不代表未来收益，不构成投资建议",
  "state": {"…": "不透明，下次原样传回"},
  "sim": {
    "statement": "历史统计不代表未来收益，不构成投资建议",
    "as_of": "2026-12-03", "start": "2026-11-02", "requested_start": "2026-11-02", "days": 24,
    "computed_at": "2026-12-03T21:30:00+08:00",
    "initial_capital": 200000.0, "equity": 204310.2, "cash": 124310.2, "market_value": 80000.0, "position_pct": 39.16,
    "day_pnl": 1210.0, "day_pnl_pct": 0.596, "total_pnl": 4310.2, "total_pnl_pct": 2.16,
    "peak_equity": 206000.0, "drawdown_pct": 0.82,
    "account": {"acct_holdings": 2.0, "acct_position_pct": 39.156, "acct_day_pnl_pct": 0.596, "acct_drawdown_pct": 0.82},
    "holdings": [{
      "code": "600000", "name": "…", "strategy": 0, "strategy_name": "首板（v3）", "strategy_id": "t_ab12", "strategy_version": 3,
      "event_date": "2026-12-01", "buy_date": "2026-12-02", "buy_price": 11.0, "shares": 3600, "cost": 39610.0,
      "last_price": 11.6, "last_price_date": "2026-12-03", "market_value": 41760.0, "float_pnl": 2150.0,
      "hold_float_pct": 5.43, "hold_days": 1, "weight_pct": 20.44, "themes": ["机器人"]
    }],
    "buys_today": [{"code": "…", "name": "…", "strategy": 0, "strategy_name": "首板（v3）", "event_date": "2026-12-02",
                    "price": 11.0, "shares": 3600, "amount": 39610.0, "position_pct": 19.5, "at": "开盘"}],
    "sells_today": [{"code": "…", "name": "…", "strategy": 0, "strategy_name": "首板（v3）", "buy_date": "2026-11-28",
                     "price": 9.4, "shares": 4000, "amount": 37580.0, "reason": "止损", "return_pct": -7.1, "pnl": -2870.0,
                     "at": "盘中或收盘"}],
    "skipped_today": [{"code": "…", "name": "…", "strategy": 1, "strategy_name": "二板确认", "event_date": "2026-12-02",
                       "status": "slot_full", "reason": "名额已满未买"}],
    "plan": {
      "for": "下一个交易日", "based_on": "2026-12-03",
      "open": true, "open_reason": "仓位上限 60%（默认档）",
      "cap_tenths": 6.0, "cap_amount": 122586.12, "tier": null, "position_tenths_now": 3.92,
      "free_slots": 3, "slots_freed_if_planned_sells_fill": 0, "max_holdings": 5,
      "risk_triggered": [],
      "candidates": [{
        "order": 1, "code": "688000", "name": "…", "strategy": 0, "strategy_name": "首板（v3）", "strategy_id": "t_ab12",
        "strategy_version": 3, "event_date": "2026-12-03", "rank_in_strategy": 1, "rank_by": "amount", "rank_by_label": "成交额",
        "rank_dir": "desc", "rank_value": 63.3327, "rank_text": "按「成交额」从大到小排在该战法当天第 1 名",
        "buy_at": "开盘", "planned_amount": 40862.04, "themes": ["芯片"], "deferred": false, "note": null
      }],
      "holdings": [{
        "code": "600000", "name": "…", "strategy": 0, "strategy_name": "首板（v3）", "strategy_id": "t_ab12", "strategy_version": 3,
        "buy_date": "2026-12-02", "hold_days": 1, "max_hold_days": 5, "days_left": 4,
        "latest_sell_date": "2026-12-09", "latest_sell_date_estimated": false,
        "latest_sell_text": "最晚再持有 4 个交易日，到期按收盘价卖出（2026-12-09，按交易所公布的休市安排）",
        "sell_conditions": [
          {"type": "stop_loss", "price": 10.23, "text": "止损：最低价跌到 10.23 元（买入价下方 7%）"},
          {"type": "board_break", "price": null, "text": "断板卖出：收盘没涨停，次日开盘卖"}
        ],
        "note": "任一条件触发即卖；跌停卖不出、停牌的日子顺延"
      }],
      "note": "候选按这个顺序在下一个交易日尝试买入；能不能买进、买多少，要到那天……逐只判。金额按今天收盘的总资产算。"
    },
    "rules_text": ["【战法 1】……"],
    "notes": [], "panel": {"first": "…", "last": "…", "days": 406, "pending": null, "updating": null},
    "costs": {"commission_bps": 2.5, "slippage_pct": 0.1, "ex_right": "adjust", "capital": 200000.0, "note": "…"},
    "note": "这是程序按模式里的规则逐日记的虚拟账户，不是真实成交，也和真实持仓分开。"
  }
}
```

全部模拟结果都在 `sim` 对象下（没有再逐个加 `sim_` 前缀）；固定的声明文字在顶层 `statement` 和 `sim.statement`，页面必须显示。

**账本（T 日收盘后）**

- `start` 实际开始记账日；`days` 已记了几个交易日；`computed_at` 算这一次的时刻（本机时区）。
- `equity` 总资产、`cash` 现金、`market_value` 持仓市值、`position_pct` 总仓位 %；`day_pnl` / `day_pnl_pct` 当日盈亏；
  `total_pnl` / `total_pnl_pct` 累计盈亏（相对初始资金）；`drawdown_pct` 自峰值回撤。`account` 是四个账户层指标当天的值。
- `holdings` 持仓表：`hold_float_pct`、`hold_days` 就是两个持仓层指标；`last_price` 是当日收盘价（停牌时是最近一个收盘，日期在 `last_price_date`）；
  `cost` 含买入费用。
- `buys_today` / `sells_today`：T 日当天的买入、卖出（卖出带 `reason`，与回测的 `exit_reason` 同一套文字；风控卖出是「风控清仓」「风控减仓」）。
  `skipped_today`：T 日当天没买成的候选和原因（`status` 是第 7 节样本去向的 id）。

**次日计划（T+1）**

- `open` 明日是否开仓，`open_reason` 是原因（仓位档位为 0、风控触发了哪一条、或正常的仓位上限说明）。
- `cap_tenths` / `cap_amount` 仓位上限（十分之一 / 元，按 T 日收盘总资产；页面显示成百分比）；`tier` 生效的是第几档（从 0 数，`null` = 默认档）；
  `position_tenths_now` 现在的仓位（十分之一）；`free_slots` 空余名额；`slots_freed_if_planned_sells_fill` 计划在明天开盘卖出的持仓只数（卖成了会多出这么多名额）。
- `risk_triggered`：T 日收盘触发的风控，`{rule(第几条), action, value, text, sell[要卖的代码]}`。
- `candidates` 候选票，`order` 是尝试买入的顺序。`rank_by*` / `rank_value` / `rank_text` 是排序依据；`planned_amount` 是按规则每只打算用的金额
  （不开仓时是 0；实际还受名额、同题材、剩余额度、现金、整手约束）；`deferred: true` 是更早选中、因停牌或涨停没买进、按战法的顺延规则再试的。
- `holdings` 每只持仓的处理：`sell_conditions` 是这只票所属战法的卖出条件，带价位的给了具体价格（止损价、止盈价、按到 T 日为止最高价算的移动止损价，
  跨除权已换算成当前价格口径）；`type: "pending"` 表示已经定了明天开盘卖（风控、断板观察、跌停顺延下来的）。
  `days_left` 还能持有几个交易日，`latest_sell_date` 最晚卖出日——先用面板里的交易日，再往后用深交所官方交易日历（`side/calendar.json`，`backfill calendar` 刷新）；日历覆盖到的 `latest_sell_date_estimated` 是 `false`，没覆盖到的才按工作日推算并标 `true`（页面这时带上「约」）。这些价位是用户自己规则里的卖出条件，不是目标价。
- 每只持仓多了 `hold_peak_pct`、`hold_drawdown_pct`、`hold_no_high_days`、`buy_time`、`dividends`；`sim` 多了 `dividends_today`、`dividends_total`、`open_gate`（as_of 那天收盘的开仓读数，结构同第 9 节）、`calendar`（`{days[], first, last, source}`：账本起点到 as_of 之间面板里真实有行情的交易日）；`plan.open_gate` 是 `{risk, score, blocked, enforced}`。
- **一次推进多天**：`mode_book` 带着 `state` 调用时，从 `state.as_of` 的下一个交易日一直记到 `as_of`（或面板最后一天），中间隔了几天都行；不带 `state` 就从 `start` 记到底。返回顶层的 `steps` 是这一次推进的逐日记录，每项 = 资金曲线的一个点（`date / equity / cash / market_value / position_pct / holdings / day_pnl / day_return_pct / drawdown_pct / cap / no_new / buys / sells / dividends`）加 `buys_list`、`sells_list`、`skipped_list`、`dividends_list`、`risk_triggered`、`next_cap`、`next_no_new`。`sim.buys_today` 等仍然只是最后一天的。
- 状态的 `schema` 现在是 3（2 加了分红和股数变化，3 加了峰值日龄 `peak_age`）：版本对不上的旧状态会被拒绝并提示「不带 state，从开始记账日重新算一遍」。

Python 侧的纯函数（服务端也可以直接看这两个的签名）：`portfolio.book_days(mode, days, start, config=, starts=, capital=, state=, calendar=)`
→ `{"sim", "state", "steps"}`（`days` 是截至 T 日的面板日列表）；`portfolio.run_mode_days(mode, days, start, end, …)` → 报告正文。

## 9. 开仓管理读数（`open_gate`）

代码在 `backtest/tactics/gate.py`，纯函数，不联网、不经模型。**全部是把已经发生的读数按固定公式折成分数和档位的分析框架，
不是买卖建议，也不预测以后**；返回里带 `statement`，页面要原样显示。公式是我们自己定的（`algo: true`），不是竞品的。

请求：

```json
{"action": "open_gate"}
{"action": "open_gate", "date": "2026-12-03", "config": {"risk": {"low_min": 70, "high_max": 30}}}
{"action": "open_gate", "session": "early", "readings": {"zt_count": 41, "zb_rate": 30, "up_ratio": 55, "…": "盯盘页在 10:30 定格的大盘读数"}}
```

- 不给 `readings`：读面板 `date`（默认最后一天）收盘后的大盘读数，`session` 只能是 `close`。
- 给 `readings`（指标 id → 数值，缺的就是缺数据）：服务端自己在盘中某一刻定格读数后传进来；`session`：`early` 早盘 / `late` 尾盘 / `close`，只是标签，公式相同。
- `config`：和模式的 `open_gate` 字段同一个结构，只写要改的部分；也可以直接把整个模式放进来（取它的 `open_gate`）。

默认配置（`gate.DEFAULT`）：

| 读数 | 公式 |
|---|---|
| 情绪指数 0–100 | 六项各自线性折成 0–100 分（两头截断）后按权重平均：涨停家数 20→0 分、100→100 分，权重 20；炸板率 50→0、15→100，权重 15；连板晋级率 10→0、50→100，权重 15；昨日涨停溢价 −3→0、4→100，权重 20；上涨占比 20→0、75→100，权重 15；跌停家数 30→0、2→100，权重 15。有数的分项权重不到一半时不出分 |
| 五档 | 分界 20 / 40 / 60 / 80：`ice` 冰点、`cold` 低迷、`neutral` 中性、`warm` 活跃、`hot` 高潮 |
| 多空日 | 五条判据：上证涨跌幅 ≥ 0%、上涨占比 ≥ 50%、昨日涨停溢价 ≥ 0%、炸板率 ≤ 35%、连板晋级率 ≥ 25%。满足 ≥ 4 条 `long` 多头日；≤ 1 条 `short` 空头日；其余 `neutral`。缺的判据足以改变结论时是 `null` |
| 开仓打分 0–100 | 情绪指数（0→0、100→100）权重 40；连板晋级率（10→50）15；昨日涨停溢价（−3→4）15；主线题材涨停家数 `main_zt_count`（3→10）15；上证距 20 日均线 `sh_ma20_dist`（−3→3）15 |
| 绝对规则 | 任一触发即 `blocked`：主线题材跌停 `main_dt_count` ≥ 2、龙头跌停 `leader_dt_count` ≥ 2、昨日最高板今日跌停 `prev_top_dt` |
| 开仓风险 | 绝对规则触发 = `high`；否则打分 ≥ `risk.low_min`（65）= `low`，≤ `risk.high_max`（35）= `high`，其间 `mid` |

配置结构：`{emotion: {items: [{ind, lo, hi, weight}], tiers: [四个分界]}, long_short: {criteria: [{ind, op, value}], long_min, short_max},
score: {items: […]}, rules: [{ind, op, value}], risk: {low_min, high_max}, enforce}`。`lo` 是 0 分的读数、`hi` 是 100 分的读数（`lo > hi` 表示越小越好）。
`ind` 可以是任何大盘层指标 id。`enforce` 只在模式回测和账本里生效（第 7 节）。校验错误的 `path` 形如 `open_gate.emotion.items[0]`。

返回：

```json
{
  "date": "2026-12-03", "session": "close", "session_label": "收盘", "source": "panel",
  "emotion": {"index": 59.8, "tier": "neutral", "tier_label": "中性", "tiers": [20, 40, 60, 80], "tier_labels": ["冰点", "低迷", "中性", "活跃", "高潮"],
              "items": [{"ind": "zt_count", "label": "涨停家数", "unit": "家", "raw": 88, "zero_at": 20, "full_at": 100, "weight": 20, "score": 85.0, "missing": false}]},
  "long_short": {"verdict": "neutral", "label": "中性日", "met": 3, "unknown": 0, "total": 5, "long_min": 4, "short_max": 1,
                 "criteria": [{"ind": "sh_index_pct", "text": "上证指数涨跌幅 ≥ 0%", "unit": "%", "raw": -0.21, "met": false}]},
  "score": {"value": 52.3, "items": [{"…": "同 emotion.items"}]},
  "rules": [{"ind": "prev_top_dt", "text": "昨日最高板今日跌停", "unit": "", "raw": false, "hit": false}],
  "blocked": false, "blocked_text": null, "risk": "mid", "risk_label": "中",
  "readings": {"…": "用到的原始读数"}, "config": {"…": "合并默认值后的配置"},
  "statement": "这是按固定公式把当日读数折算成的分数和档位，只描述已经发生的盘面，不构成投资建议，也不预测以后"
}
```

逐项、判据和绝对规则都带 `unit`（读数单位：家、只、%、分、板，没有单位是空字符串），和指标目录里同名指标一致；目录里没有的主线题材涨停 / 跌停家数（家）、上证收盘距 20 日均线（%）只在这里给。页面按它把读数写成「22 家」「1.58%」；判据和规则的 `text` 里的阈值也带单位（「炸板率 ≤ 35%」「主线题材跌停家数 ≥ 2 家」）。

面板里存的大盘层指标 `emotion_index`、`market_mood`、`long_short_day`、`open_score`、`open_risk` 用的是默认配置，可以直接写进择时、仓位档位、启用条件和风控。

## 10. 自定算法的口径（`algo: true`）

代码在 `backtest/tactics/readings.py`，每个面板日派生时算好存进面板（`market` 的扩展键、`themes` 题材表、`lead` 龙头名单）。只用当日和更早的数据。

**题材**：有成分快照时，题材 = 腾讯概念板块（成分 5 至 300 只）+ 全部申万二级行业。腾讯只提供当前成分，`backfill themes` 只能记录北京当天的名单。
面板使用选股当日或此前最近的有效快照，实际快照日期保留在 `themes.ref`。沿用更早的名单时，成分变化可能滞后。首次记录前缺少成分数据，不能回填未来成分。
主题材 = 一只股票所属题材里当日涨停家数最多的（平手取题材涨幅高的，再平手按名称）。

| 读数 | 算法 |
|---|---|
| 题材涨跌幅 | 成分股当日涨跌幅等权平均（不是流通市值加权） |
| 天梯等级 0–5 | 涨停 ≥ 10 且最高 ≥ 4 板 = 5；涨停 ≥ 7 或（≥ 5 且 ≥ 3 板）= 4；涨停 ≥ 5 或（≥ 3 且 ≥ 2 板）= 3；涨停 ≥ 3 = 2；有涨停 = 1；没有 = 0。强弱：4–5 强、2–3 中、0–1 弱 |
| 龙头池 | 当日涨停 ≥ 3 家的题材按（涨停家数、最高连板、涨幅）从大到小取前 5；涨停股 80% 以上已在更强的入池题材里的跳过（去掉同一批股票的重复题材） |
| 题材阶段（`theme_outlook`） | 今天入池且此前 5 日不在 = `new`；今天入池、昨天不在、此前 5 日在过 = `return`；连续在池 ≥ 3 日且排前 2 = `main`；其余在池 = `secondary`；昨天在池今天不在 = `fading`；否则 `none`。只描述今天，不预测明天 |
| 风向标 | 题材是不是前一交易日 / 今日龙头池前 3 名：`prev_top` / `today_top` / `both` / `none` |
| 主线 | 龙头池第一名；`theme_direction`：主线涨停不足 5 家 = `scattered`，与前一交易日主线相同 = `focused`，否则 `rotating` |
| 龙头 | 龙头池各题材的龙一（题材内连板数最高、同板数先封板的）+ 全市场最高板。`leader_dt_count` = 前一交易日的龙头今日跌停的只数 |
| 大盘周期 / 小周期 / 节奏 | 沿用 `cn_shortline_cycle`：涨停家数、最高连板、(1 − 炸板率) 在近 10 个面板日（小周期 5 个）窗口内各自归一化后取平均得分。窗口最低 = `ice`，最高 = `climax`，较前一日转弱 = `ebb`，其余在高低点下半 = `recover`、上半 = `rise`。节奏看得分最近两天的走向（阈值 0.03）：`up2 / up / flat / down / down2` |
| 当日行情 | 上涨占比 ≥ 70% `broad_up`；≤ 30% `broad_down`；上证涨而上涨占比 < 45% `index_only`；上证跌而上涨占比 > 55% `stocks_only`；其余 `mixed` |
| 趋势状态（`trend_outlook`） | 上证收盘 > 5 日均线 > 20 日均线 = `up`；收盘 < 5 日 < 20 日 = `down`；其余 `range`。只描述均线排列 |
| 多空强度 | (上涨家数 − 下跌家数) ÷ (上涨家数 + 下跌家数) × 100 |
| 距严重异动剩余 | 龙头池各题材龙一：min(100 − 近 10 日偏离值, 200 − 近 30 日偏离值)，取最小；偏离基准统一用上证指数，是近似 |
| 地位标签 | 全市场最高板（≥ 2 板）`mkt_leader`；主题材在池且是龙一 / 龙二 `theme_leader` / `theme_second`；主题材在池且涨幅排前 3 `front`；其余 `none` |

近 1 年涨停次数、封板成功率按这只股票自己最近 250 个面板日算（第 4 节「近 250 日涨停、触板次数」）；不足 120 日是缺数据。量比 = 当日成交量 ÷ 前 5 日平均成交量，前 5 日有停牌是缺数据。

## 11. 盘中口径

代码在 `backtest/tactics/intraday.py`。分钟线来自通达信历史逐笔合成的 1 分钟线（第 12 节），只覆盖分钟池。

- **时点**：`k = 0` 是 09:25 集合竞价撮合完的那一刻（当天有竞价成交时），之后每根 1 分钟线一个时点（这一分钟走完的那一刻）。没有成交的分钟没有线。
- **无前视**：时点 k 的读数只用这一刻及之前的成交。买点在时点 k 满足，按**下一根分钟线的开盘价**（加滑点、不超过涨停价）成交，不用同一分钟的收盘价。
- **买点组**：组与组之间任一满足即触发（先满足的组在前），组内要在同一个时点全部满足；缺数据的条件算不满足。
- **涨停买不进**：下一根开盘在涨停价（或加滑点越过涨停价）时不成交，继续等后面的触发；一天都没成交、且曾因涨停被挡过记 `limit_open`，否则记 `no_trigger`。
  `skip_limit_open: false` 时照买。
- **14:57 起不成交**（收盘集合竞价）。
- **缺分钟数据**：买入日这只股票没有分钟线（不在分钟池，或那天还没回补）记 `no_minute`，不顺延、不计入统计；报告漏斗里单列。
- 样本多三个字段：`buy_time`（成交时刻 HHMM）、`buy_group`（触发的是第几组，从 0 数）、`theme`（入选当天的主题材）。
- 盘中买入的那一笔，超额收益的基准用上证指数当日收盘（没有指数分钟线）。
- 各盘中指标的算法见 `indicators.json` 的 `note`；`i_mkt_rank` 只在当天分钟池里排、`i_theme_rank` 只在有分钟线的成分股里排，都是近似。

## 12. 旁路数据与回补

`<数据根>/tactics/side/`，代码在 `backtest/tactics/sources/`。面板派生时并进去；旁路数据变了，`panel update` / `panel rederive` 会把受影响的日子重算。

| 数据 | 来源 | 文件 | 说明 |
|---|---|---|---|
| 股本与分红送转 | 通达信除权除息 / 股本变迁（mootdx `xdxr`，每只一次请求） | `capital.json.gz` | 历史流通 A 股、总股本、每 10 股派现送转；北交所没有 |
| 龙虎榜 | 东财数据中心三张报表（上榜明细、买方席位、卖方席位） | `lhb/<年>/<日期>.json.gz` | 存报表原文里用得到的几列（含营业部编号和全称），不存分类结果；席位类型、游资名读的时候现算，和复盘页龙虎榜同一份规则（见下面「龙虎榜席位」） |
| 分钟线 | 通达信历史逐笔合成 1 分钟线（含 09:25 竞价那一笔） | `minute/<年>/<日期>.json.gz` | 分钟池 = 当日或前两个交易日触及过涨停的沪深股票；与日线成交量差 3% 以上的记进 `bad`、不用 |
| 题材成分 | 腾讯板块（概念 + 申万二级） | `themes/<日期>.json.gz` | 只有当前口径，按日落盘 |
| 交易日历 | 深交所官方 | `calendar.json` | 最晚卖出日用 |
| 市盈率、市净率 | 腾讯行情（`sources/valuation.py`） | `valuation/<年>/<日期>.json.gz` | 规则用到时按需取，不在 `daily` 里；见第 1 节 |
| 指数成分 | 中证 / 国证官网（`sources/indexes.py`） | `index/<id>.json` | 规则用到时按需取，每天最多一次 |

```
python -m backtest.tactics.sources.backfill status
python -m backtest.tactics.sources.backfill prepanel              # 16:45（面板更新之前）：交易日历、今天的题材成分快照（已有就跳过），只联网取数
python -m backtest.tactics.sources.backfill daily                 # 面板补到当天之后、21:00 夜间补齐：龙虎榜、分钟线、新股和除权的股本，面板增量重算
python -m backtest.tactics.sources.backfill rederive              # 21:00 夜间补齐开头：派生口径版本变了的整条重算，再同步列式文件
python -m backtest.tactics.sources.backfill nightly               # 夜里 02:00：股本每周全量、还缺席位原文的龙虎榜历史、整条重算兜底、列式文件同步、清理
python -m backtest.tactics.sources.backfill capital|lhb|themes|calendar|minute [--start --end --date --workers --limit --refresh]
```

每类一把文件锁（另一个进程在跑时直接拒绝，不排队）；都是断点续传，中断后同一条命令接着来；请求之间有间隔。

`prepanel` / `daily` / `rederive` / `nightly` 的口径（定时任务见 `orchestrator/src/finance/schedule.ts`）：

- **每个交易日的顺序**。当天的龙虎榜、分钟线（分钟池要看当天谁触及过涨停）和除权明细，都要等面板里有了当天才取得到；题材成分快照则要在面板派生当天之前就记在今天名下。
  所以是：16:45 `prepanel`（刷新交易日历、落今天的题材成分；收盘后成分不再变，这时取到的就是今天的）→ 17:30 `panel_update` 把面板补到当天
  （16:45 那趟没取成时，面板任务先再跑一次 `prepanel` 并等它取完）→ `daily`（取当天的龙虎榜、分钟线、除权股票的股本）；
  21:00 夜间补齐：派生口径版本变了先 `rederive`，面板没到当天再补面板，再跑一趟 `daily`，把晚到的龙虎榜、缺的分钟线当天夜里补上；
  夜里 02:00 跑 `nightly`（每天都跑，不看交易日）。
- **新旧口径不混算**。`panel_update` 和 `daily` 只算增量（新日子、旁路数据变了的日子）。派生口径版本（`DERIVE_VERSION`）变了、还没整条重算时，
  它们一天都不派生 —— 新日子接在旧口径的前一天上算就是新旧混算 —— 新下载的日子留在 `pending`（已下载、还没算好），回测读到的仍是全旧的那一段；
  21:00 的 `rederive` 从第一个旧口径的日子起整条重算（今天一起算上，服务器上 150 来天约两分钟），之后全是新口径。`rederive` 没做成时 02:00 的 `nightly` 兜底。
  待重算的起点在 `panel_status` 的 `rederive_due: {since, version, reason} | null`，`daily` 的返回里是 `panel.deferred`。
- **股本**（全量约半小时）：`daily` 只取股本表里还没有的新股，和最近 5 个面板日里除权因子不是 1、且上次取数早于除权日的股票；
  每 7 天一轮的全量兜底（解禁、增发这类不除权的股本变动靠它跟上，一轮可以跨几天跑完）只在 `nightly` 里做。每只股票记取数日 `at`，一轮取齐才记 `full_at`。
- **龙虎榜**：今天和昨天查到空榜不落盘（多半是还没发布），记进返回的 `lhb.pending`，下一趟再取；更早的日子空榜照落（查过，没有）。
  `daily` 只看最近 10 个面板日；`nightly` 看面板范围里的全部日子，从新到旧补还没有席位原文的，取到这一趟开跑后 35 分钟为止，没取完的天数在返回的 `lhb.left`，下一个夜里接着取。
  源站给空榜而本机那份有人上榜、有人上榜而席位表是空的、分页条数不够，都停下来写原因，不覆盖原来那份。
- **龙虎榜席位**（`lhb_seat_type`、`lhb_hot_money` 两个条件，数据组 `seat`）：谁上了榜、有哪几类席位、是哪几家游资，由 `sources/lhb.py` 的 `combine` 调复盘页那一份
  `review_dragon.combine_dragon` 算（每只股票选一个披露事件，席位按 `dragon_seats.py` 的对照表分类），所以同一只股票同一天，回测和复盘页分到的席位一样。
  席位说不准的（多日榜只按投资者类别给合计、融资买入达 50% 的榜只公布买方、融券卖出达 50% 的榜只公布卖方、当天明细还没补齐）是 `null`，条件按缺数据处理，不当成「没有游资」。
  面板每天记着席位按第几版对照表分的（`day_info[日期].seats`，没有席位原文的是 `null`）。`seat` 组的起点每次现算：最后一个「没按现在这版分过」的龙虎榜日之后，所以换表、补历史期间新旧两种分法不会拼在一起。
  北交所换代码以前的榜单，东财也改成了新代码；面板从头到尾按现在的代码存（第 4 节「北交所换代码」），两边对得上。
  换表（`SEATS_VERSION` 变了）不用重取，也不用升 `DERIVE_VERSION`：`rederive`、`nightly` 发现版本不一样就从那天起重分一遍；`daily`、`panel_update` 不管它。
- **最后一步让面板重算**：旁路文件新到的日子（指纹和派生时不一样）、分红送转明细这次才取到的除权日，从最早的那一天起重算；
  返回 `panel: {rederived_since: 日期或 null}`。面板正在被别的进程写时这一步记 `panel.error`，下一次 `panel_update` 会把指纹变了的日子补算。
  `rederive`、`nightly` 连派生口径版本变了的日子一起重算。最后把回测读的列式文件补到最新（`columnar`）。
- 返回：`prepanel` 是 `{calendar, themes}`；`daily` 是 `{themes, lhb: {fetched, stopped, left, pending[], days}, minute: {fetched, stopped, left, days}, capital: {fetched, failed, new, ex, full, full_at, changed_ex}, panel, columnar}`；
  `rederive` 是 `{panel, columnar}`；`nightly` 是 `{capital, lhb, panel, columnar, sweep}`（`sweep` 清掉换下来的旧版列式文件）。某一步出错是 `{error}`，不挡其余几步。
`side_status` 动作返回 `{capital: {codes, fetched_at}, lhb: {days, first, last, panel_days_missing}, minute: {…}, themes: {snapshots[]}, calendar: {through}, panel}`。
面板 `meta.json` 的 `columns` 多了 `cap / theme / roll / algo` 各组的 `start`；`lhb / seat / minute` 三组不存进 `meta.json`，`panel_status` 每次按逐日记录现算。`indicators` 动作据此给 `effective_start`。
面板日文件多了：行里的 `fs ts lhb seat hot mfs mot auc zt250 touch250 n250` 列、`xdiv`（当日除权的分红送转明细）、`themes`（题材表）、`lead`（龙头名单）、`side`。

## 13. 本次契约变化（给服务端和页面）

**新增的动作**

- `open_gate`（第 9 节）、`side_status`（第 12 节）。服务端的动作白名单要加上。
- `render`：规则文字的写法改了以后（如时刻类指标从 `925` 改写成 `09:25`），服务端用它一次刷新已存版本和旧报告的规则文字，不改规则本身。

**`indicators`**

- 目录从 47 项到 139 项；`layer` 多了 `intraday`；每项多了 `algo`（布尔）；`group` 多了 `cap lhb minute seal theme theme_any roll algo live`。
- `data_start` 可能是 `null`（`i_seal_fund`）。`effective_start` 为 `null` 的指标界面应当置灰并显示 `note`。
- `not_in_phase1` 每项的字段变成 `{label, indicator, reason, tried[]}`（以前是 `{label, reason}`）。
- 返回多了 `side`（各组数据本机起点）。
- `turnover`、`float_cap` 的 `group` 从 `pool` 改成 `cap`；`first_seal`、`broken_times` 改成 `seal`；`theme_zt_count`、`theme_max_lb`、`theme_rank` 改成 `theme_any`。
- `theme_recent_leader` 为可选择题材指标，例 `{"ind":"theme_recent_leader","op":"is","value":true,"param":5}`。N 为 1 至 20 个交易日，含选股日。选股日仍属于该题材，近 N 日至少一次在同一题材的当日题材表中列为龙一。可搭配个股条件「收盘涨停 = 否」。旧 `theme_role` 和 `theme_rank` 口径保持原样。
  - 每天用当时已记录的最近成分，非 ST 涨停股按连板数降序、首封时间升序（缺值排后）、成交额降序、代码升序定出龙一。不同于旧名次在首封相同时直接按代码排序。
  - 整个窗口须有连续有效的历史题材表及对应成分快照。回投、成分日期不符、窗口缺日、连板数不明导致龙一无法判定，均按缺数据处理。无涨停且记录完整时视为当日没有龙一。涨停原因词不能替代快照。
  - 命中正向条件时，战法和模式样本的可选字段 `leader_history` 记录 `{theme, date, days_ago, snapshot}`，依次为入选题材、最近一次龙一日、距选股日的交易日数和该次龙一使用的成分快照日。今日筛选在入选依据中回显。

**战法 AST**

- 新字段 `buy_groups`（最多 5 组）。有它时 `normalize` 把 `fill.at` 归成 `"intraday"`；`fill.at` 的合法值多了 `"intraday"`。
- `exits` 上限 6 → 8；新类型 `below_vwap {pct, after}`、`theme_fade {drop, when}`、`custom {mode, items, when}`；`board_break.when` 多了 `"watch"`，配 `days`。
- 自定义卖出条件（`custom.items`）可用持仓层、个股盘后层、大盘层指标。
- 规则文字多了【盘中买点】段；【选股范围】看题材那一行的文字变了。时刻类指标（单位 `HHMM`：`i_time`、`first_seal`）的值在规则文字里写成 `09:25`，存储仍是 HHMM 整数。错误文字里各层「能放在哪」的说法变了。

**战法回测报告**

- 漏斗多两项：`no_minute`（缺分钟数据）、`no_trigger`（盘中买点没有触发）；`limit_open` 的含义扩到「触发后下一分钟开在涨停价」。
- 样本多 `buy_time`、`buy_group`、`theme`；卖出原因多「跌破分时均价」「题材退潮」「自定义条件卖出」。
- 顶层多 `minute`：`{used, missing_hold_days, note}`（没用到分钟线时是 `null`）。

**模式**

- 模式顶层多 `open_gate`（默认 `null`）。
- 风控规则：`when` 多了 `"intraday"`（配 `at`）；`action` 多了 `"sell_matched"`；`close` 规则的条件可以用持仓层指标。
- 账户层多三个指标：`acct_candidates`、`acct_bought_today`、`acct_bought_pct`（今天买进的仓位，%；2026-12-25 前叫 `acct_bought_tenths`、单位是十分之一，服务端读模式库时把旧条件换成新写法、门槛乘 10）；持仓层多三个：`hold_peak_pct`、`hold_drawdown_pct`、`hold_no_high_days`。
- 记账口径变了（同一个模式、同一段区间，数字会和以前不一样）：每笔佣金最低 5 元；科创板 200 股起 1 股递增、北交所 100 股起 1 股递增；现金分红单独记、送转加股数；
  单笔 `return_pct` 按实际现金进出算。
- 模式回测报告：`capital` 多 `dividends`、`dividend_log[]`、`tracked {through, days, final, pnl, total_return_pct, still_holding, curve[], note}`；
  **`realized_pnl`、`float_pnl` 和样本是记到 `tracked.through` 的，`final` / `total_return_pct` / 资金曲线 / 最大回撤仍只算区间内**——页面如果把
  `final − initial` 和 `realized_pnl + float_pnl` 摆在一起，要用 `tracked.pnl` 对后者。
  样本多 `buy_time`、`buy_group`、`buy_commission`、`sell_commission`、`shares_sold`、`dividends`；买卖记录多 `commission`，买入的 `at` 可能是「盘中 HH:MM」。
  漏斗多 `no_minute`、`no_trigger`。`curve` 每个点多 `dividends`。`header.costs` 多 `min_commission`。
- `mode_book`：顶层多 `steps[]`；`sim` 多 `calendar`、`open_gate`、`dividends_today`、`dividends_total`；持仓多五个字段；`plan.open_gate`；
  `latest_sell_date_estimated` 不再恒为 `true`；候选的 `buy_at` 可能是「盘中买点」；状态 `schema` 1 → 2（后来又升到 3，见第 8 节），旧状态要重算。

**预设**

- `presets` 从 9 条到 12 条（`first_board_pullback` 首板回调、`zt_pullback_low_buy` 涨停回调低吸、`floor_to_ceiling` 地天板——带 `explore: true`，样本极少）；
  返回多 `buy_group_templates`（竞价弱转强、均价线上放量走强、炸板后回封前），每条带 `note`「示例参数，非推荐」。
- `presets` 的返回还带 `open_gate_default`：开仓判定的默认配置（第 9 节的 `gate.DEFAULT` 原样）。模式编辑器打开「开仓判定」时拿它当起点，权重和阈值不在页面上另抄一份。

**服务端要留意**

- 用到分钟线的回测（有 `buy_groups`、`below_vwap` 或盘中风控）每个交易日多读一个分钟文件，比纯日线慢，超时要放宽。
- 每天收盘后除了 `panel_update`，还要跑 `python -m backtest.tactics.sources.backfill`（没有对应的 CLI 动作，是单独的入口）：`panel_update` 之前 `prepanel`、之后 `daily`，
  21:00 先 `rederive`（口径变了时）再 `daily` 一趟，夜里 02:00 `nightly`，顺序和原因见第 12 节。不跑 `panel_update` 之后那趟 `daily` 的话，面板最后一天没有龙虎榜和分钟线，挂了盘中买点组的模式在账本里会记「缺分钟数据」。

### 2026-12-15 回测方法核对后的口径变化

用真实面板把三个预设战法近 12 个月的每一笔从原始行情独立重算了一遍（首板 1215 笔、涨停回调 1094 笔、空间龙头 394 笔），
对出来的问题和改法如下。说明文档见 `docs/backtest-audit-2026-12.md`。

**结果会变的（改了规矩）**

- 面板派生版本 5 → 6：停牌缺行后连板、除权因子、上市天数接着停牌前算（第 4 节「停牌缺行」）。
  连板数、`lb`、`max_lb`、`xr`、`ld`、`nolimit` 以及建在它们上面的读数在这些股票复牌后的日子里会变。
- 买入日面板里没有这只股票的行：`no_buy_data` → `halted`，并按 `defer_days` 顺延。
- 盘中卖点触发时封在跌停：当天打开就当天卖，不再一律顺延到次日开盘（第 6 节）。
- 同日多条价格线：分钟线没覆盖到日线极值时不再把没有时刻的那条当成最早；两条向下的线不再记 `ambiguous`（第 6 节）。
- 净值路径：持仓停牌（缺行）沿用前值，不再整条作废。

**只加字段、原字段口径不变的**

- 样本：`buy_day_amount`、`open_auction_amount`。
- `audit.tail`、`audit.liquidity`；`audit.windows[]` 加 `event_n / event_avg_pct / event_win_pct`。
- `split.embargo`。
- `nav.avg_position_pct`、`nav.suspended_marks`；`stats.nav_avg_position_pct`。
- `disclosures` 加了三条（不按成交量限制买入量、停牌缺行与连板口径、区间末尾与分窗的偏差）。

### 2026-12-25 龙虎榜、分钟线从哪天起能用

原来从头往后数，碰到没有数据的日子就把起点清空。每天 17:30 面板先补到当天、当天的龙虎榜和分钟线还没取到的那一阵，起点就是空的，用到「上龙虎榜」和盘中买点的条件整段历史都按缺数据算，回测一笔都选不出来。
派生口径升级后等整条重算的那几个小时，连板数的起点也会这样被清空。

- 起点按第 4 节 `columns` 的写法算（`panel.latest_run`），只看已算好的日子。末尾没取到的几天自己是缺数据，前面照常；中间有洞的仍从洞之后算。
- `columns.lhb / minute` 不再存进 `meta.json`，`panel_status` 每次现算，所以换代码后马上生效，不用重算面板。`days` 和 `coverage` 里这两组的逐日清单从「有数据的全部日子」改成「从起点起能用的日子」，中间有洞时会变少。
- `rejected_conditions` 补上了起点之后整天没取到的日子，数的是条件真正要看的那天（第 3 节「被拒绝的条件」）。盘中买点和自定义卖出条件的 `handling` 换成了各自真正的处理办法。
- 面板的逐日数据、派生版本和其余读数都没变。

### 2026-12-25 龙虎榜席位换成和复盘页同一张对照表

原来 `lhb_seat_type`、`lhb_hot_money` 按写死的 52 个营业部全称分，落盘只存分类结果；复盘页换表以后，同一个词「游资」在站内有两个口径。现在两处是同一份规则（第 12 节「龙虎榜席位」）。

- 可选项：`lhb_seat_type` 多了 `quant` 量化、`retail` 拉萨天团，`hot` 只剩对照表里的知名游资；`lhb_hot_money` 从自由填的文字改成枚举，可选的就是对照表里的游资叫法。两项的 `group` 从 `lhb` 改成 `seat`，`approx` 是 `true`。
- 原来能填、现在不收的叫法（「T王」「量化打板」「量化基金」「佛山系」等）过不了校验，错误文字写明改成什么（`ast.py` 的 `MOVED_SEATS`）。已存的战法不改写：
  服务端打开战法页时把已存版本重新校验一遍（`VERSION_RULES_REV`），过不了的在那个版本上记 `problems[]`，页面写出来；引用它的模式里那条战法的 `refs[].state` 是 `invalid`（带 `problem`、`fixed`），`problems[]` 写明先改哪条。
- 一只股票同一天上几张榜时只看一张（单日榜优先，再比成交额），不再把几张榜的席位合在一起；沪市同一家营业部买卖两边都上榜的算一家。这两点和复盘页一致。
- 旧格式文件（没有 `format`）只认「谁上了榜」，席位是 `null`，由 `daily`、`nightly` 重取成新格式。`DERIVE_VERSION` 没变，别的读数不重算、不受影响。

### 2026-12-25 北交所换代码前后接成一条

面板派生版本 6 → 7：换代码以前的日子也用现在的代码（第 4 节「北交所换代码」）。沪深股票的行逐字段不变。北交所股票会变的：

- `lhb`、`seat`、`hot`：换代码以前的上榜原来一只都对不上，一律算没上榜；现在和东财原文逐只对得上。
- `zt250`、`touch250`、`n250`：原来在换代码那天从 1 重新数，之后 250 个交易日里都偏少。
- `ld`、`ld_approx`：老代码查不到上市日期，原来面板起点那天记成「很久以前上市」（1000000），换代码那天再改成估算值；现在和沪深股票同一套办法：
  面板起点那天按上市日期推算，之后每天加一。
- `streak`、`lb`、`xr` 和按代码接起来算的 N 日读数（涨幅、均线、新高、前 N 日涨停次数等）：跨过换代码那天的接着算。
- `nolimit`、`up`、`dn`、`zt`：停牌到面板开始以后才复牌的老股，原来当成新股第一天、不设涨跌幅。2024-12-02 起的面板里只有一处：920174 在 2024-12-10 复牌一字涨停，
  现在算涨停，当天的涨停家数和次日的打板溢价、晋级率跟着动。

剔除了北交所的战法，回测逐笔不变。没剔除的，信号日在换代码前后那一段可能变：北交所股票补上来会占名额；排序并列时按代码从小到大取，它们现在排在沪深后面；
报告的「随机对照」（`controls.pool`）按代码次序洗牌抽取，也会换票。31 条预设战法里只有「空间龙头」（`space_leader`）没剔除，2025-01-02 至 2026-12-18 的 723 笔入选和收益不变，只换了对照。

### 2026-12-25 进退市整理期、恢复上市的第一天不设涨跌幅

面板派生版本 7 → 8（第 4 节「进退市整理期、恢复上市的第一天」）。原来这一天按普通涨跌幅算：600225 退市卓朗 2025-02-07 从 1.24 跌到 0.30，
记成跌停，手上的票那天卖不掉。改前改后逐日、逐只、逐列比过（2022-01-04 至 2026-12-21，1203 天、632.8 万只次），变的只有：

- 109 行：108 只股票进退市整理期的第一天，加盈方微（000670）2022-08-22 恢复上市那天。`nolimit` 变成真，`up`、`dn` 变空；
  `dt` 去掉 106 个，`touch_dt` 去掉 108 个；盈方微那天的 `zt`、`touch`、`yz` 去掉，`streak`、`lb` 归 0。价格越过涨跌停价的行从 109 降到 0。
- 盈方微之后 249 个面板日（到 2023-08-31）的 `zt250`、`touch250` 各少 1，少的就是那天误记的涨停。
- 当天的大盘读数，共 65 天：64 天的 `dt_count`、`down_count` 少了，最多的是 2022-05-25（跌停 15 → 10）；`stock_count` 65 天都少，最多少 6 只；
  `emotion_index` 46 天有变化，中位 0.6，最多 2.6（2022-05-25，88.1 → 90.7）；`market_mood` 两天换档（2023-06-15 低迷 → 中性，2025-06-30 活跃 → 高潮）；
  `avg_pct`、`up_ratio`、`avg_pullback`、`above_vwap_ratio` 最多差 0.11 个百分点，`bull_bear_strength` 最多差 0.22。
  盈方微那天另外少一家涨停、一家首板、一家上涨，`zb_rate`、`cycle_score` 跟着变。
- 次日的大盘读数，只有盈方微之后的 2022-08-23：`zt_premium` 1.18 → 1.63，`promote_rate` 21.74 → 22.06，`promote_1to2` 15.38 → 15.69，
  `emotion_index` 58.2 → 59.6。题材读数没有变。

战法回测的变化：

- 31 条预设（2025-01-02 至 2026-12-18）只有「冰点首板」（`ice_point_first_board`，已归档）变了。它的择时有一条是跌停不少于 20 家，2025-06-24、2026-03-31
  两天从 20 家变成 19 家，不再选股，各少 5 笔。随程序发布的历史战绩（`tacticHistory.json`）里它近 12 个月从 −14.67%、507 笔变成 −14.47%、502 笔，
  候选索引（`presetSignals.json`）少了 2026-03-31 那 5 只，两份都已重算；其余 30 条的曲线一处不差，三套系统示例模式的复核结果逐字相同。
- 用户自己的战法：手上的票进整理期，第一天就按到期或止损卖掉，原来顺延到第二天或更晚；用「收盘跌停」「盘中触及跌停」选股的不再选中这一天；
  拿跌停家数、情绪指数、大盘情绪定门槛的，读数刚好跨线的那几天会变。

### 2026-12-25 近 250 日次数：往后加一天和整条重算算成一样

面板派生版本 8 → 9（第 4 节「近 250 日涨停、触板次数」）。整条重算的结果没变：改前改后各重算一遍，498 天（2024-12-02 至 2026-12-18）、
1203 天（2022-01-04 至 2026-12-21）逐个日文件一字不差。变的是平时一天一天加上去的日子：

- 原来往后加一天只重放前 260 个交易日，近一年停牌超过 10 天的股票凑不满 250 天，`zt250`、`touch250`、`n250` 偏小，别的列都对。
  抽查过的日子每天 3 到 11 只：000004 在 2026-07-09 涨停 43 记成 36、触板 58 记成 48；300225 在 2026-06-01 涨停 2 记成 1、天数 250 记成 220。
- 停牌超过 260 个交易日再复牌的，原来还会被当成新股（那天不设涨跌幅、连板和上市天数从头数）。2022 年以来的面板里没有这样的股票，停牌后又复牌的最长隔了 78 个交易日。
- 改后真实面板上 23 个日子逐日接着算，和整条重算逐字节一样，其中 5 天按龙虎榜、分钟线晚到的情形算了两遍。

战法回测：31 条预设都没用到近 1 年涨停次数、封板成功率，`tacticHistory.json`、`presetSignals.json` 重算后逐字节没变，三套系统示例模式的复核结果逐字相同。
用户自己的战法用到这两个指标的，信号日在平时加上去的那些日子里、又碰上近一年停过牌的股票，才可能变。

## 14. 今日入选（`today`）

按一条战法的盘后选股层（股票池、择时、择题材、择股、排序取前几只），在面板里最近一个已算好派生数据的交易日（= 最近一个已收盘交易日）选一次。
和回测同一个引擎、同一套取值，只是不成交、不判卖点；不经过模型，结果是规则的确定性结果，不是买卖建议。代码在 `backtest/tactics/today.py`。

请求：`{action: "today", tactic, date?: "YYYY-MM-DD", context?: {watchlist}}`。不带 `date` 看面板最后一天。

拒绝（`refused`）：规则没通过校验；日期格式不对；未来日期；面板里没有这一天（非交易日、超出面板范围）。

`result`：

```
{
  date, panel: {first, last}, tactic_name, rules_text[],
  timing: {result: true|false|null, mode, items[{condition, value, ok, reason}]},   // 择时是全市场的；null = 缺数据，这一天不判入选
  rank: {text, top, skip_prev_selected},
  buy_at,                                    // 「下一个交易日开盘」之类
  picks[{order, code, name, theme, rank_value, rank_shown, rank_text,
         basis[{section, kind: "exclude"|"require", condition, value, ok}]}],   // 逐条依据；exclude 的 ok = 没触发
  counts: {stocks, passed, missing, consecutive, rank_cut, picked},
  consecutive[{code, name}],                 // 规则要去连续入选时，前一交易日也满足的（最多列 30）
  rank_cut[{code, name, rank_shown}],        // 符合条件但排在前 top 名之后的（最多列 30）
  missing[{code, name, conditions[{section, condition, reason}]}],   // 缺数据、无法判定的，写明哪一条缺、为什么（最多列 100，总数看 counts.missing）
  missing_by_condition[{condition, count}],
  notes[],                                   // 估值口径、指数成分日期、自选没拿到、面板正在更新、有盘中买点组等
  computed_at, statement, note
}
```

- 缺数据的股票不当成不满足，也不当成 0，单独列出。
- 预热：从目标日往前取 `WARMUP_DAYS` 个交易日喂引擎，前一交易日按同样规则选一次，用来判「前一交易日已入选」。
- 有盘中买点组（`buy_groups`）的战法，这里只列盘后选出的股票，`notes` 里写明盘中要到下一个交易日逐分钟判。

服务端（`orchestrator/src/finance/tactics.ts`）：`POST /view/tactics {action: "today", preset} | {action: "today", tactic_id, version?}`，可带 `date`；
返回 `{ok: true, owner, today: result}` 或 `{ok: false, owner, refused}`；Python 出错时报 `tactics_unavailable`「今日入选没算成：…」。超时 3 分钟（可能要先取估值和指数成分）。
战法和入选结果不登记给 AI，不进台账；规则里用到「在我的自选里」时，服务端只读自选台账里的 6 位代码随请求带上（`tactic_watchlist.ts`）。

**预设**：加 `space_leader` 空间龙头（股票池剔除 ST；择股「是否全市场最高板：是」；按成交额从大到小取前 10；次日开盘买；断板当天卖、止损 7%；默认看 1 日）。示例参数，非推荐。

**一次性迁移**：原「模式研究」的 `<数据根>/mode-studio.json` 里的规则，战法页第一次读视图时搬进「我的战法」（`orchestrator/src/finance/tactic_migrate.ts`）：
只搬股票池和择股（持仓范围跳过并记下）；卖出用编辑器新建战法的默认（次日开盘买、无卖出条件、看 1/3/5/10 日、默认 5 日）；
战法 id 由原规则 id 定出来，重复跑不会重复建；搬完把源文件改名为 `mode-studio.migrated-<日期>.json`，记录写在 `tactics/mode-studio-migration.json`。

## 望月分时模拟

交易模式页的专用分时账户沿用模式与战法的分栏布局。左侧设置账户、持仓限制和模拟区间，右侧启停容量、试仓、回流、接力四组战法和调整各组原始预算的倍率。分时账户与日线规则、个人交易日志分别保存，不读取个人成交，不接收外部候选、历史信号或模拟订单。

- `POST /view/tactics` 的 `intraday_status` 读取可用日历，`intraday_get` 读取版本、进度与上次结果。修改带 `base_version` 和 `settings`，操作包括 `intraday_save`、`intraday_run`、`intraday_solo`、`intraday_prepare` 和 `intraday_live`。单组和单组补齐传 `solo` 下标。取消用 `intraday_cancel` 和 `run_id`。组合、单组、盘中各保留最近一份完整报告。失败不替换报告。
- 确定性入口为 `python -m backtest.tactics.intraday_mode`，标准输入输出各一份 JSON。支持 `status`、`prepare`、`backtest`、`live`。准备会联网补齐行情并重算。历史回测只读日线、分钟线和行情分类。盘中只用当日有效报价与已完成的分钟，禁止调用方指定时钟。交易日历不符、前一交易日未补齐或当日有效覆盖不足 95% 会拒绝更新。
- 日期为北京时间。回测前预留 65 个历史交易日，模拟最长 250 个交易日。行业优先取上月最后一个交易日，涨停原因最多向前回看 45 日。回访名单由本次模拟从起点开始滚动积累，最多保留 20 个交易日。更改起点会影响入选及持仓。历史缺失显示在 `coverage` 和 `warnings`，缺失成交不做日线插值。
- `scales` 按上述四组顺序，0 关闭，0.5 至 1.5 为倍率。默认 `capital` 为 200000 元，`slots` 为 3，`cap` 为 55%，`target` 为 45%，`addCap` 为 65%，`review` 为 950。每天最多新开 4 只和加仓 1 只。总开关 `add` 下的 `addTypes` 依次控制试仓晋级、观察仓小加和重仓追加，默认全开。重仓和观察仓的复核、减仓和退出不依赖加仓开关。
- 成交按 T+1 可卖数量、可用现金、涨跌停、最小申报量和费用校验。预设退出按开盘价，其余按下一分钟开盘价及该分钟成交量的 10% 上限模拟。单边滑点 `slippageBps` 默认 10 个基点，支持 5 至 30，每档 5。曲线按日末或盘中最新标记价计值，回撤取日级权益。分组贡献以现金流、分红及期末未平仓市值合计除以初始本金，单位为百分点。单组收益另起独立模拟账户计算。
- 仅用户选择盘中选股后读取实时行情，自动刷新限于前台启用期间。会话不下单，结果不进入 AI 或真实台账。历史统计不代表未来收益，不构成投资建议。
