"""腾讯日 K 缺今天那根时:用报价补上 / 认出停牌 / 补不了就写明没取全。价位、时刻是 2026-12-28 收盘后粤宏远Ａ、天融信的真实读数。"""
import json
import sys
from datetime import datetime
from pathlib import Path

import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import fetch_endpoint  # noqa: E402
from sources import tx_kline as T  # noqa: E402

TODAY = "2026-12-28"
BARS = [("2026-12-24", 7.31, 7.4), ("2026-12-25", 7.3, 7.2)]


def _frame(symbol="sz000573", kind="qfq", bars=BARS):
    return pd.DataFrame([{"code": symbol, "adjust": kind or "none", "date": d, "open": o, "high": 7.6, "low": 7.0, "close": c, "volume": 100.0,
                          "source": "tencent", "source_url": "kline", "fetched_at": "x"} for d, o, c in bars])


def _quote(symbol="sz000573", **over):
    return {symbol: {"open": 7.2, "high": 7.65, "low": 7.03, "price": 7.28, "last_close": 7.2, "volume_lot": 1668915.0, "quote_time": "20261228161448", **over}}


@pytest.fixture
def net(monkeypatch):
    """假的源站:日 K 给什么、报价给什么、几点钟;asked 记下问过几次报价。"""
    state = {"frame": _frame(), "quote": _quote(), "now": datetime(2026, 12, 28, 16, 29, tzinfo=T._BJ), "asked": 0}

    def kline(code, **kw):
        if isinstance(state["frame"], Exception):
            raise state["frame"]
        return state["frame"]

    def quotes(codes, **kw):
        state["asked"] += 1
        if isinstance(state["quote"], Exception):
            raise state["quote"]
        return state["quote"]

    monkeypatch.setattr(T.astock_ported, "tencent_kline", kline)
    monkeypatch.setattr(T.tencent, "tencent_quotes", quotes)
    monkeypatch.setattr(T, "_now", lambda: state["now"])
    return state


def _run(tmp_path, args, symbol="000573"):
    return fetch_endpoint.run_request("tx_kline", symbol, json.dumps(args), str(tmp_path))


def test_missing_today_is_filled_from_the_quote(net, tmp_path):
    res = _run(tmp_path, {"start": "2026-12-22", "end": TODAY})
    assert res["status"] == "ok" and not res["missing"]
    assert res["extra"]["today_bar"] == "filled"
    assert res["extra"]["close_series"][-1] == {"date": TODAY, "open": 7.2, "high": 7.65, "low": 7.03, "close": 7.28}
    close = next(e for e in res["evidence"] if e["field"] == "kline_close_qfq")
    assert (close["value"], close["period"]) == (7.28, TODAY) and "16:14 的报价补的" in close["note"]
    volume = next(e for e in res["evidence"] if e["field"] == "kline_volume")
    assert (volume["value"], volume["unit"]) == (1668915.0, "手")


def test_only_today_asked_and_nothing_yet_still_gives_the_bar(net, tmp_path):
    """天融信 12-28 当天登顶:区间只有今天,腾讯一根都没有,原来就成了「没取到」。"""
    net["frame"] = RuntimeError("腾讯 K 线 sz002212 在所给区间内 0 根")
    net["quote"] = _quote("sz002212", open=9.32, high=9.32, low=9.32, price=9.32, last_close=8.47)
    res = _run(tmp_path, {"start": TODAY, "end": TODAY}, "002212")
    assert res["status"] == "ok" and [b["close"] for b in res["extra"]["close_series"]] == [9.32]


@pytest.mark.parametrize("quote", [_quote(volume_lot=0.0), _quote(quote_time="20261225161418")])
def test_no_trade_today_is_not_a_gap(net, tmp_path, quote):
    net["quote"] = quote
    res = _run(tmp_path, {"start": "2026-12-22", "end": TODAY})
    assert res["status"] == "ok" and res["extra"]["today_bar"] == "halted"
    assert res["extra"]["close_series"][-1]["date"] == "2026-12-25"
    net["frame"] = RuntimeError("腾讯 K 线 sz000573 在所给区间内 0 根")
    none = _run(tmp_path, {"start": TODAY, "end": TODAY})
    assert none["status"] == "failed" and none["extra"]["fail_kind"] == "not_available", "停牌不是源站坏了"


def test_ex_dividend_day_is_not_glued_onto_old_prices(net, tmp_path):
    """今天除权:昨收和上一根对不上,前面那些前复权的价还没跟着换。不复权的没有这个问题,照补。"""
    net["quote"] = _quote(last_close=6.9)
    res = _run(tmp_path, {"start": "2026-12-22", "end": TODAY})
    assert res["status"] == "partial" and res["extra"]["today_bar"] == "late" and res["extra"]["not_yet_published"] is True
    assert res["missing"][0]["period"] == TODAY and res["extra"]["close_series"][-1]["date"] == "2026-12-25"
    net["frame"] = _frame(kind="")
    assert _run(tmp_path, {"start": "2026-12-22", "end": TODAY, "adjust": ""})["extra"]["today_bar"] == "filled"
    net["frame"] = _frame(kind="hfq")
    net["quote"] = _quote()
    assert _run(tmp_path, {"start": "2026-12-22", "end": TODAY, "adjust": "hfq"})["extra"]["today_bar"] == "late", "后复权的价位和报价不是一回事"


@pytest.mark.parametrize("quote", [ConnectionError("断了"), {}, _quote(high=None)])
def test_quote_not_answering_leaves_it_incomplete(net, tmp_path, quote):
    net["quote"] = quote
    res = _run(tmp_path, {"start": "2026-12-22", "end": TODAY})
    assert res["status"] == "partial" and res["extra"]["today_bar"] == "unknown" and "not_yet_published" not in res["extra"]
    net["frame"] = RuntimeError("腾讯 K 线 sz000573 在所给区间内 0 根")
    assert _run(tmp_path, {"start": TODAY, "end": TODAY})["status"] == "failed"


@pytest.mark.parametrize("now,args", [
    (datetime(2026, 12, 28, 9, 20, tzinfo=T._BJ), {"start": "2026-12-22", "end": TODAY}),     # 还没开盘
    (datetime(2026, 12, 27, 16, 0, tzinfo=T._BJ), {"count": 5}),                              # 周日
    (datetime(2026, 12, 28, 16, 29, tzinfo=T._BJ), {"start": "2026-12-22", "end": "2026-12-25"}),  # 没要今天
    (datetime(2026, 12, 28, 16, 29, tzinfo=T._BJ), {"count": 5, "period": "week"}),
])
def test_quote_is_asked_only_when_today_should_be_there(net, tmp_path, now, args):
    net["now"] = now
    res = _run(tmp_path, args)
    assert res["status"] == "ok" and "today_bar" not in res["extra"] and net["asked"] == 0


def test_today_already_there_and_real_failures_pass_through(net, tmp_path):
    net["frame"] = _frame(bars=[*BARS, (TODAY, 7.2, 7.28)])
    assert "today_bar" not in _run(tmp_path, {"count": 3})["extra"] and net["asked"] == 0
    net["frame"] = RuntimeError("腾讯 K 线返回格式变了")
    broken = _run(tmp_path, {"count": 3})
    assert broken["status"] == "failed" and net["asked"] == 0, "源站真坏了不拿报价遮过去"
