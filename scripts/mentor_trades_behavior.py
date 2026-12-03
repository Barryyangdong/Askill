"""用规格化后的成交表和持仓快照算一个人实际怎么做，产出人格档案 behavior 字段的原料。

原料（只在本机，只当数据读）：
  .local/mentor-data/<id>/trades.jsonl     成交（source: deal-image / inferred-from-positions，verify: A/B/C）
  .local/mentor-data/<id>/positions.jsonl  持仓截图
  .local/mentor-data/kline-cache/          日线缓存（{sym}-{year}.json，bars: {日期: [开, 高, 低, 收]}，不复权）
只统计 .local/mentor-raw/<id>/basis.json 的 holdoutFrom 之前，之后留给盲测。

口径：
- 涉及价格的统计（买入价位、接力、买卖时段、持股天数、盈亏回合、单日买入集中度）只用交割图 A/B 级成交。
- 推算成交（由相邻持仓快照数量差得出）不带价格，只和持仓快照一起用于持仓留存天数、换手频率。
- 每条结论写成「x/y（z%）」这类可复算的数；样本不足 20 个交易日的条目不写。
- 日线缓存缺的股票不去抓，跳过并在 sample 里写明缺几只。
产物：.local/mentor-raw/<id>/behavior.json，[{topic, observed, sample}]；conflict 留给蒸馏时对照自述再填。

用法：python scripts/mentor_trades_behavior.py [--mentor tgb-494469] [--dry-run]
"""
from __future__ import annotations

import argparse
import bisect
import json
import sys
from collections import Counter, defaultdict
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from mentor_data_common import DATA, LOCAL, exchange_of, read_jsonl  # noqa: E402

RAW = LOCAL / "mentor-raw"
KLINE = DATA / "kline-cache"
MIN_DAYS = 20
TICKET_QTY = 300  # 不超过这个股数的持仓当作打新门票，不算持股
MENTORS = ["ghzw", "tuixue", "tgb-103830", "tgb-1116585", "tgb-134434", "tgb-154034", "tgb-2101931", "tgb-2497199",
           "tgb-2702847", "tgb-368985", "tgb-4223", "tgb-464623", "tgb-494469", "tgb-591447", "tgb-882257"]


def share(hit: int, total: int) -> str:
    return f"{hit}/{total}（{hit / total:.0%}）" if total else f"{hit}/0"


def spread(counter: Counter, order: list[str], total: int) -> str:
    return "，".join(f"{k} {share(counter[k], total)}" for k in order if counter[k])


def pct(x: float) -> str:
    return f"{x * 100:+.1f}%"


# ---------- 日线与交易日历（只读缓存） ----------

class Bars:
    def __init__(self, folder: Path = KLINE):
        self.folder = folder
        self.cache: dict[tuple[str, int], dict | None] = {}
        self.missing: set[str] = set()
        self.calendar = sorted(d for y in range(2000, 2031) for d in (self._year("sh000001", y) or {}))

    def _year(self, sym: str, year: int) -> dict | None:
        key = (sym, year)
        if key not in self.cache:
            p = self.folder / f"{sym}-{year}.json"
            hit = json.loads(p.read_text()) if p.exists() else None
            self.cache[key] = hit.get("bars") if hit and hit.get("status") == "ok" else ({} if hit else None)
        return self.cache[key]

    def has_calendar(self) -> bool:
        return bool(self.calendar)

    def index(self, day: str) -> int:
        """day 在日历里的位置；非交易日取它之前最近的一个交易日的位置。"""
        return bisect.bisect_right(self.calendar, day) - 1

    def prev_day(self, day: str) -> str | None:
        i = bisect.bisect_left(self.calendar, day)
        return self.calendar[i - 1] if i > 0 else None

    def bar(self, code: str, day: str) -> list[float] | None:
        ex = exchange_of(code)
        if not ex:
            return None
        bars = self._year(ex + code, int(day[:4]))
        if bars is None:
            self.missing.add(code)
            return None
        return bars.get(day)


