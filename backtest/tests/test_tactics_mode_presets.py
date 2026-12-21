"""系统示例与个人模式使用同一撮合和账本逻辑。合成行情不访问本地账户。"""
import json

import pytest

from backtest.tactics import mode_probe, panel, portfolio, report
from backtest.tests.test_tactics_phase3 import bars, build
from backtest.tests.test_tactics_support import make_days


def definitions():
    return json.loads(mode_probe.DEFINITIONS.read_text(encoding="utf-8"))


def sample_days():
    # 6 只涨停股中，成交额最大的一只换手不足 5%。其余股票下跌，全市场上涨占比低于两成。
    stocks = {f"60000{i}": {1: "zt"} for i in range(1, 7)}
    stocks.update({f"6002{i:02d}": {1: (10., 10., 9.9 - i * .01, 9.9)} for i in range(32)})
    days = make_days(14, stocks, amounts={code: i * 1e8 for i, code in enumerate(stocks, 1)},
                     pools={1: {code: {"turnover": 4.99 if code == "600006" else 5} for code in stocks}})
    for day in days:
        for row in day["rows"]:
            row[day["cols"].index("ld")] = 100
    return days


def broad_days():
    """第 1 天普涨（全部上涨），4 只摸到涨停没封住：三只收涨 ≥ 3%，收盘位置依次 90%、80%、50%；一只只涨 2%。
    第 4 天普跌（全部下跌），成交额 ≥ 3 亿的下跌股按振幅从小到大。"""
    stocks: dict = {"600001": {1: (10., 11., 10., 10.9)}, "600002": {1: (10., 11., 10., 10.8)},
                    "600003": {1: (10., 11., 10., 10.5)}, "600004": {1: (10., 11., 10., 10.2)}}
    for i in range(20):
        stocks[f"6003{i:02d}"] = {1: (10., 10.2, 10., 10.1), 4: (10.1, 10.1, 10.0 - i * .01, 10.0)}
    for code in ("600001", "600002", "600003", "600004"):
        stocks[code][4] = (stocks[code][1][3], stocks[code][1][3], stocks[code][1][3] * .9, stocks[code][1][3] * .95)
    days = make_days(12, stocks, amounts={code: 5e8 for code in stocks})
    for day in days:
        for row in day["rows"]:
            row[day["cols"].index("ld")] = 100
    return days


def test_presets_and_retired():
    data = definitions()
    presets = data["presets"]
    assert [p["id"] for p in presets] == ["rotation", "wujiang_halfway"]
    assert {r["id"] for r in data["retired"]}.isdisjoint(p["id"] for p in presets)
    rotation = presets[0]
    assert rotation["version"] == 3 and rotation["disclosure"]
    mode = mode_probe.resolve(rotation["spec"])
    assert not portfolio.validate_mode(mode)
    assert [(s["preset"], s["pick_cap"], s["lot"]) for s in mode["strategies"]] == [
        ("breadth_strong_close_broken", 2, 2), ("split_high_open_broken", 2, 2), ("breadth_decline_narrow", 2, 2)]
    assert (mode["max_holdings"], mode["max_per_stock"], mode["pick_cap"], mode["max_turnover_pct"]) == (5, 2, 5, 2)


def test_rotation_picks_by_market_breadth_and_reconciles():
    mode = mode_probe.resolve(definitions()["presets"][0]["spec"])
    days = broad_days()
    # 普涨日：普涨炸板收强按收盘位置取前 2 只（只涨 2% 的不算）；分歧、普跌两条腿不出手
    plan = portfolio.book_days(mode, days[:2], days[0]["date"])["sim"]["plan"]
    assert [s["code"] for s in plan["candidates"]] == ["600001", "600002"]
    # 普跌日：普跌日小振幅按振幅从小到大取前 2 只
    plan = portfolio.book_days(mode, days[:5], days[0]["date"])["sim"]["plan"]
    assert [s["code"] for s in plan["candidates"]][-2:] == ["600300", "600301"]
    result = portfolio.run_mode_days(mode, days, days[0]["date"], days[-1]["date"])
    bought = [s for s in result["samples"] if s["buy_date"]]
    assert [s["code"] for s in bought][:2] == ["600001", "600002"]
    assert all(s["buy_date"] > s["event_date"] for s in bought)
    assert result["capital"]["final"] == portfolio.book_days(mode, days, days[0]["date"])["sim"]["equity"]
    assert result["capital"]["pnl_matches"] and result["funnel"]["sum_matches"]


