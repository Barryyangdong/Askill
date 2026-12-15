"""单战法净值路径。只用隔离的合成行情。"""
from __future__ import annotations

import json
import math
from datetime import date

import pytest

from backtest.tactics.engine import Config
from backtest.tactics.limits import fee_rates_on
from backtest.tactics.report import run_backtest, run_days
from backtest.tests.test_tactics_phase3 import D, FILL, bars, build, members
from backtest.tests.test_tactics_support import make_days, tactic
from backtest.tests.test_tactics_today import TODAY, on_disk

A, B, C = "600001", "600002", "600003"


def reconcile(nav):
    """独立由每笔估值还原每天的净值、现金、买卖和回撤。"""
    assert nav["available"] and nav["reason"] is None
    dates = [p["date"] for p in nav["points"]]
    assert dates == sorted(set(dates))
    previous = peak = 1
    for i, point in enumerate(nav["points"]):
        unrealized = realized = invested = 0.0
        held = buys = sells = 0
        for t in nav["trades"]:
            first = dates.index(t["buy_date"])
            last = dates.index(t["sell_date"]) if t["sell_date"] else len(dates) - 1
            assert t["event_date"] < t["buy_date"]
            assert len(t["marks"]) == last - first + 1
            assert t["marks"][-1] == t["return_pct"]
            if i < first:
                continue
            if i == first:
                buys += 1
                assert t["weight_pct"] == pytest.approx(t["allocated"] / previous * 100)
            if t["sell_date"] and last <= i:
                sells += int(last == i)
                realized += t["contribution_pp"]
            else:
                held += 1
                unrealized += t["marks"][i - first] * t["allocated"]
                invested += t["allocated"]
        assert (buys, sells, held) == (point["buys"], point["sells"], point["holdings"])
        assert realized + unrealized == pytest.approx(point["return_pct"], abs=1e-7)
        cash = 1 + realized / 100 - invested
        assert point["cash_pct"] == pytest.approx(cash / point["nav"] * 100, abs=1e-7)
        assert 0 <= point["cash_pct"] <= 100
        assert point["day_pct"] == pytest.approx((point["nav"] / previous - 1) * 100)
        previous = point["nav"]
        peak = max(peak, previous)
        assert point["drawdown_pct"] == pytest.approx((previous / peak - 1) * 100)
    assert nav["max_drawdown_pct"] == -min(p["drawdown_pct"] for p in nav["points"])
    assert nav["return_pct"] == pytest.approx((previous - 1) * 100)
    assert nav["return_pct"] == pytest.approx(math.fsum(t["contribution_pp"] for t in nav["trades"]))


def test_compounding_with_costs_and_no_same_day_reinvestment():
    days = make_days(7, {A: {1: "zt", 2: "zt"}, B: {2: "zt", 3: "zt"}, C: {3: "zt", 4: "zt"}})
    report = run_days(tactic(), days, D[1], D[5])
    nav, stats = report["nav"], report["stats"]
    reconcile(nav)
    assert [t["code"] for t in nav["trades"]] == [A, C]
    assert nav["skipped"] == 1 and stats["n"] == 3 and nav["closed"] == 2
    assert stats["avg_return"] is None
    fees = fee_rates_on(date.fromisoformat(D[2]))
    cost = 11 * 1.001 * (1 + 0.00025 + fees["transfer_fee"] + fees["stamp_tax_buy"])
    proceeds = 12.1 * 0.999 * (1 - 0.00025 - fees["transfer_fee"] - fees["stamp_tax_sell"])
    assert nav["trades"][0]["marks"][0] == pytest.approx((12.1 / cost - 1) * 100)
    assert nav["trades"][1]["allocated"] == pytest.approx(proceeds / cost)
    assert stats["nav_return_pct"] == nav["return_pct"] == pytest.approx(((proceeds / cost)**2 - 1) * 100)
    assert stats["nav_avg_return_pct"] == nav["avg_return_pct"] == pytest.approx((proceeds / cost - 1) * 100)
    assert stats["nav_win_rate"] == nav["win_rate"] == 100
    assert stats["nav_closed"] == stats["nav_trades"] == 2 and stats["nav_day_count"] == 5
    assert stats["nav_drawdown_pct"] == nav["max_drawdown_pct"] > 0
    json.dumps(report, allow_nan=False)


