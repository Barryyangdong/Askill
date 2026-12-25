"""某天全部 A 股的收盘涨跌幅和停牌(sources/day_closes.py)。全程不联网。"""
import pandas as pd
import pytest

from sources import day_closes as closes

DAY = "2026-12-22"


def _frame(day=DAY):
    return pd.DataFrame([
        {"date": day, "market": "sz", "code": "000001", "prev_close": 10.0, "close": 11.0, "amount": 1.6e9},
        {"date": day, "market": "sh", "code": "000001", "prev_close": 3624.26, "close": 3603.06, "amount": 6.4e11},
        {"date": day, "market": "sh", "code": "603360", "prev_close": 13.13, "close": 13.13, "amount": 0.0},
        {"date": day, "market": "sz", "code": "000004", "prev_close": 20.0, "close": 19.0, "amount": 3.0e8},
        {"date": day, "market": "sz", "code": "000009", "prev_close": 5.0, "close": 5.5, "amount": 2.0e8},
    ])


def test_reads_the_stock_row_and_tells_halted_ones(monkeypatch):
    """盘后包里指数和股票撞同一个六位代码:只认股票那一行(不靠行的先后);有这一行、没成交的是停牌。"""
    monkeypatch.setattr(closes.astock_ported, "tdx_daily_package", lambda _day: _frame())
    monkeypatch.setattr(closes.S, "tencent_quotes", lambda *_: pytest.fail("盘后包取到了就不该再问实时行情"))
    returns, halted = closes.closing_returns(DAY, {"000001", "603360", "000004", "600999"})
    assert {code: round(value, 4) for code, value in returns.items()} == {"000001": 10.0, "000004": -5.0}
    assert halted == {"603360"}
    assert closes.closing_returns(DAY, set()) == ({}, set())


def test_a_day_is_downloaded_once(monkeypatch):
    asked = []
    monkeypatch.setattr(closes.astock_ported, "tdx_daily_package", lambda day: asked.append(day) or _frame())
    first = closes.closing_returns(DAY, {"000001", "603360"})
    # 换一批代码也不用再下:存的是全市场
    assert closes.closing_returns(DAY, {"000001", "603360"}) == first
    assert round(closes.closing_returns(DAY, {"000009"})[0]["000009"], 4) == 10.0
    assert asked == [DAY]


def test_package_of_another_day_is_not_used_or_saved(monkeypatch):
    monkeypatch.setattr(closes.astock_ported, "tdx_daily_package", lambda _day: _frame("2026-12-21"))
    monkeypatch.setattr(closes.S, "live_quotes_are_close_of", lambda _day: (False, "不是最近一个已收盘交易日"))
    monkeypatch.setattr(closes.S, "tencent_quotes", lambda *_: pytest.fail("往日不能拿现在的报价顶"))
    assert closes.closing_returns(DAY, {"000001"}) == ({}, set())
    assert closes._saved(DAY) is None


def test_before_the_package_is_out_the_latest_close_uses_quotes(monkeypatch):
    def not_yet(_day):
        raise ValueError("当日包尚未发布")

    quotes = {
        "000001": {"quote_time": "20261222161403", "change_pct": 1.25, "is_stale": False},
        "603360": {"quote_time": "20261222161403", "change_pct": 0.0, "is_stale": True},
        "000004": {"quote_time": "20261221161403", "change_pct": 3.0, "is_stale": False},
        "000009": {"quote_time": "20261222161403", "change_pct": None, "is_stale": False},
    }
    monkeypatch.setattr(closes.astock_ported, "tdx_daily_package", not_yet)
    monkeypatch.setattr(closes.S, "live_quotes_are_close_of", lambda _day: (True, ""))
    monkeypatch.setattr(closes.S, "tencent_quotes", lambda _codes: quotes)
    # 停牌的 0% 不是涨跌幅;停在前一天的报价、没给涨跌幅的都算没取到
    assert closes.closing_returns(DAY, set(quotes)) == ({"000001": 1.25}, {"603360"})
