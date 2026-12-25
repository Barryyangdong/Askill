import pytest
import requests

from sources import review_industry as RI
from sources._http import DataNotAvailable, NotYetPublished
from sources.review_industry import parse_industry_close


def daily_page(day):
    page = f"<html><body><h1>{day} 主力资金流向</h1><p>数据日 {day}（收盘后统计） 页面生成于 {day} 23:00</p>"
    page += "<section><h2>行业资金流向（申万一级）</h2>"
    for group in range(2):
        page += "<h3>" + ["净流入前 8", "净流出前 8"][group] + "</h3>"
        amount = ["+6,480 万元", "-1.25 亿元"][group]
        for i in range(8):
            code = str(801000 + 10 * group + i)
            page += f"<div><a href='/b/{code}.SI'>行业{code}</a><span>5/6 只</span><span>{amount}</span><span>+1%</span></div>"
    return page + "</section></body></html>"


def test_reads_only_dated_closed_public_rankings():
    page = daily_page("2026-11-19")
    result = parse_industry_close(page, "2026-11-19")
    assert result["published_at"] == "2026-11-19 23:00"
    assert len(result["rows"]) == 16
    assert result["rows"][0]["net"] == 64_800_000
    assert result["rows"][8]["net"] == -125_000_000
    for invalid in (page.replace("2026-11-19", "2026-11-18"), page.replace("23:00", "13:00"),
                    page.replace("801011.SI", "801010.SI"), page.replace("1.25 亿元", "1.25 %")):
        with pytest.raises(DataNotAvailable):
            parse_industry_close(invalid, "2026-11-19")


def test_reads_page_after_title_gained_a_word():
    """2026-12-22 以后标题从「12-21 主力资金流向」改成「12-21 A股主力资金流向」,正文没变:照样读;别的日期、别的榜单照样不认。"""
    page = daily_page("2026-12-21").replace("<h1>2026-12-21 主力资金流向", "<h1>2026-12-21 A股主力资金流向")
    assert len(parse_industry_close(page, "2026-12-21")["rows"]) == 16
    for invalid in (page.replace("<h1>2026-12-21", "<h1>2026-12-18"), page.replace("A股主力资金流向", "A股龙虎榜"),
                    page.replace("数据日 2026-12-21", "数据日 2026-12-18")):
        with pytest.raises(DataNotAvailable):
            parse_industry_close(invalid, "2026-12-21")


class _Resp:
    def __init__(self, status, text=""):
        self.status_code, self.text = status, text

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(f"{self.status_code} Client Error")


def test_todays_page_404_means_not_yet_published(monkeypatch):
    """线上 2026-12-15:15:00 起每分钟问一次当天的收盘页,大波浪 15:50 才生成,之前 404 被记成源站连续失败。"""
    monkeypatch.setattr(RI, "review_day", lambda d: d)
    monkeypatch.setattr(RI, "today_sh", lambda: "2026-12-15")
    monkeypatch.setattr(RI, "http_get", lambda *a, **k: _Resp(404))
    with pytest.raises(NotYetPublished, match="还没发布"):
        RI.industry_close("2026-12-15")


def test_past_page_404_is_still_an_error(monkeypatch):
    """往日的页面 404 不是「还没发布」:照常报错(地址规则变了要能在健康检查里看出来)。"""
    monkeypatch.setattr(RI, "review_day", lambda d: d)
    monkeypatch.setattr(RI, "today_sh", lambda: "2026-12-15")
    monkeypatch.setattr(RI, "http_get", lambda *a, **k: _Resp(404))
    with pytest.raises(requests.HTTPError):
        RI.industry_close("2026-12-14")


def test_todays_published_page_is_read(monkeypatch):
    monkeypatch.setattr(RI, "review_day", lambda d: d)
    monkeypatch.setattr(RI, "today_sh", lambda: "2026-11-19")
    monkeypatch.setattr(RI, "http_get", lambda *a, **k: _Resp(200, daily_page("2026-11-19")))
    r = RI.industry_close("2026-11-19")
    assert len(r["rows"]) == 16 and r["source_url"].endswith("/moneyflow/2026-11-19")
