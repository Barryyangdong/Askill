"""快讯合流:标题提取、跨源去重、单源失败。"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from sources import mappers_cn, news_flash  # noqa: E402
from test_registry_sources import _ctx  # noqa: E402


def _it(src, time, title, content="", **kw):
    return {"id": f"{src}:{time}", "source": src, "time": time, "title": title, "content": content, "url": "", "important": False,
            "src_themes": [], "src_stocks": [], **kw}


def test_headline_strips_dateline_and_uses_brackets():
    assert news_flash._headline("", "【量子科技概念股掀涨停潮】财联社12月4日电，……") == "量子科技概念股掀涨停潮"
    assert news_flash._headline("财联社12月4日电，费城半导体指数跌6%。", "") == "费城半导体指数跌6%。"
    assert news_flash._headline("", "财联社12月4日电，闪迪转涨。后续内容") == "闪迪转涨。"


def test_merge_same_event_across_sources_keeps_earliest_and_unions_tags():
    a = _it("财联社", "2026-12-04 14:05:00", "某公司签订算力服务合同 金额占上年营收35%", src_themes=["算力租赁"], src_stocks=["600000"])
    b = _it("东方财富", "2026-12-04 14:06:30", "某公司签订算力服务合同，金额占上年营收35%", important=True, src_stocks=["600001"])
    c = _it("华尔街见闻", "2026-12-04 14:07:00", "美股期指走高")
    out = news_flash.merge([b, c, a])
    assert [x["source"] for x in out] == ["华尔街见闻", "财联社"]
    m = out[1]
    assert m["also"] == ["东方财富"] and m["important"] is True and m["src_stocks"] == ["600000", "600001"] and m["time"] == "2026-12-04 14:05:00"


def test_merge_keeps_ids_and_says_whose_content():
    a = _it("财联社", "2026-12-24 21:40:10", "生态环境部：要加强一般工业固体废物污染防治监管", "财联社12月24日电，生态环境部部长主持召开会议。")
    b = _it("东方财富", "2026-12-24 21:40:10", "生态环境部：要加强一般工业固体废物污染防治监管", "【生态环境部：要加强一般工业固体废物污染防治监管】据生态环境部消息，12月24日，部务会议在京召开，审议有关文件。")
    out = news_flash.merge([a, b])
    assert len(out) == 1, "正文开头写法不同、标题一样的是同一篇"
    assert out[0]["related"] == [{"id": b["id"], "source": "东方财富", "url": "", "time": b["time"]}]
    assert out[0]["content"] == b["content"] and out[0]["content_from"] == "东方财富"
    # 自己的正文就是最长的,不标出处
    alone = news_flash.merge([b, {**a, "content": a["content"] * 4}])[0]
    assert "content_from" not in alone or alone["content_from"] == "财联社"


def test_merge_template_reports_about_different_companies_stay_apart():
    def stake(src, who, frm, to, head=""):
        t = f"贝莱德在{who}H股的持股比例于12月18日从{frm}%升至{to}%"
        return _it(src, "2026-12-23 17:07:00", head + t, head + t + "。", id=f"{src}:{who}")
    out = news_flash.merge([stake("财联社", "中金公司", "5.84", "6.23", "香港交易所信息显示，"), stake("东方财富", "宁德时代", "5.95", "6.09"), stake("东方财富", "中金公司", "5.84", "6.23")])
    assert sorted((x["id"], tuple(r["id"] for r in x.get("related", []))) for x in out) == [("东方财富:宁德时代", ()), ("财联社:中金公司", ("东方财富:中金公司",))]


def test_merge_does_not_join_far_apart_or_same_source():
    a = _it("财联社", "2026-12-04 09:00:00", "央行开展逆回购操作")
    b = _it("东方财富", "2026-12-04 10:00:00", "央行开展逆回购操作")
    c = _it("财联社", "2026-12-04 09:01:00", "央行开展逆回购操作")
    assert len(news_flash.merge([a, b, c])) == 3


def test_one_source_failing_is_partial(monkeypatch):
    def boom():
        raise RuntimeError("签名失效")
    monkeypatch.setattr(news_flash, "_fetchers", lambda n: [("财联社", boom), ("东方财富", lambda: [_it("东方财富", "2026-12-04 09:30:00", "开盘")]), ("华尔街见闻", lambda: [])])
    r = news_flash.news_flash()
    assert r["sources_ok"] == ["东方财富", "华尔街见闻"] and r["failures"][0]["source"] == "财联社"
    m = mappers_cn.news_flash_map(r, _ctx(symbol="MARKET", market="CN", source="cls+eastmoney+wallstreetcn", ep={"id": "cn_news_flash"}, args={}))
    assert m["status"] == "partial" and "财联社" in m["degraded"] and m["extra"]["items"][0]["title"] == "开盘"
    assert "time=2026-12-04 09:30:00" in m["evidence"][0]["note"]


def test_all_failed_is_failed():
    m = mappers_cn.news_flash_map({"items": [], "failures": [{"source": "财联社", "error": "x"}], "sources_ok": []},
                                  _ctx(symbol="MARKET", market="CN", source="x", ep={"id": "cn_news_flash"}, args={}))
    assert m["status"] == "failed"
