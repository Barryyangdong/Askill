"""Only the main engine's evidence, before removal of the scratch directory."""
from __future__ import annotations

import csv
import json
from pathlib import Path
from typing import Any


def simulation_rows(run_dir: Path, metrics: dict[str, Any]) -> dict[str, list[dict[str, Any]]]:
    root = run_dir / "artifacts"
    with (root / "fills.jsonl").open(encoding="utf-8") as handle:
        fills = []
        for line in handle:
            f = json.loads(line)
            fills.append(dict(date=f["timestamp"], code=f["symbol"], action=f["action"],
                              price=f["execution_price"], qty=f["signed_quantity"], fee=f["fee"],
                              reason=f["reason"], notional=f["notional"]))
    closed = []
    with (root / "trades.csv").open(encoding="utf-8", newline="") as handle:
        pairs = csv.DictReader(handle)
        for entry in pairs:
            exit_row = next(pairs, None)
            if not exit_row or entry["code"] != exit_row["code"] or entry["side"] == exit_row["side"]:
                raise ValueError("平仓配对不完整")
            closed.append(dict(date=exit_row["timestamp"], code=entry["code"], action=entry["side"],
                               start=entry["timestamp"], entry=float(entry["price"]), price=float(exit_row["price"]),
                               fee=float(exit_row["commission"]), qty=float(exit_row["qty"]),
                               gross=float(exit_row["pnl"]), reason=exit_row["reason"]))
    positions = []
    if metrics.get("unsettled_positions"):
        with (root / "positions.csv").open(encoding="utf-8", newline="") as handle:
            last = None
            for item in csv.DictReader(handle):
                last = item
        for code, reason in metrics["unsettled_positions"].items():
            positions.append(dict(code=code, date=last["timestamp"] if last else None, reason=reason,
                                  weight=float(last[code]) if last and last.get(code) else None))
    rows = dict(fills=fills, closed=closed, positions=positions)
    json.dumps(rows, allow_nan=False)
    return rows
