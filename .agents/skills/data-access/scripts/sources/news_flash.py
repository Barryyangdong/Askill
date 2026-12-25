"""A 股快讯合流:财联社电报 + 东财 7×24 + 华尔街见闻 A 股频道,三源并发取、统一成北京时间到秒、同一事件去重。

只做"取到什么、谁先发、谁点了名"的整理,不判断利好利空。题材标签和盘面反应在编排器里按当日题材树和行情算
(`orchestrator/src/finance/news/`),这里只透传源站自己给的主题 / 点名个股 / 要闻档。

单源失败不拖垮整体:失败写进 failures,其余照常返回;三源全挂才算失败。
"""
from __future__ import annotations

import contextvars
import os
import re
import sys
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from typing import Any, Callable, Optional

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from sources import cls as cls_src  # noqa: E402

SOURCES = ("财联社", "东方财富", "华尔街见闻")
#: 两条快讯算同一事件:时间相差不超过这么多分钟,且正文字符二元组的 Jaccard 相似度不低于阈值
DEDUP_MINUTES = 30
DEDUP_SIMILARITY = 0.5
#: 标题去掉标点空格后一模一样就算同一条;短于这个字数的不算(「快讯」「公告」这类栏目名会撞上)
TITLE_MIN = 8
_PREFIX = re.compile(r"^(财联社|格隆汇|智通财经|华尔街见闻)?\d{1,2}月\d{1,2}日(电|讯)?[,，:：]?")
_BRACKET = re.compile(r"^【([^】]{4,80})】")


def _clean(text: Any) -> str:
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", str(text or ""))).strip()


def _headline(title: str, content: str) -> str:
    """没有标题的快讯(见闻、财联社常见)用正文:有【】取【】里的,否则取第一句,去掉"财联社12月4日电"这类前缀。"""
    t = _PREFIX.sub("", _clean(title))
    if t:
        return t[:120]
    c = _clean(content)
    m = _BRACKET.match(c)
    if m:
        return m.group(1)
    c = _PREFIX.sub("", c)
    first = re.split(r"(?<=[。！？!?])", c, maxsplit=1)[0]
    return first[:120]


def _bigrams(s: str) -> set[str]:
    s = re.sub(r"[\s\W_]+", "", _PREFIX.sub("", s))
    return {s[i:i + 2] for i in range(len(s) - 1)}


def similarity(a: str, b: str) -> float:
    x, y = _bigrams(a), _bigrams(b)
    if not x or not y:
        return 0.0
    return len(x & y) / len(x | y)


def _plain(title: str) -> str:
    return re.sub(r"[\s\W_]+", "", unicodedata.normalize("NFKC", title))


def _figures(text: str) -> set[float]:
    """带小数或百分号的读数"""
    return {float(m) for m in re.findall(r"\d+\.\d+|\d+(?=%)", text)}


def same_report(a: dict, b: dict) -> bool:
    """两家的两条是不是同一篇稿子(时间差由调用方看)。正文开头各家写法不同,标题一样就算;
    「某机构在某公司 H 股的持股比例从 x% 升至 y%」这类套话只换了公司和数字:两边都有两个以上读数、却一个都对不上的不算。"""
    title = _plain(a["title"])
    if len(title) >= TITLE_MIN and title == _plain(b["title"]):
        return True
    x, y = a["title"] + a["content"][:80], b["title"] + b["content"][:80]
    if similarity(x, y) < DEDUP_SIMILARITY:
        return False
    p, q = _figures(x), _figures(y)
    return len(p) < 2 or len(q) < 2 or bool(p & q)


def _ts(t: str) -> Optional[datetime]:
    try:
        return datetime.strptime(t[:19], "%Y-%m-%d %H:%M:%S")
    except (TypeError, ValueError):
        return None


def _from_cls(rows: list[dict]) -> list[dict]:
    out: list[dict] = []
    for r in rows:
        content = _clean(r.get("content") or "")
        out.append({"id": f"cls:{r.get('id')}", "source": "财联社", "time": str(r.get("time") or ""), "title": _headline(r.get("title", ""), content),
                    "content": content[:500], "url": r.get("url") or "", "important": r.get("level") in ("A", "B") or bool(r.get("bold")),
                    "src_themes": list(r.get("subjects") or []), "src_stocks": list(r.get("stocks") or [])})
    return out


