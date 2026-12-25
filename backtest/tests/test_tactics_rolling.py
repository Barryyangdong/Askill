"""滚动状态（近 250 日涨停、触板次数，30 日复权收盘）：换成紧凑存法以后，算出来的和每天从头数一遍完全一样，也不再按天攒 Python 对象；
平时一天一天往后加，和整条重算出来的面板文件逐字节一样。不联网、不读 .local。"""
from __future__ import annotations

import random
import sys
from typing import Any

from backtest.tactics import panel, readings
from backtest.tests.test_tactics_support import bar, business_days, row_of

COLS = ["code", "zt", "touch", "c", "xr"]
CODES = ["600001", "300002", "920003"]


def test_rolling_state_matches_counting_from_scratch():
    """330 天、三只股票，带停牌（整行没有）、除权、除权因子断开；每天先问「加上今天之后」，再滚进去。"""
    rng = random.Random(20261225)
    hist = readings.History()
    flags: dict[str, list[tuple[bool, bool]]] = {code: [] for code in CODES}
    closes: dict[str, list[float]] = {code: [] for code in CODES}
    cum = dict.fromkeys(CODES, 1.0)
    full = 0
    for i in range(330):
        rows = []
        for code in CODES:
            if rng.random() < 0.08:
                continue
            zt = rng.random() < 0.2
            touch = zt or rng.random() < 0.15
            xr = None if rng.random() < 0.01 else rng.choice([1.0, 1.0, 1.0, 1.237])
            close = round(rng.uniform(3, 60), 2)
            window = [*flags[code], (zt, touch)][-readings.ROLL_DAYS:]
            assert hist.roll(code, zt, touch) == (sum(z for z, _ in window), sum(t for _, t in window), len(window))
            full += len(window) == readings.ROLL_DAYS
            assert hist.series(code, xr, close) == ([close] if xr is None else [*closes[code][-readings.CLOSE_DAYS:], close * (cum[code] * xr)])
            flags[code].append((zt, touch))
            if xr is None:
                closes[code], cum[code] = [], 1.0
            else:
                cum[code] *= xr
            closes[code].append(close * cum[code])
            rows.append([code, zt, touch, close, xr])
        hist.push({"date": f"第 {i} 天", "cols": COLS, "rows": rows})
    assert full > 100, "要真的走到窗口满了、往外挤最早一天"


def test_rolling_state_stays_small():
    """五千多只 × 250 天要是每天留一个小对象，光这一项就约 100 MB，网站版夜里整条重算会撞上容器的内存上限。"""
    hist = readings.History()
    for i in range(400):
        hist.push({"date": f"第 {i} 天", "cols": COLS, "rows": [["600001", i % 3 == 0, i % 2 == 0, 10.0 + i / 100, 1.0]]})
    flags, closes = hist.flags["600001"], hist.closes["600001"]
    assert (len(flags), len(closes)) == (readings.ROLL_DAYS, readings.CLOSE_DAYS)
    assert isinstance(flags, bytearray) and closes.typecode == "d"
    assert sys.getsizeof(flags) + sys.getsizeof(closes) < 1024


def raw_days(n: int, stocks: dict[str, dict[int, Any]], away: dict[str, range]) -> list[dict]:
    """盘后包的样子：每只股票写哪天是什么走势，没写的平盘；away 是停牌的日子，整行没有。"""
    last = dict.fromkeys(stocks, 10.0)
    index = {"pc": 3000.0, "o": 3000.0, "h": 3000.0, "l": 3000.0, "c": 3000.0, "amt": 1e11}
    out = []
    for i, day in enumerate(business_days(n, "2025-03-03")):
        rows = []
        for code in sorted(stocks):
            if i in away.get(code, ()):
                continue
            pc, o, h, low, last[code], vol = bar(stocks[code].get(i), last[code])
            rows.append([code, f"股票{code[-3:]}", "sh", pc, o, h, low, last[code], vol, 1e8])
        out.append({"date": day, "source": "synthetic", "cols": panel.RAW_COLS, "rows": rows, "index": {panel.INDEX_KEY: index}})
    return out


def test_adding_days_one_at_a_time_equals_deriving_the_whole_chain(tmp_path):
    """近 250 日次数数的是每只股票自己有行情的日子。停过牌的要往回多看几天才凑得满 250 天，原来往后加一天只往回重放 260 个交易日，
    加出来的比整条重算少几次；停牌超过 260 个交易日的，复牌那天还会被当成新股。"""
    first, total = 300, 316
    filler = {f"6009{i:02d}": {} for i in range(8)}
    raws = raw_days(total, {**filler, "600001": {5: "zt", 40: "zt", 45: "zb", 47: "zt", 54: "zt", 100: "zt"}, "600002": {15: "zt", 310: "zt"}},
                    {"600001": range(200, 230), "600002": range(20, 310)})
    days = [raw["date"] for raw in raws]
    whole, daily = tmp_path / "whole", tmp_path / "daily"
    read = lambda root: [panel.day_path(d, root).read_bytes() for d in panel.list_days(root)]  # noqa: E731
    for raw in raws:
        panel.write_day(raw, whole)
    panel.rederive(root=whole)
    for raw in raws[:first]:
        panel.write_day(raw, daily)
    panel.rederive(root=daily)
    for raw in raws[first:]:
        panel.write_day(raw, daily)
        panel.rederive(root=daily, incremental=True)
    assert read(daily) == read(whole)
    assert panel.read_meta(daily)["snapshot"] == panel.read_meta(whole)["snapshot"]

    # 停牌 30 天的：最后一天往回数 250 个自己的日子，从第 36 天起，第 5 天那次涨停已经滚出去
    row = row_of(panel.read_day(days[-1], daily), "600001")
    assert (row["zt250"], row["touch250"], row["n250"]) == (4, 5, 250)
    # 停牌 290 天的：复牌当天接着停牌前算，涨停照样是涨停，上市天数接着数
    before, back = (row_of(panel.read_day(days[i], daily), "600002") for i in (19, 310))
    assert (back["zt"], back["nolimit"], back["n250"], back["ld"] - before["ld"]) == (True, False, 21, 1)

    # 晚到的数据让往日从中间某天起重算，也还是同一份
    panel.rederive(root=daily, since=days[290], incremental=True)
    assert read(daily) == read(whole)