def test_prefill_denominator_keeps_failed_reservation_in_cash_and_includes_retries():
    days = make_days(7, {A: {1: "zt", 2: "zt"}, B: {1: "zt", 2: "yz"}, C: {2: "zt"}})
    rule = tactic(default_hold=2, fill={"at": "open", "skip_limit_open": True, "defer_days": 1})
    nav = run_days(rule, days, D[1], D[5])["nav"]
    reconcile(nav)
    assert [(t["code"], t["event_date"], t["buy_date"]) for t in nav["trades"]] == [
        (A, D[1], D[2]), (B, D[1], D[3]), (C, D[2], D[3])]
    assert [t["weight_pct"] for t in nav["trades"]] == pytest.approx([25, 25, 25])
    assert nav["points"][1]["cash_pct"] * nav["points"][1]["nav"] == pytest.approx(75)
    assert nav["closed"] == 3 and nav["skipped"] == 0
    assert nav["win_rate"] == pytest.approx(100 / 3)


def test_repeated_stock_overlapping_batches_and_negative_marks():
    rule = tactic(default_hold=2, rank={"by": "amount", "dir": "desc", "top": 5, "dedupe": "none"})
    days = make_days(8, {A: {1: "zt", 2: "zt", 3: "dt", 4: "ydt"}})
    nav = run_days(rule, days, D[1], D[6])["nav"]
    reconcile(nav)
    assert [t["code"] for t in nav["trades"]] == [A, A]
    assert [t["allocated"] for t in nav["trades"]] == [0.5, 0.5]
    assert nav["points"][2]["holdings"] == 2
    assert nav["return_pct"] < 0 and nav["win_rate"] == 0
    assert "顺延" in nav["trades"][0]["exit_reason"]


def test_stops_at_requested_end_including_only_the_open_marks_in_range(tmp_path):
    on_disk(tmp_path, 8, {A: {1: "zt", 2: "dt", 3: "zt"}, B: {2: "zt"}})
    req = {"range": {"start": D[1], "end": D[2]}, "tactic": tactic()}
    report = run_backtest(req, root=tmp_path, today=TODAY)
    nav = report["nav"]
    reconcile(nav)
    assert report["stats"]["n"] == 2 and nav["closed"] == 0
    assert nav["avg_return_pct"] is None and nav["win_rate"] is None
    assert [p["date"] for p in nav["points"]] == D[1:3]
    assert nav == run_backtest({**req, "as_of": D[2]}, root=tmp_path, today=TODAY)["nav"]
    trade, = nav["trades"]
    assert trade["sell_date"] is trade["sell_price"] is trade["sell_time"] is trade["exit_reason"] is None
    assert len(trade["marks"]) == 1 and trade["return_pct"] < 0


def test_no_buys_is_unavailable_and_no_future_minute_coverage_leaks():
    days = make_days(6, {A: {1: "zt"}})
    for rule in (tactic(), tactic(buy_groups=[{"items": [{"ind": "rt_pct", "op": ">=", "value": 1}]}])):
        report = run_days(rule, days, D[1], D[1])
        nav = report["nav"]
        assert not nav["available"] and nav["reason"] == report["stats"]["nav_reason"]
        assert nav["return_pct"] is nav["max_drawdown_pct"] is report["stats"]["nav_return_pct"] is None
        assert nav == run_days(rule, days[:2], D[1], D[1])["nav"]
    missing = run_days(rule, days, D[1], D[3])["nav"]
    assert missing["partial"] and "缺失" in missing["reason"]


