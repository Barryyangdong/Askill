"""人物发言表：合并原包整帖、各轮补采正文、官方回帖索引，按 (tid, reply_id) 去重。

  python -I scripts/mentor_data_posts.py --mentor tgb-1116585

产出 .local/mentor-data/<人物>/posts.jsonl，一行一条：
  {id, author_uid, author_name, tid, topic_title, reply_id, published_at, text, quoted, image_sha, source_url, source, body_status}
- 正文以完整版优先：原包 > 补采 > 官方索引摘要；只有索引摘要的标 body_status=index_summary_only。
- 引用别人的话放进 quoted，不算本人的话；原文已失联的引用 quoted.text 为 null。
- 纯程序，不调模型。
"""
from __future__ import annotations

import argparse
import html
import re
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from mentor_data_common import Mentor, iter_dicts, mentor, parse_post_time, raw_json_files, read_json, read_jsonl, write_jsonl  # noqa: E402

UNAVAILABLE = "[引用原文已无法访问]"
QUOTE = re.compile(r"\[quote\]\s*原贴由(?P<author>.+?)在(?P<date>\d{4}-\d{2}-\d{2}[\s\xa0]+\d{2}:\d{2}:\d{2})发表(?P<text>.*?)(?:\[/quote\]?|\[/quot?e?$|\[/?$|$)", re.S)
INDEX_TAIL = re.compile(r"\s*\(\d+\)\s*$")
HREF = re.compile(r"/a/(?P<tid>[0-9A-Za-z]+)/(?P<rid>\d+)")


