"""每日复盘的几个端点:涨跌分布 / 主要指数中长线 / 全市场两融 / 新浪板块资金流(东财板块资金流的备源)。全程不联网。

重点测备源路径 —— 东财 push2 / push2his 被风控时整段断连(10-09 实测),复盘页靠这些备源才不空。
"""
from __future__ import annotations

import pandas as pd
import pytest
from datetime import datetime

from test_registry_sources import _ctx
from sources import eastmoney, mappers, mappers_cn, sina
from sources import astock_ported, baostock_src, market_breadth_history, tencent


def _mctx(ep_id: str, **kw):
    return _ctx(symbol="MARKET", market="CN", ep={"id": ep_id}, **kw)


def _boom(*_a, **_k):
    raise ConnectionError("Remote end closed connection without response")


@pytest.fixture(autouse=True)
def _backup_sources_offline(monkeypatch):
    """东财连不上时的备源(腾讯按交易所统计的家数、新浪北交所现数、新浪指数日线)默认也当连不上:全程不联网;要测备源的用例自己再造。"""
    monkeypatch.setattr(tencent, "tencent_market_counts", _boom)
    monkeypatch.setattr(sina, "sina_bse_breadth", _boom)
    monkeypatch.setattr(sina, "sina_index_daily", _boom)


def test_ranking_needs_consistent_provider_closing_timestamps():
    close = int(datetime(2026, 10, 9, 15, 0, tzinfo=eastmoney.TZ_SH).timestamp())
    assert eastmoney._common_close_day([{"f124": close}, {"f124": close + 2}]) == "2026-10-09"
    for bad in [None, close - 2, close + 86400]:
        assert not eastmoney._common_close_day([{"f124": close}, {"f124": bad}])


def test_historical_breadth_bins_and_sample(monkeypatch):
    day = "2026-10-09"
    samples = [
        ("sh", "600001", 10.1, 10, 80), ("sz", "300001", 9, 10, 50), ("bj", "920001", 8, 8, 3),
        ("sh", "900001", 11, 10, 99), ("sh", "600003", 11, 10, 0), ("sz", "000001", 6, 0, 70),
    ]
    frame = pd.DataFrame(samples, columns=["market", "code", "close", "prev_close", "amount"])
    frame["date"] = day
    monkeypatch.setattr(astock_ported, "tdx_daily_package", lambda date: frame)
    result = market_breadth_history.historical_breadth(day)
    counts = {b["key"]: b["count"] for b in result["buckets"] if b["count"]}
    assert counts == {1: 1, -10: 1, 0: 1}
    mapped = mappers.em_market_breadth_map(result, _mctx("cn_market_breadth_history"))
    assert {ev["source"] for ev in mapped["evidence"]} == {"tdx"}
    assert {ev["period"] for ev in mapped["evidence"]} == {day}
    assert sum(r["amount"] for r in result["exchanges"]) == 133
    frame["date"] = "2026-10-08"
    with pytest.raises(market_breadth_history.DataNotAvailable, match="日期不一致"):
        market_breadth_history.historical_breadth(day)


def test_historical_distribution_uses_only_matching_complete_close_capture(tmp_path, monkeypatch):
    import json
    raw = tmp_path / "raw"
    raw.mkdir()
    day = "2026-10-09"
    def sample(stamp, qdate, bins):
        path = raw / f"eastmoney_push2ex_push2_ulist__20261009T{stamp}_12_123a.json"
        path.write_text(json.dumps({"data": {"qdate": qdate, "fenbu": [{str(k): 2} for k in bins]}}))
        return path
    sample("145959111111", 20261009, range(-11,12))
    sample("180000000000", 20261008, range(-11,12))
    sample("163000000000", 20261009, range(-9,10))
    assert not market_breadth_history.archived_distribution(day, tmp_path)
    path = sample("150100222222", 20261009, range(-11,12))
    def no_package(date):
        raise ValueError("日包暂缺")
    monkeypatch.setattr(astock_ported, "tdx_daily_package", no_package)
    result = market_breadth_history.historical_breadth(day, tmp_path)
    assert len(result["buckets"]) == 23
    assert all(r["_raw"] == "raw/" + path.name for r in result["buckets"])
    assert result["exchanges"] == []
    assert mappers.em_market_breadth_map(result, _mctx("cn_market_breadth_history"))["extra"]["distribution_scope"] == "ex_st"

    # 同一天两种来源都有:分布用盘后包,和三所家数同一范围(含 ST)
    frame = pd.DataFrame([("sh", "600001", 10.1, 10, 80), ("sz", "000004", 9.5, 10, 50), ("bj", "920001", 8, 8, 3)],
                         columns=["market", "code", "close", "prev_close", "amount"])
    frame["date"] = day
    monkeypatch.setattr(astock_ported, "tdx_daily_package", lambda date: frame)
    both = market_breadth_history.historical_breadth(day, tmp_path)
    assert len(both["buckets"]) == 21 and {b["source"] for b in both["buckets"]} == {"tdx"}
    mapped = mappers.em_market_breadth_map(both, _mctx("cn_market_breadth_history"))
    assert mapped["extra"]["distribution_scope"] == "all"
    up, down = (sum(b["count"] for b in both["buckets"] if b["key"] * side > 0) for side in (1, -1))
    assert (up, down) == tuple(sum(x[key] for x in both["exchanges"]) for key in ("up", "down")) == (1, 1), "分布相加 = 页头家数"


