"""龙虎榜交易所原文：深交所翻页取全、上交所结构化接口解析，以及东财没取到时 cn_review_dragon 用它顶上。"""
import json

import pytest

from sources import exchange
from sources import review_dragon as RD
from sources._http import capture

CTX = {"script": "t", "symbol": "", "market": "CN", "source": "eastmoney", "endpoint": "cn_review_dragon"}


def szse_page(page, pages, total, rows, day="2026-12-15"):
    return [{"metadata": {"pagecount": pages, "recordcount": total, "pageno": page},
             "data": [{"dqrq": day, "zqdm": code, "zqjc": name, "cjje": amount, "plyy": reason} for code, name, amount, reason in rows]}]


def test_szse_reads_every_page_and_converts_yi_yuan(monkeypatch):
    pages = {1: szse_page(1, 2, 3, [("000158", "常山北明", "48.36", "日价格跌幅偏离值达到-9.98%"),
                                    ("000572", "海马汽车", "9.55", "异常期间价格涨幅偏离值累计达到20.30%")]),
             2: szse_page(2, 2, 3, [("300001", "特锐德", "1,234.50", "日价格振幅达到15.79%")])}
    asked = []

    def fake(url, headers, data=None, timeout=15):
        page = int(url.rsplit("PAGENO=", 1)[1])
        asked.append(page)
        return pages[page], True
    monkeypatch.setattr(exchange, "_szse_json", fake)
    rows, verified = exchange.szse_dragon_list("2026-12-15")
    assert asked == [1, 2] and verified
    assert [r["symbol"] for r in rows] == ["000158", "000572", "300001"]
    assert rows[0]["amount"] == 4836000000.0 and rows[2]["amount"] == 123450000000.0
    assert rows[1]["reason"] == "异常期间价格涨幅偏离值累计达到20.30%" and rows[1]["board"] == "SZ"


def test_szse_short_or_shifted_pages_are_errors_not_a_shorter_list(monkeypatch):
    monkeypatch.setattr(exchange, "_szse_json", lambda url, headers, **kw: (szse_page(1, 1, 3, [("000158", "常山北明", "48.36", "日价格跌幅偏离值达到-9.98%")]), True))
    with pytest.raises(RuntimeError, match="只取到 1 条"):
        exchange.szse_dragon_list("2026-12-15")
    monkeypatch.setattr(exchange, "_szse_json", lambda url, headers, **kw: (szse_page(1, 1, 1, [("000158", "常山北明", "48.36", "x")], day="2026-12-14"), True))
    with pytest.raises(RuntimeError, match="别的交易日"):
        exchange.szse_dragon_list("2026-12-15")


MAIN = {"pageHelp": {"data": [
    {"secCode": "600375", "secAbbr": "汉马科技", "refType": "11", "secTxAmount": "113665857.00", "tradeDate": "20261215"},
    {"secCode": "603307", "secAbbr": "扬州金泉", "refType": "1", "secTxAmount": "274138197.00", "tradeDate": "20261215"},
    {"secCode": "603359", "secAbbr": "*ST东珠", "refType": "Z6", "regionTxAmt": "6871.45", "tradeDate": "20261215"},
    {"secCode": "600001", "secAbbr": "新原因", "refType": "99", "secTxAmount": "100.00", "tradeDate": "20261215"},
]}}
STAR = {"pageHelp": {"data": [
    {"secCode": "688130", "secAbbr": "*ST晶华", "refType": "2", "regionTxAmt": "43.02", "tradeDate": "20261215"},
]}}


def test_sse_rows_get_reason_names_and_yuan_amounts():
    main = exchange.parse_sse_rows("main", MAIN, "20261215", "raw/main.js")
    star = exchange.parse_sse_rows("star", STAR, "20261215")
    assert main[0]["reason"] == "有价格涨跌幅限制的日收盘价格涨幅偏离值达到7%的前五只证券" and main[0]["amount"] == 113665857.0
    assert main[1]["reason"] == "非S证券连续三个交易日内收盘价格涨幅偏离值累计达到20%的证券"
    assert main[2]["amount"] == 68714500.0, "十日榜给的是万元"
    assert main[3]["reason"] == "上交所上榜原因代码 99", "表里没有的代码照实写，不猜"
    assert star[0]["reason"] == "有价格涨跌幅限制的日收盘价格跌幅达到15%的前五只证券" and star[0]["amount"] == 430200.0
    assert exchange.sse_reason("main", "1", "20260701") == "非ST、*ST和S证券连续三个交易日内收盘价格涨幅偏离值累计达到20%的证券", "按当天的规则取原因"
    assert exchange.parse_sse_rows("main", {"pageHelp": {"data": None}}, "20261215") == []
    with pytest.raises(RuntimeError, match="别的交易日"):
        exchange.parse_sse_rows("main", MAIN, "20261214")


