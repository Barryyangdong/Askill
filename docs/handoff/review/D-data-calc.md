# D. 数据与计算正确性审查（短线王 / Askill）

审查人视角：A 股短线（打板、连板、情绪周期、题材轮动）量化工程。只读审查，仓库未做任何修改。
范围：`orchestrator/src/finance/**`、`orchestrator/src/number_fidelity.ts`、`validator.ts`，`backtest/`、`calc/`，取数层 `.agents/skills/data-access/scripts/sources/`（`datasources/` 只是注册表，真正解析代码在这里），桌面端 `desktop/src/verticals/finance/lib/*`、`shortline/summary.ts`、`quoteCoverage.ts`。

---

## 0. 测试实测结果

| 套件 | 命令 | 结果 |
|---|---|---|
| Python 回测 | `python -m pytest backtest -q` | **622 passed**（12.9s） |
| Orchestrator | `node --test "test/*.test.ts"`（Node 22.23，已有 node_modules，未执行 npm ci） | 1695 个：**1645 pass / 12 fail / 38 skipped**（约 6 分钟） |

12 个失败基本是环境问题，不是计算 bug：
- 缺 `/home/claude/Askill/.venv/bin/python`（#533、#1548、#1552、#1575、#1576、#1579 报「确定性计算进程不可用」或 spawn ENOENT）；
- 以 root 身份运行，文件权限和符号链接的预期不成立（#236「Missing expected exception」、#1639 va_import 读不到符号链接目录）；
- #972、#973 签名导出子进程退出码是 null（同样缺 venv）。

**以下两条是真失败，不属于本范围，转给相关人：**
- #981 pitfall 规则：`skills/askill/scripts/resolve-workspace.py:86` 用了 `is_private` 判内网地址，违反仓库自己的规则。
- #911「普通对话要把开关透传给 chatSend」。

Python 测试很多，但**关键交易规则的边界没有测到**：ST 涨跌幅、按日期变化的印花税、新股前 5 日、科创板 200 股起买、低价股跌停取整。详见第 3 节。

---

## 1. 发现总表

| # | 严重 | 主题 | 位置 |
|---|---|---|---|
| 1 | **P0** | AI 复盘的数字核对：≤20 的计数不核；万和亿混用、比值和百分数混用都放行；Unicode / 全角负号让正负号翻了也判通过；全角数字和中文数字完全不核 | `shortline/review.ts:255`，`number_fidelity.ts:174,348-392` |
| 2 | **P0** | 印花税和过户费不分日期：2023-08-28 以前的卖出少扣 0.05%；短线回测成本被系统性低估 | `backtest/engines/china_a.py:41-43,108-120`，`journal/fees.ts:17-39` |
| 3 | **P0/P1** | 交易日志和持仓重放忽略 `account`：多账户同一只票合并算，一轮交易永远不结束，盈亏 % 错一个量级 | `holdings.ts:118-171`，`journal/episodes.ts:183-247` |
| 4 | **P1** | 盘中异动只拿窗口里最早一帧和现价比：先跌后拉、先拉后跌的 ≥1.5% 急拉急跌会漏报或晚报 | `shortline/watch.ts:94-100` |
| 5 | **P1** | 午休清空封板状态：13:00 刚开盘就开板的票**不报「开板」** | `shortline/watch.ts:416` 配合 `:98-106` |
| 6 | **P1** | 跌停只按「涨跌幅 ≤ −(限幅 − 0.3)」判：低价股和 ST 的跌停漏计（亏钱效应、反馈矩阵）；低价股涨停按 ret 推定时也会漏 | `sources/shortline.py:171-193`，`shortline_facts.py:60,139` |
| 7 | **P1** | 回测没建模 ST 5%（2026-07-06 前）、新股上市前 5 日不设涨跌幅、主板老新股首日 44%：ST 一字板会被当成能买 | `backtest/engines/china_a.py:280-302`，`loader.py:49-52` |
| 8 | **P1** | `calc` 的 RSI 是简单平均版（Cutler），和通达信 / 同花顺 `SMA(X,N,1)` 差很多；BOLL 用总体标准差 | `calc/indicators.py:126-155` |
| 9 | **P1** | 腾讯行情按固定下标取字段，没有一致性校验：上游字段位移会把别的字段静默当成涨停价 / 昨收 | `sources/tencent.py:85-90` |
| 10 | **P2** | 情绪「三等分」差一位：n=9 时分成 4/2/3，弱档偏大；涨停样本和交易日志环境都用它 | `shortline/samples.ts:149-158` |
| 11 | **P2** | 分档的切点用整个窗口（含之后的日子）算，有轻度前视；交易日志的「入场环境」用的是入场日收盘后的情绪 | `samples.ts:149`，`journal/environment.ts:134-160` |
| 12 | **P2** | 最大浮盈浮亏：用整轮的加权均价去比全区间的高低点，加仓时会失真；浮盈是毛额，实际落袋是净额，两种口径混着比 | `journal/excursion.ts:76-100` |
| 13 | **P2** | 流水没有成交时间：同日先后只能按录入顺序；券商导出常是倒序，同日做 T 会被判成卖超或 T+0 | `holdings.ts:67-74`，`desktop/lib/tradeCsv.ts` |
| 14 | **P2** | A 股年化按 252 天（实际约 242–244）；夏普没减无风险利率 | `backtest/metrics.py:36,588` |
| 15 | **P2** | 最小交易单位：科创板 200 股起、超过部分按 1 股递增，北交所 100 股起、按 1 股递增；回测一律按复权价取整到 100 股 | `china_a.py:104-106` |
| 16 | **P2** | 1进2 有两套口径：情绪复盘用前一天涨停池的 `lbc`，市场快照用东财「昨日涨停池」的 `ylbc`；桌面端也没核对两个池是不是同一天 | `sources/shortline_emotion.py:39-62`，`desktop/lib/marketReview.ts:272-300` |
| 17 | **P2** | 「封板」= 价格碰到涨停价，没看卖一是否为 0；轮询暂停后恢复时，封板 / 开板时间记成恢复那一刻 | `watch.ts:98-106` |
| 18 | **P2** | 昨日封板时间 `yfbt`：已实测是**最后**封板时间，但取数层字段叫 `y_first_seal`，证据 note 也写「首封」，会误导 AI 和界面 | `sources/eastmoney.py:573`，`sources/mappers.py:439` |
| 19 | **P2** | 事件研究只有均值、中位数和正收益占比，没有显著性检验；异常收益是简单地减指数，不估 β | `backtest/event_study.py:456-493` |