def test_before_package_publication_capture_closing_distribution_for_return_visit(tmp_path, monkeypatch):
    import common
    import json
    from sources._http import record_raw

    class AtClose(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2026, 10, 9, 15, 30, tzinfo=tz)

    def no_package(date):
        raise ValueError("盘后包尚未发布")

    def provider(*args, **kwargs):
        data = {"data": {"qdate": 20261009, "fenbu": [{str(k): 4} for k in range(-11, 12)]}}
        record_raw(json.dumps(data).encode())
        return data

    monkeypatch.setattr(common, "datetime", AtClose)
    monkeypatch.setattr(market_breadth_history, "datetime", AtClose)
    monkeypatch.setattr(astock_ported, "tdx_daily_package", no_package)
    monkeypatch.setattr(eastmoney, "em_json", provider)
    result = market_breadth_history.historical_breadth("2026-10-09", tmp_path)
    assert len(result["buckets"]) == 23
    mapped = mappers.em_market_breadth_map(result, _mctx("cn_market_breadth_history"))
    assert mapped["status"] == "partial" and mapped["extra"]["not_yet_published"] is True, "当天 17 点前盘后包还没发布:不算故障"
    monkeypatch.setattr(eastmoney, "em_json", _boom)
    assert market_breadth_history.historical_breadth("2026-10-09", tmp_path)["buckets"] == result["buckets"]

    class AfterPublish(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2026, 10, 9, 17, 30, tzinfo=tz)

    monkeypatch.setattr(common, "datetime", AfterPublish)
    monkeypatch.setattr(market_breadth_history, "datetime", AfterPublish)
    late = market_breadth_history.historical_breadth("2026-10-09", tmp_path)
    mapped = mappers.em_market_breadth_map(late, _mctx("cn_market_breadth_history"))
    assert mapped["status"] == "partial" and "not_yet_published" not in mapped["extra"], "17 点后还没取到盘后包就是真缺"


# ---------- 涨跌分布 ----------
_FENBU = {"data": {"qdate": 20261009, "fenbu": [{"11": 38, "-11": 6, "10": 12, "3": 400, "-3": 380, "0": 90, "1": 700, "-1": 650, "99": 1, "x": 2}]}}


def test_breadth_labels_and_exchange_counts(monkeypatch):
    monkeypatch.setattr(eastmoney, "em_json", lambda *_a, **_k: _FENBU)
    monkeypatch.setattr(eastmoney, "_push2_json", lambda *_a, **_k: {"data": {"diff": [
        {"f12": "000001", "f104": 1200, "f105": 1000, "f106": 80, "f6": 6.4e11},
        {"f12": "399106", "f104": 1500, "f105": 1300, "f106": 90, "f6": 7.3e11},
        {"f12": "899050", "f104": 150, "f105": "-", "f106": 10, "f6": 1.1e10}]}})
    r = eastmoney.market_breadth()
    assert r["date"] == "2026-10-09"
    labels = {b["key"]: b["label"] for b in r["buckets"]}
    assert labels[11] == "涨停" and labels[-11] == "跌停" and labels[10] == "涨超 9%(未涨停)"
    assert labels[3] == "涨 2~3%" and labels[-3] == "跌 2~3%" and labels[1] == "涨 0~1%" and labels[0] == "平盘"
    assert 99 not in labels, "越界档位不收"
    assert [b["key"] for b in r["buckets"]] == sorted(labels, reverse=True), "从涨停排到跌停"
    bj = next(x for x in r["exchanges"] if x["market"] == "BJ")
    assert bj["down"] is None, "上游缺值是 '-',要留空不能当 0"
    out = mappers.em_market_breadth_map(r, _mctx("em_market_breadth"))
    assert "status" not in out and out["missing"] == [], "全拿到时不标部分"
    assert "fallback_notes" not in out["extra"], "东财取到了就不写候补"
    assert not any(e["field"] == "market_down_count" and e["record_key"] == "exchange|BJ" for e in out["evidence"])
    assert out["extra"]["bucket_total"] == 38 + 6 + 12 + 400 + 380 + 90 + 700 + 650


def test_breadth_falls_back_to_tencent_amount_when_push2_refused(monkeypatch):
    """东财三所连不上、家数的两个备源也连不上:只剩腾讯的成交额,家数如实记缺。"""
    monkeypatch.setattr(eastmoney, "em_json", lambda *_a, **_k: _FENBU)
    monkeypatch.setattr(eastmoney, "_push2_json", _boom)
    monkeypatch.setattr(tencent, "tencent_quotes", lambda codes: {c: {"amount_wan": 1000.0 * (i + 1), "quote_time": "20261009133000"} for i, c in enumerate(codes)})
    r = eastmoney.market_breadth()
    assert [x["source"] for x in r["exchanges"]] == ["tencent"] * 3
    assert r["exchanges"][0]["amount"] == 1000.0 * 1e4, "腾讯给的是万元"
    assert all(x["up"] is None for x in r["exchanges"]), "家数没取到,不能编"
    out = mappers.em_market_breadth_map(r, _mctx("em_market_breadth"))
    assert out["status"] == "partial" and "东财三所家数没取到" in out["degraded"]
    assert out["extra"]["fallback_notes"] == ["三所涨跌家数与成交额:东财没取到(ConnectionError),成交额用腾讯"], "只写真用上的候补"
    assert not any(e["field"] == "market_up_count" for e in out["evidence"])
    amt = [e for e in out["evidence"] if e["field"] == "market_turnover_amount"]
    assert len(amt) == 3 and all(e["source"] == "tencent" for e in amt)
    reasons = " ".join(m["reason"] for m in out["missing"])
    assert "沪市家数腾讯也没取到" in reasons and "深市家数腾讯也没取到" in reasons and "北交所家数新浪也没取到" in reasons


def _tx_counts(sh=1000.0, sz=2000.0):
    """腾讯按交易所统计的家数;sh、sz 是同一行里的成交额(万元),和下面指数行情的对得上才算同一天的。"""
    return lambda: {"SH": {"up": 631, "flat": 50, "down": 1678, "total": 2359, "amount_wan": sh, "_raw": "raw/rank"},
                    "SZ": {"up": 801, "flat": 68, "down": 2072, "total": 2941, "amount_wan": sz, "_raw": "raw/rank"}}


