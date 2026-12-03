"""交易日历：深交所官方月历（仓库现有的 `sources.astock_ported.trading_calendar`），落盘 `<side>/calendar.json`。
用来推「最晚卖出日」这类未来的交易日；面板里已有的日子以面板为准。"""
from __future__ import annotations

import time
from datetime import date, timedelta
from pathlib import Path
from typing import Callable, Optional

from backtest.tactics.sources import store

FILE = "calendar.json"


def _month(year: int, month: int) -> list[tuple[str, bool]]:
    store.use_scripts()
    from sources.astock_ported import trading_calendar
    frame = trading_calendar(year, month)
    return [(str(d), bool(o)) for d, o in zip(frame["date"].tolist(), frame["is_open"].tolist())]


def refresh(today: Optional[date] = None, *, months: int = 4, root: Optional[Path] = None,
            fetch: Callable[[int, int], list[tuple[str, bool]]] = _month) -> dict:
    """取本月起连续几个月的日历；交易所还没公布的月份就停（年底之前下一年的通常没有）。"""
    with store.locked("calendar", root):
        today = today or date.today()
        path = store.side_dir(root) / FILE
        data = store.read_json(path) or {"days": {}}
        year, month = today.year, today.month
        got = 0
        for _ in range(months):
            try:
                for day, is_open in fetch(year, month):
                    data["days"][day[:10]] = is_open
                got += 1
            except Exception:  # noqa: BLE001 - 没公布的月份
                break
            year, month = (year + 1, 1) if month == 12 else (year, month + 1)
            time.sleep(0.3)
        known = sorted(data["days"])
        data.update({"through": known[-1] if known else None, "fetched_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
                     "source": "深交所官方交易日历"})
        store.write_json(path, data)
        return {"months": got, "through": data["through"], "days": len(known)}


def next_open_days(after: str, n: int, root: Optional[Path] = None, known: Optional[list[str]] = None) -> tuple[list[str], bool]:
    """after 之后的 n 个交易日。→ (日期, 是否全部来自面板或官方日历)。
    known：面板里的交易日（优先用）；再往后用官方日历；日历也没覆盖到的按工作日估计，这时第二项是 False。"""
    out: list[str] = [d for d in (known or []) if d > after][:n]
    data = store.read_cached(store.side_dir(root) / FILE) or {}
    days: dict[str, bool] = data.get("days") or {}
    cursor = date.fromisoformat(out[-1] if out else after)
    official = True
    while len(out) < n:
        cursor += timedelta(days=1)
        key = cursor.isoformat()
        if key in days:
            if days[key]:
                out.append(key)
        elif cursor.weekday() < 5:
            official = False
            out.append(key)
    return out, official
