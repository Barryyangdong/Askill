"""时点对照只改变第二个账户，临界排名和持仓约束不产生额外成交。"""
from datetime import date

import pytest

from backtest.tactics.portfolio import run_mode
from backtest.tactics.report import Refused
from backtest.tests.test_tactics_portfolio import D, days_of, hold, install, mode, run


def test_clocks_replay_two_accounts_without_mutating_selection_or_execution(tmp_path, monkeypatch):
    stocks = {"600001": {2: "zt", 3: (11., 11.6, 10.8, 11.5),
                         4: (11.6, 12., 11., 11.8), 5: (11.2, 11.5, 11., 11.2)}}
    days = days_of(12, stocks)
    install(tmp_path, days)
    monkeypatch.setenv("VRA_DATA_ROOT", str(tmp_path))
    rule = hold(4, exits=[{"type": "custom", "when": "observe", "mode": "all",
                           "items": [{"ind": "zt", "op": "is", "value": False}]}])
    m = mode({"tactic": rule, "lot": 5})
    def trial(axis, spec=m):
        return run_mode({"mode": spec, "range": {"start": D[1], "end": D[10]}, "contrast": axis},
                        root=tmp_path, today=date.fromisoformat(D[11]))
    base = trial("none")
    assert base["samples"][0]["sell_date"] == D[5]
    sell, buy = trial("sell_clock"), trial("buy_clock")
    for r in [sell, buy, trial("expiry_clock")]:
        assert r["curve"] == base["curve"] and r["capital"] == base["capital"]
        assert r["contrast"]["base_buys"] == 1
        assert r["contrast"]["path"][-1] == r["contrast"]["final"]
        assert len(r["contrast"]["path"]) == len(r["curve"])
    alt = sell["samples"][0]["alternate"]
    assert alt["sell_date"] == D[4] and alt["buy_date"] == D[3]
    assert sell["contrast"]["first"]["difference_day"] == D[4]
    assert buy["samples"][0]["alternate"]["buy_at"] == "收盘"
    assert buy["samples"][0]["alternate"]["buy_price"] > base["samples"][0]["buy_price"]
    expiry = trial("expiry_clock", mode({"tactic": hold(1), "lot": 5}))
    assert expiry["samples"][0]["alternate"]["sell_at"] == "开盘"
    with pytest.raises(Refused):
        trial("unsafe")
    # 两次独立回放可能跨秒，生成时间不属于撮合结果。
    replay = trial("none")
    for result in (base, replay):
        assert result["header"]["ran_at"]
        del result["header"]["ran_at"]
    assert replay == base


def test_cutoff_rows_stay_outside_funnel_and_blockers_are_from_decision_time():
    stocks = {f"60000{i}": {1: "zt"} for i in range(1, 9)}
    days = days_of(9, stocks, amounts={code: (10-i) * 1e8 for i, code in enumerate(stocks)})
    t = hold()
    t["rank"].update(top=2, limit_tiers=True)
    report = run(days, mode({"tactic": t, "lot": 3}, max_holdings=1))
    assert len(report["samples"]) == 2
    assert report["rank_cut_summary"]["total"] == 6
    assert [r["rank_in_strategy"] for r in report["rank_cut_rows"]] == [3, 4, 5]
    assert report["rank_cut_rows"][0]["rank_tier"] == "10%涨停"
    assert report["rank_cut_rows"][0]["rank_value"] == 8
    row = report["samples"][1]
    assert row["status"] == "crowded" and row["occupied"][0]["code"] == "600001"
    assert row["occupied"][0]["buy_date"] == D[2]
    assert report["attribution"]["closed_wins"] == 0
    tiny = run(days, mode({"tactic": t, "lot": 3}, max_turnover_pct=.00001))["samples"][0]
    assert tiny["constraint"] == "成交额上限" and tiny["available_budget"] < tiny["minimum_cost"]


def test_top_five_are_closed_wins_only():
    stocks = {f"60000{i}": {1: "zt", 3: (11., 12., 11., 11.+i/10)} for i in range(1, 8)}
    t = hold(1)
    t["rank"]["top"] = 7
    report = run(days_of(6, stocks), mode({"tactic": t, "lot": 1}, max_holdings=7))
    wins = [s["pnl"] for s in report["samples"] if s["status"] == "counted" and s["pnl"] > 0]
    a = report["attribution"]
    assert a["closed_wins"] == 7 and a["gross_profit"] == pytest.approx(sum(wins))
    assert [s["pnl"] for s in a["top_wins"]] == sorted(wins, reverse=True)[:5]