def test_breadth_counts_from_tencent_and_sina_when_push2_refused(monkeypatch):
    """东财三所连不上(服务器出口被拦):沪深家数和三所成交额取腾讯、北交所家数取新浪,齐了就不算缺。"""
    monkeypatch.setattr(eastmoney, "em_json", lambda *_a, **_k: _FENBU)
    monkeypatch.setattr(eastmoney, "_push2_json", _boom)
    monkeypatch.setattr(tencent, "tencent_quotes", lambda codes: {c: {"amount_wan": 1000.0 * (i + 1), "quote_time": "20261009150003"} for i, c in enumerate(codes)})
    monkeypatch.setattr(tencent, "tencent_market_counts", _tx_counts())
    monkeypatch.setattr(sina, "sina_bse_breadth", lambda: {"up": 97, "down": 245, "flat": 17, "total": 359, "last_tick": "15:30:02", "_raw": "raw/sina"})
    monkeypatch.setattr(eastmoney, "_sina_session", lambda tick: ("2026-10-09", "2026-10-09" if tick >= "15:00:00" else ""))
    r = eastmoney.market_breadth()
    by = {x["market"]: x for x in r["exchanges"]}
    assert (by["SH"]["up"], by["SH"]["down"], by["SH"]["flat"]) == (631, 1678, 50)
    assert (by["BJ"]["up"], by["BJ"]["down"], by["BJ"]["flat"]) == (97, 245, 17)
    assert [by[m]["source"] for m in ("SH", "SZ", "BJ")] == ["tencent", "tencent", "sina"]
    assert all(by[m]["source_close_date"] == "2026-10-09" for m in by), "家数和成交额都说收盘了、同一天"
    out = mappers.em_market_breadth_map(r, _mctx("em_market_breadth"))
    assert "status" not in out and out["missing"] == [], "备源齐了就不报缺口(健康检查不再记连续失败)"
    assert "腾讯" in out["degraded"] and "新浪" in out["degraded"]
    assert out["extra"]["fallback_notes"] == [
        "三所涨跌家数与成交额:东财没取到(ConnectionError),沪市、深市家数用腾讯,北交所家数用新浪(平盘含停牌),成交额用腾讯"
    ], "状态是 ok 时 degraded 不进信封,页面靠这句写明用了候补"
    ev = {(e["record_key"], e["field"]): e for e in out["evidence"]}
    sh_up, sh_amt = ev[("exchange|SH", "market_up_count")], ev[("exchange|SH", "market_turnover_amount")]
    assert sh_up["source"] == "tencent" and sh_up["raw_ref"] == "raw/rank" and "含停牌" in sh_up["note"]
    assert sh_amt["source"] == "tencent" and sh_amt["value"] == 1000.0 * 1e4 and "成交额(腾讯" in sh_amt["note"] and "停牌" not in sh_amt["note"]
    assert ev[("exchange|BJ", "market_flat_count")]["source"] == "sina"
    assert out["extra"]["exchange_close_dates"] == {"SH": "2026-10-09", "SZ": "2026-10-09", "BJ": "2026-10-09"}


def test_breadth_backup_counts_from_another_day_or_intraday_are_not_closing(monkeypatch):
    """腾讯的家数没有日期:同一行的成交额和指数行情对不上(停在上一个交易日收盘)就不当今天的用;盘中的家数不算收盘快照。"""
    monkeypatch.setattr(eastmoney, "em_json", lambda *_a, **_k: _FENBU)
    monkeypatch.setattr(eastmoney, "_push2_json", _boom)
    monkeypatch.setattr(tencent, "tencent_quotes", lambda codes: {c: {"amount_wan": 500.0, "quote_time": "20261009103000"} for c in codes})
    monkeypatch.setattr(tencent, "tencent_market_counts", _tx_counts(4900.0, 510.0))
    monkeypatch.setattr(sina, "sina_bse_breadth", lambda: {"up": 1, "down": 2, "flat": 3, "total": 6, "last_tick": "10:29:58", "_raw": None})
    monkeypatch.setattr(eastmoney, "_sina_session", lambda tick: ("2026-10-09", ""))
    r = eastmoney.market_breadth()
    by = {x["market"]: x for x in r["exchanges"]}
    assert by["SH"]["up"] is None and by["SH"]["amount"] == 500.0 * 1e4, "隔天的家数不拿,成交额照用"
    assert by["SZ"]["up"] == 801 and by["SZ"]["source_close_date"] == ""
    assert by["BJ"]["up"] == 1 and by["BJ"]["source_close_date"] == "", "盘中不是收盘快照"
    out = mappers.em_market_breadth_map(r, _mctx("em_market_breadth"))
    assert out["status"] == "partial" and [m["reason"] for m in out["missing"]] == ["沪市家数腾讯给的不是此刻的(同一行的成交额 0 亿,指数行情 0 亿),先不用"]
    # 指数行情停在上一个交易日、而分布已经是今天的:也不用。指数行情没取到:没法核对,不用
    monkeypatch.setattr(tencent, "tencent_market_counts", _tx_counts(500.0, 500.0))
    monkeypatch.setattr(tencent, "tencent_quotes", lambda codes: {c: {"amount_wan": 500.0, "quote_time": "20261008150003"} for c in codes})
    assert [n for n in eastmoney.market_breadth()["notes"]] == ["沪市家数腾讯还是 2026-10-08 的,不当 2026-10-09 的用", "深市家数腾讯还是 2026-10-08 的,不当 2026-10-09 的用"]
    monkeypatch.setattr(tencent, "tencent_quotes", _boom)
    assert sum("核对不了是哪一天的" in n for n in eastmoney.market_breadth()["notes"]) == 2
    # 还没成交:涨跌都是 0 的那份不当「全部平盘」;交易日历查不到时写明是日期核对不了
    monkeypatch.setattr(tencent, "tencent_quotes", lambda codes: {c: {"amount_wan": 500.0, "quote_time": "20261009092500"} for c in codes})
    monkeypatch.setattr(tencent, "tencent_market_counts", lambda: {m: {"up": 0, "flat": 2359, "down": 0, "total": 2359, "amount_wan": 500.0, "_raw": None} for m in ("SH", "SZ")})

    def no_calendar(tick):
        raise RuntimeError("calendar down")

    monkeypatch.setattr(eastmoney, "_sina_session", no_calendar)
    r = eastmoney.market_breadth()
    assert all(x["up"] is None for x in r["exchanges"])
    assert any("可能还没开盘" in n for n in r["notes"]) and any("核对不了日期" in n for n in r["notes"])


