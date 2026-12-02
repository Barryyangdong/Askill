"""人物图片：去重、归属、挑交易类候选做本机 OCR、按表头关键词程序分类。

  python -I scripts/mentor_data_images.py --mentor tgb-1116585 [--stage all|index|ocr|classify] [--limit N]

产出（.local/mentor-data/<人物>/）：
  images.jsonl              每张去重图片一行：sha、文件、帖子归属、Codex 分类、是否 OCR、程序分类与命中的表头词
  image-disagreements.jsonl Codex 分类与程序分类不一致的图片
OCR 结果按 sha 缓存在 .local/mentor-data/ocr-cache/，跨人物复用、可断点续跑。
只对「可能是交易类」的图做 OCR：Codex 标成持仓 / 成交 / 委托 / 资金 / 收益类的、Codex 没分过类的。
Codex 标成纯文字、行情图、生活照的不做。
"""
from __future__ import annotations

import argparse
import hashlib
import os
import re
import subprocess
import sys
import time
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from mentor_data_common import DATA, OCR_CACHE, ROOT, Mentor, iter_dicts, mentor, parse_post_time, raw_json_files, read_json, read_jsonl, write_json, write_jsonl  # noqa: E402

IMAGE_EXT = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp"}
SWIFT_SRC = ROOT / "scripts" / "mentor_ocr.swift"
OCR_BIN = DATA / "bin" / "mentor_ocr"

# Codex 图片类型 → 粗类。没列到的按 other。
CODEX_COARSE = {
    "holdings": ("holdings", "zero_holdings", "zero_visible_holdings", "zero_position", "position_snapshot"),
    "asset": ("asset_snapshot", "asset_summary"),
    "deal": ("execution_table", "trade_history", "settlement", "execution_summary", "trade_row"),
    "order": ("order",),
    "pnl": ("performance", "closed_position_summary"),
    "transfer": ("bank_transfer", "repayment", "loan_repayment"),
    "text": ("text", "reflection", "outlook", "self_reported", "self_authored"),
}
CODEX_LABEL = {"持仓类候选": "holdings", "委托类候选": "order", "成交类候选": "deal", "收益类候选": "pnl", "资金类候选": "transfer"}
TRADEISH = {"holdings", "asset", "deal", "order", "pnl", "transfer"}


def codex_coarse(image_type: str | None) -> str | None:
    if not image_type:
        return None
    t = image_type.lower()
    if "self_reported" in t or "self_authored" in t or "self_made" in t:
        return "text" if "performance" not in t else "pnl"
    for word, coarse in (("成交", "deal"), ("委托", "order"), ("持仓", "holdings"), ("资金", "asset"), ("文字", "text")):
        if word in t:
            return coarse
    if "lottery" in t or "market" in t:
        return "other"
    # 委托表里带成交列的（orders_with_filled_rows）归 order；纯执行表归 deal
    if "order" in t:
        return "order"
    for coarse, keys in CODEX_COARSE.items():
        if any(k in t for k in keys):
            return coarse
    return "other"


# 程序分类：先看能不能按版面认出表头（叠行模板 / 单行表），认出了就按表的种类；
# 认不出再看页面标题词。App 底部的菜单按钮（撤单、银证转账、清仓股票）每页都有，不能单独作依据。
TITLE_RULES: list[tuple[str, tuple[str, ...], int]] = [
    ("deal", ("历史成交", "当日成交", "成交查询", "成交日期", "交割单", "交割日期", "对账单", "发生金额"), 1),
    ("order", ("历史委托", "当日委托", "委托查询", "委托时间", "委托日期"), 1),
    ("holdings", ("证券余额", "股票余额", "持仓数量", "可用数量", "参考市值", "成本价", "参考盈亏", "浮动盈亏", "持仓盈亏", "持仓/可用", "成本/现价", "我的持仓", "持仓"), 2),
    ("asset", ("总资产", "可用资金", "可取资金", "资金余额", "总市值", "可用余额", "可取", "我的资产", "仓位"), 2),
    ("transfer", ("银行转证券", "证券转银行", "转账流水", "资金流水", "转账记录", "直接还款"), 1),
    ("pnl", ("清仓分析", "收益曲线", "月收益", "收益走势", "累计收益", "收益率走势", "盈亏日历", "清仓盈亏", "月度收益率", "跑赢上证", "实现总盈亏", "收益率："), 1),
]
MENU_WORDS = ("撤单", "银证转账", "清仓股票", "当日盈亏排行", "资产分析", "买入", "卖出")


