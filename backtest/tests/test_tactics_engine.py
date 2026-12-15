"""战法引擎与报告：无前视、买不进、跌停顺延、多档持有、样本内外、漏斗、缺数据、data_start、除权、样本不足。不联网。"""
from __future__ import annotations

import copy
from datetime import date
from typing import Any

import pytest

from backtest.tests.test_tactics_support import business_days, make_days, tactic
from backtest.tactics import panel
from backtest.tactics.engine import Config, combine, compare
from backtest.tactics.report import MIN_SAMPLES, Refused, run_backtest, run_days

D = business_days(30)
FREE = Config(commission=0.0, slippage=0.0)
FILLERS: dict[str, dict] = {f"6009{i:02d}": {} for i in range(12)}     # 平盘的陪跑股票：免得单只股票的除权被判成面板缺口


def days_of(n: int, stocks: dict[str, dict[int, Any]], **kw: Any) -> list[dict]:
    return make_days(n, {**FILLERS, **stocks}, **kw)


def run(days: list[dict], t: dict, start: int = 0, end: int = 1, **kw: Any) -> dict:
    kw.setdefault("config", FREE)
    return run_days(t, days, D[start], D[end], **kw)


def funnel(report: dict) -> dict[str, int]:
    return {item["id"]: item["count"] for item in report["funnel"]["items"]}


def sample(report: dict, code: str) -> dict:
    return next(s for s in report["samples"] if s["code"] == code)


def test_three_valued_logic():
    assert combine([True, None], "all") is None and combine([False, None], "all") is False
    assert combine([True, None], "any") is True and combine([False, None], "any") is None
    assert combine([], "all") is True and combine([], "any") is True
    assert compare(None, ">=", 1) is None and compare(3, "between", [1, 3]) is True
    assert compare(["机器人", "液冷"], "in", ["液冷"]) is True and compare(["机器人"], "not_in", ["液冷"]) is True


def test_t_day_selection_t_plus_one_fill_and_hold_tiers():
    days = days_of(6, {"600001": {1: "zt", 2: (11.2, 11.5, 11.0, 11.3), 3: (11.3, 11.6, 11.2, 11.5),
                                  4: (11.5, 12.0, 11.5, 11.9)}})
    report = run(days, tactic())
    s = sample(report, "600001")
    assert (s["event_date"], s["buy_date"], s["buy_price"]) == (D[1], D[2], 11.2)
    assert s["tiers"]["1"]["sell_date"] == D[3] and s["tiers"]["1"]["sell_price"] == 11.5
    assert s["tiers"]["2"]["sell_date"] == D[4] and s["tiers"]["2"]["sell_price"] == 11.9
    assert s["exit_reason"] == "到期卖出" and s["status"] == "counted"
    # 净收益 = 毛收益扣印花税与过户费（佣金、滑点这里设成 0）
    assert s["return_pct"] == pytest.approx((11.5 / 11.2 - 1) * 100 - 0.06, abs=0.02)
    assert [t["hold_days"] for t in report["tiers"]] == [1, 2]
    assert [t["stats"]["n"] for t in report["tiers"]] == [1, 1]
    assert report["tiers"][1]["stats"]["max_gain"] > report["tiers"][0]["stats"]["max_gain"]


def test_no_lookahead_later_data_does_not_change_selection():
    stocks = {"600001": {1: "zt"}, "600002": {1: "zt"}, "600003": {1: "zb"}, "600004": {}}
    t = tactic(stock={"mode": "all", "items": [{"ind": "zt", "op": "is", "value": True},
                                               {"ind": "zt_count_n", "op": ">=", "value": 1, "param": 2, "offset": 0}]},
               rank={"by": "pct", "dir": "desc", "top": 5, "skip_prev_selected": True})
    base = days_of(8, stocks)
    wild = copy.deepcopy(stocks)
    for code in wild:
        wild[code].update({2: "zt", 3: "zt", 4: "dt", 5: "zt"})       # T+1 及之后全部改掉
    changed = days_of(8, wild)
    assert base[1] == changed[1] and base[2] != changed[2]
    a, b = run(base, t, 0, 2), run(changed, t, 0, 2)
    picked = lambda r: sorted((s["event_date"], s["code"]) for s in r["samples"] if s["event_date"] <= D[1])  # noqa: E731
    assert picked(a) == picked(b) == [(D[1], "600001"), (D[1], "600002")]
    # 只喂到 T 日也是同一批（引擎选股那一刻手里没有更晚的面板）
    c = run(base[:2], t, 0, 1)
    assert sorted((s["event_date"], s["code"]) for s in c["samples"]) == picked(a)
    assert funnel(c)["no_buy_data"] == 2


