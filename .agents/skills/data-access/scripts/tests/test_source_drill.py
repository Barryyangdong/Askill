"""演练开关:关掉的来源一律当连不上(不经 _http.py 的 requests / urllib 也拦),到期自动失效、最长 2 小时;
取数器把拦下的来源写进信封 extra.drill_blocked、来源尝试里改记 disabled;失败原因分类写进 extra.fail_kind。全程不联网。"""
from __future__ import annotations

import json
import os
import socket
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

import pytest
import requests

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import fetch_endpoint as FE  # noqa: E402
import source_drill as D  # noqa: E402
from sources import _http  # noqa: E402
from sources import sina as SINA  # noqa: E402
from sources import shortline_watch as W  # noqa: E402
from sources._http import DataNotAvailable, note_source  # noqa: E402


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def _drill(**until: datetime) -> Path:
    f = Path(os.environ["VRA_DATA_ROOT"]) / "state" / "source-drill.json"
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(json.dumps({k: _iso(v) for k, v in until.items()}), encoding="utf-8")
    # 同一秒里连写两次时修改时间可能一样:换个大小 / 时间戳,保证缓存认得出新内容
    os.utime(f, ns=(f.stat().st_atime_ns, f.stat().st_mtime_ns + 1_000_000))
    return f


@pytest.fixture
def no_network(monkeypatch):
    def boom(*_a, **_k):
        raise AssertionError("演练测试不该真的联网")
    monkeypatch.setattr(socket.socket, "connect", boom)
    monkeypatch.setattr(socket, "create_connection", boom)


def test_active_drills_expire_and_are_capped_at_two_hours():
    now = datetime.now(timezone.utc)
    _drill(tencent=now + timedelta(minutes=30), sina=now - timedelta(minutes=1), ths=now + timedelta(hours=3), bogus=now + timedelta(minutes=5))
    got = D.active()
    assert set(got) == {"tencent"}, "过期的、超过 2 小时的、不认识的来源都不算"
    assert abs(got["tencent"] - (now + timedelta(minutes=30)).timestamp()) < 1


def test_no_data_root_means_no_drill(monkeypatch):
    _drill(tencent=datetime.now(timezone.utc) + timedelta(minutes=30))
    monkeypatch.delenv("VRA_DATA_ROOT")
    assert D.active() == {}
    D.check("https://qt.gtimg.cn/q=sh600519")   # 不抛


def test_unreadable_file_means_no_drill():
    f = _drill(tencent=datetime.now(timezone.utc) + timedelta(minutes=30))
    f.write_text("{坏的", encoding="utf-8")
    assert D.active() == {}


@pytest.mark.parametrize("url, source", [
    ("https://push2.eastmoney.com/api/qt/clist/get", "eastmoney"),
    ("https://searchapi.eastmoney.com/api/suggest/get?input=x", "eastmoney"),
    ("http://zx.10jqka.com.cn/event/api/getharden/", "ths"),
    ("https://data.hexin.cn/market/hsgtApi/", "ths"),
    ("https://qt.gtimg.cn/q=sh600519", "tencent"),
    ("https://smartbox.gtimg.cn/s3/", "tencent"),
    ("https://gu.qq.com/sh600519", "tencent"),
    ("https://hq.sinajs.cn/list=sh600519", "sina"),
    ("https://vip.stock.finance.sina.com.cn/x", "sina"),
])
def test_hosts_of_each_source(url, source):
    assert D.source_of_host(urlsplit(url).hostname or "") == source


def test_lookalike_hosts_are_not_blocked():
    assert D.source_of_host("noteastmoney.com") is None
    assert D.source_of_host("eastmoney.com.evil.example") is None
    assert D.source_of_host("www.cninfo.com.cn") is None


def test_check_blocks_only_drilled_source_and_remembers_it():
    D.take_blocked()
    _drill(eastmoney=datetime.now(timezone.utc) + timedelta(minutes=20))
    D.check("https://qt.gtimg.cn/q=sh600519")
    with pytest.raises(D.SourceDrillBlocked) as e:
        D.check("https://push2.eastmoney.com/api/qt/clist/get")
    assert str(e.value).startswith("演练中：东财已临时关掉（到 ")
    # 当连不上处理:requests / urllib / 内置三种连接错误都认它
    assert isinstance(e.value, requests.exceptions.ConnectionError)
    assert isinstance(e.value, urllib.error.URLError)
    assert isinstance(e.value, ConnectionError)
    assert D.is_drill_error(RuntimeError("HTTP 502")) is False
    wrapped = RuntimeError("包了一层")
    wrapped.__cause__ = e.value
    assert D.is_drill_error(wrapped)
    assert D.take_blocked() == ["eastmoney"] and D.take_blocked() == []