def test_breadth_takes_date_from_tencent_when_distribution_also_missing(monkeypatch):
    monkeypatch.setattr(eastmoney, "em_json", _boom)
    monkeypatch.setattr(eastmoney, "_push2_json", _boom)
    monkeypatch.setattr(tencent, "tencent_quotes", lambda codes: {c: {"amount_wan": 1.0, "quote_time": "20260930150003"} for c in codes})
    r = eastmoney.market_breadth()
    assert r["buckets"] == [] and r["date"] == "2026-09-30", "节假日里腾讯成交时间停在上一个交易日,日期跟着它"
    out = mappers.em_market_breadth_map(r, _mctx("em_market_breadth"))
    assert out["status"] == "partial" and all(e["period"] == "2026-09-30" for e in out["evidence"])


def test_breadth_blank_exchanges_and_zero_amount_are_missing_not_values(monkeypatch):
    """东财三所全是「-」(盘前)不算取到、要报缺口;腾讯缺字段读成 0 的成交额不写「0 亿」;都没给日期时按交易所日历标。"""
    from sources import astock_defaults
    monkeypatch.setattr(eastmoney, "em_json", _boom)
    monkeypatch.setattr(eastmoney, "_push2_json", lambda *_a, **_k: {"data": {"diff": [
        {"f12": c, "f104": "-", "f105": "-", "f106": "-", "f6": "-"} for c in ("000001", "399106", "899050")]}})
    with pytest.raises(RuntimeError, match="都没取到"):
        eastmoney.market_breadth()
    monkeypatch.setattr(eastmoney, "_push2_json", lambda *_a, **_k: {"data": {"diff": [
        {"f12": "000001", "f104": 1200, "f105": 1000, "f106": 80, "f6": 6.4e11},
        {"f12": "399106", "f104": "-", "f105": "-", "f106": "-", "f6": "-"}]}})
    monkeypatch.setattr(astock_defaults, "latest_trading_day", lambda after_hour: "2026-09-30")
    r = eastmoney.market_breadth()
    assert [x["market"] for x in r["exchanges"]] == ["SH"] and r["date"] == "2026-09-30", "没有数据日时按交易所日历,不标本机今天"
    out = mappers.em_market_breadth_map(r, _mctx("em_market_breadth"))
    assert out["status"] == "partial" and any("空值" in m["reason"] for m in out["missing"])
    monkeypatch.setattr(eastmoney, "_push2_json", _boom)
    monkeypatch.setattr(tencent, "tencent_quotes", lambda codes: {c: {"amount_wan": 0.0 if c == "sz399106" else 500.0, "quote_time": "20261009100000"} for c in codes})
    r = eastmoney.market_breadth()
    assert {x["market"] for x in r["exchanges"]} == {"SH", "BJ"}, "成交额读成 0 的那家当没取到"


def test_breadth_raises_when_everything_missing(monkeypatch):
    monkeypatch.setattr(eastmoney, "em_json", _boom)
    monkeypatch.setattr(eastmoney, "_push2_json", _boom)
    monkeypatch.setattr(tencent, "tencent_quotes", _boom)
    with pytest.raises(RuntimeError, match="都没取到"):
        eastmoney.market_breadth()


# ---------- 主要指数中长线 ----------
def _days(n: int, start="2025-07-01"):
    return [d.strftime("%Y-%m-%d") for d in pd.bdate_range(start, periods=n)]


def _tx_frame(n: int, base=3000.0):
    ds = _days(n)
    return pd.DataFrame({"date": ds, "close": [base + i for i in range(n)]})


def test_trend_prefers_tencent_and_uses_sina_for_bse(monkeypatch):
    seen = []
    monkeypatch.setattr(astock_ported, "tencent_kline", lambda code, **_k: seen.append(code) or _tx_frame(300))
    ds = _days(300)
    em_calls, sina_calls = [], []

    def fake_daily(secid, days):
        em_calls.append(secid)
        return [{"date": d, "close": 1000.0 + i, "amount": 1e11 + i, "_raw": None} for i, d in enumerate(ds[-days:])]

    monkeypatch.setattr(eastmoney, "_index_daily", fake_daily)
    monkeypatch.setattr(sina, "sina_index_daily", lambda symbol, count: sina_calls.append((symbol, count)) or
                        [{"date": d, "close": 800.0 + i, "_raw": None} for i, d in enumerate(ds[-count:])])
    r = eastmoney.market_index_trend(300)
    assert "sz899050" not in seen and "bj899050" not in seen, "北证50 腾讯没有历史,不该去腾讯取"
    src = {it["code"]: it["source"] for it in r["indices"]}
    assert src["899050"] == "sina" and src["000001"] == "tencent" and len(src) == 8
    assert sina_calls == [("bj899050", 300)], "新浪只用于北证50(腾讯都取到了)"
    assert em_calls == ["1.000001", "0.399106"], "东财只剩两市成交额"
    out = mappers.em_market_trend_map(r, _mctx("em_market_trend"))
    bse = next(e for e in out["evidence"] if e["record_key"] == "index|899050" and e["field"] == "index_close")
    assert bse["source"] == "sina" and "新浪日线" in bse["note"]
    assert r["fallback_notes"] == [] and "fallback_notes" not in out["extra"], "各条都是主来源取到的,不写候补"
    # 新浪也取不到:北证50 再试东财
    monkeypatch.setattr(sina, "sina_index_daily", _boom)
    em_calls.clear()
    r = eastmoney.market_index_trend(300)
    assert {it["code"]: it["source"] for it in r["indices"]}["899050"] == "eastmoney" and em_calls[0] == "0.899050"
    assert r["fallback_notes"] == ["北证50日线:新浪 ConnectionError,改用东财"]
    assert mappers.em_market_trend_map(r, _mctx("em_market_trend"))["extra"]["fallback_notes"] == r["fallback_notes"]
    assert len(r["amount_rows"]) == 130 and r["amount_rows"][-1]["source"] == "eastmoney"
    assert r["amount_rows"][-1]["total"] == r["amount_rows"][-1]["sh"] + r["amount_rows"][-1]["sz"]
    assert r["failed"] == []