def test_limit_up_open_cannot_buy_goes_to_funnel_and_defer():
    days = days_of(6, {"600001": {1: "zt", 2: "yz", 3: (12.3, 12.5, 12.2, 12.4)}})
    report = run(days, tactic())
    assert funnel(report)["limit_open"] == 1 and funnel(report)["counted"] == 0
    assert sample(report, "600001")["status"] == "limit_open" and sample(report, "600001")["buy_date"] is None
    deferred = run(days, tactic(fill={"at": "open", "skip_limit_open": True, "defer_days": 1}))
    assert sample(deferred, "600001")["buy_date"] == D[3] and funnel(deferred)["counted"] == 1
    ideal = tactic(fill={"at": "open", "skip_limit_open": False, "defer_days": 0})
    assert funnel(run(days, ideal))["limit_open"] == 1
    allowed = run(days, ideal, config=Config(commission=0, slippage=0, strict=False))
    assert sample(allowed, "600001")["buy_date"] == D[2] and sample(allowed, "600001")["buy_price"] == 12.1


def test_halted_on_buy_day_goes_to_funnel():
    days = days_of(5, {"600001": {1: "zt", 2: "halt"}})
    report = run(days, tactic())
    assert funnel(report)["halted"] == 1 and sample(report, "600001")["status"] == "halted"


def test_limit_down_defers_the_sale():
    stocks = {"600001": {1: "zt", 2: (11.0, 11.0, 11.0, 11.0), 3: "ydt", 4: (9.5, 9.8, 9.4, 9.6)}}
    days = days_of(6, stocks)
    report = run(days, tactic())
    leg = sample(report, "600001")["tiers"]["1"]
    assert leg["sell_date"] == D[4] and leg["sell_price"] == 9.5
    assert "到期卖出" in leg["exit_reason"] and "顺延 1 日" in leg["exit_reason"]
    assert sample(run(days, tactic(defer_on_limit_down=False)), "600001")["sell_date"] == D[4]
    forced = run(days, tactic(defer_on_limit_down=False), config=Config(commission=0, slippage=0, strict=False))
    assert sample(forced, "600001")["tiers"]["1"]["sell_date"] == D[3]
    assert sample(forced, "600001")["tiers"]["1"]["sell_price"] == 9.9


def test_cannot_sell_on_buy_day_even_if_board_breaks():
    # 买入当天收盘没涨停（断板）：T+1 当天不能卖，最早次日开盘卖
    stocks = {"600001": {1: "zt", 2: (11.0, 11.2, 10.8, 10.9), 3: (10.7, 10.9, 10.6, 10.8)}}
    report = run(days_of(6, stocks), tactic(exits=[{"type": "board_break", "when": "same_day"}], hold_days=[5],
                                           default_hold=5))
    s = sample(report, "600001")
    assert (s["buy_date"], s["sell_date"], s["sell_price"], s["exit_reason"]) == (D[2], D[3], 10.7, "断板卖出")