def test_sse_reads_main_and_star(monkeypatch):
    class Resp:
        def __init__(self, payload):
            self.text = "cb(" + json.dumps(payload) + ")"

        def raise_for_status(self):
            pass
    monkeypatch.setattr(exchange, "http_get", lambda url, **kw: Resp(MAIN if "queryAllTradeOpenDate" in url else STAR))
    rows, verified = exchange.sse_dragon_list("2026-12-15")
    assert verified and [r["symbol"] for r in rows] == ["600375", "603307", "603359", "600001", "688130"]


def disclosures():
    return [
        {"symbol": "000158", "board": "SZ", "name": "常山北明", "reason": "异常期间价格跌幅偏离值累计达到-20.16%", "amount": 9e9, "_raw": "a"},
        {"symbol": "000158", "board": "SZ", "name": "常山北明", "reason": "日价格跌幅偏离值达到-9.98%", "amount": 4836000000.0, "_raw": "b"},
        {"symbol": "603307", "board": "SH", "name": "扬州金泉", "reason": "非S证券连续三个交易日内收盘价格涨幅偏离值累计达到20%的证券", "amount": 274138197.0, "_raw": "c"},
        {"symbol": "900901", "board": "SH", "name": "B股", "reason": "有价格涨跌幅限制的日换手率达到20%的前五只证券", "amount": 1.0, "_raw": "d"},
    ]


def test_exchange_rows_pick_one_event_and_leave_seats_missing():
    rows = RD.exchange_rows(disclosures())
    assert [r["symbol"] for r in rows] == ["000158", "603307"], "B 股不进；每只一行"
    first = rows[0]
    assert first["span"] == 1 and first["reason"] == "日价格跌幅偏离值达到-9.98%" and first["amount"] == 4836000000.0, "单日榜优先"
    assert rows[1]["span"] == 3
    assert first["pct"] is None and first["seat_complete"] is False
    assert first["total"] == {"buy": None, "sell": None, "net": None, "turnover": None}
    assert first["hot"]["seats"] == [] and first["hot"]["net"] is None and first["institution"]["net"] is None
    assert first["seat_state"] == "none" and all(first[group] == first["hot"] for group in ("quant", "retail", "northbound", "other"))


def test_eastmoney_failure_switches_to_exchange_and_says_so(monkeypatch, tmp_path):
    def broken(kind, day):
        raise RuntimeError("东财龙虎榜total报表暂不可用")
    monkeypatch.setattr(RD, "_report", broken)
    monkeypatch.setattr(exchange, "szse_dragon_list", lambda day: ([d for d in disclosures() if d["board"] == "SZ"], True))
    monkeypatch.setattr(exchange, "sse_dragon_list", lambda day: ([d for d in disclosures() if d["board"] == "SH"], True))
    with capture(str(tmp_path), "eastmoney", "cn_review_dragon") as cap:
        got = RD.review_dragon("2026-12-15")
    assert got["via"] == "exchange" and [r["symbol"] for r in got["rows"]] == ["000158", "603307"]
    assert got["gaps"][0].startswith("2026-12-15 东财龙虎榜没取到，用的深交所、上交所交易公开信息")
    assert "交易所公开信息不含北交所" in got["gaps"]
    assert [(a["source"], a["iface"], a["outcome"]) for a in cap.attempts] == [
        ("em_datacenter", "dragon", "broken"), ("szse", "dragon", "ok"), ("sse", "dragon", "ok")]
    mapped = RD.review_dragon_map(got, CTX)
    assert mapped["status"] == "partial" and mapped["extra"]["via"] == "exchange"
    assert mapped["extra"]["seat_labels_version"] == RD.LABELS_VERSION == 4
    assert {e["field"] for e in mapped["evidence"]} == {"dragon_amount"}, "候补没有净额证据"
    assert {e["source"] for e in mapped["evidence"]} == {"szse", "sse"}
    # 页面「用了候补」那一句：和涨停池等候补同一处（信封 extra.fallback_notes）
    assert mapped["extra"]["fallback_notes"] == [
        "2026-12-15 龙虎榜：东财没取到：东财龙虎榜total报表暂不可用，用的深交所、上交所交易公开信息（只有上榜名单、原因和成交额，不含北交所）"]


