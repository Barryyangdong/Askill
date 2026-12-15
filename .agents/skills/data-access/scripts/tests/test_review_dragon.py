from datetime import datetime

from common import TZ_SH
from sources.review_dragon import combine_dragon, dragon_gaps


def disclosure(trade_id, reason, buy=100, sell=40):
    return {
        "SECUCODE": "600001.SH", "TRADE_ID": trade_id, "SECURITY_NAME_ABBR": "样本",
        "EXPLANATION": reason, "BILLBOARD_DEAL_AMT": buy + sell,
        "BILLBOARD_BUY_AMT": buy, "BILLBOARD_SELL_AMT": sell, "BILLBOARD_NET_AMT": buy - sell,
    }


def seat(name, code, trade_id, buy, sell, net):
    return {
        "SECUCODE": "600001.SH", "TRADE_ID": trade_id, "OPERATEDEPT_NAME": name,
        "OPERATEDEPT_CODE": code, "BUY": buy, "SELL": sell, "NET": net,
    }


def test_single_day_wins_and_buy_sell_seat_union_keeps_distinct_institutions():
    one = disclosure(100, "日涨幅偏离值达到7%的前5只证券")
    many = disclosure(200, "连续三个交易日内，涨幅偏离值累计达到20%的证券", 1000, 900)
    first = seat("机构专用", "0", "100", 60, 30, 30)
    second = seat("机构专用", "0", "100", 40, 100, -60)
    hot = seat("中国银河证券股份有限公司大连黄河路证券营业部", "1", "100", 41, None, 41)
    buy = [first, second, hot, seat("普通营业部", "2", "100", 5, 2, 3), seat("其他营业部", "3", "100", 2, 1, 1)]
    sell = [first, second, hot, seat("普通营业部", "4", "100", 3, 4, -1), seat("其他营业部", "5", "100", 1, 2, -1)]
    rows = combine_dragon([one, many], buy, sell)
    assert len(rows) == 1
    row = rows[0]
    assert row["span"] == 1 and row["total"]["turnover"] == 140
    assert [x["net"] for x in row["institution"]["seats"]] == [30, -60]
    assert row["institution"]["net"] == -30
    assert row["hot"]["net"] == 41 and row["hot"]["seats"][0]["sell"] == 0


def test_incomplete_seats_are_unknown_and_three_day_disclosure_is_marked():
    row = combine_dragon([disclosure(10, "连续3个交易日累计涨幅")], [], [])[0]
    assert row["span"] == 3
    assert row["hot"]["net"] is None and row["institution"]["net"] is None
    assert row["seat_complete"] is False


def test_only_exchange_specific_a_share_segments_are_included():
    codes = ["600001.SH", "301001.SZ", "920001.BJ", "830001.BJ", "699001.SH", "900901.SH", "300001.SH", "890001.BJ"]
    disclosures = [dict(disclosure(10, "日涨幅偏离值"), SECUCODE=code) for code in codes]
    rows = combine_dragon(disclosures, [], [])
    assert {row["symbol"] for row in rows} == {"600001", "301001", "920001", "830001"}


def board_rows(*codes, seat_complete=True):
    return [{"symbol": code.split(".")[0], "board": code.split(".")[1], "seat_complete": seat_complete} for code in codes]


def test_half_board_names_the_exchange_that_has_not_published():
    """🔴 深交所先出、上交所晚：只有深市（和北交所）的半张榜不能当全天定稿；北交所上榜少，没有不算缺。"""
    late = datetime(2026, 12, 15, 20, 0, tzinfo=TZ_SH)
    assert dragon_gaps("2026-12-15", board_rows("000001.SZ", "920001.BJ"), late) == ["上交所龙虎榜还没公布"]
    assert dragon_gaps("2026-12-15", board_rows("600001.SH"), late) == ["深交所龙虎榜还没公布"]
    assert dragon_gaps("2026-12-15", board_rows("600001.SH", "000001.SZ"), late) == []


def test_short_seat_lists_are_a_gap_only_before_the_board_settles():
    """席位明细比上榜汇总晚（2026-12-09 买方席位 16:56 只有 210 条、17:01 才补齐）；18:30 以后还少于五家就是交易所只披露了这几家
    （2026-11-30 603398 只有三家买方），不再当缺口 —— 否则这一天和含它的 15 日趋势永远进不了复盘数据仓。"""
    rows = board_rows("600001.SH", "000001.SZ", seat_complete=False)
    assert dragon_gaps("2026-12-15", rows, datetime(2026, 12, 15, 17, 0, tzinfo=TZ_SH)) == ["部分股票的买卖席位明细还没公布全"]
    assert dragon_gaps("2026-12-15", rows, datetime(2026, 12, 15, 18, 30, tzinfo=TZ_SH)) == []
    assert dragon_gaps("2026-11-30", rows, datetime(2026, 12, 1, 9, 0, tzinfo=TZ_SH)) == []


def test_review_dragon_reports_missing_shanghai_board(monkeypatch):
    from sources import review_dragon as mod
    sz = dict(disclosure(10, "日涨幅偏离值达到7%的前5只证券"), SECUCODE="000001.SZ")
    seats = [dict(seat(f"营业部{i}", str(i), "10", 1, 1, 0), SECUCODE="000001.SZ") for i in range(5)]
    monkeypatch.setattr(mod, "_report", lambda kind, day: [sz] if kind == "total" else seats)
    got = mod.review_dragon("2026-12-09")
    assert [row["board"] for row in got["rows"]] == ["SZ"]
    assert got["gaps"] == ["上交所龙虎榜还没公布"]
    mapped = mod.review_dragon_map(got, {"script": "t", "symbol": "", "market": "CN", "source": "s", "endpoint": "cn_review_dragon"})
    assert mapped["status"] == "partial" and mapped["missing"][0]["reason"] == "上交所龙虎榜还没公布"
