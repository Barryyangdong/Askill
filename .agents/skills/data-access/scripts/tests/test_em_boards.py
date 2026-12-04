"""东财板块 / 个股候补(em_boards)。

- 转发那一路(data.eastmoney.com/dataapi/bkzj)用 2026-12-04 实测录下的响应(fixtures/em_boards/relay_real_2026-12-04.json)。
- push2 那一路开发机访问不到,用按公开字段排列构造的夹具(fixtures/em_boards/push2_constructed.json),只验证解析和换算,不代表实测过。
"""
import json
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from sources import em_boards as e  # noqa: E402

FX = Path(__file__).resolve().parent / "fixtures" / "em_boards"
RELAY = json.loads((FX / "relay_real_2026-12-04.json").read_text(encoding="utf-8"))
PUSH2 = json.loads((FX / "push2_constructed.json").read_text(encoding="utf-8"))


class Resp:
    def __init__(self, status, body):
        self.status_code = status
        self._body = body

    def json(self):
        return self._body


@pytest.fixture(autouse=True)
def _quiet(monkeypatch):
    monkeypatch.setattr(e, "extracted", lambda ctx, obj, ext="json": "raw/extracted_x.json")
    monkeypatch.setattr(e, "ev", lambda ctx, field, value, unit, period, **kw: {"field": field, "value": value, "unit": unit, "period": period, **kw})


def router(monkeypatch, handler):
    calls = []

    def fake(url, params=None, headers=None, timeout=15, ext=None):
        u = urlparse(url)
        calls.append((u.netloc, u.path, dict(params or {})))
        return handler(u.netloc, u.path, params or {})
    monkeypatch.setattr(e, "em", fake)
    return calls


def push2_down(host, path, params):
    return Resp(502, None)


def test_board_list_falls_back_to_relay_and_scales_pct(monkeypatch):
    def h(host, path, p):
        if host != "data.eastmoney.com":
            return Resp(502, None)
        return Resp(200, RELAY[{"f62": "relay_concept_f62", "f3": "relay_concept_f3", "f124": "relay_concept_f124"}[p["key"]]])
    calls = router(monkeypatch, h)
    r = e.board_list("concept")
    assert r["route"] == "relay" and "502" in r["route_errors"]["push2"]
    first = RELAY["relay_concept_f62"]["data"]["diff"][0]
    b = r["boards"][0]
    pct_raw = next(x["f3"] for x in RELAY["relay_concept_f3"]["data"]["diff"] if x["f12"] == first["f12"])
    assert b["code"] == first["f12"] and b["main_net_yuan"] == first["f62"] and b["pct"] == round(pct_raw / 100, 2) and b["amount_yuan"] is None
    assert r["source_time"].startswith("20261204")
    assert {c[0] for c in calls} == {"push2delay.eastmoney.com", "push2.eastmoney.com", "data.eastmoney.com"}
    m = e.board_list_map(r, {"as_of": "2026-12-04"})
    assert m["status"] == "partial" and m["missing"][0]["record_key"] == "push2" and m["evidence"][0]["period"] == "2026-12-04"


def test_board_list_push2_fields(monkeypatch):
    router(monkeypatch, lambda host, path, p: Resp(200, PUSH2["clist_concept"]))
    r = e.board_list("concept", routes=["push2"])
    assert r["route"] == "push2" and r["route_errors"] == {}
    assert r["boards"][0] == {"code": "BK1130", "name": "时空大数据", "kind": "concept", "pct": -0.65, "main_net_yuan": 3067560832.0, "amount_yuan": 5123456789.0, "up": 12.0, "down": 16.0, "members_est": None}
    assert r["source_time"] == "20261204122324"


def test_board_list_relay_counts(monkeypatch):
    def h(host, path, p):
        if host != "data.eastmoney.com":
            return Resp(502, None)
        if p["key"] in ("f104", "f105", "f106"):
            rows = [{"f12": x["f12"], "f13": 90, "f14": x["f14"], p["key"]: {"f104": 10, "f105": 18, "f106": 1}[p["key"]]} for x in RELAY["relay_concept_f62"]["data"]["diff"]]
            return Resp(200, {"rc": 0, "data": {"total": len(rows), "diff": rows}})
        return Resp(200, RELAY[{"f62": "relay_concept_f62", "f3": "relay_concept_f3", "f124": "relay_concept_f124"}[p["key"]]])
    router(monkeypatch, h)
    r = e.board_list("concept", with_counts=True)
    assert all(b["members_est"] == 29 and b["up"] == 10 and b["down"] == 18 for b in r["boards"])


def test_only_relay_route_skips_push2(monkeypatch):
    calls = router(monkeypatch, lambda host, path, p: Resp(200, RELAY["relay_member_BK1130_f62"]))
    r = e.board_members(["BK1130"], routes=["relay"])
    assert {c[0] for c in calls} == {"data.eastmoney.com"} and r["route"] == "relay"
    b = r["boards"][0]
    assert b["total"] == 29 and len(b["members"]) == 29
    m = b["members"][0]
    assert m["code"] == "600410" and m["mkt"] == 1 and m["price"] is None and m["main_net_yuan"] == 2838037536
    with pytest.raises(ValueError):
        e.board_members(["BK1130"], routes=["push3"])
    with pytest.raises(ValueError):
        e.board_members(["pt01801081"])