已核对、**口径正确**的部分（不用改）列在第 4 节，免得重复返工。

---

## 2. 逐条详述

### #1 P0：AI 复盘数字核对能被绕过（`auditText`）

证据：

```ts
// orchestrator/src/finance/shortline/review.ts:255-256
export function auditText(text: string, known: number[]): Audit {
  const a = auditNumbers(text, known, (line) => claimTokens(line), numberBound);
```

```ts
// number_fidelity.ts:80 / 174 —— 每个数都把 7 种倍率试一遍
const SCALES = [1, 1e4, 1e8, 100, 0.01, 1e-4, 1e-8];
export function numberBound(token, pool, relTol = 2e-3) { return pool.some((v) => SCALES.some((s) => ...)) }
```

```ts
// number_fidelity.ts:384 —— ≤20 的整数只有后面跟 % 倍 元 亿 万 期 才核
if (Number.isInteger(n) && Math.abs(n) <= 20 && ... && !/^\s*(%|倍|元|亿|万|x|X|pp|百分点|期)/.test(after)) continue;
```

同文件 `:83-86` 的注释自己写过：「numberBound 对每个数都试七种倍率……差一万倍判成一致」，并且在研究报告那条路径上已经改用 `unitBound`。**但短线 AI 复盘和周报这条路径还在用 `numberBound`**。

实测反例（`node` 直接调用 `auditText`）：

| AI 写的 | 资料包里的数 | 结果 | 应当 |
|---|---|---|---|
| `最高板 9 板，跌停 13 家，1进2 晋级 7 只` | [6, 3] | total=0：**一个数都没核** | 3 处不符 |
| `两市成交 12345 万元` | [1.2345e12]（12345 亿） | bound | 差 1 万倍 |
| `北向净流入 62 亿` | [0.62] | bound | 差 1 亿倍 |
| `昨日涨停今日均涨 −3.2%`（U+2212） | [3.2] | **bound** | 正负号反了 |
| `均涨 －3.2%`（全角负号） | [3.2] | bound | 同上 |
| `平均下跌 3.2%` | [3.2] | bound | 方向词反了 |
| `成交额１２３４亿元`、`２．３ 万亿` | — | 不产出任何 token | 全角数字没归一化 |
| `封板率百分之七十二`、`晋级率约三成` | — | 不产出 token | 中文数字 |
| `涨停 51 家` | [50.9] | bound（容差 2‰） | 计数必须整数相等 |

对短线来说，最高板、跌停家数、晋级只数、连板只数几乎都 ≤20，正好是 AI 最容易编的。赚钱效应的正负号直接决定「接力还是退潮」的判断，正负反了还显示「已核对」，就是误导交易判断，所以定 P0。

修正（只改短线复盘的核对，不动研究报告那条已经收紧的路径）：

