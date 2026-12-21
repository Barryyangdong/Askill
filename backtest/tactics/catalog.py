"""模式页的打法目录（modeCatalog.json）和三步向导的「估算」参考实现。纯程序计算，不联网、不经模型。

    python scripts/build_mode_catalog.py --data-root <数据根>

产物结构见 docs/web/tactics-operations.md「打法目录」一节，字段口径以本文件为准。

一、打法的逐笔记录（picks）
每个打法对应一条内置战法。在面板全区间上按引擎的严格口径（T 日收盘选股、T+1 开盘买，涨停开盘买不进、停牌买不进，
收盘才确认的卖点次日开盘卖，跌停顺延）跑一遍，把每个入选写成一行：

    [signal_i, rank, buy_i, path, exit_k, exit_pct, stock_i, [cap_i, pos_i, to_i]]

每个打法每天存按原排序的前 PICK_TOP（20）只（原规则只买前 top 只，top 写在打法的 top 字段里）。
- signal_i：信号日在 dates 里的下标；rank：当日名次（1 起）；stock_i：股票在 stocks 里的下标。
- [cap_i, pos_i, to_i]：信号日收盘时落在 FILTERS 三组（盘子大小、位置、换手）的第几项（1 起，0 是「不限」不会出现），缺数据 -1。
- buy_i：买入日下标；买不进（开盘涨停、停牌、面板到头）是 -1，这时 path 为空、exit_k 为 -1、exit_pct 为 null。
- path：买入日起逐日的价格，第 k 项是买入后第 k 个交易日（第 0 项是买入当天）：
  `[开, 低, 收]` 或 `[开, 低, 收, 标记]`，都是相对买入价（开盘价加 0.1% 滑点）的涨跌幅（%），已按除权因子复权。
  标记：1 = 这天卖不掉（停牌，价格沿用前一天收盘；或全天封死跌停）；2 = 开盘在跌停、盘中打开过，只能按收盘价卖。没有标记 = 0。
  path 一直写到按原规则卖出的那天，最多写到第 10 天；第 10 天还卖不掉（标记 1）就接着写到第一个能卖的日子（再多写 10 天封顶）。
- exit_k：按原规则（战法自己的卖法和默认持有天数）在买入后第几个交易日卖出；到面板最后一天还没卖完是 -1。
- exit_pct：原规则卖出价相对买入价的涨跌幅（%），卖出滑点和税费不在里面（估算时统一扣，见下）。

二、估算（estimate）
见 estimate() 的说明。前端照它用 TypeScript 重写一遍，用 desktop/test/fixtures/modeEstimateGolden.json 逐字段对拍。

三、行情冷热
用面板每天收盘后存的情绪指数（gate.py 的默认配置，和盯盘「开仓管理」同一个公式），按 20 / 40 / 60 / 80 分成五档。
算不出情绪指数的日子是 -1。
一笔归到哪一档、估算里「这一档做不做」，一律看**信号日收盘**的档位（买入在下一个交易日开盘，那时这个档位已经知道）。
不能用买入当天或之后的档位：那是偷看了当天的结果（按买入当天分，会得出「越热越赚」的假象）。
"""
from __future__ import annotations

import math
from collections import defaultdict
from datetime import date, datetime, timezone, timedelta
from pathlib import Path
from typing import Any, Iterable, Optional, Sequence

from backtest.tactics import columnar, gate, panel, portfolio, report
from backtest.tactics.ast import normalize, validate
from backtest.tactics.engine import EPS, NEVER, Config, Engine, Sample

SCHEMA = 1
SLIPPAGE = 0.001                 # 买入加价、卖出减价 0.1%（和模式的默认设置一致）
COMMISSION = 0.0001              # 佣金万一（只影响引擎内部的收益，picks 里存的都是价格涨跌幅）
COST_PCT = 0.2                   # 估算时每一笔卖出统一扣掉的总成本（%）：卖出滑点 0.1%、印花税、两边佣金，取整偏保守
PATH_DAYS = 10                   # path 最多写到买入后第几个交易日（向导里「最多拿几天」的上限）
LOCK_TAIL = 10                   # 第 10 天卖不掉时最多再往后写几天
LIGHT = 0.5                      # 轻仓 = 每只仓位减半
REGIMES = [("ice", "冰点"), ("low", "低迷"), ("mid", "中性"), ("warm", "活跃"), ("hot", "高潮")]
CHOICES = ("off", "light", "normal")
BASELINE = {"regimes": ["normal"] * 5, "max_hold": 5, "weight": 0.2, "stop": None, "max_days": 10}
SHORT_YEAR = 60                  # 开头那一年不足这么多个交易日，并进下一年
BEIJING = timezone(timedelta(hours=8))

REGIME_RULE = ("每天收盘后按六项读数算一个 0 到 100 分的情绪指数：涨停家数、炸板率、连板晋级率、昨天涨停的票今天涨跌幅的中位数、"
               "上涨家数占比、跌停家数。和盯盘「开仓管理」是同一个公式，这里全用收盘后的日线算。"
               "每一笔按选出这只票那天（信号日）收盘的档位归档，第二天开盘买之前就已经知道；不用买入当天的档位。")