def limit_ratio(code: str, day: str, name: str | None) -> float:
    if name and "ST" in name.upper():
        return 0.05
    if exchange_of(code) == "bj":
        return 0.3
    if code.startswith(("688", "689")) or (code.startswith(("300", "301")) and day >= "2020-08-24"):
        return 0.2
    return 0.1


def limit_price(pre_close: float, ratio: float) -> float:
    return float((Decimal(str(pre_close)) * Decimal(str(1 + ratio))).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


# ---------- 原料 ----------

def load_trades(path: Path, until: str) -> tuple[list[dict], list[dict]]:
    """返回 (交割图 A/B 级带价成交, 推算成交)。同一笔出现在几张图里只算一次。"""
    priced: list[dict] = []
    inferred: list[dict] = []
    per_image: dict[tuple, Counter] = defaultdict(Counter)
    rows: dict[tuple, dict] = {}
    if not path.exists():
        return priced, inferred
    for t in read_jsonl(path):
        if not t.get("date") or t["date"] >= until or t.get("side") not in ("buy", "sell") or not exchange_of(t.get("code") or ""):
            continue
        if t.get("source") == "inferred-from-positions":
            inferred.append(t)
            continue
        if t.get("source") != "deal-image" or t.get("verify") not in ("A", "B") or not t.get("price") or not t.get("qty"):
            continue
        key = (t["date"], t.get("time"), t["code"], t["side"], float(t["price"]), float(t["qty"]))
        per_image[key][t.get("image_sha")] += 1
        rows.setdefault(key, t)
    for key, counts in per_image.items():
        priced += [rows[key]] * max(counts.values())
    priced.sort(key=lambda t: (t["date"], t.get("time") or "", t["code"]))
    return priced, inferred


def load_positions(path: Path, until: str) -> dict[str, set[str]]:
    by_day: dict[str, set[str]] = defaultdict(set)
    if not path.exists():
        return by_day
    for p in read_jsonl(path):
        if not p.get("date") or p["date"] >= until or not exchange_of(p.get("code") or ""):
            continue
        if p.get("qty") is not None and p["qty"] <= TICKET_QTY:
            by_day.setdefault(p["date"], set())
            continue
        by_day[p["date"]].add(p["code"])
    return by_day


# ---------- 交割图 A/B 级：带价统计 ----------

def clock(t: dict) -> str | None:
    """能用的成交时间；00:00:00 一类占位和早于集合竞价的时间当作没有。"""
    v = t.get("time")
    return v if v and "09:15:00" <= v <= "15:30:00" else None


def slot(v: str) -> str:
    for edge, label in (("09:30:00", "集合竞价"), ("09:35:00", "开盘五分钟内"), ("10:00:00", "09:35 至 10:00"),
                        ("11:31:00", "10:00 至午间收盘"), ("14:00:00", "13:00 至 14:00"), ("14:57:00", "14:00 至 14:57")):
        if v < edge:
            return label
    return "收盘竞价"


SLOTS = ["集合竞价", "开盘五分钟内", "09:35 至 10:00", "10:00 至午间收盘", "13:00 至 14:00", "14:00 至 14:57", "收盘竞价"]


def priced_behavior(rows: list[dict], bars: Bars, until: str) -> list[dict]:
    out: list[dict] = []
    if not rows:
        return out
    days = sorted({t["date"] for t in rows})
    base = f"交割图 A/B 级成交 {len(rows)} 行，{len(days)} 个交易日（{days[0]} 至 {days[-1]}，留出起始 {until} 之前；只含贴了图的日子）"

    def add(topic: str, observed: str, sample_days: set[str] | list[str], note: str = "") -> None:
        n = len(set(sample_days))
        if n >= MIN_DAYS:
            out.append({"topic": topic, "observed": observed, "sample": f"{base}；本条覆盖 {n} 个交易日" + (f"；{note}" if note else "")})

    by_day: dict[str, list[dict]] = defaultdict(list)
    for t in rows:
        by_day[t["date"]].append(t)
    buy_days = [d for d in days if any(t["side"] == "buy" for t in by_day[d])]
    sell_days = [d for d in days if any(t["side"] == "sell" for t in by_day[d])]
    both = [d for d in buy_days if d in set(sell_days)]
    add("出手频率", f"有成交的 {len(days)} 个交易日里，有买入 {share(len(buy_days), len(days))}，有卖出 {share(len(sell_days), len(days))}，"
        f"同日既买又卖 {share(len(both), len(days))}。", days)

    if buy_days:
        n_stocks = Counter(min(len({t["code"] for t in by_day[d] if t["side"] == "buy"}), 4) for d in buy_days)
        add("单日买入只数", "有买入的 " + str(len(buy_days)) + " 天里，当天买入的股票只数："
            + "，".join(f"{'4 只以上' if k == 4 else f'{k} 只'} {share(v, len(buy_days))}" for k, v in sorted(n_stocks.items())) + "。", buy_days)
        tops, top_days = Counter(), []
        for d in buy_days:
            amt: Counter = Counter()
            for t in by_day[d]:
                if t["side"] == "buy":
                    amt[t["code"]] += t["price"] * t["qty"]
            total = sum(amt.values())
            if total <= 0:
                continue
            top = max(amt.values()) / total
            tops["≥80%" if top >= 0.8 else "50%–80%" if top >= 0.5 else "<50%"] += 1
            top_days.append(d)
        add("单日买入集中度", f"按成交额算，有买入的 {len(top_days)} 天里，当天买得最多的一只占当天买入额：" + spread(tops, ["≥80%", "50%–80%", "<50%"], len(top_days)) + "。",
            top_days, "只看当天买入额的分布，不含原有持仓")

    for side, label in (("buy", "买入"), ("sell", "卖出")):
        first: dict[tuple, str] = {}
        for t in rows:
            v = clock(t)
            if t["side"] == side and v:
                key = (t["date"], t["code"])
                first[key] = min(first.get(key, "99"), v)
        if first:
            slots = Counter(slot(v) for v in first.values())
            add(f"{label}时段", f"有成交时间的{label} {len(first)} 次（同日同股只算第一笔）：" + spread(slots, SLOTS, len(first)) + "。",
                {d for d, _ in first}, "成交时间缺失或显示 00:00:00 的不计")

    # 买入价位相对前收、前一日是否涨停
    levels, relay, level_days, relay_days = Counter(), Counter(), [], []
    skipped = 0
    buys: dict[tuple, list[dict]] = defaultdict(list)
    for t in rows:
        if t["side"] == "buy":
            buys[(t["date"], t["code"])].append(t)
    for (day, code), fills in buys.items():
        prev = bars.prev_day(day)
        pbar = bars.bar(code, prev) if prev else None
        tbar = bars.bar(code, day)
        if not pbar or not tbar:
            skipped += 1
            continue
        pre = pbar[3]
        vwap = sum(f["price"] * f["qty"] for f in fills) / sum(f["qty"] for f in fills)
        if not (tbar[2] - 0.011 <= vwap <= tbar[1] + 0.011):
            skipped += 1  # 成交价不在当日高低之间，多半是除权或识别错，不计
            continue
        name = fills[0].get("name_that_day")
        up = limit_price(pre, limit_ratio(code, day, name))
        if vwap >= up - 0.005:
            levels["涨停价"] += 1
        else:
            r = vwap / pre - 1
            levels["低于前收" if r < 0 else "前收至 +3%" if r < 0.03 else "+3% 至 +7%" if r < 0.07 else "+7% 以上未封板"] += 1
        level_days.append(day)
        pp = bars.prev_day(prev)
        ppbar = bars.bar(code, pp) if pp else None
        if ppbar:
            relay["前一日涨停" if pre >= limit_price(ppbar[3], limit_ratio(code, prev, name)) - 0.005 else "前一日未涨停"] += 1
            relay_days.append(day)
    n = sum(levels.values())
    miss = f"另有 {skipped} 次买入缺日线或价格对不上日线，未计" if skipped else ""
    if n:
        add("买入价位", f"查得到日线的 {n} 次买入（同日同股按成交量加权均价）相对前一交易日收盘：" +
            spread(levels, ["低于前收", "前收至 +3%", "+3% 至 +7%", "+7% 以上未封板", "涨停价"], n) + "。",
            level_days, "；".join(x for x in ("涨停价按前收与涨跌幅限制四舍五入到分，ST 按 5%", miss) if x))
    m = sum(relay.values())
    if m:
        add("接力：买前一日是否涨停", f"查得到日线的 {m} 次买入里，买在前一交易日涨停收盘的股票上 {share(relay['前一日涨停'], m)}。", relay_days, miss)

    # 持股天数与盈亏回合：按股票先进先出配对；卖出只能配更早日期的买入（T+1），配不上的卖出是图外老仓，不计
    lots: dict[str, list[list]] = defaultdict(list)  # code -> [[日期, 剩余股数, 价格]]
    rounds: dict[str, dict] = {}
    finished: list[dict] = []
    for t in rows:
        code = t["code"]
        if t["side"] == "buy":
            if code not in rounds:
                rounds[code] = {"open": t["date"], "cost": 0.0, "proceeds": 0.0, "dates": {t["date"]}}
            lots[code].append([t["date"], t["qty"], t["price"]])
            rounds[code]["dates"].add(t["date"])
            continue
        qty = t["qty"]
        for lot in lots[code]:
            if qty <= 0:
                break
            if lot[0] >= t["date"] or lot[1] <= 0:
                continue
            q = min(qty, lot[1])
            lot[1] -= q
            qty -= q
            r = rounds[code]
            r["cost"] += q * lot[2]
            r["proceeds"] += q * t["price"]
            r["close"] = t["date"]
            r["dates"].add(t["date"])
        lots[code] = [lot for lot in lots[code] if lot[1] > 0]
        if code in rounds and not lots[code] and rounds[code]["cost"] > 0:
            finished.append(rounds.pop(code))
    if finished and bars.has_calendar():
        spans = Counter()
        hold_days: set[str] = set()
        wins, losses = [], []
        for r in finished:
            n_days = bars.index(r["close"]) - bars.index(r["open"])
            spans["隔日" if n_days <= 1 else "2 天" if n_days == 2 else "3 至 5 天" if n_days <= 5 else "6 至 10 天" if n_days <= 10 else "10 天以上"] += 1
            hold_days |= r["dates"]
            ret = r["proceeds"] / r["cost"] - 1
            (wins if ret > 0 else losses).append((ret, n_days))
        k = len(finished)
        add("持股天数", f"买卖都在图里、能按先进先出配满的 {k} 个回合，从首次买入到清仓隔的交易日数：" +
            spread(spans, ["隔日", "2 天", "3 至 5 天", "6 至 10 天", "10 天以上"], k) + "。", hold_days, "图外的买卖看不到，长线回合偏少")
        if wins and losses:
            mean = lambda xs: sum(xs) / len(xs)
            add("盈亏回合", f"同一批 {k} 个回合里，卖出额高于买入额的 {share(len(wins), k)}，平均 {pct(mean([w[0] for w in wins]))}、平均持有 {mean([w[1] for w in wins]):.1f} 个交易日；"
                f"亏损 {len(losses)} 个，平均 {pct(mean([x[0] for x in losses]))}、平均持有 {mean([x[1] for x in losses]):.1f} 个交易日。",
                hold_days, "按成交价算，未扣手续费和印花税")
    return out


# ---------- 推算成交 + 持仓快照：不涉及价格的统计 ----------

def snapshot_behavior(by_day: dict[str, set[str]], inferred: list[dict], bars: Bars, until: str) -> list[dict]:
    out: list[dict] = []
    days = sorted(by_day)
    if len(days) < MIN_DAYS or not bars.has_calendar():
        return out
    pairs = [(a, b) for a, b in zip(days, days[1:]) if bars.index(b) - bars.index(a) == 1]
    inferred_pairs = {(t.get("checks") or {}).get("prev_day") for t in inferred}
    base = (f"持仓截图 {len(days)} 个交易日（{days[0]} 至 {days[-1]}，留出起始 {until} 之前）；推算成交 {len(inferred)} 行，"
            f"由相邻交易日持仓快照的数量差得出（不带价格，只用于本条）；截图漏认的股票会被算成换股，换手偏高估")
    sample_days = {d for p in pairs for d in p}
    if len(sample_days) >= MIN_DAYS:
        fresh = sum(bool(by_day[b] - by_day[a]) for a, b in pairs)
        with_holding = [(a, b) for a, b in pairs if by_day[a]]
        turned = sum(not (by_day[a] & by_day[b]) for a, b in with_holding)
        changed = sum(1 for a, b in pairs if a in inferred_pairs)
        out.append({"topic": "换手频率",
                    "observed": f"相邻两个交易日都有持仓截图的 {len(pairs)} 组里，第二天出现新股票 {share(fresh, len(pairs))}，有推算成交 {share(changed, len(pairs))}；"
                                f"前一天有持仓的 {len(with_holding)} 组里，第二天整仓换掉 {share(turned, len(with_holding))}。",
                    "sample": base + f"；本条覆盖 {len(sample_days)} 个交易日"})
    runs: Counter = Counter()
    run_days: set[str] = set()
    length: dict[str, int] = {}
    prev = None
    for day in days:
        if prev is None or bars.index(day) - bars.index(prev) != 1:
            length = {}  # 截图断档，这一段看不到头尾，不计
        now = {k: length.get(k, 0) + 1 for k in by_day[day]}
        if prev is not None and bars.index(day) - bars.index(prev) == 1:
            for k, n in length.items():
                if k not in now:
                    runs[n] += 1
                    run_days.add(day)
        length = now
        prev = day
    total = sum(runs.values())
    if total and len(sample_days) >= MIN_DAYS:
        groups = Counter()
        for n, c in runs.items():
            groups["1 天" if n == 1 else "2 天" if n == 2 else "3 至 5 天" if n <= 5 else "6 天以上"] += c
        out.append({"topic": "持仓留存天数",
                    "observed": f"连续截图区间内看得到卖出的 {total} 段持仓，在截图里留了：" + spread(groups, ["1 天", "2 天", "3 至 5 天", "6 天以上"], total) + "。",
                    "sample": base + f"；本条覆盖 {len(sample_days)} 个交易日，区间开头已持有的从首次出现算起"})
    counts = Counter(min(len(by_day[d]), 5) for d in days)
    out.append({"topic": "持股只数",
                "observed": f"{len(days)} 个持仓截图日里的持股只数：" + "，".join(f"{'5 只以上' if k == 5 else f'{k} 只'} {share(v, len(days))}" for k, v in sorted(counts.items())) + "。",
                "sample": base.split("；推算成交")[0] + f"；{TICKET_QTY} 股及以下视作打新门票不计"})
    return out


def build(mentor: str, data: Path = DATA, raw: Path = RAW, bars: Bars | None = None) -> dict:
    basis = json.loads((raw / mentor / "basis.json").read_text())
    until = basis.get("holdoutFrom") or "9999"
    bars = bars or Bars()
    priced, inferred = load_trades(data / mentor / "trades.jsonl", until)
    snaps = load_positions(data / mentor / "positions.jsonl", until)
    behavior = priced_behavior(priced, bars, until) + snapshot_behavior(snaps, inferred, bars, until)
    return {"id": mentor, "name": basis.get("name"), "until": until, "priced": len(priced), "inferred": len(inferred),
            "snapshotDays": len(snaps), "missingKline": sorted(bars.missing), "behavior": behavior}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mentor")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    bars = Bars()
    for mentor in [args.mentor] if args.mentor else MENTORS:
        bars.missing = set()
        result = build(mentor, bars=bars)
        if not args.dry_run:
            (RAW / mentor / "behavior.json").write_text(json.dumps(result["behavior"], ensure_ascii=False, indent=1))
        print(f"{mentor}\t{result['name']}\tA/B 成交 {result['priced']} 行\t推算 {result['inferred']} 行\t快照 {result['snapshotDays']} 天"
              f"\t缺日线 {len(result['missingKline'])} 只\tbehavior {len(result['behavior'])} 条")


if __name__ == "__main__":
    main()
