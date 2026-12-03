"""旁路数据回补（联网）。每一类一把锁，可随时中断，再跑一次接着来。

    python -m backtest.tactics.sources.backfill capital            # 股本与分红送转，约 10 分钟
    python -m backtest.tactics.sources.backfill lhb                # 龙虎榜，面板覆盖的每个交易日，约 30 分钟
    python -m backtest.tactics.sources.backfill themes             # 题材成分快照（记在今天名下），约 5 分钟
    python -m backtest.tactics.sources.backfill calendar           # 官方交易日历
    python -m backtest.tactics.sources.backfill minute --workers 4 # 分钟线，从最近的交易日往回补，很慢（每个交易日 1 分钟上下）
    python -m backtest.tactics.sources.backfill daily              # 每天收盘后跑一次：上面各项只补新的
    python -m backtest.tactics.sources.backfill status

回补完要让面板把新列并进去：`python -m backtest.tactics.panel update`（或 rederive）。
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import date
from pathlib import Path
from typing import Any, Callable, Optional

from backtest.tactics import panel
from backtest.tactics.sources import calendar, capital, lhb, minute, store, themes

POOL_LOOKBACK = 2      # 分钟池：当日和之前这么多个交易日里触及过涨停的股票


def _log(message: str) -> None:
    print(message, file=sys.stderr, flush=True)


def panel_days(root: Optional[Path], start: Optional[str], end: Optional[str]) -> list[str]:
    days = panel.ready_days(root)
    return [d for d in days if (start is None or d >= start) and (end is None or d <= end)]


def all_codes(root: Optional[Path]) -> list[str]:
    """面板最近 20 个交易日里出现过的全部股票代码。"""
    codes: set[str] = set()
    for day in panel.ready_days(root)[-20:]:
        codes.update(r[0] for r in panel.read_day(day, root)["rows"])
    return sorted(codes)


def minute_pool(days: list[str], i: int, root: Optional[Path], cache: dict[str, dict]) -> dict[str, dict]:
    """days[i] 的分钟池：代码 → {up, vol}。"""
    def rows(day: str) -> dict[str, dict]:
        if day not in cache:
            cache[day] = panel.rows_as_dicts(panel.read_day(day, root))
            for old in [d for d in cache if d < days[max(0, i - POOL_LOOKBACK - 1)] or d > days[i]]:
                cache.pop(old, None)
        return cache[day]

    today = rows(days[i])
    touched: set[str] = set()
    for j in range(max(0, i - POOL_LOOKBACK), i + 1):
        touched.update(code for code, r in rows(days[j]).items() if r["touch"])
    out: dict[str, dict] = {}
    for code in touched:
        r = today.get(code)
        if r is None or r["halt"] or r["board"] == "bse":
            continue
        out[code] = {"up": r["up"], "vol": r["vol"]}
    return out


def run_minute(root: Optional[Path], start: Optional[str], end: Optional[str], workers: int, limit: Optional[int],
               log: Callable[[str], None] = _log) -> dict:
    with store.locked("minute", root):
        days = panel.ready_days(root)
        have = set(store.list_days("minute", root))
        todo = [i for i, d in enumerate(days) if d not in have and (start is None or d >= start) and (end is None or d <= end)]
        todo.reverse()
        if limit:
            todo = todo[:limit]
        cache: dict[str, dict] = {}
        done: list[str] = []
        stopped: Optional[dict] = None
        for i in todo:
            day = days[i]
            began = time.time()
            try:
                info = minute.backfill_day(day, minute_pool(days, i, root, cache), root=root, workers=workers)
            except Exception as exc:  # noqa: BLE001 - 停在这一天，下次接着来
                stopped = {"date": day, "reason": f"{type(exc).__name__}: {exc}"[:200]}
                log(f"{day} 分钟线失败，停在这里：{stopped['reason']}")
                break
            done.append(day)
            store.progress("minute", root, current=day, done=len(done), left=len(todo) - len(done))
            log(f"{day} 分钟线：池 {info['pool']} 只，取到 {info['ok']}，不可用 {info['bad']}，{time.time() - began:.0f} 秒")
        return {"fetched": len(done), "stopped": stopped, "left": len(todo) - len(done),
                "days": len(store.list_days("minute", root))}


def status(root: Optional[Path] = None) -> dict:
    cap = store.read_cached(capital.path(root)) or {}
    lhb_days, minute_days, theme_days = store.list_days("lhb", root), store.list_days("minute", root), themes.snapshot_days(root)
    cal = store.read_cached(store.side_dir(root) / calendar.FILE) or {}
    panel_all = panel.ready_days(root)

    def span(days: list[str]) -> dict:
        missing = [d for d in panel_all if d not in set(days)]
        return {"days": len(days), "first": days[0] if days else None, "last": days[-1] if days else None,
                "panel_days_missing": len(missing)}

    return {"capital": {"codes": len(cap.get("codes") or {}), "fetched_at": cap.get("fetched_at")},
            "lhb": span(lhb_days), "minute": span(minute_days),
            "themes": {"snapshots": theme_days}, "calendar": {"through": cal.get("through")},
            "panel": {"first": panel_all[0] if panel_all else None, "last": panel_all[-1] if panel_all else None,
                      "days": len(panel_all)}}


def run(action: str, *, root: Optional[Path] = None, start: Optional[str] = None, end: Optional[str] = None,
        workers: int = 4, limit: Optional[int] = None, refresh: bool = False, day: Optional[str] = None) -> Any:
    if action == "status":
        return status(root)
    if action == "capital":
        return capital.backfill(all_codes(root), root=root, refresh=refresh, log=_log)
    if action == "lhb":
        return lhb.backfill(panel_days(root, start, end), root=root, log=_log)
    if action == "themes":
        return themes.snapshot(day or date.today().isoformat(), root=root, log=_log)
    if action == "calendar":
        return calendar.refresh(root=root)
    if action == "minute":
        return run_minute(root, start, end, workers, limit)
    if action == "daily":
        out: dict[str, Any] = {}
        steps: list[tuple[str, Callable[[], Any]]] = [
            ("calendar", lambda: calendar.refresh(root=root)),
            ("capital", lambda: capital.backfill(all_codes(root), root=root, refresh=True, log=_log)),
            ("lhb", lambda: lhb.backfill(panel_days(root, None, None)[-10:], root=root, log=_log)),
            ("themes", lambda: themes.snapshot(date.today().isoformat(), root=root, log=_log)
                if date.today().isoformat() not in themes.snapshot_days(root) else {"skipped": "今天已有快照"}),
            ("minute", lambda: run_minute(root, None, None, workers, 5)),
        ]
        for name, step in steps:
            try:
                out[name] = step()
            except Exception as exc:  # noqa: BLE001 - 一项失败不挡其余
                out[name] = {"error": f"{type(exc).__name__}: {exc}"[:200]}
        return out
    raise ValueError(f"没有这个动作：{action}")


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="战法面板旁路数据回补")
    parser.add_argument("action", choices=["capital", "lhb", "themes", "calendar", "minute", "daily", "status"])
    parser.add_argument("--start")
    parser.add_argument("--end")
    parser.add_argument("--date")
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--limit", type=int)
    parser.add_argument("--refresh", action="store_true")
    args = parser.parse_args(argv)
    try:
        out = run(args.action, start=args.start, end=args.end, workers=args.workers, limit=args.limit,
                  refresh=args.refresh, day=args.date)
    except store.Busy as exc:
        print(json.dumps({"ok": False, "refused": {"reason": str(exc), "remedy": "等它结束"}}, ensure_ascii=False))
        return 2
    print(json.dumps({"ok": True, "result": out}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
