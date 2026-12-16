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


def merged(*names, extra=None):
    """把实测录下的单列响应按板块 / 股票代码拼成一次多列请求的样子(转发一次回 key 里列出的全部列,2026-12-15 实测)"""
    rows: dict = {x["f12"]: dict(x) for x in RELAY[names[0]]["data"]["diff"]}   # 行以第一列(排序列)那份为准,其余列往上拼
    for n in names[1:]:
        for x in RELAY[n]["data"]["diff"]:
            if x["f12"] in rows:
                rows[x["f12"]].update(x)
    out = list(rows.values())
    for x in out:
        x.update((extra or {}).get(x["f12"], {}))
    return {"rc": 0, "data": {"total": len(out), "diff": out}}


def test_board_list_relay_first_one_request_all_fields(monkeypatch):
    """网站版服务器上 push2 的 clist 连接几乎全被断开(2026-12-15 线上逐个试过),转发能取到:默认先走转发,一次请求带上全部列,不碰 push2。"""
    first = RELAY["relay_concept_f62"]["data"]["diff"][0]
    stamp = RELAY["relay_concept_f124"]["data"]["diff"][0]["f124"]   # 实测的行情时间
    body = merged("relay_concept_f62", "relay_concept_f3", extra={first["f12"]: {"f6": 5123456789, "f124": stamp}})
    calls = router(monkeypatch, lambda host, path, p: Resp(200, body) if host == "data.eastmoney.com" else Resp(502, None))
    r = e.board_list("concept")
    assert r["route"] == "relay" and r["route_errors"] == {}
    assert [c[0] for c in calls] == ["data.eastmoney.com"], "一类板块一次请求"
    assert calls[0][2]["key"].split(",")[0] == "f62" and {"f3", "f6", "f124"} <= set(calls[0][2]["key"].split(","))
    b = next(x for x in r["boards"] if x["code"] == first["f12"])
    pct_raw = next(x["f3"] for x in RELAY["relay_concept_f3"]["data"]["diff"] if x["f12"] == first["f12"])
    assert b["main_net_yuan"] == first["f62"] and b["pct"] == round(pct_raw / 100, 2) and b["amount_yuan"] == 5123456789
    assert r["source_time"].startswith("20261204")
    m = e.board_list_map(r, {"as_of": "2026-12-04"})
    assert m.get("status") in (None, "ok") and m["evidence"][0]["period"] == "2026-12-04"


def test_board_list_relay_down_falls_back_to_push2(monkeypatch):
    def h(host, path, p):
        return Resp(502, None) if host == "data.eastmoney.com" else Resp(200, PUSH2["clist_concept"])
    calls = router(monkeypatch, h)
    r = e.board_list("concept")
    assert r["route"] == "push2" and "502" in r["route_errors"]["relay"]
    assert calls[0][0] == "data.eastmoney.com" and calls[1][0] != "data.eastmoney.com", "先转发、后 push2"
    m = e.board_list_map(r, {"as_of": "2026-12-04"})
    assert m["status"] == "partial" and m["missing"][0]["record_key"] == "relay"


def test_board_list_push2_fields(monkeypatch):
    router(monkeypatch, lambda host, path, p: Resp(200, PUSH2["clist_concept"]))
    r = e.board_list("concept", routes=["push2"])
    assert r["route"] == "push2" and r["route_errors"] == {}
    assert r["boards"][0] == {"code": "BK1130", "name": "时空大数据", "kind": "concept", "pct": -0.65, "main_net_yuan": 3067560832.0, "amount_yuan": 5123456789.0, "up": 12.0, "down": 16.0, "members_est": None}
    assert r["source_time"] == "20261204122324"


def test_board_list_relay_counts(monkeypatch):
    counts = {x["f12"]: {"f104": 10, "f105": 18, "f106": 1} for x in RELAY["relay_concept_f62"]["data"]["diff"]}
    body = merged("relay_concept_f62", "relay_concept_f3", "relay_concept_f124", extra=counts)
    calls = router(monkeypatch, lambda host, path, p: Resp(200, body) if host == "data.eastmoney.com" else Resp(502, None))
    r = e.board_list("concept", with_counts=True)
    assert all(b["members_est"] == 29 and b["up"] == 10 and b["down"] == 18 for b in r["boards"])
    assert len(calls) == 1, "家数和别的列同一次请求带回来"
    assert all(b["members_est"] is None for b in e.board_list("concept")["boards"]), "不要家数时不估"


