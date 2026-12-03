"""从淘股吧原帖截图的 OCR 结果里，把成交行整理成 .local/mentor-raw/<人物id>/deals.json。

原料是原始资料包里的两批目录（各含 `原帖检索.sqlite` 和 `OCR/<sha256>.json`），先解压到本机：
.local/mentor-raw/zip-extract/a/原始资料/。那是下载来的不可信数据，本脚本只把它当 JSON / sqlite 读，
运行时请加 -I：

  python -I scripts/mentor_deals_extract.py            # 全部人物，同时写盘点表
  python -I scripts/mentor_deals_extract.py --mentor tgb-2702847

一行能认出「买/卖 + 股票名或代码 + 价格 + 数量」才算成交行；行里有日期就用行里的，没有就用发帖时间推
（开盘前或非交易日发的帖算前一个交易日）。价格×数量≈成交金额的行标 checked=true。
个人交割数据只留在 .local/，不进仓库。
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sqlite3
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / ".local" / "mentor-raw"
SOURCE = RAW / "zip-extract" / "a" / "原始资料"
BATCHES = ("淘股吧原帖", "淘股吧原帖-batch10")

ZERO = str.maketrans({c: "0" for c in "囗刂開口〇OoD"} | {c: "1" for c in "工lI丨|"} | {c: "." for c in "，、·．,"} | {"：": ":", "生": "4", "&": "8"})
SIDE = re.compile(r"(买入|买人|买进|卖出|卖岀)")
CJK = re.compile(r"[一-鿿]")
NAME_NOISE = re.compile(r"证券|担保品|融资|融券|普通|信用|限价|深圳|上海|[AＡ]股|已成|成交|全部|正常|委托|撤单|卖券还款|申报|买卖|操作|标志|价格|盈亏|余额|市值|名称|代码|申购|配号|中签|交割|对账|资金|查询|历史|当日|新股|新债|科创|回购")


def visual_rows(ocr: dict) -> list[list[str]]:
    """把 OCR 的单字按纵坐标归行、按横向间距并成单元格。"""
    words = []
    for line in ocr.get("lines", []):
        for w in line.get("words", []):
            x, y, ww, h = w["xywh"]
            words.append((y + h / 2, x, x + ww, h, w["text"]))
    words.sort()
    rows: list[list[tuple]] = []
    cy = None
    for w in words:
        if cy is not None and abs(w[0] - cy) <= max(6, w[3] * 0.5):
            rows[-1].append(w)
            cy = cy * 0.7 + w[0] * 0.3
        else:
            rows.append([w])
            cy = w[0]
    out = []
    for row in rows:
        row.sort(key=lambda w: w[1])
        cells = [row[0][4]]
        for prev, cur in zip(row, row[1:]):
            if cur[1] - prev[2] < 0.75 * max(prev[3], cur[3]):
                cells[-1] += cur[4]
            else:
                cells.append(cur[4])
        out.append(cells)
    return out


def number(cell: str) -> float | None:
    t = re.sub(r"^[一—–-]+", "", cell.strip()).translate(ZERO).strip(".:")  # 卖出数量常带负号，只取绝对值
    if not re.fullmatch(r"-?\d+(\.\d+)*", t):
        return None
    if t.count(".") > 1:  # 千分位被认成小数点：最后一段不是三位就当小数
        head, tail = t.rsplit(".", 1)
        t = head.replace(".", "") + ("" if len(tail) == 3 and len(head) > 3 else "." + tail)
    try:
        return float(t)
    except ValueError:
        return None


def parse_row(cells: list[str]) -> dict | None:
    """认一行成交。认不出返回 None。"""
    text = " ".join(cells)
    hit = SIDE.search(text)
    if not hit:
        return None
    side = "buy" if hit.group(1)[0] == "买" else "sell"
    norm = [c.translate(ZERO) for c in cells]
    date = time = code = None
    nums: list = []
    before: list = []
    glued = None
    names: list[str] = []
    seen_side = False
    for raw, c in zip(cells, norm):
        if SIDE.search(raw):
            first = not seen_side
            seen_side = True
            parts = SIDE.split(raw)
            tail = re.sub(r"[^\u4e00-\u9fffA-Za-z*]", "", parts[-1])
            if first and 2 <= len(tail) <= 5 and not NAME_NOISE.search(tail) and re.search(r"证券(买入|买人|卖出)", raw):
                glued = tail
            if first and not glued and not (code or names):
                return None  # 方向出现在股票之前：多半是客户端侧栏的按钮，不是成交行
            raw = parts[0]
            c = raw.translate(ZERO)
            if not raw:
                continue
        if m := re.fullmatch(r"(20[012]\d)[/.-]?(\d{1,2})[/.-]?(\d{1,2})", c.strip(".:")):
            y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
            if 2005 <= y <= 2026 and 1 <= mo <= 12 and 1 <= d <= 31 and date is None:
                date = f"{y:04d}-{mo:02d}-{d:02d}"
                continue
        clock = re.sub(r":+", ":", raw.replace("上", "1:").replace("生", "4:").translate(ZERO)).strip(".:")
        if m := re.fullmatch(r"([01]\d)[:.]?([0-5]\d)[:.]?([0-5]\d)", clock):
            if ":" in clock or "." in clock:
                if "09" <= m.group(1) <= "15" and time is None:
                    time = ":".join(m.groups())
                    continue
        if re.fullmatch(r"[036]0\d{4}|688\d{3}", c) and code is None and (not seen_side or glued):
            code = c
            continue
        if CJK.search(raw) and not NAME_NOISE.search(raw):
            label = re.sub(r"[^一-鿿A-Za-z*]", "", raw)
            if 2 <= len(label) <= 5 and not seen_side:
                names.append(label)
            continue
        value = number(raw)
        if value is not None:
            (nums if seen_side else before).append((value, bool(re.search(r"[.．，、·,]\d", raw.translate(ZERO)))))
    name = glued or (names[-1] if names else None)
    if not nums and SIDE.search(cells[-1]):  # 手机客户端：买卖方向在行尾，数字在前
        nums = before[-3:]
    dotted = [v for v, has_dot in nums if has_dot]
    nums = [v for v, _ in nums]
    if not (code or name) or not nums:
        return None
    if len(nums) == 1 or (len(dotted) == 1 and not any(v >= 100 and v == int(v) for v in nums if v != dotted[0])):
        # 只截到价格、数量被裁掉的行：价格要带小数点才收
        if dotted and 0.3 < dotted[0] < 2000 and code:
            return {"date": date, "time": time, "code": code, "name": name, "side": side, "qty": None, "price": round(dotted[0], 3), "checked": False}
        return None
    # 价格、数量、金额三个数里：价格带小数且不大，数量是整数；有金额就核对
    price = qty = None
    checked = False
    for i, p in enumerate(nums):
        for j, q in enumerate(nums):
            if i == j or not (0.3 < p < 2000) or q < 100 or q != int(q):
                continue
            for k, a in enumerate(nums):
                if k in (i, j) or a <= 0:
                    continue
                if abs(p * q - a) <= max(1.0, a * 0.003):
                    price, qty, checked = p, int(q), True
                    break
            if checked:
                break
        if checked:
            break
    if price is None:
        p, q = nums[0], nums[1]
        if 0.3 < p < 2000 and q >= 100 and q == int(q) and q % 100 == 0 and p != int(p) or (0.3 < p < 2000 and q >= 100 and q % 100 == 0 and len(nums) == 2):
            price, qty = p, int(q)
    if price is None:
        return None
    return {"date": date, "time": time, "code": code, "name": name, "side": side, "qty": qty, "price": round(price, 3), "checked": checked}


def weekday_back(day: dt.date) -> dt.date:
    while day.weekday() >= 5:
        day -= dt.timedelta(days=1)
    return day


def post_trade_date(published: str | None) -> str | None:
    """发帖时间 → 这张当日成交截图最可能对应的交易日。"""
    if not published:
        return None
    m = re.match(r"(\d{2,4})-(\d\d)-(\d\d)(?:\s+(\d\d):(\d\d))?", published)
    if not m:
        return None
    year = int(m.group(1))
    day = dt.date(year + 2000 if year < 100 else year, int(m.group(2)), int(m.group(3)))
    if m.group(4) and (int(m.group(4)), int(m.group(5))) < (9, 30):
        day -= dt.timedelta(days=1)
    return weekday_back(day).isoformat()


def images() -> list[dict]:
    out = []
    for batch in BATCHES:
        db = SOURCE / batch / "原帖检索.sqlite"
        if not db.exists():
            continue
        con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
        query = """select i.sha256,i.local_path,p.user_id,p.author,coalesce(r.published,p.published)
                   from images i join posts p on p.tid=i.tid
                   left join replies r on r.tid=i.tid and r.reply_id=i.reply_id
                   where i.kind='配图' and i.is_op=1"""
        for sha, local, uid, author, published in con.execute(query):
            ocr = SOURCE / batch / "OCR" / f"{sha}.json"
            if ocr.exists():
                out.append({"mentor": f"tgb-{uid}", "author": author, "published": published, "ocr": ocr, "image": Path(local or sha).name})
        con.close()
    return out


POSITION = re.compile(r"持仓|参考盈亏|浮动盈亏|股票余额|可用余额|可用数量|参考市值|成本价")


CODE = re.compile(r"[036]0\d{4}|688\d{3}")


def stock_names() -> set[str]:
    """已知证券简称，用来认手机客户端里不带代码的持仓行。"""
    names: set[str] = set()
    codes = ROOT / ".local" / "market-history" / "codes.json"
    if codes.exists():
        names |= set(json.loads(codes.read_text()).get("names", {}).values())
    history = ROOT / "knowledge" / "market" / "stock-name-history.json"
    if history.exists():
        for spans in json.loads(history.read_text()).get("codes", {}).values():
            names |= {s["name"] for s in spans.get("names", [])}
    return {n for n in names if len(n) >= 3}


def parse_positions(rows: list[list[str]], names: set[str]) -> list[dict]:
    """一张持仓截图里收盘仍持有的股票。电脑版一行一只（带代码）；手机版名称一行、市值在下一行。"""
    out = []
    for i, cells in enumerate(rows):
        if SIDE.search("".join(cells)):
            continue
        norm = [c.translate(ZERO) for c in cells]
        at = next((k for k, c in enumerate(norm[:3]) if CODE.fullmatch(c)), None)
        if at is not None:
            values = [number(c) for c in cells[at + 1:]]
            label = next((re.sub(r"[^\u4e00-\u9fffA-Za-z*]", "", c) for c in cells[at + 1:at + 3] if CJK.search(c)), None)
            ints = []
            for raw, v in zip(cells[at + 1:], values):
                if v is None:
                    continue
                if re.search(r"[.．，、·,]\d", raw.translate(ZERO)):
                    break
                ints.append(v)
            if len([v for v in values if v is not None]) < 3 or not ints:
                continue
            qty = ints[1] if len(ints) >= 4 else ints[0]
            cleared = any(re.fullmatch(r"0\.000", c) for c in norm[at + 1:])  # 成本价或市值为 0：当天已卖完，行还留在列表里
            if qty > 0 and not cleared:
                out.append({"code": norm[at], "name": label, "qty": int(qty)})
        elif cells and cells[0] in names and i + 1 < len(rows):
            value = number(rows[i + 1][0])
            if value is not None and value > 0 and any(number(c) is not None for c in cells[1:]):
                out.append({"code": None, "name": cells[0], "qty": None})
    return out


def extract(only: str | None = None) -> dict:
    by_mentor: dict[str, dict] = defaultdict(lambda: {"author": "", "images": 0, "dealImages": 0, "positionImages": 0, "sideRows": 0, "rows": [], "positions": []})
    names = stock_names()
    for img in images():
        if only and img["mentor"] != only:
            continue
        slot = by_mentor[img["mentor"]]
        slot["author"] = img["author"]
        slot["images"] += 1
        try:
            rows = visual_rows(json.loads(img["ocr"].read_text()))
        except (ValueError, KeyError, OSError):
            continue
        text = "\n".join("".join(r) for r in rows)
        fallback = post_trade_date(img["published"])
        if POSITION.search(text):
            slot["positionImages"] += 1
            if fallback:
                slot["positions"].append({"date": fallback, "source": img["image"], "holdings": parse_positions(rows, names),
                                          "empty": bool(re.search(r"仓位0[％%]|空仓", text))})
        found = 0
        for cells in rows:
            if SIDE.search("".join(cells)) and re.search(r"\d", "".join(cells)):
                slot["sideRows"] += 1
            deal = parse_row(cells)
            if not deal:
                continue
            deal["dateFrom"] = "row" if deal["date"] else "post"
            deal["date"] = deal["date"] or fallback
            if not deal["date"]:
                continue
            deal["source"] = img["image"]
            slot["rows"].append(deal)
            found += 1
        slot["dealImages"] += found >= 1
    return by_mentor


def dedupe(rows: list[dict]) -> list[dict]:
    seen, out = set(), []
    for r in sorted(rows, key=lambda r: (r["date"], r["time"] or "", r["source"])):
        key = (r["date"], r["time"], r["code"] or r["name"], r["side"], r["qty"], r["price"]) if r["time"] or r["dateFrom"] == "row" else (r["date"], r["source"], r["code"] or r["name"], r["side"], r["qty"], r["price"], id(r))
        if key in seen:
            continue
        seen.add(key)
        out.append(r)
    return out


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mentor")
    args = parser.parse_args()
    report = []
    for mentor, slot in sorted(extract(args.mentor).items()):
        rows = dedupe(slot["rows"])
        days = sorted({r["date"] for r in rows})
        entry = {
            "id": mentor, "name": slot["author"], "images": slot["images"], "positionImages": slot["positionImages"],
            "dealImages": slot["dealImages"], "sideRows": slot["sideRows"], "dealRows": len(rows),
            "checkedRows": sum(r["checked"] for r in rows), "withTime": sum(bool(r["time"]) for r in rows),
            "withCode": sum(bool(r["code"]) for r in rows), "days": len(days), "from": days[0] if days else None, "to": days[-1] if days else None,
        }
        snapshots = [p for p in slot["positions"] if p["holdings"] or p["empty"]]
        snap_days = sorted({p["date"] for p in snapshots})
        entry |= {"positionSnapshots": len(snapshots), "positionDays": len(snap_days), "positionFrom": snap_days[0] if snap_days else None, "positionTo": snap_days[-1] if snap_days else None}
        report.append(entry)
        folder = RAW / mentor
        if folder.is_dir() and rows:
            (folder / "deals.json").write_text(json.dumps(rows, ensure_ascii=False, indent=0))
        if folder.is_dir() and snapshots:
            (folder / "positions.json").write_text(json.dumps(snapshots, ensure_ascii=False, indent=0))
        print(json.dumps(entry, ensure_ascii=False))
    if not args.mentor:
        (RAW / "deals-inventory.json").write_text(json.dumps(report, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
