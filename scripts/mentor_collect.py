"""收集一位选手在淘股吧公开页面上的近期主帖和楼内本人回复，整理成蒸馏用的原料。

维护者用来给档案补新语料：未登录、单线程、限速、带缓存；只读公开页面，遇到「登录可查看全文」只留公开的那一段，
遇到限频页立刻停并写下标记。原文只留在本机 .local/mentor-raw/<人物>/，不进仓库、不随包发布。

用法：python scripts/mentor_collect.py <人物id> <淘股吧uid> <昵称> [--posts 30] [--pages 3]
"""
from __future__ import annotations

import argparse
import fcntl
import hashlib
import html
import json
import random
import re
import subprocess
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / ".local" / "mentor-raw"
CACHE = RAW / "web-cache"
SITE = "https://www.tgb.cn"
AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36"
GAP = (7.0, 12.0)
FRESH_HOURS = 12


class Blocked(RuntimeError):
    """站点提示访问过频或要求验证：停止本次收集。"""


def fetch(url: str) -> str:
    CACHE.mkdir(parents=True, exist_ok=True)
    blocked = CACHE / "BLOCKED"
    if blocked.exists():
        raise Blocked("上次被限频，先确认可以继续再删掉 " + str(blocked))
    file = CACHE / (hashlib.md5(url.encode()).hexdigest() + ".html")
    # 列表页会变，隔半天重取；帖子页读过就不再请求
    listing = "/blog/" in url
    if file.exists() and not (listing and time.time() - file.stat().st_mtime > FRESH_HOURS * 3600):
        return file.read_text(encoding="utf8", errors="ignore")
    with (CACHE / "lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        last = CACHE / "last"
        if last.exists():
            time.sleep(max(0.0, random.uniform(*GAP) - (time.time() - last.stat().st_mtime)))
        part = file.with_suffix(".part")
        done = subprocess.run(
            ["curl", "-sL", "-A", AGENT, "-m", "30", "-o", str(part), "-w", "%{http_code} %{url_effective}", url],
            capture_output=True, text=True, check=False).stdout
        last.touch()
    code, _, landed = done.partition(" ")
    if code in ("403", "429") or "userAccessBlockError" in landed:
        blocked.write_text(done + " " + time.ctime(), encoding="utf8")
        raise Blocked("被限频，已停：" + done)
    if code != "200" or "sso.tgb.cn" in landed:
        part.unlink(missing_ok=True)
        return ""
    part.rename(file)
    return file.read_text(encoding="utf8", errors="ignore")


def plain(fragment: str) -> str:
    fragment = re.sub(r"<(script|style)[\s\S]*?</\1>", "", fragment)
    fragment = re.sub(r"<(br|/p|/div|/li)[^>]*>", "\n", fragment)
    out = html.unescape(re.sub(r"<[^>]+>", "", fragment)).replace("\xa0", " ").replace("\u3000", " ")
    return re.sub(r"\s*\n\s*", "\n", re.sub(r"[ \t]+", " ", out)).strip()


def topics(page: str) -> list[tuple[str, str]]:
    rows, seen = [], set()
    for tid, title in re.findall(r'<a[^>]+href="/?a/([0-9A-Za-z]+)"[^>]*>([\s\S]*?)</a>', page):
        name = plain(title)
        if name and tid not in seen:
            seen.add(tid)
            rows.append((tid, name))
    return rows


def main_post(page: str) -> tuple[str, str, list[str], bool]:
    """主帖：日期、正文、图片、是不是只公开了开头。"""
    i = page.find("展开</") if "展开</" in page else page.find("淘股吧原创")
    stop = page.find("话题与分类", i)
    start = page.rfind('id="first"', 0, stop)
    start = page.find(">", start) + 1 if start > 0 else i
    block = page[start:stop if stop > 0 else start + 60_000]
    when = re.search(r"20\d\d-\d\d-\d\d \d\d:\d\d", plain(page[page.find("stockTitle"):stop]) or "")
    images = re.findall(r'data-original="(https://image\.tgb\.cn/img/[^"]+)"', block)
    text = re.sub(r"^.*?展开\n", "", plain(block), flags=re.S)
    text = re.sub(r"\[?淘股吧\]?\n?|打赏Ta\n?", "", text).strip()
    return (when[0] if when else "", re.sub(r"\n?登录可查看全文.*$", "", text, flags=re.S), images, "登录可查看全文" in page)


def own_replies(page: str, uid: str) -> list[dict]:
    out = []
    for m in re.finditer(r'<div id="gioMsg_R_(\d+)"[^>]*subject="([^"]*)"[^>]*userID="(\d+)"[^>]*>', page):
        if m[3] != uid:
            continue
        follow = page[m.end():m.end() + 20_000]
        nxt = follow.find('id="gioMsg_R_')
        follow = follow[:nxt] if nxt > 0 else follow
        when = re.search(r"20\d\d-\d\d-\d\d \d\d:\d\d", follow)
        # 他回的是谁、回了什么：被引的那一句在楼层正文后面
        quoted = re.search(r'class="[^"]*(?:quote|replyed|comment-data-quote)[^"]*"[^>]*>([\s\S]{0,3000}?)</div>\s*</div>', follow)
        out.append({"reply": m[1], "date": when[0] if when else "", "text": plain(html.unescape(m[2])),
                    "asked": plain(quoted[1])[:300] if quoted else ""})
    return out


def page_count(page: str) -> int:
    found = re.search(r'data-page-num="(\d+)"', page)
    return int(found[1]) if found else 1


def collect(mentor: str, uid: str, name: str, posts: int, pages: int) -> dict:
    home = fetch(f"{SITE}/blog/{uid}")
    rows: list[dict] = []
    for tid, title in topics(home)[:posts]:
        first = fetch(f"{SITE}/a/{tid}")
        if not first:
            continue
        when, text, images, partial = main_post(first)
        url = f"{SITE}/a/{tid}"
        rows.append({"date": when, "title": title, "text": text, "url": url, "images": images, "partial": partial})
        for n in range(1, min(page_count(first), pages) + 1):
            page = first if n == 1 else fetch(f"{url}-{n}?type=Z")
            for r in own_replies(page, uid):
                rows.append({"date": r["date"], "title": title + " · 回复", "text": r["text"], "asked": r["asked"],
                             "url": f"{url}/{r['reply']}#{r['reply']}", "images": [], "partial": False})
    rows = [r for r in rows if r["text"] or r["images"]]
    rows.sort(key=lambda r: r["date"])
    home_dir = RAW / mentor
    home_dir.mkdir(parents=True, exist_ok=True)
    for i, r in enumerate(rows):
        r["i"] = i
    (home_dir / "index.json").write_text(json.dumps(
        [{k: r[k] for k in ("i", "date", "title", "url", "images", "partial")} for r in rows], ensure_ascii=False, indent=1), encoding="utf8")
    (home_dir / "train.txt").write_text("\n\n".join(
        f"[{r['i']}] {r['date']} 《{r['title']}》{'（只公开了开头）' if r['partial'] else ''}"
        + (f"\n（有人问：{r['asked']}）" if r.get("asked") else "") + f"\n{r['text']}"
        + (f"\n（配图 {len(r['images'])} 张）" if r["images"] else "") for r in rows), encoding="utf8")
    days = [r["date"][:10] for r in rows if r["date"]]
    basis = {"id": mentor, "name": name, "quotes": len(rows), "from": min(days, default=""), "to": max(days, default="")}
    (home_dir / "basis.json").write_text(json.dumps(basis, ensure_ascii=False), encoding="utf8")
    return basis


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("mentor")
    ap.add_argument("uid")
    ap.add_argument("name")
    ap.add_argument("--posts", type=int, default=30)
    ap.add_argument("--pages", type=int, default=3)
    a = ap.parse_args()
    try:
        print(json.dumps(collect(a.mentor, a.uid, a.name, a.posts, a.pages), ensure_ascii=False))
    except Blocked as stop:
        raise SystemExit(str(stop)) from stop