def test_wujiang_uses_next_minute_and_exits_only_on_the_following_session():
    # 即使系统示例已升级，旧副本仍按新高半路原始条件撮合。
    mode = {"name": "新高半路 v1", "strategies": [{"preset": "wujiang_breakout", "lot": 4}],
            "max_holdings": 2, "max_per_stock": 4, "default_tier": 8, "pick_cap": 3}
    assert not portfolio.validate_mode(mode)
    # 第 20 日盘中触板后收在日内区间的 80%，按成交额剔除不足 50 亿的两只。
    stocks = {f"60000{i}": {20: (10., 11., 10., 10.8), 21: (10.8, 11.45, 10.8, 11.4),
                            22: (11.4, 11.4, 11., 11.1)} for i in range(1, 6)}
    amounts = {code: i * 2e9 for i, code in enumerate(stocks, 1)}
    # 更大成交额也不能覆盖收盘未达标、未触板或没有收盘新高。
    stocks.update({"600006": {20: "zb"}, "600007": {20: (10., 10.9, 10., 10.8)},
                   "600008": {12: "zt", 13: (11., 11., 10., 10.), 20: (10., 11., 10., 10.8)}})
    amounts.update({c: 15e9 for c in stocks if c not in amounts})
    buy = bars([(930, 10.8), (931, 11.36), (932, 11.38), (933, 11.4)])
    sell = bars([(931, 11.4), (934, 11.35), (935, 11.2), (936, 11.15)])
    days = build(25, stocks, amounts=amounts, minute={21: dict.fromkeys(stocks, buy), 22: dict.fromkeys(stocks, sell)})
    for day in days:
        for row in day["rows"]:
            row[day["cols"].index("ld")] = 100
    start = days[0]["date"]
    plan = portfolio.book_days(mode, days[:21], start)["sim"]["plan"]
    assert [s["code"] for s in plan["candidates"]] == ["600005", "600004", "600003"]
    run = portfolio.run_mode_days(mode, days, start, days[-1]["date"])
    filled = [s for s in run["samples"] if s["buy_date"]]
    assert [s["code"] for s in filled] == ["600005", "600004"]
    for sample in filled:
        assert (sample["buy_date"], sample["buy_time"]) == (days[21]["date"], 932)
        assert sample["buy_price"] == pytest.approx(11.38 * 1.001, abs=.001)
        assert (sample["sell_date"], sample["exit_reason"]) == (days[22]["date"], "跌破分时均价")
        assert sample["sell_price"] == pytest.approx(11.15 * .999, abs=.001)
    assert run["capital"]["final"] == portfolio.book_days(mode, days, start)["sim"]["equity"]
    assert run["capital"]["pnl_matches"] and run["funnel"]["sum_matches"]
    # 10:00 之后才出现的涨幅不能补成早盘成交，没有分钟线时也不能用日线代填。
    days[21]["minute"] = {"600005": bars([(931, 10.8), (1001, 11.36), (1002, 11.38)])}
    no_entry = portfolio.run_mode_days(mode, days, start, days[-1]["date"])
    assert not any(s["buy_date"] for s in no_entry["samples"])
    assert {s["status"] for s in no_entry["samples"]} == {"no_trigger", "no_minute"}


def test_history_is_versioned_aggregate_data_only():
    data = definitions()
    previews = json.loads(mode_probe.HISTORY.read_text(encoding="utf-8"))
    assert set(previews) == {p["id"] for p in data["presets"]}
    for item in data["presets"]:
        snap = previews[item["id"]]
        assert set(snap) == {"version", "start", "end", "initial", "final", "n", "win_rate", "profit_loss_ratio",
                             "total_return_pct", "max_drawdown_pct", "curve", "split", "covered_days"}
        assert 0 < snap["covered_days"] <= snap["n"]
        assert set(snap["split"]) == {"ratio", "split_date", "in_sample", "out_of_sample"}
        first, last = (snap["split"][side]["equity_return_pct"] for side in ("in_sample", "out_of_sample"))
        assert (1 + first / 100) * (1 + last / 100) == pytest.approx(snap["final"] / snap["initial"], abs=.0002)
        assert snap["version"] == item["version"] and snap["initial"] == data["settings"]["capital"]
        assert all(set(row) == {"date", "equity"} for row in snap["curve"])
        assert [snap["curve"][i]["date"] for i in (0, -1)] == [snap["start"], snap["end"]]
        assert snap["curve"][-1]["equity"] == snap["final"]
        assert snap["total_return_pct"] == pytest.approx(100 * (snap["final"] / snap["initial"] - 1), abs=.0051)
    with pytest.raises(report.Refused):
        mode_probe.history({"header": {"trading_days": 60}}, 1)
    with pytest.raises(report.Refused, match="分钟行情"):
        mode_probe.history({"header": {"trading_days": 243, "missing_dates": [],
                                       "panel": {"first": "2025-01-02"}, "range": {"requested_start": "2025-01-03"}},
                            "funnel": {"items": [{"id": "no_minute", "count": 1}]}}, 1)
    with pytest.raises(ValueError):
        mode_probe.resolve({"strategies": [{"ref": {"kind": "tactic", "id": "custom"}}]})


