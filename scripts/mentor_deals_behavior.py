"""从成交行和持仓快照里算一个人实际怎么做，写进人格档案的 behavior。

原料由 scripts/mentor_deals_extract.py 生成，只在本机：
  .local/mentor-raw/<人物id>/deals.json       成交行（date、time、code、name、side、qty、price、source）
  .local/mentor-raw/<人物id>/positions.json   持仓截图里收盘仍持有的股票
只统计 basis.json 里 holdoutFrom 之前的交易日，之后的留给盲测。档案里只写统计结论，不写逐笔明细。
与自述冲突的说明写在 .local/mentor-raw/<人物id>/conflicts.json（{"主题": "冲突在哪"}），人工核对后才填。

用法：python scripts/mentor_deals_behavior.py            # 所有有原料的人物
      python scripts/mentor_deals_behavior.py --mentor tgb-494469
档案已存在时只替换 behavior 字段（写前重新读取）；档案还没有的，结果存到 .local/mentor-raw/<人物id>/behavior.json。
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / ".local" / "mentor-raw"
PERSONAS = ROOT / "knowledge" / "mentors" / "personas"
KLINE = ROOT / ".local" / "market-history" / "raw"
MIN_DAYS = 20
TICKET_QTY = 300  # 不超过这个股数的持仓当作打新门票，不算持股


def bucket(t: str) -> str:
    for edge, label in (("09:35:00", "开盘五分钟内"), ("10:00:00", "09:35 至 10:00"), ("11:31:00", "10:00 至午间收盘"), ("14:00:00", "13:00 至 14:00")):
        if t < edge:
            return label
    return "14:00 以后"


def share(hit: int, total: int) -> str:
    return f"{hit}/{total}" + (f"（{hit / total:.0%}）" if total else "")


def workdays(a: str, b: str) -> int:
    """两个日期之间隔了几个工作日（没有扣节假日，长假前后会偏大）。"""
    start, end = dt.date.fromisoformat(a), dt.date.fromisoformat(b)
    n = 0
    while start < end:
        start += dt.timedelta(days=1)
        n += start.weekday() < 5
    return n


def span_label(n: int) -> str:
    return "当天" if n == 0 else "隔日" if n == 1 else "2 至 3 天" if n <= 3 else "4 至 5 天" if n <= 5 else "6 天以上"


SPANS = ["当天", "隔日", "2 至 3 天", "4 至 5 天", "6 天以上"]


def spread(counter: Counter, order: list) -> str:
    return "，".join(f"{k} {counter[k]} 次" for k in order if counter[k])


def stock_keys(rows: list[dict]) -> None:
    """同一个人的截图里，名称认错的方式往往固定：用带代码的行给只有名称的行补代码。"""
    by_name: dict[str, Counter] = defaultdict(Counter)
    for r in rows:
        if r.get("code") and r.get("name"):
            by_name[r["name"]][r["code"]] += 1
    for r in rows:
        code = r.get("code") or (by_name[r["name"]].most_common(1)[0][0] if r.get("name") in by_name else None)
        r["key"] = code or r.get("name")


def limit_up_before(code: str, date: str) -> bool | None:
    """买入日的前一个交易日是否涨停收盘。本机没有这只股票的日线就返回 None。"""
    # 日线缓存只收沪深 A 股：沪市主板 600/601/603/605、科创板 688/689；深市主板 000/001/002/003、创业板 300/301
    if code[:3] in ("600", "601", "603", "605", "688", "689"):
        market = "sh"
    elif code[:3] in ("000", "001", "002", "003", "300", "301"):
        market = "sz"
    else:
        return None
    path = KLINE / f"{market}.{code}.csv"
    if not path.exists():
        return None
    prev = None
    with path.open() as fh:
        for row in csv.DictReader(fh):
            if row["date"] >= date:
                break
            if row.get("tradestatus", "1") == "1":
                prev = row
    if not prev or not prev.get("preclose"):
        return None
    try:
        pre, close = float(prev["preclose"]), float(prev["close"])
    except ValueError:
        return None
    ratio = 0.05 if prev.get("isST") == "1" else 0.2 if code.startswith("688") or (code.startswith("30") and prev["date"] >= "2020-08-24") else 0.1
    return close >= round(pre * (1 + ratio) + 1e-9, 2) - 0.001


def deal_behavior(deals: list[dict]) -> tuple[list[dict], int]:
    stock_keys(deals)
    days = sorted({d["date"] for d in deals})
    if len(days) < MIN_DAYS:
        return [], len(days)
    span = f"{days[0]} 至 {days[-1]}，{len(days)} 个贴出成交截图的交易日，{len(deals)} 行成交（截图 OCR，没贴图的日子不在内）"
    by_day: dict[str, list[dict]] = defaultdict(list)
    for d in deals:
        by_day[d["date"]].append(d)
    bought = {day: {d["key"] for d in rows if d["side"] == "buy"} for day, rows in by_day.items()}
    sold = {day: {d["key"] for d in rows if d["side"] == "sell"} for day, rows in by_day.items()}
    buy_days = [day for day in days if bought[day]]
    out = [{
        "topic": "出手频率",
        "observed": f"贴出成交的 {len(days)} 天里，{share(len(buy_days), len(days))} 当天有买入，{share(sum(bool(sold[d]) for d in days), len(days))} 当天有卖出，"
                    f"{share(sum(bool(bought[d]) and bool(sold[d]) for d in days), len(days))} 同一天既买又卖。",
        "sample": span,
    }]
    counts = Counter(len(bought[d]) for d in buy_days)
    out.append({
        "topic": "单日买入只数",
        "observed": "有买入的日子里，当天买的股票只数：" + "，".join(f"{k} 只 {v} 天" for k, v in sorted(counts.items()))
                    + f"；平均 {sum(k * v for k, v in counts.items()) / len(buy_days):.1f} 只。",
        "sample": span,
    })

    first_buy: dict[tuple, str] = {}
    first_sell: dict[str, str] = {}
    for d in deals:
        if not d.get("time"):
            continue
        if d["side"] == "buy":
            key = (d["date"], d["key"])
            first_buy[key] = min(first_buy.get(key, "99"), d["time"])
        else:
            first_sell[d["date"]] = min(first_sell.get(d["date"], "99"), d["time"])
    if len(first_buy) >= 10:
        slots = Counter(bucket(t) for t in first_buy.values())
        order = ["开盘五分钟内", "09:35 至 10:00", "10:00 至午间收盘", "13:00 至 14:00", "14:00 以后"]
        out.append({
            "topic": "买入时点",
            "observed": f"能看到成交时间的买入共 {len(first_buy)} 次（同一天同一只股票只算第一笔）：" + spread(slots, order) + "。",
            "sample": span,
        })
    day_first_buy: dict[str, str] = {}
    for (day, _), t in first_buy.items():
        day_first_buy[day] = min(day_first_buy.get(day, "99"), t)
    both = [day for day in day_first_buy if day in first_sell]
    if len(both) >= 8:
        swaps = sum(first_sell[day] <= day_first_buy[day] for day in both)
        out.append({
            "topic": "先卖后买",
            "observed": f"同一天买卖都有成交时间的 {len(both)} 天里，{share(swaps, len(both))} 是先卖出、后买入；其余是先买入、手里的后卖。",
            "sample": span,
        })

    # 配对：一只股票的买入日 → 之后最近的卖出日
    by_stock: dict[str, list[dict]] = defaultdict(list)
    for d in deals:
        by_stock[d["key"]].append(d)
    holds, wins, losses = Counter(), [], []
    for rows in by_stock.values():
        buy_dates = sorted({d["date"] for d in rows if d["side"] == "buy"})
        sell_dates = sorted({d["date"] for d in rows if d["side"] == "sell"})
        used = set()
        for b in buy_dates:
            s = next((x for x in sell_dates if x >= b and x not in used and workdays(b, x) <= 20), None)
            if s is None:
                continue
            if s == b and not any(d["side"] == "sell" and d["date"] == b and (d.get("time") or "99") > min((x.get("time") or "00") for x in rows if x["side"] == "buy" and x["date"] == b) for d in rows):
                continue  # 同一天先卖旧仓再买回，不算当天了结
            used.add(s)
            n = workdays(b, s)
            holds[span_label(n)] += 1
            avg = lambda side, day: (lambda xs: sum(x["price"] * (x["qty"] or 1) for x in xs) / sum((x["qty"] or 1) for x in xs) if xs else None)(
                [x for x in rows if x["side"] == side and x["date"] == day and x.get("price")])
            cost, exit_price = avg("buy", b), avg("sell", s)
            if cost and exit_price and 0.7 < exit_price / cost < 1.5:
                (wins if exit_price > cost else losses).append(n)
    paired = sum(holds.values())
    if paired >= 10:
        out.append({
            "topic": "持股天数",
            "observed": f"买入和卖出都贴了图、能配上对的 {paired} 笔：" + spread(holds, SPANS) + "（按工作日数，未扣节假日）。",
            "sample": span,
        })
    if len(wins) >= 5 and len(losses) >= 5:
        mean = lambda xs: sum(xs) / len(xs)
        quick = lambda xs: share(sum(x <= 1 for x in xs), len(xs))
        out.append({
            "topic": "盈亏单各拿多久",
            "observed": f"配上对且价格可比的 {len(wins) + len(losses)} 笔里，卖价高于买价的 {len(wins)} 笔平均持有 {mean(wins):.1f} 个工作日、{quick(wins)} 在隔日内了结；"
                        f"卖价低于买价的 {len(losses)} 笔平均持有 {mean(losses):.1f} 个工作日、{quick(losses)} 在隔日内了结。价格来自截图 OCR，只比高低，不算金额。",
            "sample": span,
        })

    marks = [limit_up_before(key[1], key[0]) for key in {(d["date"], d["key"]) for d in deals if d["side"] == "buy"} if key[1] and key[1].isdigit()]
    known = [m for m in marks if m is not None]
    if len(known) >= 10 and len(known) >= len(marks) * 0.5:
        out.append({
            "topic": "买入前一日是否涨停",
            "observed": f"查得到日线的 {len(known)} 次买入里，{share(sum(known), len(known))} 买在前一交易日涨停收盘的股票上。",
            "sample": span + f"；另有 {len(marks) - len(known)} 次买入本机没有日线，未计",
        })
    return out, len(days)


def position_behavior(snaps: list[dict], aliases: dict[str, str]) -> tuple[list[dict], int]:
    by_day: dict[str, set] = defaultdict(set)
    for s in snaps:
        held = by_day[s["date"]]
        for h in s["holdings"]:
            if h.get("qty") is not None and h["qty"] <= TICKET_QTY:
                continue
            held.add(h.get("code") or aliases.get(h.get("name"), h.get("name")))
    days = sorted(by_day)
    if len(days) < MIN_DAYS:
        return [], len(days)
    span = f"{days[0]} 至 {days[-1]}，{len(days)} 个贴出持仓截图的交易日（截图 OCR；盘中贴的图按当时持仓算；个别股票漏认会被算成换股，换手比例偏高估）"
    counts = Counter(min(len(by_day[d]), 5) for d in days)
    out = [{
        "topic": "持股集中度",
        "observed": "持仓截图里的持股只数：" + "，".join(f"{'5 只以上' if k == 5 else str(k) + ' 只'} {v} 天" for k, v in sorted(counts.items())) + "。",
        "sample": span,
    }]
    pairs = [(a, b) for a, b in zip(days, days[1:]) if workdays(a, b) == 1]
    if len(pairs) >= MIN_DAYS:
        fresh = sum(bool(by_day[b] - by_day[a]) for a, b in pairs)
        turned = sum(bool(by_day[a]) and not (by_day[a] & by_day[b]) for a, b in pairs)
        with_holding = sum(bool(by_day[a]) for a, b in pairs)
        out.append({
            "topic": "隔日换手",
            "observed": f"连续两天都贴了持仓的 {len(pairs)} 组里，{share(fresh, len(pairs))} 第二天出现了前一天没有的股票；"
                        f"前一天有持仓的 {with_holding} 组里，{share(turned, with_holding)} 第二天已经一只不剩地换掉。",
            "sample": span,
        })
        runs: Counter = Counter()
        length: dict[str, int] = {}
        prev = None
        for day in days:
            if prev is None or workdays(prev, day) != 1:
                for n in length.values():
                    runs[n] += 0  # 截图断档，这一段看不到头尾，不计
                length = {}
            now = {k: length.get(k, 0) + 1 for k in by_day[day]}
            for k, n in length.items():
                if k not in now:
                    runs[n] += 1
            length = now
            prev = day
        total = sum(runs.values())
        if total >= 10:
            groups = Counter()
            for n, c in runs.items():
                groups["只出现 1 天" if n == 1 else "2 天" if n == 2 else "3 至 5 天" if n <= 5 else "6 天以上"] += c
            out.append({
                "topic": "一只股票在持仓里留几天",
                "observed": f"在连续贴图的区间内看得到进出的 {total} 段持仓：" + spread(groups, ["只出现 1 天", "2 天", "3 至 5 天", "6 天以上"]) + "。",
                "sample": span,
            })
    return out, len(days)


def build(mentor: str) -> dict:
    folder = RAW / mentor
    basis = json.loads((folder / "basis.json").read_text())
    until = basis.get("holdoutFrom") or "9999"
    load = lambda name: json.loads((folder / name).read_text()) if (folder / name).exists() else []
    deals = [d for d in load("deals.json") if d["date"] < until]
    snaps = [s for s in load("positions.json") if s["date"] < until]
    behavior, deal_days = deal_behavior(deals)
    aliases = {}
    for d in deals:
        if d.get("name") and d.get("key") and d["key"] != d["name"]:
            aliases[d["name"]] = d["key"]
    more, snap_days = position_behavior(snaps, aliases)
    behavior += more
    conflicts = load("conflicts.json") or {}
    for item in behavior:
        if item["topic"] in conflicts:
            item["conflict"] = conflicts[item["topic"]]
    return {"id": mentor, "name": basis.get("name"), "until": until, "dealDays": deal_days, "positionDays": snap_days, "behavior": behavior[:12]}


def write(result: dict) -> str:
    mentor = result["id"]
    if not result["behavior"]:
        return "原料不足，未写"
    path = PERSONAS / f"{mentor}.json"
    if path.exists():
        persona = json.loads(path.read_text())  # 写前重新读，只换 behavior
        persona["behavior"] = result["behavior"]
        path.write_text(json.dumps(persona, ensure_ascii=False, indent=1))
        return "已写入档案"
    (RAW / mentor / "behavior.json").write_text(json.dumps(result["behavior"], ensure_ascii=False, indent=1))
    return "档案未生成，存到 behavior.json"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mentor")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    mentors = [args.mentor] if args.mentor else sorted(p.name for p in RAW.glob("tgb-*") if (p / "basis.json").exists())
    for mentor in mentors:
        result = build(mentor)
        status = "（试算）" if args.dry_run else write(result)
        print(f"== {mentor} {result['name']}｜成交 {result['dealDays']} 天｜持仓 {result['positionDays']} 天｜{status}")
        for b in result["behavior"]:
            print("  ", b["topic"], "｜", b["observed"], ("｜冲突：" + b["conflict"]) if b.get("conflict") else "")


if __name__ == "__main__":
    main()
