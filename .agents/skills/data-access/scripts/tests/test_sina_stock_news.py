"""新浪个股新闻(东财个股新闻的独立备源):列表页解析、空页报错、mapper 每条带时间和原文链接。不联网。"""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from sources import mappers_cn, sina

PAGE = """<html><body><div class="datelist"><ul>
&nbsp;&nbsp;&nbsp;&nbsp;2026-12-11&nbsp;19:05&nbsp;&nbsp;<a target='_blank' href='https://finance.sina.com.cn/roll/2026-12-11/doc-a.shtml'>公司 <b>公告</b> 一</a> <br>
&nbsp;&nbsp;&nbsp;&nbsp;2026-12-10&nbsp;09:31&nbsp;&nbsp;<a target='_blank' href='https://finance.sina.com.cn/jjxw/2026-12-10/doc-b.shtml'>板块&amp;个股 二</a> <br>
</ul></div><a href='https://other.example/x'>列表外的链接</a></body></html>"""


def test_parse_list_rows():
    rows = sina.parse_stock_news_html(PAGE, 20, "raw/x.html")
    assert [r["title"] for r in rows] == ["公司 公告 一", "板块&个股 二"]
    assert rows[0]["time"] == "2026-12-11 19:05"
    assert rows[1]["url"] == "https://finance.sina.com.cn/jjxw/2026-12-10/doc-b.shtml"
    assert all(r["source"] == "新浪财经" and r["_raw"] == "raw/x.html" for r in rows)
    assert len(sina.parse_stock_news_html(PAGE, 1)) == 1


def test_page_without_list_raises_instead_of_empty():
    with pytest.raises(RuntimeError, match="没有新闻列表"):
        sina.parse_stock_news_html("<html>验证页</html>")


def test_page_size_bounds():
    for bad in (0, 61, "20"):
        with pytest.raises(ValueError, match="page_size"):
            sina.sina_stock_news("000888", page_size=bad)


def test_mapper_carries_time_and_link():
    ctx = {"symbol": "000888", "market": "SZ", "args": {}, "script": "sina_stock_news", "source": "sina", "endpoint": "x"}
    env = mappers_cn.sina_stock_news_map(sina.parse_stock_news_html(PAGE), ctx)
    evs = env["evidence"]
    assert [e["period"] for e in evs] == ["2026-12-11", "2026-12-10"]
    assert evs[0]["record_key"] == "https://finance.sina.com.cn/roll/2026-12-11/doc-a.shtml"
    assert "time=2026-12-11 19:05" in evs[0]["note"] and "url=https://finance.sina.com.cn/roll/2026-12-11/doc-a.shtml" in evs[0]["note"]
    empty = mappers_cn.sina_stock_news_map([], ctx)
    assert empty["status"] == "failed" and "不代表该公司没有新闻" in empty["reason"]