def test_exits_stop_loss_take_profit_trailing_and_board_break():
    hold = {"hold_days": [5], "default_hold": 5}
    base = {1: "zt", 2: (11.0, 11.0, 11.0, 11.0)}
    stop = run(days_of(7, {"600001": {**base, 3: (11.0, 11.0, 10.0, 10.5)}}),
               tactic(exits=[{"type": "stop_loss", "pct": 5}], **hold))
    s = sample(stop, "600001")
    assert (s["sell_date"], s["sell_price"], s["exit_reason"]) == (D[3], 10.45, "止损")
    gap = run(days_of(7, {"600001": {**base, 3: (10.2, 10.3, 10.0, 10.1)}}),
              tactic(exits=[{"type": "stop_loss", "pct": 5}], **hold))
    assert sample(gap, "600001")["sell_price"] == 10.2                    # 跳空低开：按开盘价，不是按止损价
    take = run(days_of(7, {"600001": {**base, 3: (11.0, 12.0, 11.0, 11.5)}}),
               tactic(exits=[{"type": "take_profit", "pct": 5}, {"type": "stop_loss", "pct": 5}], **hold))
    s = sample(take, "600001")
    assert (s["sell_price"], s["exit_reason"]) == (11.55, "止盈")
    both = run(days_of(7, {"600001": {**base, 3: (11.0, 12.0, 10.0, 11.5)}}),
               tactic(exits=[{"type": "take_profit", "pct": 5}, {"type": "stop_loss", "pct": 5}], **hold))
    assert sample(both, "600001")["exit_reason"] == "止损"                # 同一天都触及：按下跌的先成交
    trail = run(days_of(8, {"600001": {**base, 3: (11.0, 12.0, 11.0, 11.9), 4: (11.9, 11.9, 11.0, 11.2)}}),
                tactic(exits=[{"type": "trailing", "pct": 5}], **hold))
    s = sample(trail, "600001")
    assert (s["sell_date"], s["sell_price"], s["exit_reason"]) == (D[4], 11.4, "移动止损")
    board = {1: "zt", 2: (11.0, 12.1, 11.0, 12.1), 3: (12.1, 12.5, 12.0, 12.3)}
    same = run(days_of(7, {"600001": board}), tactic(exits=[{"type": "board_break", "when": "same_day"}], **hold))
    s = sample(same, "600001")
    assert (s["sell_date"], s["sell_price"], s["exit_reason"]) == (D[4], 12.3, "断板卖出")
    assert s["sell_at"] == "open"
    observe = run(days_of(7, {"600001": {**board, 4: (12.0, 12.2, 11.9, 12.1)}}),
                  tactic(exits=[{"type": "board_break", "when": "observe"}], **hold))
    s = sample(observe, "600001")
    assert (s["sell_date"], s["sell_price"]) == (D[4], 12.0)
    broken = run(days_of(7, {"600001": {**board, 3: (12.1, 13.31, 12.1, 12.6)}}),
                 tactic(exits=[{"type": "limit_broken"}], **hold))
    s = sample(broken, "600001")
    assert (s["sell_date"], s["sell_price"], s["exit_reason"]) == (D[4], 12.6, "炸板卖出")
    assert s["sell_at"] == "open"


def test_funnel_items_sum_to_selected():
    stocks = {
        "600001": {1: "zt"},                       # 正常计入
        "600002": {1: "zt", 2: "zt"},              # 第二天连续入选（600004 第二天一字涨停，同样算连续入选）
        "600003": {1: "zt", 2: "halt"},            # 买入日停牌
        "600004": {1: "zt", 2: "yz"},              # 开盘涨停买不进
        "600005": {1: "zt"}, "600006": {1: "zt"},  # 排序被挤掉
        "600007": {5: "zt"},                       # 最后一天选中：买入日还没有行情
        "600008": {4: "zt"},                       # 买了，还没到期
    }
    amounts = {"600001": 9e8, "600002": 8e8, "600003": 7e8, "600004": 6e8, "600005": 2e8, "600006": 1e8}
    pool = {"600001": panel.pool_fields({"first_seal": "093000"})}
    t = tactic(rank={"by": "amount", "dir": "desc", "top": 4, "skip_prev_selected": True}, hold_days=[1, 3], default_hold=3,
               stock={"mode": "all", "items": [{"ind": "zt", "op": "is", "value": True}]})
    report = run(days_of(6, stocks, amounts=amounts, pools={1: pool}), t, 0, 5)
    f = funnel(report)
    assert report["funnel"]["sum_matches"] and sum(f.values()) == report["funnel"]["selected"]
    assert f == {"missing": 0, "consecutive": 2, "rank_cut": 2, "no_buy_data": 1, "halted": 1, "limit_open": 1,
                 "no_minute": 0, "no_trigger": 0, "ex_right": 0, "holding": 1, "counted": 2}
    assert sample(report, "600008")["holding"] and sample(report, "600008")["float_return_pct"] is not None
    assert report["stats"]["n"] == 2 and report["tiers"][0]["holding"] == 1 and report["tiers"][1]["holding"] == 1
    statuses = {s["code"]: s["status"] for s in report["samples"]}
    assert statuses == {"600001": "counted", "600002": "counted", "600003": "halted", "600004": "limit_open",
                        "600008": "holding", "600007": "no_buy_data"}


