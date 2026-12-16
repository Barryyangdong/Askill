"""东财涨停 / 炸板 / 跌停池取数(`fetch_pool`,只管东财;核对、候补、定稿在 limit_pools)和旧端点映射的失败语义。全程不联网。

和 Vibe AStock 同一套修正(2026-10-11 审计):上游回落到别的交易日、开盘前、业务错误都不能读成空池,
涨停池为空不写成「0 只」。
"""
from __future__ import annotations

from datetime import datetime

import pytest

from test_registry_sources import _ctx
from sources import eastmoney as em
from sources import mappers as MP

TZ_SH = em.TZ_SH


def test_upstream_fallback_to_an_earlier_session_is_not_a_pool(monkeypatch):
    """周末 / 开盘前请求今天,上游回最近一个交易日的池子;qdate 早于请求日期 = 这一天还没数据 ⇒ 抛错(空池会被读成 0 家)。历史日期照常放行。"""
    resp = {"rc": 0, "data": {"qdate": 20261009, "tc": 1, "pool": [{"c": "600000", "n": "甲"}]}}
    seen = []
    monkeypatch.setattr(em, "em_json", lambda url, params=None, **k: seen.append(params["date"]) or resp)
    monkeypatch.setattr(em, "_now_sh", lambda: datetime(2026, 10, 11, 12, 0, tzinfo=TZ_SH))
    for day in ("20261010", "2026-10-12"):
        with pytest.raises(RuntimeError, match="还没有"):
            em.fetch_pool("getTopicZTPool", "fbt:asc", day)
    assert len(em.fetch_pool("getTopicZTPool", "fbt:asc", "20261009")) == 1
    assert len(em.fetch_pool("getYesterdayZTPool", "zs:desc", "20260930")) == 1, "历史日期的 qdate 也是最新行情日,不能拦"
    resp["data"].pop("qdate")
    assert len(em.fetch_pool("getTopicZTPool", "fbt:asc", "20261010")) == 1, "没有 qdate 时不猜"


@pytest.mark.parametrize("hm, blocked", [((9, 0), True), ((9, 24), True), ((9, 25), False), ((15, 0), False)])
def test_today_before_call_auction_match_is_refused_without_asking(monkeypatch, hm, blocked):
    """开盘前上游什么时候把 qdate 切到今天没实测:要是先切日期、池子还没清,qdate 核对拦不住昨天的池子
    ⇒ 09:25 前请求今天一律不发请求、直接报还没开盘。"""
    resp = {"rc": 0, "data": {"qdate": 20261012, "pool": [{"c": "600000", "n": "昨天的票"}]}}
    seen: list = []
    monkeypatch.setattr(em, "em_json", lambda url, params=None, **k: seen.append(params["date"]) or resp)
    monkeypatch.setattr(em, "_now_sh", lambda: datetime(2026, 10, 12, *hm, tzinfo=TZ_SH))
    if blocked:
        with pytest.raises(RuntimeError, match="09:25"):
            em.fetch_pool("getTopicZTPool", "fbt:asc", "2026-10-12")
        assert seen == []
    else:
        assert len(em.fetch_pool("getTopicZTPool", "fbt:asc", "20261012")) == 1
    assert len(em.fetch_pool("getTopicZTPool", "fbt:asc", "20261009")) == 1, "别的日子不受影响"


def test_business_error_is_a_failure_not_an_empty_pool(monkeypatch):
    """HTTP 200 + rc 非 0 + data null(10-11 实测 rc=102 / 205)= 失败;只有 rc=0 的空列表才是空池。"""
    resp: dict = {"rc": 205, "data": None}
    monkeypatch.setattr(em, "em_json", lambda url, params=None, **k: resp)
    monkeypatch.setattr(em, "_now_sh", lambda: datetime(2026, 10, 11, 12, 0, tzinfo=TZ_SH))
    with pytest.raises(RuntimeError, match="rc=205"):
        em.fetch_pool("getTopicZBPool", "fbt:asc", "20261009")
    resp.update(rc=0, data="坏")
    with pytest.raises(RuntimeError, match="格式不对"):
        em.fetch_pool("getTopicZBPool", "fbt:asc", "20261009")
    resp.update(rc=0, data={"qdate": 20261009, "pool": "坏"})
    with pytest.raises(RuntimeError, match="格式不对"):
        em.fetch_pool("getTopicZBPool", "fbt:asc", "20261009")
    resp.update(rc=0, data={"qdate": 20261009, "pool": []})
    assert em.fetch_pool("getTopicDTPool", "fund:asc", "20261009") == []