```ts
// shortline/review.ts
import { normSign, negatedAt, unitBound, writtenScale } from "../../number_fidelity.ts";

const COUNT_AFTER = /^\s*(?:连板|板|只|家|个|次|天)/;
const CN_NUM = /[零〇一二两三四五六七八九十百千]+成|百分之[零〇一二两三四五六七八九十百]+/;

export function shortlineClaims(rawLine: string) {
  // 1) NFKC 把全角数字、全角百分号、全角负号归一成半角
  const line = normSign(rawLine.normalize("NFKC"));
  const out: { n: number; raw: string; kind: "count" | "scaled" | "plain"; index: number }[] = [];
  for (const m of line.matchAll(/-?\d+(?:\.\d+)?/g)) {
    const i = m.index!, after = line.slice(i + m[0].length, i + m[0].length + 3);
    let n = Number(m[0]);
    if (!m[0].startsWith("-") && negatedAt(line, i)) n = -n;
    if (COUNT_AFTER.test(after)) { out.push({ n, raw: m[0], kind: "count", index: i }); continue; }   // 计数不论大小一律核
    const ws = writtenScale(line, i + m[0].length);
    out.push({ n, raw: m[0], kind: ws === null ? "plain" : "scaled", index: i });
  }
  if (CN_NUM.test(line)) out.push({ n: NaN, raw: CN_NUM.exec(line)![0], kind: "plain", index: 0 }); // 中文数字：标成「没法核」，不能当成已核
  return out;
}

export function auditText(text: string, evidence: { v: number; scale: number | "pct" | "ratio" | null }[]) {
  // 计数：整数且完全相等；带量级的：用 unitBound（只按写出来的量级换算）；
  // 没写单位的：只认 1 倍，不再试 7 种倍率
  ...
}
```

另外，方向词和正负号要配对检查：`SIGNED_BEFORE` 只放宽了符号，「下跌 3.2」配 +3.2 这种方向写反的要判失败。可以复用 `signedBefore`，再加一条：下降类方向词配正值证据时直接判失败。

---

### #2 P0：印花税、过户费不分日期

```py
# backtest/engines/china_a.py:41-42
self.stamp_tax: float = config.get("stamp_tax", 0.0005)
self.transfer_fee: float = config.get("transfer_fee", 0.00001)
```
```ts
// orchestrator/src/finance/journal/fees.ts:20-21
stamp_tax_rate: 0.0005, // 印花税,只在卖出收
transfer_fee_rate: 0.00001,
```

规则时间轴：
- 印花税：2008-09-19 起单边 0.1%，**2023-08-28 起 0.05%**；
- 过户费：2022-04-29 起 0.001%，之前沪深都是 0.002%。

反例：回测区间 2021-01-01 到 2023-06-30，每天换仓的打板策略（每天换手 100%）。每卖一次少扣 0.05%，一年约 240 次卖出，**年化成本少算约 12 个百分点**。2023-01-05 卖出 1 万股、价格 10 元，`estimateFee` 给 76 元（佣金 25 + 过户费 1 + 印花税 50），真实应为 126 元（印花税 100）。交易日志从旧版导入的 2023 年以前的成交，估出来的费用都偏低。

修正：

```py
# backtest/engines/china_a.py
from datetime import date
_STAMP = ((date(2023, 8, 28), 0.0005), (date(2008, 9, 19), 0.001))
_TRANSFER = ((date(2022, 4, 29), 0.00001), (date(1900, 1, 1), 0.00002))
def _rate_on(table, d): return next(r for since, r in table if d >= since)

class ChinaAEngine(BaseEngine):
    def __init__(self, config):
        ...
        self._stamp_fixed = config.get("stamp_tax")        # 用户显式填了才固定
        self._transfer_fixed = config.get("transfer_fee")
    def calc_commission(self, size, price, _direction, is_open):
        d = self._current_day()                           # BaseEngine 循环里记 self._ts = ts
        notional = size * price
        comm = max(notional * self.commission_rate, self.commission_min)
        comm += notional * (self._transfer_fixed if self._transfer_fixed is not None else _rate_on(_TRANSFER, d))
        if not is_open:
            comm += notional * (self._stamp_fixed if self._stamp_fixed is not None else _rate_on(_STAMP, d))
        return comm
```
`base.py:1000` 那一行同时写 `self._ts = ts`。

TS 一侧：`estimateFee(side, price, shares, cfg, date)`，`FeeConfig` 增加 `stamp_tax_schedule?: [since, rate][]`。用户没改过默认值时，按成交日期查时间轴。测试要加：`2023-08-25` 和 `2023-08-28` 两天各卖一笔，费用不同。

---

### #3 P0/P1：交易日志和持仓忽略账户

```ts
// holdings.ts:129-131
const b = books.get(t.symbol) ?? {...}; books.set(t.symbol, b);
// journal/episodes.ts:184-186
let bk = books.get(t.symbol);
```

`Trade.account` 有读进来（`holdings.ts:63`），台账也有「账户」字段（`ledger_kinds.ts:169,197`），但两处重放都只按 symbol 分组。实测：

