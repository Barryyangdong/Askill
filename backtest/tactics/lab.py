"""战法实验的覆盖核对、条件对照和按时点截断的行情。只读已经发布的行情。"""
from __future__ import annotations

import re
from datetime import date
from pathlib import Path
from typing import Any, Optional

from . import ast, panel, report, today
from .bse_codes import current_code
from .sources import minute, store


def replay(req: dict, *, root: Optional[Path] = None) -> dict:
    day, code, until = (str(req.get(k) or "") for k in ("date", "code", "until"))
    if not re.fullmatch(r"\d{6}", code) or day not in panel.ready_days(root) or day > date.today().isoformat():
        raise report.Refused("股票代码或交易日不在可回放范围", "从已公布的样本选择日期和股票")
    if until and not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", until):
        raise report.Refused("回放时间无效", "使用 09:31 这样的时间")
    code = current_code(code)      # 旧报告里的北交所老代码
    data = panel.read_day(day, root)
    row = next((dict(zip(data["cols"], r)) for r in data["rows"] if r[0] == code), None)
    if not row:
        raise report.Refused("该日没有这只股票的行情", "换一个交易日")
    tape = ((minute.load(day, root) or {}).get("codes") or {}).get(code)
    bars = []
    if tape and tape.get("t"):
        for idx, t in enumerate(tape["t"]):
            at = f"{t // 100:02d}:{t % 100:02d}"
            if until and at > until:
                break
            bars.append({"time": at, "open": tape["o"][idx], "high": tape["h"][idx], "low": tape["l"][idx],
                         "close": tape["c"][idx], "volume": round(tape["v"][idx] * 100)})
        frequency, note = "minute", "实际成交分钟 · 无成交分钟不补线，成交量单位为股"
    else:
        frequency, note = "daily", "没有该日分钟覆盖，仅显示收盘后可知的日线，盘中先后无法确认"
        if row.get("halt"):
            note = "当日停牌，未模拟成交"
        elif not until or until >= "15:00":
            bars.append({"time": "15:00", "open": row["o"], "high": row["h"], "low": row["l"],
                         "close": row["c"], "volume": row["vol"]})
    return {"code": code, "date": day, "name": row["name"], "previous": row.get("pc"), "bars": bars,
            "frequency": frequency, "note": note}


def without(tactic: dict, omit: str) -> tuple[dict, str]:
    errors = ast.validate(tactic)
    if errors:
        raise report.Refused(errors[0]["message"], "请先校验战法条件")
    t = ast.normalize(tactic)
    matched = re.fullmatch(r"(pool_exclude|timing|theme|stock)\.(\d{1,3})", omit)
    if not matched:
        raise report.Refused("未指定有效的对照条件", "选择需要移除的条件")
    key, index = matched[1], int(matched[2])
    items = t[key] if key == "pool_exclude" else t[key]["items"]
    if index >= len(items):
        raise report.Refused("条件版本已经变化", "刷新后重新选择")
    label = ast.condition_text(items.pop(index))
    if not t["stock"]["items"] and not t["theme"]["items"]:
        # 只用于临时实验。成交额是原始行情的必备字段且不能为负，停牌仍由筛选层处理。
        t["stock"]["items"] = [{"ind": "amount", "op": ">=", "value": 0, "offset": 0}]
    if not t["theme"]["items"]:
        t["scope"] = "stock"
    return t, label


def preview(req: dict) -> dict:
    if req.get("omit"):
        tactic, _ = without(req["tactic"], req["omit"])
        req = {**req, "tactic": tactic}
    return today.today_picks(req)


def _score(result: dict) -> tuple[dict, dict]:
    stats = result["stats"]
    events = {(x["event_date"], x["code"]): tuple(x.get(k) for k in
              ("status", "buy_date", "buy_time", "buy_price", "sell_date", "sell_price", "exit_reason"))
              for x in result["samples"] if x["status"] not in ("missing", "consecutive", "rank_cut")}
    return {"n": stats["n"], "days": stats["covered_days"], "avg": stats.get("avg_return"),
            "win": stats.get("win_rate")}, events


def ablate(req: dict) -> dict:
    alt, label = without(req["tactic"], req.get("omit", ""))
    left, a = _score(report.run_backtest(req))
    right, b = _score(report.run_backtest({**req, "tactic": alt}))
    shared = set(a) & set(b)
    return {"label": label, "before": left, "after": right, "shared": len(shared),
            "only_before": len(a.keys() - b.keys()), "only_after": len(b.keys() - a.keys()),
            "changed": sum(a[k] != b[k] for k in shared)}


def missing_sessions(days: list[str], root: Optional[Path] = None) -> list[str]:
    schedule = (store.read_json(store.side_dir(root) / "calendar.json") or {}).get("days", {})
    seen = set(days)
    return sorted(d for d, trading in schedule.items() if trading and days and days[0] <= d <= days[-1] and d not in seen)
