"""分时模式的行情接入测试。均使用合成小数据，不读取任何用户资料或联网。"""
from datetime import datetime, timezone

import pytest

from backtest.tactics import intraday_feed as feed
from backtest.tactics.sources import calendar, store

DAY = "2026-12-18"
PREVIOUS = "2026-12-17"


def _at(h, m, s=0):
    return datetime(2026, 12, 18, h, m, s, tzinfo=feed.CHINA)


def _row(stamp="20261218093105", **kwargs):
    return {**dict(quote_time=stamp, name="示例", open=10.0, last_close=10.0, high=10.5, low=9.8,
                   price=10.3, limit_up=11, limit_down=9, volume_lot=30, amount_wan=3), **kwargs}


@pytest.fixture
def live(tmp_path, monkeypatch):
    dates = {"2026-12-16": True, PREVIOUS: True, DAY: True}
    store.write_json(store.side_dir(tmp_path) / calendar.FILE, {"days": dates})
    monkeypatch.setattr(feed, "_batch", lambda codes: {feed._symbol(c): _row() for c in codes})

    def load(codes=("600001",), previous=PREVIOUS, now=_at(9, 31, 12), day=DAY, **kwargs):
        return feed.live_market(day, codes, previous_day=previous, now=now, root=tmp_path, **kwargs)
    return load


def test_only_trade_day_and_latest_panel(live, monkeypatch):
    def fail(_codes):
        pytest.fail("交易日校验不过时不应请求行情")
    monkeypatch.setattr(feed, "_batch", fail)
    with pytest.raises(feed.FeedUnavailable, match="今天休市"):
        live(now=datetime(2026, 12, 19, 10, tzinfo=feed.CHINA), day="2026-12-19")
    with pytest.raises(feed.FeedUnavailable, match="当天"):
        live(day="2026-12-21")
    with pytest.raises(feed.FeedUnavailable, match="09:25"):
        live(now=_at(9, 24, 59))
    with pytest.raises(feed.FeedUnavailable, match="上一个交易日"):
        live(previous="2026-12-16")
    with pytest.raises(feed.FeedUnavailable, match="上一个交易日"):
        live(previous=DAY)


def test_stale_future_and_broken_quotes_stop(live, monkeypatch):
    for stamp in ("20261217093105", "20261218092520", "20261218093113"):
        monkeypatch.setattr(feed, "_batch", lambda codes: {"sh600001": _row(stamp)})
        with pytest.raises(feed.FeedUnavailable, match="0/1"):
            live()
    monkeypatch.setattr(feed, "_batch", lambda codes: {})
    with pytest.raises(feed.FeedUnavailable, match="中断"):
        live()


def test_quotes_batch_common_cutoff_share_units_and_coverage(live, monkeypatch):
    def fetch(codes):
        assert len(codes) <= 200
        out = {feed._symbol(c): _row() for c in codes}
        if "688001" in codes:
            out["sh688001"] = _row("20261218093059", volume_lot=4000)
        if "600002" in codes:
            out["sh600002"] = _row(volume_lot=0)
        return out
    monkeypatch.setattr(feed, "_batch", fetch)
    codes = [f"60{i:04d}" for i in range(205)] + ["688001", "920001", "600001"]
    result = live(codes, previous_close={"600001": 12.0}, now=_at(9, 31, 15).astimezone(timezone.utc))
    assert result.cutoff == 925
    assert "920001" not in result.quotes and "600002" not in result.quotes
    assert result.quotes["688001"]["vol"] == 4000
    assert result.quotes["600001"]["vol"] == 3000
    assert result.quotes["600001"]["xr"] == 1.2
    assert result.quotes["600001"]["amt"] == 30_000
    assert result.status()["universe"] == 206 and result.status()["quotes"] == 205
    assert result.status()["warnings"]


@pytest.mark.parametrize("hm,expected", [((9, 25), 925), ((9, 30), 925), ((9, 31), 930), ((10, 0), 959),
                                         ((11, 30), 1129), ((12, 50), 1129), ((13, 0), 1129), ((13, 1), 1300),
                                         ((14, 59), 1456), ((15, 0), 1500), ((17, 0), 1500)])
def test_only_completed_bars(hm, expected):
    assert feed._cutoff(_at(*hm)) == expected


