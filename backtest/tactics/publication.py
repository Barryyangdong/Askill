"""仅运维可调用的建库与验收命令。prepare 的目标必须是独立暂存目录。"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
from datetime import date
from pathlib import Path

from . import panel
from .sources import calendar, store


def manifest(start: str, end: str, root: Path, *, minimum: int = 3000) -> dict:
    first, last = date.fromisoformat(start), date.fromisoformat(end)
    if first > last or last > date.today():
        raise panel.PanelError("检查日期范围")
    sessions = (store.read_json(store.side_dir(root) / "calendar.json") or {}).get("days", {})
    weekdays = panel._weekdays(first, last)
    if not weekdays or any(not isinstance(sessions.get(d), bool) for d in weekdays):
        raise panel.PanelError("交易日历不完整，不能发布")
    expected = [day for day in weekdays if sessions[day]]
    status = panel.status(root, _self_writing=True)
    if not expected or expected != status["sessions"] or status["pending"] or status["gaps"]:
        raise panel.PanelError("交易日、连续性或派生结果不匹配")
    meta = panel.read_meta(root)
    digest = hashlib.sha256()
    rows = []
    for day in expected:
        info = meta["day_info"][day]
        data = panel.read_day(day, root)
        n = len(data["rows"])
        checksum = hashlib.sha256(panel.day_path(day, root).read_bytes()).hexdigest()
        if checksum != info.get("sha256") or info.get("v") != panel.DERIVE_VERSION:
            raise panel.PanelError(f"{day} 校验和或版本不符")
        if (data["date"] != day or panel.INDEX_KEY not in data.get("index", {}) or n < minimum
                or info.get("rows") != n or len({row[0] for row in data["rows"]}) != n):
            raise panel.PanelError(f"{day} 缺少指数、记录不足或代码重复")
        rows.append(n)
        digest.update(f"{day}/{checksum}".encode())
    if not meta.get("snapshot"):
        raise panel.PanelError("缺少数据指纹")
    return {"source": "tdx_daily_package", "calendar": "SZSE", "requested": [start, end],
            "first": expected[0], "last": expected[-1], "days": len(expected), "rows": sum(rows),
            "minimum": min(rows), "maximum": max(rows), "snapshot": meta["snapshot"],
            "daily_hash": digest.hexdigest(), "derive_version": panel.DERIVE_VERSION}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["prepare", "derive", "verify"])
    parser.add_argument("start")
    parser.add_argument("end")
    args = parser.parse_args()
    if not os.environ.get("VRA_DATA_ROOT"):
        parser.error("显式指定 VRA_DATA_ROOT，不允许隐式选取用户目录")
    root = panel.local_root()
    start, end = date.fromisoformat(args.start), date.fromisoformat(args.end)
    if start > end or end > date.today():
        parser.error("日期区间不正确")
    if args.action != "verify":
        if not (root / ".tactics-staging").is_file():
            parser.error("仅可写带 .tactics-staging 标记的独立暂存目录")
        if shutil.disk_usage(root).free < 512 * 1024 ** 2:
            parser.error("可用空间不足")
        if args.action == "prepare":
            months = 1 + 12 * (end.year - start.year) + end.month - start.month
            if calendar.refresh(start, months=months, root=root)["months"] != months:
                parser.error("未能获取完整交易日历")
            result = panel.build(args.start, args.end, root=root)
            if result["stopped"]:
                parser.error(str(result["stopped"]))
        else:
            panel.rederive(root=root, since=args.start)
    result = manifest(args.start, args.end, root)
    if args.action != "verify":
        store.write_json(panel.panel_dir(root) / "publication.json", result)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
