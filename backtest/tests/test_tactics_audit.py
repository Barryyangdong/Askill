"""2026-12-15 回测方法核对后补的用例：停牌缺行（盘后包不收停牌的股票）、跌停卖不出的当日处理、
同日多条卖出线的先后、分窗 / 样本内外按信号日的对照口径、买入日成交额读数。全部合成面板，不联网。"""
from __future__ import annotations

from typing import Any, Optional

import pytest

from backtest.tactics import readings
from backtest.tactics.engine import Config
from backtest.tactics.limits import NameHistory
from backtest.tactics.panel import INDEX_KEY, RAW_COLS, derive_day
from backtest.tactics.report import run_days
from backtest.tests.test_tactics_phase3 import D, FILL, FREE, bars, build
from backtest.tests.test_tactics_support import bar, row_of, tactic

A, B = "600001", "600002"


def chain(n: int, stocks: dict[str, dict[int, Any]], absent: dict[str, set[int]], *, start_price: float = 10.0) -> list[dict]:
    """像 make_days，但 absent 里的日子这只股票整行没有（真实盘后包对停牌股票就是这样），并且带着 History 逐日派生。"""
    last = {code: start_price for code in stocks}
    hist = readings.History()
    prev: Optional[dict] = None
    out: list[dict] = []
    for i, day in enumerate(D[:n]):
        rows = []
        for code in sorted(stocks):
            if i in absent.get(code, ()):
                continue
            pc, o, h, low, c, vol = bar(stocks[code].get(i), last[code])
            last[code] = c
            rows.append([code, f"股票{code[-3:]}", "sh", pc, o, h, low, c, vol, 0.0 if vol == 0 else 1e8])
        raw = {"date": day, "source": "synthetic", "cols": RAW_COLS, "rows": rows,
               "index": {INDEX_KEY: {"pc": 3000.0, "o": 3000.0, "h": 3000.0, "l": 3000.0, "c": 3000.0, "amt": 1e11}}}
        prev = derive_day(raw, prev, NameHistory({}), None, None, hist)
        hist.push(prev)
        out.append(prev)
    return out


# ── 面板：停牌缺行后接着停牌前算 ──

def test_streak_continues_across_a_suspension_with_no_rows():
    # 两连板后停牌三天（盘后包里整行没有），复牌当天再涨停：是三连板，不是首板
    days = chain(8, {**FILL, A: {1: "zt", 2: "zt", 6: "zt"}}, {A: {3, 4, 5}})
    back = row_of(days[6], A)
    assert (back["zt"], back["streak"], back["lb"]) == (True, 3, 3)
    assert back["xr"] == 1.0 and not back["nolimit"]
    assert days[6]["market"]["max_lb"] == 3
    # 上市天数接着数（面板起点就在的老股是 KNOWN），不当成新股
    assert back["ld"] == row_of(days[2], A)["ld"] >= 10 ** 6


def test_ex_right_during_suspension_gives_a_factor_not_one():
    # 停牌期间除权：复牌日的前收（除权参考价）对不上停牌前收盘，因子 = 停牌前收盘 ÷ 复牌日前收
    days = chain(6, {**FILL, A: {4: (5.0, 5.0, 5.0, 5.0, 5.0)}}, {A: {2, 3}})
    assert row_of(days[4], A)["xr"] == pytest.approx(2.0)
    assert not row_of(days[4], A)["nolimit"]


def test_a_code_never_seen_before_is_still_a_new_stock():
    days = chain(5, {**FILL, A: {}}, {A: {0, 1, 2}})
    first = row_of(days[3], A)
    assert first["ld"] == 1 and first["xr"] == 1.0


def test_board_break_stays_when_the_stock_did_not_limit_up_on_resumption():
    days = chain(8, {**FILL, A: {1: "zt", 2: "zt"}}, {A: {3, 4, 5}})
    assert row_of(days[6], A)["streak"] == 0 and row_of(days[6], A)["lb"] == 0


# ── 引擎：买入日停牌、持仓停牌 ──

def test_buy_day_without_a_row_is_halted_not_missing_data():
    days = chain(6, {**FILL, A: {1: "zt"}}, {A: {2}})
    out = run_days(tactic(), days, D[1], D[1], config=FREE)
    assert out["samples"][0]["status"] == "halted"
    assert not out["nav"]["partial"]
    # 允许顺延时，复牌那天买进
    later = run_days(tactic(fill={"at": "open", "skip_limit_open": True, "defer_days": 1}), days, D[1], D[1], config=FREE)
    assert (later["samples"][0]["status"], later["samples"][0]["buy_date"]) == ("counted", D[3])