class _FakeBs:
    def __init__(self):
        self.codes = []

    def query_history_k_data_plus(self, code, fields, **_k):
        self.codes.append(code)
        return code


def test_trend_amount_falls_back_to_baostock_and_single_index_failure_is_partial(monkeypatch):
    def tx(code, **_k):
        if code == "sz399006":
            raise ConnectionError("tx down")
        return _tx_frame(300)

    monkeypatch.setattr(astock_ported, "tencent_kline", tx)
    monkeypatch.setattr(eastmoney, "_index_daily", _boom)
    monkeypatch.setattr(eastmoney, "_index_daily_tx", _boom)
    fake = _FakeBs()

    class _Sess:
        def __enter__(self):
            return fake

        def __exit__(self, *a):
            return False

    monkeypatch.setattr(baostock_src, "bs_session", lambda: _Sess())
    ds = _days(300)[-130:]
    monkeypatch.setattr(baostock_src, "_rs_rows", lambda code: [{"date": d, "amount": str(8e11 if code == "sh.000001" else 9e11)} for d in ds] + [{"date": "x", "amount": ""}])
    r = eastmoney.market_index_trend(300)
    names = {f["name"] for f in r["failed"]}
    assert names == {"创业板指", "北证50"}, names
    assert fake.codes == ["sh.000001", "sz.399106"]
    assert len(r["amount_rows"]) == 130 and {x["source"] for x in r["amount_rows"]} == {"baostock"}
    assert r["amount_rows"][0]["total"] == 8e11 + 9e11
    out = mappers.em_market_trend_map(r, _mctx("em_market_trend"))
    assert out["status"] == "partial"
    assert sum(1 for e in out["evidence"] if e["field"] == "market_amount_total") == 60, "只放近 60 天"
    ma20 = next(e for e in out["evidence"] if e["field"] == "market_amount_ma20")
    assert ma20["value"] == round(1.7e12) and ma20["source"] == "baostock"
    assert "收盘前还没收完" not in ma20["note"], "最后一天不是今天,就不该说没收完"
    assert {m["field"] for m in out["missing"]} == {"index_close"}
    assert out["extra"]["fallback_notes"] == ["沪深两市成交额:东财 ConnectionError、腾讯 ConnectionError,改用baostock"], \
        "没取到的两条指数是缺(另报),不算用了候补"


# 腾讯 newfqkline 的真实返回(2026-12-24 收盘后取,只留最后三根):第 9 个数是成交额(万元)
_TX_DAY = {
    "sh000001": [["2026-12-22", "0", "0", "0", "0", "0", {}, "0", "64418740.53", "0.00", "0.00"],
                 ["2026-12-23", "3592.74", "3578.63", "3606.91", "3568.37", "395535632.00", {}, "0.81", "59152982.10", "0.00", "0.00"],
                 ["2026-12-24", "3578.35", "3583.72", "3586.27", "3568.09", "380765575.00", {}, "0.78", "54036917.88", "0.00", "0.00"]],
    "sz399106": [["2026-12-22", "0", "0", "0", "0", "0", {}, "0", "78982633.51", "0.00", "0.00"],
                 ["2026-12-23", "2026.47", "1993.24", "2034.66", "1988.20", "522800972.00", {}, "2.11", "71948747.39", "0.00", "0.00"],
                 ["2026-12-24", "1999.77", "2003.45", "2017.07", "1993.56", "475444573.00", {}, "1.92", "65790113.49", "0.00", "0.00"]]}


def _amounts_via_tencent(monkeypatch, tx_day=None, bs=_boom):
    """指数到 12-24;东财连不上;腾讯给真实片段"""
    tx_day = tx_day or _TX_DAY
    ds = [d.strftime("%Y-%m-%d") for d in pd.bdate_range(end="2026-12-24", periods=300)]
    monkeypatch.setattr(astock_ported, "tencent_kline", lambda *_a, **_k: pd.DataFrame({"date": ds, "close": [3000.0 + i for i in range(300)]}))
    monkeypatch.setattr(sina, "sina_index_daily", lambda *_a, **_k: [{"date": d, "close": 800.0, "_raw": None} for d in ds])
    monkeypatch.setattr(eastmoney, "_index_daily", _boom)
    monkeypatch.setattr(baostock_src, "bs_session", bs)
    asked = []

    def call(_path, param):
        code = param.split(",")[0]
        asked.append(param)
        return {code: {"day": tx_day[code]}}, "https://web.ifzq.gtimg.cn"

    monkeypatch.setattr(astock_ported, "_tencent_kline_call", call)
    return asked


def test_trend_amount_uses_tencent_when_eastmoney_is_down(monkeypatch):
    """东财连不上、baostock 傍晚才有当天的数:腾讯收盘后就有,数和 baostock 一致(12-24 = 11982.70 亿)"""
    asked = _amounts_via_tencent(monkeypatch)
    r = eastmoney.market_index_trend(300)
    assert asked == ["sh000001,day,,,130,", "sz399106,day,,,130,"], "同一批指数:上证指数 + 深证综指"
    last = r["amount_rows"][-1]
    assert last["date"] == "2026-12-24" and last["source"] == "tencent"
    # baostock 同一天:沪 540369178834.80、深 657901134930.566(元)
    assert abs(last["sh"] - 540369178834.80) < 100 and abs(last["sz"] - 657901134930.566) < 100
    assert [round(x["total"] / 1e8, 2) for x in r["amount_rows"]] == [14340.14, 13110.17, 11982.7]
    assert r["fallback_notes"] == ["沪深两市成交额:东财 ConnectionError,改用腾讯"]
    out = mappers.em_market_trend_map(r, _mctx("em_market_trend"))
    amount = [e for e in out["evidence"] if e["field"] == "market_amount_total"][-1]
    assert amount["period"] == "2026-12-24" and amount["source"] == "tencent"
    assert not out.get("missing") and out.get("status") != "partial"
    asked.clear()
    eastmoney.market_index_trend(300, end="20261223")
    assert asked[0] == "sh000001,day,,2026-12-23,140,", "看往日:取到那天为止"


