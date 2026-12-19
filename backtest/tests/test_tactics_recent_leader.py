"""近期龙一只使用历史题材表，不以今天的成分或涨停原因倒推。"""
from __future__ import annotations

import pytest

from backtest.tactics import ast, report, today
from backtest.tactics.columnar import as_light
from backtest.tactics.engine import Engine
from backtest.tests.test_tactics_phase3 import (D, FILL, build, cond, engine_on, members, mode, run, theme_days, value_of)
from backtest.tests.test_tactics_support import tactic

IND = "theme_recent_leader"
A, B, C = "600001", "600002", "600003"
HIT = {"theme": "题材甲", "date": D[3], "days_ago": 1, "snapshot": D[0]}


def recent(n: int = 2, target: bool = True) -> dict:
    return tactic(name="近期龙一", scope="theme", theme={"mode": "all", "items": [cond(IND, "is", target, param=n)]},
                  stock={"mode": "all", "items": [cond("zt", "is", False)]})


def test_recent_leader_rule_bounds_and_explanation():
    assert ast.catalog()[IND]["param"]["default"] == 5
    assert not ast.validate(recent(1)) and not ast.validate(recent(20))
    assert ast.validate(recent(0)) and ast.validate(recent(21))
    rule = recent(7)
    assert "近 7 个交易日" in "".join(ast.render_text(rule))
    rule["theme"]["items"][0]["offset"] = -1
    assert ast.validate(rule)


def test_broken_streak_remains_trackable_with_frozen_evidence_in_picks_and_report():
    days = theme_days()
    eng = engine_on(days, recent(), upto=5)
    ctx = eng.recent[-1]
    assert not ctx.rows[A]["zt"] and value_of(eng, "theme_role", A) == "none"
    assert value_of(eng, IND, A, tag="题材甲", param=1) is False
    assert value_of(eng, IND, A, tag="题材甲", param=2) is True
    assert value_of(eng, IND, B, tag="题材甲", param=2) is False
    assert eng.leader_evidence(ctx, A) == HIT and eng.leader_evidence(ctx, B) is None
    basis = today.basis(eng, ctx, A)[0]
    assert basis["ok"] and D[3] in basis["value"] and D[0] in basis["value"] and "1 个交易日" in basis["value"]
    full = engine_on(days, recent())
    assert [(s.event_date, s.code, s.leader_history) for s in full.samples] == [(D[4], A, HIT)]
    assert report.build(full, full.t, 0.0)["samples"][0]["leader_history"] == HIT
    assert full.leader_evidence(full.recent[-1], A) is None


def test_twenty_day_window_includes_today_and_expires_after_n_sessions():
    eng = Engine(ast.normalize(recent(20)))
    for day in as_light(theme_days(24)):
        eng.feed(day, "warm" if day["date"] < D[22] else "select")
        if day["date"] == D[18]:  # 只有 19 个交易日，哪怕已知当过龙一也不提前判定
            assert value_of(eng, IND, A, tag="题材甲", param=20) is None
    assert [(s.code, s.event_date, s.leader_history) for s in eng.samples] == [(A, D[22], {**HIT, "days_ago": 19})]
    assert value_of(eng, IND, A, tag="题材甲", param=20) is False


def test_mode_warms_shared_history_when_only_the_second_strategy_tracks_leaders():
    out = run(theme_days(), mode({"tactic": tactic(), "lot": 2}, {"tactic": recent(), "lot": 2}), start=4)
    assert [(s["strategy"], s["event_date"], s["buy_date"], s["leader_history"]) for s in out["samples"]] == [
        (1, D[4], D[5], HIT)]


def test_only_qualifying_theme_and_its_own_historical_leader_count():
    # 甲是选股日涨停更多的题材。A 昨日在甲排第二，在乙是龙一。
    days = build(4, {**FILL, A: {2: "zt"}, B: {1: "zt", 2: "zt", 3: "zt"}, C: {}},
                 member=members(甲=[A, B], 乙=[A, C]))
    eng = engine_on(days, recent())
    ctx = eng.recent[-1]
    assert eng.primary(ctx, A) == "甲" and eng.signal_theme(ctx, A) == "乙"
    assert eng.leader_evidence(ctx, A) == {**HIT, "theme": "乙", "date": D[2]}
    filtered = recent()
    filtered["theme"]["items"].append(cond("theme_zt_count", ">=", 1))
    other = engine_on(days, filtered)
    assert A not in other.screen(other.recent[-1])[1]


def test_fresh_membership_neither_backfills_history_nor_keeps_removed_leaders():
    stocks = {**FILL, A: {2: "zt"}, B: {2: "zt"}, C: {}}
    old = build(4, stocks, member=members(甲=[A, C]))
    new = build(4, stocks, member={**members(甲=[B, C]), "ref": D[3]})
    eng = engine_on(old[:3] + new[3:], recent())
    ctx = eng.recent[-1]
    assert not eng.themes_of(ctx, A)
    assert value_of(eng, IND, B, tag="甲", param=2) is False
    assert not eng.screen(ctx)[1]


def test_same_seal_time_uses_recorded_turnover_tie_break_without_changing_old_role():
    days = build(4, {**FILL, A: {2: "zt"}, B: {2: "zt"}}, member=members(甲=[A, B]), amounts={B: 2e8})
    eng = engine_on(days, recent(), upto=3)
    assert value_of(eng, "theme_role", A) == "l1"
    assert value_of(eng, IND, A, tag="甲", param=1) is False
    assert value_of(eng, IND, B, tag="甲", param=1) is True
    denied = engine_on(days, recent(target=False))
    assert denied.leader_evidence(denied.recent[-1], B) is None


@pytest.mark.parametrize("problem", ["absent", "approx", "future", "ref_mismatch", "unknown_leader", "non_zt", "gap"])
def test_incomplete_window_never_uses_future_membership_or_treats_missing_as_false(problem):
    days = theme_days()
    old = days[3]
    if problem == "absent":
        del old["membership"]
    elif problem == "approx":
        old["themes"]["approx"] = True
    elif problem == "future":
        old["membership"] = {**old["membership"], "ref": D[4]}
    elif problem == "ref_mismatch":
        old["themes"]["ref"] = D[1]
    elif problem in ("unknown_leader", "non_zt"):
        table = old["themes"]
        row = next(row for row in table["rows"] if row[0] == "题材甲")
        row[table["cols"].index("leader")] = None if problem == "unknown_leader" else B
    else:
        days[4]["gap_before"] = True
    for target in (True, False):
        eng = engine_on(days, recent(2, target), upto=5)
        ctx = eng.recent[-1]
        assert A in eng.screen(ctx)[2]
        assert "记录不全" in today.missing_conditions(eng, ctx, A)[0]["reason"]
        assert value_of(eng, IND, A, tag="题材甲", param=1) is False


def test_no_structured_snapshot_does_not_fall_back_to_limit_up_pool():
    days = theme_days()
    days[4]["pool"] = {"available": True}
    del days[4]["membership"]
    eng = engine_on(days, recent(), upto=5)
    ctx = eng.recent[-1]
    assert A in eng.screen(ctx)[2]
    assert "无法追踪" in today.missing_conditions(eng, ctx, A)[0]["reason"]


def test_history_before_usable_start_is_not_counted_and_today_can_be_leader():
    eng = Engine(ast.normalize(recent()), starts={"theme": D[3]})
    for day in as_light(theme_days()[:4]):
        eng.feed(day, "warm")
    assert value_of(eng, IND, A, tag="题材甲", param=2) is None
    assert value_of(eng, IND, A, tag="题材甲", param=1) is True
