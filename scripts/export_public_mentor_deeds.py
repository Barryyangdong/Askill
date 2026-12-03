"""Export the public part of the mentor「实际怎么做」tables into knowledge/mentors/deeds/<id>/.

What goes public (decided by the repository owner, 2026-12-03):
- trades.jsonl / positions.jsonl: the trades and closing positions each trader posted in public,
  trimmed to the fields the workbench reads. No local file paths.
- posts.jsonl: only the posts the page shows next to those trades — at most three per day on days
  with a trade or a position snapshot, each cut to a short excerpt and carrying its source link.

What stays local: full post text, every other post, images and crops, OCR, and images.jsonl
(it maps image hashes to local file paths). The workbench reads the local tables first when they
exist and falls back to these public ones otherwise.
"""
import argparse
import json
import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
POSTS_PER_DAY = 3
POST_CHARS = 160
DAY = re.compile(r"^\d{4}-\d{2}-\d{2}$")
ID = re.compile(r"^[a-z0-9-]+$")


def rows(path: Path):
    if not path.exists():
        return
    for line in path.read_text(encoding="utf8").splitlines():
        if line.strip():
            try:
                value = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(value, dict):
                yield value


def text(value):
    return value if isinstance(value, str) and value else None


def number(value):
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def excerpt(body: str, limit: int = POST_CHARS) -> str:
    """Same rule as postExcerpt in orchestrator/src/finance/mentor_trades.ts."""
    plain = re.sub(r"\[quote\][\s\S]*?\[/quote\]", "", body, flags=re.I)
    plain = re.sub(r"［图片］|\[图片\]", "", plain)
    plain = re.sub(r"\s+", " ", plain).strip()
    return plain[:limit] + "…" if len(plain) > limit else plain


def public_trade(r: dict):
    date = text(r.get("date"))
    if not date or not DAY.match(date):
        return None
    checks = r.get("checks") if isinstance(r.get("checks"), dict) else {}
    notes = checks.get("notes") if isinstance(checks.get("notes"), list) else []
    out = {
        "date": date, "time": text(r.get("time")), "code": text(r.get("code")),
        "name_that_day": text(r.get("name_that_day")), "name_on_image": text(r.get("name_on_image")),
        "side": r.get("side") if r.get("side") in ("buy", "sell") else None,
        "price": number(r.get("price")), "qty": number(r.get("qty")), "amount": number(r.get("amount")),
        "business": text(r.get("business")), "source": text(r.get("source")),
        "verify": r.get("verify") if r.get("verify") in ("A", "B", "C") else "C",
    }
    note = str(notes[0]) if notes else text(checks.get("note"))
    if note:
        out["checks"] = {"notes": [note]} if r.get("source") == "deal-image" else {"note": note}
    return out


def public_position(r: dict):
    date = text(r.get("date"))
    if not date or not DAY.match(date):
        return None
    return {
        "date": date, "code": text(r.get("code")),
        "name_that_day": text(r.get("name_that_day")), "name_on_image": text(r.get("name_on_image")),
        "qty": number(r.get("qty")),
    }


def cited_posts(posts, days: set[str]):
    """The posts the page would show on trade / position days, as excerpts with their links."""
    by_day: dict[str, list[dict]] = {}
    for r in posts:
        at = text(r.get("published_at"))
        if not at or not DAY.match(at[:10]) or at[:10] not in days:
            continue
        body = excerpt(text(r.get("text")) or "")
        url = text(r.get("source_url"))
        if not body or not url or not url.startswith("https://"):
            continue
        by_day.setdefault(at[:10], []).append({
            "published_at": at, "topic_title": text(r.get("topic_title")) or "", "text": body,
            "source_url": url, "body_status": text(r.get("body_status")),
        })
    out = []
    for day in sorted(by_day):
        picked = sorted(by_day[day], key=lambda p: (p["body_status"] == "index_summary_only", -len(p["text"])))[:POSTS_PER_DAY]
        out.extend(sorted(picked, key=lambda p: p["published_at"]))
    return out


def unique_trades(records):
    """Drop repeats of the same trade seen in several images, as the workbench does.

    Public rows carry no image hash, so this runs before it is dropped: trades without a time stay
    apart when they came from different images.
    """
    seen, out = set(), []
    for r in records:
        t = public_trade(r)
        if not t:
            continue
        image = r.get("image_sha") if not t["time"] else ""
        key = (t["date"], t["time"], t["code"], t["side"], t["price"], t["qty"], t["source"], image)
        if key in seen:
            continue
        seen.add(key)
        out.append(t)
    return out


def compact(item: dict) -> dict:
    return {k: v for k, v in item.items() if v is not None and not (k == "name_on_image" and v == item.get("name_that_day"))}


def write_jsonl(path: Path, items) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    lines = [json.dumps(compact(item), ensure_ascii=False, separators=(",", ":")) for item in items]
    path.write_text("".join(line + "\n" for line in lines), encoding="utf8")
    return len(lines)


def export(source: Path, destination: Path, mentor_ids: list[str]) -> dict:
    summary = {}
    for mentor in mentor_ids:
        if not ID.match(mentor):
            raise ValueError(f"Bad mentor id {mentor}")
        src = source / mentor
        if not (src / "trades.jsonl").exists():
            continue
        trades = unique_trades(rows(src / "trades.jsonl"))
        positions = [p for p in map(public_position, rows(src / "positions.jsonl")) if p]
        days = {t["date"] for t in trades} | {p["date"] for p in positions}
        posts = cited_posts(rows(src / "posts.jsonl"), days)
        out = destination / mentor
        summary[mentor] = {
            "trades": write_jsonl(out / "trades.jsonl", trades),
            "positions": write_jsonl(out / "positions.jsonl", positions),
            "posts": write_jsonl(out / "posts.jsonl", posts),
        }
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--source", type=Path, default=REPO / ".local" / "mentor-data")
    parser.add_argument("--destination", type=Path, default=REPO / "knowledge" / "mentors" / "deeds")
    args = parser.parse_args()
    ids = sorted(p.stem for p in (REPO / "knowledge" / "mentors").glob("*.json"))
    print(json.dumps(export(args.source, args.destination, ids), ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