def test_trend_amount_behind_index_is_reported_and_newest_source_wins(monkeypatch):
    """都没有当天的:用最新的那份,缺口写明、整份算不齐;不拿截到前一天的冒充当天"""
    _amounts_via_tencent(monkeypatch, {k: v[:-1] for k, v in _TX_DAY.items()})
    r = eastmoney.market_index_trend(300)
    assert r["amount_rows"][-1]["date"] == "2026-12-23"
    out = mappers.em_market_trend_map(r, _mctx("em_market_trend"))
    assert out["status"] == "partial"
    assert out["missing"] == [{"field": "market_amount_total", "period": "2026-12-24", "reason": "两市成交额截到 2026-12-23,2026-12-24 的还没取到"}]
    # 今天那根成交额还是 0(开盘前):不当 0 用
    _amounts_via_tencent(monkeypatch, {k: [*v[:-1], [*v[-1][:8], "0.00", "0", "0"]] for k, v in _TX_DAY.items()})
    assert eastmoney.market_index_trend(300)["amount_rows"][-1]["date"] == "2026-12-23"
    # 东财能连但只到前一天:接着问腾讯
    _amounts_via_tencent(monkeypatch)
    monkeypatch.setattr(eastmoney, "_index_daily", lambda *_a: [{"date": "2026-12-23", "close": 1.0, "amount": 1e12, "_raw": None}])
    r = eastmoney.market_index_trend(300)
    assert r["amount_rows"][-1]["source"] == "tencent" and r["fallback_notes"] == ["沪深两市成交额:东财只到 2026-12-23,改用腾讯"]
    # 腾讯换了行格式:当没取到,不猜
    _amounts_via_tencent(monkeypatch, {k: [x[:6] for x in v] for k, v in _TX_DAY.items()})
    assert eastmoney.market_index_trend(300)["amount_rows"] == []


def test_trend_amount_prior_averages_exclude_todays_partial_bar(monkeypatch):
    ds = _days(70)
    rows = [{"date": d, "sh": 1e12, "sz": 1e12, "total": 2e12, "source": "eastmoney"} for d in ds[:-1]]
    rows.append({"date": ds[-1], "sh": 4e11, "sz": 4e11, "total": 8e11, "source": "eastmoney"})  # 今天盘中,只有半天的量
    r = {"indices": [], "amount_rows": rows, "failed": []}
    monkeypatch.setattr(mappers, "today_str", lambda: ds[-1])
    from datetime import datetime
    from common import TZ_SH
    monkeypatch.setattr(mappers, "_now_sh", lambda: datetime(2026, 10, 9, 10, 30, tzinfo=TZ_SH))
    ev = {e["field"]: e for e in mappers.em_market_trend_map(r, _mctx("em_market_trend"))["evidence"] if e["field"].startswith("market_amount_ma")}
    assert ev["market_amount_ma20"]["value"] == round((19 * 2e12 + 8e11) / 20), "原来那组仍含今天"
    assert ev["market_amount_ma20_prior"]["value"] == round(2e12) and ev["market_amount_ma60_prior"]["value"] == round(2e12)
    assert ev["market_amount_ma20_prior"]["period"] == ds[-2] and "不含今天" in ev["market_amount_ma20_prior"]["note"]
    # 今天已经收盘(15:05 以后):最后一根收完了,不给 prior、也不写「还没收完」
    monkeypatch.setattr(mappers, "_now_sh", lambda: datetime(2026, 10, 9, 15, 30, tzinfo=TZ_SH))
    after = {e["field"]: e for e in mappers.em_market_trend_map(r, _mctx("em_market_trend"))["evidence"] if e["field"].startswith("market_amount_ma")}
    assert "market_amount_ma20_prior" not in after and "还没收完" not in after["market_amount_ma20"]["note"]
    # 最后一根不是今天:不给 prior(那组均值本来就全是收完的日子)
    monkeypatch.setattr(mappers, "_now_sh", lambda: datetime(2026, 10, 9, 10, 30, tzinfo=TZ_SH))
    monkeypatch.setattr(mappers, "today_str", lambda: "2099-01-01")
    fields = {e["field"] for e in mappers.em_market_trend_map(r, _mctx("em_market_trend"))["evidence"]}
    assert "market_amount_ma20_prior" not in fields and "market_amount_ma20" in fields


def test_trend_amount_missing_on_all_sources_is_reported_once(monkeypatch):
    monkeypatch.setattr(astock_ported, "tencent_kline", lambda *_a, **_k: _tx_frame(300))
    monkeypatch.setattr(eastmoney, "_index_daily", _boom)

    monkeypatch.setattr(eastmoney, "_index_daily_tx", _boom)

    def no_session():
        raise RuntimeError("baostock 登录失败")

    monkeypatch.setattr(baostock_src, "bs_session", no_session)
    r = eastmoney.market_index_trend(300)
    out = mappers.em_market_trend_map(r, _mctx("em_market_trend"))
    amount_missing = [m for m in out["missing"] if m["field"] == "market_amount_total"]
    assert len(amount_missing) == 1 and "baostock" in amount_missing[0]["reason"]
    assert not any(e["field"].startswith("market_amount") for e in out["evidence"])


def test_trend_raises_when_no_index_at_all(monkeypatch):
    monkeypatch.setattr(astock_ported, "tencent_kline", _boom)
    monkeypatch.setattr(eastmoney, "_index_daily", _boom)
    with pytest.raises(RuntimeError, match="一条都没取到"):
        eastmoney.market_index_trend(300)
    with pytest.raises(ValueError):
        eastmoney.market_index_trend(10)


