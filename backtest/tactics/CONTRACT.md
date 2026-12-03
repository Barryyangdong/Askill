# 战法契约（第一期）

「战法」是用户配置的一条买卖规则。规则由程序确定性回测，不经模型；模型拿不到也改不了这里的任何数字。
前端和 Node 侧按本文件对接。字段以本文件和 `indicators.json` 为准，两者冲突时以代码为准并请改文档。

- 入口：`python -m backtest.tactics.cli`（stdin 一份 JSON 请求，stdout 一份 JSON 结果）
- 指标目录：`backtest/tactics/indicators.json`
- 预设战法：`backtest/tactics/presets.json`
- 第一期没有的指标：`backtest/tactics/not_in_phase1.json`（也见本文第 5 节）
- 面板：`<数据根>/tactics/panel/<年>/<日期>.json.gz` 与 `meta.json`。数据根 = 环境变量 `VRA_DATA_ROOT`，否则仓库下 `.local/`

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
| `indicators` | 无 | `{indicators[], panel, not_in_phase1[], note}` |
| `presets` | 无 | `{note, presets[{id, note, description, tactic, valid, rules_text[]}]}` |
| `validate` | `tactic` | `{valid, errors[{path, message}], rules[{section, text}], rules_text[], tactic(补完默认值)}` |
| `run` | `tactic`、`range`、可选设置 | 回测报告，见第 3 节 |
| `panel_status` | 无 | 面板覆盖范围与缺口，见第 4 节 |
| `panel_update` | 无 | `{fetched[], stopped, status}`：补到最近交易日（联网，慢） |
| `panel_build` | `start`、`end` | 同上：回补一段历史（联网，每个交易日约 10 秒外加限速） |

可以用 `python -m backtest.tactics.cli`，也可以直接 `python backtest/tactics/cli.py`。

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

- `layer`：`market`（只能放在择时）、`theme`（只能放在择题材）、`stock`（股票池和择股）。
- `type`：`number` / `bool` / `enum`（带 `values: [{value, label}]`）/ `text`（题材词）。
- `ops`：这个指标能用的比较符。`number` 是 `>= <= > < between`；`bool` 是 `is`；`enum` 和 `text` 是 `is in not_in`。
- `offsets`：能不能取 T−1、T−2（`false` 的只能取 T 日）。
- `param`：带参数 N 的指标给出范围和默认值；没有参数的是 `null`。标签里的「N」渲染时替换成实际值。
- `group`：数据分组，决定本机从哪天起有数——`daily`（当日日线自算）、`prev`（要用到前一交易日）、`lb`（连板数）、`pool`（涨停池快照）。
- `data_start`：源头上最早能有数的日子。`pool` 组写的是本机最早一份快照的日子（2026-11-23），换一台机器会不同。
- `approx`：近似口径（`st`、`list_days`）。
- `rankable`：能不能当排序依据（个股层的数值指标）。

`indicators` 动作在每一项上多返回两个字段：`effective_start`（本机实际从哪天起有数，`null` = 本机完全没有）和 `available`。
界面应当按 `effective_start` 提示，而不是静态的 `data_start`。

### 第一期的 41 个指标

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
题材 = 当日涨停原因按「+」拆开的题材词；一只股票可以属于多个题材。

口径要点：

- 涨停 = 收盘价 ≥ 涨停价；炸板 = 最高价触及涨停价而收盘没封住；一字 = 最低价 ≥ 涨停价。
- 涨跌停价 = 前收 × (1 ± 比例)，Decimal 四舍五入到分；比例和新股不设涨跌幅的天数取自 `backtest/engines/china_a.py`
  （主板 10%、主板 ST 5%（2026-07-06 起 10%）、创业板 / 科创板 20%、北交所 30%；新股上市头几天不设涨跌幅，不算涨停）。
  北交所例外：涨停价向下取到分、跌停价向上取到分。`china_a.py` 对北交所也是四舍五入，与真实涨停价对拍会高 1 分，这里单独处理（见 `limits.limit_prices`）。
- 大盘层的涨停、炸板、连板不含 ST 和不设涨跌幅的新股，跌停含 ST（与 `scripts/build_market_history.py` 相同）。
  昨日涨停溢价取的是中位数。
- 连板数从面板起点起数。面板第一天就在涨停的股票不知道是第几板，在它断板之前 `lb` 是缺数据；
  那几天的 `max_lb`、`first_board_count`、`multi_board_count` 也是缺数据。
- 带 N 的指标按股票自己的连续面板日算，不足 N 天是缺数据。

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
| `rank.top` | `5` | 每天取前几只，1–50 |
| `rank.skip_prev_selected` | `true` | 先去掉前一交易日条件已满足的（连续入选只算首次），再排序取前 N |
| `fill.at` | `open` | `open` T+1 开盘价买 / `close` T+1 收盘价买 |
| `fill.skip_limit_open` | `true` | 开盘（`close` 时是收盘）在涨停价，或加上滑点会越过涨停价，视为买不进 |
| `fill.defer_days` | `0` | 买不进或停牌最多顺延几个交易日，0–5 |
| `exits` | `[]` | 卖点，可叠加，同一类型只能一条，最多 6 条 |
| `hold_days` | `[1,3,5,10]` | 最长持有的档位，1–60 的整数，最多 6 档，各档同时回测 |
| `default_hold` | 最大的一档 | 报告的主统计、漏斗、明细按这一档 |
| `expire_at` | `close` | 到期 `open` 开盘卖 / `close` 收盘卖 |
| `defer_on_limit_down` | `true` | 跌停卖不出顺延到能卖出的那天 |