```
A 账户 2026-03-02 买 1000 股 @10；B 账户 03-05 买 1000 股 @20，03-06 卖 1000 股 @21
→ episode: closed=false, avg_cost=15, realized_pnl=5990, realized_pct=39.93%
   真实：B 账户这一轮 +约 980 元（+4.9%），已经结束
```

后果：短线账户的一轮交易永远「没结束」，胜率、持有天数、按板位分组、单日亏损规则都跟着错。`test/va_import.test.ts` #1640 的标题写着「新版同一只票的流水合在一起算」，说明这是有意的设计，但台账允许写 account 时，这个设计会把账算错。

修正：分组键改成 `${t.account || ""}\u0000${t.symbol}`，两处都改。持仓页需要合并展示时，按账户分别重放后再合计（股数、成本相加；盈亏各自结转后相加），不能先合并流水再重放。

---

### #4 P1：异动窗口只比最早一帧

```ts
// watch.ts:94-100
const old = frames.find((f) => t - f.t <= SURGE_WINDOW_MS);
if (old && old.price > 0 && t - old.t >= SURGE_MIN_SPAN_MS) {
  const delta = (q.price / old.price - 1) * 100;
```

实测（`node /tmp/surge2.test.ts`，每 3 秒一帧）：
- 价格 10.00 横盘 2 分钟 → 120s 跌到 9.90 → 150s 拉到 10.05（3 秒内 +1.52%）→ 210s 回落到 9.97：**一条都不报**。
- 同样走势，如果 10.05 一直保持到 300s，要到 t=300s 才报（晚 150 秒）。原因是要等 10.00 那几帧滑出窗口。

README 的口径是「3 分钟内涨跌 ≥ 1.5%」，应理解成窗口内的极值和现价比。打板最看重的就是「急跌后急拉」的回封前兆。

修正（每帧最多 120 个，直接扫一遍就够；以后要高频再换单调队列）：

```ts
const win = frames.filter((f) => t - f.t <= SURGE_WINDOW_MS);
if (win.length >= 2 && t - win[0]!.t >= SURGE_MIN_SPAN_MS) {     // 「攒够 1 分钟」改成看窗口覆盖时长
  let lo = win[0]!, hi = win[0]!;
  for (const f of win) { if (f.price < lo.price) lo = f; if (f.price > hi.price) hi = f; }
  const up = (q.price / lo.price - 1) * 100, down = (q.price / hi.price - 1) * 100;
  if (up >= SURGE_PCT - 1e-9) emit("急拉", `${Math.max(1, Math.round((t - lo.t) / 60000))} 分钟 ${signed(up)}…`, up);
  else if (down <= -SURGE_PCT + 1e-9) emit("急跌", `…${signed(down)}…`, down);
}
```
还有一处：帧的时间用的是轮询时刻 `nowMs`，不是 `quote_time`。腾讯缓存或者批次延迟时，窗口长度会失真。建议用 `quote_time` 换算成毫秒，同一个 `quote_time` 的重复帧丢掉。

---

### #5 P1：午后开盘就开板，漏报

```ts
// watch.ts:416
if (!live) { st.detect.frames.clear(); st.detect.limit.clear(); }
// watch.ts:101-105 第一次见到只记状态不报
if (was !== undefined) { ... } st.limit.set(code, at);
```

实测：11:29 封在 11.00（涨停价）→ 午休时 `limit.clear()` → 13:00:03 第一帧价格 10.80，返回 `[]`。「上午封板、午后一开盘就炸」恰恰是最重要的开板信号。

修正：只在 `pre_open`、`closed`（以及换日）时清封板状态；午休和收盘集合竞价只清价格帧。

```ts
if (!live) { st.detect.frames.clear(); if (phase === "pre_open" || phase === "closed" || phase === "weekend") st.detect.limit.clear(); }
```

---

### #6 P1：跌停按涨跌幅阈值推定，低价股和 ST 会漏

```py
# sources/shortline.py:188-193
def is_limit_down_row(row, day=None) -> bool:
    ret = row.get("ret")
    ...
    return ret <= -(limit_pct(row.get("code", ""), row.get("name", ""), day) - 0.3)
```

实测（按交易所规则：前收 ×(1±限幅)，四舍五入到分）：

| 前收 | 制度 | 跌停价 | 跌幅 | `is_limit_down_row` |
|---|---|---|---|---|
| 1.50 | 主板 ST（5%，2026-06 前） | 1.43 | −4.667% | **False** |
| 1.05 | 主板 | 0.95 | −9.524% | **False** |
| 1.04 | 主板 | 0.94 | −9.615% | **False** |
| 1.04 | 主板，按 ret 推定涨停 | 1.14 | +9.615% | `is_limit_up_row` 没有价格时 **False** |