def test_relay_over_600_splits_by_market(monkeypatch):
    big = {"rc": 0, "data": {"total": 631, "diff": [{"f12": f"{i:06d}", "f13": 0, "f14": "x", "f62": 1} for i in range(600)]}}
    sh = {"rc": 0, "data": {"total": 227, "diff": [{"f12": f"{600000 + i}", "f13": 1, "f14": "沪", "f62": 2} for i in range(227)]}}
    sz = {"rc": 0, "data": {"total": 404, "diff": [{"f12": f"{i:06d}", "f13": 0, "f14": "深", "f62": 3} for i in range(404)]}}
    calls = router(monkeypatch, lambda host, path, p: Resp(200, {"b:BK1205": big, "b:BK1205+m:1": sh, "b:BK1205+m:0": sz}[p["code"]]))
    r = e.board_members(["BK1205"], routes=["relay"])
    assert [c[2]["code"] for c in calls] == ["b:BK1205", "b:BK1205+m:1", "b:BK1205+m:0"]
    assert r["boards"][0]["total"] == 631 and len(r["boards"][0]["members"]) == 631


def test_members_push2_and_one_board_failing(monkeypatch):
    def h(host, path, p):
        return Resp(200, PUSH2["clist_board_members_BK1130"]) if p["fs"] == "b:BK1130" else Resp(502, None)
    router(monkeypatch, h)
    r = e.board_members(["BK1130", "BK0477"], routes=["push2"])
    a, b = r["boards"]
    assert a["members"][1] == {"code": "002298", "mkt": 0, "name": "中电鑫龙", "price": 12.01, "pct": 3.1, "main_net_yuan": 220660326.0, "float_cap_yuan": 8620000000.0, "total_cap_yuan": 8650000000.0}
    assert "502" in b["error"]
    m = e.board_members_map(r, {"as_of": "2026-12-04"})
    assert m["status"] == "partial" and m["missing"][0]["record_key"] == "BK0477"


def test_pack_keeps_groups_under_cap():
    sizes = [(f"BK{i:04d}", n) for i, n in enumerate([631, 512, 459, 414, 361, 334, 171, 157, 146, 144, 141, 134, 134, 132, 128, 114, 109, 108, 105, 102, 89, 78, 78, 49, 46, 42, 34, 34, 22])]
    groups = e._pack(sizes)
    size = dict(sizes)
    assert sorted(c for g in groups for c in g) == sorted(size)
    assert all(sum(size[c] for c in g) <= e._PACK or len(g) == 1 for g in groups)
    assert len(groups) <= 12


def test_stock_flow_relay_sweeps_industry_groups(monkeypatch):
    # 行业家数用实测的一级行业上涨 / 下跌 / 平盘家数;每组成分用假数据,验证每组都请求了、超 600 的按市场拆
    sizes = {}
    for k in ("f104", "f105", "f106"):
        for x in RELAY[f"relay_industry1_{k}"]["data"]["diff"]:
            sizes[x["f12"]] = sizes.get(x["f12"], 0) + x[k]

    def h(host, path, p):
        if host != "data.eastmoney.com":
            return Resp(502, None)
        if p["code"] == "m:90+s:2":
            return Resp(200, RELAY[f"relay_industry1_{p['key']}"])
        if p["key"] == "f124":
            return Resp(200, {"rc": 0, "data": {"total": 1, "diff": [{"f12": "000001", "f13": 0, "f14": "x", "f124": 1796358233}]}})
        codes = [c[2:] for c in p["code"].split("+")[0].split(",")]
        n = sum(sizes[c] for c in codes)
        rows = [{"f12": f"{abs(hash(c)) % 10**6:06d}", "f13": 1 if i % 2 else 0, "f14": c, "f62": i} for c in codes for i in range(2)]
        return Resp(200, {"rc": 0, "data": {"total": min(n, 600) if "+m:" in p["code"] else n, "diff": rows}})
    calls = router(monkeypatch, h)
    r = e.stock_flow()
    assert r["route"] == "relay" and r["source_time"] == "20261204122353" and "push2" in r["route_errors"]
    asked = [c[2]["code"] for c in calls if c[0] == "data.eastmoney.com" and c[2]["key"] == "f62"]
    flat = {b[2:] for code in asked for b in code.split("+")[0].split(",")}
    assert flat == set(sizes)
    assert r["rows"][0]["super_net_yuan"] is None and r["expected"] == sum(sizes.values())
    m = e.stock_flow_map(r, {"as_of": "2026-12-04"})
    assert m["evidence"][0]["period"] == "2026-12-04"


