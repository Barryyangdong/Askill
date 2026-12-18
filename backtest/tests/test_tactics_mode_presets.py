"""系统示例与个人模式使用同一撮合和账本逻辑。合成行情不访问本地账户。"""
import json

import pytest

from backtest.tactics import mode_probe, panel, portfolio, report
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


def test_system_examples_reconcile_selection_report_and_book():
    presets = definitions()["presets"]
    assert [p["id"] for p in presets] == ["ice_relay", "rotation"]
    days = sample_days()
    for item in presets:
        mode = mode_probe.resolve(item["spec"])
        assert not portfolio.validate_mode(mode)
        expected = ["600005", "600004", "600003"]
        if item["id"] == "rotation":
            expected.extend(["600200", "600201"])  # 第二条战法每天只使用两个候选名额
        plan = portfolio.book_days(mode, days[:2], days[0]["date"])["sim"]["plan"]
        assert [s["code"] for s in plan["candidates"]] == expected
        result = portfolio.run_mode_days(mode, days, days[0]["date"], days[-1]["date"])
        samples = [s for s in result["samples"] if s["buy_date"]]
        assert [s["code"] for s in samples] == expected
        # 买入日虽未涨停，次日收盘才首次检查断板，之后再过一个交易日开盘才卖出。
        for s in samples[:3]:
            assert (s["buy_date"], s["sell_date"]) == (days[2]["date"], days[4]["date"])
        assert result["capital"]["final"] == portfolio.book_days(mode, days, days[0]["date"])["sim"]["equity"]
        assert result["capital"]["pnl_matches"] and result["funnel"]["sum_matches"]
        days[1]["market"]["zt_count"] = 36
        hot = portfolio.book_days(mode, days[:2], days[0]["date"])["sim"]["plan"]
        assert [s["code"] for s in hot["candidates"]] == expected[3:]
        days[1]["market"]["zt_count"] = 6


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
