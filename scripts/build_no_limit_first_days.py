"""把新进退市整理期的股票补进 knowledge/market/no-limit-first-days.json（通用回测靠这张表认那一天）。

    .venv/bin/python scripts/build_no_limit_first_days.py            # 读本机战法面板
    .venv/bin/python scripts/build_no_limit_first_days.py --check    # 只核对，不写

第一天和面板派生用同一条规则认（cn_first_days.starts_delisting）：盘后包的简称，上一个有行情的日子不带「退」、这天带「退」。
只往表里加，不删旧的：面板起点晚于表里已有的日子时，早的照旧留着；同一只股票两边日期不一样就报错停下。
面板里看不到前一段的（停牌跨过面板起点、起点那天就带「退」）说不准是第几天，只列出来，不写进表。
恢复上市、重新上市和例外（limited）是照公告逐份核出来的，脚本不碰。
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Iterable, Optional

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from backtest.engines.cn_first_days import TABLE_PATH, starts_delisting  # noqa: E402
from backtest.tactics import panel  # noqa: E402
from backtest.tactics.bse_codes import current_code  # noqa: E402


def first_days(days: Iterable[dict]) -> tuple[dict[str, dict[str, str]], dict[str, str]]:
    """逐日往后读，→ （{代码: {第一天: 当天的简称}}，{说不准的代码: 面板里头一次带「退」的日子}）。"""
    last: dict[str, str] = {}
    found: dict[str, dict[str, str]] = {}
    unsure: dict[str, str] = {}
    for data in days:
        idx = {c: i for i, c in enumerate(data["cols"])}
        for r in data["rows"]:
            code, name = current_code(r[0]), r[idx["name"]]
            if "退" in name and (not r[idx["vol"]] or r[idx["o"]] <= 0):
                continue                                       # 改了简称、当天还停着牌：整理期没开始
            if starts_delisting(name, last.get(code)):
                found[code] = {data["date"]: name}
            elif "退" in name and code not in last:
                unsure[code] = data["date"]
            last[code] = name
    return found, unsure


def merge(table: dict, found: dict[str, dict[str, str]], as_of: str) -> dict:
    """新认出来的并进表；和表里已有的对不上就报错。"""
    old = table["delisting"]
    wrong = [f"{code} 表里 {'、'.join(old[code])}，面板里 {'、'.join(days)}" for code, days in found.items()
             if code in old and list(old[code]) != list(days)]
    if wrong:
        raise ValueError("退市整理期第一天和表里对不上：" + "；".join(wrong))
    days = sorted((old | {c: d for c, d in found.items() if c not in table["limited"]}).items(), key=lambda kv: (*kv[1], kv[0]))
    return table | {"as_of": max(table["as_of"], as_of), "delisting": dict(days)}


def dump(table: dict) -> str:
    """一只股票一行，改动看得清。"""
    text = json.dumps(table, ensure_ascii=False, indent=1)
    return re.sub(r"\{\n\s+([^{}]*?)\n\s+\}", lambda m: "{" + re.sub(r"\n\s+", " ", m[1]) + "}", text) + "\n"


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--data-root", type=Path, help="数据根，里面有 tactics/panel；默认和产品一样")
    parser.add_argument("--check", action="store_true", help="只核对，表不是最新时返回 1")
    args = parser.parse_args(argv)
    days = panel.list_days(args.data_root)
    if not days:
        raise SystemExit("没有战法面板，先补行情")
    found, unsure = first_days(panel.read_day(d, args.data_root) for d in days)
    old = TABLE_PATH.read_text(encoding="utf-8")
    table = json.loads(old)
    new = merge(table, found, days[-1])
    added = [f"{c} {n} {d}" for c, v in new["delisting"].items() if c not in table["delisting"] for d, n in v.items()]
    print(f"面板 {days[0]} 至 {days[-1]}，认出 {len(found)} 只；新加 {len(added)} 只" + ("：" + "、".join(added) if added else ""))
    for code, day in unsure.items():
        known = next((k for k in ("delisting", "limited") if code in table[k]), None)
        print(f"{code} 面板里 {day} 起就带「退」、看不到前面：" + (f"表里有（{known}）" if known else "表里没有，按普通涨跌幅算；查到公告再手工加"))
    if args.check:
        return int(bool(added))
    TABLE_PATH.write_text(dump(new), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
