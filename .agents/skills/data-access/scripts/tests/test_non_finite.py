"""
NaN / 无穷大不能写进落盘和输出:Python 的 json 默认照写 `NaN`,Node 那边整份读不了。

2026-12-21 网站版一次深度研究(688801)就是这样废掉的:新浪财务摘要里 2022-12-31 的每股收益是空格子,
pandas 读成 NaN,`to_float` 放了过去,`fetch_financials.json` 带着 `"value": NaN` 落盘。
"""
import inspect
import io
import json
import os
import sys
import types

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import common  # noqa: E402
import fetch_endpoint  # noqa: E402
import fetch_financials  # noqa: E402
from common import atomic_write_json, dump_json, evidence, finish, result_skeleton, to_float  # noqa: E402

NAN, INF = float("nan"), float("inf")


def strict(text: str):
    """按 Node 的规矩读:NaN / Infinity 直接报错。"""
    def refuse(name):
        raise AssertionError(f"写出了 {name}")
    return json.loads(text, parse_constant=refuse)


def ev(field, value, period="2026-09-30"):
    return evidence(script="s", symbol="688801", market="sh", field=field, value=value, unit="元", period=period, source="sina", endpoint="e", raw_ref=None)


def test_to_float_不是有限数就是没取到():
    np = pytest.importorskip("numpy")
    for v in (NAN, INF, -INF, "nan", "inf", np.nan, np.float64("nan")):
        assert to_float(v) is None, repr(v)
    assert to_float("1.5") == 1.5 and to_float(0) == 0.0 and to_float("--") is None


def test_落盘和标准输出都是合法_JSON_坏的那条证据去掉并写明(tmp_path, capsys):
    res = result_skeleton("fetch_x", "688801", "sh")
    res.update(status="ok", evidence=[ev("eps", NAN, "2022-12-31"), ev("eps", 1.2), ev("name", "样本", "2026-12-21")], extra={"ratio": INF, "rows": [1.0, NAN]})
    with pytest.raises(SystemExit) as stop:
        finish(res, str(tmp_path))
    assert stop.value.code == 0
    for text in (capsys.readouterr().out, (tmp_path / "fetch" / "fetch_x.json").read_text("utf-8")):
        got = strict(text)
        assert [e["value"] for e in got["evidence"]] == [1.2, "样本"], "不是数的那条整条去掉,别的原样留着"
        assert got["extra"] == {"ratio": None, "rows": [1.0, None]}
        assert got["errors"] == [{"source": "sina", "endpoint": "e", "error": "eps 2022-12-31 源站给的不是数,按没取到处理"}]


def test_没有坏数时写法一个字都不变(tmp_path):
    doc = {"script": "s", "evidence": [ev("a", 1.25)], "errors": [], "extra": {"名字": "短线", "n": 3, "x": None}}
    atomic_write_json(str(tmp_path / "a.json"), doc)
    assert (tmp_path / "a.json").read_text("utf-8") == json.dumps(doc, ensure_ascii=False, indent=2)
    assert dump_json(doc) == json.dumps(doc, ensure_ascii=False)


def test_常驻取数进程的应答也不带_NaN(monkeypatch, tmp_path):
    res = result_skeleton("fetch_x", "688801", "sh")
    res.update(status="ok", evidence=[ev("eps", NAN), ev("eps", 2.0, "2026-06-30")])
    monkeypatch.setattr(fetch_endpoint, "run_request", lambda *a, **k: res)
    sent = json.dumps({"id": 7, "endpoint": "x", "out_dir": str(tmp_path)}) + "\n"
    out = io.TextIOWrapper(io.BytesIO(), encoding="utf-8")
    monkeypatch.setattr(sys, "stdin", io.TextIOWrapper(io.BytesIO(sent.encode("utf-8")), encoding="utf-8"))
    monkeypatch.setattr(sys, "stdout", out)
    assert fetch_endpoint.serve() == 0
    reply = strict(out.buffer.getvalue().decode("utf-8").strip().splitlines()[-1])
    assert reply["id"] == 7 and [e["value"] for e in reply["envelope"]["evidence"]] == [2.0]
    assert strict((tmp_path / "fetch" / "fetch_x.json").read_text("utf-8"))["evidence"] == reply["envelope"]["evidence"]


def test_新浪财务摘要的空格子不当成数_关键字段空了去备源补(monkeypatch, tmp_path):
    pd = pytest.importorskip("pandas")
    periods = ["20260930", "20260630"]
    frame = pd.DataFrame([
        ["营业总收入", 10.0, 6.0], ["归母净利润", NAN, 0.6], ["扣非净利润", 0.9, 0.5], ["基本每股收益", 0.3, NAN],
    ], columns=["指标", *periods])
    monkeypatch.setitem(sys.modules, "akshare", types.SimpleNamespace(stock_financial_abstract=lambda symbol: frame, __version__="t"))
    res = result_skeleton("fetch_financials", "688801", "sh")
    # 这个函数有的版本多一个超时参数(akshare 自带超时,传了也不用),两种写法都认
    args = ["688801", "sh", str(tmp_path), 12, *([20] if "_timeout" in inspect.signature(fetch_financials.src_akshare_abstract).parameters else []), res]
    got = fetch_financials.src_akshare_abstract(*args)
    fetch_financials.completeness(res, got, 2)
    values = {(e["field"], e["period"]): e["value"] for e in res["evidence"]}
    assert ("eps_basic_cum", "2026-06-30") not in values and values[("eps_basic_cum", "2026-09-30")] == 0.3
    assert res["missing"] == [{"field": "net_profit_parent_cum", "period": "2026-09-30"}], "关键字段空着要记成缺,后面才会去备源补"
    strict(common.dump_json(res))
