"""把一位人物的原帖切成蒸馏用的训练块和盲测用的留出块。

规则：按时间排序后取前约八成做训练，其余留出；分界落在自然日之间，同一天的帖子不会两边都有。
编号是按时间排序后的序号，档案里的 refs 用的就是它，所以排序方式不能改。
训练部分再切成若干块（每块不超过 --chunk 字），大体量人物分块读。
已经蒸馏过的人物用 --keep-train：训练范围保持原样，只把分界日当天的帖子从留出块里拿掉。

原帖只在本机（.local/mentor-raw/），产物也写在那里。
用法：python scripts/mentor_split.py --mentor tgb-134434 [--chunk 45000] [--keep-train]
      python scripts/mentor_split.py --mentor tgb-134434 --pack .local/mentor-raw/originals-v2/tgb-134434.json
--pack 指定原料（mentor_persona_source.py 的产物）；带 --pack 时先删掉该人物目录下旧的 train-*.txt、notes-*.md、behavior.json 再重切。
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / ".local" / "mentor-raw"


def fmt(rows: list[dict]) -> str:
    return "\n".join(f"[{x['i']}] {x.get('date', '')} 《{x.get('source', '')}》\n{x.get('text', '')}\n" for x in rows)


def split(quotes: list[dict], ratio: float = 0.8, train_count: int | None = None) -> tuple[list[dict], list[dict], list[dict]]:
    """返回 (训练, 留出, 因与训练同日而两边都不用的)。"""
    rows = sorted(quotes, key=lambda x: x.get("date", ""))
    for i, row in enumerate(rows):
        row["i"] = i
    day = lambda x: x.get("date", "")[:10]
    if train_count is not None:
        train, rest = rows[:train_count], rows[train_count:]
        edge = day(train[-1]) if train else ""
        return train, [x for x in rest if day(x) != edge], [x for x in rest if day(x) == edge]
    cut = int(len(rows) * ratio)
    while 0 < cut < len(rows) and day(rows[cut]) == day(rows[cut - 1]):
        cut += 1
    return rows[:cut], rows[cut:], []


def chunks(rows: list[dict], limit: int) -> list[list[dict]]:
    out: list[list[dict]] = [[]]
    size = 0
    for row in rows:
        n = len(row.get("text", ""))
        if out[-1] and size + n > limit:
            out.append([])
            size = 0
        out[-1].append(row)
        size += n
    return [c for c in out if c]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mentor", required=True)
    parser.add_argument("--chunk", type=int, default=45000)
    parser.add_argument("--keep-train", action="store_true")
    parser.add_argument("--pack", help="原料 json；不带时读 .local/mentor-raw/originals/<id>.json")
    args = parser.parse_args()
    pack = json.loads((Path(args.pack) if args.pack else RAW / "originals" / f"{args.mentor}.json").read_text())
    out = RAW / args.mentor
    out.mkdir(parents=True, exist_ok=True)
    if args.pack:
        for pattern in ("train-*.txt", "notes-*.md", "behavior.json"):
            for old in out.glob(pattern):
                old.unlink()
    kept = json.loads((out / "basis.json").read_text())["quotes"] if args.keep_train and (out / "basis.json").exists() else None
    train, hold, edge = split(pack["quotes"], train_count=kept)
    if not train or not hold:
        raise SystemExit(f"{args.mentor} 的原帖太少，切不出训练和留出两部分")
    assert train[-1]["date"][:10] < hold[0]["date"][:10], "分界没有落在自然日之间"
    for old in out.glob("train-*.txt"):
        old.unlink()
    (out / "train.txt").write_text(fmt(train))
    parts = chunks(train, args.chunk)
    for n, part in enumerate(parts, 1):
        (out / f"train-{n:02d}.txt").write_text(fmt(part))
    (out / "holdout.txt").write_text(fmt(hold))
    basis = {"id": args.mentor, "name": pack["name"], "quotes": len(train), "from": train[0]["date"][:10], "to": train[-1]["date"][:10], "holdoutFrom": hold[0]["date"][:10]}
    (out / "basis.json").write_text(json.dumps(basis, ensure_ascii=False))
    (out / "index.json").write_text(json.dumps([{"i": x["i"], "date": x.get("date"), "url": x.get("url")} for x in train + edge + hold]))
    print(args.mentor, pack["name"], f"训练 {len(train)} 条 {sum(len(x.get('text', '')) for x in train)} 字，{len(parts)} 块；留出 {len(hold)} 条；分界日弃用 {len(edge)} 条；", basis["to"], "→", basis["holdoutFrom"])


if __name__ == "__main__":
    main()