def test_only_relay_route_skips_push2(monkeypatch):
    # 转发不认 fltt:价格、涨跌幅乘了 100(2026-12-15 实测同一只 push2 给 24.59 / 5.63,转发给 2459 / 563),市值原样
    body = merged("relay_member_BK1130_f62", extra={"600410": {"f2": 1234, "f3": -563, "f20": 11285219470, "f21": 10140232865}})
    calls = router(monkeypatch, lambda host, path, p: Resp(200, body))
    r = e.board_members(["BK1130"], routes=["relay"])
    assert {c[0] for c in calls} == {"data.eastmoney.com"} and r["route"] == "relay"
    assert calls[0][2]["key"].split(",")[0] == "f62" and {"f2", "f3", "f20", "f21"} <= set(calls[0][2]["key"].split(","))
    b = r["boards"][0]
    assert b["total"] == 29 and len(b["members"]) == 29
    m = b["members"][0]
    assert m == {"code": "600410", "mkt": 1, "name": m["name"], "price": 12.34, "pct": -5.63, "main_net_yuan": 2838037536,
                 "float_cap_yuan": 10140232865, "total_cap_yuan": 11285219470}
    assert b["members"][1]["price"] is None, "源站没给的列留空,不当 0"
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
            assert p["key"] == "f104,f105,f106", "行业家数一次请求"
            return Resp(200, merged("relay_industry1_f104", "relay_industry1_f105", "relay_industry1_f106"))
        assert p["key"].split(",")[0] == "f62" and {"f66", "f72", "f124"} <= set(p["key"].split(","))
        codes = [c[2:] for c in p["code"].split("+")[0].split(",")]
        n = sum(sizes[c] for c in codes)
        rows = [{"f12": f"{abs(hash(c)) % 10**6:06d}", "f13": 1 if i % 2 else 0, "f14": c, "f62": i, "f66": 2 * i, "f72": -i,
                 "f124": 1796358233 if i else 1796350000} for c in codes for i in range(2)]
        return Resp(200, {"rc": 0, "data": {"total": min(n, 600) if "+m:" in p["code"] else n, "diff": rows}})
    calls = router(monkeypatch, h)
    r = e.stock_flow()
    assert r["route"] == "relay" and r["source_time"] == "20261204122353" and r["route_errors"] == {}
    assert {c[0] for c in calls} == {"data.eastmoney.com"}, "转发取到了就不碰 push2"
    asked = [c[2]["code"] for c in calls if c[2]["code"] != "m:90+s:2"]
    flat = {b[2:] for code in asked for b in code.split("+")[0].split(",")}
    assert flat == set(sizes)
    row = next(x for x in r["rows"] if x["main_net_yuan"] == 1)
    assert (row["super_net_yuan"], row["big_net_yuan"]) == (2, -1) and r["expected"] == sum(sizes.values())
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


REAL = json.loads((FX / "trends2_real_2026-12-16.json").read_text(encoding="utf-8"))


def test_stock_minute_carries_em_avg_and_lot_volumes(monkeypatch):
    """个股分时带东财自己算的均价 f58(和腾讯按累计成交额 ÷ 累计股数算的逐分钟一致);成交量是手,科创板也是"""
    router(monkeypatch, lambda host, path, p: Resp(200, REAL["trends2_" + ("sh688981" if p["secid"] == "1.688981" else "bj920118")]))
    m = e.board_series(["sh688981"], parts=["minute"])["boards"][0]["minute"]
    assert m["date"] == "2026-12-16" and m["prev_close"] == 121.16
    assert [x["time"] for x in m["points"]] == ["09:30", "09:31", "11:30", "13:01", "15:00"], "没有 13:00、没有 15:00 之后的盘后"
    assert m["points"][0] == {"time": "09:30", "price": 120.0, "volume_cum": 991.0, "amount_cum": 11893080.0, "avg": 120.0}
    assert m["points"][1]["avg"] == 120.552   # 腾讯同一分钟:61041214 ÷ 506347 股 = 120.552
    bj = e.board_series(["bj920118"], parts=["minute"])["boards"][0]["minute"]["points"]
    assert bj[0]["volume_cum"] == 0 and bj[0]["avg"] == 15.92, "还没成交时东财也给均价(= 昨收),用不用由上层按成交量判断"
    assert bj[-1]["avg"] == 15.786
    # 板块指数不带成交额、均价
    router(monkeypatch, lambda host, path, p: Resp(200, PUSH2["trends2_BK1130"]))
    assert "avg" not in e.board_series(["BK1130"], parts=["minute"])["boards"][0]["minute"]["points"][0]


def test_series_no_data_is_not_a_source_failure(monkeypatch):
    """源站回得好好的、只是没有这只的序列:原因以 DataNotAvailable 开头;要的全是这样时整个抛 DataNotAvailable,夹着别的错仍是 ValueError"""
    from sources._http import DataNotAvailable
    empty = {"rc": 0, "data": {"preClose": 1.0, "trends": [], "klines": []}}
    router(monkeypatch, lambda host, path, p: Resp(200, empty))
    with pytest.raises(DataNotAvailable, match="^分时是空的$"):
        e.board_series(["sz000005"], parts=["minute", "fund"])
    router(monkeypatch, lambda host, path, p: Resp(200, empty) if path.endswith("trends2/get") else Resp(502, None))
    with pytest.raises(ValueError, match="HTTP 502"):
        e.board_series(["sz000005"], parts=["minute", "fund"])
    router(monkeypatch, lambda host, path, p: Resp(200, empty) if path.endswith("trends2/get") else Resp(200, PUSH2["fflow_sh600410"]))
    b = e.board_series(["sz000005"], parts=["minute", "fund"])["boards"][0]
    assert b["errors"] == {"minute": "DataNotAvailable: 分时是空的"} and b["fund"]["points"]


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