def test_missing_data_is_neither_pass_nor_fail():
    t = tactic(stock={"mode": "all", "items": [{"ind": "zt", "op": "is", "value": True},
                                               {"ind": "first_seal", "op": "<=", "value": 1000}]})
    days = days_of(5, {"600001": {1: "zt"}, "600002": {1: "zb"}})         # 没有任何一天有涨停池快照
    report = run(days, t)
    f = funnel(report)
    assert (report["funnel"]["selected"], f["missing"], f["counted"]) == (1, 1, 0)
    assert report["funnel"]["missing_by_condition"] == [{"condition": "首封时间 ≤ 10:00", "count": 1}]
    assert report["funnel"]["missing_examples"][0]["code"] == "600001"
    assert report["samples"] == []
    # 同一条规则，有快照的日子就能判
    pool = {"600001": panel.pool_fields({"first_seal": "093500"}), "600003": panel.pool_fields({"first_seal": "140000"})}
    with_pool = run(days_of(5, {"600001": {1: "zt"}, "600003": {1: "zt"}}, pools={1: pool}), t)
    assert funnel(with_pool)["missing"] == 0 and [s["code"] for s in with_pool["samples"]] == ["600001"]


def test_condition_before_data_start_is_rejected_with_reason():
    stocks = {"600001": {1: "zt"}, "600002": {3: "zt"}}
    t = tactic(stock={"mode": "all", "items": [{"ind": "lb", "op": ">=", "value": 1}]})
    days = days_of(7, stocks)
    starts = {"daily": D[0], "prev": D[1], "lb": D[3], "pool": None}
    report = run(days, t, 0, 4, starts=starts)
    rejected = report["rejected_conditions"]
    assert len(rejected) == 1
    assert (rejected[0]["indicator"], rejected[0]["data_start"], rejected[0]["affected_days"]) == ("lb", D[3], 3)
    assert D[3] in rejected[0]["reason"] and "缺数据" in rejected[0]["handling"]
    # D[1] 的涨停在 data_start 之前：不当满足也不当不满足；D[3] 的正常入选
    assert [s["code"] for s in report["samples"]] == ["600002"]
    assert funnel(report)["missing"] > 0 and report["funnel"]["sum_matches"]
    # 完全没有的指标（没有任何涨停池快照）：整段都拒绝
    pool_t = tactic(stock={"mode": "all", "items": [{"ind": "zt", "op": "is", "value": True},
                                                    {"ind": "seal_fund", "op": ">=", "value": 1}]})
    none = run(days, pool_t, 0, 4, starts=starts)
    assert none["rejected_conditions"][0]["data_start"] is None and "完全没有" in none["rejected_conditions"][0]["reason"]
    assert none["rejected_conditions"][0]["affected_days"] == 5 and none["stats"]["n"] == 0
    # 区间不早于 data_start：不拒绝
    assert run(days, t, 3, 4, starts=starts)["rejected_conditions"] == []


def test_ex_right_adjusted_or_dropped():
    stocks = {"600001": {1: "zt", 2: (11.0, 11.0, 11.0, 11.0), 3: (5.5, 5.5, 5.5, 5.5, 5.5)}}      # 第 3 天 10 送 10
    days = days_of(6, stocks)
    adjusted = run(days, tactic())
    s = sample(adjusted, "600001")
    assert s["status"] == "counted" and s["sell_price"] == 5.5
    assert s["return_pct"] == pytest.approx(0.0, abs=0.1)                # 复权后是平的，不是 −50%
    dropped = run(days, tactic(), config=Config(commission=0.0, slippage=0.0, ex_right="drop"))
    assert funnel(dropped)["ex_right"] == 1 and funnel(dropped)["counted"] == 0
    assert dropped["funnel"]["sum_matches"] and dropped["stats"]["n"] == 0
    assert sample(dropped, "600001")["exit_reason"] == "持有期跨除权日"


def test_history_indicators_use_adjusted_prices():
    stocks = {"600001": {2: (5.0, 5.0, 5.0, 5.0, 5.0), 3: (5.0, 5.5, 5.0, 5.5)}}                    # 第 2 天除权，第 3 天涨停
    t = tactic(stock={"mode": "all", "items": [{"ind": "zt", "op": "is", "value": True},
                                               {"ind": "ret_n", "op": "between", "value": [9, 11], "param": 2}]})
    report = run(days_of(6, stocks), t, 0, 3)
    assert [s["code"] for s in report["samples"]] == ["600001"]          # 不复权的话近 2 日是 −45%