# 6 个打法。每个对应一条内置战法；说明文字照战法的规则写，改战法要连带改这里（测试会核对数字）。
ARCHETYPES: list[dict[str, Any]] = [
    {"key": "first_board", "label": "打首板", "blurb": "当天首板（不含一字板），第二天开盘买",
     "tactic": "first_board",
     "rule": "每天买成交额最大的 5 只首板；哪天收盘没涨停，下一个交易日开盘卖；跌 7% 止损；最多拿 5 天"},
    {"key": "second_board", "label": "二板、连板接力", "blurb": "当天二连板（不含一字板），第二天开盘买",
     "tactic": "second_board",
     "rule": "每天买成交额最大的 5 只二板；哪天收盘没涨停，下一个交易日开盘卖；跌 7% 止损；最多拿 5 天"},
    {"key": "leader", "label": "抱龙头", "blurb": "全市场连板最高的票（至少 2 板），第二天开盘买",
     "tactic": "space_leader",
     "rule": "每天买连板最高的票（同样高的按成交额最多 10 只）；收盘没涨停，下一个交易日开盘卖；跌 7% 止损；最多拿 1 天"},
    {"key": "broken_board", "label": "炸板第二天反包", "blurb": "当天摸到涨停没封住、收涨 3% 以上，第二天开盘买",
     "tactic": "broken_board_next_day",
     "rule": "每天买成交额最大的 5 只炸板股（当天涨 3% 以上）；跌 7% 止损，涨 15% 止盈；最多拿 5 天"},
    {"key": "dip", "label": "大跌日低吸", "blurb": "上涨家数不到 35% 的日子，挑缩量下跌、振幅最小的大票，第二天开盘买、再下一天收盘卖",
     "tactic": "wujiang_dip",
     "rule": "上涨家数不到 35%、昨天涨停的票今天多数走弱的日子，从成交额 5 亿以上、缩量下跌没跌停的票里买振幅最小的 2 只；"
             "买入后下一个交易日收盘卖"},
    {"key": "weak_to_strong", "label": "弱转强", "blurb": "前天涨停、昨天走弱、今天高开涨 5% 以上，第二天开盘买",
     "tactic": "weak_to_strong",
     "rule": "每天买成交额最大的 5 只：前天涨停、昨天没封住或收跌、今天高开并涨 5% 以上；跌 7% 止损，涨 15% 止盈；最多拿 5 天"},
]
SHOWCASE = ("rotation",)            # 只放能在长历史（日线）上算的内置模式；要分钟线的不进目录，页面按「观察中、只有实跑」处理
# SPEC §6.4 的六条门槛（evaluate.py 的评估表也用这几个数）
GATE_YEARS_SHARE = 0.8
GATE_MAX_DD = 20.0
GATE_MIN_DAYS = 60
GATE_BEST5 = 50.0
# 两段合计：规则定下来时用没用过的历史（内置模式都是在 2025–2026 上定的）
SPLIT = {"unseen": ("2022", "2024"), "seen": ("2025", "2026")}
PICK_TOP = 20                    # 每个打法每天存前几只（原规则只买前 top 只；多存的给「再挑一挑」过滤后补位）
# 三步向导第 1 步的「再挑一挑」。这是唯一出处：前端照它画选项，后端保存时把所选项的 conditions 原样追加到战法副本的个股条件里。
# 条件都在信号日收盘后判定（引擎条件 C，指标 id 来自 indicators.json）；区间写成两条半开条件，桶不重叠。
FILTERS: list[dict[str, Any]] = [
    {"key": "cap", "label": "盘子大小", "note": "信号日的流通市值", "options": [
        {"label": "不限", "conditions": []},
        {"label": "50 亿以下", "conditions": [{"ind": "float_cap", "op": "<", "value": 50}]},
        {"label": "50–200 亿", "conditions": [{"ind": "float_cap", "op": ">=", "value": 50}, {"ind": "float_cap", "op": "<", "value": 200}]},
        {"label": "200 亿以上", "conditions": [{"ind": "float_cap", "op": ">=", "value": 200}]},
    ]},
    {"key": "pos", "label": "位置", "note": "截至信号日的近 20 个交易日涨幅", "options": [
        {"label": "不限", "conditions": []},
        {"label": "30% 以内", "conditions": [{"ind": "ret_n", "param": 20, "op": "<=", "value": 30}]},
        {"label": "30% 以上", "conditions": [{"ind": "ret_n", "param": 20, "op": ">", "value": 30}]},
    ]},
    {"key": "turnover", "label": "换手", "note": "信号日的换手率", "options": [
        {"label": "不限", "conditions": []},
        {"label": "5% 以下", "conditions": [{"ind": "turnover", "op": "<", "value": 5}]},
        {"label": "5%–15%", "conditions": [{"ind": "turnover", "op": ">=", "value": 5}, {"ind": "turnover", "op": "<", "value": 15}]},
        {"label": "15% 以上", "conditions": [{"ind": "turnover", "op": ">=", "value": 15}]},
    ]},
]


# ── 小工具 ──

def round_half(x: float, digits: int) -> float:
    """四舍五入，正中间的往远离 0 的方向取。前端用同一个式子：v = floor(|x| × 10^n + 0.5) / 10^n，x < 0 且 v ≠ 0 时取 −v
    （不出现 −0）。"""
    scale = 10.0 ** digits
    v = math.floor(abs(x) * scale + 0.5) / scale
    return -v if x < 0 and v != 0 else v


def _r(x: Optional[float], digits: int = 2) -> Optional[float]:
    return None if x is None else round_half(x, digits)


def regime_index(emotion: Any) -> int:
    """情绪指数 → 五档的下标（0 冰点 … 4 高潮）；没有分数是 -1。分界和 gate.DEFAULT 一致。"""
    if not isinstance(emotion, (int, float)) or isinstance(emotion, bool) or emotion != emotion:
        return -1
    tiers = gate.DEFAULT["emotion"]["tiers"]
    return sum(1 for t in tiers if emotion >= t)


def regimes_meta() -> list[dict]:
    tiers = gate.DEFAULT["emotion"]["tiers"]
    bounds = [0, *tiers, 100]
    out = []
    for i, (key, label) in enumerate(REGIMES):
        lo, hi = bounds[i], bounds[i + 1]
        span = f"情绪指数低于 {hi} 分" if i == 0 else f"情绪指数 {lo} 分及以上" if i == len(REGIMES) - 1 else f"情绪指数 {lo} 到 {hi} 分（不含 {hi}）"
        out.append({"key": key, "label": label, "rule": span})
    return out


def year_groups(dates: Sequence[str]) -> list[tuple[str, int, int]]:
    """→ [(年份标签, 起始下标, 结束下标（含）)]。开头那一年不足 SHORT_YEAR 个交易日的并进下一年。"""
    spans: list[list[Any]] = []
    for i, d in enumerate(dates):
        y = d[:4]
        if spans and spans[-1][0] == y:
            spans[-1][2] = i
        else:
            spans.append([y, i, i])
    if len(spans) > 1 and spans[0][2] - spans[0][1] + 1 < SHORT_YEAR:
        first = spans.pop(0)
        spans[0][1] = first[1]
    return [(str(s[0]), int(s[1]), int(s[2])) for s in spans]


