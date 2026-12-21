#!/usr/bin/env python3
"""短线读数的口径核对（只读两个面板目录，不写任何文件）。

    .venv/bin/python scripts/check_shortline_flags.py --long <长面板数据根> --dev <开发面板数据根> [--json <路径>]

1. 两个面板在重叠交易日上的逐只标记（涨停 zt / 炸板 zb / 跌停 dt / 触板 touch）和大盘读数（上涨占比 up_ratio、
   昨日涨停溢价 zt_premium、涨停家数、炸板率）逐项比对。两个面板是两次独立回补（起点不同），派生代码相同。
2. 有涨停池定稿快照（东财涨停池）的日子：面板按日线自算的「收盘涨停」名单 ↔ 快照里的涨停股名单。
   面板只把快照的首封时间、封单、换手、流通市值等补充列并进来，涨停 / 炸板 / 跌停标记本身不看快照。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

FLAGS = ["zt", "zb", "dt", "touch"]
READINGS = ["up_ratio", "zt_premium", "zt_count", "dt_count", "zb_rate"]


def run(long_root: Path, dev_root: Path) -> dict[str, Any]:
    from backtest.tactics import panel

    long_meta, dev_meta = panel.read_meta(long_root), panel.read_meta(dev_root)
    overlap = sorted(set(panel.ready_days(long_root, long_meta)) & set(panel.ready_days(dev_root, dev_meta)))
    flag_diff = {f: 0 for f in FLAGS}
    flag_total = {f: 0 for f in FLAGS}
    flag_examples: list[dict] = []
    read_diff: dict[str, list] = {k: [] for k in READINGS}
    rows_compared = 0
    for day in overlap:
        a, b = panel.read_day(day, long_root), panel.read_day(day, dev_root)
        ra, rb = panel.rows_as_dicts(a), panel.rows_as_dicts(b)
        for code in ra.keys() & rb.keys():
            x, y = ra[code], rb[code]
            rows_compared += 1
            for f in FLAGS:
                flag_total[f] += bool(x[f]) or bool(y[f])
                if bool(x[f]) != bool(y[f]):
                    flag_diff[f] += 1
                    if len(flag_examples) < 20:
                        flag_examples.append({"day": day, "code": code, "flag": f, "long": x[f], "dev": y[f],
                                              "long_up": x["up"], "dev_up": y["up"], "h": x["h"], "c": x["c"],
                                              "long_ld": x["ld"], "dev_ld": y["ld"], "st": [x["st"], y["st"]]})
        for k in READINGS:
            va, vb = (a.get("market") or {}).get(k), (b.get("market") or {}).get(k)
            if va != vb:
                read_diff[k].append({"day": day, "long": va, "dev": vb})
    pool_days = [d for d in dev_meta.get("pool_days") or [] if d in set(panel.ready_days(dev_root, dev_meta))]
    pools = panel.load_pool_snapshots(dev_root) if (dev_root / "snapshots").is_dir() else {}
    pool_rows = []
    for day in pool_days:
        data = panel.read_day(day, dev_root)
        rows = panel.rows_as_dicts(data)
        # 并进来的快照列（首封时间 first_seal）非空 = 这只票在当天的涨停池快照里
        in_pool = {c for c, r in rows.items() if r.get("first_seal") is not None or r.get("seal_fund") is not None}
        if day in pools:
            in_pool = set(pools[day])
        zt = {c for c, r in rows.items() if r["zt"] and not r["st"] and not r["nolimit"]}
        zt_all = {c for c, r in rows.items() if r["zt"]}
        pool_rows.append({"day": day, "panel_zt": len(zt), "pool": len(in_pool), "both": len(zt_all & in_pool),
                          "panel_only": sorted(zt_all - in_pool)[:10], "pool_only": sorted(in_pool - zt_all)[:10],
                          "panel_only_n": len(zt_all - in_pool), "pool_only_n": len(in_pool - zt_all)})
    return {"overlap": {"first": overlap[0] if overlap else None, "last": overlap[-1] if overlap else None,
                        "days": len(overlap), "rows": rows_compared},
            "long_pool_days": len(long_meta.get("pool_days") or []),
            "flags": {f: {"diff": flag_diff[f], "any_true": flag_total[f]} for f in FLAGS},
            "flag_examples": flag_examples,
            "readings": {k: {"diff_days": len(v), "examples": v[:10]} for k, v in read_diff.items()},
            "pool": pool_rows}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--long", required=True)
    ap.add_argument("--dev", required=True)
    ap.add_argument("--json")
    args = ap.parse_args()
    out = run(Path(args.long), Path(args.dev))
    text = json.dumps(out, ensure_ascii=False, indent=1, default=str)
    if args.json:
        Path(args.json).write_text(text, encoding="utf-8")
    print(text)


if __name__ == "__main__":
    main()