def test_eastmoney_empty_but_exchanges_published_says_eastmoney_has_nothing_yet(monkeypatch):
    monkeypatch.setattr(RD, "_report", lambda kind, day: [])
    monkeypatch.setattr(exchange, "szse_dragon_list", lambda day: ([d for d in disclosures() if d["board"] == "SZ"], True))
    monkeypatch.setattr(exchange, "sse_dragon_list", lambda day: ([d for d in disclosures() if d["board"] == "SH"], True))
    mapped = RD.review_dragon_map(RD.review_dragon("2026-12-15"), CTX)
    assert mapped["extra"]["fallback_notes"] == [
        "2026-12-15 龙虎榜：东财还没有这一天的，用的深交所、上交所交易公开信息（只有上榜名单、原因和成交额，不含北交所）"]


def test_eastmoney_rows_carry_the_same_turnover_field(monkeypatch):
    total = {"SECUCODE": "600001.SH", "TRADE_ID": 1, "SECURITY_NAME_ABBR": "样本", "EXPLANATION": "有价格涨跌幅限制的日收盘价格涨幅偏离值达到7%的前五只证券",
             "BILLBOARD_DEAL_AMT": 140, "BILLBOARD_BUY_AMT": 100, "BILLBOARD_SELL_AMT": 40, "BILLBOARD_NET_AMT": 60, "ACCUM_AMOUNT": 123456789.0}
    sz = dict(total, SECUCODE="000001.SZ", TRADE_ID=2)
    monkeypatch.setattr(RD, "_report", lambda kind, day: [total, sz] if kind == "total" else [])
    monkeypatch.setattr(exchange, "dragon_tiger_backup", lambda day: pytest.fail("东财取到了就不碰交易所"))
    got = RD.review_dragon("2026-12-09")
    assert "via" not in got and {r["amount"] for r in got["rows"]} == {123456789.0}
    mapped = RD.review_dragon_map(got, CTX)
    assert "via" not in mapped["extra"] and any(e["field"] == "dragon_amount" and e["source"] == "eastmoney" for e in mapped["evidence"])
    assert "fallback_notes" not in mapped["extra"], "没用候补什么都不写"


def test_nothing_anywhere_is_still_not_available_and_a_broken_backup_is_an_error(monkeypatch):
    monkeypatch.setattr(RD, "_report", lambda kind, day: [])
    monkeypatch.setattr(exchange, "szse_dragon_list", lambda day: ([], True))
    monkeypatch.setattr(exchange, "sse_dragon_list", lambda day: ([], True))
    with pytest.raises(RD.DataNotAvailable):
        RD.review_dragon("2026-12-13")

    def down(day):
        raise RuntimeError("连不上")
    monkeypatch.setattr(exchange, "szse_dragon_list", down)
    with pytest.raises(RuntimeError, match="交易所公开信息也没取到"):
        RD.review_dragon("2026-12-13")


def test_one_exchange_missing_is_a_named_gap(monkeypatch):
    monkeypatch.setattr(RD, "_report", lambda kind, day: (_ for _ in ()).throw(RuntimeError("东财挂了")))
    monkeypatch.setattr(exchange, "szse_dragon_list", lambda day: ([d for d in disclosures() if d["board"] == "SZ"], True))
    monkeypatch.setattr(exchange, "sse_dragon_list", lambda day: ([], True))
    got = RD.review_dragon("2026-12-15")
    assert "上交所这一天还没有交易公开信息" in got["gaps"] and [r["board"] for r in got["rows"]] == ["SZ"]


def test_backup_endpoint_mapper_lists_every_reason_row():
    from sources.mappers_cn import dragon_tiger_backup_map
    result = {"date": "2026-12-15", "rows": disclosures()[:3], "gaps": []}
    mapped = dragon_tiger_backup_map(result, {**CTX, "source": "szse+sse", "endpoint": "exchange_dragon_tiger"})
    assert len(mapped["evidence"]) == 3 and mapped.get("status") is None
    assert all("_raw" not in r for r in mapped["extra"]["rows"])
    empty = dragon_tiger_backup_map({"date": "2026-12-13", "rows": [], "gaps": ["深交所这一天还没有交易公开信息"]}, CTX)
    assert empty["evidence"] == [] and "深交所" in empty["reason"]