def curve_stats(curve: Sequence[float]) -> tuple[float, float]:
    """净值序列（起点之前是 1）→ (累计 %, 最大回撤 %)，都没四舍五入。"""
    peak, worst, eq = 1.0, 0.0, 1.0
    for eq in curve:
        peak = max(peak, eq)
        worst = max(worst, (peak - eq) / peak * 100 if peak > 0 else 0.0)
    return ((curve[-1] if curve else 1.0) - 1) * 100, worst


def best_days_share(curve: Sequence[float], n: int = 5) -> Optional[float]:
    """最好的 n 个交易日赚的钱占整段盈利的百分比（按资金量的变化算）；整段没赚钱是 None。"""
    prev, gains = 1.0, []
    for eq in curve:
        gains.append(eq - prev)
        prev = eq
    total = (curve[-1] if curve else 1.0) - 1.0
    if total <= 0:
        return None
    return sum(sorted(gains, reverse=True)[:n]) / total * 100


# ── 估算 ──

def estimate(picks: Sequence[Sequence[Sequence[Any]]], tops: Sequence[int], regime_of_day: Sequence[int], choice: dict,
             *, detail: bool = False) -> dict:
    """按向导的选择，在预先算好的逐笔记录上模拟一个账户。前端用 TypeScript 照这里逐步重写，数字要逐字段一样。

    参数
    - picks：选中的打法各自的 picks 列表，按用户选的先后排（第一个选的排最前）。
    - tops：和 picks 一一对应，各打法原规则每天取前几只（目录里打法的 top）。
    - regime_of_day：每个交易日的行情冷热下标（0–4，算不出是 -1），长度就是交易日数 N。
    - choice：
        regimes：长度 5，冰点到高潮每档 "off"（不做）/ "light"（轻仓）/ "normal"（正常）；
        max_hold：最多同时拿几只（≥ 1）；weight：每只最多几成，0–1 的小数（3 成 = 0.3）；
        stop：亏多少卖（%，正数，如 7）；None = 不设；max_days：最多拿几天（≥ 1，买入后第几个交易日收盘卖）；
        filters（可不给）：{"cap": i, "pos": i, "turnover": i}，FILTERS 各组选的第几项，0 或不给 = 不限。

    先定每个打法每天「符合规矩的票」：同一个信号日的入选按名次排，去掉不满足 filters 的（选了某一组、而这只票那一组的桶
    不等于所选项，包括缺数据 -1 的），剩下的取前 top 只（买不进的也占名次，和引擎一样）。不选任何筛选时就是原规则的前 top 只。
    「做不做、轻仓还是正常」一律看信号日收盘的行情档 regime_of_day[signal_i]，不看买入当天。

    账户：起始资金 1，现金 cash = 1，持仓为空。逐个交易日 t = 0 … N-1：

    1. 先卖。按买入先后看每只持仓，k = t − 买入日（k ≥ 1 才能卖，T+1）。k 超出 path 的长度（数据到头）就继续拿着。
       取 path[k] = [开 o, 低 l, 收 c, 标记 f（缺省 0）]：
       a) 前面有顺延的卖单（pending）：f = 0 按 o 卖，f = 2 按 c 卖，f = 1 接着顺延；
          这天正好是原规则的卖出日（k = exit_k）而顺延单还卖不掉时，按 exit_pct 卖。
       b) 没有顺延单：收集候选卖价 ——
          · k = exit_k：原规则卖出，候选价 exit_pct；
          · stop 不是 None 且 l ≤ −stop：止损触发。f = 1 卖不掉，记顺延；f = 2 候选价 c；
            否则候选价 = o（若 o ≤ −stop，开盘就跌破了）或 −stop。
          有候选价就按其中最低的卖（日线看不出先后，按对自己不利的算）。
          没有候选价、且 k ≥ max_days：f = 1 记顺延，否则按 c 卖。
       卖出：cash += 金额 ×（1 + 价/100）×（1 − COST_PCT/100）；这一笔的收益 =（1 + 价/100）×（1 − COST_PCT/100）− 1。
    2. 再买（先卖后买，卖出的钱当天能用）。把各打法里 buy_i = t 的入选按（信号日、名次）排好，
       （只看上面定下的「符合规矩的票」），再在打法之间轮流取：第 1 个打法的第 1 只、第 2 个打法的第 1 只……第 1 个打法的第 2 只……
       跳过：信号日的行情档是 -1 或「不做」；这只股票已经拿着或今天已经买过。
       持仓满 max_hold 只就停。每只金额 = min(weight ×（轻仓再 × 0.5）× 昨天收盘的总资产, cash)；
       金额不大于 1e-9 就停。轻仓 / 正常看的是这只票信号日的行情档。
    3. 收盘记账：总资产 = cash + Σ 金额 ×（1 + path[min(k, len−1)] 的收盘/100）（k = t − 买入日，买入当天 k = 0）。

    输出（数值都按 round_half 取整）
    - days_traded：有买入的交易日数；trades：买入笔数；closed：已卖出笔数；wins：卖出收益 > 0 的笔数；
    - win_rate：wins / closed × 100，一位小数；closed = 0 是 None；
    - total_pct：最后一天总资产 − 1，×100，两位小数；max_dd_pct：最大回撤（%），两位小数；
    - curve：每个交易日收盘的总资产，四位小数。
    detail=True 时另给 trade_log（每笔：打法序号、信号日、买入日、卖出日或 None、收益），供生成目录时分档、分年统计。
    """
    n = len(regime_of_day)
    regimes = list(choice["regimes"])
    if len(regimes) != 5 or any(r not in CHOICES for r in regimes):
        raise ValueError("regimes 必须是 5 个 off / light / normal")
    max_hold = int(choice["max_hold"])
    weight = float(choice["weight"])
    stop = choice.get("stop")
    max_days = int(choice["max_days"])
    if max_hold < 1 or max_days < 1 or not 0 < weight <= 1 or (stop is not None and stop <= 0):
        raise ValueError("max_hold、max_days 至少 1，weight 在 0 到 1 之间，stop 为正数或 None")
    keep = 1 - COST_PCT / 100
    if len(tops) != len(picks):
        raise ValueError("tops 要和 picks 一一对应")
    chosen = choice.get("filters") or {}
    wanted = [int(chosen.get(g["key"]) or 0) for g in FILTERS]
    if any(not 0 <= w < len(g["options"]) for w, g in zip(wanted, FILTERS)):
        raise ValueError("filters 的选项下标超出范围")

    # 按买入日归好：by_day[t][a] = 第 a 个打法在 t 日买入的入选（按信号日、名次排）
    by_day: dict[int, list[list[Sequence[Any]]]] = defaultdict(lambda: [[] for _ in picks])
    for a, plist in enumerate(picks):
        by_signal: dict[int, list[Sequence[Any]]] = defaultdict(list)
        for p in plist:
            if all(w == 0 or p[7][g] == w for g, w in enumerate(wanted)):
                by_signal[p[0]].append(p)
        for day_picks in by_signal.values():
            day_picks.sort(key=lambda p: p[1])
            for p in day_picks[:tops[a]]:
                if p[2] >= 0:
                    by_day[p[2]][a].append(p)
    for per_arch in by_day.values():
        for lst in per_arch:
            lst.sort(key=lambda p: (p[0], p[1]))

    cash = 1.0
    prev_equity = 1.0
    positions: list[dict] = []
    curve: list[float] = []
    days_traded = trades = closed = wins = 0
    log: list[dict] = []
    for t in range(n):
        # 1) 先卖
        still: list[dict] = []
        for pos in positions:
            k = t - pos["buy"]
            path = pos["path"]
            price: Optional[float] = None
            if 1 <= k < len(path):
                e = path[k]
                o, low, c = e[0], e[1], e[2]
                f = e[3] if len(e) > 3 else 0
                if pos["pending"]:
                    if f == 0:
                        price = o
                    elif f == 2:
                        price = c
                    elif k == pos["exit_k"]:
                        price = pos["exit_pct"]
                else:
                    cands: list[float] = []
                    if k == pos["exit_k"]:
                        cands.append(pos["exit_pct"])
                    if stop is not None and low <= -stop:
                        if f == 1:
                            pos["pending"] = True
                        elif f == 2:
                            cands.append(c)
                        else:
                            cands.append(o if o <= -stop else -stop)
                    if cands:
                        price = min(cands)
                    elif k >= max_days:
                        if f == 1:
                            pos["pending"] = True
                        else:
                            price = c
            if price is None:
                still.append(pos)
                continue
            ret = (1 + price / 100) * keep - 1
            cash += pos["amount"] * (1 + ret)
            closed += 1
            wins += ret > 0
            if detail:
                pos["log"]["sell"] = t
                pos["log"]["ret"] = ret
        positions = still
        # 2) 再买
        lists = by_day[t] if t in by_day else None
        if lists:
            held = {pos["stock"] for pos in positions}
            bought = False
            depth = max(len(lst) for lst in lists)
            stop_buying = False
            for i in range(depth):
                if stop_buying:
                    break
                for a, lst in enumerate(lists):
                    if i >= len(lst):
                        continue
                    if len(positions) >= max_hold:
                        stop_buying = True
                        break
                    p = lst[i]
                    r = regime_of_day[p[0]]
                    if r < 0 or regimes[r] == "off" or p[6] in held:
                        continue
                    amount = min(weight * (LIGHT if regimes[r] == "light" else 1.0) * prev_equity, cash)
                    if amount <= 1e-9:
                        stop_buying = True
                        break
                    cash -= amount
                    held.add(p[6])
                    entry = {"amount": amount, "buy": t, "path": p[3], "exit_k": p[4], "exit_pct": p[5], "stock": p[6],
                             "pending": False, "log": None}
                    if detail:
                        entry["log"] = {"arch": a, "signal": p[0], "buy": t, "sell": None, "ret": None, "regime": r}
                        log.append(entry["log"])
                    positions.append(entry)
                    trades += 1
                    bought = True
            days_traded += bought
        # 3) 收盘记账
        equity = cash
        for pos in positions:
            path = pos["path"]
            equity += pos["amount"] * (1 + path[min(t - pos["buy"], len(path) - 1)][2] / 100)
        curve.append(equity)
        prev_equity = equity
    total, dd = curve_stats(curve)
    out: dict[str, Any] = {
        "days_traded": days_traded, "trades": trades, "closed": closed, "wins": wins,
        "win_rate": None if not closed else round_half(wins / closed * 100, 1),
        "total_pct": round_half(total, 2), "max_dd_pct": round_half(dd, 2),
        "curve": [round_half(x, 4) for x in curve],
    }
    if detail:
        out["trade_log"] = log
        out["raw_curve"] = curve
    return out