def test_nav_survives_a_holding_that_is_suspended():
    # 买入后停牌两天（整行没有）再复牌：净值路径不作废，停牌那两天按停牌前收盘估值
    days = chain(8, {**FILL, A: {1: "zt", 2: (11.0, 11.2, 11.0, 11.2), 5: (11.5, 11.6, 11.4, 11.5)}}, {A: {3, 4}})
    out = run_days(tactic(hold_days=[2], default_hold=2), days, D[1], D[6], config=FREE)
    nav = out["nav"]
    assert nav["available"] and nav["suspended_marks"] == 2
    trade, = nav["trades"]
    assert trade["marks"][0] == trade["marks"][1] == trade["marks"][2]
    # 到期日落在停牌里：复牌当天开盘卖
    assert trade["sell_date"] == D[5] and nav["avg_position_pct"] is not None


# ── 引擎：盘中卖点触发时封在跌停 ──

def test_stop_blocked_at_limit_down_sells_later_the_same_day_if_it_opens():
    hold = {"hold_days": [5], "default_hold": 5, "exits": [{"type": "stop_loss", "pct": 5}]}
    base = {1: "zt", 2: (11.0, 11.0, 11.0, 11.0)}
    # 第 3 天开盘就封跌停（9.9），盘中打开、收在 10.6：当天按收盘价卖，不顺延到第 4 天的高开
    days = build(7, {**FILL, A: {**base, 3: (9.9, 10.8, 9.9, 10.6), 4: (12.0, 12.0, 12.0, 12.0)}})
    s = run_days(tactic(**hold), days, D[1], D[1], config=FREE)["samples"][0]
    assert (s["sell_date"], s["sell_price"], s["exit_reason"]) == (D[3], 10.6, "止损")
    # 有分钟线：按打开后第一根能卖的开盘价
    days[3]["minute"] = {A: bars([(931, 9.9), (932, 10.2), (1455, 10.6)], auc=(9.9, 50))}
    s = run_days(tactic(**hold, buy_groups=[]), days, D[1], D[1], config=FREE)["samples"][0]
    rule = tactic(**{**hold, "exits": [{"type": "stop_loss", "pct": 5}, {"type": "trailing", "pct": 20}]})
    s = run_days(rule, days, D[1], D[1], config=FREE)["samples"][0]
    assert (s["sell_date"], s["sell_price"], s["sell_time"]) == (D[3], 10.2, 932)


def test_stop_blocked_at_limit_down_all_day_still_defers():
    hold = {"hold_days": [5], "default_hold": 5, "exits": [{"type": "stop_loss", "pct": 5}]}
    days = build(7, {**FILL, A: {1: "zt", 2: (11.0, 11.0, 11.0, 11.0), 3: "ydt", 4: (9.5, 9.6, 9.4, 9.5)}})
    s = run_days(tactic(**hold), days, D[1], D[1], config=FREE)["samples"][0]
    assert s["sell_date"] == D[4] and s["sell_price"] == 9.5 and "顺延 1 日" in s["exit_reason"]


# ── 引擎：同日多条卖出线 ──

TWO_STOPS = {"hold_days": [5], "default_hold": 5,
             "exits": [{"type": "stop_loss", "pct": 10}, {"type": "trailing", "pct": 5}]}


def test_a_line_without_a_minute_stamp_is_not_treated_as_earliest():
    # 买入价 11、峰值 11：移动止损线 10.45，止损线 9.9。日线最低 9.9 碰到了止损线，
    # 但分钟线最低只到 9.95（逐笔少一笔）。价格往下走一定先过 10.45：按移动止损 10.45 卖，不是按 9.9。
    days = build(7, {**FILL, A: {1: "zt", 2: (11.0, 11.0, 11.0, 11.0), 3: (10.9, 10.9, 9.9, 10.0)}})
    days[3]["minute"] = {A: bars([(931, 10.9), (1000, 10.4), (1030, 9.95), (1455, 10.0)])}
    out = run_days(tactic(**TWO_STOPS), days, D[1], D[1], config=FREE)
    s = out["samples"][0]
    assert (s["sell_price"], s["exit_reason"]) == (10.45, "移动止损")
    assert out["audit"]["ambiguous"] == 0


def test_two_downward_lines_on_daily_bars_are_not_a_conflict():
    days = build(7, {**FILL, A: {1: "zt", 2: (11.0, 11.0, 11.0, 11.0), 3: (10.9, 10.9, 9.8, 10.0)}})
    out = run_days(tactic(**TWO_STOPS), days, D[1], D[1], config=FREE)
    assert out["samples"][0]["sell_price"] == 10.45 and out["audit"]["ambiguous"] == 0
    # 一上一下仍然算冲突，按向下的先
    both = tactic(hold_days=[5], default_hold=5, exits=[{"type": "take_profit", "pct": 5}, {"type": "stop_loss", "pct": 5}])
    days = build(7, {**FILL, A: {1: "zt", 2: (11.0, 11.0, 11.0, 11.0), 3: (11.0, 11.6, 10.4, 11.0)}})
    out = run_days(both, days, D[1], D[1], config=FREE)
    assert out["audit"]["ambiguous"] == 1 and out["samples"][0]["sell_price"] == 10.45


