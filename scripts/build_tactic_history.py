"""从同一份公开行情快照生成战法库的 12 个月单战法曲线。

    .venv/bin/python scripts/build_tactic_history.py --as-of 2026-12-18

指定最近一次完整收盘的交易日。需已回补日历及行情，脚本不会更新行情。
同时生成年度、近三个月和双倍滑点对照。--annual 额外打印各区间明细。
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from backtest.tactics import cli, report  # noqa: E402
from backtest.tactics.sources import store  # noqa: E402

OUT = ROOT / "desktop/src/verticals/finance/tactics/tacticHistory.json"
SETTINGS = {"execution": "strict", "ex_right": "adjust", "commission_bps": 2.5, "slippage_pct": 0.1, "oos_ratio": 0.3}


def measure(item: dict, dates: list[str], snapshot: str, *, stress: bool = False) -> tuple[str, dict]:
    tactic = item["tactic"]
    result = report.run_backtest({**SETTINGS, "tactic": tactic, "as_of": dates[-1],
                                  "slippage_pct": SETTINGS["slippage_pct"] * (2 if stress else 1),
                                  "range": {"start": dates[0], "end": dates[-1]}})
    audit, nav = result["audit"], result["nav"]
    if audit["snapshot_id"] != snapshot:
        raise ValueError("计算期间行情快照已变更，请重跑全部模板")
    if result["header"]["missing_dates"] or result["rejected_conditions"] or not nav["available"]:
        raise ValueError(f"{item['id']} 的行情或净值不完整，无法生成可对比的曲线")
    points = nav["points"]
    if [p["date"] for p in points] != dates:
        raise ValueError(f"{item['id']} 的净值日期与交易日历不一致")
    if any(x["id"] == "no_minute" and x["count"] for x in result["funnel"]["items"]):
        raise ValueError(f"{item['id']} 的盘中买点缺少分钟行情，保留原曲线")
    # 引擎的事件分段按平仓样本计算。展示的是逐日净值，分界两边延续同一笔持仓。
    split = result["split"]["split_date"]
    if split not in dates[1:]:
        raise ValueError("交易日过少，无法按比例分段")
    cut = dates.index(split)
    base = points[cut - 1]["nav"]
    missing = next(v["count"] for v in result["funnel"]["items"] if v["id"] == "missing")
    trades = nav["trades"]
    if abs(sum(t["contribution_pp"] for t in trades) - nav["return_pct"]) > 1e-4:
        raise ValueError(f"{item['id']} 的成交贡献与净值不一致")
    return split, {
        "name": tactic["name"], "tactic": tactic, "rules_hash": audit["rules_hash"],
        "baseline_id": item.get("baseline_id"),
        "signal_days": len({t["event_date"] for t in trades}),
        "top_trade_pp": round(max((t["contribution_pp"] for t in trades), default=0.0), 6),
        "default_hold": result["default_hold"], "covered_days": result["stats"]["covered_days"],
        "closed": nav["closed"], "partial": nav["partial"], "missing": missing,
        "win_rate": None if nav["win_rate"] is None else round(nav["win_rate"], 6),
        "avg_position_pct": round(nav["avg_position_pct"], 6),
        "return_pct": round(nav["return_pct"], 6), "max_drawdown_pct": round(nav["max_drawdown_pct"], 6),
        "first_pct": round(points[cut - 1]["return_pct"], 6),
        "last_pct": round((points[-1]["nav"] / base - 1) * 100, 6),
        "curve": [round(p["return_pct"], 6) for p in points],
    }


def build(window: dict, end: str, *, stress: bool = False, verbose: bool = True) -> dict:
    prep = report.prepare(window, None, date.today(), as_of=end)
    snapshot = prep.status["snapshot"]
    calendar = (store.read_json(store.side_dir() / "calendar.json") or {}).get("days", {})
    days = (date.fromisoformat(end) - date.fromisoformat(prep.req_start)).days + 1
    interval = [d for d in sorted(calendar) if prep.req_start <= d <= end]
    dates = [d for d in interval if calendar[d]]
    if not snapshot or len(interval) != days or dates != prep.in_range:
        raise ValueError("无法核实完整交易日历或行情覆盖，请补齐后重算")
    if "months" in window and end != prep.end:
        raise ValueError("请使用已完成行情回补的交易日")
    presets = {}
    split_dates = set()
    minute_days = set((prep.status.get("coverage") or {}).get("minute", []))
    if verbose:
        print(f"{dates[0]} 至 {dates[-1]}，共 {len(dates)} 个交易日" + ("，双倍滑点" if stress else ""))
    for item in cli.presets()["presets"]:
        if item["id"] in presets or not item["valid"]:
            raise ValueError(f"预设重复或无效 {item['id']}")
        rule = item["tactic"]
        if rule.get("buy_groups") or any(x["type"] == "below_vwap" for x in rule.get("exits", [])):
            if not minute_days.issuperset(dates):
                raise ValueError(f"{item['id']} 的交易日缺少分钟行情，保留原曲线")
        split, row = measure(item, dates, snapshot, stress=stress)
        split_dates.add(split)
        presets[item["id"]] = row
        if verbose:
            print(f"{row['name']}  累计 {row['return_pct']:+.2f}%  回撤 {row['max_drawdown_pct']:.2f}%  平仓 {row['closed']} 笔")
    if len(split_dates) != 1:
        raise ValueError("战法预设为空或各预设的分段日期不一致")
    return {**SETTINGS, "slippage_pct": SETTINGS["slippage_pct"] * (2 if stress else 1),
            "start": dates[0], "end": dates[-1], "dates": dates,
            "split_date": split_dates.pop(), "snapshot_id": snapshot, "presets": presets}


def add_check(data: dict, key: str, other: dict) -> None:
    if other["snapshot_id"] != data["snapshot_id"] or data["presets"].keys() != other["presets"].keys():
        raise ValueError("各区间行情快照或模板不一致")
    if key == "stress" and data["dates"] != other["dates"]:
        raise ValueError("双倍滑点必须沿用相同的交易日")
    data.setdefault("periods", {})[key] = {k: other[k] for k in ("start", "end", "slippage_pct")}
    for pid, row in data["presets"].items():
        check = other["presets"][pid]
        if row["rules_hash"] != check["rules_hash"]:
            raise ValueError(f"{pid} 的规则在复测中变化")
        row.setdefault("checks", {})[key] = {
            k: check[k] for k in ("return_pct", "closed", "signal_days", "partial", "top_trade_pp")
        }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--as-of", type=date.fromisoformat, required=True)
    parser.add_argument("--annual", action="store_true")
    parser.add_argument("--out", type=Path, default=OUT)
    args = parser.parse_args()
    end = args.as_of.isoformat()
    data = build({"months": 12}, end)
    year = args.as_of.year
    # 每段重新从空仓开始，避免把长区间截断后当作独立复测。
    for key, window, stop in (
        ("previous", {"start": f"{year - 1}-01-01", "end": f"{year - 1}-12-31"}, f"{year - 1}-12-31"),
        ("current", {"start": f"{year}-01-01", "end": end}, end),
        ("recent", {"months": 3}, end),
        ("stress", {"months": 12}, end),
    ):
        add_check(data, key, build(window, stop, stress=key == "stress", verbose=args.annual))
    args.out.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