# ---------- 当天 18:30 出全之前缺的是还没公布：信封标 not_yet_published，来源健康不算故障 ----------
def at(monkeypatch, day, hm):
    """把 review_dragon 里的「现在」定在某天的某个时刻"""
    from datetime import datetime
    from common import TZ_SH
    moment = datetime.fromisoformat(f"{day}T{hm}:00").replace(tzinfo=TZ_SH)

    class At(datetime):
        @classmethod
        def now(cls, tz=None):
            return moment
    monkeypatch.setattr(RD, "datetime", At)


def test_eastmoney_not_out_yet_before_settle_is_not_yet_published(monkeypatch):
    """收盘后东财数据中心比交易所晚出：东财还没有、先用交易所原文顶上时，18:30 之前缺的（东财那份、还没公布的那一边）都只是还没到点；
    东财出错、交易所没取到，或者过了 18:30 还这样，都照算故障。"""
    monkeypatch.setattr(RD, "_report", lambda kind, day: [])
    monkeypatch.setattr(exchange, "szse_dragon_list", lambda day: ([d for d in disclosures() if d["board"] == "SZ"], True))
    monkeypatch.setattr(exchange, "sse_dragon_list", lambda day: ([], True))
    at(monkeypatch, "2026-12-15", "16:10")
    got = RD.review_dragon("2026-12-15")
    assert got["via"] == "exchange" and "上交所这一天还没有交易公开信息" in got["gaps"] and got.get("not_yet") is True
    mapped = RD.review_dragon_map(got, CTX)
    assert mapped["status"] == "partial" and mapped["extra"]["not_yet_published"] is True
    monkeypatch.setattr(exchange, "sse_dragon_list", lambda day: ([d for d in disclosures() if d["board"] == "SH"], True))
    assert RD.review_dragon("2026-12-15").get("not_yet") is True, "两个交易所都出了、只差东财：还是没到点"

    at(monkeypatch, "2026-12-15", "18:40")
    assert "not_yet" not in RD.review_dragon("2026-12-15"), "过了 18:30 东财还没有就是真缺"

    at(monkeypatch, "2026-12-15", "16:10")
    monkeypatch.setattr(RD, "_report", lambda kind, day: (_ for _ in ()).throw(RuntimeError("东财挂了")))
    assert "not_yet" not in RD.review_dragon("2026-12-15"), "东财出错不是还没到点"

    def down(day):
        raise RuntimeError("连不上")
    monkeypatch.setattr(RD, "_report", lambda kind, day: [])
    monkeypatch.setattr(exchange, "sse_dragon_list", down)
    got = RD.review_dragon("2026-12-15")
    assert "上交所交易公开信息没取到" in got["gaps"] and "not_yet" not in got, "交易所没取到是源站的错"


def test_market_wide_half_board_before_settle_is_not_yet_published(monkeypatch):
    """全市场龙虎榜（em_daily_dragon_tiger）同一条：当天 18:30 之前缺的那一边标 not_yet_published，过了就是真缺。"""
    from datetime import datetime
    from common import TZ_SH
    from sources import mappers
    result = {"date": "2026-12-15", "total_records": 1, "truncated": False, "exchanges": {"SZ": 1},
              "stocks": [{"code": "000001", "name": "样本", "reason": "日涨幅偏离值达到7%", "net_buy_wan": 10.0, "change_pct": 9.98}]}
    ctx = {**CTX, "endpoint": "em_daily_dragon_tiger", "args": {}}
    monkeypatch.setattr(mappers, "_now_sh", lambda: datetime(2026, 12, 15, 17, 0, tzinfo=TZ_SH))
    out = mappers.em_daily_dragon_tiger(result, ctx)
    assert out["status"] == "partial" and [m["reason"] for m in out["missing"]] == ["上交所龙虎榜还没公布"]
    assert out["extra"]["not_yet_published"] is True
    monkeypatch.setattr(mappers, "_now_sh", lambda: datetime(2026, 12, 15, 18, 30, tzinfo=TZ_SH))
    assert "not_yet_published" not in mappers.em_daily_dragon_tiger(result, ctx)["extra"]
    monkeypatch.setattr(mappers, "_now_sh", lambda: datetime(2026, 12, 15, 17, 0, tzinfo=TZ_SH))
    full = {**result, "exchanges": {"SZ": 1, "SH": 2}}
    assert "status" not in mappers.em_daily_dragon_tiger(full, ctx), "两边都出了不缺"
