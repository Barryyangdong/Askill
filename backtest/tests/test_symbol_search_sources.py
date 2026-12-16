"""找标的把各来源这次的结果交给编排器(输出顶层 source_attempts):东财联想失败、改用腾讯都记下;
东财演练关掉时搜索走腾讯、照样搜得到。全程不联网。"""
from __future__ import annotations

import io
import json
import os
import socket
import sys
from datetime import datetime, timedelta, timezone

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)
from backtest import symbol_search as S  # noqa: E402
import sources.eastmoney as em  # noqa: E402  (symbol_search 导入时已把取数层脚本目录放进 sys.path)
from sources import _http  # noqa: E402

HWJ = [{"Code": "688256", "Name": "寒武纪", "MktNum": "1", "SecurityTypeName": "科创板", "PinYin": "HWJ"}]
TX_HWJ = 'v_hint="sh~688256~\\u5bd2\\u6b66\\u7eaa~hwj~GP-A-KCB";'


def _run(monkeypatch, capsys, req):
    monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps(req, ensure_ascii=False)))
    S.main()
    return json.loads(capsys.readouterr().out)


def _outcomes(out):
    return [(a["source"], a["iface"], a["outcome"]) for a in out.get("source_attempts", [])]


def _boom(*_a, **_k):
    raise ConnectionError("reset by peer")


def test_primary_ok(monkeypatch, capsys):
    monkeypatch.setattr(em, "suggest_rows", lambda q, n=10: [dict(r) for r in HWJ])
    monkeypatch.setattr(S, "tencent_suggest_rows", lambda _q: pytest.fail("东财搜到了就不该换腾讯"))
    out = _run(monkeypatch, capsys, {"query": "寒武纪"})
    assert out["ok"] and out["result"]["matches"][0]["symbol"] == "688256"
    assert _outcomes(out) == [("em_search", "search", "ok")]


def test_primary_broken_then_tencent(monkeypatch, capsys):
    monkeypatch.setattr(em, "suggest_rows", _boom)
    monkeypatch.setattr(S, "tencent_suggest_rows", lambda _q: S.parse_tencent_suggestions(TX_HWJ))
    out = _run(monkeypatch, capsys, {"query": "寒武纪"})
    assert out["result"]["source"] == "腾讯搜索联想"
    assert _outcomes(out) == [("em_search", "search", "broken"), ("tencent", "search", "ok")]
    assert "reset by peer" in out["source_attempts"][0]["note"]


def test_primary_empty_but_tencent_found_is_incomplete(monkeypatch, capsys):
    monkeypatch.setattr(em, "suggest_rows", lambda q, n=10: [])
    monkeypatch.setattr(S, "tencent_suggest_rows", lambda _q: S.parse_tencent_suggestions(TX_HWJ))
    out = _run(monkeypatch, capsys, {"query": "寒武纪"})
    assert _outcomes(out) == [("em_search", "search", "incomplete"), ("tencent", "search", "ok")]


def test_nothing_anywhere_is_not_a_fault(monkeypatch, capsys):
    monkeypatch.setattr(em, "suggest_rows", lambda q, n=10: [])
    monkeypatch.setattr(S, "tencent_suggest_rows", lambda _q: [])
    out = _run(monkeypatch, capsys, {"query": "没有这只"})
    assert out["ok"] and out["result"]["matches"] == []
    assert _outcomes(out) == [("em_search", "search", "ok"), ("tencent", "search", "ok")]


def test_both_broken_still_reports_attempts(monkeypatch, capsys):
    monkeypatch.setattr(em, "suggest_rows", _boom)
    monkeypatch.setattr(S, "tencent_suggest_rows", _boom)
    out = _run(monkeypatch, capsys, {"query": "寒武纪"})
    assert out["ok"] is False and "直接输入完整代码" in out["error"]
    assert _outcomes(out) == [("em_search", "search", "broken"), ("tencent", "search", "broken")]


def test_batch_collects_every_query(monkeypatch, capsys):
    monkeypatch.setattr(em, "suggest_rows", lambda q, n=10: [dict(r) for r in HWJ] if q == "寒武纪" else [])
    monkeypatch.setattr(S, "tencent_suggest_rows", lambda _q: [])
    out = _run(monkeypatch, capsys, {"queries": ["寒武纪", "没有这只"]})
    assert _outcomes(out) == [("em_search", "search", "ok"), ("em_search", "search", "ok"), ("tencent", "search", "ok")]


class _Resp:
    def __init__(self, text: str, url: str):
        self.text, self.url, self.status_code = text, url, 200
        self.content = text.encode("utf-8")
        self.headers = {"Content-Type": "text/plain"}
        self.encoding = None

    def raise_for_status(self):
        return None


class _TencentOnly:
    """只答腾讯联想的假会话:别的主机一律当测试失败(演练没拦住就会走到这里)。"""
    trust_env = True

    def get(self, url, params=None, headers=None, timeout=None, **_kw):
        assert url.startswith("https://smartbox.gtimg.cn/"), f"不该请求 {url}"
        return _Resp(TX_HWJ, url)


def test_eastmoney_drill_search_goes_to_tencent(monkeypatch, capsys, tmp_path):
    """演练:东财关掉 30 分钟,搜「寒武纪」由腾讯联想顶上,照样搜到 688256;东财那次记「演练关掉」不记「坏了」。"""
    monkeypatch.setenv("VRA_DATA_ROOT", str(tmp_path))
    drill = tmp_path / "state" / "source-drill.json"
    drill.parent.mkdir(parents=True)
    until = (datetime.now(timezone.utc) + timedelta(minutes=30)).isoformat().replace("+00:00", "Z")
    drill.write_text(json.dumps({"eastmoney": until}), encoding="utf-8")

    def no_network(*_a, **_k):
        raise AssertionError("演练测试不该真的联网")
    monkeypatch.setattr(socket.socket, "connect", no_network)
    monkeypatch.setattr(_http, "_em_get", lambda *_a, **_k: pytest.fail("东财在演练里关掉了,不该发请求"))
    monkeypatch.setattr(_http, "_session", lambda trust_env=True: _TencentOnly())
    out = _run(monkeypatch, capsys, {"query": "寒武纪"})
    assert out["ok"], out
    assert out["result"]["source"] == "腾讯搜索联想"
    assert [m["symbol"] for m in out["result"]["matches"]] == ["688256"]
    assert _outcomes(out) == [("em_search", "search", "disabled"), ("tencent", "search", "ok")]
    assert "演练中：东财已临时关掉" in out["source_attempts"][0]["note"]
