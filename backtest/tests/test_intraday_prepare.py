"""检查分时模式仅按需补齐此前公开行情，坏数据不得污染正式分钟池。"""
from datetime import date, timedelta

import numpy as np
import pytest

from backtest.tactics import intraday_prepare as ip
from backtest.tactics.sources import store


class Panel:
    def __init__(self):
        start = date(2026, 9, 1)
        self.days = [(start + timedelta(days=i)).isoformat() for i in range(110)
                     if (start + timedelta(days=i)).weekday() < 5]
        self.day_at = {day: n for n, day in enumerate(self.days)}
        self.codes = [f"60000{n}" for n in range(9)] + ["920001"]
        self.code_at = {code: n for n, code in enumerate(self.codes)}
        self.present = np.ones((len(self.days), len(self.codes)), dtype=bool)
        self.getters = {k: lambda i, j, val=v: val for k, v in
                        dict(o=10, h=11, l=9, c=10.2, up=11, vol=7000).items()}
        self.getters["halt"] = lambda i, j: j == 7


@pytest.fixture
def panel(monkeypatch, tmp_path):
    monkeypatch.setenv("VRA_DATA_ROOT", str(tmp_path))
    s = Panel()
    yield s
    ip._batch(s).pool.shutdown()
    ip._batch.cache_clear()


def test_daily_windows_exclude_today_and_reuse_cache(panel, monkeypatch):
    groups = []
    reasons = []

    def fetch_industry(day):
        groups.append(day)
        return {f"{n:06d}": "C39" for n in range(5000)}

    def fetch_reasons(day):
        reasons.append(day)
        return {"600001": "光通信"}

    monkeypatch.setattr(ip, "_industry", fetch_industry)
    monkeypatch.setattr(ip, "_reasons", fetch_reasons)
    warnings = []
    ip.prepare_context(panel, ["2026-12-01", "2026-12-02"], warnings)
    assert groups == ["2026-11-30"]
    i = panel.day_at["2026-12-01"]
    assert sorted(reasons) == panel.days[i-45:i+1]
    assert not warnings
    ip.prepare_context(panel, ["2026-12-01", "2026-12-02"], warnings)
    assert len(groups) == 1 and len(reasons) == 46
    ip.prepare_context(panel, ["2026-12-01", "2026-12-21"], warnings, latest_only=True)
    assert len(groups) == 1 and len(reasons) == 47 and reasons[-1] == "2026-12-18"
    assert ip._cached("reasons", "2026-12-18") == {"600001": "光通信"}


def test_context_failures_stop_without_empty_files(panel, monkeypatch):
    attempts = []

    def fail(day):
        attempts.append(day)
        raise OSError("offline")

    monkeypatch.setattr(ip, "_industry", lambda day: {"600001": "C39"})
    monkeypatch.setattr(ip, "_reasons", fail)
    warnings = []
    ip.prepare_context(panel, ["2026-12-16"], warnings)
    assert len(attempts) == ip.MAX_FAILURES
    assert any("45 份涨停原因" in w for w in warnings)
    assert any("行业截面" in w for w in warnings)
    assert not store.list_days("intraday/reasons") and not store.list_days("intraday/industry")


def _ticks():
    return [(925, 10.0, 10.0), (930, 10.1, 20.0), (1500, 10.2, 40.0), (1525, 10.2, 70.0)]


def test_fill_validated_tapes_preserving_cache_and_unrelated_stocks(panel, monkeypatch):
    calls = []
    day = "2026-12-17"
    ip._save("bars", day, {"600001": {"auc": [1, 2]}, "600002": {"auc": [2, 3]}}, "test")

    def fetch(client, code, d):
        calls.append((code, d))
        return _ticks()

    monkeypatch.setattr(ip.tdx, "connect", lambda _: object())
    monkeypatch.setattr(ip.minute, "fetch_ticks", fetch)
    panel.present[panel.day_at[day], panel.code_at["600008"]] = False
    codes = ["600001", "600003", "600003", "600007", "600008", "920001", "000000"]
    for _ in range(2):
        rows = ip.fill_minutes(panel, day, codes)
        assert sorted(rows) == ["600001", "600003"]
        assert rows["600003"]["auc"] == [10.0, 10.0] and rows["600003"]["t"] == [930, 1500]
    assert calls == [("600003", day)]
    assert sorted(ip._cached("bars", day)) == ["600001", "600002", "600003"]
    assert not store.list_days("minute")


