"""历史盘面回填：用 baostock 不复权日线重算每个交易日的短线读数。

东财涨停池只留约一个月、通达信盘后包只到 2021 年，游资发帖的年份（2009–2019）拿不到现成的池子。
日线能重算出来的都在这里算：涨跌家数、涨停 / 跌停 / 炸板、连板梯队、晋级率、昨日涨停溢价，
以及涨停股按证监会行业的聚集。算不出来的写在 `missing` 里，不补 0：
封板时间、封单、竞价、涨停原因（题材归因）。

用法：
  python scripts/build_market_history.py fetch  --start 2015-07-01 --end 2019-12-31
  python scripts/build_market_history.py build  --start 2015-08-03 --end 2019-12-31 --out knowledge/market/history
原始日线缓存在 .local/market-history/raw/（不入库）。
"""
from __future__ import annotations

import argparse
import csv
import json
import statistics
import sys
import time
from collections import Counter, defaultdict
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / ".local" / "market-history" / "raw"
FIELDS = "date,code,open,high,low,close,preclose,volume,amount,turn,tradestatus,pctChg,isST"
MISSING = ["封板时间与开板次数", "封单金额", "集合竞价", "涨停原因与题材归因"]


def is_a_share(code: str) -> bool:
    return code.startswith(("sh.60", "sh.68", "sz.00", "sz.30"))