def test_fewer_than_twenty_samples_gives_no_means():
    few = run(days_of(5, {"600001": {1: "zt"}}), tactic())
    st = few["stats"]
    assert st["n"] == 1 and st["low_sample"] and str(MIN_SAMPLES) in st["low_sample_reason"]
    assert st["avg_return"] is None and st["avg_return_ci90"] is None and st["avg_excess"] is None
    assert st["profit_loss_ratio"] is None
    assert st["median_return"] is not None and st["win_rate"] is not None

    stocks: dict[str, dict] = {}
    for i in range(24):
        up = i % 3 != 0
        stocks[f"6001{i:02d}"] = {1: "zt", 2: (11.0, 11.0, 11.0, 11.0), 3: (11.0, 11.6, 10.4, 11.5 if up else 10.5)}
    many = run(days_of(6, stocks), tactic(rank={"by": "amount", "dir": "desc", "top": 50, "skip_prev_selected": True}))
    st = many["stats"]
    assert st["n"] == 24 and st["low_sample"] and "信号日期" in st["low_sample_reason"]
    assert st["win_rate"] == pytest.approx(66.67) and st["avg_return"] is not None
    assert st["avg_return_ci90"] is None
    assert st["profit_loss_ratio"] == pytest.approx(1.0, abs=0.05) and st["avg_excess"] is not None
    assert st["profit_loss_ratio_reason"] is None and "少于" in few["stats"]["profit_loss_ratio_reason"]
    # 样本够 20 笔、但没有一笔亏损（或没有一笔盈利）：盈亏比是 null，原因写在 profit_loss_ratio_reason
    from backtest.tactics.report import stats
    wins = stats([{"ret": 1.0 + i / 10, "excess": 0.5, "event_date": D[i], "order": i} for i in range(20)], 20)
    assert wins["avg_return_ci90"][0] < wins["avg_return"] < wins["avg_return_ci90"][1]
    assert wins["profit_loss_ratio"] is None and wins["profit_loss_ratio_reason"] == "没有亏损的样本，盈亏比没有分母"
    assert wins["avg_return"] is not None and not wins["low_sample"]
    losses = stats([{"ret": -1.0, "excess": None, "event_date": D[1], "order": i} for i in range(20)], 5)
    assert losses["profit_loss_ratio"] is None and "没有盈利的样本" in losses["profit_loss_ratio_reason"]
    assert stats([], 5)["profit_loss_ratio_reason"] == "没有计入统计的样本"
    assert st["max_consecutive_losses"] == 1 and st["covered_days"] == 1
    assert sum(b["count"] for b in many["distribution"]) == 24
    assert many["monthly"] == [{"month": D[1][:7], "n": 24, "avg_return": st["avg_return"], "win_rate": st["win_rate"],
                                "low_sample": False}]


def test_in_sample_out_of_sample_split():
    stocks = {f"6002{i:02d}": {i + 1: "zt"} for i in range(8)}            # 每天一只
    report = run(days_of(12, stocks), tactic(), 0, 9, oos_ratio=0.3)
    split = report["split"]
    assert split["split_date"] == D[7] and split["ratio"] == 0.3
    assert (split["in_sample"]["trading_days"], split["out_of_sample"]["trading_days"]) == (7, 3)
    assert split["in_sample"]["stats"]["n"] == 4 and split["out_of_sample"]["stats"]["n"] == 1
    assert report["audit"]["cross_boundary"] == 3
    assert split["in_sample"]["stats"]["n"] + split["out_of_sample"]["stats"]["n"] + 3 == report["stats"]["n"]
    assert run(days_of(12, stocks), tactic(), 0, 9)["split"] is None


def test_excess_is_relative_to_index_at_same_timing():
    stocks = {"600001": {1: "zt", 2: (11.0, 11.0, 11.0, 11.0), 3: (11.0, 11.0, 11.0, 11.0)}}
    days = days_of(5, stocks, index={2: (3000.0, 3000.0), 3: (3000.0, 3030.0)})
    s = sample(run(days, tactic()), "600001")
    assert s["excess_pct"] == pytest.approx(s["return_pct"] - 1.0, abs=0.01)