def test_adjusted_marks_halt_and_unreliable_paths():
    days = make_days(7, {**FILL, A: {1: "zt", 3: (5.5, 5.5, 5.5, 5.5, 5.5), 4: "halt"}})
    rule = tactic(default_hold=2)
    nav = run_days(rule, days, D[1], D[5])["nav"]
    reconcile(nav)
    trade, = nav["trades"]
    assert trade["marks"][:3] == [trade["marks"][0]] * 3
    assert trade["sell_date"] == D[5] and trade["sell_price"] == pytest.approx(5.5 * 0.999)
    dropped = run_days(rule, days, D[1], D[5], config=Config(ex_right="drop"))["nav"]
    assert not dropped["available"] and "除权" in dropped["reason"]
    assert dropped["return_pct"] is None and dropped["trades"] == [] and dropped["points"] == []
    # 盘后包不收停牌的股票：持仓那天整行没有，和「有行、成交量为 0」一样按停牌沿用前值，净值不作废
    days[4]["rows"] = [row for row in days[4]["rows"] if row[0] != A]
    missing = run_days(rule, days, D[1], D[5])["nav"]
    assert missing["available"] and missing["suspended_marks"] == 1
    assert missing["points"] == nav["points"] and missing["trades"] == nav["trades"]
    days[3]["gap_before"] = True
    assert "缺少交易日" in run_days(rule, days, D[1], D[5])["nav"]["reason"]


def test_minute_entry_exit_and_event_theme():
    days = build(6, {**FILL, A: {1: "zt", 2: (11, 11.2, 11, 11.1), 3: (11, 11, 10.4, 10.9)}},
                 member=members(机器人=[A]), minute={
                     2: {A: bars([(931, 11.2), (932, 11.1), (1455, 11.1)])},
                     3: {A: bars([(931, 11), (939, 10.4), (1455, 10.9)])}})
    rule = tactic(buy_groups=[{"items": [{"ind": "rt_pct", "op": ">=", "value": 1}]}],
                  exits=[{"type": "stop_loss", "pct": 5}])
    nav = run_days(rule, days, D[1], D[4])["nav"]
    reconcile(nav)
    trade, = nav["trades"]
    assert (trade["theme"], trade["buy_time"], trade["sell_time"], trade["exit_reason"]) == (
        "机器人", "09:32", "09:39", "止损")


def test_flat_return_is_distinct_from_no_trades(monkeypatch):
    monkeypatch.setattr("backtest.tactics.engine.fee_rates_on",
                        lambda day: {"transfer_fee": 0, "stamp_tax_buy": 0, "stamp_tax_sell": 0})
    days = make_days(6, {A: {1: "zt"}})
    nav = run_days(tactic(), days, D[1], D[5], config=Config(commission=0, slippage=0))["nav"]
    reconcile(nav)
    assert nav["closed"] == 1 and nav["return_pct"] == nav["max_drawdown_pct"] == 0
    assert nav["win_rate"] == nav["avg_return_pct"] == 0

    # 无摩擦平盘，连续投入三次 1/3 后，不能在首批卖出的当天用浮点尾差再买一笔。
    flat = make_days(6, {A: {}})
    rule = tactic(stock={"mode": "all", "items": [{"ind": "zt", "op": "is", "value": False}]},
                  hold_days=[3], default_hold=3, rank={"by": "amount", "dir": "desc", "top": 1, "dedupe": "none"})
    thirds = run_days(rule, flat, D[1], D[5], config=Config(commission=0, slippage=0))["nav"]
    reconcile(thirds)
    assert len(thirds["trades"]) == 3 and thirds["skipped"] == 1 and thirds["points"][-2]["cash_pct"] == 0


def test_path_average_and_win_rate_use_only_positions_closed_by_range_end():
    days = make_days(8, {A: {1: "zt", 2: "zt"}, B: {1: "zt", 2: "dt"}, C: {2: "zt", 3: "zt"}})
    report = run_days(tactic(default_hold=2), days, D[1], D[4])
    nav = report["nav"]
    reconcile(nav)
    assert nav["closed"] == 2 and nav["win_rate"] == 50 and report["stats"]["n"] == 3
    left, right, held = nav["trades"]
    assert held["sell_date"] is None and held["return_pct"] > 0
    assert nav["avg_return_pct"] == pytest.approx((left["return_pct"] + right["return_pct"]) / 2)
    assert nav["avg_return_pct"] < 0 < nav["return_pct"]