def limit_price(preclose: float, ratio: float, up: bool) -> float:
    factor = Decimal(1) + Decimal(str(ratio)) * (1 if up else -1)
    return float((Decimal(str(preclose)) * factor).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def limit_ratio(code: str, date: str, is_st: bool) -> float:
    if is_st:
        return 0.05
    if code.startswith("sh.68"):
        return 0.20
    if code.startswith("sz.30") and date >= "2020-08-24":
        return 0.20
    return 0.10


def rows_of(rs) -> list[list[str]]:
    out = []
    while rs.error_code == "0" and rs.next():
        out.append(rs.get_row_data())
    return out


def fetch(start: str, end: str, shard: int = 0, shards: int = 1) -> None:
    import baostock as bs

    RAW.mkdir(parents=True, exist_ok=True)
    bs.login()
    try:
        codes: dict[str, str] = {}
        probes = [start, end] + [f"{y}-06-28" for y in range(int(start[:4]), int(end[:4]) + 1)]
        for day in probes:
            for back in range(0, 10):
                d = time.strftime("%Y-%m-%d", time.gmtime(time.mktime(time.strptime(day, "%Y-%m-%d")) - back * 86400 + 43200))
                rs = bs.query_all_stock(day=d)
                rows = rows_of(rs)
                if len(rows):
                    for code, _status, name in rows:
                        if is_a_share(code):
                            codes[code] = name
                    break
        if len(codes) < 2000:
            raise SystemExit(f"股票清单只取到 {len(codes)} 只，baostock 连接异常（同一出口同时只能开一个连接），不继续")
        industry = {}
        rs = bs.query_stock_industry()
        for row in rows_of(rs):
            industry[row[1]] = row[3]
        (RAW.parent / "codes.json").write_text(json.dumps({"names": codes, "industry": industry}, ensure_ascii=False))
        todo = [c for i, c in enumerate(sorted(codes)) if i % shards == shard and not (RAW / f"{c}.csv").exists()]
        print(f"代码 {len(codes)}，待取 {len(todo)}", flush=True)
        for i, code in enumerate(todo):
            for attempt in range(3):
                rs = bs.query_history_k_data_plus(code, FIELDS, start_date=start, end_date=end, frequency="d", adjustflag="3")
                if rs.error_code == "0":
                    break
                time.sleep(2)
                bs.logout()
                bs.login()
            else:
                print(f"取不到 {code}: {rs.error_msg}", flush=True)
                continue
            with (RAW / f"{code}.csv").open("w", newline="") as fh:
                writer = csv.writer(fh)
                writer.writerow(FIELDS.split(","))
                writer.writerows(rows_of(rs))
            if i % 200 == 0:
                print(f"{i}/{len(todo)}", flush=True)
    finally:
        bs.logout()


def load_days(start: str, end: str):
    meta = json.loads((RAW.parent / "codes.json").read_text())
    days: dict[str, list[dict]] = defaultdict(list)
    for path in sorted(RAW.glob("*.csv")):
        code = path.stem
        streak = 0  # 截至前一日的连板数
        unopened = False  # 上市以来还没开过板的新股
        first = True
        with path.open() as fh:
            for row in csv.DictReader(fh):
                if row["tradestatus"] != "1" or not row["close"] or not row["preclose"]:
                    continue
                close, pre, high, low = (float(row[k]) for k in ("close", "preclose", "high", "low"))
                if pre <= 0:
                    continue
                date = row["date"]
                ratio = limit_ratio(code, date, row["isST"] == "1")
                up_px, dn_px = limit_price(pre, ratio, True), limit_price(pre, ratio, False)
                pct = (close / pre - 1) * 100
                # 上市首日涨跌幅不受 10% 限制；baostock 的区间起点也可能落在首日
                listing_day = first and abs(pct) > ratio * 100 + 1
                first = False
                zt = not listing_day and close >= up_px - 1e-6
                if listing_day:
                    unopened = True
                elif unopened and not (zt and low >= up_px - 1e-6):
                    unopened = False
                rec = {
                    "code": code, "pct": pct, "zt": zt, "prev": streak,
                    "dt": not listing_day and close <= dn_px + 1e-6,
                    "touched": not listing_day and high >= up_px - 1e-6,
                    "new": listing_day or unopened,
                    "st": row["isST"] == "1",
                }
                streak = streak + 1 if zt else 0
                rec["boards"] = streak
                if start <= date <= end:
                    days[date].append(rec)
    return meta, days


def build(start: str, end: str, out: Path) -> None:
    meta, days = load_days(start, end)
    names, industry = meta["names"], meta["industry"]
    out.mkdir(parents=True, exist_ok=True)
    by_year: dict[str, list[dict]] = defaultdict(list)
    prev_zt: set[str] = set()
    prev_first: set[str] = set()
    prev_multi: set[str] = set()
    for date in sorted(days):
        rows = days[date]
        live = [r for r in rows if not r["new"]]
        zt = [r for r in live if r["zt"] and not r["st"]]
        zb = [r for r in live if r["touched"] and not r["zt"] and not r["st"]]
        dt = [r for r in live if r["dt"]]
        by_code = {r["code"]: r for r in rows}
        feedback = [by_code[c]["pct"] for c in prev_zt if c in by_code]
        ladder = Counter(min(r["boards"], 5) for r in zt)
        top = max((r["boards"] for r in zt), default=0)
        ind = Counter(industry.get(r["code"]) or "未分类" for r in zt)

        def rate(base: set[str]):
            known = [c for c in base if c in by_code]
            return None if not known else round(sum(by_code[c]["zt"] for c in known) / len(known) * 100, 1)

        by_year[date[:4]].append({
            "date": date,
            "n": len(live),
            "up": sum(r["pct"] > 0 for r in live), "dn": sum(r["pct"] < 0 for r in live),
            "med": round(statistics.median(r["pct"] for r in live), 2) if live else None,
            "bigUp": sum(r["pct"] >= 5 for r in live), "bigDn": sum(r["pct"] <= -5 for r in live),
            "zt": len(zt), "dt": len(dt), "zb": len(zb),
            "zbRate": round(len(zb) / (len(zt) + len(zb)) * 100, 1) if zt or zb else None,
            "newUnopened": sum(r["new"] and r["zt"] for r in rows),
            "ladder": {"1": ladder[1], "2": ladder[2], "3": ladder[3], "4": ladder[4], "5+": ladder[5]},
            "maxBoards": top,
            "leaders": [names.get(r["code"], r["code"]) for r in zt if r["boards"] == top and top >= 2][:6],
            "promote12": rate(prev_first), "promoteMulti": rate(prev_multi),
            "premium": round(statistics.median(feedback), 2) if feedback else None,
            "premiumN": len(feedback),
            "industries": [{"name": k, "zt": v} for k, v in ind.most_common(5) if v >= 2],
            "ztList": [[r["code"][3:], names.get(r["code"], ""), r["boards"]] for r in sorted(zt, key=lambda r: -r["boards"])],
        })
        prev_zt = {r["code"] for r in zt}
        prev_first = {r["code"] for r in zt if r["boards"] == 1}
        prev_multi = {r["code"] for r in zt if r["boards"] >= 2}
    for year, items in by_year.items():
        payload = {
            "source": "baostock 不复权日线重算；股票简称与行业为取数时的口径，非当日口径",
            "rules": "涨停=收盘价不低于涨停价；炸板=最高价触及涨停价而收盘未封；未开板新股与 ST 不计入涨停、炸板与梯队；连板数按收盘连续涨停计",
            "missing": MISSING,
            "days": items,
        }
        (out / f"daily-{year}.json").write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")))
        print(year, len(items), "天")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["fetch", "build"])
    parser.add_argument("--start", required=True)
    parser.add_argument("--end", required=True)
    parser.add_argument("--shard", default="0/1", help="分片，如 3/8，供多台机器分摊；同一出口只能开一个 baostock 连接，单连接约 10 秒一只")
    parser.add_argument("--out", default=str(ROOT / "knowledge" / "market" / "history"))
    args = parser.parse_args()
    if args.action == "fetch":
        fetch(args.start, args.end, *map(int, args.shard.split("/")))
    else:
        build(args.start, args.end, Path(args.out))
    sys.exit(0)