def test_trend_map_formulas():
    ds = _days(300, start="2025-08-01")
    closes = [3000.0 + i for i in range(300)]
    closes[100] = 5000.0  # 250 日窗口里的最高点
    rows = [{"date": d, "close": c, "_raw": None} for d, c in zip(ds, closes)]
    out = mappers.em_market_trend_map({"indices": [{"code": "000001", "name": "上证指数", "rows": rows, "source": "tencent"}], "amount_rows": [], "failed": []},
                                      _mctx("em_market_trend"))
    got = {e["field"]: e for e in out["evidence"]}
    last = closes[-1]
    assert got["index_close"]["value"] == last
    assert got["index_return_5d"]["value"] == round((last / closes[-6] - 1) * 100, 2)
    assert got["index_return_250d"]["value"] == round((last / closes[-251] - 1) * 100, 2)
    assert got["index_ma20"]["value"] == round(sum(closes[-20:]) / 20, 2)
    assert got["index_high_250d"]["value"] == 5000.0 and ds[100] in got["index_high_250d"]["note"]
    assert got["index_off_high_250d_pct"]["value"] == round((last / 5000.0 - 1) * 100, 2)
    prev = [(d, c) for d, c in zip(ds, closes) if d[:4] < ds[-1][:4]][-1]
    assert got["index_return_ytd"]["value"] == round((last / prev[1] - 1) * 100, 2) and prev[0] in got["index_return_ytd"]["note"]
    assert got["index_close"]["source"] == "tencent"
    assert out["status"] == "partial", "成交额没有就是部分"


def test_trend_map_short_history_skips_long_windows():
    rows = [{"date": d, "close": 100.0 + i, "_raw": None} for i, d in enumerate(_days(30))]
    out = mappers.em_market_trend_map({"indices": [{"code": "899050", "name": "北证50", "rows": rows, "source": "eastmoney"}],
                                       "amount_rows": [], "failed": []}, _mctx("em_market_trend"))
    fields = {e["field"] for e in out["evidence"]}
    assert "index_return_20d" in fields and "index_ma20" in fields
    assert not fields & {"index_return_60d", "index_ma60", "index_ma250", "index_high_250d", "index_return_250d"}, "历史不够就不算,不拿短窗口冒充"


# ---------- 全市场两融 ----------
def test_margin_history_and_map(monkeypatch):
    rows = [{"DIM_DATE": f"2026-10-0{d} 00:00:00", "RZRQYE": 2.5e12 + d, "RZYE": 2.48e12, "RQYE": 2e10, "RZMRE": 1.5e11, "RZJME": -3e9 + d, "RZYEZB": 2.4}
            for d in (8, 7, 6)]
    seen = {}
    monkeypatch.setattr(eastmoney, "_dc_strict", lambda name, flt, **k: seen.update(name=name, **k) or rows)
    r = eastmoney.market_margin_history(5)
    assert seen["name"] == "RPTA_RZRQ_LSHJ" and seen["page_size"] == 5
    assert r[0]["date"] == "2026-10-08"
    out = mappers.em_market_margin_map(r, _mctx("em_market_margin"))
    bal = [e for e in out["evidence"] if e["field"] == "market_margin_balance"]
    assert [e["period"] for e in bal] == ["2026-10-06", "2026-10-07", "2026-10-08"]
    latest = {e["field"]: e for e in out["evidence"] if e["record_key"] == "margin|latest"}
    assert set(latest) == {"market_financing_balance", "market_short_balance", "market_financing_buy", "market_financing_float_pct"}
    assert all(e["period"] == "2026-10-08" for e in latest.values())
    with pytest.raises(ValueError):
        eastmoney.market_margin_history(1)
    assert mappers.em_market_margin_map([], _mctx("em_market_margin"))["status"] == "failed"


# ---------- 新浪备源 ----------
class _Resp:
    def __init__(self, text):
        self.text = text


def test_sina_board_flow_converts_fractions(monkeypatch):
    payload = '[{"category":"new_dzxx","name":"电子信息","avg_changeratio":"0.0123","netamount":"1500000000","inamount":"9e9","outamount":"7.5e9","ratioamount":"0.05",' \
              '"ts_name":"某股","ts_changeratio":"0.1"},{"category":"x"}]'
    monkeypatch.setattr(sina, "http_get", lambda *_a, **_k: _Resp(payload))
    r = sina.sina_board_flow("industry")
    assert len(r["rows"]) == 1
    row = r["rows"][0]
    assert row["change_pct"] == 1.23 and row["net_ratio"] == 5.0 and row["leader_pct"] == 10.0, "新浪给小数,要乘 100"
    out = mappers_cn.sina_board_flow_map(r, _mctx("sina_board_flow"))
    fields = {e["field"] for e in out["evidence"]}
    assert fields == {"board_net_sina", "board_inflow_sina", "board_outflow_sina", "board_change_pct_sina", "board_net_ratio_sina"}
    assert all("不是东财主力净额" in e["note"] for e in out["evidence"])
    with pytest.raises(ValueError):
        sina.sina_board_flow("area")


# ---------- 打板池明细不被截断 ----------
def test_zt_pool_keeps_all_rows_by_default_and_flags_truncation():
    rows = [{"code": f"{600000 + i}", "name": f"股{i}", "pct": 10.0, "limit_days": 1, "seal_fund": 1e8, "break_times": 0, "turnover": 5.0,
             "price": 11.39, "amount": 6.4e7, "float_cap": 1.19e10} for i in range(260)]
    out = mappers.em_zt_pools(rows, _mctx("em_zt_pool", args={"date": "20261009"}))
    assert len({e.get("record_key") for e in out["evidence"] if e.get("record_key")}) == 260, "火热的日子涨停两三百只,默认要放全"
    assert "status" not in out
    # 那一天的价格 / 成交额 / 流通市值跟池子一起给 —— 页面不再另拉实时行情补(看上一个交易日时那是今天的价)
    one = {e["field"]: (e["value"], e["unit"]) for e in out["evidence"] if e.get("record_key") == "600000"}
    assert one["pool_price"] == (11.39, "元") and one["pool_amount"] == (6.4e7, "元") and one["pool_float_cap"] == (1.19e10, "元")
    cut = mappers.em_zt_pools(rows, _mctx("em_zt_pool", args={"date": "20261009", "limit": 100}))
    assert cut["status"] == "partial" and "只放了前 100 只" in cut["missing"][0]["reason"]


