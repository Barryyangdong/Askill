"""东财 push2 / push2his 连不上时的三个备源:同花顺指数行情上的涨跌家数、新浪北交所逐只现数、新浪指数日线。全程不联网。

12-17 起服务器的出口被东财整段拦下(push2 / push2his 各个域名都断连),三所家数和北证50 日线原来只有东财一个来源。
"""
from __future__ import annotations

import json
import sys
from datetime import datetime
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from common import TZ_SH  # noqa: E402
from sources import eastmoney, sina, ths  # noqa: E402
from sources import shortline as S  # noqa: E402
from sources._http import DataNotAvailable  # noqa: E402


class _Resp:
    def __init__(self, text: str, status: int = 200):
        self.text, self.status = text, status

    def raise_for_status(self):
        if self.status >= 400:
            raise RuntimeError(f"HTTP {self.status}")


def _realhead(items: dict, code="zs_1A0001") -> str:
    return f"quotebridge_v6_realhead_{code}_last(" + json.dumps({"items": items}) + ")"


_SH = {"37": "2359", "38": "631", "39": "1678", "updateTime": "2026-12-16 15:00", "name": "上证指数"}


def test_ths_counts_parse_up_down_total(monkeypatch):
    asked = []
    monkeypatch.setattr(ths, "http_get", lambda url, **_k: asked.append(url) or _Resp(_realhead(_SH)))
    c = ths.ths_market_counts("zs_1A0001")
    assert (c["up"], c["down"], c["total"], c["updated"]) == (631, 1678, 2359, "2026-12-16 15:00")
    assert asked == ["https://d.10jqka.com.cn/v6/realhead/zs_1A0001/last.js"]
    assert ths.THS_BREADTH_CODES == {"SH": "zs_1A0001", "SZ": "zs_399001"}, "北交所同花顺这里没有"


@pytest.mark.parametrize("items", [
    {**_SH, "38": ""},                     # 盘前 / 接口异常:空串不能读成 0
    {**_SH, "37": "2000"},                 # 涨 + 跌 > 总
    {**_SH, "37": "0"},
    {**_SH, "updateTime": ""},
])
def test_ths_counts_reject_incomplete_items(monkeypatch, items):
    monkeypatch.setattr(ths, "http_get", lambda *_a, **_k: _Resp(_realhead(items)))
    with pytest.raises(ValueError):
        ths.ths_market_counts("zs_1A0001")


def test_ths_counts_reject_bad_code_bad_body_and_http_error(monkeypatch):
    with pytest.raises(ValueError):
        ths.ths_market_counts("zs_899050")
    monkeypatch.setattr(ths, "http_get", lambda *_a, **_k: _Resp("<html>502 Bad Gateway</html>"))
    with pytest.raises(ValueError):
        ths.ths_market_counts("zs_399001")
    monkeypatch.setattr(ths, "http_get", lambda *_a, **_k: _Resp(_realhead(_SH), status=502))
    with pytest.raises(RuntimeError):
        ths.ths_market_counts("zs_399001")


def _bse_rows(n: int, start: int = 0):
    """第 i 只:i % 3 == 0 涨、== 1 跌、== 2 平(其中一只停牌:涨跌幅 0、成交量 0)。"""
    rows = []
    for i in range(start, start + n):
        pct = (1.5, -2.0, 0)[i % 3]
        rows.append({"symbol": f"bj{920000 + i}", "changepercent": pct, "volume": 0 if i == 5 else 100, "ticktime": "15:30:02" if i == 7 else "14:59:58"})
    return rows


def test_sina_bse_breadth_pages_through_by_symbol(monkeypatch):
    monkeypatch.setattr(sina, "http_get", lambda *_a, **_k: _Resp('"250"'))
    pages = []

    def fake_list(path, params):
        pages.append(params["page"])
        assert params["node"] == "hs_bjs" and params["sort"] == "symbol", "按代码翻页,盘中排名变动不会漏 / 重"
        return {1: _bse_rows(100), 2: _bse_rows(100, 100), 3: _bse_rows(50, 200)}.get(params["page"], [])

    monkeypatch.setattr(sina, "_sina_list", fake_list)
    b = sina.sina_bse_breadth()
    assert pages == [1, 2, 3]
    assert (b["up"], b["down"], b["flat"], b["total"]) == (84, 83, 83, 250), "平盘含停牌那一只"
    assert b["last_tick"] == "15:30:02"


