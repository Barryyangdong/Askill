"""把规格化后的原帖（.local/mentor-data/<id>/posts.jsonl）整理成蒸馏原料。

产物：.local/mentor-raw/originals-v2/<id>.json，形如旧 originals：{name, quotes:[{date, source, url, text}]}。
筛选口径（省 token、留信息量）：
- 去掉［图片］、[淘股吧] 一类占位和 [quote] 引用段后，正文不少于 40 字的帖子收进来；仅摘要的帖子同样按 40 字收，source 末尾标「摘要」。
- 配图在 trades.jsonl 里对应交割图 A/B 级成交的帖子不论长短都收，正文末尾追加紧凑成交行，
  如「〔成交A〕2010-05-21 买 漳州发展 000753 6.952×60000」。C 级和推算成交不追加。
- 引用别人的话不收（quoted 字段和正文里的 [quote] 段都去掉）；去重按清洗后的正文，完全相同只留最早一条。
- 没有发帖时间的帖子：能从对应成交或配图地址推出日期的用推出的日期，推不出的不收。

原料只当数据读，产物只在本机。
用法：python scripts/mentor_persona_source.py [--mentor ghzw]   # 不带 --mentor 处理全部人物
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from mentor_data_common import DATA, LOCAL, read_jsonl  # noqa: E402

OUT = LOCAL / "mentor-raw" / "originals-v2"
MIN_CHARS = 40
MENTORS = ["ghzw", "tuixue", "tgb-103830", "tgb-1116585", "tgb-134434", "tgb-154034", "tgb-2101931", "tgb-2497199",
           "tgb-2702847", "tgb-368985", "tgb-4223", "tgb-464623", "tgb-494469", "tgb-591447", "tgb-882257"]

PLACEHOLDER = re.compile(r"［[^］\n]{1,6}］|\[(?:图片|视频|淘股吧|表情|附件|板凳|沙发|地板|第\d+楼)\]|\[引用[^\]\n]{0,12}\]")
QUOTE_CLOSED = re.compile(r"\[quote\].*?\[/quote\]", re.S)
QUOTE_OPEN = re.compile(r"\[quote\].*?(?:\n[=\-—_]{6,}[^\n]*\n|\n\s*\n|$)", re.S)
SEPARATOR = re.compile(r"^[=\-—_]{6,}\s*$", re.M)
IMG_DATE = re.compile(r"/img/(\d{4})/(\d{2})/(\d{2})/")


def clean(text: str | None) -> str:
    t = QUOTE_CLOSED.sub("", text or "")
    t = QUOTE_OPEN.sub("\n", t)
    t = PLACEHOLDER.sub("", t)
    t = SEPARATOR.sub("", t)
    t = re.sub(r"[ \t　]+", " ", t)
    t = re.sub(r"\n\s*\n+", "\n", t)
    return t.strip()


def num(x: float) -> str:
    return f"{x:.3f}".rstrip("0").rstrip(".")


def trade_line(t: dict) -> str:
    side = {"buy": "买", "sell": "卖"}.get(t.get("side"), t.get("side") or "?")
    name = t.get("name_that_day") or t.get("name_on_image") or ""
    price = num(t["price"]) if t.get("price") is not None else "?"
    qty = num(t["qty"]) if t.get("qty") is not None else "?"
    return f"〔成交{t['verify']}〕{t['date']} {side} {name} {t.get('code') or ''} {price}×{qty}".replace("  ", " ")


def good_trades(path: Path) -> dict[str, list[dict]]:
    """交割图 A/B 级成交，按配图 sha 归组，同一笔只留一次。"""
    by_img: dict[str, list[dict]] = {}
    seen: set = set()
    if not path.exists():
        return by_img
    for t in read_jsonl(path):
        if t.get("source") != "deal-image" or t.get("verify") not in ("A", "B") or not t.get("image_sha"):
            continue
        key = (t["image_sha"], t.get("date"), t.get("time"), t.get("code"), t.get("side"), t.get("price"), t.get("qty"))
        if key in seen:
            continue
        seen.add(key)
        by_img.setdefault(t["image_sha"], []).append(t)
    for rows in by_img.values():
        rows.sort(key=lambda t: (t.get("date") or "", t.get("time") or ""))
    return by_img


def post_date(post: dict, trades: list[dict]) -> str | None:
    if post.get("published_at"):
        return post["published_at"].replace("T", " ")[:16]
    if trades:
        return max(t["date"] for t in trades)
    for url in post.get("image_urls") or []:
        m = IMG_DATE.search(url)
        if m:
            return "-".join(m.groups())
    return None


def build(mentor: str, data: Path = DATA) -> dict:
    folder = data / mentor
    by_img = good_trades(folder / "trades.jsonl")
    name = None
    kept: dict[str, dict] = {}
    stats = {"posts": 0, "short": 0, "undated": 0, "dup": 0, "withTrades": 0}
    for p in read_jsonl(folder / "posts.jsonl"):
        stats["posts"] += 1
        name = name or p.get("author_name")
        body = clean(p.get("text"))
        trades = [t for sha in (p.get("image_sha") or []) for t in by_img.get(sha, [])]
        if len(body) < MIN_CHARS and not trades:
            stats["short"] += 1
            continue
        date = post_date(p, trades)
        if not date:
            stats["undated"] += 1
            continue
        summary = p.get("body_status") == "index_summary_only"
        title = (p.get("topic_title") or "").strip()
        source = (title + " · 摘要") if summary else title
        key = body if body else "\0" + "|".join(p.get("image_sha") or [])
        row = {"date": date, "source": source, "url": p.get("source_url"), "text": body, "_trades": trades}
        old = kept.get(key)
        if old is not None:
            stats["dup"] += 1
            if date < old["date"]:
                row["_trades"] = old["_trades"] + [t for t in trades if t not in old["_trades"]]
                kept[key] = row
            else:
                old["_trades"] += [t for t in trades if t not in old["_trades"]]
            continue
        kept[key] = row
    quotes = []
    for row in sorted(kept.values(), key=lambda r: r["date"]):
        trades = row.pop("_trades")
        if trades:
            stats["withTrades"] += 1
            lines = []
            for t in trades:
                line = trade_line(t)
                if line not in lines:
                    lines.append(line)
            row["text"] = (row["text"] + "\n" if row["text"] else "") + "\n".join(lines)
        quotes.append(row)
    return {"name": name or mentor, "quotes": quotes, "stats": stats}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mentor")
    args = parser.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    for mentor in [args.mentor] if args.mentor else MENTORS:
        pack = build(mentor)
        stats = pack.pop("stats")
        (OUT / f"{mentor}.json").write_text(json.dumps(pack, ensure_ascii=False))
        chars = sum(len(q["text"]) for q in pack["quotes"])
        print(f"{mentor}\t{pack['name']}\t收录 {len(pack['quotes'])} 条\t{chars} 字\t带成交 {stats['withTrades']} 条"
              f"\t（原帖 {stats['posts']}，过短 {stats['short']}，无日期 {stats['undated']}，重复 {stats['dup']}）")


if __name__ == "__main__":
    main()