# ── 从面板生成逐笔记录 ──

class _BucketEngine(Engine):
    """原样的引擎，只在每天选完票后，用引擎自己的条件判定给新入选的票记下三个筛选桶（FILTERS 各组第几项，缺数据 -1）。"""

    def __init__(self, tactic: dict, config: Config, starts: dict[str, Optional[str]]):
        super().__init__(tactic, config, starts)
        self.filter_conds = [[[self._compile(c) for c in opt["conditions"]] for opt in group["options"]] for group in FILTERS]
        self.buckets: dict[int, list[int]] = {}

    def _select(self, ctx: Any, record: bool) -> None:
        before = len(self.samples)
        super()._select(ctx, record)
        for sample in self.samples[before:]:
            self.buckets[id(sample)] = [self._bucket(groups, sample.code) for groups in self.filter_conds]

    def _bucket(self, options: list[list[Any]], code: str) -> int:
        for i, conds in enumerate(options):
            if i == 0:
                continue
            hits = [self._eval(c, code) for c in conds]
            if any(h is None for h in hits):
                return -1                                   # 缺数据：选了这一组筛选时不入选
            if all(hits):
                return i
        return -1


def _engine_run(tactic: dict, prep: report.Prepared, root: Optional[Path], *, top: Optional[int] = None) -> _BucketEngine:
    t = normalize(tactic)
    if top is not None:
        t = {**t, "rank": {**t["rank"], "top": max(top, t["rank"]["top"])}}
    engine = _BucketEngine(t, Config(commission=COMMISSION, slippage=SLIPPAGE, strict=True), prep.starts)
    for day in report.stream_days(prep.load_from, prep.days[-1], prep.days, root,
                                  minute=engine.needs_minute or engine.minute_for_order, minute_from=prep.start):
        engine.feed(day, prep.mode_of(day["date"]))
    engine.finish()
    return engine


