"""复盘炸板池：总市值取东财炸板池原文的 tshare，封板率缺一两只写在那一行、不拖累整份。全程不联网。"""
import pytest

from test_registry_sources import _ctx
from sources import limit_pools as LP
from sources import review_broken_pool as pool
from sources import shortline as S

DAY = "2026-12-23"   # 往日：不是最近一个已收盘交易日


def _raw(code, tshare, **kw):
    return {"c": code, "n": f"股{code}", "p": 9650, "ztp": 11030, "zdp": -3.79, "amount": 596304656, "ltsz": 2067110095.0,
            "tshare": tshare, "hs": 27.9, "fbt": 92500, "zbc": 1, "zf": 18.2, "zttj": {"days": 3, "ct": 2}, "hybk": "家居用品", **kw}


@pytest.fixture
def day(monkeypatch):
    """池子走真的行解析（_zb_row），只把取名单、交易日历和同花顺换成替身。"""
    S._MAPPED.clear()
    rows = [_raw("002918", 3945144343.2), _raw("600135", 3585430033.92), _raw("920906", 1130478000.0), _raw("601005", 10281993423.36)]
    state = {"rows": rows, "source": LP.EM, "missing": (), "ths": {"002918": {"limit_up_suc_rate": 0.83}, "600135": {"limit_up_suc_rate": 0.75}}}

    def ths(_day):
        if isinstance(state["ths"], Exception):
            raise state["ths"]
        return state["ths"]

    monkeypatch.setattr(LP, "get", lambda kind, d8: LP.Pool(kind, d8, state["rows"], state["source"], missing_fields=state["missing"]))
    monkeypatch.setattr(LP, "raw_ref_of", lambda *_: "raw/pool.json")
    monkeypatch.setattr(S, "review_day", lambda d: d)
    monkeypatch.setattr(S, "is_settled", lambda _: True)
    monkeypatch.setattr(S, "prev_trade_date", lambda _: "2026-12-22")
    monkeypatch.setattr(S, "zt_pool", lambda _: [{"code": "002918"}])
    monkeypatch.setattr(pool, "_ths_fields", ths)
    yield state
    S._MAPPED.clear()


def _mapped(result):
    return pool.broken_pool_map(result, _ctx(symbol="MARKET", market="CN", source="eastmoney", ep={"id": "cn_review_broken_pool"}))


def test_past_day_has_total_cap_and_missing_rate_stays_on_its_row(day):
    result = pool.broken_pool(DAY)
    rows = {row["code"]: row for row in result["rows"]}
    assert [row["total_cap"] for row in result["rows"]] == [3945144343.2, 3585430033.92, 1130478000.0, 10281993423.36], "往日也有，单位元"
    assert [row["stage"] for row in result["rows"]] == ["chain", "first", "first", "first"]
    assert rows["002918"]["lacks"] == {} and rows["002918"]["year_seal_rate"] == 0.83
    assert rows["920906"]["year_seal_rate"] is None and rows["920906"]["lacks"] == {"year_seal_rate": "同花顺炸板名单不含北交所"}
    assert rows["601005"]["lacks"] == {"year_seal_rate": "同花顺当日炸板名单里没有这只"}
    mapped = _mapped(result)
    assert result["gaps"] == [] and mapped["status"] == "ok", "缺一两只封板率不算没取全：这份就是定稿，不会 30 分钟后重取"
    caps = [e for e in mapped["evidence"] if e["field"] == "review_broken_total_cap"]
    assert len(caps) == 4 and {(e["source"], e["raw_ref"], e["unit"]) for e in caps} == {("eastmoney", "raw/pool.json", "元")}


def test_refetch_without_ths_keeps_total_cap(day):
    before = [row["total_cap"] for row in pool.broken_pool(DAY)["rows"]]
    day["ths"] = RuntimeError("同花顺连不上")
    result = pool.broken_pool(DAY)
    assert [row["total_cap"] for row in result["rows"]] == before, "重取时同花顺没取到，市值不丢"
    assert all(row["lacks"] == {"year_seal_rate": "同花顺当日炸板名单没取到"} for row in result["rows"])
    assert result["gaps"] == ["近一年封板率：同花顺当日炸板名单没取到。"] and _mapped(result)["status"] == "partial", "整列没取到才标部分、过后重取"


def test_one_row_without_cap_is_named_not_zero(day):
    day["rows"] = [_raw("002918", 3945144343.2), _raw("600135", 0)]
    result = pool.broken_pool(DAY)
    assert [row["total_cap"] for row in result["rows"]] == [3945144343.2, None]
    assert result["rows"][1]["lacks"] == {"total_cap": "炸板名单里没有这只的总市值"} and result["gaps"] == []


def test_backup_list_has_no_cap_column(day):
    day.update(rows=[_raw("002918", None, zbc=None, hybk=None)], source=LP.THS, missing=LP.THS_MISSING["zb"])
    result = pool.broken_pool(DAY)
    assert result["rows"][0]["total_cap"] is None and "这一天的炸板名单没有总市值这一列。" in result["gaps"]
    assert _mapped(result)["status"] == "partial"
