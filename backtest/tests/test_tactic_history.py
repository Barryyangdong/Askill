"""战法库预设曲线可离线校验，不读取本机行情或个人记录。"""
from __future__ import annotations

import json
import math
from datetime import date

import pytest

from backtest.tactics import ast, cli, report
from scripts import build_tactic_history as history


def test_tactic_history_matches_all_current_rules_and_costs():
    data = json.loads(history.OUT.read_text(encoding="utf-8"))
    for key, value in history.SETTINGS.items():
        assert data[key] == value
    expected = {p["id"]: p["tactic"] for p in cli.presets()["presets"]}
    assert data["presets"].keys() == expected.keys()
    for key, row in data["presets"].items():
        tactic = expected[key]
        assert row["tactic"] == tactic
        assert row["name"] == tactic["name"]
        assert row["rules_hash"] == report.rules_hash(ast.normalize(tactic))
        assert row["default_hold"] == ast.normalize(tactic)["default_hold"]
        assert row["closed"] > 0 and 0 <= row["win_rate"] <= 100
        assert 0 <= row["avg_position_pct"] <= 100
        assert row["partial"] or row["missing"] == 0


def test_daily_curves_reconcile_with_return_drawdown_and_both_segments():
    data = json.loads(history.OUT.read_text(encoding="utf-8"))
    dates = data["dates"]
    assert dates == sorted(set(dates))
    assert data["start"] == dates[0] and data["end"] == dates[-1]
    assert 355 <= (date.fromisoformat(dates[-1]) - date.fromisoformat(dates[0])).days <= 366
    cut = dates.index(data["split_date"])
    assert cut == round(len(dates) * (1 - data["oos_ratio"]))
    for row in data["presets"].values():
        curve = row["curve"]
        assert len(curve) == len(dates)
        assert all(math.isfinite(value) and value > -100 for value in curve)
        assert curve[-1] == row["return_pct"]
        assert curve[cut - 1] == row["first_pct"]
        end_pct = ((100 + curve[-1]) / (100 + curve[cut - 1]) - 1) * 100
        assert row["last_pct"] == pytest.approx(end_pct, abs=1e-5)
        peak, drawdown = 100, 0
        for value in curve:
            peak = max(peak, 100 + value)
            drawdown = max(drawdown, (1 - (100 + value) / peak) * 100)
        assert row["max_drawdown_pct"] == pytest.approx(drawdown, abs=1e-5)


def test_generation_rejects_different_snapshots_or_missing_sessions(monkeypatch):
    dates = ["2026-01-05", "2026-01-06"]
    result = {"audit": {"snapshot_id": "a"}, "nav": {"available": True, "points": [{"date": dates[0]}]},
              "header": {"missing_dates": []}, "rejected_conditions": []}
    monkeypatch.setattr(report, "run_backtest", lambda req: result)
    item = cli.presets()["presets"][0]
    with pytest.raises(ValueError, match="快照"):
        history.measure(item, dates, "b")
    with pytest.raises(ValueError, match="日期"):
        history.measure(item, dates, "a")
    result["nav"]["points"] = [{"date": d} for d in dates]
    result["funnel"] = {"items": [{"id": "no_minute", "count": 1}]}
    intraday = next(p for p in cli.presets()["presets"] if p["id"] == "wujiang_breakout")
    with pytest.raises(ValueError, match="分钟行情"):
        history.measure(intraday, dates, "a")


def test_review_uses_independent_windows_and_same_cost_base():
    data = json.loads(history.OUT.read_text(encoding="utf-8"))
    periods = data["periods"]
    assert periods["previous"]["end"] < periods["current"]["start"]
    assert periods["recent"]["start"] > data["start"]
    assert periods["recent"]["end"] == periods["current"]["end"] == periods["stress"]["end"] == data["end"]
    assert periods["stress"]["start"] == data["start"]
    assert periods["stress"]["slippage_pct"] == 2 * data["slippage_pct"]
    for item in cli.presets()["presets"]:
        row = data["presets"][item["id"]]
        assert row["baseline_id"] == item.get("baseline_id")
        if row["baseline_id"]:
            assert row["rules_hash"] != data["presets"][row["baseline_id"]]["rules_hash"]
        assert row["checks"].keys() == periods.keys()
        for test in row["checks"].values():
            assert test["signal_days"] > 0 and math.isfinite(test["return_pct"])
            assert math.isfinite(test["top_trade_pp"]) and isinstance(test["partial"], bool)


def test_review_rejects_mixed_sources_and_rule_versions():
    data = {"snapshot_id": "s", "dates": [1, 2], "presets": {"x": {"rules_hash": "v1"}},
            "start": 1, "end": 2, "slippage_pct": 0.1}
    with pytest.raises(ValueError, match="快照"):
        history.add_check(data, "previous", {**data, "snapshot_id": "other"})
    with pytest.raises(ValueError, match="交易日"):
        history.add_check(data, "stress", {**data, "dates": [1, 3]})
    with pytest.raises(ValueError, match="规则"):
        history.add_check(data, "current", {**data, "presets": {"x": {"rules_hash": "v2"}}})