def _path_of(store: columnar.Store, s: Sample, exit_k: int) -> tuple[list[list[float]], list[float]]:
    """→ (path, 逐日复权因子)。见模块说明。"""
    at = store.day_at[s.buy_date or ""]
    j = store.code_at[s.code]
    buy = s.buy_px or 0.0
    get = store.getters
    want = min(exit_k, PATH_DAYS) if exit_k > 0 else PATH_DAYS
    factor = 1.0
    path: list[list[float]] = []
    factors: list[float] = []
    last_c = 0.0
    k = 0
    n = len(store.days)
    while at + k < n:
        d = at + k
        here = bool(store.present[d, j]) and not get["halt"](d, j)
        if k > 0 and here:
            xr = get["xr"](d, j)
            if xr is None:
                break                                      # 除权因子未知（面板缺口），后面的价格接不上
            factor *= xr
        if not here:
            path.append([last_c, last_c, last_c, 1])
        else:
            o, h, low, c = (get[x](d, j) * factor / buy * 100 - 100 for x in ("o", "h", "l", "c"))
            last_c = round_half(c, 2)
            entry = [round_half(o, 2), round_half(low, 2), last_c]
            dn = None if get["nolimit"](d, j) else get["dn"](d, j)
            if k > 0 and dn is not None:
                if get["h"](d, j) <= dn + EPS:
                    entry.append(1)
                elif get["o"](d, j) <= dn + EPS:
                    entry.append(2)
            path.append(entry)
        factors.append(factor)
        if k >= want and not (len(path[-1]) > 3 and path[-1][3] == 1 and k < want + LOCK_TAIL and (exit_k < 0 or k < exit_k)):
            break
        k += 1
    while len(factors) <= max(exit_k, 0) and at + len(factors) < n:
        d = at + len(factors)
        if store.present[d, j] and not get["halt"](d, j):
            xr = get["xr"](d, j)
            factor = factor * xr if xr is not None else factor
        factors.append(factor)
    return path, factors


def archetype_picks(tactic: dict, prep: report.Prepared, store: columnar.Store, codes: dict[str, int],
                    root: Optional[Path]) -> tuple[list[list[Any]], dict]:
    """在全区间跑一条战法（每天取到前 PICK_TOP 只），→ (picks, 说明)。"""
    engine = _engine_run(tactic, prep, root, top=PICK_TOP)
    dates = prep.in_range
    pos_of = {d: i for i, d in enumerate(dates)}
    hold = engine.t["default_hold"]
    picks: list[list[Any]] = []
    unfilled: dict[str, int] = defaultdict(int)
    open_at_end = unknown_factor = 0
    for s in engine.samples:
        if s.event_date not in pos_of:
            continue
        stock = codes.setdefault(s.code, len(codes))
        sig = pos_of[s.event_date]
        buckets = engine.buckets[id(s)]
        if s.status != "filled" or not s.buy_date:
            unfilled[s.status] += 1
            picks.append([sig, s.rank or 0, -1, [], -1, None, stock, buckets])
            continue
        leg = s.legs[hold]
        buy_i = pos_of[s.buy_date]
        exit_k = -1
        if leg.status == "done" and leg.sell_date in pos_of:
            exit_k = pos_of[leg.sell_date] - buy_i
        elif leg.status == "ex_right":
            unknown_factor += 1
        else:
            open_at_end += 1
        path, factors = _path_of(store, s, exit_k)
        exit_pct: Optional[float] = None
        if exit_k > 0:
            raw = (leg.sell_px or 0.0) / (1 - SLIPPAGE)
            exit_pct = round_half((raw * factors[exit_k] / (s.buy_px or 1.0) - 1) * 100, 2)
        picks.append([sig, s.rank or 0, buy_i, path, exit_k, exit_pct, stock, buckets])
    first = dates[min(engine.required_history(), len(dates) - 1)]
    starts = [c.valid_from for _, c in engine.conditions()]
    if NEVER in starts:
        raise ValueError(f"{engine.t['name']} 用到的指标在这份面板上一天都没有，算不了")
    first = max([first, *starts])
    info = {"range": {"first": first, "last": dates[-1]}, "top": normalize(tactic)["rank"]["top"],
            "unfilled": dict(sorted(unfilled.items())),
            "open_at_end": open_at_end, "unknown_factor": unknown_factor, "default_hold": hold}
    return picks, info


def trade_breakdown(est: dict, regime_of_day: Sequence[int], dates: Sequence[str], bench: dict) -> dict:
    """baseline 的分档、分年统计（由 estimate(detail=True) 的结果算）。"""
    log = est["trade_log"]
    by_regime = []
    for r in range(5):
        rows = [x for x in log if x["regime"] == r]
        done = [x["ret"] for x in rows if x["ret"] is not None]
        by_regime.append({
            "days": len({x["buy"] for x in rows}), "trades": len(rows), "closed": len(done),
            "win_rate": _r(sum(1 for v in done if v > 0) / len(done) * 100, 1) if done else None,
            "avg_pct": _r(sum(done) / len(done) * 100, 2) if done else None,
        })
    curve = est["raw_curve"]
    by_year = []
    for label, lo, hi in year_groups(dates):
        base = curve[lo - 1] if lo > 0 else 1.0
        rows = [x for x in log if lo <= x["buy"] <= hi]
        done = [x["ret"] for x in rows if x["ret"] is not None]
        peak, dd = base, 0.0
        for eq in curve[lo:hi + 1]:
            peak = max(peak, eq)
            dd = max(dd, (peak - eq) / peak * 100)
        by_year.append({
            "year": label, "first": dates[lo], "last": dates[hi],
            "total_pct": _r((curve[hi] / base - 1) * 100), "max_dd_pct": _r(dd),
            "days": len({x["buy"] for x in rows}), "trades": len(rows),
            "win_rate": _r(sum(1 for v in done if v > 0) / len(done) * 100, 1) if done else None,
            "benchmark_pct": _bench_pct(bench, lo, hi),
        })
    return {"by_regime": by_regime, "by_year": by_year}


