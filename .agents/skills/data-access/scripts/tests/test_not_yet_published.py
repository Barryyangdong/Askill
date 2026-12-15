"""「当天数据源站还没发布」在信封里单独标出来:状态照旧 failed(没有证据),另带 extra.not_yet_published。
编排器的来源健康统计据此不把收盘后、发布时刻前的询问算成源站连续失败(线上 2026-12-15 报过「连续失败 56 次」)。全程不联网。"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import fetch_endpoint as FE  # noqa: E402
from sources import shortline_watch as W  # noqa: E402
from sources._http import DataNotAvailable, NotYetPublished  # noqa: E402


def _run(monkeypatch, tmp_path, exc):
    def boom(date=None, top=10):
        raise exc

    monkeypatch.setattr(W, "build_turnover_top", boom)
    return FE.run_request("cn_shortline_turnover_top", "MARKET", '{"date": "2026-12-15", "top": 20}', out_dir=str(tmp_path))


def test_not_yet_published_is_marked(monkeypatch, tmp_path):
    res = _run(monkeypatch, tmp_path, NotYetPublished("2026-12-15 的通达信盘后包 17 点后才发布"))
    assert res["status"] == "failed" and res["evidence"] == []
    assert res["extra"]["not_yet_published"] is True
    assert "还没发布" in res["extra"]["degraded"]
    assert "17 点后才发布" in res["errors"][0]["error"]


def test_plain_no_data_is_not_marked(monkeypatch, tmp_path):
    res = _run(monkeypatch, tmp_path, DataNotAvailable("通达信盘后包的日期是 ['2026-12-11']，不是 2026-12-14"))
    assert res["status"] == "failed"
    assert "not_yet_published" not in res["extra"]
    assert res["extra"]["degraded"] == "该日 / 该标的无数据(非错误)"
