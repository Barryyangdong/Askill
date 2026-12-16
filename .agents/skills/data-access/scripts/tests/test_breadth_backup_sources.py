"""东财 push2 / push2his 连不上时的备源:同花顺指数行情上的涨跌家数、新浪北交所逐只现数、新浪指数日线、新浪成交额榜。全程不联网。

12-17 起服务器的出口被东财整段拦下(push2 / push2his 各个域名都断连),三所家数、北证50 日线和成交额榜原来只有东财一个来源。
"""
from __future__ import annotations

import json
import re
import sys
from datetime import datetime
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from common import TZ_SH  # noqa: E402
from sources import eastmoney, mappers, sina, ths  # noqa: E402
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


# ---------- 成交额榜:东财连不上时改用新浪「沪深京 A 股」 ----------
_RANK_PAYLOAD = ('[{"code":"300750","name":"宁德时代","trade":"400.1","changepercent":"2.5","amount":"12000000000","mktcap":"180000000",'
                 '"nmc":"150000000","turnoverratio":"0.8","ticktime":"15:34:59"},'
                 '{"code":"bad","name":"x","amount":"1"},'
                 '{"code":"600519","name":"贵州茅台","trade":"","changepercent":"-1","amount":"9000000000","mktcap":"","nmc":null,'
                 '"turnoverratio":"0.3","ticktime":"16:29:45"}]')


def test_sina_turnover_rank_units_ticks_and_total(monkeypatch):
    monkeypatch.setattr(sina, "http_get", lambda url, **_k: _Resp('"5581"' if url.endswith("getHQNodeStockCount") else _RANK_PAYLOAD))
    r = sina.sina_turnover_rank(3)
    assert r["total"] == 5581 and r["returned"] == 2 and r["last_tick"] == "16:29:45", "数据日靠最晚的成交时刻判断"
    top = r["rows"][0]
    assert top["amount"] == 1.2e10 and top["mcap"] == 1.8e8 * 1e4, "新浪市值是万元,要换成元"
    assert r["rows"][1]["rank"] == 3 and r["rows"][1]["price"] is None and r["rows"][1]["mcap"] is None, "空值留空,不当 0;名次按新浪原序"
    with pytest.raises(ValueError):
        sina.sina_turnover_rank(0)
    # 开盘前新浪已换成当天、成交额全是 0:不给一张假的榜
    zeros = _RANK_PAYLOAD.replace('"12000000000"', '"0"').replace('"9000000000"', '"0"').replace('"amount":"1"', '"amount":"0"')
    monkeypatch.setattr(sina, "http_get", lambda url, **_k: _Resp('"5581"' if url.endswith("getHQNodeStockCount") else zeros))
    with pytest.raises(DataNotAvailable):
        sina.sina_turnover_rank(3)
    monkeypatch.setattr(sina, "http_get", lambda *_a, **_k: _Resp("null"))
    with pytest.raises(RuntimeError):
        sina.sina_turnover_rank(5)
    # 新浪偶尔断开复用的连接:再取一次就好
    calls = []

    def flaky(url, **_k):
        if url.endswith("getHQNodeStockCount"):
            return _Resp('"5581"')
        calls.append(url)
        if len(calls) == 1:
            raise ConnectionResetError(54, "Connection reset by peer")
        return _Resp(_RANK_PAYLOAD)

    monkeypatch.setattr(sina, "http_get", flaky)
    assert sina.sina_turnover_rank(3)["returned"] == 2 and len(calls) == 2


def _boom(*_a, **_k):
    raise ConnectionError("Remote end closed connection without response")


def _sina_rank(n_rows: int = 2, total: int = 5581):
    rows = [{"rank": i + 1, "code": f"{300750 + i:06d}", "name": f"股{i}", "price": 10.0 + i, "pct": 1.0, "amount": 1e10 - i * 1e8,
             "mcap": 1e11, "float_cap": 9e10, "turnover_rate": 0.5, "_raw": "raw/sina"} for i in range(n_rows)]
    return lambda n: {"total": total, "returned": min(n, n_rows), "last_tick": "15:34:59", "rows": rows[:n]}