def _bench_pct(bench: dict, lo: int, hi: int) -> Optional[float]:
    """上证在下标 lo 到 hi（含）这一段的涨跌幅（%）：从 lo 前一天的收盘算起（lo = 0 用第一天的前收）。"""
    close = bench["close"]
    base = close[lo - 1] if lo > 0 else bench.get("prev_close")
    end = close[hi]
    return None if base is None or end is None else _r((end / base - 1) * 100)


def summary(est: dict, bench: dict) -> dict:
    curve = est["raw_curve"]
    log = est["trade_log"]
    done = [x["ret"] for x in log if x["ret"] is not None]
    total, dd = curve_stats(curve)
    return {
        "days": est["days_traded"], "trades": est["trades"], "closed": est["closed"],
        "win_rate": est["win_rate"], "avg_pct": _r(sum(done) / len(done) * 100, 2) if done else None,
        "total_pct": _r(total), "max_dd_pct": _r(dd),
        "best5_share_pct": _r(best_days_share(curve), 1),
        "benchmark_pct": _bench_pct(bench, 0, len(bench["close"]) - 1),
    }


def check_filters(rule: dict) -> None:
    """每个筛选项的条件追加到战法的个股条件里都要能通过规则校验（保存模式时后端就是这么拼的）。"""
    for group in FILTERS:
        for opt in group["options"][1:]:
            stock = rule.get("stock") or {"mode": "all", "items": []}
            trial = {**rule, "stock": {**stock, "items": [*stock.get("items", []), *opt["conditions"]]}}
            errors = validate(trial)
            if errors:
                raise ValueError(f"筛选「{group['label']} · {opt['label']}」拼进 {rule.get('name')} 后校验不过：{errors[0]['message']}")


def combo_stats(picks: Sequence[Sequence[Any]], top: int, wanted: Sequence[int]) -> dict:
    """按原规则卖法逐笔统计（不带仓位、不复利）：先按 wanted（FILTERS 各组选第几项，0 = 不限）过滤，每个信号日取前 top 只。"""
    by_signal: dict[int, list[Sequence[Any]]] = defaultdict(list)
    for p in picks:
        if all(w == 0 or p[7][g] == w for g, w in enumerate(wanted)):
            by_signal[p[0]].append(p)
    keep = 1 - COST_PCT / 100
    rets, days = [], set()
    for sig, rows in by_signal.items():
        for p in sorted(rows, key=lambda x: x[1])[:top]:
            if p[2] >= 0 and p[4] > 0:
                rets.append((1 + p[5] / 100) * keep - 1)
                days.add(sig)
    return {"trades": len(rets), "days": len(days),
            "avg_pct": _r(sum(rets) / len(rets) * 100, 2) if rets else None,
            "win_rate": _r(sum(1 for v in rets if v > 0) / len(rets) * 100, 1) if rets else None}


def suggested(by_regime: list[dict]) -> dict:
    """历史上平均每笔为负、或一笔都没有的档默认不做，其余正常。"""
    return {"regimes": ["off" if r["avg_pct"] is None or r["avg_pct"] < 0 else "normal" for r in by_regime]}


# ── 内置模式（showcase）──

def showcase(item: dict, settings: dict, dates: list[str], regime_of_day: list[int], bench: dict,
             root: Optional[Path], today: date) -> dict:
    """内置模式在面板全区间上的组合回测（和战绩页同一个引擎），外加诚实标注。"""
    from backtest.tactics import mode_probe

    req = {**settings, "range": {"start": dates[0], "end": dates[-1]}, "mode": mode_probe.resolve(item["spec"]),
           "execution": "strict"}
    res = portfolio.run_mode(req, root=root, today=today)
    free = portfolio.run_mode({**req, "mode": {**req["mode"], "max_turnover_pct": None}}, root=root, today=today)
    if [c["date"] for c in res["curve"]] != dates:
        raise ValueError(f"{item['id']} 的净值日期和面板交易日对不上")
    if not res["capital"]["pnl_matches"] or not res["funnel"]["sum_matches"]:
        raise ValueError(f"{item['id']} 的资金或样本核对没通过")
    initial = res["capital"]["initial"]
    curve = [c["equity"] / initial for c in res["curve"]]
    pos_of = {d: i for i, d in enumerate(dates)}
    bought = [s for s in res["samples"] if s.get("buy_date")]
    closed = [s for s in bought if not s.get("holding") and s.get("return_pct") is not None]
    total, dd = curve_stats(curve)
    pnl = res["capital"]["pnl"]
    top_trade = max((s["pnl"] for s in closed), default=0.0)
    top_share = top_trade / pnl * 100 if pnl > 0 else None
    best5 = best_days_share(curve)
    cut = _months_back_index(dates, 3)
    recent = (curve[-1] / curve[cut - 1] - 1) * 100 if cut > 0 else (curve[-1] - 1) * 100
    days_traded = len({s["buy_date"] for s in bought})
    stats = {
        "first": dates[0], "last": dates[-1], "days": days_traded, "trades": len(bought), "closed": len(closed),
        "win_rate": _r(sum(1 for s in closed if s["return_pct"] > 0) / len(closed) * 100, 1) if closed else None,
        "total_pct": _r(total), "max_dd_pct": _r(dd), "best5_share_pct": _r(best5, 1),
        "top_trade_share_pct": _r(top_share, 1), "recent3m_pct": _r(recent),
        "benchmark_pct": _bench_pct(bench, 0, len(dates) - 1),
    }
    by_year = []
    for label, lo, hi in year_groups(dates):
        base = curve[lo - 1] if lo > 0 else 1.0
        rows = [s for s in bought if lo <= pos_of[s["buy_date"]] <= hi]
        shut = [s for s in rows if s in closed]
        peak, ydd = base, 0.0
        for eq in curve[lo:hi + 1]:
            peak = max(peak, eq)
            ydd = max(ydd, (peak - eq) / peak * 100)
        by_year.append({"year": label, "first": dates[lo], "last": dates[hi], "total_pct": _r((curve[hi] / base - 1) * 100),
                        "max_dd_pct": _r(ydd), "days": len({s["buy_date"] for s in rows}), "trades": len(rows),
                        "win_rate": _r(sum(1 for s in shut if s["return_pct"] > 0) / len(shut) * 100, 1) if shut else None,
                        "benchmark_pct": _bench_pct(bench, lo, hi)})
    by_regime = []
    for r in range(5):
        rows = [s for s in bought if regime_of_day[pos_of[s["event_date"]]] == r]
        shut = [s["return_pct"] for s in rows if s in closed]
        by_regime.append({"days": len({s["buy_date"] for s in rows}), "trades": len(rows), "closed": len(shut),
                          "win_rate": _r(sum(1 for v in shut if v > 0) / len(shut) * 100, 1) if shut else None,
                          "avg_pct": _r(sum(shut) / len(shut), 2) if shut else None})
    notes = honesty_notes(days_traded, best5, top_share, recent, total, screened=True)
    peak_i, low_i = dd_span(curve)
    bench_total = _bench_pct(bench, 0, len(dates) - 1)
    checks = gates(total=total, bench=bench_total, years=by_year, dd=dd,
                   dd_days=(dates[max(peak_i, 0)], dates[max(low_i, 0)]), days=days_traded, best5=best5,
                   capped_total=res["capital"]["total_return_pct"],
                   capped_binding=any(s.get("capacity_limited") for s in res["samples"])
                   or res["capital"]["total_return_pct"] != free["capital"]["total_return_pct"])
    worst = min(by_year, key=lambda y: float(y["total_pct"] or 0.0))
    return {"id": item["id"], "version": item["version"], "name": item["spec"]["name"],
            "status": "passed" if all(g["pass"] for g in checks) else "watching",
            "gates": checks,
            "worst_year": {"year": worst["year"], "return_pct": worst["total_pct"], "index_pct": worst["benchmark_pct"]},
            "split": split_of(curve, dates, bench),
            "disclosure": item.get("disclosure"),
            "max_turnover_pct": item["spec"].get("max_turnover_pct"),
            "settings": {k: settings[k] for k in ("capital", "commission_bps", "slippage_pct")},
            "curve": [_r(x, 4) for x in curve], "stats": stats, "by_year": by_year, "by_regime": by_regime, "notes": notes,
            "trades": res["trade_rows"]}