def classify_ocr(ocr: dict) -> tuple[str, list[str]]:
    """OCR 结果 → (类别, 依据)。依据是认出的模板名或命中的标题词，不看数字。"""
    from mentor_data_tables import parse_single, parse_stacked

    from mentor_data_tables import parse_closed_trades

    ct = parse_closed_trades(ocr)
    if ct and ct["records"]:
        return "deal", [ct["template"]]
    st = parse_stacked(ocr)
    if st:
        return st["kind"], [st["template"]]
    sg = parse_single(ocr)
    if sg and sg["records"]:
        return sg["kind"], [sg["template"]]
    from mentor_data_tables import parse_pc_rows

    pc = parse_pc_rows(ocr)
    if pc:
        return pc["kind"], [pc["template"]]
    from mentor_data_tables import parse_rows_by_content

    rc = parse_rows_by_content(ocr)
    if rc:
        return rc["kind"], [rc["template"]]
    return classify_text([ln["text"] for ln in ocr.get("lines", [])])


def classify_text(lines: list[str]) -> tuple[str, list[str]]:
    text = "".join(re.sub(r"\s+", "", t) for t in lines)
    for word in MENU_WORDS:
        text = text.replace(word, "")
    for cls, words, min_hits in TITLE_RULES:
        hits = [w for w in words if w in text]
        if len(hits) >= min_hits:
            return cls, hits
    if len(re.findall(r"[一-鿿]", text)) >= 80 or (len(text) > 80 and not re.search(r"\d{3,}", text)):
        return "text", []
    return "other", []


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def hash_all(m: Mentor) -> dict[str, list[str]]:
    """原料目录下全部图片的 sha → 相对路径列表。按 (路径, 大小, 修改时间) 缓存。"""
    cache_path = m.out / "image-hash-cache.json"
    cache = read_json(cache_path) if cache_path.exists() else {}
    fresh: dict[str, list] = {}
    by_sha: dict[str, list[str]] = {}
    for root, _dirs, files in os.walk(m.raw):
        for f in files:
            p = Path(root) / f
            if p.suffix.lower() not in IMAGE_EXT:
                continue
            rel = str(p.relative_to(m.raw))
            st = p.stat()
            key = [st.st_size, int(st.st_mtime)]
            hit = cache.get(rel)
            digest = hit[2] if hit and hit[:2] == key else sha256(p)
            fresh[rel] = key + [digest]
            by_sha.setdefault(digest, []).append(rel)
    write_json(cache_path, fresh)
    return by_sha


def round_no(path: Path) -> int:
    m = re.search(r"round(\d+)", str(path))
    return int(m.group(1)) if m else 0


def codex_reviews(m: Mentor) -> dict[str, dict]:
    """各轮 Codex 核图结果（后轮覆盖前轮），只取本人物。"""
    found = sorted([p for p in m.raw.rglob("*.json") if re.search(r"(^|[-/])reviews(-part[-\d]*)?\.json$|-reviews\.json$", p.name)], key=round_no)
    out: dict[str, dict] = {}
    for p in found:
        try:
            data = read_json(p)
        except ValueError:
            continue
        rows = data if isinstance(data, list) else data.get("records", []) if isinstance(data, dict) else []
        for r in rows:
            if not isinstance(r, dict):
                continue
            mine = r.get("person") in m.person_ids or r.get("mentor_id") in m.person_ids or str(r.get("published_author_id") or "") == m.uid
            s = r.get("sha256") or r.get("actual_sha256")
            if not mine or not s:
                continue
            out[s] = {"image_type": r.get("image_type"), "file": str(p.relative_to(m.raw)), "verification": r.get("verification")}
    return out


