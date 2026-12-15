"""旁路数据回补（联网）。每一类一把锁，可随时中断，再跑一次接着来。

    python -m backtest.tactics.sources.backfill capital            # 股本与分红送转，约 10 分钟
    python -m backtest.tactics.sources.backfill lhb                # 龙虎榜，面板覆盖的每个交易日，约 30 分钟
    python -m backtest.tactics.sources.backfill themes             # 题材成分快照（记在今天名下），约 5 分钟
    python -m backtest.tactics.sources.backfill calendar           # 官方交易日历
    python -m backtest.tactics.sources.backfill minute --workers 4 # 分钟线，从最近的交易日往回补，很慢（每个交易日 1 分钟上下）
    python -m backtest.tactics.sources.backfill daily              # 每天收盘后跑：上面各项只补新的，最后让面板把变了的日子重算
    python -m backtest.tactics.sources.backfill daily --light      # 同上，但这一趟不做股本的每周全量（面板刚补到当天之后接着跑的那一趟用）
    python -m backtest.tactics.sources.backfill status

单项回补完要让面板把新列并进去：`python -m backtest.tactics.panel update`（或 rederive）；`daily` 自己会做这一步。

`daily` 里的股本不再每天全量重取（约半小时）：只取新股和最近几个面板日有除权除息的股票，每 7 天一轮全量兜底
（`capital.daily_plan`）。当天的龙虎榜、分钟线和除权明细要等面板里有了当天才取得到，所以每天的顺序是：
先跑一趟 `daily`（题材成分记在今天名下，顺带补上前一天晚到的）→ `panel update` 把面板补到当天 → 再跑一趟 `daily --light`。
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


EX_LOOKBACK = 5        # 每天那一趟：最近这么多个面板日里除权除息的股票要重取股本


def ex_right_days(root: Optional[Path], lookback: int = EX_LOOKBACK) -> dict[str, str]:
    """最近 lookback 个面板日里除权除息的股票：代码 → 最近一次的面板日（除权因子不是 1 的那天）。"""
    out: dict[str, str] = {}
    for day in panel.ready_days(root)[-lookback:]:
        data = panel.read_day(day, root)
        idx = {c: i for i, c in enumerate(data["cols"])}
        if "xr" not in idx:
            continue
        for r in data["rows"]:
            xr = r[idx["xr"]]
            if xr is not None and abs(float(xr) - 1.0) > 1e-9:
                out[r[0]] = day
    return out


def missed_dividends(root: Optional[Path], changed: dict[str, str]) -> Optional[str]:
    """这次才取到分红送转明细、而面板那一天派生时没带上的：返回最早的那个面板日（要从它起重算）；没有是 None。"""
    since: Optional[str] = None
    for day in sorted(set(changed.values())):
        try:
            have = panel.read_day(day, root).get("xdiv") or {}
        except (OSError, ValueError):
            continue
        if any(code not in have for code, d in changed.items() if d == day):
            since = day
            break
    return since


def stale_since(root: Optional[Path]) -> Optional[str]:
    """面板里第一个旁路数据指纹和派生时不一样的日子（龙虎榜、分钟线、题材成分是后来才补到的）；都一致是 None。"""
    info = (panel.read_meta(root).get("day_info") or {})
    for day in panel.list_days(root):
        known = info.get(day)
        if known is None or known.get("side") != panel.side_sig(day, root):
            return day
    return None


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
        workers: int = 4, limit: Optional[int] = None, refresh: bool = False, day: Optional[str] = None,
        light: bool = False) -> Any:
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
        today = date.today().isoformat()

        def cap_step() -> Any:
            return capital.backfill(all_codes(root), root=root, log=_log, ex_days=ex_right_days(root), today=today,
                                    allow_full=not light)

        # 快的、面板派生当天就要用的在前；股本的每周全量最慢，放在后面
        steps: list[tuple[str, Callable[[], Any]]] = [
            ("calendar", lambda: calendar.refresh(root=root)),
            ("themes", lambda: themes.snapshot(today, root=root, log=_log)
                if today not in themes.snapshot_days(root) else {"skipped": "今天已有快照"}),
            ("lhb", lambda: lhb.backfill(panel_days(root, None, None)[-10:], root=root, log=_log, today=today)),
            ("minute", lambda: run_minute(root, None, None, workers, 5)),
            ("capital", cap_step),
        ]
        for name, step in steps:
            try:
                out[name] = step()
            except Exception as exc:  # noqa: BLE001 - 一项失败不挡其余
                out[name] = {"error": f"{type(exc).__name__}: {exc}"[:200]}
        # 让面板把变了的日子重算：旁路文件新到的（指纹变了）、分红明细这次才取到的
        try:
            changed = (out.get("capital") or {}).get("changed_ex") or {}
            since_div = missed_dividends(root, changed) if changed else None
            since_side = stale_since(root)
            since = min([d for d in (since_div, since_side) if d], default=None)
            if since is None:
                out["panel"] = {"rederived_since": None}
            else:
                panel.rederive(root=root, since=since_div)
                out["panel"] = {"rederived_since": since, "last": next(iter(panel.ready_days(root)[-1:]), None)}
        except Exception as exc:  # noqa: BLE001 - 面板正在被别的进程写：下次面板更新会把指纹变了的日子补算
            out["panel"] = {"error": f"{type(exc).__name__}: {exc}"[:200]}
        # 面板重算过、或分钟线新到了：把回测读的列式文件补到最新，免得第一个来回测的人等它重建。
        # 补不成不算回补失败，回测开跑时发现旧了会自己补。
        try:
            from backtest.tactics import columnar
            out["columnar"] = columnar.sync(root)
        except Exception as exc:  # noqa: BLE001
            out["columnar"] = {"ok": False, "reason": f"{type(exc).__name__}: {exc}"[:200]}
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
    parser.add_argument("--light", action="store_true", help="daily：这一趟不做股本的每周全量")
    args = parser.parse_args(argv)
    try:
        out = run(args.action, start=args.start, end=args.end, workers=args.workers, limit=args.limit,
                  refresh=args.refresh, day=args.date, light=args.light)
    except store.Busy as exc:
        print(json.dumps({"ok": False, "refused": {"reason": str(exc), "remedy": "等它结束"}}, ensure_ascii=False))
        return 2
    print(json.dumps({"ok": True, "result": out}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
