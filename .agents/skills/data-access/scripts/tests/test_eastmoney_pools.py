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


def _row(code: str, **over) -> dict:
    return {"c": code, "n": f"票{code}", "amount": 1e8 + int(code), "ltsz": 5e9 + int(code), "fbt": 92500 + int(code) % 10, "lbt": 93000, "zbc": 0, **over}


@pytest.fixture()
def nodes(monkeypatch):
    """东财几台服务器各存各的一份:`nodes((台号, 名单), …)` 依次由这几台回(回完一圈再从头来),返回问了几次的记录。"""
    monkeypatch.setattr(em, "_now_sh", lambda: datetime(2026, 12, 9, 14, 0, tzinfo=TZ_SH))

    def serve(*replies: tuple) -> list:
        calls: list = []

        def fake(url, params=None, **k):
            server, pool = replies[len(calls) % len(replies)]
            calls.append(server)
            return {"rc": 0, "svr": server, "data": {"qdate": 20261209, "pool": pool}}
        monkeypatch.setattr(em, "em_json", fake)
        return calls
    return serve


PAST, TODAY = "20261204", "20261209"
FULL = [_row("600001"), _row("600002"), _row("600003"), _row("600004")]
# 2026-12-25 实测的样子:行数不变,一只出现两遍、一只不见了,还有一行代码是这只、别的全是另一只的
SCRAMBLED = [FULL[0], FULL[1], FULL[1], {**FULL[0], "c": "000847"}]
# 没有重复、也看不出哪里不对的:600002 的封板时间是别人的
SWAPPED = [FULL[0], *FULL[2:], _row("600002", fbt=94351, lbt=101327, zbc=2)]


def _get(date: str) -> list[dict]:
    return em.fetch_pool("getTopicZTPool", "fbt:asc", date)


def test_past_day_takes_only_rows_two_servers_agree_on(nodes):
    """往日的逐行核对:一行至少两台给得一字不差才收。存坏的那几台,没坏的行照样算数。"""
    calls = nodes((1, FULL), (2, FULL), (3, FULL))
    assert _get(PAST) == FULL and len(calls) == 3, "都一样:三份就够"
    calls = nodes((1, SCRAMBLED), (2, SWAPPED), (3, FULL))
    assert _get(PAST) == FULL and len(calls) == 3, "拼错的行(000847、封板时间是别人的 600002)一行也不进来,先后照东财的排法"
    calls = nodes((1, SWAPPED), (1, SWAPPED), (2, FULL), (3, FULL))
    assert _get(PAST) == FULL and len(calls) == 4, "同一台说两遍不算两台"


def test_past_day_row_only_one_server_has_is_not_taken(nodes):
    """有一台多出一只:再问几次看有没有第二台也这么说,没有就不要。"""
    more = [*FULL, _row("600009")]
    calls = nodes((1, more), *[(i, FULL) for i in range(2, 12)])
    assert _get(PAST) == FULL and len(calls) == em._PAST_DOUBT_READS
    calls = nodes((1, more), (2, FULL), (3, FULL), (4, more))
    assert _get(PAST) == more and len(calls) == 4


def test_past_day_servers_that_never_agree_is_a_miss(nodes):
    calls = nodes(*[(i, [FULL[0], _row("600002", lbt=100000 + i)]) for i in range(20)])
    with pytest.raises(em.PoolScrambled, match="有 1 只几台服务器给的对不上"):
        _get(PAST)
    assert len(calls) == em._PAST_READS_MAX, "不一直问下去"
    calls = nodes((1, SCRAMBLED), (2, SCRAMBLED), (3, FULL), (4, FULL))
    with pytest.raises(em.PoolScrambled, match="600001 和 000847 的名称一样"):
        _get(PAST)
    assert len(calls) == 4, "两台说得一样、可还是乱的:也不要"


def test_past_day_only_one_server_answers(nodes):
    """一直只碰上一台、或者回的里面没写是哪台:多问几次看有没有第二台,没有就按问了几次算,不会永远取不到。"""
    calls = nodes((None, FULL))
    assert _get(PAST) == FULL and len(calls) == em._PAST_DOUBT_READS
    calls = nodes((1, SWAPPED), (1, SWAPPED), (1, SWAPPED), (2, FULL), (3, FULL))
    assert _get(PAST) == FULL and len(calls) == 5, "头三次都是同一台存坏的"


def test_today_is_read_once_in_session_and_three_times_after_the_close(nodes, monkeypatch):
    """当天的各台还在变,不要求一字不差:收盘后取三份并在一起(哪份少了票都补得回来),盘中只取一份、不加倍压上游。"""
    calls = nodes((1, FULL[:3]), (2, FULL))
    assert len(_get(TODAY)) == 3 and len(calls) == 1
    monkeypatch.setattr(em, "_now_sh", lambda: datetime(2026, 12, 9, 15, 10, tzinfo=TZ_SH))
    calls = nodes((1, FULL[:3]), (2, FULL), (3, FULL[1:]))
    assert len(_get(TODAY)) == 4 and len(calls) == 3


def test_today_scrambled_copy_is_thrown_away_whole(nodes):
    """当天的没见过存坏的;真碰上了,看得出来的整份丢掉重取,一直是坏的就当没取到。"""
    calls = nodes((1, SCRAMBLED), (2, FULL))
    assert _get(TODAY) == FULL and len(calls) == 2
    calls = nodes((1, SCRAMBLED))
    with pytest.raises(em.PoolScrambled, match="600002 出现了两遍"):
        _get(TODAY)
    assert len(calls) == em._SCRAMBLED_MAX


def test_stale_servers_give_way_to_the_later_seal(nodes):
    """2026-12-09 好当家:15:00:00 收盘那一下回封,一个机房记上了,另一个停在 14:54:15,两种都有好几台给。
    先碰上停在早一刻的两台也不急着收:有一台说得更晚,就再问几次。"""
    late, early = _row("600467", lbt=150000, zbc=8), _row("600467", lbt=145415, zbc=7)
    calls = nodes((1, [FULL[0], early]), (2, [FULL[0], late]), (3, [FULL[0], early]), (4, [FULL[0], early]), (5, [FULL[0], late]))
    assert _get(PAST) == [FULL[0], late] and len(calls) == 5
    calls = nodes((1, [FULL[0], early]), (2, [FULL[0], late]), *[(i, [FULL[0], early]) for i in range(3, 12)])
    assert _get(PAST) == [FULL[0], early] and len(calls) == em._PAST_DOUBT_READS, "一直只有一台这么说:不要"


@pytest.mark.parametrize("pool, why", [
    ([_row("600001"), _row("600001")], "600001 出现了两遍"),
    ([_row("600001"), _row("600002", n="票600001")], "600001 和 600002 的名称一样"),
    ([_row("600001"), {**_row("600001"), "c": "600002", "n": "乙"}], "600001 和 600002 的成交额一样"),
    ([_row("600001"), _row("600002")], ""),
    ([_row("600001", amount=0), _row("600002", amount=0, ltsz=5e9 + 600001)], ""),       # 还没成交的
    ([{"c": "600001", "amount": 1e8}, {"c": "600002", "amount": 1e8}, {"c": "600003"}], ""),  # 没给流通市值、名称的
    ([], ""),
])
def test_what_counts_as_scrambled(pool, why):
    assert em.scrambled(pool) == why
