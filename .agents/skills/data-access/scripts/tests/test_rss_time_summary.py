"""RSS 条目的时间按北京时间到分钟,摘要单列输出。"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from sources import mappers_cn, rss  # noqa: E402
from test_registry_sources import _ctx  # noqa: E402

FEED = b"""<?xml version="1.0"?><rss version="2.0"><channel>
<item><title>Early news</title><link>https://a.example/1</link>
<pubDate>Thu, 03 Dec 2026 18:30:00 GMT</pubDate><description>&lt;p&gt;Hello  world&lt;/p&gt;</description></item>
</channel></rss>"""


def test_published_is_beijing_time_to_minute():
    [it] = rss.parse_feed(FEED)
    # UTC 12-03 18:30 = 北京 12-04 02:30:原来记成 12-03
    assert it["published"] == "2026-12-04 02:30"


def test_mapper_keeps_minute_and_emits_summary():
    ctx = _ctx(symbol="MARKET", market="CN", source="rss", ep={"id": "rss_news"}, args={})
    item = {"source": "甲", "industry": "ai", "title": "一条新闻", "link": "https://a.example/1", "published": "2026-12-04 02:30", "summary": "摘要 正文", "redline": ["比特币"]}
    m = mappers_cn.rss_news_map({"industry": "ai", "sources_tried": 1, "sources_ok": 1, "recent_days": 3, "industries": [], "items": [item], "failures": []}, ctx)
    title = next(e for e in m["evidence"] if e["field"] == "news_title")
    assert title["period"] == "2026-12-04"
    assert "time=2026-12-04 02:30" in title["note"] and "redline=比特币" in title["note"]
    summary = next(e for e in m["evidence"] if e["field"] == "news_summary")
    assert summary["value"] == "摘要 正文" and summary["record_key"] == title["record_key"]
    assert m["extra"]["recent_days"] == 3
