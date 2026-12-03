"""退学炒股（tuixue）旧数据包的适配：把包里本人主帖配图登记成补充图片，供 mentor_data_images.py 归属。

  python -I scripts/mentor_data_tuixue_zip.py --zip <tuixue_data_20261118.zip> --extract .local/mentor-raw/tuixue-zip

- 只用 Python zipfile 读取 dump/ 下的图片和数据文件，包里的 101 个 .py 脚本一概不解压、不执行。
- 归属只认两种：包里 img_deal_meta.json / img_floors_scan.jsonl 记着的本人楼层配图（只看楼主 lookuser 抓取的楼层），
  以及 all_post_imgs.json 记着的本人主帖配图（文件名即图片地址的日期与 id）。其余图片不归属。
- 产出 .local/mentor-data/tuixue/extra-images.json：[{file, sha256, author_id, tid, reply_id, published_at, url, origin}]。
- 包里派生的成交表（deals_*.csv）不是原始交割，只在 report 里用作对照，不并入成交表。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from mentor_data_common import ALIASES, DATA, write_json  # noqa: E402

KEEP = (".png", ".jpg", ".json", ".jsonl", ".csv")


def extract(zip_path: Path, dest: Path) -> None:
    with zipfile.ZipFile(zip_path) as z:
        for name in z.namelist():
            if not name.startswith("dump/") or ".." in name or not name.lower().endswith(KEEP) or name == "dump/pct_map.json":
                continue
            out = dest / name
            if out.exists():
                continue
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(z.read(name))


def url_of_file(fname: str) -> str | None:
    """2015_08_17_6qx075wv6gqc.png_760w.png → https://image.tgb.cn/img/2015/08/17/6qx075wv6gqc.png_760w.png"""
    m = re.match(r"^(\d{4})_(\d{2})_(\d{2})_(.+)$", fname)
    return f"https://image.tgb.cn/img/{m.group(1)}/{m.group(2)}/{m.group(3)}/{m.group(4)}" if m else None


def build(dest: Path) -> list[dict]:
    dump = dest / "dump"
    uid = ALIASES["tuixue"][0]
    out = []
    floors = {}
    for p in ("img_deal_meta.json",):
        for r in json.loads((dump / p).read_text("utf-8")):
            floors[r["file"]] = r
    own_urls = set(json.loads((dump / "all_post_imgs.json").read_text("utf-8")))
    for sub in ("imgs_deal", "imgs_all", "imgs"):
        d = dump / sub
        if not d.is_dir():
            continue
        for f in sorted(os.listdir(d)):
            path = d / f
            meta = floors.get(f)
            url = meta["url"] if meta else url_of_file(f)
            if meta:
                origin = "本人楼层配图（包内 img_deal_meta.json）"
                tid, floor, published = meta["tid"], meta.get("floor"), meta.get("date")
            elif url and url in own_urls:
                origin = "本人主帖配图（包内 all_post_imgs.json）"
                tid, floor = None, None
                m = re.match(r"^(\d{4})_(\d{2})_(\d{2})_", f)
                published = f"{m.group(1)}-{m.group(2)}-{m.group(3)}" if m else None
            else:
                continue
            out.append({"file": str(path), "sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "author_id": uid, "tid": tid,
                        "reply_id": None, "floor": floor, "published_at": published, "url": url, "origin": origin,
                        "source_page": "tuixue_data_20261118.zip"})
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--zip", required=True)
    ap.add_argument("--extract", required=True, help="解压目录（与原料、脚本目录分开）")
    a = ap.parse_args()
    dest = Path(a.extract).resolve()
    extract(Path(a.zip), dest)
    rows = build(dest)
    (DATA / "tuixue").mkdir(parents=True, exist_ok=True)
    write_json(DATA / "tuixue" / "extra-images.json", rows)
    print(f"登记本人配图 {len(rows)} 张")


if __name__ == "__main__":
    main()
