"""战法面板合并的涨停池快照:只认那天涨停池定稿(17:00 北京时间)以后取的连板天梯快照。

2026-12-09:15:28 取的天梯少了 15:00 收盘那一刻回封的好当家(52 只),17:00 以后的定稿是 53 只。
面板按「同一天取最晚的一份」合并,要是 17:00 之后那次没取成,就会把 15:28 那份当成那天的涨停池。
"""
from __future__ import annotations

import json
from pathlib import Path

from backtest.tactics import panel


def _snap(root: Path, name: str, fetched_at: str, codes: list[str], day: str = "2026-12-09") -> None:
    stocks = [{"code": c, "name": f"股{c}", "first_seal": "093000", "seal_fund": 1e7, "float_cap": 5e9, "turnover": 3.0,
               "broken_times": 0, "tags": ["甲"]} for c in codes]
    result = {"date": day, "settled": True, "ladder": {"available": True, "levels": [{"boards": 1, "stocks": stocks}]}}
    path = root / "snapshots" / f"{panel.POOL_SNAPSHOT}-{name}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"fetched_at": fetched_at, "payload": {"envelope": {"extra": {"result": result}}}}), encoding="utf-8")


def test_only_snapshots_after_the_pool_final_moment_are_merged(tmp_path):
    _snap(tmp_path, "a", "2026-12-09T15:28:34+08:00", ["600001", "600002"])
    assert panel.load_pool_snapshots(tmp_path) == {}, "定稿前取的不合并"
    _snap(tmp_path, "b", "2026-12-09T09:05:00.000Z", ["600001", "600002", "600467"])   # = 北京 17:05
    assert set(panel.load_pool_snapshots(tmp_path)["2026-12-09"]) == {"600001", "600002", "600467"}


def test_pool_final_moment_matches_the_fetch_layer():
    src = (Path(__file__).resolve().parents[2] / ".agents/skills/data-access/scripts/sources/eastmoney.py").read_text(encoding="utf-8")
    assert f'_FINAL_AFTER = "{panel.POOL_FINAL_HM}"' in src


def test_after_pool_final_edges():
    assert panel._after_pool_final("2026-12-09T17:00:00+08:00", "2026-12-09")
    assert not panel._after_pool_final("2026-12-09T16:59:59+08:00", "2026-12-09")
    assert panel._after_pool_final("2026-12-10T08:00:00+08:00", "2026-12-09"), "第二天取的当然是定稿"
    assert not panel._after_pool_final("2026-12-09T18:00:00", "2026-12-09"), "没时区认不出,不认"
    assert not panel._after_pool_final("", "2026-12-09")