def test_timing_theme_rank_and_pool_exclude():
    pool1 = {"600001": panel.pool_fields({"first_seal": "093000", "tags": ["机器人"]}),
             "600002": panel.pool_fields({"first_seal": "100000", "tags": ["机器人", "液冷"]}),
             "600003": panel.pool_fields({"first_seal": "110000", "tags": ["液冷"]})}
    stocks = {"600001": {1: "zt"}, "600002": {1: "zt"}, "600003": {1: "zt"}, "600004": {1: "zb"}}
    days = days_of(5, stocks, pools={1: pool1}, names={"600003": "ST丙"})
    theme = tactic(scope="theme", theme={"mode": "all", "items": [{"ind": "theme_zt_count", "op": ">=", "value": 2},
                                                                  {"ind": "theme_rank", "op": "<=", "value": 1}]})
    assert [s["code"] for s in run(days, theme)["samples"]] == ["600001", "600002"]     # 机器人龙一、液冷龙一
    excl = tactic(scope="theme", theme={"mode": "all", "items": [{"ind": "theme_zt_count", "op": ">=", "value": 2}]},
                  pool_exclude=[{"ind": "st", "op": "is", "value": True}])
    assert [s["code"] for s in run(days, excl)["samples"]] == ["600001", "600002"]
    blocked = run(days, tactic(timing={"mode": "all", "items": [{"ind": "zt_count", "op": ">=", "value": 10}]}))
    assert blocked["samples"] == [] and blocked["funnel"]["timing_blocked_days"] == 2
    asc = tactic(rank={"by": "first_seal", "dir": "asc", "top": 1, "skip_prev_selected": True})
    assert [s["code"] for s in run(days, asc)["samples"]] == ["600001"]
    tags = tactic(stock={"mode": "all", "items": [{"ind": "reason_tag", "op": "in", "value": ["液冷"]}]})
    assert [s["code"] for s in run(days, tags)["samples"]] == ["600002", "600003"]


def test_rank_ties_break_by_code_and_offsets():
    stocks = {"600003": {1: "zt"}, "600001": {1: "zt"}, "600002": {1: "zt"}}
    report = run(days_of(5, stocks), tactic(rank={"by": "amount", "dir": "desc", "top": 2, "skip_prev_selected": True}))
    assert [s["code"] for s in report["samples"]] == ["600001", "600002"]
    # 日偏移：T−1 涨停、T 日没涨停
    offset = tactic(stock={"mode": "all", "items": [{"ind": "zt", "op": "is", "value": True, "offset": -1},
                                                    {"ind": "zt", "op": "is", "value": False}]})
    picked = run(days_of(5, stocks), offset, 0, 2)["samples"]
    assert sorted((s["event_date"], s["code"]) for s in picked) == [(D[2], c) for c in ("600001", "600002", "600003")]


def test_run_backtest_on_disk_panel(tmp_path):
    days = days_of(8, {"600001": {1: "zt", 2: (11.2, 11.5, 11.0, 11.3)}})
    for day in days:
        panel.write_day(day, tmp_path)
    panel.rederive(root=tmp_path)
    today = date.fromisoformat(D[10])
    req = {"action": "run", "tactic": tactic(), "range": {"start": "2026-01-01", "end": D[5]}, "commission_bps": 2.5,
           "slippage_pct": 0.1, "oos_ratio": 0}
    report = run_backtest(req, root=tmp_path, today=today)
    header = report["header"]
    assert header["data_as_of"] == D[7] and header["trading_days"] == 6
    assert header["range"] == {"requested_start": "2026-01-01", "requested_end": D[5], "start": D[0], "end": D[5]}
    assert any("本机面板从" in n for n in header["notes"])
    assert header["pool_snapshot_days"]["count"] == 0
    assert report["rules_text"][0].startswith("【选股范围】") and report["disclosures"]
    s = sample(report, "600001")
    assert s["buy_price"] == pytest.approx(11.211, abs=0.001)             # 开盘价加 0.1% 滑点
    assert report["funnel"]["sum_matches"]

    with pytest.raises(Refused, match="未来日期"):
        run_backtest({**req, "range": {"start": D[0], "end": "2027-01-01"}}, root=tmp_path, today=today)
    with pytest.raises(Refused, match="没有交集"):
        run_backtest({**req, "range": {"start": "2025-01-01", "end": "2025-06-01"}}, root=tmp_path, today=today)
    with pytest.raises(Refused, match="3、6、12、24"):
        run_backtest({**req, "range": {"months": 5}}, root=tmp_path, today=today)
    with pytest.raises(Refused, match="校验"):
        run_backtest({**req, "tactic": {"name": ""}}, root=tmp_path, today=today)
    with pytest.raises(Refused, match="佣金"):
        run_backtest({**req, "commission_bps": 99}, root=tmp_path, today=today)
    with pytest.raises(Refused, match="还没有战法面板"):
        run_backtest(req, root=tmp_path / "empty", today=today)
    months = run_backtest({**req, "range": {"months": 3}}, root=tmp_path, today=today)
    assert months["header"]["range"]["end"] == D[7]