def _from_em(rows: list[dict]) -> list[dict]:
    out: list[dict] = []
    for r in rows:
        content = _clean(r.get("summary"))
        out.append({"id": f"em:{r.get('id')}", "source": "东方财富", "time": str(r.get("time") or ""), "title": _headline(r.get("title", ""), content),
                    "content": content[:500], "url": r.get("url") or "", "important": bool(r.get("important")),
                    "src_themes": [], "src_stocks": list(r.get("stocks") or [])})
    return out


def _from_wscn(rows: Any) -> list[dict]:
    recs = rows.to_dict("records") if hasattr(rows, "to_dict") else list(rows or [])
    out: list[dict] = []
    for r in recs:
        content = _clean(r.get("content") or "")
        imp = r.get("importance")
        out.append({"id": f"wscn:{r.get('id')}", "source": "华尔街见闻", "time": str(r.get("time") or ""), "title": _headline(r.get("title", ""), content),
                    "content": content[:500], "url": r.get("url") or "", "important": isinstance(imp, (int, float)) and imp >= 2,
                    "src_themes": [], "src_stocks": []})
    return out


def merge(items: list[dict]) -> list[dict]:
    """按时间从早到晚扫,和已收的近 DEDUP_MINUTES 分钟内的条目比(same_report);算同一事件的并进最早那条:
    来源记进 also,主题 / 点名个股取并集,有一源标要闻就算要闻。结果按时间倒序。"""
    kept: list[dict] = []
    for it in sorted((x for x in items if x.get("title") and _ts(x.get("time", ""))), key=lambda x: x["time"]):
        t = _ts(it["time"])
        twin = None
        for k in reversed(kept):
            kt = _ts(k["time"])
            if t and kt and (t - kt).total_seconds() > DEDUP_MINUTES * 60:
                break
            if k["source"] != it["source"] and same_report(k, it):
                twin = k
                break
        if twin is None:
            kept.append({**it, "also": []})
            continue
        if it["source"] not in twin["also"]:
            twin["also"].append(it["source"])
        # 编号也留下:先发的那条滑出取数窗口以后,这一条会单独再回来一次,存档靠编号认出它已经并过了
        twin.setdefault("related", []).append({"id": it["id"], "source": it["source"], "url": it["url"], "time": it["time"]})
        twin["important"] = twin["important"] or it["important"]
        twin["src_themes"] = list(dict.fromkeys(twin["src_themes"] + it["src_themes"]))
        twin["src_stocks"] = list(dict.fromkeys(twin["src_stocks"] + it["src_stocks"]))
        if len(it["content"]) > len(twin["content"]):
            # 正文用写得更长的那家,并写明出自哪家:存档比前后两版时,换了一家不是改稿
            twin["content"], twin["content_from"] = it["content"], it["source"]
    return sorted(kept, key=lambda x: x["time"], reverse=True)


def _fetchers(page_size: int) -> list[tuple[str, Callable[[], list[dict]]]]:
    from sources import astock_ported, eastmoney
    return [
        ("财联社", lambda: _from_cls(cls_src.cls_telegraph(page_size))),
        ("东方财富", lambda: _from_em(eastmoney.eastmoney_global_news(page_size))),
        ("华尔街见闻", lambda: _from_wscn(astock_ported.wallstreetcn_lives("a-stock-channel", min(100, page_size * 2)))),
    ]


def news_flash(page_size: int = 50) -> dict:
    """返回 {items:[{id, source, also, related?, time, title, content, content_from?, url, important, src_themes, src_stocks}], sources_ok, failures};
    related 是并进来的别家稿子(编号、来源、链接、时间),content_from 是正文出自别家时那一家的名字"""
    results: dict[str, list[dict]] = {}
    failures: list[dict] = []
    fetchers = _fetchers(int(page_size))
    with ThreadPoolExecutor(max_workers=len(fetchers)) as ex:
        futs = {name: ex.submit(contextvars.copy_context().run, fn) for name, fn in fetchers}
        for name, f in futs.items():
            try:
                results[name] = f.result()
            except Exception as e:  # noqa: BLE001 — 单源失败记下,不拖垮整体
                failures.append({"source": name, "error": f"{type(e).__name__}: {str(e)[:160]}"})
    items = merge([x for rows in results.values() for x in rows])
    return {"items": items, "sources_ok": [n for n in SOURCES if n in results], "failures": failures}
