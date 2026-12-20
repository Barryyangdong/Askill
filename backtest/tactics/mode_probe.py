"""手动复核系统模式。python -m backtest.tactics.mode_probe [--through YYYY-MM-DD] [--write-history]

仅在本机已经发布的连续行情上回测，不读个人模式、持仓或账本，不联网。
--write-history 只更新随前端分发的区间汇总和权益曲线，默认只打印复核结果。
"""
from __future__ import annotations

import argparse
from datetime import date
import json
from pathlib import Path
from typing import Optional

from . import portfolio, report

DEFINITIONS = Path(__file__).with_name("mode_presets.json")
HISTORY = DEFINITIONS.parents[2] / "desktop/src/verticals/finance/tactics/exampleHistory.json"


def resolve(spec: dict) -> dict:
    """与服务端一致，引用只允许指向内置战法。"""
    strategies = []
    for raw in spec["strategies"]:
        row = raw.copy()
        ref = row.pop("ref")
        if ref["kind"] != "preset":
            raise ValueError("系统模式只能引用预设战法")
        strategies.append({**row, "preset": ref["id"]})
    return {**spec, "strategies": strategies}


def summary(result: dict, version: int) -> dict:
    cap, stats = result["capital"], result["stats"]
    if not cap["pnl_matches"] or not result["funnel"]["sum_matches"]:
        raise report.Refused("模拟账户资金或样本数核对未通过")
    span = result["header"]["range"]
    return {"version": version, "start": span["start"], "end": span["end"],
            "n": stats["n"], "win_rate": stats["win_rate"], "profit_loss_ratio": stats["profit_loss_ratio"],
            "initial": cap["initial"], "final": cap["final"], "total_return_pct": cap["total_return_pct"],
            "max_drawdown_pct": cap["max_drawdown"]["pct"]}


def history(result: dict, version: int) -> dict:
    """仅允许发布完整近一年的模拟账户汇总，逐笔明细和本地元数据永远不写入示例。"""
    header = result["header"]
    if (header["trading_days"] < 220 or header["missing_dates"]
            or header["panel"]["first"] > header["range"]["requested_start"]):
        raise report.Refused("历史数据不足一年或有缺口，保留原示例")
    if any(item["id"] == "no_minute" and item["count"] for item in result["funnel"]["items"]):
        raise report.Refused("盘中买点缺少分钟行情，保留原示例")
    split = result["split"]
    return {**summary(result, version), "covered_days": result["stats"]["covered_days"],
            "split": {"ratio": split["ratio"], "split_date": split["split_date"],
                      "in_sample": {"equity_return_pct": split["in_sample"]["equity_return_pct"]},
                      "out_of_sample": {"equity_return_pct": split["out_of_sample"]["equity_return_pct"]}},
            "curve": [{"date": v["date"], "equity": v["equity"]} for v in result["curve"]]}


def probe(through: Optional[str] = None, *, write_history: bool = False) -> list[dict]:
    data = json.loads(DEFINITIONS.read_text(encoding="utf-8"))
    settings = data["settings"]
    bound = date.fromisoformat(report.cutoff(through, date.today()))
    prep = report.prepare(settings["range"], None, bound)
    end = date.fromisoformat(prep.end)
    # 每段独立从相同本金起算，年底后的交易不用于上年末平仓和胜率。
    periods = [("default", settings, end),
               ("24m", {**settings, "range": {"months": 24}}, end),
               ("3m", {**settings, "range": {"months": 3}}, end),
               ("fee", {**settings, "commission_bps": 2.5}, end),
               ("stress", {**settings, "commission_bps": 2.5, "slippage_pct": 0.2}, end)]
    for year in (end.year - 1, end.year):
        stop = min(end, date(year, 12, 31))
        if prep.days[0] <= stop.isoformat():
            span = {"start": f"{year}-01-01", "end": stop.isoformat()}
            periods.append((str(year), {**settings, "range": span}, stop))

    output, preview = [], {}
    for label, params, stop in periods:
        for item in data["presets"]:
            request = {**params, "mode": resolve(item["spec"]), "execution": "strict"}
            res = portfolio.run_mode(request, today=stop)
            header, stats = res["header"], res["stats"]
            if prep.status.get("snapshot") and header["audit"]["snapshot_id"] != prep.status["snapshot"]:
                raise report.Refused("行情快照已变化，等更新结束后重新复核")
            if write_history and label == "default":
                cap_days = set((prep.status.get("coverage") or {}).get("cap", []))
                if not set(prep.in_range).issubset(cap_days):
                    raise report.Refused("区间内部分交易日缺少股本，保留原示例")
                # 只检查用到分钟线的示例。缺分时卖点也会改变持仓，不能发布为完整曲线。
                if any(s["tactic"].get("buy_groups") or any(x["type"] == "below_vwap" for x in s["tactic"]["exits"])
                       for s in res["mode"]["strategies"] if s["enabled"]):
                    minute_days = set((prep.status.get("coverage") or {}).get("minute", []))
                    if not set(prep.in_range).issubset(minute_days):
                        raise report.Refused("区间内部分交易日缺少分钟行情，保留原示例")
                preview[item["id"]] = history(res, item["version"])
            split = res["split"]
            output.append({"id": item["id"], "period": label, **params, **summary(res, item["version"]),
                           "trading_days": header["trading_days"], "missing_dates": len(header["missing_dates"]),
                           "signal_days": stats["covered_days"], "holding": stats["holding"],
                           "avg_invested": res["execution_stress"]["avg_invested"],
                           "split_date": split["split_date"],
                           "first_return_pct": (split["in_sample"] or {}).get("equity_return_pct"),
                           "last_return_pct": (split["out_of_sample"] or {}).get("equity_return_pct"),
                           "missing_events": next(row["count"] for row in res["funnel"]["items"] if row["id"] == "missing"),
                           "parts": [{"name": s["name"], "closed": s["n"], "pnl": s["pnl"]} for s in res["strategies"]]})
    if write_history:
        HISTORY.write_text(json.dumps(preview, allow_nan=False, separators=(",", ":")) + "\n", encoding="utf-8")
    return output


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--through", help="数据截止日，默认到本地最近的交易日")
    parser.add_argument("--write-history", action="store_true", help="用默认设置的实测结果更新前端示例")
    args = parser.parse_args()
    try:
        print(json.dumps(probe(args.through, write_history=args.write_history), ensure_ascii=False, allow_nan=False))
    except report.Refused as exc:
        parser.error(exc.reason)