def test_legacy_pool_endpoints_never_write_zero_limit_ups():
    """em_zt_pool / em_limit_up_sentiment:涨停池空(超出保留期 / 非交易日)不出「0 只」证据;跌停池空照旧记 0 并标 partial。"""
    for ep in ("em_zt_pool", "em_yzt_pool"):
        r = MP.em_zt_pools([], _ctx(symbol="MARKET", market="CN", source="eastmoney", ep={"id": ep}, args={"date": "20260801"}))
        assert r["status"] == "failed" and not r["evidence"], ep
    r = MP.em_zt_pools([], _ctx(symbol="MARKET", market="CN", source="eastmoney", ep={"id": "em_dt_pool"}, args={"date": "20261009"}))
    assert r["status"] == "partial" and r["evidence"][0]["value"] == 0
    r = MP.em_limit_up_sentiment({"date": "20260801", "zt_count": 0, "zb_count": 3, "dt_count": 0},
                                 _ctx(symbol="MARKET", market="CN", source="eastmoney", ep={"id": "em_limit_up_sentiment"}))
    assert r["status"] == "failed" and not r["evidence"]


def test_yesterday_pool_seal_time_is_named_last_seal(monkeypatch):
    """审查 D #18:东财昨日涨停池的 yfbt 实测是前一天的**最后**封板时间。字段名和给 AI 的证据说明都不能写成「首封」,
    否则「14:50 首封」会被读成尾盘偷袭首板。今天涨停池的 fbt 才是首封。"""
    pool = [{"c": "600000", "n": "甲", "p": 11000, "zdp": 3.2, "hs": 5.0, "zf": 6.0, "zs": 0.1, "yfbt": 145000, "ylbc": 1, "hybk": "银行"}]
    monkeypatch.setattr(em, "fetch_pool", lambda *a, **k: pool)
    monkeypatch.setattr(em, "_now_sh", lambda: datetime(2026, 10, 9, 18, 0, tzinfo=TZ_SH))
    rows = em.em_yzt_pool("20261009")
    assert rows[0]["y_last_seal"] == "14:50:00" and "y_first_seal" not in rows[0]
    r = MP.em_zt_pools(rows, _ctx(symbol="MARKET", market="CN", source="eastmoney", ep={"id": "em_yzt_pool"}, args={"date": "20261009"}))
    notes = {e.get("note", "") for e in r["evidence"] if e.get("record_key") == "600000"}
    assert notes and all("昨日最后封板 14:50:00" in n and "首封" not in n for n in notes), notes
    zt = [{"code": "600001", "name": "乙", "industry": "", "zt_stat": "", "first_seal": "09:31:00", "pct": 10.0}]
    r = MP.em_zt_pools(zt, _ctx(symbol="MARKET", market="CN", source="eastmoney", ep={"id": "em_zt_pool"}, args={"date": "20261009"}))
    assert any("首封 09:31:00" in e.get("note", "") for e in r["evidence"] if e.get("record_key") == "600001")


def test_settled_day_merges_several_reads_so_a_short_reply_is_not_kept(monkeypatch):
    """东财偶尔回缺行的名单(12-09 实测 12-04 涨停池 12 次里 3 次 33 只、9 次 37 只,短的是子集)。
    收盘后的日子取三次按代码合并;盘中只取一次(不加倍压上游)。"""
    full = [{"c": f"60000{i}", "n": f"票{i}", "lbt": 100000 + i} for i in range(5)]
    replies = [full[:3], full, full[1:]]
    calls: list = []

    def fake(url, params=None, **k):
        calls.append(params["date"])
        return {"rc": 0, "data": {"qdate": 20261209, "pool": replies[(len(calls) - 1) % len(replies)]}}

    monkeypatch.setattr(em, "em_json", fake)
    monkeypatch.setattr(em, "_now_sh", lambda: datetime(2026, 12, 9, 14, 0, tzinfo=TZ_SH))
    assert len(em.fetch_pool("getTopicZTPool", "fbt:asc", "20261204")) == 5, "往日:三次合并,缺的补回来"
    assert len(calls) == 3
    calls.clear()
    assert len(em.fetch_pool("getTopicZTPool", "fbt:asc", "20261209")) == 3, "今天盘中:只取一次"
    assert len(calls) == 1
    calls.clear()
    monkeypatch.setattr(em, "_now_sh", lambda: datetime(2026, 12, 9, 15, 10, tzinfo=TZ_SH))
    assert len(em.fetch_pool("getTopicZTPool", "fbt:asc", "20261209")) == 5, "今天收盘后:也合并"
    assert len(calls) == 3