用在 `shortline_facts.py:60`（亏钱效应 `limit_down_count`，定稿那条路径）和 `:139`（反馈矩阵的「跌停」格）。实时行情兜底那条路径（`:92`）反而用的是跌停池，两条路径口径不一致。2 元以下的低价股和 ST 正是情绪退潮时跌停的主力，亏钱效应会被低估。

修正（优先查池子，其次按分算价格，最后才用 ret）：

```py
from decimal import Decimal, ROUND_HALF_UP
def limit_prices(prev_close: float, code, name, day):
    pct = Decimal(str(limit_pct(code, name, day))) / 100
    pc, q = Decimal(str(prev_close)), Decimal("0.01")
    return (float((pc * (1 - pct)).quantize(q, ROUND_HALF_UP)), float((pc * (1 + pct)).quantize(q, ROUND_HALF_UP)))

def is_limit_down_row(row, day=None, dt_codes=None):
    if dt_codes is not None:
        return row["code"] in dt_codes                    # 当天跌停池最准
    close, ret = row.get("close"), row.get("ret")
    if isinstance(close, (int, float)) and ret is not None and ret > -100:
        prev = round(close / (1 + ret / 100), 2)           # 反推昨收（zdp 是原始精度）
        down, _ = limit_prices(prev, row.get("code"), row.get("name"), day)
        return round(close * 100) == round(down * 100)
    return ret is not None and ret <= -(limit_pct(...) - 0.3)
```
`loss_effect` 和 `feedback_matrix` 的定稿路径里已经取过 `S.pools(date)`，把 `{r["code"] for r in today["dt"]}` 传进去就行。

---

### #7 P1：回测没建模 ST、新股和注册制前 5 日

```py
# china_a.py:285-288 文档自述
#   ST and IPO exceptions are disclosed, not inferred.
# loader.py:52
_A_RAW_FIELDS = "date,open,preclose,tradestatus"
```

反例：
1. 2025 年某个主板 *ST 股，前收 3.00，开盘就一字封在 3.15（+5%）。`_exchange_band` 用 10% 算出涨停价 3.30，`raw_open(3.15) >= 3.30` 不成立，于是**判成能按开盘价买进**，ST 一字板全被吃进，回测虚高。
2. 科创板、创业板以及 2023-04-10 以后主板的新股，上市第 2–5 天没有涨跌幅限制。回测按前收 ±20% / ±10% 去拦，开盘 +25% 时被错拦。

修正：
- baostock 的 `query_history_k_data_plus` 有 `isST` 字段：`_A_RAW_FIELDS = "date,open,preclose,tradestatus,isST"`。`_price_limit(symbol, day, is_st)`：主板 ST 在 2026-07-06 之前取 0.05（和 `sources/shortline.py:29` 的 `ST_10PCT_FROM` 共用一个常量）。
- 上市日期用 `query_stock_basic` 的 `ipoDate` 求：前 5 个交易日（注册制板块，或主板 2023-04-10 起）跳过涨跌停判定；主板老新股首日按 +44% / −36% 算。
- 测试：`test_st_main_board_limit_before_2026_07_06`、`test_ipo_first_five_days_have_no_band`。

---

### #8 P1：RSI 和 BOLL 口径与国内行情软件不一致

```py
# calc/indicators.py:131-132
ag, al = sum(gains[-p:]) / p, sum(losses[-p:]) / p          # 简单平均
...
std = (sum((x - mid) ** 2 for x in bw) / boll_n) ** 0.5     # 总体标准差
```

通达信 / 同花顺：`RSI = SMA(MAX(C-LC,0),N,1)/SMA(ABS(C-LC),N,1)*100`（Wilder 平滑），`BOLL` 用 `STD`（样本标准差）。实测随机 60 根 K 线：本实现 RSI6/12/24 = **49.62 / 62.29 / 62.26**，通达信算法 = **55.63 / 55.67 / 45.06**，RSI24 差 17 个点。用户拿 AI 写的「RSI24 超买」去对软件，会对不上。

修正：

```py
def _sma_cn(xs, n):                     # 通达信 SMA(X,N,1)
    y = xs[0]
    for x in xs[1:]: y = (x + (n - 1) * y) / n
    return y
ag, al = _sma_cn(gains[1:], p), _sma_cn([g + l for g, l in zip(gains[1:], losses[1:])], p)
rsi = 100.0 if al == 0 else ag / al * 100
std = (sum((x - mid) ** 2 for x in bw) / (boll_n - 1)) ** 0.5
```
同时在 details 里写明 `"rsi_method": "tdx_sma"`。KDJ（初值 50、1/3 平滑）和 MACD（柱 ×2）已经和通达信一致，不用改。

---

### #9 P1：腾讯字段按下标解析，没有一致性校验

```py
# sources/tencent.py:85-90
if len(vals) < 53: continue
q = {"name": vals[1], "price": _f(vals, 3), "last_close": _f(vals, 4), ... "limit_up": _f(vals, 47), "limit_down": _f(vals, 48), ...}
```