def test_trend_end_cuts_bars_after_review_day(monkeypatch):
    """盘中看上一个交易日:end 之后那根(今天没收完的)不能算进「当日 / 5 日涨跌」,成交额也一样截。"""
    asked = []
    monkeypatch.setattr(astock_ported, "tencent_kline", lambda code, count=0, **_k: asked.append(count) or _tx_frame(count))
    ds = _days(320)

    def fake_daily(secid, days):
        return [{"date": d, "close": 1000.0 + i, "amount": 1e11 + i, "_raw": None} for i, d in enumerate(ds[:days])]

    monkeypatch.setattr(eastmoney, "_index_daily", fake_daily)
    cut = _days(310)[-2]  # 腾讯那份的倒数第二天
    r = eastmoney.market_index_trend(300, end=cut.replace("-", ""))
    assert asked and set(asked) == {310}, "截掉几根要多取几根,250 日窗口才凑得满"
    for it in r["indices"]:
        assert it["rows"][-1]["date"] <= cut, it["code"]
    sh = next(it for it in r["indices"] if it["code"] == "000001")
    assert sh["rows"][-1]["date"] == cut and len(sh["rows"]) == 309
    assert r["amount_rows"] and all(a["date"] <= cut for a in r["amount_rows"])
    out = mappers.em_market_trend_map(r, _mctx("em_market_trend"))
    close = next(e for e in out["evidence"] if e["record_key"] == "index|000001" and e["field"] == "index_close")
    assert close["period"] == cut and close["value"] == 3000.0 + 308
    # 不传 end:原样用到最新一根
    asked.clear()
    r2 = eastmoney.market_index_trend(300)
    assert set(asked) == {300}
    assert next(it for it in r2["indices"] if it["code"] == "000001")["rows"][-1]["date"] == _days(300)[-1]
    with pytest.raises(ValueError, match="end"):
        eastmoney.market_index_trend(300, end="2026/10/08")


# ---------- 开盘前到 09:35:当天的家数还没出,信封标 not_yet_published,来源健康不算故障 ----------
def _at_beijing(monkeypatch, hm):
    h, m = map(int, hm.split(":"))
    monkeypatch.setattr(eastmoney, "_now_sh", lambda: datetime(2026, 10, 9, h, m, tzinfo=eastmoney.TZ_SH))


def test_breadth_backup_not_out_yet_before_the_open_is_not_yet_published(monkeypatch):
    """开盘前候补源还停在上一个交易日、还没有成交:当天的数还没出。照样是 partial(页面照样写缺),只是标 not_yet_published、
    不算源站故障(集合竞价时盯盘每 30 秒取一次,不标的话每天早上都会冒出「取数连续失败」);过了 09:35 还这样、真没取到、
    或者分布也没取到,照算故障。"""
    monkeypatch.setattr(eastmoney, "em_json", lambda *_a, **_k: _FENBU)
    monkeypatch.setattr(eastmoney, "_push2_json", _boom)
    monkeypatch.setattr(tencent, "tencent_quotes", lambda codes: {c: {"amount_wan": 0.0, "quote_time": "20261009092000"} for c in codes})
    monkeypatch.setattr(tencent, "tencent_market_counts", _tx_counts())
    monkeypatch.setattr(sina, "sina_bse_breadth", lambda: {"up": 0, "down": 0, "flat": 359, "total": 359, "last_tick": "09:20:00", "_raw": None})
    monkeypatch.setattr(eastmoney, "_sina_session", lambda tick: ("2026-10-09", ""))
    _at_beijing(monkeypatch, "09:20")
    r = eastmoney.market_breadth()
    assert r.get("not_yet") is True and len(r["notes"]) == 3, r["notes"]
    out = mappers.em_market_breadth_map(r, _mctx("em_market_breadth"))
    assert out["status"] == "partial" and len(out["missing"]) == 3 and out["extra"]["not_yet_published"] is True

    _at_beijing(monkeypatch, "09:35")
    r = eastmoney.market_breadth()
    assert "not_yet" not in r
    assert "not_yet_published" not in mappers.em_market_breadth_map(r, _mctx("em_market_breadth"))["extra"], "过了 09:35 还停在上一天就是真缺"

    _at_beijing(monkeypatch, "09:20")
    monkeypatch.setattr(sina, "sina_bse_breadth", _boom)
    r = eastmoney.market_breadth()
    assert any("北交所家数新浪也没取到" in n for n in r["notes"]) and "not_yet" not in r, "真没取到的不算还没出"

    monkeypatch.setattr(sina, "sina_bse_breadth", lambda: {"up": 0, "down": 0, "flat": 359, "total": 359, "last_tick": "09:20:00", "_raw": None})
    monkeypatch.setattr(eastmoney, "em_json", lambda *_a, **_k: {"data": {"qdate": 20261009, "fenbu": []}})
    monkeypatch.setattr(tencent, "tencent_quotes", lambda codes: {c: {"amount_wan": 500.0, "quote_time": "20261009092500"} for c in codes})
    r = eastmoney.market_breadth()
    assert "not_yet" not in r, "分布也没取到:不只是家数还没出"
    out = mappers.em_market_breadth_map(r, _mctx("em_market_breadth"))
    assert any(m["reason"] == "涨跌分布没取到" for m in out["missing"]) and "not_yet_published" not in out["extra"]


def test_breadth_eastmoney_blank_before_the_open_is_not_yet_published(monkeypatch):
    """东财能连时也一样:开盘前三所家数与成交额是空值(上游给 '-'),是还没出,不是源站坏了。"""
    monkeypatch.setattr(eastmoney, "em_json", lambda *_a, **_k: _FENBU)
    monkeypatch.setattr(eastmoney, "_push2_json", lambda *_a, **_k: {"data": {"diff": [
        {"f12": code, "f104": "-", "f105": "-", "f106": "-", "f6": "-"} for code in ("000001", "399106", "899050")]}})
    _at_beijing(monkeypatch, "09:16")
    r = eastmoney.market_breadth()
    assert r["exchanges"] == [] and r.get("not_yet") is True
    out = mappers.em_market_breadth_map(r, _mctx("em_market_breadth"))
    assert out["status"] == "partial" and out["extra"]["not_yet_published"] is True
    _at_beijing(monkeypatch, "10:00")
    assert "not_yet" not in eastmoney.market_breadth(), "盘中还是空值就是真缺"