卖点：

| type | 参数 | 判法（日线） |
|---|---|---|
| `board_break` | `when`: `same_day` / `observe` | 当日收盘没涨停。`same_day` 当天收盘卖；`observe` 次日开盘卖 |
| `stop_loss` | `pct` (0, 50] | 当日最低价 ≤ 买入价 × (1 − pct%)。成交价取开盘价和止损价里较低的 |
| `take_profit` | `pct` | 当日最高价 ≥ 买入价 × (1 + pct%)。成交价取开盘价和止盈价里较高的 |
| `trailing` | `pct` | 当日最低价 ≤ 买入后（到前一日为止）最高价 × (1 − pct%) |
| `limit_broken` | 无 | 当日炸板（触及涨停没封住），当天收盘卖 |

同一天多个卖点触发时的顺序：开盘的卖单（顺延下来的、到期开盘卖）→ 盘中的止损 / 移动止损（取先触及的那个）→ 止盈 → 收盘的断板、炸板、到期。
止损和止盈同一天都触及时按止损算。**买入当天不能卖（T+1）**；买入当天收盘就断板或炸板的，最早次日开盘卖。
「跌破分时均价」「题材退潮」第一期不支持，写了会被校验拒绝。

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
    "【择时】（全部满足）涨停家数 ≥ 30 家；T−1 日 炸板率 ≤ 40%",
    "【择股】（全部满足）连板数 = 2 板；一字涨停：否；近 10 日涨幅 ≤ 40%",
    "【每天取前几只】先去掉前一交易日已入选的，再按「成交额」从大到小取前 5 只（同值按代码顺序）",
    "【回测成交】T 日收盘后选股，T+1 开盘价买入；开盘即涨停视为买不进；买不进或停牌不顺延，这一笔不计入",
    "【卖点】断板卖出（收盘没涨停，当天收盘卖）；止损 7%（相对买入价）；止盈 20%（相对买入价）；移动止损 8%（从买入后最高价回落）；炸板卖出（触及涨停没封住，当天收盘卖）（任一触发即卖；买入当天不能卖）",
    "【最长持有】1 / 3 / 5 / 10 个交易日分别回测，默认看 10 日；到期按收盘价卖出；跌停卖不出顺延到能卖出的那天"
  ],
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

区间会被夹到面板覆盖范围内（头部 `notes` 里说明）；结束日在未来、与面板没有交集、面板是空的，都是 `refused`。

### 报告

