"""开仓管理读数：回测这边（backtest/tactics/gate.py）和盯盘那边（orchestrator/src/finance/shortline/open_gate.ts）是同一套口径。

两边各读同一份夹具 fixtures/open_gate_parity.json：同一组读数必须算出同样的情绪指数、五档、多空日、开仓打分、风险档和每条绝对规则命没命中。
盯盘那边的对应测试是 orchestrator/test/shortline_open_gate_parity.test.ts。改公式或默认值要两边一起改。
"""
from __future__ import annotations

import json
import os

import pytest

from backtest.tactics import gate

FIXTURE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "open_gate_parity.json")
with open(FIXTURE, encoding="utf-8") as fh:
    DOC = json.load(fh)


def test_fixture_carries_the_default_formula():
    """夹具里抄的默认配置就是代码里的：改了默认值而没更新夹具（也就没通知盯盘那边）会在这里红。"""
    assert DOC["default"] == gate.DEFAULT
    assert DOC["tiers"] == [mood for mood, _label in gate.MOODS]
    assert DOC["statement"] == gate.STATEMENT
    names = [c["name"] for c in DOC["cases"]]
    assert len(names) == len(set(names)) >= 12


@pytest.mark.parametrize("case", DOC["cases"], ids=[c["name"] for c in DOC["cases"]])
def test_evaluate_matches_shared_fixture(case: dict):
    out = gate.evaluate(case["readings"])
    want = case["expect"]
    assert out["emotion"]["index"] == want["emotion_index"]
    assert (out["emotion"]["tier"], out["emotion"]["tier_label"]) == (want["tier"], want["tier_label"])
    assert [[i["ind"], i["score"]] for i in out["emotion"]["items"]] == want["emotion_items"]
    assert (out["long_short"]["verdict"], out["long_short"]["label"]) == (want["day"], want["day_label"])
    assert (out["long_short"]["met"], out["long_short"]["unknown"]) == (want["met"], want["unknown"])
    assert [[c["ind"], c["met"]] for c in out["long_short"]["criteria"]] == want["criteria"]
    assert out["score"]["value"] == want["open_score"]
    assert [[i["ind"], i["score"]] for i in out["score"]["items"]] == want["score_items"]
    assert [[r["ind"], r["hit"]] for r in out["rules"]] == want["rules"]
    assert (out["blocked"], out["risk"], out["risk_label"]) == (want["blocked"], want["risk"], want["risk_label"])


def test_fixture_covers_every_branch():
    seen = {(c["expect"]["day"], c["expect"]["blocked"], c["expect"]["emotion_index"] is None) for c in DOC["cases"]}
    assert {"long", "short", "neutral", None} == {day for day, _b, _n in seen}
    assert any(blocked for _d, blocked, _n in seen) and any(none for _d, _b, none in seen)
    hit = {ind for c in DOC["cases"] for ind, h in c["expect"]["rules"] if h}
    assert hit == {r["ind"] for r in gate.DEFAULT["rules"]}, "每条绝对规则都要有一例命中"
    assert {c["expect"]["risk"] for c in DOC["cases"]} == {"low", "mid", "high", None}
    assert {c["expect"]["tier"] for c in DOC["cases"]} >= {"ice", "neutral", "warm", "hot"}