def test_requests_and_urllib_outside_http_helpers_are_blocked(no_network):
    _drill(sina=datetime.now(timezone.utc) + timedelta(minutes=20), tencent=datetime.now(timezone.utc) + timedelta(minutes=20))
    with pytest.raises(D.SourceDrillBlocked):
        requests.get("https://hq.sinajs.cn/list=sh600519", timeout=2)
    with pytest.raises(D.SourceDrillBlocked):
        requests.Session().post("https://vip.stock.finance.sina.com.cn/x", json={}, timeout=2)
    with pytest.raises(urllib.error.URLError, match="演练中"):
        urllib.request.urlopen("https://qt.gtimg.cn/q=sh600519", timeout=2)
    with pytest.raises(D.SourceDrillBlocked):
        _http.http_get("https://smartbox.gtimg.cn/s3/", params={"q": "x"})


def test_drill_ends_by_itself(no_network, monkeypatch):
    now = datetime.now(timezone.utc)
    _drill(sina=now + timedelta(minutes=1))
    with pytest.raises(D.SourceDrillBlocked):
        D.check("https://hq.sinajs.cn/list=sh600519")
    assert D.active(now=(now + timedelta(minutes=2)).timestamp()) == {}


def test_envelope_marks_drill_and_rewrites_attempts(monkeypatch, tmp_path, no_network):
    _drill(sina=datetime.now(timezone.utc) + timedelta(minutes=20))

    def fake(**_kw):
        try:
            _http.http_get("https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/MoneyFlow.ssl_bkzj_bk")
        except Exception:
            note_source("sina", "board_rank", "broken", "源函数自己写的说明，不带演练标记")
            raise
    monkeypatch.setattr(SINA, "sina_board_flow", fake)
    res = FE.run_request("sina_board_flow", "MARKET", "{}", out_dir=str(tmp_path))
    assert res["status"] == "failed"
    assert res["extra"]["drill_blocked"] == ["sina"]
    assert [a["outcome"] for a in res["extra"]["source_attempts"]] == ["disabled"]
    assert "fail_kind" not in res["extra"], "演练关掉不按原因分类,编排器看 drill_blocked"
    # 下一次取数不带上一次拦下的记录
    monkeypatch.setattr(SINA, "sina_board_flow", lambda **_kw: (_ for _ in ()).throw(RuntimeError("HTTP 502")))
    res = FE.run_request("sina_board_flow", "MARKET", "{}", out_dir=str(tmp_path))
    assert "drill_blocked" not in res["extra"]


def test_note_source_with_drill_marker_is_disabled():
    with _http.capture(None, "sina", "x") as cap:
        note_source("tencent", "quotes", "broken", "SourceDrillBlocked: 演练中：腾讯已临时关掉（到 14:30）")
        note_source("tencent", "quotes", "broken", "HTTP 502")
    assert [a["outcome"] for a in cap.attempts] == ["disabled", "broken"]


def test_fail_kind_for_bad_params_and_missing_data(monkeypatch, tmp_path):
    assert FE.run_request("no_such_endpoint", "MARKET")["extra"]["fail_kind"] == "bad_params"
    assert FE.run_request("em_concept_blocks", "not-a-code")["extra"]["fail_kind"] == "bad_params"
    assert FE.run_request("cn_shortline_turnover_top", "MARKET", "[1]")["extra"]["fail_kind"] == "bad_params"

    def none(date=None, top=10):
        raise DataNotAvailable("该日没有数据")
    monkeypatch.setattr(W, "build_turnover_top", none)
    res = FE.run_request("cn_shortline_turnover_top", "MARKET", '{"date": "2026-12-15", "top": 20}', out_dir=str(tmp_path))
    assert res["extra"]["fail_kind"] == "not_available"

    def broken(date=None, top=10):
        raise RuntimeError("HTTP 502")
    monkeypatch.setattr(W, "build_turnover_top", broken)
    res = FE.run_request("cn_shortline_turnover_top", "MARKET", '{"date": "2026-12-15", "top": 20}', out_dir=str(tmp_path))
    assert res["status"] == "failed" and "fail_kind" not in res["extra"], "别的失败不标,编排器按来源坏了算"