def test_auction_before_trading(live, monkeypatch):
    q = _row("20261218092502", open=11, high=11, low=11, price=11, volume_lot=30)
    monkeypatch.setattr(feed, "_batch", lambda _: {"sh600001": q})
    result = live(now=_at(9, 28))
    assert result.cutoff == 925
    bars = result.minutes(["600001"])["600001"]
    assert bars["auc"] == [11, 30] and bars["t"] == [] and bars["mfs"] == 925


def _sample():
    series = {"date": DAY, "prev_close": 10, "points": [
        {"time": "09:30", "price": 10, "volume_cum": 10, "amount_cum": 10000},
        {"time": "09:31", "price": 10.3, "volume_cum": 30, "amount_cum": 30300},
        {"time": "09:32", "price": 11, "volume_cum": 31, "amount_cum": 31400},
    ]}
    rows = [
        {"datetime": DAY + " 09:30", "open": 10, "high": 10, "low": 10, "close": 10, "volume": 10},
        {"datetime": DAY + " 09:31", "open": 10.1, "high": 10.5, "low": 9.8, "close": 10.3, "volume": 20},
        {"datetime": DAY + " 09:32", "open": 11, "high": 11, "low": 11, "close": 11, "volume": 1},
    ]
    return series, rows


@pytest.mark.parametrize("code,board", [("600001", "main"), ("688001", "star")])
def test_bars_units_auction_first_minute_and_no_lookahead(live, code, board):
    quote = live([code]).quotes[code]
    series, rows = _sample()
    if board == "star":
        for p in series["points"]:
            p["volume_cum"] *= 100
        for row in rows:
            row["volume"] *= 100
    bars = feed._bars(DAY, code, quote, 930, series, rows)
    assert bars == {"auc": [10, 10], "t": [930], "o": [10.1], "h": [10.5], "l": [9.8], "c": [10.3],
                    "a": [203], "v": [20], "mfs": None}
    assert feed._bars(DAY, code, quote, 931, series, rows)["mfs"] == 931
    with pytest.raises(feed.FeedUnavailable, match="尚未更新"):
        feed._bars(DAY, code, quote, 932, series, rows)


def test_missing_auction_or_bad_minute_not_substituted(live, monkeypatch):
    result = live(["600001", "600002"])
    calls = []

    def bars(day, code, q, cutoff):
        calls.append(code)
        series, rows = _sample()
        if code == "600002":
            series["points"].pop(0)
        return feed._bars(day, code, q, cutoff, series, rows)

    monkeypatch.setattr(feed, "_fetch_bars", bars)
    for _ in range(2):
        assert list(result.minutes(["600001", "600002"])) == ["600001"]
    assert sorted(calls) == ["600001", "600002"]
    assert result.status()["minutes"] == 1
    assert result.status()["missing_minutes"] == 1
    assert "竞价量额" in result.status()["warnings"][0]
    quote = result.quotes["600001"]
    series, rows = _sample()
    with pytest.raises(feed.FeedUnavailable, match="日期"):
        feed._bars(DAY, "600001", quote, 930, {**series, "date": PREVIOUS}, rows)
    rows[1]["volume"] *= 3
    with pytest.raises(feed.FeedUnavailable, match="分钟量价"):
        feed._bars(DAY, "600001", quote, 930, series, rows)


def test_offline_minute_source_stops_without_creating_zeros(live, monkeypatch):
    calls = []

    def offline(day, code, quote, cutoff):
        calls.append(code)
        raise OSError("unavailable")

    monkeypatch.setattr(feed, "_fetch_bars", offline)
    codes = [f"6000{i:02d}" for i in range(30)]
    result = live(codes)
    assert result.minutes(codes[:20]) == {}
    assert result.minutes(codes) == {}
    assert len(calls) == 12
    assert result.status()["missing_minutes"] == 30
    assert any("中断" in w for w in result.status()["warnings"])


def test_bad_amount_rejected(live):
    quote = live().quotes["600001"]
    series, rows = _sample()
    series["points"][1]["amount_cum"] *= 100
    with pytest.raises(feed.FeedUnavailable, match="成交额"):
        feed._bars(DAY, "600001", quote, 930, series, rows)


def test_public_minute_universe():
    assert feed._symbol("688001") == "sh688001"
    assert feed._symbol("300001") == "sz300001"
    for code in ("920001", "900001", "510300", "00700", "60000A"):
        with pytest.raises(ValueError):
            feed._symbol(code)
