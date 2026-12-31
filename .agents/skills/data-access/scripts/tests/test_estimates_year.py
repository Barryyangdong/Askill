"""一致预期和研报预测各是哪一年的:跨年以后、年报出来以前,T 还是上一年。全程不联网。"""
from __future__ import annotations

import os
import sys
from datetime import datetime

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import common  # noqa: E402
import fetch_estimates as FE  # noqa: E402
from sources import eastmoney, mappers  # noqa: E402


class _Clock:
    """假钟:模块里 `from datetime import datetime` 的那个名字换成它"""

    def __init__(self, *day):
        self.at = datetime(*day, 10, 0, tzinfo=common.TZ_SH)

    def now(self, _tz=None):
        return self.at


class _Reply:
    status_code = 200

    def __init__(self, *, text="", body=None):
        self.text, self.content, self._body = text, text.encode("gbk"), body

    def raise_for_status(self):
        pass

    def json(self):
        return self._body


@pytest.mark.parametrize("day, years, want", [
    ((2026, 12, 31), [2026, 2027, 2028], 2026),
    ((2027, 1, 4), [2026, 2027, 2028], 2026),    # 2026 年报还没出:T 还是 2026,T+2 = 2028 在表里
    ((2027, 4, 1), [2027, 2028, 2029], 2027),    # 年报出了,表往后滚了一年
    ((2026, 12, 31), [2027], 2026),              # 只有明年的预测:T 照旧是今年,缺口照列
    ((2027, 1, 4), [], 2027),
])
def test_fiscal_t_is_the_first_year_without_annual_report(monkeypatch, day, years, want):
    monkeypatch.setattr(FE, "datetime", _Clock(*day))
    assert FE.fiscal_t(years) == want


def test_january_still_covers_t_plus_2(monkeypatch):
    """原来 T 用今天的年份:元旦一过就缺 FY2029,前瞻增速、机构分歧、PEG 整块算不出来,要等到年报出来。"""
    import requests
    rows = "".join(f"<tr><td>{y}</td><td>44</td><td>{m - 5}</td><td>{m}</td><td>{m + 5}</td></tr>" for y, m in ((2026, 66.84), (2027, 70.77), (2028, 74.77)))
    page = f"<table><tr><th>年度</th><th>预测机构数</th><th>最小值</th><th>均值</th><th>最大值</th></tr>{rows}</table>"
    monkeypatch.setattr(requests, "get", lambda *a, **k: _Reply(text=page))
    monkeypatch.setattr(FE, "datetime", _Clock(2027, 1, 4))
    got = FE.run("600519", "SH")
    assert (got["status"], got["missing"], got["extra"]["current_fy"]) == ("ok", [], "FY2026")


# 2026 年去取 2025-10 发布的这篇,东财给的「今年」是 2026 年、后年是空的(2026-12-31 实测)
BODY = {"currentYear": 2026, "TotalPage": 1, "data": [
    {"title": "业绩点评", "publishDate": "2025-10-28 00:00:00.000", "orgSName": "开源证券", "infoCode": "AP1", "emRatingName": "买入",
     "predictThisYearEps": "19.7700000000", "predictNextYearEps": "24.1700000000", "predictNextTwoYearEps": ""}]}


def test_single_report_forecast_follows_the_year_eastmoney_counts_from(monkeypatch):
    monkeypatch.setattr(FE, "src_ths", lambda *a: (_ for _ in ()).throw(ValueError("同花顺没取到")))
    monkeypatch.setattr(FE, "em_get", lambda *a, **k: _Reply(body=BODY))
    got = FE.run("300750", "SZ")
    assert [(e["period"], e["value"], e["as_of"]) for e in got["evidence"]] == [("FY2026", 19.77, "2025-10-28"), ("FY2027", 24.17, "2025-10-28")]


def test_report_list_note_names_the_year(monkeypatch):
    monkeypatch.setattr(eastmoney, "em_json", lambda *a, **k: BODY)
    ctx = {"script": "test", "symbol": "300750", "market": "SZ", "endpoint": "em_reports", "source": "eastmoney", "raw_ref": None, "args": {}}
    note = mappers.em_reports(eastmoney.eastmoney_reports("300750"), ctx)["evidence"][0]["note"]
    assert "eps_FY2026=19.77; eps_FY2027=24.17" in note and "predict" not in note and "FY2028" not in note


def test_missing_current_year_falls_back_to_today():
    assert common.em_report_fy({}) == datetime.now(common.TZ_SH).year
    assert common.em_report_fy({"currentYear": 2027}) == 2027