def dd_span(curve: Sequence[float]) -> tuple[int, int]:
    """最大回撤那一段：(之前的高点下标, 最低点下标)；高点是起点之前的 1 时下标是 -1。"""
    peak, peak_i, worst, span = 1.0, -1, 0.0, (-1, -1)
    for i, eq in enumerate(curve):
        if eq > peak:
            peak, peak_i = eq, i
        dd = (peak - eq) / peak if peak > 0 else 0.0
        if dd > worst:
            worst, span = dd, (peak_i, i)
    return span


def _pct(v: Optional[float], digits: int = 1) -> str:
    return "—" if v is None else f"{v:+.{digits}f}%".replace("-", "−")


def gates(*, total: float, bench: Optional[float], years: list[dict], dd: float, dd_days: tuple[str, str],
          days: int, best5: Optional[float], capped_total: Optional[float], capped_binding: bool) -> list[dict]:
    """SPEC §6.4 六条门槛逐条：{key, label, pass, detail}，label / detail 是给页面的大白话。
    years：[{year, total_pct}]；dd_days：最大回撤从哪天（之前的高点）到哪天（最低点）。"""
    need = math.ceil(len(years) * GATE_YEARS_SHARE)
    losing = [y for y in years if y["total_pct"] <= 0]
    worst = min(years, key=lambda y: y["total_pct"]) if years else None
    def month(d: str) -> str:
        return f"{d[:4]} 年 {int(d[5:7])} 月"
    lo, hi = dd_days
    where = (f"在 {month(hi)}" if lo[:7] == hi[:7] else f"从 {month(lo)}到 {hi[5:7].lstrip('0')} 月" if lo[:4] == hi[:4]
             else f"从 {month(lo)}到 {month(hi)}")
    beat_capped = capped_total is not None and bench is not None and capped_total > bench
    out = [
        {"key": "beat", "label": "整段跑赢上证", "pass": bench is not None and total > bench,
         "detail": f"整段 {_pct(total)}，同期上证 {_pct(bench)}"},
        {"key": "years", "label": f"{len(years)} 年里至少 {need} 年赚钱", "pass": len(years) - len(losing) >= need,
         "detail": f"{len(years) - len(losing)} 年赚钱" + (f"，最差的 {worst['year']} 年 {_pct(worst['total_pct'])}" if losing and worst else "，每年都赚")},
        {"key": "dd", "label": f"最大回撤不超过 {GATE_MAX_DD:g}%", "pass": dd <= GATE_MAX_DD,
         "detail": f"{dd:.1f}%，{where}" if dd > 0 else "没有回撤"},
        {"key": "days", "label": f"出手不少于 {GATE_MIN_DAYS} 天", "pass": days >= GATE_MIN_DAYS, "detail": f"出手 {days} 天"},
        {"key": "best5", "label": "不靠少数几天：最好的 5 天赚的不到一半", "pass": best5 is not None and best5 < GATE_BEST5,
         "detail": "整段没赚钱" if best5 is None else f"最好的 5 天占了整段盈利的 {best5:.0f}%"},
        {"key": "cap", "label": "买入不超过前一天成交额的 2%，仍跑赢上证", "pass": beat_capped,
         "detail": f"设上限后整段 {_pct(capped_total)}" + ("" if capped_binding else "，20 万本金下这个上限一笔都没卡到")},
    ]
    return out


def split_of(curve: Sequence[float], dates: Sequence[str], bench: dict) -> dict:
    """两段合计：{unseen, seen}，每段 {first, last, return_pct, index_pct}；面板没覆盖到那段是 None。"""
    out: dict[str, Optional[dict]] = {}
    for key, (y0, y1) in SPLIT.items():
        idx = [i for i, d in enumerate(dates) if y0 <= d[:4] <= y1]
        if not idx:
            out[key] = None
            continue
        lo, hi = idx[0], idx[-1]
        base = curve[lo - 1] if lo > 0 else 1.0
        out[key] = {"first": dates[lo], "last": dates[hi], "return_pct": _r((curve[hi] / base - 1) * 100),
                    "index_pct": _bench_pct(bench, lo, hi)}
    return out