@pytest.mark.parametrize("corrupt", [
    [(925, 10.1, 10), (930, 10.2, 60)],    # 开盘价不同
    [(925, 10, 10), (930, 10.1, 60)],      # 收盘价不同
    [(925, 10, 10), (930, 10.2, 35)],      # 成交量截断
    [(925, 10, 10), (930, 12, 1), (1500, 10.2, 59)],
    [(925, 10, 10), (931, 10.1, 1), (930, 10.2, 59)],
    [(930, 10, 10), (931, 10.2, 60)],      # 缺竞价
])
def test_bad_tape_not_cached(panel, monkeypatch, corrupt):
    monkeypatch.setattr(ip.tdx, "connect", lambda _: object())
    monkeypatch.setattr(ip.minute, "fetch_ticks", lambda *args: corrupt)
    assert not ip.fill_minutes(panel, "2026-12-17", ["600001"])
    assert not store.list_days("intraday/bars")


def test_connections_fail_fast(panel, monkeypatch):
    calls = []

    def failing(_slot):
        calls.append(True)
        raise OSError("offline")

    monkeypatch.setattr(ip.tdx, "connect", failing)
    for d in panel.days[-8:]:
        assert not ip.fill_minutes(panel, d, panel.codes)
    assert len(calls) == ip.WORKERS
    assert any("连续取数失败" in w for w in ip._batch(panel).warnings)
    assert not store.list_days("intraday/bars")


def test_time_budget_retains_prior_progress(panel, monkeypatch):
    ip._batch(panel).deadline = 0
    warnings = []
    ip.prepare_context(panel, ["2026-12-17"], warnings)
    monkeypatch.setattr(ip.tdx, "connect", lambda _: pytest.fail("时间耗尽应直接返回"))
    assert not ip.fill_minutes(panel, "2026-12-17", ["600001"])
    assert any("时间已到" in w for w in warnings)


def test_missing_legacy_tickers_do_not_break_remaining_days(panel, monkeypatch):
    monkeypatch.setattr(ip.tdx, "connect", lambda _: object())
    monkeypatch.setattr(ip.minute, "fetch_ticks", lambda _cx, code, _d: [] if code == "600001" else _ticks())
    for d in panel.days[-10:-1]:
        assert not ip.fill_minutes(panel, d, ["600001"])
    assert ip.fill_minutes(panel, panel.days[-1], ["600002"])["600002"]["auc"] == [10, 10]


def test_older_reasons_only_matching_limit_closes_and_dates(panel, monkeypatch):
    store.use_scripts()
    from sources import ths
    day = panel.days[-2]
    panel.getters.update(zt=lambda i, j: j != 2, st=lambda i, j: j == 1)
    data = [dict(code=f"60000{n}", date=day, close=10.2 if n != 3 else 10.0, reason="示例")
            for n in range(4)]
    monkeypatch.setattr(ths, "ths_hot_reason", lambda date: data)
    assert ip._older_reasons(panel, day) == {"600000": "示例"}
    assert not ip._older_reasons(panel, panel.days[-1])

    def expired(_d):
        raise ip._DateUnavailable(_d)

    monkeypatch.setattr(ip, "_reasons", expired)
    ip._save("industry", "2026-11-30", {"600000": "C39"}, "test")
    warnings = []
    ip.prepare_context(panel, [panel.days[-1]], warnings, latest_only=True)
    assert not warnings
    assert store.read_day("intraday/reasons", day)["source"] == "ths_hot_reason"
    assert ip._cached("reasons", day) == {"600000": "示例"}