只检查了长度。腾讯如果在 47 号位之前插一个字段，涨停价会变成 52 周高点之类的值，`watch.ts` 的「封板 / 开板」和 `intraday.ts` 的 `at_limit` 就全错了，而且不报错。（港美股的字段错位，文件里已经踩过一次。）

修正：逐条做 A 股不变量检查，不通过就把这条标为可疑、丢掉相关字段，并在信封的 `degraded` 里写出来：

```py
def _cn_sane(q):
    lc, up, dn, hi, lo, px = (q[k] for k in ("last_close","limit_up","limit_down","high","low","price"))
    bad = []
    if lc and up and dn:
        r = up / lc - 1
        if not (dn < lc < up) or min(abs(r - x) for x in (0.05, 0.10, 0.20, 0.30)) > 0.006: bad.append("limit")
    if hi and lo and (hi < lo or (px and not lo - 1e-6 <= px <= hi + 1e-6)): bad.append("hl")
    return bad
```
批次里超过 20% 的票命中 `limit`，就判定为上游字段变了，整批不用。（新股无涨跌幅限制时腾讯给什么值要实测，再把这种情况列为例外。）

---

### #10 P2：情绪三等分差一位

```ts
// samples.ts:152,157
return { low: valid[Math.floor(valid.length / 3)]!, high: valid[Math.floor((valid.length * 2) / 3)]! };
return score <= cuts.low ? "情绪弱" : score >= cuts.high ? "情绪强" : "情绪中";
```

n=9：low=valid[3]，弱档是 valid[0..3] 共 **4** 天；high=valid[6]，强档 3 天；中档只剩 **2** 天。n=6 时是 3/1/2。交易日志「按情绪强中弱的胜率」和涨停样本的「分环境」会系统性地把一部分中档算进弱档。

修正：
```ts
const k = Math.floor(valid.length / 3);
return { low: valid[k - 1]!, high: valid[valid.length - k]! };   // n=9 → 3/3/3，n=10 → 3/4/3
```
并列值仍会让档位不均，页面上要写出每档的实际天数。

---

### #11 P2：分档的轻度前视

- `samples.ts`：三等分切点用整个窗口（例如 60 天）的分数算。第 5 天被归到哪一档，取决于第 6 到第 60 天的情绪，样本内的分档结论比实时能做到的更「干净」。修正：按滚动窗口，只用当日及以前的分数（expanding 或 rolling 60）算切点。
- `journal/environment.ts`：「入场那天的情绪强中弱」用的是入场日**收盘后**的读数，盘中买入时还看不到。用来回答「我在什么环境下赚钱」，因果是反的：当天大跌，情绪弱和亏钱互为因果。建议同时给「前一交易日情绪」这一列，默认按它分组；当日收盘情绪标成「事后」。

---

### #12 P2：最大浮盈浮亏的口径

```ts
// excursion.ts:76-78
const mfe = pct(Math.max(...rows.map((r) => r.high)), t.cost);   // t.cost = 整轮均价
const mae = pct(Math.min(...rows.map((r) => r.low)), t.cost);
```

反例：D1 买 100 股 @10（当天最低 9.5），D3 加仓 1000 股 @12，D5 全部卖出 @11.5。均价 ≈ 11.82，MAE = 9.5/11.82−1 = **−19.6%**，可是 D1 只拿着 100 股、成本 10，真实最大浮亏不到 −5%。

另外 `give_back = mfe(毛) − realized(净, 已扣费)`：就算卖在最高点，也会显示「回吐」约 0.2 个百分点（两边的费用）。

修正：逐日按当日持仓股数和当日持仓成本算浮盈额（元），取最大和最小值，再除以「这一轮占用的资金峰值」`amount`。捕获率的分子分母统一用毛额，或者统一用净额。

---

### #13 P2：同日成交的先后顺序

`replayOrder`（`holdings.ts:67-74`）：同一天先送转，然后按 `created_at` 排。CSV 导入时按行号逐条 +1 毫秒（`ledger.ts:454`）。券商对账单大多是倒序（新的在前），同一天「卖底仓 → 回补」的做 T 导入后变成「先买后卖」。`T0_WARNING` 能挂上，但反过来「买 → 卖」又会被判成卖超。

修正：`Trade` 加一个可选的 `time`（HH:MM:SS），CSV 别名加「成交时间」，排序键改成 `(date, time ?? "", created_at)`。导入时检测「整表按日期降序」，提示用户确认要不要反转。

---

### #14–15 P2：年化天数和最小交易单位