def clean(text: str | None) -> str:
    text = (text or "").replace("\xa0", " ").replace("\r", "")
    text = re.sub(r"[ \t]+\n", "\n", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def split_quote(body: str) -> tuple[str, dict | None]:
    """把正文拆成「本人的话」和被引用的话。

    原包正文里引用原文常被站点替换成「[引用原文已无法访问]」；索引摘要里保留了「[quote]原贴由X在…发表…[/quote]」。
    """
    body = body or ""
    m = QUOTE.search(body)
    if m:
        own = (body[: m.start()] + body[m.end():]).replace(UNAVAILABLE, "")
        quoted_text = clean(m.group("text"))
        partial = not re.search(r"\[/quote\]", body[m.start():])
        return clean(own), {"author": m.group("author").strip(), "text": quoted_text or None, "partial": partial}
    if UNAVAILABLE in body or "[引用" in body:
        own = re.sub(r"\[引用[^\]]*\]?", "", body.replace(UNAVAILABLE, ""))
        return clean(own), {"author": None, "text": None, "partial": True}
    return clean(body), None


def index_excerpt(excerpt: str) -> str:
    return INDEX_TAIL.sub("", (excerpt or "").replace("\t", "")).strip()


class ImageShas:
    def __init__(self, m: Mentor):
        self.by_url: dict[str, str] = {}
        prov = m.raw / "image-provenance.json"
        for r in read_json(prov) if prov.exists() else []:
            if r.get("person") in m.person_ids:
                s = r.get("actual_sha256") or r.get("expected_sha256")
                for u in (r.get("url"), r.get("downloaded_url")):
                    if u and s:
                        self.by_url[u] = s
        for _rel, data in raw_json_files(m.raw):
            for r in iter_dicts(data):
                s = r.get("sha256") or r.get("actual_sha256")
                if s and isinstance(s, str):
                    for u in (r.get("url"), r.get("downloaded_url"), r.get("effective_url")):
                        if isinstance(u, str) and u:
                            self.by_url.setdefault(u, s)
        for d in m.package_dirs:
            p = d / "images.json"
            for r in read_json(p) if p.exists() else []:
                if r.get("url") and r.get("sha256"):
                    self.by_url.setdefault(r["url"], r["sha256"])

    def of(self, urls) -> list[str]:
        out = []
        for u in urls or []:
            u = u.get("url") if isinstance(u, dict) else u
            s = self.by_url.get(u) if u else None
            if s and s not in out:
                out.append(s)
        return out


def package_posts(m: Mentor, shas: ImageShas) -> list[dict]:
    rows = []
    for d in m.package_dirs:
        post = read_json(d / "post.json")
        title = post.get("title")
        tid = post.get("tid") or d.name
        parent_names = {}
        for name in ("对话关联.json", "引用待核.json"):
            p = d / name
            for r in read_json(p) if p.exists() else []:
                if r.get("name") and r.get("reply_id") not in parent_names:
                    parent_names[r["reply_id"]] = (r["name"], name == "对话关联.json")
        if str(post.get("user_id")) == m.uid:
            text, quoted = split_quote(post.get("body"))
            rows.append(make(m, tid, title, None, post.get("date"), text, quoted, shas.of(post.get("images")), post.get("source"), "original-package", "full"))
        for r in read_jsonl(d / "replies.jsonl"):
            if str(r.get("user_id")) != m.uid:
                continue
            text, quoted = split_quote(r.get("body"))
            if quoted and not quoted["author"] and r["reply_id"] in parent_names:
                name, verified = parent_names[r["reply_id"]]
                quoted["author"] = name
                quoted["author_basis"] = "verified_dialog" if verified else "page_mention_unverified"
            url = r.get("source") or post.get("source")
            rows.append(make(m, tid, title, r["reply_id"], r.get("date"), text, quoted, shas.of(r.get("images")), f"{url}#gtgioMsg{r['reply_id']}", "original-package", "full"))
    return rows


def recovered_posts(m: Mentor) -> list[dict]:
    """原包以外各轮补采里带作者 UID 与正文的楼层（只认 UID 等于本人的）。主帖没有 reply_id，按 tid 记为 main。"""
    rows = []
    for rel, data in raw_json_files(m.raw):
        for r in iter_dicts(data):
            uid = str(r.get("author_id") or r.get("user_id") or r.get("uid") or "")
            if uid != m.uid:
                continue
            body = r.get("body_text") if r.get("body_text") is not None else r.get("bodyText")
            raw_html = r.get("body_html") or r.get("bodyHtml") or ""
            if body is None and not raw_html:
                continue
            rid = r.get("reply_id") or r.get("replyId")
            tid = r.get("tid") or (re.search(r"/a/([0-9A-Za-z]+)", r.get("source_url") or r.get("sourceUrl") or "") or [None, None])[1]
            if not tid or (not rid and not r.get("title")):
                continue
            text_src = html.unescape(re.sub(r"<br\s*/?>", "\n", re.sub(r"<(?!br)[^>]+>", "", raw_html))) if raw_html else body
            text, quoted = split_quote(text_src)
            urls = r.get("image_urls") or r.get("imageUrls") or re.findall(r"https?://image\.tgb\.cn/[^\"'\s>]+", raw_html)
            rows.append(make(m, tid, r.get("title"), str(rid) if rid else None, r.get("published_at") or r.get("date"), text, quoted, [],
                             r.get("source_url") or r.get("sourceUrl"), "recovered", "full", origin=rel, image_urls=urls))
    return rows


def index_rows(m: Mentor) -> list[dict]:
    """官方「最新跟帖」索引（moreReplyMod?userID=<uid>）：整份文件声明是本人 UID 的，或逐行作者名等于本人的。"""
    rows = []
    for rel, data in raw_json_files(m.raw):
        items: list[dict] = []
        if isinstance(data, dict):
            src = str(data.get("source") or data.get("source_url") or "")
            if f"userID={m.uid}" in src or str(data.get("author_id") or "") == m.uid:
                rows_ = data.get("rows") if isinstance(data.get("rows"), list) else []
                pages = data.get("index_pages") if isinstance(data.get("index_pages"), list) else []
                items = [r for r in rows_ if isinstance(r, dict)] + [r for pg in pages if isinstance(pg, dict) for r in pg.get("rows") or [] if isinstance(r, dict)]
        elif isinstance(data, list) and m.name:
            items = [r for r in data if isinstance(r, dict) and r.get("name") == m.name and "excerpt" in r and r.get("href")]
        for r in items:
            h = HREF.search(r.get("href") or "")
            if not h:
                continue
            excerpt = index_excerpt(r.get("excerpt"))
            text, quoted = split_quote(excerpt)
            rows.append(make(m, h["tid"], r.get("title"), h["rid"], r.get("date"), text, quoted, [], f"https://m.tgb.cn{r['href']}",
                             "index-summary-only", "index_summary_only", origin=rel))
    return rows


def make(m: Mentor, tid, title, reply_id, published, text, quoted, image_sha, url, source, status, origin=None, image_urls=None) -> dict:
    row = {
        "id": f"{tid}-{reply_id}" if reply_id else f"{tid}-main",
        "author_uid": m.uid, "author_name": m.name, "tid": tid, "topic_title": title, "reply_id": reply_id,
        "published_at": parse_post_time(published), "text": text, "quoted": quoted, "image_sha": image_sha,
        "source_url": url, "source": source, "body_status": status,
    }
    if origin:
        row["origin"] = origin
    if image_urls:
        row["image_urls"] = image_urls
    return row


def merge(package: list[dict], recovered: list[dict], index: list[dict]) -> tuple[list[dict], dict]:
    rank = {"original-package": 0, "recovered": 1, "index-summary-only": 2}
    by: dict[str, dict] = {}
    for row in sorted(package + recovered + index, key=lambda r: rank[r["source"]]):
        key = row["id"]
        have = by.get(key)
        if have is None:
            by[key] = row
            continue
        # 补齐完整版缺的字段：主题标题、索引里保留的引用原话
        if not have.get("topic_title") and row.get("topic_title"):
            have["topic_title"] = row["topic_title"]
        q_new, q_have = row.get("quoted"), have.get("quoted")
        if q_new and q_new.get("text") and (not q_have or not q_have.get("text")):
            merged = dict(q_new)
            if q_have and q_have.get("author") and not merged.get("author"):
                merged["author"] = q_have["author"]
            merged["from_index_excerpt"] = True
            have["quoted"] = merged
        if not have.get("published_at") and row.get("published_at"):
            have["published_at"] = row["published_at"]
    out = sorted(by.values(), key=lambda r: (r["published_at"] or "", r["id"]))
    stats = {
        "index_total": len({r["id"] for r in index}),
        "full": sum(r["body_status"] == "full" for r in out),
        "index_summary_only": sum(r["body_status"] == "index_summary_only" for r in out),
        "by_source": dict(Counter(r["source"] for r in out)),
        "index_ids_with_full_text": len({r["id"] for r in index} & {r["id"] for r in out if r["body_status"] == "full"}),
        "full_not_in_index": len({r["id"] for r in out if r["body_status"] == "full" and r["reply_id"]} - {r["id"] for r in index}),
    }
    return out, stats


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mentor", required=True)
    ap.add_argument("--raw")
    a = ap.parse_args()
    m = mentor(a.mentor, a.raw)
    shas = ImageShas(m)
    recovered = recovered_posts(m)
    for r in recovered:
        r["image_sha"] = shas.of(r.get("image_urls"))
    rows, stats = merge(package_posts(m, shas), recovered, index_rows(m))
    n = write_jsonl(m.out / "posts.jsonl", rows)
    from mentor_data_common import write_json
    write_json(m.out / "posts-stats.json", stats)
    print(f"发言 {n} 条", stats)


if __name__ == "__main__":
    main()