def index(m: Mentor) -> list[dict]:
    by_sha = hash_all(m)
    prov: dict[str, list[dict]] = {}
    labels: dict[str, list[str]] = {}
    prov_path = m.raw / "image-provenance.json"
    for r in read_json(prov_path) if prov_path.exists() else []:
        if r.get("person") not in m.person_ids:
            continue
        s = r.get("actual_sha256") or r.get("expected_sha256")
        prov.setdefault(s, []).append({"tid": r.get("tid"), "reply_id": r.get("reply_id"), "published": parse_post_time(r.get("published")), "url": r.get("url")})
    idx_path = m.raw / "image-review-index.json"
    for r in read_json(idx_path) if idx_path.exists() else []:
        if r.get("person") in m.person_ids:
            labels[r.get("actual_sha256") or r.get("expected_sha256")] = r.get("ocr_candidate_labels") or []
    reviews = codex_reviews(m)
    package = [str(d.relative_to(m.raw)) for d in m.package_dirs]
    rows = []
    for s, paths in sorted(by_sha.items()):
        own_pkg = any(p.startswith(tuple(package)) for p in paths)
        if s not in prov and not own_pkg:
            continue  # 不是本人物原包里的图（别的人物补采、外部转载），不归属
        files = sorted(paths, key=lambda p: (not p.startswith("original-package"), p))
        review = reviews.get(s) or {}
        coarse = codex_coarse(review.get("image_type"))
        label_coarse = sorted({CODEX_LABEL[x] for x in labels.get(s, []) if x in CODEX_LABEL})
        rows.append({
            "sha": s, "file": files[0], "copies": len(files), "refs": prov.get(s, []),
            "codex_type": review.get("image_type"), "codex_coarse": coarse, "codex_labels": labels.get(s, []),
            "ocr_wanted": bool((coarse in TRADEISH) or (coarse is None) or (coarse in (None, "other") and label_coarse)),
            "origin": "package",
        })
    seen = {r["sha"] for r in rows}
    for s, sup in supplement_images(m).items():
        if s in seen:
            for r in rows:
                if r["sha"] == s:
                    r.setdefault("contexts", []).extend(sup["contexts"])
            continue
        rows.append({"sha": s, "file": sup["file"], "copies": 1, "refs": sup["refs"], "codex_type": sup["codex_type"],
                     "codex_coarse": codex_coarse(sup["codex_type"]), "codex_labels": [], "ocr_wanted": True,
                     "origin": "supplement", "contexts": sup["contexts"]})
    return rows


def _resolve(path: str | None, m: Mentor) -> Path | None:
    if not path:
        return None
    p = Path(path)
    if p.is_absolute() and p.exists():
        return p
    q = m.raw / path
    return q if q.exists() else None