- `metrics.py:36`：baostock / tencent / eastmoney 都按 252 天年化。A 股 2015–2025 年平均约 243 个交易日，夏普高估 √(252/243) ≈ 1.8%，年化收益也略高。建议 `a_share: 243`，或者直接按交易日历实际计数（`bars_per_year=None` 那条路径已经有了）。
- `china_a.py:104-106`：`int(raw_size/100)*100`。科创板最少 200 股、超过部分按 1 股递增，北交所最少 100 股、超过部分按 1 股递增。而且取整用的是**前复权价**，复权价离现价越远，股数和真实成交越不一致。修正：先用 `raw_open / open` 把复权价换算回不复权价，按板块规则取整，再换回复权尺度记账。

---

### #16 P2：1进2 的两套口径

- `shortline_emotion.py:44-52`：分母是 `S.zt_pool(prev)`，**前一天收盘时的涨停池**，档位按 `lbc`。今天停牌的票算在分母里，记为没晋级。
- `desktop/lib/marketReview.ts:283-292`：分母是东财「昨日涨停池」`yzt`，档位按 `ylbc`。这个池是否包含今天停牌的票、是否剔除了特殊情况，要实测。而且 `promotion` 这一块没有核对 `dataDay(zt) === dataDay(yzt)`，一个读缓存、一个现取时，日期可能对不上。

README 说「与复盘同口径的 1进2」。建议两边共用一个后端函数；做一条回归测试，抽 20 个交易日比对两种算法的 base 和 promoted 必须一致，不一致就把差异原因写进口径说明。

### #17 P2：「封板」只看价格碰到涨停价

`watch.ts:99`：`q.price >= q.limit_up - 1e-6` 就报「封板」。最新成交价等于涨停价，但卖一还有挂单，这是「触板」，不是封住。腾讯行情第 19–28 号位有五档卖盘，可以加一条：`ask1_vol == 0` 或 `ask1_price` 为空时才叫「封板」，否则叫「触及涨停」。另外，后台标签页恢复轮询时，`was=false → at=true` 的「封板」时间写成了恢复那一刻，应该标「轮询中断期间发生」。

### #18 P2：昨日封板时间的命名

`shortline_emotion.py:309` 已经实测确认，`yfbt` 是前一天的**最后**封板时间，`samples.ts` 的「早封 / 尾盘封」按它分也是对的。但 `eastmoney.py:573` 叫它 `y_first_seal`，`mappers.py:439` 给 AI 的证据 note 写成「首封 HH:MM」。AI 会把「14:50 首封」理解成尾盘偷袭首板，其实可能是早上首封、炸了好几次以后回封。修正：改名为 `y_last_seal`，note 改成「昨日最后封板」。

### #19 P2：事件研究没有统计检验

`_summary` 只给 mean、median 和 positive_share；`_window` 里 AR = 个股涨跌 − 指数涨跌（市场调整模型，β 当成 1）。小盘股的 β 往往明显不等于 1，再加上窗口重叠（代码里能识别），均值是否显著无从判断。建议：
- 截面 t 检验（BMP 标准化）和自助法 95% 置信区间；
- 可选市场模型：用 [−120, −20] 估计 α 和 β；
- 重叠的事件要么去重，要么用聚类稳健标准误；
- A 股公告大多在收盘后发布：龙虎榜已经从下一个交易日算第 0 天，业绩预告、增减持也要按公告时间判断（cninfo 有时间戳），否则第 0 天会把公告前的走势混进来。

---

## 3. 测试覆盖缺口（Python 622 个和 TS 1645 个都没覆盖到）

| 边界 | 现状 | 应补的测试 |
|---|---|---|
| 主板 ST 5% → 10%（2026-07-06） | 只在取数层 `limit_pct` 实现了，回测引擎没有 | 引擎 `_price_limit` 带 isST 的参数化测试 |
| 印花税 2023-08-28 切换 | `test_stamp_tax_only_on_sell` 只测固定费率 | 2023-08-25 和 08-28 两天卖出费用不同 |
| 低价股跌停取整 | 无 | `is_limit_down_row` 对前收 1.04、1.05、ST 1.50 的取值 |
| 新股前 5 日 | 无 | 上市第 3 天 +25% 开盘不拦 |
| 科创板 200 股、北交所 1 股递增 | 只测了 100 股取整 | `round_size` 按板块 |
| 异动先跌后拉、午后开板 | 只测了单调涨跌 | 见 #4、#5 的反例序列 |
| 多账户 | 无 | 两账户交错时，按账户拆开和合并的结果分别符合预期 |
| 数字核对：负号、全角、≤20 计数、万和亿混用 | 研究报告路径有，复盘的 `auditText` 没有 | 第 2 节 #1 表格里的每一行都做成用例 |
| RSI、BOLL 对照通达信 | 无 | 固定一段序列，和通达信导出值对比 |

---

## 4. 已核对、口径正确（不用改）