def test_exits_at_the_same_moment_and_price_are_labelled_by_fixed_priority():
    stop, trail = {"type": "stop_loss", "pct": 5}, {"type": "trailing", "pct": 5}
    base = {1: "zt", 2: (11.0, 11.0, 11.0, 11.0)}
    # 开盘 10.2 同时跳过两条线；盘中下行时两条线都在 10.45。写止损，和规则里谁写在前无关
    for bar3, price in (((10.2, 10.3, 10.1, 10.2), 10.2), ((10.9, 10.9, 10.1, 10.2), 10.45)):
        days = build(7, {**FILL, A: {**base, 3: bar3}})
        for exits in ([stop, trail], [trail, stop]):
            out = run_days(tactic(hold_days=[5], default_hold=5, exits=exits), days, D[1], D[1], config=FREE)
            s = out["samples"][0]
            assert (s["sell_price"], s["exit_reason"], out["audit"]["ambiguous"]) == (price, "止损", 0)
    # 09:36 开盘 10.4：上一分钟跌破均价的卖单和止损线同一刻、同一价。写止损，先后冲突照旧计数
    days = build(7, {**FILL, A: {**base, 3: (11.0, 11.0, 10.4, 10.4)}})
    days[3]["minute"] = {A: bars([(931, 11.0), (935, 10.9), (936, 10.4), (1455, 10.4)])}
    vwap = {"type": "below_vwap", "pct": 0, "after": 935}
    out = run_days(tactic(hold_days=[5], default_hold=5, exits=[vwap, stop]), days, D[1], D[1], config=FREE)
    s = out["samples"][0]
    assert (s["sell_price"], s["sell_time"], s["exit_reason"], out["audit"]["ambiguous"]) == (10.4, 936, "止损", 1)


# ── 报告：按信号日的对照口径 ──

def _spread(n_days: int, per_day: int, hold: int, win_every: int) -> tuple[list[dict], dict]:
    """每个信号日 per_day 只涨停股；序号能被 win_every 整除的拿满 hold 天、最后一天涨 8%（不到涨停，免得又成信号），其余买入次日就止损。"""
    stocks: dict[str, dict[int, Any]] = dict(FILL)
    k = 0
    for day in range(1, n_days - hold - 3):
        for _ in range(per_day):
            code = f"60{k:04d}"
            k += 1
            path: dict[int, Any] = {day: "zt", day + 1: (11.0, 11.0, 11.0, 11.0)}
            if k % win_every == 0:
                path[day + 1 + hold] = (11.0, 11.9, 11.0, 11.9)
            else:
                path[day + 2] = (11.0, 11.0, 10.0, 10.2)
            stocks[code] = path
    rule = tactic(rank={"by": "amount", "dir": "desc", "top": per_day, "skip_prev_selected": True},
                  hold_days=[hold], default_hold=hold, exits=[{"type": "stop_loss", "pct": 5}])
    return build(n_days, stocks), rule


def test_windows_also_report_by_signal_day():
    days, rule = _spread(60, 4, 8, 4)
    out = run_days(rule, days, D[1], D[42], config=FREE)
    first = out["audit"]["windows"][0]
    # 窗内买卖完的只剩卖得快的止损单；按信号日归窗把拿到期的赚钱单也算回来，均值更高
    assert first["event_n"] > first["n"]
    assert first["event_avg_pct"] > first["avg_pct"]
    assert sum(w["event_n"] for w in out["audit"]["windows"]) == out["audit"]["tail"]["n"]


def test_split_embargo_drops_whole_signal_days_not_slow_exits():
    days, rule = _spread(60, 4, 8, 4)
    out = run_days(rule, days, D[1], D[40], config=FREE, oos_ratio=0.5)
    split = out["split"]
    emb = split["embargo"]
    assert emb["days"] == 8 + 2
    # 原口径的样本内只留下分界前卖完的：分界前那几天的赢家（拿满 8 天）全被去掉，胜率偏低
    assert emb["in_sample"]["win_rate"] == pytest.approx(25.0)
    assert split["in_sample"]["stats"]["win_rate"] < emb["in_sample"]["win_rate"]
    assert emb["out_of_sample"]["n"] > 0


def test_tail_and_liquidity_readings():
    days, rule = _spread(40, 4, 8, 4)
    for day in days:
        for row in day["rows"]:
            row[day["cols"].index("auc")] = 300.0          # 竞价 300 手
    out = run_days(rule, days[:30], D[1], D[25], config=FREE)
    tail = out["audit"]["tail"]
    assert tail["open_days"] > 0 and tail["n"] < out["stats"]["n"]
    liq = out["audit"]["liquidity"]
    assert liq["day_amount_median"] == 10000.0             # 合成面板每只每天成交 1 亿元 = 10000 万元
    assert liq["open_amount_median"] == pytest.approx(300 * 100 * 11.0 / 1e4)
    assert out["samples"][0]["buy_day_amount"] == 1e8
    assert out["stats"]["nav_avg_position_pct"] == out["nav"]["avg_position_pct"]