```json
{
  "header": {
    "ran_at": "2026-12-03T19:02:11+08:00",
    "data_as_of": "2026-12-02",
    "range": {"requested_start": "2026-09-01", "requested_end": "2026-12-02", "start": "2026-09-01", "end": "2026-12-02"},
    "trading_days": 60,
    "panel": {"first": "2026-08-20", "last": "2026-12-02", "days": 68},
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
    "covered_days": 52, "total_days": 60, "low_sample": false, "low_sample_reason": null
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

- **统计**（`stats`、`tiers[].stats`、`split.*.stats` 同一形状）：收益单位是 %，已扣佣金、印花税、过户费和滑点。
  `n < 20` 时 `avg_return`、`avg_return_ci90`、`avg_excess`、`profit_loss_ratio` 是 `null`，`low_sample: true`，原因在 `low_sample_reason`；
  胜率、中位数、最大单笔盈亏、最长连亏仍给。`n = 0` 时全部是 `null`。
- **超额**：这一笔的净收益 − 同一买卖时点的上证指数涨跌幅（开盘对开盘、收盘对收盘；盘中触发的卖出按当日指数收盘）。
- **90% 区间**：正态近似（均值 ± 1.645 × 标准差 ÷ √n）。样本之间不独立，区间偏窄。
- **按月**：按事件日所在月份；`n < 10` 的月份 `low_sample: true`，界面淡化。
- **样本内外**：按事件日先后切，`split_date` 起是样本外；两段同一套规则，各自统计。`oos_ratio = 0` 时 `split` 是 `null`；交易日太少切不出时 `split_date` 是 `null`。
- **漏斗**：按默认持有档统计，`items` 各项相加等于 `selected`（`sum_matches` 是自检）。
  选中 = 条件满足的股票·日 + 因缺数据无法判定的股票·日。`passed_before_rank` 是条件满足的股票·日数（排序之前）。
- **样本明细**：只列排序后进入前 N 的样本（计入、持有中、除权剔除、买入日停牌、涨停买不进、买入日还没有行情）。
  缺数据、连续入选、排序被挤掉的只有计数；缺数据另给 `missing_by_condition` 和最多 50 条 `missing_examples`。
  `status`：`counted` / `holding` / `ex_right` / `halted` / `limit_open` / `no_buy_data`。
  `holding: true` 的样本没有 `return_pct`，`float_return_pct` 是按面板最后一个收盘价算的浮动收益（不含卖出费用），不进统计。
  `tiers` 是每一档自己的结果；顶层的卖出字段是默认档。
- **被拒绝的条件**：条件用到的指标在回测区间的一部分（或全部）交易日里本机没有数据。这些日子里该条件不参与判定，
  受影响的股票记入「条件缺数据」，既不当满足也不当不满足。`data_start: null` = 本机完全没有这个指标。排序依据也会列在这里。
- **`disclosures`** 必须随报告显示。

## 4. 面板

`panel_status` 的返回：

```json
{
  "empty": false, "first": "2026-08-20", "last": "2026-12-02", "days": 68,
  "no_package": ["2026-10-01"], "failed": {}, "gaps": [], "pool_days": ["2026-11-23"],
  "columns": {
    "daily": {"start": "2026-08-20", "source": "…", "note": "…"},
    "prev": {"start": "2026-08-21", "source": "…", "note": "…"},
    "lb": {"start": "2026-08-28", "source": "…", "note": "…"},
    "pool": {"start": "2026-11-23", "source": "…", "days": 7, "note": "…"}
  },
  "built_at": "2026-12-03T18:50:00+08:00", "source_first_day": "2022-01-04", "note": "…"
}
```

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

### ST 与上市天数

- ST：当日盘后包里的简称带 `ST`（盘后包的简称是当日口径，XD、N、C 等前缀也在）。按字面判，标为近似。
  `knowledge/market/stock-name-history.json` 的历次简称有不少区间没有确切日期，没有拿来当主判据。
- 上市交易日数：上市日取自 `stock-name-history.json`。面板起点之后上市的逐日数，是准的；
  起点之前上市的按自然日 × 244 ÷ 365 估算，标为近似。新股头几天是否不设涨跌幅，按上市日与当日简称的 N / C 前缀判。

## 5. 第一期没有的指标

| 没有的 | 原因 |
|---|---|
| 量比、分时量能 | 要分钟线或逐笔成交；盘后包只有日线 |
| 集合竞价（竞价涨幅、竞价量额、竞价弱转强） | 没有可回补的历史竞价数据；现有竞价端点只有当天 |
| 全部盘中指标与盘中买点组 | 没有历史分钟线面板；第一期只在收盘后选股、T+1 开盘或收盘成交 |
| 历史概念 / 行业归属 | 概念成分只有当前口径，用当前归属回测是前视 |
| 题材等级、题材天梯、题材资金流向 | 需要逐日的题材定级和资金流历史，本机没有 |
| 龙头 / 领涨等地位标签（按题材全体成分股排） | 题材层只有涨停原因快照，看不到没涨停的成分股 |
| 全市场任意日的换手率、流通市值 | 盘后包没有股本；这两项只在涨停池快照里有，且只覆盖当日涨停股 |
| 快照日以外的封单金额、首封时间、开板次数、涨停原因题材 | 东财涨停池只留约一个月；同花顺涨停原因没有可回补的历史接口 |
| 卖点：跌破分时均价、题材退潮 | 前者要分时数据，后者要题材定级历史 |
| 持仓层、账户层指标，仓位、名额、资金曲线 | 第一期只做单条战法的样本统计，不做多战法合成的虚拟账户 |

报告里因此也没有：资金曲线、最大回撤、因名额已满没买的信号数、同刻被挤掉的笔数、无持仓日占比。

## 6. 引擎口径汇总

- T 日收盘后用日期 ≤ T 的面板选股；引擎是流式的，选股那一刻读不到更晚的数据。T 日停牌的股票不参与选股。
- 三值逻辑：`all` 里有一条不满足就是不满足，否则有一条缺数据就是缺数据；`any` 里有一条满足就是满足，否则有缺数据就是缺数据。
  股票池剔除按 `any`。缺数据的股票记进漏斗，不计入统计。
- 排序：值缺失的排在最后；同值按代码升序。
- 买入：T+1 开盘价或收盘价加滑点。买入日停牌、涨停买不进时按 `defer_days` 顺延，用完仍买不进就记进漏斗。
  `skip_limit_open: false` 时涨停也按能买进算，成交价不超过涨停价。
- 卖出：跌停价卖不出（价格在跌停价、或减去滑点后低于跌停价）时顺延到下一个交易日开盘；开盘封跌停、盘中打开过的按当日收盘卖
  （日线看不到打开的时刻）。持有期内停牌的日子不能卖，到期日停牌顺延到复牌开盘。`defer_on_limit_down: false` 时跌停也按能卖出算。
- 持有天数按市场交易日数，买入日是第 0 天，第 H 天到期。
- 费用：佣金按请求给的比例单边计（不设 5 元最低：按单笔收益率统计，没有资金量）；印花税、过户费按成交日查
  `datasources/cn_equity_fees.json`（`china_a.fee_rates_on`）。整手口径不适用，原因相同。
- 每笔等权。不输出当天的候选、仓位或买卖计划。