def honesty_notes(days: int, best5: Optional[float], top_share: Optional[float], recent: float, total: float,
                  *, screened: bool) -> list[str]:
    notes = []
    if days < 30:
        notes.append(f"出手只有 {days} 天，样本太少，这个结果还不能当真")
    if total <= 0:
        notes.append("整段回测是亏的")
    elif best5 is not None and best5 >= 50:
        notes.append(f"最好的 5 个交易日赚的钱，占了整段盈利的 {_r(best5, 0):g}%")
    if top_share is not None and top_share >= 50:
        notes.append(f"最赚钱的一笔占了整段盈利的 {_r(top_share, 0):g}%")
    if recent < 0:
        notes.append(f"最近 3 个月亏了 {_r(-recent, 1):g}%")
    if screened:
        notes.append("规则是在历史数据上筛选出来的，过去好看不代表以后也好看")
    return notes


def _months_back_index(dates: list[str], months: int) -> int:
    """最后一天往前推 months 个月后的第一个交易日的下标。"""
    last = date.fromisoformat(dates[-1])
    m = last.month - months
    y = last.year + (m - 1) // 12
    m = (m - 1) % 12 + 1
    day = min(last.day, [31, 29 if y % 4 == 0 and (y % 100 or y % 400 == 0) else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1])
    cut = date(y, m, day).isoformat()
    return next((i for i, d in enumerate(dates) if d > cut), len(dates) - 1)


# ── 整份目录 ──

def market_series(store: columnar.Store, dates: list[str]) -> tuple[list[int], dict, list[str]]:
    """→ (行情档, 上证 {name, source, prev_close（第一天的前收）, close}, 说明)。"""
    regime: list[int] = []
    bench: list[Optional[float]] = []
    notes: list[str] = []
    first = ((store.side[store.day_at[dates[0]]].get("index") or {}).get(panel.INDEX_KEY) or {}).get("pc")
    for d in dates:
        side = store.side[store.day_at[d]]
        emotion = (side.get("market") or {}).get("emotion_index")
        if emotion is None:
            emotion = gate.summary(side.get("market") or {})["emotion_index"]
        regime.append(regime_index(emotion))
        idx = (side.get("index") or {}).get(panel.INDEX_KEY) or {}
        close = idx.get("c")
        bench.append(close if isinstance(close, (int, float)) and close > 0 else None)
    if -1 in regime:
        miss = [d for d, r in zip(dates, regime) if r < 0]
        notes.append(f"{len(miss)} 个交易日算不出情绪指数（{miss[0]} 起），行情档记 -1，估算时这些日子不买")
    if None in bench:
        miss = [d for d, b in zip(dates, bench) if b is None]
        notes.append(f"{len(miss)} 个交易日盘后包里没有上证指数（{miss[0]} 起），记 null")
    out = {"name": "上证指数", "source": "通达信盘后包里的上证指数（sh000001）日线，和面板同一份数据",
           "prev_close": first if isinstance(first, (int, float)) and first > 0 else None, "close": bench}
    return regime, out, notes


def build(root: Optional[Path] = None, *, today: Optional[date] = None,
          archetypes: Optional[Iterable[dict]] = None, showcase_ids: Iterable[str] = SHOWCASE,
          tactics: Optional[dict[str, dict]] = None) -> dict:
    """生成整份目录（Python 对象）。只读面板（列式面板旧了会在数据根里重建），不写别的文件。
    tactics：战法 id → 规则，默认用内置战法（presets.json）；测试用它换成合成规则。"""
    today = today or datetime.now(BEIJING).date()
    status, days, _files = report.usable_days(root)
    if status.get("gaps") or status.get("failed"):
        raise report.Refused("面板中间有缺口或下载失败的日子，补齐后再生成目录")
    prep = report.prepare({"start": days[0], "end": days[-1]}, root, today)
    dates = prep.in_range
    store = columnar.ready(prep.days, root)
    regime_of_day, benchmark, notes = market_series(store, dates)
    from backtest.tactics import cli

    if tactics is None:
        tactics = {}
        for p in cli.presets()["presets"]:
            if not p["valid"]:
                raise ValueError(f"内置战法 {p['id']} 没通过校验")
            tactics[p["id"]] = p["tactic"]
    codes: dict[str, int] = {}
    out_arch = []
    for spec in archetypes if archetypes is not None else ARCHETYPES:
        rule = tactics[spec["tactic"]]
        picks, info = archetype_picks(rule, prep, store, codes, root)
        check_filters(rule)
        est = estimate([picks], [info["top"]], regime_of_day, BASELINE, detail=True)
        parts = trade_breakdown(est, regime_of_day, dates, benchmark)
        traded = [r for r in parts["by_regime"] if r["avg_pct"] is not None]
        out_arch.append({
            **{k: spec[k] for k in ("key", "label", "blurb", "tactic", "rule")},
            "tactic_name": rule["name"], "range": info["range"], "top": info["top"],
            "picks": picks,
            "baseline": {"choice": BASELINE, "all": summary(est, benchmark), **parts,
                         "every_regime_loses": bool(traded) and all(r["avg_pct"] < 0 for r in traded)},
            "suggested": suggested(parts["by_regime"]),
            "data_notes": {k: info[k] for k in ("unfilled", "open_at_end", "unknown_factor")},
        })
    import json as _json
    defs = _json.loads((Path(__file__).with_name("mode_presets.json")).read_text(encoding="utf-8"))
    shows = [showcase(item, defs["settings"], dates, regime_of_day, benchmark, root, today)
             for item in defs["presets"] if item["id"] in set(showcase_ids)]
    return {
        "schema": SCHEMA,
        "built_at": datetime.now(BEIJING).isoformat(timespec="seconds"),
        "panel": {"first": dates[0], "last": dates[-1], "days": len(dates), "snapshot_id": status.get("snapshot")},
        "cost_pct": COST_PCT, "light": LIGHT, "path_days": PATH_DAYS,
        "dates": dates,
        "regime_rule": REGIME_RULE,
        "regimes": regimes_meta(),
        "regime_of_day": regime_of_day,
        "benchmark": benchmark,
        "filters": FILTERS,
        "stocks": [c for c, _ in sorted(codes.items(), key=lambda kv: kv[1])],
        "archetypes": out_arch,
        "showcase": shows,
        "notes": notes,
        "statement": "历史统计不代表未来收益，不构成投资建议",
    }