def test_turnover_rank_falls_back_to_sina_when_push2_refused(monkeypatch):
    """东财成交额榜连不上(服务器出口被拦):改用新浪,同口径(都按当天成交额排),信封写明用了候补,不再记成取不到。"""
    monkeypatch.setattr(eastmoney, "_push2_json", _boom)
    monkeypatch.setattr(sina, "sina_turnover_rank", _sina_rank())
    monkeypatch.setattr(eastmoney, "_sina_rank_session", lambda tick: ("2026-12-16", "2026-12-16"))
    r = eastmoney.market_turnover_rank(2)
    assert r["source"] == "sina" and r["source_close_date"] == "2026-12-16" and [x["industry"] for x in r["rows"]] == ["", ""]
    ctx = {"script": "t", "symbol": "MARKET", "market": "CN", "source": "eastmoney+sina", "endpoint": "em_turnover_rank", "as_of": "2026-12-17"}
    out = mappers.em_turnover_rank(r, ctx)
    assert out["status"] == "ok" and out["missing"] == []
    assert out["extra"]["fallback_notes"] == ["成交额榜:东财没取到(ConnectionError),改用新浪「沪深京 A 股」成交额榜(新浪不给行业)"]
    rank = [e for e in out["evidence"] if e["field"] == "turnover_rank"]
    assert [e["value"] for e in rank] == [1, 2] and {e["source"] for e in out["evidence"]} == {"sina"}
    assert {e["period"] for e in out["evidence"]} == {"2026-12-16"}, "数据日是新浪那份的收盘日,不是取数当天"
    assert rank[0]["raw_ref"] == "raw/sina" and "新浪沪深京 A 股,共 5581 只" in rank[0]["note"]
    m = re.match(r"^(.+?)\((\d{6})\)(?:·([^;]*))?", rank[0]["note"])   # 页面 marketReview.ts 的 TURN_NOTE
    assert m and m.group(1) == "股0" and m.group(2) == "300750" and m.group(3) is None


def test_turnover_backup_short_list_and_failures(monkeypatch):
    monkeypatch.setattr(eastmoney, "_push2_json", _boom)
    monkeypatch.setattr(eastmoney, "_sina_rank_session", lambda tick: ("2026-12-17", ""))
    ctx = {"script": "t", "symbol": "MARKET", "market": "CN", "source": "eastmoney+sina", "endpoint": "em_turnover_rank", "as_of": "2026-12-17"}
    # 新浪少回了:标部分,原因写对
    monkeypatch.setattr(sina, "sina_turnover_rank", _sina_rank(n_rows=1))
    out = mappers.em_turnover_rank(eastmoney.market_turnover_rank(2), ctx)
    assert out["status"] == "partial" and "新浪少回了几只" in out["missing"][0]["reason"]
    # 要的超过 100 名:新浪最多给 100
    monkeypatch.setattr(sina, "sina_turnover_rank", _sina_rank(n_rows=100))
    r = eastmoney.market_turnover_rank(150)
    assert r["returned"] == 100 and r["short_reason"] == "新浪成交额榜最多给前 100 名"
    # 开盘前还没成交:非错误,不算进连续失败
    def not_yet(_n):
        raise DataNotAvailable("新浪成交额榜的成交额都是 0(可能还没开盘)")

    monkeypatch.setattr(sina, "sina_turnover_rank", not_yet)
    with pytest.raises(DataNotAvailable, match="东财没取到"):
        eastmoney.market_turnover_rank(20)
    # 新浪也断:整个报错,两边的原因都写上
    monkeypatch.setattr(sina, "sina_turnover_rank", _boom)
    with pytest.raises(RuntimeError, match="东财 ConnectionError;新浪 ConnectionError"):
        eastmoney.market_turnover_rank(20)


@pytest.mark.parametrize("now, trade_day, tick, expect", [
    (datetime(2026, 12, 16, 10, 30), True, "10:29:58", ("2026-12-16", "")),            # 盘中
    (datetime(2026, 12, 16, 20, 0), True, "16:29:45", ("2026-12-16", "2026-12-16")),   # 收盘后(新浪晚上还会刷新几只)
    (datetime(2026, 12, 17, 1, 30), True, "16:29:45", ("2026-12-16", "2026-12-16")),   # 夜里:上一个交易日的收盘
    (datetime(2026, 12, 17, 9, 20), True, "16:29:45", ("2026-12-16", "2026-12-16")),   # 竞价时新浪还没换:成交时刻比此刻晚
    (datetime(2026, 12, 17, 9, 31), True, "09:30:58", ("2026-12-17", "")),             # 开盘了(差几十秒的时钟不算换日)
    (datetime(2026, 12, 19, 11, 0), False, "15:30:02", ("2026-12-18", "2026-12-18")),  # 周六
])
def test_sina_rank_session_day(monkeypatch, now, trade_day, tick, expect):
    monkeypatch.setattr(S, "now_sh", lambda: now.replace(tzinfo=TZ_SH))
    monkeypatch.setattr(S, "is_trade_day", lambda day: trade_day)
    monkeypatch.setattr(S, "prev_trade_date", lambda day: {"2026-12-17": "2026-12-16", "2026-12-16": "2026-12-15", "2026-12-19": "2026-12-18"}[day])
    assert eastmoney._sina_rank_session(tick) == expect