def supplement_images(m: Mentor) -> dict[str, dict]:
    """原包以外、各轮补采里能直接归属到本人 UID 的图片（比赛帖楼层、官方比赛报单原图、本人回帖配图）。

    只认记录里明确写着本人 UID 的：记录本身 author_id / published_author_id 等于 UID（第三方转载、链接候选除外）、
    引用楼层的 author_id 等于 UID，或来源页是官方比赛页 lookeUserID=<UID>。第三方转载（韭研公社等）不归属。
    文件按记录路径找，sha 要与记录一致（记录没写 sha 的按文件算）。
    """
    out: dict[str, dict] = {}
    checked: dict[str, str | None] = {}
    sources = list(raw_json_files(m.raw))
    extra = m.out / "extra-images.json"  # 人物专属适配脚本登记的图片（如退学炒股旧数据包）
    if extra.exists():
        sources.append((str(extra.name), read_json(extra)))
    for rel, data in sources:
        for r in iter_dicts(data):
            fpath = r.get("file") or r.get("local_path") or r.get("path")
            if not isinstance(fpath, str) or Path(fpath).suffix.lower() not in IMAGE_EXT:
                continue
            refs = [x for x in r.get("references") or [] if isinstance(x, dict) and str(x.get("author_id")) == m.uid]
            official = f"lookeUserID={m.uid}" in str(r.get("source_page") or "")
            third = "third_party" in str(r.get("source_type") or "") or r.get("type") == "linked_image_candidate"
            direct = (str(r.get("author_id") or "") == m.uid or str(r.get("published_author_id") or "") == m.uid) and not third
            if not (refs or official or direct):
                continue
            f = _resolve(fpath, m)
            if not f:
                continue
            key = str(f)
            if key not in checked:
                checked[key] = sha256(f)
            actual = checked[key]
            want = r.get("sha256") or r.get("actual_sha256")
            if want and want != actual:
                continue
            ctx = {"codex_file": rel}
            if official:
                seq = re.search(r"spmatchSeq=(\d+)", r["source_page"])
                rep = r.get("reported_date") or (re.sub(r"^(\d{4})(\d{2})(\d{2}).*", r"\1-\2-\3", r["reported_at"]) if r.get("reported_at") else None)
                ctx.update({"kind": "official_report_image", "seq": seq and seq.group(1), "reported_date": rep})
            ref_rows = [{"tid": x.get("tid"), "reply_id": x.get("reply_id"), "published": parse_post_time(x.get("published_at")), "url": r.get("url")} for x in refs]
            if direct and not refs:
                tid = re.search(r"/a/([0-9A-Za-z]+)", r.get("source_url") or r.get("source_page") or "")
                ref_rows.append({"tid": r.get("tid") or (tid and tid.group(1)), "reply_id": r.get("reply_id"),
                                 "published": parse_post_time(r.get("published_at") or r.get("published")), "url": r.get("url")})
            if refs or direct:
                ctx["kind"] = ctx.get("kind") or "forum_reply_image"
            types = r.get("image_types") or ([r["image_type"]] if isinstance(r.get("image_type"), str) else [])
            entry = out.setdefault(actual, {"file": str(f), "refs": [], "contexts": [], "codex_type": None})
            entry["refs"] += [x for x in ref_rows if x not in entry["refs"]]
            if ctx not in entry["contexts"]:
                entry["contexts"].append(ctx)
            entry["codex_type"] = entry["codex_type"] or ("|".join(types) if types else None)
    return out


def ensure_binary() -> Path:
    if not OCR_BIN.exists() or OCR_BIN.stat().st_mtime < SWIFT_SRC.stat().st_mtime:
        OCR_BIN.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["swiftc", "-O", str(SWIFT_SRC), "-o", str(OCR_BIN)], check=True)
    return OCR_BIN


def run_ocr(m: Mentor, rows: list[dict], limit: int | None = None) -> None:
    todo = [r for r in rows if r["ocr_wanted"] and not (OCR_CACHE / f"{r['sha']}.json").exists()]
    if limit:
        todo = todo[:limit]
    print(f"OCR 待做 {len(todo)} 张（已缓存的跳过）", flush=True)
    if not todo:
        return
    OCR_CACHE.mkdir(parents=True, exist_ok=True)
    listing = m.out / "ocr-todo.tsv"
    listing.write_text("".join(f"{r['sha']}\t{m.raw / r['file']}\n" for r in todo), "utf-8")
    t0 = time.time()
    subprocess.run([str(ensure_binary()), "ocr", str(listing), str(OCR_CACHE)], check=True)
    print(f"OCR 用时 {time.time() - t0:.0f}s", flush=True)


FLIPPED = re.compile(r"^[0-9OoIlLZzSsかカhtTEbCq:：.\-]{6,}$")


def flipped_count(ocr: dict) -> int:
    """小图上 Vision 偶尔把整行数字倒过来认（「20170424」认成「かZかOLIOZ」），数一数这种行。"""
    n = 0
    for b in ocr.get("lines", []):
        t = re.sub(r"\s", "", b.get("text", ""))
        n += bool(FLIPPED.match(t)) and sum(c in "ZSLかカIOEh" for c in t) >= 3
    return n