def test_sina_bse_breadth_retries_a_dropped_page_once(monkeypatch):
    monkeypatch.setattr(sina, "http_get", lambda *_a, **_k: _Resp('"150"'))
    calls = []

    def flaky(path, params):
        calls.append(params["page"])
        if calls.count(params["page"]) == 1 and params["page"] == 2:
            raise ConnectionError("Connection aborted.")
        return {1: _bse_rows(100), 2: _bse_rows(50, 100)}.get(params["page"], [])

    monkeypatch.setattr(sina, "_sina_list", flaky)
    assert sina.sina_bse_breadth()["total"] == 150 and calls == [1, 2, 2]
    monkeypatch.setattr(sina, "_sina_list", lambda *_a, **_k: (_ for _ in ()).throw(ConnectionError("down")))
    with pytest.raises(ConnectionError):
        sina.sina_bse_breadth()


def test_sina_bse_breadth_refuses_half_lists_and_broken_rows(monkeypatch):
    monkeypatch.setattr(sina, "http_get", lambda *_a, **_k: _Resp('"250"'))
    monkeypatch.setattr(sina, "_sina_list", lambda path, params: _bse_rows(100) if params["page"] == 1 else [])
    with pytest.raises(RuntimeError, match="对不上"):
        sina.sina_bse_breadth()
    broken = _bse_rows(60)
    broken[3]["changepercent"] = None
    monkeypatch.setattr(sina, "http_get", lambda *_a, **_k: _Resp('"60"'))
    monkeypatch.setattr(sina, "_sina_list", lambda path, params: broken if params["page"] == 1 else [])
    with pytest.raises(ValueError, match="缺字段"):
        sina.sina_bse_breadth()
    monkeypatch.setattr(sina, "http_get", lambda *_a, **_k: _Resp('"3"'))
    with pytest.raises(ValueError, match="只数不对"):
        sina.sina_bse_breadth()


def test_sina_index_daily_rounds_half_up_like_eastmoney_and_skips_bad_bars(monkeypatch):
    # 12-17 实测的三天:新浪三位小数正好是 5 结尾,东财公布的是进上去的;浮点 round 会少 0.01
    bars = [{"day": "2026-09-21", "close": "1058.175"}, {"day": "2026-10-15", "close": "967.505"}, {"day": "bad", "close": "1"},
            {"day": "2026-12-15", "close": "824.545"}, {"day": "2026-12-16", "close": 827.724}, {"day": "2026-12-17", "close": "0"},
            {"day": "2026-12-18", "close": "abc"}, {"day": "2026-12-19", "close": None}, {"day": "2026-12-20", "close": "NaN"}]
    asked = []
    monkeypatch.setattr(sina, "http_get", lambda url, params=None, **_k: asked.append(params) or _Resp(json.dumps(bars)))
    rows = sina.sina_index_daily("bj899050", 320)
    assert [(r["date"], r["close"]) for r in rows] == [
        ("2026-09-21", 1058.18), ("2026-10-15", 967.51), ("2026-12-15", 824.55), ("2026-12-16", 827.72)]
    assert asked[0]["symbol"] == "bj899050" and asked[0]["datalen"] == "320" and asked[0]["scale"] == "240"
    for bad in ("899050", "bj89905", "hk00700"):
        with pytest.raises(ValueError):
            sina.sina_index_daily(bad, 10)
    with pytest.raises(ValueError):
        sina.sina_index_daily("bj899050", 0)
    monkeypatch.setattr(sina, "http_get", lambda *_a, **_k: _Resp("null"))
    with pytest.raises(DataNotAvailable):
        sina.sina_index_daily("bj899050", 10)
    monkeypatch.setattr(sina, "http_get", lambda *_a, **_k: _Resp('{"error": 1}'))
    with pytest.raises(ValueError):
        sina.sina_index_daily("bj899050", 10)


@pytest.mark.parametrize("now, trade_day, tick, expect", [
    (datetime(2026, 12, 16, 10, 30), True, "10:29:58", ("2026-12-16", "")),            # 盘中
    (datetime(2026, 12, 16, 15, 40), True, "15:30:02", ("2026-12-16", "2026-12-16")),  # 收盘后
    (datetime(2026, 12, 16, 14, 59), True, "15:00:01", ("2026-12-16", "")),            # 还没到收盘
    (datetime(2026, 12, 17, 9, 5), True, "15:30:02", ("2026-12-16", "2026-12-16")),    # 竞价前:还是上一个交易日的收盘
    (datetime(2026, 12, 19, 11, 0), False, "15:30:02", ("2026-12-18", "2026-12-18")),  # 周六
])
def test_sina_session_day_follows_exchange_calendar(monkeypatch, now, trade_day, tick, expect):
    monkeypatch.setattr(S, "now_sh", lambda: now.replace(tzinfo=TZ_SH))
    monkeypatch.setattr(S, "is_trade_day", lambda day: trade_day)
    monkeypatch.setattr(S, "prev_trade_date", lambda day: {"2026-12-17": "2026-12-16", "2026-12-16": "2026-12-15", "2026-12-19": "2026-12-18"}[day])
    assert eastmoney._sina_session(tick) == expect
