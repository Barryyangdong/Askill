"""从交割单案例里算出一个人实际怎么做，写进人格档案的 behavior。

人格档案的其余部分来自他说的话；这里只看他做的事，并把两者对不上的地方标出来。
统计只用 --until 之前的交易日，之后的留给盲测。个人交割单原件只在本机（.local/mentor-raw/）。

用法：python scripts/mentor_behavior.py --mentor tuixue --until 2017-06-27
"""
from __future__ import annotations

import argparse
import json
import re
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CLOCK = re.compile(r"(\d\d:\d\d:\d\d)")


def bucket(t: str) -> str:
    for edge, label in (("09:35:00", "开盘十分钟内"), ("10:00:00", "09:35 至 10:00"), ("11:31:00", "10:00 至午间收盘"), ("14:30:00", "下午 14:30 前")):
        if t < edge:
            return label
    return "尾盘"


def share(hit: int, total: int) -> str:
    return f"{hit}/{total}" + (f"（{hit / total:.0%}）" if total else "")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mentor", required=True)
    parser.add_argument("--until", required=True, help="只统计这一天及之前的交易日")
    args = parser.parse_args()
    pack = json.loads((ROOT / ".local" / "mentor-raw" / f"{args.mentor}.json").read_text())
    days = sorted((c for c in pack["cases"] if c["date"] <= args.until), key=lambda c: c["date"])
    known = [c for c in days if c["reveal"]["action"] in ("open", "no_open")]
    opened = lambda rows: sum(c["reveal"]["action"] == "open" for c in rows)
    pos = lambda c: c["positionPct"] or 0
    groups = {"空仓收盘": [c for c in known if pos(c) < 5], "半仓收盘": [c for c in known if 5 <= pos(c) < 70], "七成以上仓位收盘": [c for c in known if pos(c) >= 70]}

    after = {"open": [], "no_open": []}
    for prev, cur in zip(days, days[1:]):
        if prev["reveal"]["action"] in after and cur["reveal"]["action"] in after:
            after[prev["reveal"]["action"]].append(cur)

    times, swaps, with_times = [], 0, 0
    for c in known:
        if c["reveal"]["action"] != "open":
            continue
        buys = [m.group(1) for s in c["reveal"]["sources"] if "证券买入" in s and (m := CLOCK.search(s))]
        sells = [m.group(1) for s in c["reveal"]["sources"] if "证券卖出" in s and (m := CLOCK.search(s))]
        times += buys
        if buys:
            with_times += 1
            swaps += bool(sells) and min(sells) <= min(buys)
    slots = Counter(bucket(t) for t in times)
    holds = Counter(c["holdingCount"] for c in days)
    heavy = groups["七成以上仓位收盘"]
    span = f"{days[0]['date']} 至 {days[-1]['date']}，{len(known)} 个可核对的交易日"

    behavior = [
        {"topic": "出手频率", "observed": f"次日买入新股票的有 {share(opened(known), len(known))}。" + "".join(
            f"{name}的 {len(rows)} 天里 {share(opened(rows), len(rows))} 次日开了新仓；" for name, rows in groups.items() if rows).rstrip("；") + "。",
         "sample": span},
        {"topic": "重仓日也换股", "observed": f"收盘七成以上仓位的 {len(heavy)} 天里，{share(opened(heavy), len(heavy))} 次日仍买了新股票，做法是先卖后买。"
            f"能看到成交时间的 {with_times} 次开仓里，{share(swaps, with_times)} 是当天先卖出旧仓再买入。",
         "sample": span,
         "conflict": "他在帖子里写过卖出当天不再开新仓，交割单显示他经常在卖出当天换股。看盘时按交割单的做法算，不按那句话算。"},
        {"topic": "隔日节奏", "observed": f"前一天开了新仓的，次日再开新仓的有 {share(opened(after['open']), len(after['open']))}；"
            f"前一天没开新仓的，次日开新仓的有 {share(opened(after['no_open']), len(after['no_open']))}。",
         "sample": span},
        {"topic": "买入时点", "observed": "有成交时间的买入共 " + str(len(times)) + " 笔：" + "，".join(f"{k} {v} 笔" for k, v in slots.most_common()) + "。",
         "sample": span},
        {"topic": "持股集中度", "observed": "收盘持仓只数：" + "，".join(f"{k} 只 {v} 天" for k, v in sorted(holds.items())) + "。",
         "sample": f"{days[0]['date']} 至 {days[-1]['date']}，{len(days)} 个交易日"},
    ]
    path = ROOT / "knowledge" / "mentors" / "personas" / f"{args.mentor}.json"
    persona = json.loads(path.read_text())
    persona["behavior"] = behavior
    path.write_text(json.dumps(persona, ensure_ascii=False, indent=1))
    for b in behavior:
        print(b["topic"], "｜", b["observed"])


if __name__ == "__main__":
    main()