def upscale_flipped(m: Mentor, rows: list[dict]) -> None:
    """倒读行 ≥3 的图整张放大 3 倍重认，原结果留作 <sha>.orig.json。放大后坐标仍是整图比例，表格解析不受影响。"""
    todo = []
    for r in rows:
        p = OCR_CACHE / f"{r['sha']}.json"
        if not (r["ocr_wanted"] and p.exists()):
            continue
        o = read_json(p)
        if o.get("upscale") or flipped_count(o) < 3:
            continue
        todo.append(r)
    if not todo:
        return
    tmp = m.out / "upscaled"
    (tmp / "cache").mkdir(parents=True, exist_ok=True)
    listing = tmp / "list.tsv"
    lines = []
    for r in todo:
        png = tmp / f"{r['sha']}.png"
        if png.exists() or subprocess.run([str(ensure_binary()), "crop", str(m.raw / r["file"]), str(png), "0", "0", "1", "1", "3"]).returncode == 0:
            lines.append(f"{r['sha']}\t{png}\n")
    listing.write_text("".join(lines), "utf-8")
    subprocess.run([str(ensure_binary()), "ocr", str(listing), str(tmp / "cache")], check=True)
    done = 0
    for r in todo:
        new = tmp / "cache" / f"{r['sha']}.json"
        if not new.exists():
            continue
        o = read_json(new)
        old = OCR_CACHE / f"{r['sha']}.json"
        old_o = read_json(old)
        if flipped_count(o) >= flipped_count(old_o):
            continue
        old.rename(OCR_CACHE / f"{r['sha']}.orig.json")
        o.update({"sha": r["sha"], "upscale": 3, "width": old_o.get("width"), "height": old_o.get("height")})
        write_json(old, o)
        done += 1
    print(f"倒读重认 {done}/{len(todo)} 张", flush=True)


def ocr_lines(sha: str) -> dict | None:
    p = OCR_CACHE / f"{sha}.json"
    return read_json(p) if p.exists() else None


def classify(m: Mentor, rows: list[dict]) -> tuple[list[dict], list[dict]]:
    disagree = []
    for r in rows:
        o = ocr_lines(r["sha"]) if r["ocr_wanted"] else None
        r["ocr"] = bool(o and "lines" in o)
        if not r["ocr"]:
            r["class"], r["class_hits"] = None, []
            continue
        cls, hits = classify_ocr(o)
        r["class"], r["class_hits"] = cls, hits
        cx = r["codex_coarse"]
        # holdings 与 asset 常在同一页，互相不算冲突；Codex 的「委托表带成交行」与程序的 deal/order 也互通
        same = cx == cls or {cx, cls} <= {"holdings", "asset"} or {cx, cls} <= {"deal", "order"}
        if cx is not None and not same:
            disagree.append({"sha": r["sha"], "file": r["file"], "codex_type": r["codex_type"], "codex_coarse": cx, "program_class": cls, "hits": hits})
    return rows, disagree


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mentor", required=True)
    ap.add_argument("--raw")
    ap.add_argument("--stage", default="all", choices=["all", "index", "ocr", "classify"])
    ap.add_argument("--limit", type=int)
    a = ap.parse_args()
    m = mentor(a.mentor, a.raw)
    path = m.out / "images.jsonl"
    rows = index(m) if a.stage in ("all", "index") or not path.exists() else list(read_jsonl(path))
    if a.stage in ("all", "index"):
        write_jsonl(path, rows)
        print(f"去重图片 {len(rows)} 张，计划 OCR {sum(r['ocr_wanted'] for r in rows)} 张")
    if a.stage in ("all", "ocr"):
        run_ocr(m, rows, a.limit)
        upscale_flipped(m, rows)
    if a.stage in ("all", "classify"):
        rows, disagree = classify(m, rows)
        write_jsonl(path, rows)
        write_jsonl(m.out / "image-disagreements.jsonl", disagree)
        print("程序分类", Counter(r["class"] for r in rows if r["ocr"]))
        print("与 Codex 不一致", len(disagree), Counter((d["codex_coarse"], d["program_class"]) for d in disagree).most_common(12))


if __name__ == "__main__":
    main()