def test_stock_flow_push2_pages(monkeypatch):
    def h(host, path, p):
        return Resp(200, PUSH2["clist_a_flow_page1" if p["pn"] == "1" else "clist_a_flow_page2"])
    calls = router(monkeypatch, h)
    r = e.stock_flow(routes=["push2"])
    assert [c[2]["pn"] for c in calls] == ["1", "2"] and len(r["rows"]) == 3
    assert r["rows"][0] == {"code": "600410", "mkt": 1, "name": "华胜天成", "main_net_yuan": 2838037536.0, "super_net_yuan": 2700000000.0, "big_net_yuan": 138037536.0}
    assert r["rows"][2]["mkt"] == 0 and r["expected"] == 3


def test_series_push2_shapes_match_tencent(monkeypatch):
    def h(host, path, p):
        if path.endswith("trends2/get"):
            return Resp(200, PUSH2["trends2_BK1130"])
        if path.endswith("kline/get") and "fflow" not in path:
            return Resp(200, PUSH2["kline_BK1130"])
        return Resp(502, None)
    calls = router(monkeypatch, h)
    r = e.board_series(["BK1130"])
    b = r["boards"][0]
    assert b["minute"]["date"] == "2026-12-04" and b["minute"]["prev_close"] == 1234.56
    assert b["minute"]["points"][1] == {"time": "09:31", "price": 1240.02, "volume_cum": 120345 + 98765}   # 板块不带成交额累计
    assert b["kline"]["bars"][-1] == {"date": "2026-12-04", "open": 1234.56, "close": 1226.54, "high": 1245.0, "low": 1220.3, "volume": 2345678.0}
    assert "502" in b["errors"]["fund"]
    assert all(c[2]["secid"] == "90.BK1130" for c in calls)
    assert next(c[2]["fqt"] for c in calls if c[1].endswith("/kline/get") and "fflow" not in c[1]) == "0"
    m = e.board_series_map(r, {"as_of": "2026-12-04"})
    assert m["status"] == "partial" and {x["field"] for x in m["evidence"]} == {"minute_points", "kline_bars"}


def test_series_stock_fund_and_amount(monkeypatch):
    def h(host, path, p):
        if "fflow" in path:
            return Resp(200, PUSH2["fflow_sh600410"])
        if path.endswith("trends2/get"):
            return Resp(200, PUSH2["trends2_BK1130"])
        return Resp(502, None)
    calls = router(monkeypatch, h)
    b = e.board_series(["sh600410"], parts=["fund", "minute"])["boards"][0]
    assert b["fund"]["points"][1] == {"time": "09:32", "main_net_yuan": 116883838.0, "super_net_yuan": 104125717.0, "big_net_yuan": 12758122.0}
    assert b["minute"]["points"][1]["amount_cum"] == 456789012.0 + 345678901.0
    assert {c[2]["secid"] for c in calls} == {"1.600410"}


def test_series_all_failed_raises(monkeypatch):
    router(monkeypatch, push2_down)
    with pytest.raises(ValueError):
        e.board_series(["bj920982"], parts=["kline"])


def test_quotes_batch_units_and_missing(monkeypatch):
    calls = router(monkeypatch, lambda host, path, p: Resp(200, PUSH2["ulist_quotes"]))
    r = e.quotes_batch(["sh600410", "sz000014", "bj920982"])
    assert calls[0][2]["secids"] == "1.600410,0.000014,0.920982"
    q = r["rows"]["sh600410"]
    assert q["price"] == 27.22 and q["limit_down"] == 22.78 and q["quote_time"] == "20261204122353"
    assert r["rows"]["sz000014"]["price"] is None and "bj920982" not in r["rows"]
    m = e.quotes_batch_map(r, {"as_of": "2026-12-04"})
    by = {(x["record_key"], x["field"]): x for x in m["evidence"]}
    assert by[("sh600410", "turnover_amount")]["value"] == pytest.approx(934567.8901) and by[("sh600410", "turnover_amount")]["unit"] == "万元"
    assert by[("sh600410", "float_market_cap")]["value"] == pytest.approx(298.54) and by[("sh600410", "quote_time")]["value"] == "20261204122353"
    assert ("sz000014", "price") not in by and m["status"] == "partial"


def test_auction_open_first_trade(monkeypatch):
    def h(host, path, p):
        return Resp(200, PUSH2["details_sz000066"]) if p["secid"] == "0.000066" else Resp(200, {"rc": 0, "data": {"details": ["09:30:01,10.0,5,0,2"]}})
    router(monkeypatch, h)
    r = e.auction_open(["sz000066", "sh600000"])
    assert r["rows"] == [{"symbol": "sz000066", "time": "09:25:00", "price": 20.6, "volume_lot": 65432.0, "amount_yuan": round(20.6 * 65432 * 100, 2)}]
    assert "09:30:01" in r["errors"]["sh600000"]
    router(monkeypatch, push2_down)
    with pytest.raises(ValueError):
        e.auction_open(["sz000066"])
