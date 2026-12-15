"""战法回测内存窗口、对照结算及服务端节流。仅使用本地合成行情。"""
from __future__ import annotations

import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from backtest.tactics.columnar import as_light
from backtest.tactics import panel, report
from backtest.tactics.ast import normalize
from backtest.tests.test_tactics_support import make_days, tactic
from backtest.tests.test_tactics_today import D, TODAY, on_disk


def test_fee_api_has_one_source_and_readonly_cli_skips_pandas():
    from backtest.engines.china_a import fee_rates_on
    from backtest.tactics.limits import fee_rates_on as event_rates

    assert fee_rates_on is event_rates
    subprocess.run([sys.executable, "-B", "-c", """
import sys
from datetime import date
from backtest.tactics import cli
from backtest.tactics.limits import fee_rates_on
assert cli.handle({"action": "presets"})["ok"]
assert fee_rates_on(date(2023, 8, 28))["stamp_tax_sell"] > 0
assert "pandas" not in sys.modules
"""], cwd=Path(__file__).resolve().parents[2], check=True)


@pytest.mark.parametrize("config", [None, "-1", "0", "100", "abc", "65.0", "1" * 5000])
def test_throttle_opt_in_and_invalid_config_do_not_delay(monkeypatch, config):
    if config is None:
        monkeypatch.delenv("VRA_TACTICS_CPU_PERCENT", raising=False)
    else:
        monkeypatch.setenv("VRA_TACTICS_CPU_PERCENT", config)
    monkeypatch.setattr(report, "time", SimpleNamespace(process_time=lambda: 0, monotonic=lambda: 0,
                                                        sleep=lambda _: pytest.fail("no throttle requested")))
    report._CpuPacer().tick(flush=True)


def test_cpu_pacing_deducts_io_does_not_carry_idle_credit(monkeypatch):
    monkeypatch.setenv("VRA_TACTICS_CPU_PERCENT", "65")
    cpu = wall = 0.0
    sleeps = []

    def sleep(pause):
        nonlocal wall
        sleeps.append(pause)
        wall += pause

    monkeypatch.setattr(report, "time", SimpleNamespace(process_time=lambda: cpu, monotonic=lambda: wall, sleep=sleep))
    pacer = report._CpuPacer()
    cpu, wall = 0.065, 3.0
    pacer.tick()
    assert not sleeps
    cpu, wall = 0.130, 3.080
    pacer.tick()
    assert sleeps == pytest.approx([0.020])
    cpu, wall = 0.143, 3.113
    pacer.tick(flush=True)
    assert sleeps == pytest.approx([0.020, 0.007])


def test_followup_waits_for_delayed_and_multitier_exits(tmp_path, monkeypatch):
    on_disk(tmp_path, 18, {"600001": {2: "zt", 5: "halt", 6: "halt"}})
    req = {"tactic": tactic(hold_days=[1, 3]), "range": {"start": D[2], "end": D[2]}}
    with monkeypatch.context() as m:
        m.setattr(report._ResearchEngine, "needs_followup", lambda _: True)
        m.setattr(report._ResearchEngine, "release_day", lambda _: None)
        reference = report.run_backtest(req, root=tmp_path, today=TODAY)
    visited = []
    feed = report._ResearchEngine.feed

    def record(engine, day, mode):
        visited.append(day["date"])
        return feed(engine, day, mode)

    monkeypatch.setattr(report._ResearchEngine, "feed", record)
    result = report.run_backtest(req, root=tmp_path, today=TODAY)
    assert visited[-1] == D[7]
    assert result["samples"][0]["controls"]["delay"]["status"] == "done"
    assert result["samples"][0]["tiers"]["3"]["sell_date"] == D[7]
    for obj in (reference, result):
        del obj["header"]["ran_at"]
    assert result == reference


def test_only_required_history_and_day_offsets_are_retained():
    simple = report._ResearchEngine(normalize(tactic()), None, None)
    where = [{"ind": "zt", "op": "is", "value": True, "offset": -2},
             {"ind": "ret_n", "param": 3, "op": ">", "value": 0}]
    rule = tactic(stock={"mode": "all", "items": where})
    rolling = report._ResearchEngine(normalize(rule), None, None)
    for day in as_light(make_days(7, {"600001": {4: "zt"}})):
        for engine in (simple, rolling):
            engine.feed(day, "select")
            engine.release_day()
    assert not simple.hist and not simple.recent
    assert len(rolling.recent) == 2
    assert len(rolling.hist["600001"]) == 7
    assert rolling.samples[-1].event_date == D[6]
