"""从战法库同一份日线快照重放历史入选，供交易日志按下一交易日对照。

    .venv/bin/python scripts/build_journal_signals.py --as-of 2026-12-18

先生成 tacticHistory.json。--data-root 可指向仅含公开行情的隔离副本
（包含 tactics/panel、tactics/panel-columnar 和 tactics/side 下的交易日历与题材快照）。
沿用回测读盘逻辑，列式缓存缺失时会从面板重建，不下载数据。
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import replace
from datetime import date, timedelta
from pathlib import Path
from typing import Iterable

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from backtest.tactics import ast, cli, panel, report  # noqa: E402
from backtest.tactics.engine import Engine  # noqa: E402
from backtest.tactics.sources import store  # noqa: E402

FINANCE = ROOT / "desktop/src/verticals/finance"
HISTORY = FINANCE / "tactics/tacticHistory.json"
OUT = FINANCE / "journal/presetSignals.json"


def check_window(prep: report.Prepared, history: dict, calendar: dict, end: str) -> None:
    snapshot = prep.status.get("snapshot")
    if not re.fullmatch(r"[0-9a-f]{64}", snapshot or "") or snapshot != history["snapshot_id"] or prep.status.get("updating"):
        raise ValueError("行情快照与战法库不一致或正在更新")
    first = date.fromisoformat(prep.req_start)
    interval = [(first + timedelta(days=i)).isoformat() for i in range((date.fromisoformat(end) - first).days + 1)]
    if (any(not isinstance(calendar.get(d), bool) for d in interval) or [d for d in interval if calendar[d]] != prep.in_range
            or len(prep.in_range) < 2 or not prep.seed_day or prep.end != end or history["end"] != end
            or history["start"] != prep.start or history["dates"] != prep.in_range):
        raise ValueError("交易日历、面板与战法库日期不一致，或缺少预热日")
    if any(prep.load_from <= d <= end for k in ("failed", "gaps") for d in prep.status.get(k, [])):
        raise ValueError("行情面板存在缺口")


def engines_for(prep: report.Prepared, history: dict) -> dict[str, Engine]:
    engines: dict[str, Engine] = {}
    for item in cli.presets()["presets"]:
        key = item["id"]
        if key in engines or not item["valid"]:
            raise ValueError(f"预设重复或无效 {key}")
        rule = ast.normalize(item["tactic"])
        if report.rules_hash(rule) != history["presets"].get(key, {}).get("rules_hash"):
            raise ValueError(f"{key} 的规则版本与战法库不一致")
        engine = Engine(rule, starts=prep.starts)
        # 日志只核对上日收盘已有的候选。次日盘中买点属于成交检查，不能用它反筛候选。
        # 按已编译对象区分，避免省略任何选股、择时或排序用的条件。
        triggers = {id(c) for group in engine.groups for c in group}
        conditions = [(where, c) for where, c in engine.conditions() if id(c) not in triggers]
        if (rule["fill"]["at"] not in {"open", "intraday"} or rule["fill"]["defer_days"]
                or (rule["fill"]["at"] == "intraday") != bool(triggers)
                or any(c.spec["group"] not in {"daily", "prev", "lb", "cap"} for _, c in conditions)
                or report.rejected_conditions(conditions, prep.in_range[:-1], prep)):
            raise ValueError(f"{key} 无法用公开日线完整对照")
        engines[key] = engine
    if not engines or engines.keys() != history["presets"].keys():
        raise ValueError("战法库与当前预设清单不一致")
    return engines


def collect(prep: report.Prepared, engines: dict[str, Engine], days: Iterable[dict]) -> dict:
    # 与 probe 的多预设回放相同，只共享行情历史。各预设保留独立的指标缓存、排名及前日去重集合。
    source = Engine(ast.normalize({"name": "行情缓存"}))
    source.history_limit = max(e.required_history() for e in engines.values())
    presets: dict[str, dict] = {}
    for key, engine in engines.items():
        engine.hist, engine.cum, engine.theme_hist = source.hist, source.cum, source.theme_hist
        presets[key] = {"rules_hash": report.rules_hash(engine.t), "picks": {}}
    # 末日收盘后尚无可对照的下一交易日，连末日行情也不进筛选引擎。
    expected = [d for d in prep.days if prep.load_from <= d < prep.end]
    for d, day in zip(expected, days, strict=True):
        if day["date"] != d or day.get("gap_before"):
            raise ValueError("面板交易日不连续")
        ctx = source._ingest(day)
        mode = prep.mode_of(d)
        for key, engine in engines.items():
            engine.idx = ctx.idx
            current = replace(ctx, cache={})
            engine.recent.append(current)
            if mode == "warm":
                continue
            # 使用回测引擎的事件日排名，直接取入选结果，不模拟次日成交或退出。
            engine._select(current, record=mode == "select")
            if engine.samples:
                codes = [s.code for s in engine.samples]
                if len(codes) != len(set(codes)) or any(not re.fullmatch(r"[0-9]{6}", c) for c in codes):
                    raise ValueError(f"{key} 的候选代码无效")
                presets[key]["picks"][d] = codes
                engine.pending.clear()
                engine.samples.clear()
    for key, engine in engines.items():
        if engine.event_days != prep.in_range[:-1] or engine.timing_missing_days:
            raise ValueError(f"{key} 的历史筛选日期或市场择时数据不完整")
    return presets


def build(end: str, root: Path) -> dict:
    history = json.loads(HISTORY.read_text(encoding="utf-8"))
    prep = report.prepare({"months": 12}, root, date.today(), as_of=end)
    calendar = (store.read_json(store.side_dir(root) / "calendar.json") or {}).get("days", {})
    check_window(prep, history, calendar, end)
    engines = engines_for(prep, history)
    days = report.stream_days(prep.load_from, prep.in_range[-2], prep.days, root)
    presets = collect(prep, engines, days)
    after = panel.status(root)
    if after.get("updating") or any(after.get(k) != prep.status.get(k) for k in ("snapshot", "built_at", "sessions")):
        raise ValueError("生成期间行情快照发生变化，请重新生成")
    return {"schema": 1, "start": prep.start, "end": prep.end, "snapshot_id": prep.status["snapshot"],
            "dates": prep.in_range, "presets": presets}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--as-of", type=date.fromisoformat, required=True)
    parser.add_argument("--data-root", type=Path, default=store.local_root())
    parser.add_argument("--out", type=Path, default=OUT)
    args = parser.parse_args()
    data = build(args.as_of.isoformat(), args.data_root)
    args.out.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"{data['start']} 至 {data['end']}，共 {len(data['dates'])} 个交易日、{len(data['presets'])} 条战法")


if __name__ == "__main__":
    main()
