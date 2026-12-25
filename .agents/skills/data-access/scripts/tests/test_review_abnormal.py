from datetime import datetime

import pytest

from sources import review_abnormal as review


def test_near_only_uses_dated_closed_snapshot(monkeypatch):
    payload = {"date": 20261120, "open": 0, "pages": 1, "count": 3, "data": [
        {"c": "688033", "m": 1, "s": 5, "n": "股票甲", "e": 5, "x": -43.82, "a": -7.21, "o": 0},
        {"c": "688033", "m": 1, "s": 5, "n": "股票甲", "e": 5, "x": -49, "a": -7.21, "o": 2},
        {"c": "301391", "m": 0, "s": 4, "n": "股票乙", "e": 4, "x": 66.76, "a": -8.11, "o": 0},
    ]}
    monkeypatch.setattr(review, "_anomaly_get", lambda *_: payload)
    rows = review._near("2026-11-20")
    assert [(row["code"], row["deviation"], row["threshold"]) for row in rows] == [("688033", -43.82, -50)]
    with pytest.raises(review._NotKept, match="这一天的接近度名单没有存下"):
        review._near("2026-11-19")
    payload["open"] = 1
    with pytest.raises(RuntimeError, match="收盘异动快照"):
        review._near("2026-11-20")


def test_monitor_dates_are_given_by_source(monkeypatch):
    records = [
        {"code": "605255", "market": "SH", "name": "天普股份", "start": "2026-11-19", "end": "2026-12-02"},
        {"code": "513850", "market": "SH", "name": "美国50", "start": "2026-11-19", "end": "2026-12-02"},
        {"code": "920575", "market": "BJ", "name": "北交所股票", "start": "2026-11-23", "end": "2026-11-27"},
    ]
    monkeypatch.setattr(review, "em_stock_monitor", lambda **_: records)
    rows = review._monitor("2026-11-20", "2026-11-20")
    assert [(row["code"], row["start"], row["end"]) for row in rows] == [("605255", "2026-11-19", "2026-12-02")]
    with pytest.raises(RuntimeError, match="没有这一天的记录"):
        review._monitor("2026-11-18", "2026-11-20")


def _day(monkeypatch, returns, halted, *, day="2026-12-21", near=None, quoted=None):
    """复盘日的三类名单都造好,只看涨跌幅怎么补。"""
    def fail(exc):
        raise exc

    monkeypatch.setattr(review, "now_sh", lambda: datetime(2026, 12, 24, 19, 0))
    monkeypatch.setattr(review, "_near", near or (lambda _day: fail(review._NotKept("这一天的接近度名单没有存下，东财只给最近一个交易日的"))))
    monkeypatch.setattr(review, "_disclosures", lambda _day: [{"code": "002630", "name": "公告股", "market": "SZ", "title": "严重异常波动公告", "raw": "r"}])
    monkeypatch.setattr(review, "_monitor", lambda *_: [
        {"code": "605255", "name": "监控股", "market": "SH", "start": "2026-12-15", "end": "2026-12-28", "raw": "r"},
        {"code": "920575", "name": "停牌股", "market": "BJ", "start": "2026-12-15", "end": "2026-12-28", "raw": "r"}])
    monkeypatch.setattr(review, "ths_hot_reason", lambda _day: [])

    def closing(asked, codes):
        if quoted is not None:
            quoted.append((asked, set(codes)))
        return returns, halted

    monkeypatch.setattr(review, "closing_returns", closing)
    return review.review_abnormal(day)


def test_past_day_takes_that_days_closing_returns(monkeypatch):
    """往日的公告、监控两类原来没有涨跌幅,页面上一排「—」。"""
    asked = []
    result = _day(monkeypatch, {"002630": -10.0000001, "605255": -9.98921}, {"920575"}, quoted=asked)
    assert asked == [("2026-12-21", {"002630", "605255", "920575"})], "问的是复盘日那一天,不是今天"
    assert result["blocks"]["disclosures"][0]["pct"] == -10.0
    traded, halted = result["blocks"]["monitor"]
    assert traded["pct"] == -9.99 and "suspended" not in traded
    assert halted["pct"] is None and halted["suspended"] is True, "停牌不写成 0%"
    assert result["gaps"] == {"near": "这一天的接近度名单没有存下，东财只给最近一个交易日的"}


def test_missing_returns_are_a_named_gap_and_one_missing_stock_is_not_zero(monkeypatch):
    result = _day(monkeypatch, {}, set())
    assert [row["pct"] for row in result["blocks"]["monitor"]] == [None, None]
    assert result["gaps"]["pct"] == "这一天的收盘涨跌幅这次没取到"
    result = _day(monkeypatch, {"605255": 1.0}, set())
    assert "pct" not in result["gaps"] and result["blocks"]["disclosures"][0]["pct"] is None


def test_fetch_failure_does_not_claim_the_day_was_never_kept(monkeypatch):
    def down(_day):
        raise RuntimeError("连不上")

    assert _day(monkeypatch, {"605255": 1.0}, set(), near=down)["gaps"]["near"] == "接近度名单这次没取到"


def test_listed_price_change_from_the_source_is_kept_unless_halted(monkeypatch):
    rows = [{"code": "688033", "name": "甲", "market": "SH", "pct": -7.21, "rule": "x", "raw": "r"},
            {"code": "301391", "name": "乙", "market": "SZ", "pct": 0.0, "rule": "x", "raw": "r"}]
    near = _day(monkeypatch, {"688033": -7.2}, {"301391"}, near=lambda _day: rows)["blocks"]["near"]
    assert [(row["pct"], row.get("suspended")) for row in near] == [(-7.21, None), (None, True)]
