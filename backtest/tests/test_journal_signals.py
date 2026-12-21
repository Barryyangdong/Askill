"""日志的公开候选索引只用仓库快照和合成日线验证，不依赖本机行情。"""
from __future__ import annotations

import json
import re

import pytest

from backtest.tactics import ast, cli, columnar, report
from backtest.tactics.engine import Engine
from backtest.tests.test_tactics_support import business_days, make_days, tactic
from scripts import build_journal_signals as signals


def test_published_signals_include_only_historical_candidates_for_current_presets():
    data = json.loads(signals.OUT.read_text(encoding="utf-8"))
    history = json.loads(signals.HISTORY.read_text(encoding="utf-8"))
    assert set(data) == {"schema", "start", "end", "snapshot_id", "dates", "presets"}
    assert data["schema"] == 1 and re.fullmatch("[0-9a-f]{64}", data["snapshot_id"])
    for field in ("start", "end", "snapshot_id", "dates"):
        assert data[field] == history[field]
    dates = data["dates"]
    assert dates == sorted(set(dates)) and (dates[0], dates[-1]) == (data["start"], data["end"])
    current = {p["id"]: ast.normalize(p["tactic"]) for p in cli.presets()["presets"]}
    assert data["presets"].keys() == history["presets"].keys() == current.keys()
    for key, row in data["presets"].items():
        assert set(row) == {"rules_hash", "picks"}
        assert row["rules_hash"] == history["presets"][key]["rules_hash"] == report.rules_hash(current[key])
        assert row["picks"].keys() <= set(dates[:-1])
        assert len(row["picks"]) >= history["presets"][key]["signal_days"]
        for codes in row["picks"].values():
            assert 0 < len(codes) == len(set(codes)) <= current[key]["rank"]["top"]
            assert all(re.fullmatch("[0-9]{6}", c) for c in codes)


def prepared() -> report.Prepared:
    dates = business_days(5)
    return report.Prepared(status={"snapshot": "a" * 64}, days=dates, req_start=dates[1], req_end=dates[-1],
                           in_range=dates[1:], first_idx=1, load_from=dates[0], seed_day=dates[0], notes=[], starts={})


def test_selection_keeps_rank_and_unfilled_candidates_without_using_future_prices():
    prep = prepared()
    rule = tactic()
    stocks = {"600001": {0: "zt", 1: "zt"}, "600002": {1: "zt", 2: "yz"}, "600003": {1: "zt", 2: "halt"},
              "000001": {1: "zt"}, "600004": {4: "zt"}}
    amounts = {"600003": 2e8, "000001": 3e8}
    days = make_days(5, stocks, amounts=amounts)
    result = report.run_days(rule, days, prep.start, prep.end)
    assert [s["status"] for s in result["samples"]] == ["counted", "halted", "limit_open", "no_buy_data"]
    expected = [s["code"] for s in result["samples"] if s["event_date"] == prep.start]
    # 600001 在预热日已入选，600004 属于截止日之后才可执行的信号。
    assert expected == ["000001", "600003", "600002"]
    changed = make_days(5, {**stocks, "600002": {1: "zt"}, "600003": {1: "zt", 2: "dt"}}, amounts=amounts)
    # 次日盘中买点不会改变上日排名。即使次日缺分时、停牌或封死，仍保留当时的候选。
    template = next(p["tactic"] for p in cli.presets()["presets"] if p["id"] == "wujiang_breakout")
    minute = tactic(fill=template["fill"], buy_groups=template["buy_groups"])
    for panel in (days, changed):
        engines = {"example": Engine(ast.normalize(rule)), "minute": Engine(ast.normalize(minute))}
        assert engines["minute"].needs_minute
        rows = signals.collect(prep, engines, columnar.as_light(panel[:-1]))
        assert rows["minute"]["picks"] == rows["example"]["picks"] == {prep.start: expected}
    with pytest.raises(ValueError):
        signals.collect(prep, {"example": Engine(ast.normalize(rule))}, columnar.as_light(days))


def test_mismatched_snapshot_missing_sessions_or_stale_rules_stop_generation():
    prep = prepared()
    calendar = dict.fromkeys(prep.in_range, True)
    history = {"snapshot_id": prep.status["snapshot"], "start": prep.start, "end": prep.end, "dates": prep.in_range}
    signals.check_window(prep, history, calendar, prep.end)
    with pytest.raises(ValueError, match="快照"):
        signals.check_window(prep, {**history, "snapshot_id": "b" * 64}, calendar, prep.end)
    with pytest.raises(ValueError, match="日期"):
        signals.check_window(prep, history, {**calendar, prep.start: False}, prep.end)
    with pytest.raises(ValueError, match="日期"):
        signals.check_window(prep, {**history, "dates": prep.in_range[1:]}, calendar, prep.end)
    history = json.loads(signals.HISTORY.read_text(encoding="utf-8"))
    assert signals.engines_for(prep, history).keys() == history["presets"].keys()
    next(iter(history["presets"].values()))["rules_hash"] = "stale"
    with pytest.raises(ValueError, match="规则版本"):
        signals.engines_for(prep, history)