def test_probe_cutoff_and_short_history_preserve_existing_snapshot(tmp_path, monkeypatch):
    monkeypatch.setenv("VRA_DATA_ROOT", str(tmp_path))
    target = tmp_path / "preview.json"
    monkeypatch.setattr(mode_probe, "HISTORY", target)
    target.write_text("{}", encoding="utf-8")
    days = make_days(8, {f"6000{i:02d}": {} for i in range(20)}, first_day="2024-03-04")
    for day in days:
        panel.write_day(day, tmp_path)
    panel.rederive(root=tmp_path)
    cutoff = days[4]["date"]
    rows = mode_probe.probe(cutoff)
    assert {r["period"] for r in rows} == {"default", "3m", "24m", "2024", "fee", "stress"}
    assert all(r["end"] == cutoff and r["trading_days"] == 5 for r in rows)
    with pytest.raises(report.Refused):
        mode_probe.probe(cutoff, write_history=True)
    assert target.read_text(encoding="utf-8") == "{}"


@pytest.mark.parametrize("breadth,cap,active", [
    (34.99, 4.5, [2, 3]), (35, 7, [0, 1, 2, 5]), (59.99, 7, [0, 1, 2, 5]), (60, 9, [0, 1, 4, 5])
])
def test_wujiang_breadth_allocates_from_previous_close(breadth, cap, active):
    item = next(p for p in definitions()["presets"] if p["id"] == "wujiang_halfway")
    assert item["id"] == "wujiang_halfway" and item["version"] == 3
    mode = mode_probe.resolve(item["spec"])
    assert not portfolio.validate_mode(mode)
    assert [r["lot"] for r in mode["strategies"]] == [1.5, 2.5, 1.5, 2, 2, 1.5]
    assert (mode["max_per_stock"], mode["max_holdings"]) == (2.5, 4)
    days = sample_days()
    days[-2]["market"]["up_ratio"] = breadth
    days[-1]["market"]["up_ratio"] = 0 if breadth >= 35 else 100
    start = days[0]["date"]
    # 隔离战法自身的择时条件，检验模式层准入及仓位按昨天收盘切换。
    for row in mode["strategies"]:
        row.pop("preset")
        row["tactic"] = {"name": "测试", "stock": {"mode": "all", "items": [
            {"ind": "amount", "op": ">", "value": 0}]}}
    plan = portfolio.book_days(mode, days[:-1], start)["sim"]["plan"]
    assert plan["cap_tenths"] == cap
    assert [r["index"] for r in plan["screening"] if "未满足模式" not in (r["reason"] or "")] == active
    result = portfolio.run_mode_days(mode, days, start, days[-1]["date"])
    assert result["curve"][-1]["cap"] == cap
    assert result["capital"]["pnl_matches"] and result["funnel"]["sum_matches"]


def test_wujiang_ipo_requires_a_prior_close_and_never_simulates_allocation():
    mode = mode_probe.resolve(next(p for p in definitions()["presets"] if p["id"] == "wujiang_halfway")["spec"])
    days = build(6, {"600001": {1: (10., 11., 10., 10.8)}}, amounts={"600001": 3e9})
    for i, day in enumerate(days):
        day["market"]["up_ratio"] = 60
        for row in day["rows"]:
            row[day["cols"].index("ld")] = 1 if i == 1 else 100
    result = portfolio.run_mode_days(mode, days, days[0]["date"], days[-1]["date"])
    bought = [s for s in result["samples"] if s["buy_date"]]
    assert [(s["strategy_name"], s["event_date"], s["buy_date"]) for s in bought] == [
        ("次新主升", days[1]["date"], days[2]["date"])]
    assert bought[0]["position_pct"] <= 15
    assert portfolio.book_days(mode, days, days[0]["date"])["sim"]["equity"] == result["capital"]["final"]
