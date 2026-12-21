"""战法测试共用的合成面板（不联网）。本文件没有测试用例，只给 test_tactics_*.py 引用。"""
from __future__ import annotations

import os
import sys
from datetime import date, timedelta
from typing import Any, Optional

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, ROOT)

from backtest.tactics.limits import NameHistory  # noqa: E402
from backtest.tactics.panel import INDEX_KEY, RAW_COLS, derive_day  # noqa: E402


def business_days(n: int, start: str = "2026-03-02") -> list[str]:
    out: list[str] = []
    cursor = date.fromisoformat(start)
    while len(out) < n:
        if cursor.weekday() < 5:
            out.append(cursor.isoformat())
        cursor += timedelta(days=1)
    return out


def up_of(pc: float, ratio: float = 0.1) -> float:
    return round(pc * (1 + ratio) + 1e-9, 2)


def dn_of(pc: float, ratio: float = 0.1) -> float:
    return round(pc * (1 - ratio) + 1e-9, 2)


def bar(spec: Any, pc: float) -> tuple[float, float, float, float, float, int]:
    """→ (前收, 开, 高, 低, 收, 成交量)。spec：None/"flat"、"zt"、"yz"、"zb"、"dt"、"ydt"、"halt"，
    或 (开, 高, 低, 收)，或 (开, 高, 低, 收, 前收)（除权日自己给前收）。"""
    if spec is None or spec == "flat":
        return pc, pc, pc, pc, pc, 1000
    if spec == "halt":
        return pc, 0.0, 0.0, 0.0, pc, 0
    up, dn = up_of(pc), dn_of(pc)
    if spec == "zt":
        return pc, pc, up, pc, up, 1000
    if spec == "yz":
        return pc, up, up, up, up, 1000
    if spec == "zb":
        return pc, pc, up, pc, round(pc * 1.05, 2), 1000
    if spec == "dt":
        return pc, pc, pc, dn, dn, 1000
    if spec == "ydt":
        return pc, dn, dn, dn, dn, 1000
    if len(spec) == 5:
        return spec[4], spec[0], spec[1], spec[2], spec[3], 1000
    return pc, spec[0], spec[1], spec[2], spec[3], 1000


def make_days(n: int, stocks: dict[str, dict[int, Any]], *, names: Optional[dict[str, str]] = None,
              amounts: Optional[dict[str, float]] = None, pools: Optional[dict[int, dict[str, dict]]] = None,
              start_price: float = 10.0, index: Optional[dict[int, tuple[float, float]]] = None,
              first_day: str = "2026-03-02") -> list[dict]:
    """按日期顺序造 n 个面板日。stocks：代码 → {第几天: bar 的 spec}，没写的日子平盘。"""
    dates = business_days(n, first_day)
    last = {code: start_price for code in stocks}
    idx_close = 3000.0
    out: list[dict] = []
    prev: Optional[dict] = None
    for i, day in enumerate(dates):
        rows = []
        for code in sorted(stocks):
            pc, o, h, low, c, vol = bar(stocks[code].get(i), last[code])
            last[code] = c
            market = "sh" if code.startswith(("60", "68")) else "bj" if code.startswith("92") else "sz"
            rows.append([code, (names or {}).get(code, f"股票{code[-3:]}"), market, pc, o, h, low, c, vol,
                         0.0 if vol == 0 else (amounts or {}).get(code, 1e8)])
        io, ic = (index or {}).get(i, (idx_close, idx_close))
        raw = {"date": day, "source": "synthetic", "cols": RAW_COLS, "rows": rows,
               "index": {INDEX_KEY: {"pc": idx_close, "o": io, "h": max(io, ic), "l": min(io, ic), "c": ic, "amt": 1e11}}}
        idx_close = ic
        prev = derive_day(raw, prev, NameHistory({}), (pools or {}).get(i))
        out.append(prev)
    return out


def row_of(day: dict, code: str) -> dict:
    cols = day["cols"]
    for r in day["rows"]:
        if r[0] == code:
            return dict(zip(cols, r))
    raise KeyError(code)


def tactic(**over: Any) -> dict:
    base: dict[str, Any] = {
        "name": "测试战法", "scope": "stock", "pool_exclude": [],
        "timing": {"mode": "all", "items": []},
        "stock": {"mode": "all", "items": [{"ind": "zt", "op": "is", "value": True}]},
        "rank": {"by": "amount", "dir": "desc", "top": 5, "skip_prev_selected": True},
        "fill": {"at": "open", "skip_limit_open": True, "defer_days": 0},
        "exits": [], "hold_days": [1, 2], "default_hold": 1, "expire_at": "close", "defer_on_limit_down": True,
    }
    base.update(over)
    return base