- 涨跌停价：`_exchange_band` 用 `Decimal` 按不复权前收 ×(1±限幅)、`ROUND_HALF_UP` 取到分（`china_a.py:257-277`），1.15×1.1 → 1.27 的例子正确；取数层 `is_limit_up_row` 优先按「收盘价 == 涨停价」逐分比较。
- 创业板 2020-08-24 由 10% 改为 20%；北交所 30%，2021-11-15 以前直接拒绝；主板 ST 在 2026-07-06 由 5% 改为 10%（已核对东财 2026-07-05 报道，施行日为 2026-07-06）。
- 回测信号在各自的交易日历上 `shift(1)`，下一根开盘成交；下单前按开盘时的权益定仓位（`base.py:1003-1006`）；T+1 同时作用于期末结算和加仓部分（`end_settlement_locked_size`）。
- 停牌 bar 剔除，前收用 `preclose` 而不是上一根的收盘价（`loader.py:345-349`）；复权 K 线用新浪因子等比换算，没用腾讯的等差前复权（`kline.py:6-9`）。
- 异常波动：累计偏离 = 区间涨幅之差，不是每日偏离相加；新股前 5 日不纳入计算；复牌日重新起算（`abnormal.ts:118-199`）。
- 明日验证：基准发生率只用写条件那天及以前的数据；下一场 09:15 以后写的标「事后」，不计入战绩（`verification.ts:116-121,219-222`）。
- 涨停样本按入场前一天的情绪分组（修过 VA 的前视）；龙虎榜从下一个交易日算第 0 天；港股按 16:00 收市判断第 0 天。
- 时区：后端统一用 `Asia/Shanghai`（`localClock` / `clockOf`）；纯日期加减都用 `T00:00:00Z` 的 UTC 运算，没有本机时区漂移。盘中快照窗口：09:25 只到 09:29，11:30 / 15:00 各允许 8 分钟。
- 交易日志的移动加权平均：卖出按当时均价结转，买入费用按卖出比例结转，`pyRound` 和 Python 的 banker's rounding 对齐。

---

## 5. 进阶改进建议

1. **交易规则时间轴（单一事实源）**：`rules/cn_equity.json` 按生效日期记录涨跌幅（板块、ST、新股、退市整理期）、印花税、过户费、最小交易单位、异常波动标准。Python 和 TS 都从它生成常量（构建时 codegen），README 的「口径」文字也从它生成。现在同一条 ST 规则分散在 `shortline.py:29`、`abnormal.ts:23`、`china_a.py:287` 三处，回测那处还漏了。
2. **指标口径注册表**：每个读数（1进2、炸板率、封板率、赚钱效应、情绪分……）登记 `id / 公式 / 分子分母 / 数据源字段 / 缺失处理 / 精度 / 生效版本 / 黄金用例`。`summary.ts`、`review.ts` 的提示词和界面的「口径」从注册表取，消除 #16 这类两套口径的问题。
3. **本地行情仓（DuckDB + Parquet，Polars 计算）**：每天 15:35 把 zt / zb / dt / yzt 原始池、腾讯快照、不复权日 K 和复权因子按 `as_of` 双时间轴落成 Parquet。这样可以解决东财池子只保留约 30 天的问题，回测能用 point-in-time 的 ST 名称和停复牌状态（去掉幸存者偏差），复盘也能在 DuckDB 里一条 SQL 重算任意历史日。
4. **黄金数据集回归**：挑 30 个典型交易日（节前节后、半天市、冰点、高潮、含低价股跌停、ST、新股、午后集中开板的日子），把原始响应和期望读数一起冻结进 `tests/golden/`。CI 里 Python 和 TS 两侧都要逐字段一致，上游字段一变化（#9）立即红。
5. **属性测试（hypothesis / fast-check）**：
   - 涨跌停价：任意前收 ∈ [0.5, 3000] 和任意制度，实现结果等于 Decimal 参考实现；
   - 交易日志：按账户拆开 = 单账户时的结果；不同代码的流水任意交错，结果不变；`Σ已实现 + 期末成本 = Σ买入 − Σ卖出所得 + 费用` 这条守恒式成立；
   - 异动检测：和 O(n²) 暴力枚举所有窗口对的结果等价；
   - 数字核对的变形测试：万↔亿、比值↔百分数、正负号翻转、全角化，这些都必须判失败；只改空格必须判通过。
6. **金额用整数分**：交易日志、持仓的价格和金额改成 int64（分）或 Decimal，费用按券商规则逐项取到分（佣金四舍五入到分、不足 5 元按 5 元），消掉 `pyRound` 和 `toFixed` 两套舍入并存。
7. **盘中异动改成按成交时间、可回补**：异动用 `quote_time` 而不是轮询时刻；页面暂停期间缺的数据，用腾讯 m1 分钟线（`tx_kline period=m1`）回补后重新检测，避免切走窗口时漏报。

---

## 6. 关于记忆

记忆里没有和本次审查相关的内容。没有发现指令类条目，也没有需要新写入记忆的事项。
